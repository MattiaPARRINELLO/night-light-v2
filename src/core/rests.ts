/**
 * Repos planifiés et retraits avant les grands moments (#267).
 *
 * Le contraste d'un spectacle ne vient pas seulement de ce qu'on allume : il
 * vient aussi de ce qu'on retire. Ce module déduit des fenêtres de repos de une
 * à quatre mesures à partir des creux et des breaks du morceau, puis place des
 * retraits de une ou deux mesures juste avant les principaux impacts et refrains.
 *
 * Tout est une fonction pure de l'analyse et de la grille de mesures : aucun
 * état accumulé, aucun aléa. Les fenêtres sont des données du plan partagées par
 * l'écran et le DMX, qui décident chacun de la profondeur à leur appliquer.
 */

import type { Analysis, Point } from "../types";
import { clamp01, lowerBound, sampleAt, smoothstep } from "./series";

/** Origine d'une fenêtre de repos : creux d'énergie ou break quasi silencieux. */
export type RestSource = "creux" | "break";

/** Fenêtre de repos planifiée, alignée sur deux débuts de mesure. */
export interface RestWindow {
  /** Début, sur un début de mesure. */
  start: number;
  /** Fin, sur un début de mesure. */
  end: number;
  /** Durée en mesures entières, de 1 à 4. */
  bars: number;
  /** Profondeur du repos, 0..1. */
  depth: number;
  source: RestSource;
}

/** Grand moment précédé par un retrait. */
export type WithdrawalTarget = "drop" | "refrain";

/** Retrait planifié avant un impact ou un refrain. */
export interface WithdrawalCue {
  /** Début du retrait, sur un début de mesure. */
  start: number;
  /** Fin du retrait : l'instant visé, où l'impact reprend toute la lumière. */
  end: number;
  /** Instant musical visé (le début réel de la scène d'impact ou de refrain). */
  impact: number;
  /** Nombre de mesures couvertes par le retrait, de 1 à 2. */
  bars: number;
  /** Profondeur du retrait, 0..1. */
  depth: number;
  target: WithdrawalTarget;
}

/** Moment candidat à un retrait, décrit par le plan sans dépendre de ses types. */
export interface WithdrawalMoment {
  start: number;
  end: number;
  role: WithdrawalTarget;
  /** Force du moment, 0..1 (force du drop ou intensité du refrain). */
  strength: number;
}

/** Niveau de repos et de retrait à un instant donné, 0..1 chacun. */
export interface RestCue {
  rest: number;
  withdrawal: number;
}

export const MAX_REST_BARS = 4;
export const MIN_REST_BARS = 1;
export const MAX_WITHDRAWAL_BARS = 2;
/** Part maximale du morceau laissée en repos planifié. */
export const MAX_REST_SHARE = 0.22;
/** Part maximale du morceau pendant laquelle un retrait peut être actif. */
export const MAX_WITHDRAWAL_SHARE = 0.14;
/** Rampe d'entrée et de sortie d'une fenêtre de repos, en secondes. */
export const REST_EDGE_SEC = 0.12;

/** Profondeur minimale d'un repos ou d'un retrait, pour rester lisible. */
const MIN_DEPTH = 0.3;
/** Écart minimal entre un creux et son contexte pour parler de repos. */
const REST_CONTRAST = 0.1;

/**
 * Débuts de mesure du morceau, suivis de la fin de la dernière mesure.
 *
 * Les temps forts réels servent de grille dès qu'ils sont exploitables : on
 * garde un temps sur `meter`. Une analyse plus ancienne, sans temps forts,
 * retombe sur une grille régulière calée sur le tempo et la métrique.
 */
export function measureBoundaries(analysis: Analysis): number[] {
  const duration = Math.max(analysis.duration, 0.001);
  const meter = analysis.meter === 3 ? 3 : 4;
  const beatPeriod = analysis.beatPeriod > 0 ? analysis.beatPeriod : 0.5;
  const beats = analysis.beats;
  const boundaries: number[] = [];

  if (beats.length >= meter) {
    for (let index = 0; index < beats.length; index += meter) {
      const time = beats[index];
      if (time === undefined || !Number.isFinite(time) || time < 0) continue;
      if (time >= duration - 1e-4) break;
      const previous = boundaries[boundaries.length - 1];
      if (previous === undefined || time > previous + 1e-3) boundaries.push(time);
    }
  }

  if (boundaries.length < 2) {
    boundaries.length = 0;
    const step = Math.max(0.1, beatPeriod * meter);
    for (let time = 0; time < duration - 1e-4; time += step) {
      boundaries.push(Number(time.toFixed(6)));
    }
  } else {
    // Un morceau dont les premiers temps forts détectés arrivent après une
    // intro silencieuse ne doit pas produire une première mesure de 14 s :
    // on prolonge la grille vers le début avec le pas de la première mesure.
    const first = boundaries[0]!;
    const step =
      boundaries.length >= 2
        ? boundaries[1]! - first
        : Math.max(0.1, beatPeriod * meter);
    if (first > 1e-3 && step > 1e-3) {
      const before: number[] = [];
      let cursor = first - step;
      while (cursor > 1e-3) {
        before.unshift(Number(cursor.toFixed(6)));
        cursor -= step;
      }
      boundaries.unshift(...before);
    }
  }

  if (boundaries.length === 0 || boundaries[0]! > 1e-3) boundaries.unshift(0);
  const last = boundaries[boundaries.length - 1] ?? 0;
  if (duration > last + 1e-4) boundaries.push(duration);
  return boundaries;
}

/** Énergie moyenne sur un intervalle, par échantillonnage de la courbe. */
function meanEnergy(analysis: Analysis, start: number, end: number): number {
  const points = analysis.energy;
  if (end <= start) return sampleAt(points, start);
  if (points.length === 0) return 0.3;
  let index = lowerBound(points, start);
  if (index < 0) index = 0;
  let sum = 0;
  let count = 0;
  for (let cursor = index; cursor < points.length; cursor += 1) {
    const point: Point | undefined = points[cursor];
    if (point === undefined) break;
    if (point[0] >= end) break;
    if (point[0] < start) continue;
    sum += point[1];
    count += 1;
  }
  return count > 0 ? sum / count : sampleAt(points, (start + end) / 2);
}

/** Quantile d'une liste de nombres, sans muter l'entrée. */
function quantile(values: readonly number[], ratio: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * ratio)));
  return sorted[index] ?? 0;
}

interface BarCell {
  start: number;
  end: number;
  energy: number;
  /** Vrai si la mesure tombe dans un moment fort qu'un repos ne doit pas trouer. */
  protectedBar: boolean;
}

/**
 * Détecte les fenêtres de repos du morceau.
 *
 * Une mesure est d'abord retenue comme basse par rapport au haut du morceau,
 * puis le groupe de mesures froides n'est conservé que s'il tranche vraiment
 * avec ce qui l'entoure. Un long plateau doucement décroissant ne devient donc
 * pas un trou, alors qu'un break ou un creux franc donne une fenêtre de 1 à 4
 * mesures. La durée totale en repos est plafonnée pour que le show garde sa
 * matière.
 */
export function detectRestWindows(
  analysis: Analysis,
  protectedRanges: ReadonlyArray<readonly [number, number]> = [],
): RestWindow[] {
  const boundaries = measureBoundaries(analysis);
  if (boundaries.length < 3) return [];
  const duration = Math.max(analysis.duration, 0.001);
  const coverage = analysis.coverage;
  const coverStart = coverage === undefined ? 0 : Math.max(0, Math.min(coverage[0], coverage[1]));
  const coverEnd =
    coverage === undefined ? duration : Math.min(duration, Math.max(coverage[0], coverage[1]));

  const cells: BarCell[] = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const start = boundaries[index]!;
    const end = boundaries[index + 1]!;
    if (end <= start) continue;
    const mid = (start + end) / 2;
    if (mid < coverStart || mid > coverEnd) continue;
    const protectedBar = protectedRanges.some(
      ([from, to]) => Math.min(end, to) - Math.max(start, from) > 1e-4,
    );
    const from = Math.max(start, coverStart);
    const to = Math.min(end, coverEnd);
    cells.push({
      start,
      end,
      energy: to > from ? meanEnergy(analysis, from, to) : meanEnergy(analysis, start, end),
      protectedBar,
    });
  }
  if (cells.length < 2) return [];

  const reference = quantile(
    cells.map((cell) => cell.energy),
    0.75,
  );
  const lowCeiling = Math.min(0.65, reference * 0.78);
  const low = cells.map(
    (cell) =>
      !cell.protectedBar &&
      ((cell.energy <= lowCeiling && reference - cell.energy >= REST_CONTRAST) ||
        cell.energy <= 0.12),
  );

  const candidates: RestWindow[] = [];
  let index = 0;
  while (index < cells.length) {
    if (!low[index]) {
      index += 1;
      continue;
    }
    let endIndex = index;
    while (endIndex + 1 < cells.length && low[endIndex + 1]) endIndex += 1;
    const group = cells.slice(index, endIndex + 1);
    const before = cells.slice(Math.max(0, index - 2), index);
    const after = cells.slice(endIndex + 1, endIndex + 3);
    const beforeMean = before.length > 0 ? averageEnergy(before) : Number.NaN;
    const afterMean = after.length > 0 ? averageEnergy(after) : Number.NaN;
    const context = Number.isFinite(beforeMean) && Number.isFinite(afterMean)
      ? Math.max(beforeMean, afterMean)
      : Number.isFinite(beforeMean)
        ? beforeMean
        : afterMean;
    if (!Number.isFinite(context)) {
      index = endIndex + 1;
      continue;
    }
    const barLength = Math.max(group[0]!.end - group[0]!.start, 0.001);
    const budgetBars = Math.max(1, Math.floor((duration * MAX_REST_SHARE) / barLength));
    const span = Math.min(MAX_REST_BARS, group.length, budgetBars);
    const best = bestSegment(group, span);
    const energy = averageEnergy(best);
    if (context - energy < REST_CONTRAST && energy > 0.1) {
      index = endIndex + 1;
      continue;
    }
    const first = best[0]!;
    const last = best[best.length - 1]!;
    const depth = clamp01(Math.max(MIN_DEPTH, (context - energy) / Math.max(context, 0.15)));
    candidates.push({
      start: first.start,
      end: last.end,
      bars: best.length,
      depth,
      source: energy <= 0.12 ? "break" : "creux",
    });
    index = endIndex + 1;
  }

  const budget = Math.max(0, duration * MAX_REST_SHARE);
  const kept: RestWindow[] = [];
  let used = 0;
  for (const candidate of [...candidates].sort((left, right) => right.depth - left.depth || left.start - right.start)) {
    const length = candidate.end - candidate.start;
    if (used + length > budget + 1e-6) continue;
    kept.push(candidate);
    used += length;
  }
  return kept.sort((left, right) => left.start - right.start);
}

function averageEnergy(cells: readonly BarCell[]): number {
  if (cells.length === 0) return Number.NaN;
  return cells.reduce((total, cell) => total + cell.energy, 0) / cells.length;
}

/** Plus courte fenêtre consécutive de `span` mesures, choisie la plus froide. */
function bestSegment(cells: readonly BarCell[], span: number): BarCell[] {
  if (cells.length <= span) return [...cells];
  let bestStart = 0;
  let bestEnergy = Number.POSITIVE_INFINITY;
  for (let start = 0; start <= cells.length - span; start += 1) {
    const slice = cells.slice(start, start + span);
    const energy = averageEnergy(slice);
    if (energy < bestEnergy) {
      bestEnergy = energy;
      bestStart = start;
    }
  }
  return cells.slice(bestStart, bestStart + span);
}

/**
 * Place les retraits avant les principaux impacts et refrains.
 *
 * Un retrait démarre sur un début de mesure et couvre une ou deux mesures de
 * grille avant le moment visé, puis tient jusqu'à l'impact réel : la salle et
 * l'écran remontent d'un coup au grand moment. Un refrain n'est précédé d'un
 * retrait que si son énergie remonte franchement au-dessus de la fenêtre qui
 * précède, pour ne pas creuser un trou sur une simple respiration de refrain.
 */
export function detectWithdrawals(
  analysis: Analysis,
  moments: readonly WithdrawalMoment[],
): WithdrawalCue[] {
  const boundaries = measureBoundaries(analysis);
  if (boundaries.length < 3) return [];
  const coverage = analysis.coverage;
  const coverStart = coverage === undefined ? 0 : Math.max(0, Math.min(coverage[0], coverage[1]));
  const coverEnd =
    coverage === undefined
      ? Math.max(analysis.duration, 0.001)
      : Math.min(analysis.duration, Math.max(coverage[0], coverage[1]));
  const duration = Math.max(analysis.duration, 0.001);
  const budget = Math.max(0, duration * MAX_WITHDRAWAL_SHARE);
  const cues: WithdrawalCue[] = [];
  let used = 0;

  const ordered = [...moments].sort((left, right) => left.start - right.start);
  for (const moment of ordered) {
    if (!Number.isFinite(moment.start) || moment.start <= 0) continue;
    if (!Number.isFinite(moment.end) || moment.end <= moment.start) continue;
    const epsilon = 1e-3;
    const bar = barIndexAt(boundaries, moment.start);
    if (bar < 0) continue;
    const barStart = boundaries[bar] ?? 0;
    // Prochaine frontière de mesure au plus tôt à l'instant visé : un impact
    // pile sur le temps 1 couvre `bars` mesures pleines, un impact au milieu
    // d'une mesure part de la frontière de cette mesure moins `bars` mesures.
    const nextBoundaryIndex = moment.start > barStart + epsilon ? bar + 1 : bar;
    const bars = Math.min(
      MAX_WITHDRAWAL_BARS,
      moment.role === "drop" ? (moment.strength >= 0.6 ? 2 : 1) : 1,
    );
    const startIndex = nextBoundaryIndex - bars;
    if (startIndex < 0) continue;
    const start = boundaries[startIndex]!;
    const end = moment.start;
    if (end <= start) continue;
    if (start < coverStart - 1e-3 || end > coverEnd + 1e-3) continue;
    if (cues.some((cue) => start < cue.end - 1e-3 && cue.start < end - 1e-3)) continue;
    if (used + (end - start) > budget + 1e-6) continue;

    const preEnergy = meanEnergy(analysis, start, end);
    const targetEnd = Math.min(
      moment.end,
      Math.max(moment.start + 0.5, boundaries[bar + 1] ?? moment.end),
    );
    const targetEnergy = meanEnergy(analysis, moment.start, targetEnd);
    if (moment.role === "refrain") {
      const jump = targetEnergy - preEnergy;
      if (jump < REST_CONTRAST || targetEnergy < 0.4) continue;
    }
    const depth =
      moment.role === "drop"
        ? clamp01(Math.max(MIN_DEPTH, 0.45 + 0.35 * clamp01(moment.strength)))
        : clamp01(
            Math.max(
              MIN_DEPTH,
              0.35 + 0.5 * clamp01((targetEnergy - preEnergy) / 0.5),
            ),
          );
    used += end - start;
    cues.push({
      start,
      end,
      impact: Math.min(Math.max(moment.start, 0), duration),
      bars,
      depth,
      target: moment.role,
    });
  }
  return cues;
}

function barIndexAt(boundaries: readonly number[], time: number): number {
  if (boundaries.length < 2) return -1;
  const epsilon = 1e-6;
  let low = 0;
  let high = boundaries.length - 2;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if ((boundaries[mid] ?? Number.POSITIVE_INFINITY) <= time + epsilon) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** État de repos et de retrait à l'instant `t`, déterministe et pur. */
export function restCueAt(
  plan: { rests?: readonly RestWindow[]; withdrawals?: readonly WithdrawalCue[] },
  t: number,
): RestCue {
  if (!Number.isFinite(t)) return { rest: 0, withdrawal: 0 };
  let rest = 0;
  for (const window of plan.rests ?? []) {
    if (t < window.start || t >= window.end) continue;
    const edge = Math.min(REST_EDGE_SEC, (window.end - window.start) / 2);
    const envelope =
      edge > 0
        ? smoothstep(0, edge, t - window.start) * smoothstep(0, edge, window.end - t)
        : 1;
    rest = Math.max(rest, clamp01(window.depth * envelope));
  }
  let withdrawal = 0;
  for (const cue of plan.withdrawals ?? []) {
    if (t < cue.start || t >= cue.end) continue;
    const span = cue.end - cue.start;
    const progress = span > 0 ? (t - cue.start) / span : 1;
    withdrawal = Math.max(withdrawal, clamp01(cue.depth * smoothstep(0, 1, progress)));
  }
  return { rest, withdrawal };
}
