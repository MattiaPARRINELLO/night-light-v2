/**
 * Tests de détection des kicks doublés.
 *
 * Le flash de doublé ne doit sortir que sur deux frappes rapprochées, pas sur
 * le tempo normal. Le côté alterne à chaque temps fort pour que deux kicks
 * consécutifs se répondent.
 */

import { describe, expect, test } from "bun:test";

import { doubleKickFor, fixtureSide, kickApplies } from "../../src/core/dmx/kick";
import type { FrameState } from "../../src/core/families/types";
import type { Palette } from "../../src/core/show";

function palette(): Palette {
  return { name: "test", hue: 200, accent: 20, spread: 40, saturation: 0.8, lightness: 0.6 };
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
    beat: 1,
    beatPhase: 0,
    beatIndex: 20,
    beatAge: 0,
    beatGap: 0.25,
    beatGapAverage: 0.5,
    build: 0,
    buildStrength: 0,
    drop: 0,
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

describe("doubleKickFor", () => {
  test("détecte deux kicks plus rapprochés que le tempo", () => {
    const kick = doubleKickFor(frame());

    expect(kick.active).toBe(true);
    expect(kick.strength).toBeGreaterThan(0.5);
  });

  test("ignore un écart normal", () => {
    expect(doubleKickFor(frame({ beatGap: 0.5 })).active).toBe(false);
  });

  test("ignore une frappe déjà ancienne", () => {
    expect(doubleKickFor(frame({ beatAge: 0.4 })).active).toBe(false);
  });

  test("sans moyenne connue, l'écart absolu suffit", () => {
    expect(doubleKickFor(frame({ beatGapAverage: 0 })).active).toBe(true);
    expect(doubleKickFor(frame({ beatGap: 0.8, beatGapAverage: 0 })).active).toBe(false);
  });

  test("alterne le côté avec le numéro de temps fort", () => {
    const pair = doubleKickFor(frame({ beatIndex: 20 }));
    const impair = doubleKickFor(frame({ beatIndex: 21 }));

    expect(pair.side).toBe(-1);
    expect(impair.side).toBe(1);
  });

  test("la force suit l'attaque et ne dépasse jamais 1", () => {
    expect(doubleKickFor(frame({ beat: 0, bass: 0 })).active).toBe(false);
    expect(doubleKickFor(frame({ beat: 1, bass: 1 })).strength).toBeLessThanOrEqual(1);
  });

  test("la frappe retombe pendant la fenêtre du doublé", () => {
    const debut = doubleKickFor(frame({ beatAge: 0 }));
    const tard = doubleKickFor(frame({ beatAge: 0.12 }));

    expect(tard.active).toBe(true);
    expect(tard.strength).toBeLessThan(debut.strength);
  });
});

describe("fixtureSide", () => {
  test("range les appareils à gauche, à droite ou au centre", () => {
    expect(fixtureSide(-3)).toBe(-1);
    expect(fixtureSide(3)).toBe(1);
    expect(fixtureSide(0)).toBe(0);
  });
});

describe("kickApplies", () => {
  test("un appareil du côté frappé reçoit le flash, l'autre non", () => {
    const kick = doubleKickFor(frame({ beatIndex: 20 }));

    expect(kickApplies(kick, -1)).toBe(true);
    expect(kickApplies(kick, 1)).toBe(false);
    // Un appareil au centre reçoit les deux côtés.
    expect(kickApplies(kick, 0)).toBe(true);
  });
});
