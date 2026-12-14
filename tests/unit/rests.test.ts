/**
 * Tests des repos planifiés et des retraits avant impact (#267).
 *
 * Le plan déduit des fenêtres de repos alignées sur les mesures et des retraits
 * avant les principaux impacts et refrains. Ces cues sont purs, déterministes et
 * partagés par l'écran et le DMX ; le mode réduit et le blackout gardent leur
 * priorité.
 */

import { describe, expect, test } from "bun:test";

import { buildShowPlan, measureBoundaries, restCueAt } from "../../src/core/show";
import { MAX_WITHDRAWAL_BARS, MAX_WITHDRAWAL_SHARE } from "../../src/core/rests";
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

function analysis(overrides: Partial<Analysis> = {}): Analysis {
  const beats = Array.from({ length: DURATION * 2 }, (_, index) => Number((index * BEAT).toFixed(3)));
  const energy = curve((time) => (time >= 8 && time < 12 ? 0.2 : 0.85));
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
    builds: [],
    drops: undefined,
    ...overrides,
  };
}

function onMeasureGrid(grid: readonly number[], time: number): boolean {
  return grid.some((boundary) => Math.abs(boundary - time) < 1e-6);
}

describe("fenêtres de repos", () => {
  test("un creux de deux mesures est identifié et aligné sur la grille", () => {
    const plan = buildShowPlan(analysis(), false);
    const rest = plan.rests.find((window) => window.start === 8 && window.end === 12);

    expect(rest).toBeDefined();
    expect(rest!.bars).toBe(2);
    expect(rest!.source).toBe("creux");
    expect(rest!.depth).toBeGreaterThan(0.3);
    const grid = measureBoundaries(analysis());
    expect(onMeasureGrid(grid, rest!.start)).toBe(true);
    expect(onMeasureGrid(grid, rest!.end)).toBe(true);
    for (const window of plan.rests) {
      expect(onMeasureGrid(grid, window.start)).toBe(true);
      expect(onMeasureGrid(grid, window.end)).toBe(true);
    }
  });

  test("un break quasi silencieux est reconnu comme repos", () => {
    const silent = analysis({
      energy: curve((time) => (time >= 8 && time < 10 ? 0.05 : 0.85)),
    });
    const plan = buildShowPlan(silent, false);
    const rest = plan.rests.find((window) => window.start === 8 && window.end === 10);

    expect(rest).toBeDefined();
    expect(rest!.source).toBe("break");
    expect(rest!.bars).toBe(1);
  });

  test("aucune fenêtre ne dépasse quatre mesures et la part de repos reste bornée", () => {
    const longBreak = analysis({
      energy: curve((time) => (time >= 4 && time < 20 ? 0.1 : 0.85)),
    });
    const plan = buildShowPlan(longBreak, false);

    expect(plan.rests.length).toBeGreaterThan(0);
    for (const window of plan.rests) {
      expect(window.bars).toBeGreaterThanOrEqual(1);
      expect(window.bars).toBeLessThanOrEqual(4);
    }
    const restSeconds = plan.rests.reduce((total, window) => total + (window.end - window.start), 0);
    expect(restSeconds / plan.duration).toBeLessThanOrEqual(0.22 + 1e-6);
  });

  test("un plateau continu ne devient pas un trou permanent", () => {
    const flat = analysis({ energy: curve(() => 0.65) });
    const plan = buildShowPlan(flat, false);
    expect(plan.rests).toHaveLength(0);
  });

  test("une analyse partielle ne déduit pas de repos hors de sa fenêtre", () => {
    const partial = analysis({
      coverage: [12, 32],
      energy: curve((time) => (time >= 16 && time < 18 ? 0.2 : 0.85)),
    });
    const plan = buildShowPlan(partial, false);
    for (const window of plan.rests) {
      expect(window.start).toBeGreaterThanOrEqual(12);
      expect(window.end).toBeLessThanOrEqual(32);
    }
  });
});

describe("retraits avant impact", () => {
  function withDrop(): Analysis {
    return analysis({
      builds: [{ start: 12, end: 16, strength: 0.9 }],
      drops: [{ time: 16, strength: 0.9, source: "return" }],
      energy: curve((time) => (time < 8 ? 0.4 : time >= 8 && time < 12 ? 0.2 : 0.85)),
    });
  }

  test("un retrait précède le drop, aligné sur la mesure et tient jusqu'à l'impact", () => {
    const plan = buildShowPlan(withDrop(), false);
    const cue = plan.withdrawals.find((candidate) => candidate.target === "drop");

    expect(cue).toBeDefined();
    expect(cue!.impact).toBe(16);
    expect(cue!.end).toBe(16);
    expect(cue!.bars).toBeGreaterThanOrEqual(1);
    expect(cue!.bars).toBeLessThanOrEqual(MAX_WITHDRAWAL_BARS);
    expect(cue!.bars).toBe(2);
    expect(measureBoundaries(withDrop()).some((boundary) => Math.abs(boundary - cue!.start) < 1e-6)).toBe(true);
    expect(cue!.start).toBeLessThan(cue!.impact);
  });

  test("le niveau de retrait monte vers le bas avant l'impact puis retombe à zéro", () => {
    const plan = buildShowPlan(withDrop(), false);
    const cue = plan.withdrawals.find((candidate) => candidate.target === "drop")!;
    const before = restCueAt(plan, cue.end - 0.05);
    const impact = restCueAt(plan, cue.impact + 0.01);

    expect(before.withdrawal).toBeGreaterThan(0.4);
    expect(before.withdrawal).toBeLessThanOrEqual(1);
    expect(impact.withdrawal).toBe(0);
  });

  test("un refrain sans remontée d'énergie ne déclenche pas de retrait", () => {
    const breath = analysis({
      beats: Array.from({ length: DURATION * 2 }, (_, index) => Number((index * BEAT).toFixed(3))),
      sections: [
        { start: 0, end: 8, label: "intense", energy: 0.68, kind: "couplet", group: "A", occurrence: 1 },
        { start: 8, end: 24, label: "intense", energy: 0.66, kind: "refrain", group: "B", occurrence: 1 },
        { start: 24, end: 32, label: "calme", energy: 0.4, kind: "outro", group: "A", occurrence: 2 },
      ],
      energy: curve((time) => (time >= 8 && time < 10 ? 0.3 : 0.68)),
    });
    const plan = buildShowPlan(breath, false, undefined, { dramaturgy: true });

    expect(plan.scenes.some((scene) => scene.role === "refrain")).toBe(true);
    expect(plan.withdrawals.filter((cue) => cue.target === "refrain")).toHaveLength(0);
    // Le creux respiratoire peut devenir un repos, jamais un retrait au milieu
    // du refrain.
    for (const cue of plan.withdrawals) {
      expect(cue.start < 8 || cue.start >= 24).toBe(true);
    }
  });

  test("un refrain qui remonte franchement reçoit son retrait", () => {
    const refrain = analysis({
      sections: [
        { start: 0, end: 8, label: "calme", energy: 0.35, kind: "couplet", group: "A", occurrence: 1 },
        { start: 8, end: 24, label: "intense", energy: 0.85, kind: "refrain", group: "B", occurrence: 1 },
        { start: 24, end: 32, label: "calme", energy: 0.4, kind: "outro", group: "A", occurrence: 2 },
      ],
      energy: curve((time) => (time >= 8 && time < 24 ? 0.85 : 0.35)),
    });
    const plan = buildShowPlan(refrain, false, undefined, { dramaturgy: true });
    const cue = plan.withdrawals.find((candidate) => candidate.target === "refrain");

    expect(cue).toBeDefined();
    expect(cue!.end).toBe(8);
    expect(cue!.start).toBeLessThan(8);
  });

  test("un drop faible ne prend qu'une mesure, un drop fort deux au plus", () => {
    const weak = analysis({
      builds: [{ start: 12, end: 16, strength: 0.3 }],
      drops: [{ time: 16, strength: 0.3, source: "return" }],
    });
    const weakPlan = buildShowPlan(weak, false);
    const weakCue = weakPlan.withdrawals.find((candidate) => candidate.target === "drop");
    expect(weakCue).toBeDefined();
    expect(weakCue!.bars).toBe(1);
    const strongPlan = buildShowPlan(withDrop(), false);
    for (const cue of strongPlan.withdrawals) {
      expect(cue.bars).toBeGreaterThanOrEqual(1);
      expect(cue.bars).toBeLessThanOrEqual(MAX_WITHDRAWAL_BARS);
    }
  });

  test("la durée totale des retraits reste bornée par MAX_WITHDRAWAL_SHARE", () => {
    const manyDrops = analysis({
      builds: [
        { start: 4, end: 8, strength: 0.9 },
        { start: 12, end: 16, strength: 0.9 },
        { start: 20, end: 24, strength: 0.9 },
      ],
      drops: [
        { time: 8, strength: 0.9, source: "return" },
        { time: 16, strength: 0.9, source: "return" },
        { time: 24, strength: 0.9, source: "return" },
      ],
      energy: curve(() => 0.85),
    });
    const plan = buildShowPlan(manyDrops, false);
    const total = plan.withdrawals.reduce((sum, cue) => sum + (cue.end - cue.start), 0);

    expect(plan.withdrawals.length).toBeGreaterThan(0);
    expect(plan.withdrawals.length).toBeLessThan(3);
    expect(total).toBeLessThanOrEqual(plan.duration * MAX_WITHDRAWAL_SHARE + 1e-6);
  });

  test("le retrait est déterministe et le même à chaque construction", () => {
    const first = buildShowPlan(withDrop(), false);
    const second = buildShowPlan(withDrop(), false);

    expect(first.rests).toEqual(second.rests);
    expect(first.withdrawals).toEqual(second.withdrawals);
    expect(restCueAt(first, 10)).toEqual(restCueAt(second, 10));
  });
});

describe("priorité des garde-fous", () => {
  test("un plan manuel sans repos ni retrait reste utilisable", () => {
    expect(restCueAt({}, 10)).toEqual({ rest: 0, withdrawal: 0 });
    expect(restCueAt({ rests: [], withdrawals: [] }, Number.NaN)).toEqual({
      rest: 0,
      withdrawal: 0,
    });
  });
});
