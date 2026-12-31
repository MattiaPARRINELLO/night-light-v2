import { describe, expect, it } from "bun:test";
import { normalizeNowPlaying, type NowPlayingResponse } from "../../src/core/api";
import {
  detectedTrackKey,
  detectedTrackLabel,
  hasDetectedTrack,
  isGenericMediaTitle,
  shouldAutoResolve,
  shouldFallbackToPolling,
  shouldRetryAfterDurationChange,
  SSE_SILENCE_MS,
} from "../../src/core/nowPlaying";

function nowPlaying(overrides: Partial<NowPlayingResponse> = {}): NowPlayingResponse {
  return {
    available: true,
    player: "deezer",
    status: "playing",
    title: "Neon Skyline",
    artist: "Artiste de test",
    album: "",
    durationSec: 120,
    positionSec: 42,
    updatedAt: 1,
    ambiguous: false,
    ...overrides,
  };
}

describe("now playing normalization", () => {
  it("mappe les champs snake_case du serveur", () => {
    const result = normalizeNowPlaying({
      available: true,
      player: "deezer",
      status: "playing",
      title: "Mustang",
      artist: "",
      album: "Nouvelle Ecole",
      duration_sec: 149.0,
      position_sec: 91.45,
      updated_at: 1792138482.5,
      ambiguous: false,
      error: "",
    });
    expect(result.title).toBe("Mustang");
    expect(result.durationSec).toBe(149);
    expect(result.positionSec).toBeCloseTo(91.45);
    expect(result.updatedAt).toBeCloseTo(1792138482.5);
    expect(result.ambiguous).toBe(false);
  });

  it("transmet l'état des caches annoncé par le serveur", () => {
    const result = normalizeNowPlaying({
      title: "Piste en cache",
      audio_cached: true,
      analysis_cached: true,
    });
    expect(result.audioCached).toBe(true);
    expect(result.analysisCached).toBe(true);
    expect(normalizeNowPlaying({ title: "Absente" }).audioCached).toBe(false);
    expect(normalizeNowPlaying({ title: "Absente" }).analysisCached).toBe(false);
  });

  it("transmet l'identifiant Deezer exact du lecteur", () => {
    const result = normalizeNowPlaying({ title: "Σ. MOROSE", deezer_id: "3152150703" });
    expect(result.deezerId).toBe("3152150703");
    expect(normalizeNowPlaying({ title: "Sans identifiant" }).deezerId).toBeUndefined();
  });

  it("tolère des champs absents ou invalides", () => {
    const result = normalizeNowPlaying({ title: "Seul le titre", position_sec: "n/a" });
    expect(result.durationSec).toBeNull();
    expect(result.positionSec).toBeNull();
    expect(result.updatedAt).toBe(0);
    expect(result.status).toBe("unknown");
  });
});

describe("détection du morceau joué", () => {
  it("considère un titre sans artiste comme détecté", () => {
    const data = nowPlaying({ artist: "" });
    expect(hasDetectedTrack(data)).toBe(true);
    expect(detectedTrackLabel(data)).toBe("Lecteur détecté : Neon Skyline (lecture)");
  });

  it("affiche l'artiste quand il est présent", () => {
    expect(detectedTrackLabel(nowPlaying())).toBe("Lecteur détecté : Neon Skyline — Artiste de test (lecture)");
  });

  it("ne détecte rien sans titre ni lecteur", () => {
    expect(detectedTrackLabel(null)).toBeNull();
    expect(detectedTrackLabel(nowPlaying({ title: "  " }))).toBeNull();
    expect(detectedTrackLabel(nowPlaying({ available: false }))).toBeNull();
  });

  it("signale l'ambiguïté plutôt qu'un morceau précis", () => {
    expect(detectedTrackLabel(nowPlaying({ ambiguous: true }))).toBe(
      "Plusieurs lecteurs détectés. Import manuel recommandé.",
    );
    expect(shouldAutoResolve(nowPlaying({ ambiguous: true }))).toBe(false);
  });

  it("ne résout automatiquement qu'un morceau en lecture avec un titre", () => {
    expect(shouldAutoResolve(nowPlaying({ artist: "" }))).toBe(true);
    expect(shouldAutoResolve(nowPlaying({ status: "paused" }))).toBe(false);
    expect(shouldAutoResolve(nowPlaying({ title: "" }))).toBe(false);
    expect(shouldAutoResolve(null)).toBe(false);
  });

  it("clé stable : l'artiste manquant ne change pas le morceau", () => {
    expect(detectedTrackKey(nowPlaying({ artist: "" }))).toBe("Neon Skyline|");
  });
});

describe("santé du flux SSE du lecteur", () => {
  const now = 10_000;

  it("un flux ouvert et battu n'est jamais mis en repli", () => {
    expect(shouldFallbackToPolling({ readyState: 1, lastEventAt: now, now })).toBe(false);
    expect(
      shouldFallbackToPolling({ readyState: 1, lastEventAt: now - SSE_SILENCE_MS, now }),
    ).toBe(false);
  });

  it("déclenche le repli après un silence anormal, flux ouvert ou en reconnexion", () => {
    const stale = { lastEventAt: now - SSE_SILENCE_MS - 1, now };
    expect(shouldFallbackToPolling({ readyState: 1, ...stale })).toBe(true);
    expect(shouldFallbackToPolling({ readyState: 0, ...stale })).toBe(true);
  });

  it("déclenche le repli dès que le flux est fermé", () => {
    expect(shouldFallbackToPolling({ readyState: 2, lastEventAt: now, now })).toBe(true);
  });
});

describe("réarmement après correction de durée", () => {
  const key = "Σ. MOROSE (LIVE)|";

  it("réarme quand la durée annoncée change nettement pour le même morceau", () => {
    const failure = { key, durationSec: 264 };
    expect(shouldRetryAfterDurationChange(failure, key, 703.03)).toBe(true);
  });

  it("ne réarme pas sur un frémissement de durée", () => {
    const failure = { key, durationSec: 703.03 };
    expect(shouldRetryAfterDurationChange(failure, key, 703.2)).toBe(false);
    expect(shouldRetryAfterDurationChange(failure, key, 703.03)).toBe(false);
  });

  it("réarme quand une durée inconnue devient connue, ou l'inverse", () => {
    expect(shouldRetryAfterDurationChange({ key, durationSec: null }, key, 703)).toBe(true);
    expect(shouldRetryAfterDurationChange({ key, durationSec: 703 }, key, null)).toBe(true);
  });

  it("ignore un autre morceau et l'absence d'échec", () => {
    expect(shouldRetryAfterDurationChange({ key, durationSec: 120 }, "Autre|", 200)).toBe(
      false,
    );
    expect(shouldRetryAfterDurationChange(null, key, 200)).toBe(false);
  });
});


describe("titres génériques des navigateurs", () => {
  it("reconnaît le titre générique français sans accents ni casse", () => {
    expect(isGenericMediaTitle("Un site est en train de lire un contenu multimédia")).toBe(true);
    expect(isGenericMediaTitle("UN SITE EST EN TRAIN DE LIRE UN CONTENU MULTIMEDIA")).toBe(true);
    expect(isGenericMediaTitle("Solo (feat. Demi Lovato)")).toBe(false);
  });

  it("ne détecte ni ne résout un titre générique", () => {
    const data = nowPlaying({ title: "Un site est en train de lire un contenu multimédia", artist: "" });
    expect(hasDetectedTrack(data)).toBe(false);
    expect(detectedTrackLabel(data)).toBeNull();
    expect(shouldAutoResolve(data)).toBe(false);
  });
});
