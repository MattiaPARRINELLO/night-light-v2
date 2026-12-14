/**
 * Tests de l'exposition des repos et retraits à l'écran (#267).
 *
 * L'écran partage les cues du plan avec le DMX : le voile assombrit l'image
 * avant l'impact sans l'éteindre, puis l'impact retrouve toute sa lumière.
 */

import { describe, expect, test } from "bun:test";

import {
  SCREEN_REST_DEPTH,
  SCREEN_WITHDRAWAL_DEPTH,
  frontBlindersBudget,
  screenCueDim,
} from "../../src/core/render";
import { buildShowPlan, restCueAt } from "../../src/core/show";
import type { Analysis, Point } from "../../src/types";

const BPM = 120;
const BEAT = 60 / BPM;
const DURATION = 32;

function curve(value: (time: number) => number): Point[] {
  const points: Point[] = [];
  for (let index = 0; index <= DURATION * 4; index += 1) {
    const time = index / 4;
    points.push([time, value(time)]);
  }
  return points;
}

function analysis(): Analysis {
  const beats = Array.from({ length: DURATION * 2 }, (_, index) => Number((index * BEAT).toFixed(3)));
  const energy = curve((time) => (time < 8 ? 0.4 : time < 12 ? 0.2 : 0.85));
  return {
    schema: 2,
    duration: DURATION,
    tempo: BPM,
    meter: 4,
    beatCount: beats.length,
    beatPeriod: BEAT,
    beats,
    onsets: beats,
    pulses: beats,
    energy,
    bass: energy,
    mid: energy,
    high: energy,
    sections: [],
    builds: [{ start: 12, end: 16, strength: 0.9 }],
    drops: [{ time: 16, strength: 0.9, source: "return" }],
  };
}

describe("voile de repos et de retrait sur l'écran", () => {
  test("le retrait assombrit l'écran avant l'impact, puis l'impact remonte", () => {
    const plan = buildShowPlan(analysis(), false);
    const cue = plan.withdrawals.find((candidate) => candidate.target === "drop")!;
    const before = restCueAt(plan, cue.end - 0.05);
    const impact = restCueAt(plan, cue.impact + 0.01);
    const dimBefore = screenCueDim(before.rest, before.withdrawal, false);
    const dimImpact = screenCueDim(impact.rest, impact.withdrawal, false);

    expect(dimBefore).toBeGreaterThan(0.2);
    expect(dimImpact).toBe(0);
  });

  test("un repos produit un voile borné et jamais un écran noir", () => {
    expect(screenCueDim(1, 0, false)).toBeCloseTo(SCREEN_REST_DEPTH, 6);
    expect(screenCueDim(0, 1, false)).toBeCloseTo(SCREEN_WITHDRAWAL_DEPTH, 6);
    expect(SCREEN_REST_DEPTH).toBeLessThan(1);
    expect(SCREEN_WITHDRAWAL_DEPTH).toBeLessThan(1);
    expect(screenCueDim(0, 0, false)).toBe(0);
  });

  test("le mode réduit annule le voile", () => {
    expect(screenCueDim(1, 1, true)).toBe(0);
  });

  test("les blinders de face suivent le même facteur que le voile", () => {
    const plein = frontBlindersBudget(0.9, 1, 0);
    const atténué = frontBlindersBudget(0.9, 1, screenCueDim(1, 0, false));

    expect(plein).toBeCloseTo(0.9, 6);
    expect(atténué).toBeLessThan(plein);
    expect(atténué).toBeCloseTo(0.9 * (1 - SCREEN_REST_DEPTH), 6);
    expect(frontBlindersBudget(0.9, 1, 1)).toBe(0);
    expect(frontBlindersBudget(0.9, 0, 0)).toBe(0);
  });
});
