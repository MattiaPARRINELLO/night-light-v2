/**
 * Tests des variations planifiées par cue (#275).
 *
 * Chaque scène porte au plus une variation, dans le pool thématique de la
 * scène, calée sur une frontière de phrase ou de mesure, jamais pendant un
 * repos ou un retrait. Le tirage reste déterministe et varié d'un morceau à
 * l'autre.
 */

import { describe, expect, test } from "bun:test";

import { cueVariationStrength, variationStrength } from "../../src/core/render";
import { measureBoundaries, restCueAt } from "../../src/core/rests";
import { buildShowScore, MIN_VARIATION_SPAN } from "../../src/core/score";
import { buildShowPlan, FAMILY_LABELS, type ShowPlan } from "../../src/core/show";
import { corpusAnalyses } from "../support/corpus";
import type { Analysis } from "../../src/types";

const tracks = corpusAnalyses();

function boundariesOf(plan: ShowPlan, analysis: Analysis): number[] {
  const values = new Set<number>([0, Number(plan.duration.toFixed(3))]);
  for (const time of plan.barStarts) values.add(Number(time.toFixed(3)));
  for (const time of measureBoundaries(analysis)) values.add(Number(time.toFixed(3)));
  const grid = analysis.grid;
  if (grid !== undefined) {
    for (const level of ["4", "8", "16"] as const) {
      for (const time of grid.phrases[level] ?? []) values.add(Number(time.toFixed(3)));
    }
  }
  return [...values];
}

function isOnBoundary(time: number, boundaries: readonly number[]): boolean {
  return boundaries.some((boundary) => Math.abs(boundary - time) <= 0.002);
}

describe("variations planifiées par cue", () => {
  test("chaque cue porte une variation ou null, bornée au cue et liée à une famille", () => {
    for (const track of tracks) {
      const plan = buildShowPlan(track.analysis, false);
      const score = plan.score!;
      for (const cue of score.cues) {
        const variation = cue.variation ?? null;
        if (variation === null) continue;
        expect(variation.family).toBe(plan.scenes[cue.sceneIndex]!.variant);
        expect(variation.start).toBeGreaterThanOrEqual(cue.start - 0.002);
        expect(variation.end).toBeLessThanOrEqual(cue.end + 0.002);
        expect(variation.end).toBeGreaterThan(variation.start);
        expect(Object.keys(FAMILY_LABELS)).toContain(variation.family);
        expect(Number.isFinite(variation.phraseIndex)).toBe(true);
      }
    }
  });

  test("aucune variation sur une scène de moins de 8 s", () => {
    for (const track of tracks) {
      const plan = buildShowPlan(track.analysis, false);
      const score = plan.score!;
      for (let index = 0; index < score.cues.length; index += 1) {
        const cue = score.cues[index]!;
        const scene = plan.scenes[cue.sceneIndex]!;
        if (scene.end - scene.start < MIN_VARIATION_SPAN) {
          expect(cue.variation ?? null).toBeNull();
        }
      }
    }
  });

  test("les variations tombent sur des frontières de phrase ou de mesure", () => {
    for (const track of tracks) {
      for (let seed = 1; seed <= 8; seed += 1) {
        const plan = buildShowPlan(track.analysis, false, seed);
        const allowed = boundariesOf(plan, track.analysis);
        for (const cue of plan.score!.cues) {
          const variation = cue.variation ?? null;
          if (variation === null) continue;
          expect(isOnBoundary(variation.start, allowed), track.name).toBe(true);
          expect(isOnBoundary(variation.end, allowed), track.name).toBe(true);
        }
      }
    }
  });

  test("aucune variation ne recouvre un repos ou un retrait", () => {
    for (const track of tracks) {
      for (let seed = 1; seed <= 8; seed += 1) {
        const plan = buildShowPlan(track.analysis, false, seed);
        const score = plan.score!;
        for (const cue of score.cues) {
          const variation = cue.variation ?? null;
          if (variation === null) continue;
          for (const rest of plan.rests) {
            expect(
              variation.start < rest.end - 0.002 && variation.end > rest.start + 0.002,
              `${track.name} variation dans un repos`,
            ).toBe(false);
          }
          for (const withdrawal of plan.withdrawals) {
            expect(
              variation.start < withdrawal.end - 0.002 &&
                variation.end > withdrawal.start + 0.002,
              `${track.name} variation dans un retrait`,
            ).toBe(false);
          }
        }
        // Contrôle temporel : pendant un repos ou un retrait actif, l'enveloppe
        // de la variation du cue courant est strictement nulle.
        for (const rest of plan.rests) {
          for (let step = 1; step <= 5; step += 1) {
            const t = rest.start + ((rest.end - rest.start) * step) / 6;
            const cue = score.cues.find((candidate) => candidate.start <= t && t < candidate.end);
            expect(cueVariationStrength(cue?.variation ?? null, t)).toBe(0);
          }
        }
        for (const withdrawal of plan.withdrawals) {
          for (let step = 1; step <= 5; step += 1) {
            const t = withdrawal.start + ((withdrawal.end - withdrawal.start) * step) / 6;
            const cue = score.cues.find((candidate) => candidate.start <= t && t < candidate.end);
            expect(cueVariationStrength(cue?.variation ?? null, t)).toBe(0);
          }
        }
      }
    }
  });

  test("le tirage est déterministe et varie entre morceaux et graines", () => {
    const signatures = new Set<string>();
    const familles = new Set<string>();
    for (const track of tracks) {
      const first = buildShowPlan(track.analysis, false, 42).score!;
      const second = buildShowPlan(track.analysis, false, 42).score!;
      expect(second.cues).toEqual(first.cues);
      for (const seed of [1, 7, 42]) {
        const plan = buildShowPlan(track.analysis, false, seed);
        for (const cue of plan.score!.cues) {
          const variation = cue.variation ?? null;
          if (variation === null) continue;
          familles.add(variation.family);
          signatures.add(
            `${seed}|${variation.family}|${variation.start.toFixed(2)}|${variation.end.toFixed(2)}`,
          );
        }
      }
    }
    expect(familles.size).toBeGreaterThanOrEqual(8);
    expect(signatures.size).toBeGreaterThanOrEqual(15);
  });

  test("variationStrength suit la fenêtre du cue planifié et l'ancienne hors partition", () => {
    const plan = buildShowPlan(tracks[0]!.analysis, false, 3);
    const cue = plan.score!.cues.find((candidate) => (candidate.variation ?? null) !== null);
    expect(cue).toBeDefined();
    const variation = cue!.variation!;
    const scene = plan.scenes[cue!.sceneIndex]!;
    const middle = (variation.start + variation.end) / 2;
    expect(variationStrength(scene, variation.start, variation)).toBe(0);
    expect(variationStrength(scene, variation.end, variation)).toBe(0);
    expect(variationStrength(scene, middle, variation)).toBeCloseTo(1, 2);
    expect(variationStrength(scene, middle, null)).toBe(0);
    // Sans cue planifié, le repli historique reste disponible pour le studio.
    const legacyScene = { ...scene, start: 0, end: 10 };
    expect(variationStrength(legacyScene, 5)).toBeGreaterThan(0);
    expect(variationStrength(legacyScene, 0)).toBe(0);
  });

  test("un plan manuel sans repos ni retrait garde ses variations calées", () => {
    const track = tracks[0]!;
    const base = buildShowPlan(track.analysis, false);
    const scene = { ...base.scenes[0]!, start: 0, end: 32 };
    const plan: ShowPlan = {
      ...base,
      scenes: [scene],
      rests: [],
      withdrawals: [],
      duration: Math.max(base.duration, 32),
    };
    delete plan.score;
    const score = buildShowScore(plan, track.analysis);
    const variation = score.cues[0]!.variation ?? null;
    expect(variation).not.toBeNull();
    expect(variation!.start).toBeGreaterThanOrEqual(0);
    expect(variation!.end).toBeLessThanOrEqual(32);
    expect(restCueAt(plan, variation!.end)).toEqual({ rest: 0, withdrawal: 0 });
  });
});
