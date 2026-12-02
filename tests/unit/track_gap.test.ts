import { describe, expect, it } from "bun:test";
import type { NowPlayingResponse } from "../../src/core/api";
import {
  CACHED_CHAIN_TIMEOUT_MS,
  END_OF_TRACK_DISCOVERY_MS,
  canChainFromCache,
  holdForCachedTrack,
  startTrackGap,
  trackGapExpired,
} from "../../src/core/trackGap";

function playing(overrides: Partial<NowPlayingResponse> = {}): NowPlayingResponse {
  return {
    available: true,
    player: "deezer",
    status: "playing",
    title: "Piste suivante",
    artist: "Test",
    album: "",
    durationSec: 180,
    positionSec: 0,
    updatedAt: 0,
    ambiguous: false,
    audioCached: true,
    analysisCached: true,
    ...overrides,
  };
}

describe("enchaînement d'une piste en cache", () => {
  it("accepte une piste en lecture dont l'audio et l'analyse sont sur disque", () => {
    expect(canChainFromCache(playing())).toBe(true);
  });

  it("refuse dès qu'un des deux caches manque", () => {
    expect(canChainFromCache(playing({ audioCached: false }))).toBe(false);
    expect(canChainFromCache(playing({ analysisCached: false }))).toBe(false);
    expect(canChainFromCache(playing({ audioCached: undefined }))).toBe(false);
  });

  it("refuse une piste qui n'est pas réellement en lecture", () => {
    expect(canChainFromCache(playing({ status: "paused" }))).toBe(false);
    expect(canChainFromCache(playing({ ambiguous: true }))).toBe(false);
    expect(canChainFromCache(playing({ title: "  " }))).toBe(false);
    expect(canChainFromCache(null)).toBe(false);
  });
});

describe("attente entre deux morceaux", () => {
  const now = 10_000;

  it("ouvre une découverte courte à la fin du morceau", () => {
    const gap = startTrackGap(now);

    expect(gap.key).toBe("");
    expect(gap.untilMs).toBe(now + END_OF_TRACK_DISCOVERY_MS);
  });

  it("prolonge l'attente quand la piste suivante est en cache", () => {
    const gap = holdForCachedTrack(now, "Titre|Artiste");

    expect(gap.key).toBe("Titre|Artiste");
    expect(gap.untilMs).toBe(now + CACHED_CHAIN_TIMEOUT_MS);
    expect(CACHED_CHAIN_TIMEOUT_MS).toBeGreaterThan(END_OF_TRACK_DISCOVERY_MS);
  });

  it("expire à l'échéance, et seulement là", () => {
    const gap = startTrackGap(now);

    expect(trackGapExpired(null, now)).toBe(false);
    expect(trackGapExpired(gap, now)).toBe(false);
    expect(trackGapExpired(gap, now + END_OF_TRACK_DISCOVERY_MS - 1)).toBe(false);
    expect(trackGapExpired(gap, now + END_OF_TRACK_DISCOVERY_MS)).toBe(true);
    expect(trackGapExpired(gap, now + END_OF_TRACK_DISCOVERY_MS + 1)).toBe(true);
  });
});
