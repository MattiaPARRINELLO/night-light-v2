import { describe, expect, it } from "bun:test";
import type { EndingPlan } from "../../src/core/lyrics";
import {
  ABRUPT_CHAIN_CROSSFADE_MS,
  CHAIN_CROSSFADE_MS,
  VEILLEUSE_LEVEL,
  VEILLEUSE_RAMP_MS,
  handoffForTrackEnd,
  veilleuseAt,
} from "../../src/core/trackTransition";

function ending(kind: EndingPlan["kind"]): EndingPlan {
  return { kind, source: "analyse", contentEnd: 30, start: 31, blackAt: 35 };
}

describe("raccord entre deux morceaux", () => {
  it("enchaîne directement une piste déjà en cache", () => {
    const decision = handoffForTrackEnd({ cached: true, gapActive: true, ending: ending("decay") });
    expect(decision.mode).toBe("enchainement");
    expect(decision.crossfadeMs).toBe(CHAIN_CROSSFADE_MS);
    expect(decision.veil).toBe(VEILLEUSE_LEVEL);
  });

  it("raccourcit l'enchaînement après une fin abrupte", () => {
    const decision = handoffForTrackEnd({ cached: true, gapActive: true, ending: ending("abrupt") });
    expect(decision.mode).toBe("enchainement");
    expect(decision.crossfadeMs).toBe(ABRUPT_CHAIN_CROSSFADE_MS);
    expect(decision.crossfadeMs).toBeLessThan(CHAIN_CROSSFADE_MS);
  });

  it("tient une veilleuse pendant l'attente d'une piste non cachée", () => {
    const decision = handoffForTrackEnd({ cached: false, gapActive: true, ending: ending("decay") });
    expect(decision.mode).toBe("veilleuse");
    expect(decision.crossfadeMs).toBe(0);
    expect(decision.veil).toBe(VEILLEUSE_LEVEL);
  });

  it("rend la main au direct quand il n'y a plus rien à attendre", () => {
    const decision = handoffForTrackEnd({ cached: false, gapActive: false, ending: ending("decay") });
    expect(decision.mode).toBe("direct");
    expect(decision.crossfadeMs).toBe(0);
    expect(decision.veil).toBe(0);
  });
});

describe("veilleuse entre deux morceaux", () => {
  it("part du noir et monte doucement jusqu'à son niveau nominal", () => {
    expect(veilleuseAt(-1)).toBe(0);
    expect(veilleuseAt(0)).toBe(0);
    expect(veilleuseAt(Number.NaN)).toBe(0);
    expect(veilleuseAt(VEILLEUSE_RAMP_MS / 2)).toBeCloseTo(VEILLEUSE_LEVEL / 2, 6);
    expect(veilleuseAt(VEILLEUSE_RAMP_MS)).toBe(VEILLEUSE_LEVEL);
    expect(veilleuseAt(10_000)).toBe(VEILLEUSE_LEVEL);
  });

  it("suit le niveau fourni par la décision de raccord", () => {
    expect(veilleuseAt(VEILLEUSE_RAMP_MS, 0)).toBe(0);
    expect(veilleuseAt(VEILLEUSE_RAMP_MS, 0.2)).toBeCloseTo(0.2, 6);
  });

  it("reste une lueur faible, jamais un plein écran", () => {
    expect(VEILLEUSE_LEVEL).toBeGreaterThan(0);
    expect(VEILLEUSE_LEVEL).toBeLessThan(0.2);
  });
});
