/**
 * Tests des effets d'ambiance DMX.
 *
 * Ces effets décident de la couleur et du dimmer des appareils fixes : ils
 * doivent rester purs, déterministes et lisibles sur une seule tête comme sur
 * une rangée. Les cas figés vérifient surtout que la position et le temps
 * changent vraiment quelque chose.
 */

import { describe, expect, test } from "bun:test";

import {
  AMBIENT_PATTERNS,
  ambientLook,
  ambientPatternFor,
  type AmbientPattern,
} from "../../src/core/dmx/ambient";
import { TUNING } from "../../src/core/dmx/tuning";
import type { FrameState } from "../../src/core/families/types";
import type { Palette } from "../../src/core/show";

function palette(overrides: Partial<Palette> = {}): Palette {
  return {
    name: "test",
    hue: 200,
    accent: 20,
    spread: 40,
    saturation: 0.8,
    lightness: 0.6,
    ...overrides,
  };
}

function frame(overrides: Partial<FrameState> = {}): FrameState {
  return {
    t: 10,
    width: 100,
    height: 100,
    dpr: 1,
    scene: {
      index: 0,
      start: 0,
      end: 20,
      family: "beams",
      variant: "tunnel",
      backdrop: "waves",
      palette: palette(),
      intensity: 0.8,
      fadeIn: 1,
      fadeOut: 1,
      mood: "pulse",
      role: "couplet",
      reason: "ouverture",
    },
    palette: palette(),
    energy: 0.8,
    bass: 0.8,
    mid: 0.5,
    high: 0.5,
    beat: 0.9,
    beatPhase: 0,
    beatIndex: 3,
    build: 0,
    buildStrength: 0,
    drop: 0,
    beatAge: Infinity,
    dropAge: Infinity,
    surge: 0,
    intensity: 1,
    alpha: 1,
    reduced: false,
    quality: 1,
    seed: 1,
    frame: 0,
    ...overrides,
  };
}

function look(pattern: AmbientPattern, overrides: Partial<Parameters<typeof ambientLook>[0]> = {}) {
  return ambientLook({
    frame: frame(),
    fixtureIndex: 0,
    positionRatio: 0.5,
    pattern,
    ...overrides,
  });
}

describe("ambientPatternFor", () => {
  test("parcourt toutes les figures sur quatre périodes", () => {
    const seen = new Set<AmbientPattern>();

    for (let beatIndex = 0; beatIndex < 64; beatIndex += 1) {
      seen.add(ambientPatternFor(beatIndex));
    }

    expect([...seen].sort()).toEqual([...AMBIENT_PATTERNS].sort());
  });

  test("garde la même figure d'un temps à l'autre dans une période", () => {
    for (let beatIndex = 0; beatIndex < TUNING.ambientPatternBeats; beatIndex += 1) {
      expect(ambientPatternFor(beatIndex)).toBe(ambientPatternFor(0));
    }
  });

  test("deux graines ne défilent pas les mêmes effets", () => {
    const sequence = (seed: number): string =>
      [0, 8, 16, 24, 32].map((beat) => ambientPatternFor(beat, seed, 0)).join("·");

    expect(sequence(1)).not.toBe(sequence(2));
  });
});

describe("ambientLook", () => {
  test("la palette alterne teinte principale et accent", () => {
    const first = look("palette", { fixtureIndex: 0 });
    const second = look("palette", { fixtureIndex: 1 });

    expect(first.hue).toBe(200);
    expect(second.hue).toBe(20);
  });

  test("le roulement fait tourner la teinte avec le temps, même seul", () => {
    const at10 = look("roule", { frame: frame({ t: 10, beatIndex: 2 }), positionRatio: 0 });
    const at20 = look("roule", { frame: frame({ t: 20, beatIndex: 2 }), positionRatio: 0 });
    const expected = ((200 + 10 * TUNING.colorRollDegPerSec) % 360 + 360) % 360;

    expect(at10.hue).toBeCloseTo(expected, 6);
    expect(at20.hue).not.toBeCloseTo(at10.hue, 3);
  });

  test("le roulement décale les appareils par leur position", () => {
    const left = look("roule", { positionRatio: 0 });
    const right = look("roule", { positionRatio: 1 });

    expect(right.hue).not.toBe(left.hue);
  });

  test("le chenillard allume les appareils à tour de rôle", () => {
    const left = look("chenillard", {
      frame: frame({ beatPhase: 0.25 }),
      positionRatio: 0,
    });
    const right = look("chenillard", {
      frame: frame({ beatPhase: 0.25 }),
      positionRatio: 1,
    });

    expect(left.dimmerScale).not.toBe(right.dimmerScale);
    for (const value of [left.dimmerScale, right.dimmerScale]) {
      expect(value).toBeGreaterThanOrEqual(TUNING.chaseFloor);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

  test("la respiration reste douce et bornée", () => {
    for (let beatIndex = 0; beatIndex < 16; beatIndex += 1) {
      const result = look("respiration", { frame: frame({ beatIndex, beatPhase: 0.5 }) });

      expect(result.dimmerScale).toBeGreaterThanOrEqual(0.7);
      expect(result.dimmerScale).toBeLessThanOrEqual(1);
      expect(result.lightnessDelta).toBeGreaterThanOrEqual(0);
    }
  });

  test("deux appels identiques donnent la même couleur", () => {
    const input = {
      frame: frame(),
      fixtureIndex: 1,
      positionRatio: 0.3,
      pattern: "roule" as const,
    };

    expect(ambientLook(input)).toEqual(ambientLook(input));
  });
});
