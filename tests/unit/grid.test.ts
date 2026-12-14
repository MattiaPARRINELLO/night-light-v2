import { describe, expect, test } from "bun:test";

import {
  CUE_SNAP_TOLERANCE_BEATS,
  GRID_CONFIDENCE_THRESHOLD,
  barStarts,
  buildShowPlan,
  musicalGridAt,
  phraseConfidence,
  phraseStarts,
} from "../../src/core/show";
import { gridPhraseStarts, snapToGrid, usableGrid } from "../../src/core/grid";
import { createTrackView } from "../../src/core/view";
import type { Analysis, AnalysisGrid } from "../../src/types";

function analysis(overrides: Partial<Analysis> = {}): Analysis {
  return {
    schema: 2,
    duration: 64,
    tempo: 120,
    meter: 4,
    beatCount: 128,
    beatPeriod: 0.5,
    beats: Array.from({ length: 128 }, (_, index) => index * 0.5),
    onsets: [],
    energy: [
      [0, 0.4],
      [64, 0.4],
    ],
    bass: [
      [0, 0.4],
      [64, 0.4],
    ],
    mid: [
      [0, 0.4],
      [64, 0.4],
    ],
    high: [
      [0, 0.3],
      [64, 0.3],
    ],
    sections: [],
    builds: [],
    ...overrides,
  };
}

function grid(overrides: Partial<AnalysisGrid> = {}): AnalysisGrid {
  const bars = Array.from({ length: 32 }, (_, index) => 0.5 + index * 2);
  return {
    confidence: 0.86,
    stable: true,
    downbeat: 0.5,
    downbeatIndex: 1,
    barPeriod: 2,
    meter: 4,
    bars,
    phrases: {
      "4": bars.filter((_, index) => index % 4 === 0),
      "8": bars.filter((_, index) => index % 8 === 0),
      "16": bars.filter((_, index) => index % 16 === 0),
    },
    phraseConfidence: { "4": 0.82, "8": 0.7, "16": 0.6 },
    ...overrides,
  };
}

describe("grille de mesures et de phrases", () => {
  test("une grille fiable décale les repères sur le downbeat estimé", () => {
    const g = grid();
    const data = analysis({ grid: g });
    expect(barStarts(data)).toEqual(g.phrases["4"]);
    expect(phraseStarts(data, "4")).toEqual(g.phrases["4"]);
    expect(phraseStarts(data, "8")).toEqual(g.phrases["8"]);
    expect(phraseStarts(data, "16")).toEqual(g.phrases["16"]);
    expect(phraseConfidence(data, "4")).toBe(0.82);
  });

  test("la grille musicale compte les mesures depuis le downbeat", () => {
    const g = grid();
    const data = analysis({ grid: g });
    const plan = buildShowPlan(data, false);
    const atDownbeat = musicalGridAt(plan, data, 0.5);
    expect(atDownbeat.beatInBar).toBe(0);
    expect(atDownbeat.barIndex).toBe(0);
    expect(atDownbeat.phraseIndex).toBe(0);
    // Une mesure plus tard : mesure 1, premier temps.
    const nextBar = musicalGridAt(plan, data, 2.5);
    expect(nextBar.beatInBar).toBe(0);
    expect(nextBar.barIndex).toBe(1);
    // Deux temps après le downbeat : temps 2 de la mesure 0.
    const thirdBeat = musicalGridAt(plan, data, 1.5);
    expect(thirdBeat.beatInBar).toBe(2);
    expect(thirdBeat.barIndex).toBe(0);
  });

  test("une confiance faible ou un tempo instable retombe sur l'ancienne grille", () => {
    const beats = Array.from({ length: 48 }, (_, index) => index * 0.5);
    const fallback = beats.filter((_, index) => index % 16 === 0);
    const basse = analysis({
      beats,
      grid: grid({ confidence: GRID_CONFIDENCE_THRESHOLD - 0.01 }),
    });
    const instable = analysis({ beats, grid: grid({ stable: false }) });
    const ancienne = analysis({ beats });
    expect(barStarts(basse)).toEqual(fallback);
    expect(barStarts(instable)).toEqual(fallback);
    expect(barStarts(ancienne)).toEqual(fallback);
    expect(usableGrid(basse)).toBeNull();
    expect(gridPhraseStarts(basse, "4")).toEqual([]);
    expect(phraseConfidence(basse, "4")).toBe(0);
  });

  test("sans grille, les phrases 8 et 16 dérivent des phrases de 4 mesures", () => {
    const beats = Array.from({ length: 64 }, (_, index) => index * 0.5);
    const data = analysis({ beats });
    const base = barStarts(data);
    expect(phraseStarts(data, "4")).toEqual(base);
    expect(phraseStarts(data, "8")).toEqual(base.filter((_, index) => index % 2 === 0));
    expect(phraseStarts(data, "16")).toEqual(base.filter((_, index) => index % 4 === 0));
  });

  test("les frontières et les cues s'ancrent sur la grille quand elle est fiable", () => {
    const data = analysis({
      duration: 60,
      beats: Array.from({ length: 120 }, (_, index) => 0.5 + index * 0.5),
      grid: grid({
        bars: Array.from({ length: 30 }, (_, index) => 0.5 + index * 2),
        phrases: {
          "4": Array.from({ length: 8 }, (_, index) => 0.5 + index * 8),
          "8": Array.from({ length: 4 }, (_, index) => 0.5 + index * 16),
          "16": [0.5, 32.5],
        },
      }),
      sections: [{ start: 20.2, end: 60, label: "intense", energy: 0.8 }],
      builds: [{ start: 28, end: 30.45, strength: 0.9 }],
    });
    const plan = buildShowPlan(data, false);
    const sectionScene = plan.scenes.find((scene) => scene.reason === "section");
    expect(sectionScene?.start).toBeCloseTo(20.5, 3);
    const buildScene = plan.scenes.find((scene) => scene.reason === "build");
    expect(buildScene?.start).toBeCloseTo(30.5, 3);
    // Les fondus sont quantifiés en croches de la mesure (2 s / 8 = 0,25 s).
    for (const scene of plan.scenes) {
      if (scene.reason === "drop") continue;
      expect(Math.abs(scene.fadeIn / 0.25 - Math.round(scene.fadeIn / 0.25))).toBeLessThan(1e-6);
      expect(scene.fadeIn).toBeLessThanOrEqual(2);
      expect(Math.abs(scene.fadeOut / 0.25 - Math.round(scene.fadeOut / 0.25))).toBeLessThan(
        1e-6,
      );
    }
  });

  test("une grille peu fiable ne déplace ni frontière ni fondu", () => {
    const data = analysis({
      sections: [{ start: 20.2, end: 64, label: "intense", energy: 0.8 }],
      grid: grid({ confidence: 0.2 }),
    });
    const plan = buildShowPlan(data, false);
    const sectionScene = plan.scenes.find((scene) => scene.reason === "section");
    expect(sectionScene?.start).toBeCloseTo(20.2, 3);
    expect(plan.scenes.some((scene) => Math.abs(scene.fadeIn - 1.2) < 1e-6)).toBe(true);
  });

  test("le cue de début de phrase suit la grille fiable", () => {
    const g = grid();
    const data = analysis({ grid: g });
    const view = createTrackView(data);
    expect(view.phraseStartAt(9.2, 16)).toBe(8.5);
    expect(view.phraseStartAt(8.5, 16)).toBe(8.5);
    // Un niveau sans grille (2 mesures = 8 temps) garde le calcul historique.
    const legacy = createTrackView(analysis({ beats: Array.from({ length: 32 }, (_, i) => i * 0.5) }));
    expect(legacy.phraseStartAt(4.2, 8)).toBe(4);
  });

  test("le recalage d'un drop reste borné à un quart de temps", () => {
    const bars = Array.from({ length: 30 }, (_, index) => 0.5 + index * 2);
    const data = analysis({
      duration: 60,
      beats: Array.from({ length: 120 }, (_, index) => 0.5 + index * 0.5),
      grid: grid({
        bars,
        phrases: {
          "4": bars.filter((_, index) => index % 4 === 0),
          "8": bars.filter((_, index) => index % 8 === 0),
          "16": bars.filter((_, index) => index % 16 === 0),
        },
      }),
      drops: [
        { time: 38.4, strength: 0.9 },
        { time: 45.1, strength: 0.8 },
        { time: 52.3, strength: 0.7 },
      ],
    });
    const plan = buildShowPlan(data, false);
    const drops = plan.scenes.filter((scene) => scene.reason === "drop");
    const tolerance = data.beatPeriod * CUE_SNAP_TOLERANCE_BEATS;
    expect(tolerance).toBeCloseTo(0.125, 6);
    for (const drop of data.drops ?? []) {
      const scene = drops.find((candidate) => Math.abs(candidate.start - drop.time) <= tolerance);
      expect(scene).toBeDefined();
      expect(Math.abs(scene!.start - drop.time)).toBeLessThanOrEqual(tolerance + 1e-9);
    }
    // Proche d'une mesure : recalé sur la mesure à 0,1 s (38,5 s).
    expect(drops.some((scene) => Math.abs(scene.start - 38.5) < 1e-6)).toBe(true);
    // Proche d'un temps fort hors mesure : recalé sur le temps (45,0 s).
    expect(drops.some((scene) => Math.abs(scene.start - 45.0) < 1e-6)).toBe(true);
    // Trop loin de la grille (0,2 s > 0,125 s) : le cue n'est pas déplacé.
    expect(drops.some((scene) => Math.abs(scene.start - 52.3) < 1e-6)).toBe(true);
  });

  test("snapToGrid ne déplace jamais au-delà de la tolérance", () => {
    expect(snapToGrid(10.4, [10, 12], 0.5)).toBe(10);
    expect(snapToGrid(10.8, [10, 12], 0.5)).toBe(10.8);
  });
});
