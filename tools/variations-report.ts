#!/usr/bin/env bun
/**
 * Mesure des variations planifiées par cue (#275).
 *
 * Sur le corpus de référence et plusieurs graines, calcule :
 * - l'histogramme des familles de variation ;
 * - la part des variations qui recouvrent un repos ou un retrait (doit être 0) ;
 * - la part des variations dont les bornes tombent sur une phrase ou une mesure ;
 * - l'écart minimal entre la fin d'une variation et le début de la suivante ;
 * - la durée minimale et maximale d'une fenêtre de variation.
 *
 *     bun tools/variations-report.ts
 *     bun tools/variations-report.ts --seeds 20
 */

import { measureBoundaries } from "../src/core/rests";
import { buildShowPlan } from "../src/core/show";
import { corpusAnalyses } from "../tests/support/corpus";
import type { Analysis } from "../src/types";

function parseSeeds(): number {
  const args = process.argv.slice(2);
  const index = args.indexOf("--seeds");
  const parsed = index >= 0 ? Number(args[index + 1]) : 10;
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 10;
}

function boundaryList(
  plan: ReturnType<typeof buildShowPlan>,
  analysis: Analysis,
): number[] {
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

function onBoundary(time: number, boundaries: readonly number[]): boolean {
  return boundaries.some((boundary) => Math.abs(boundary - time) <= 0.002);
}

function main(): void {
  const seeds = parseSeeds();
  const tracks = corpusAnalyses();
  const histogram: Record<string, number> = {};
  let variations = 0;
  let overlapping = 0;
  let onGrid = 0;
  let minGap = Number.POSITIVE_INFINITY;
  let minDuration = Number.POSITIVE_INFINITY;
  let maxDuration = 0;
  for (const track of tracks) {
    const boundariesCache = new Map<number, number[]>();
    for (let seed = 1; seed <= seeds; seed += 1) {
      const plan = buildShowPlan(track.analysis, false, seed);
      let boundaries = boundariesCache.get(seed);
      if (boundaries === undefined) {
        boundaries = boundaryList(plan, track.analysis);
        boundariesCache.set(seed, boundaries);
      }
      let previousEnd: number | null = null;
      for (const cue of plan.score?.cues ?? []) {
        const variation = cue.variation;
        if (variation === null) continue;
        variations += 1;
        histogram[variation.family] = (histogram[variation.family] ?? 0) + 1;
        const duration = variation.end - variation.start;
        minDuration = Math.min(minDuration, duration);
        maxDuration = Math.max(maxDuration, duration);
        if (onBoundary(variation.start, boundaries) && onBoundary(variation.end, boundaries)) {
          onGrid += 1;
        }
        for (const rest of plan.rests) {
          if (variation.start < rest.end - 0.002 && variation.end > rest.start + 0.002) {
            overlapping += 1;
          }
        }
        for (const withdrawal of plan.withdrawals) {
          if (
            variation.start < withdrawal.end - 0.002 &&
            variation.end > withdrawal.start + 0.002
          ) {
            overlapping += 1;
          }
        }
        if (previousEnd !== null) minGap = Math.min(minGap, variation.start - previousEnd);
        previousEnd = variation.end;
      }
    }
  }
  const sorted = Object.fromEntries(
    Object.entries(histogram).sort(([left], [right]) => left.localeCompare(right)),
  );
  const report = {
    tracks: tracks.length,
    seeds,
    variations,
    restShare: variations === 0 ? 0 : overlapping / variations,
    boundaryShare: variations === 0 ? 0 : onGrid / variations,
    minGapSec: Number.isFinite(minGap) ? Number(minGap.toFixed(3)) : null,
    minDurationSec: Number.isFinite(minDuration) ? Number(minDuration.toFixed(3)) : null,
    maxDurationSec: Number(maxDuration.toFixed(3)),
    families: Object.keys(histogram).length,
    histogram: sorted,
  };
  console.log(JSON.stringify(report, null, 2));
}

main();
