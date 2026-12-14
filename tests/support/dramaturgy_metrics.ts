/**
 * Réducteurs purs des métriques de dramaturgie.
 *
 * Le harnais de mesure lit le plan, l'analyse et le rendu, puis passe des
 * observations déjà réduites à ces fonctions. Aucun état, aucune horloge, aucun
 * aléa : mêmes entrées, mêmes sorties. Les valeurs non finies sont neutralisées
 * pour qu'une observation aberrante ne contamine jamais le rapport.
 */

/** Distance minimale entre deux occurrences d'un même motif répété, en secondes. */
export const DEFAULT_REPETITION_DISTANCE_SEC = 20;
/** Tolérance d'alignement d'une frontière sur un début de mesure, en secondes. */
export const DEFAULT_BOUNDARY_TOLERANCE_SEC = 0.12;

/** Couple rôle / valeur, une observation par scène ou par image. */
export interface RoleObservation {
  role: string;
  value: number;
}

export interface RoleContrast {
  /** Moyenne observée pour chaque rôle, triée par nom. */
  roles: Record<string, number>;
  mean: number;
  min: number;
  max: number;
  /** Écart entre le rôle le plus haut et le rôle le plus bas. */
  range: number;
  /** Écart-type des moyennes par rôle. */
  stdDev: number;
}

/** Calcule le contraste entre rôles sur des observations brutes. */
export function roleContrast(observations: readonly RoleObservation[]): RoleContrast {
  const sums = new Map<string, { total: number; count: number }>();
  for (const observation of observations) {
    if (!Number.isFinite(observation.value)) continue;
    const entry = sums.get(observation.role) ?? { total: 0, count: 0 };
    entry.total += observation.value;
    entry.count += 1;
    sums.set(observation.role, entry);
  }
  const roles: Record<string, number> = {};
  const values: number[] = [];
  for (const role of [...sums.keys()].sort(compareIds)) {
    const entry = sums.get(role)!;
    const value = entry.count > 0 ? entry.total / entry.count : 0;
    roles[role] = value;
    values.push(value);
  }
  if (values.length === 0) {
    return { roles, mean: 0, min: 0, max: 0, range: 0, stdDev: 0 };
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const average = mean(values);
  const variance = mean(values.map((value) => (value - average) ** 2));
  return {
    roles,
    mean: average,
    min,
    max,
    range: max - min,
    stdDev: Math.sqrt(Math.max(0, variance)),
  };
}

/** Intervalle temporel simple pour les repos et les retraits. */
export interface TimedInterval {
  start: number;
  end: number;
  depth?: number;
}

export interface RestShare {
  restCount: number;
  restDurationSec: number;
  /** Part de la durée du morceau couverte par au moins une fenêtre de repos. */
  restShare: number;
  meanRestDepth: number;
  withdrawalCount: number;
  withdrawalDurationSec: number;
  withdrawalShare: number;
  meanWithdrawalDepth: number;
}

/** Durée couverte par l'union d'intervalles valides, écrêtés à la durée du morceau. */
export function coveredDuration(intervals: readonly TimedInterval[], durationSec: number): number {
  const duration = finitePositive(durationSec);
  if (duration <= 0) return 0;
  const segments: Array<[number, number]> = [];
  for (const interval of intervals) {
    if (!Number.isFinite(interval.start) || !Number.isFinite(interval.end)) continue;
    const start = Math.max(0, Math.min(duration, interval.start));
    const end = Math.max(0, Math.min(duration, interval.end));
    if (end > start) segments.push([start, end]);
  }
  segments.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  let total = 0;
  let cursor = Number.NEGATIVE_INFINITY;
  for (const [start, end] of segments) {
    if (start > cursor) {
      total += end - start;
      cursor = end;
    } else if (end > cursor) {
      total += end - cursor;
      cursor = end;
    }
  }
  return total;
}

/** Part de repos et de retraits dans un morceau. */
export function restShare(
  rests: readonly TimedInterval[],
  withdrawals: readonly TimedInterval[],
  durationSec: number,
): RestShare {
  const duration = finitePositive(durationSec);
  const restDurationSec = coveredDuration(rests, duration);
  const withdrawalDurationSec = coveredDuration(withdrawals, duration);
  return {
    restCount: rests.length,
    restDurationSec,
    restShare: duration > 0 ? restDurationSec / duration : 0,
    meanRestDepth: meanDepth(rests),
    withdrawalCount: withdrawals.length,
    withdrawalDurationSec,
    withdrawalShare: duration > 0 ? withdrawalDurationSec / duration : 0,
    meanWithdrawalDepth: meanDepth(withdrawals),
  };
}

function meanDepth(intervals: readonly TimedInterval[]): number {
  const depths = intervals
    .map((interval) => interval.depth)
    .filter((depth): depth is number => depth !== undefined && Number.isFinite(depth))
    .map((depth) => Math.min(1, Math.max(0, depth)));
  return depths.length === 0 ? 0 : mean(depths);
}

/** Scène ou motif observé pour la répétition à distance. */
export interface RepetitionObservation {
  start: number;
  end: number;
  /** Motif principal, par exemple la famille visuelle. */
  motif: string;
  /** Clé de thème si la scène en porte un (refrain identifié). */
  themeKey?: string | null;
}

export interface RepetitionMetrics {
  minDistanceSec: number;
  /** Nombre de paires de motifs identiques séparés par au moins la distance. */
  pairCount: number;
  /** Scènes appartenant à au moins une paire répétée à distance. */
  repeatedSceneCount: number;
  scenes: number;
  /** Part des scènes qui retrouvent un motif à distance. */
  repeatedSceneShare: number;
  meanGapSec: number;
  maxGapSec: number;
  /** Retours d'un même thème de refrain à distance. */
  themeReturnCount: number;
}

/**
 * Répétition d'un motif à distance minimale.
 *
 * La distance est mesurée entre la fin de la première occurrence et le début de
 * la seconde : deux scènes contiguës de même motif ne comptent donc pas comme
 * un retour à distance. Les observations sont triées par début pour que
 * l'ordre d'entrée ne change jamais le résultat.
 */
export function repetitionAtDistance(
  observations: readonly RepetitionObservation[],
  minDistanceSec = DEFAULT_REPETITION_DISTANCE_SEC,
): RepetitionMetrics {
  const distance = Number.isFinite(minDistanceSec)
    ? Math.max(0, minDistanceSec)
    : DEFAULT_REPETITION_DISTANCE_SEC;
  const ordered = observations
    .map((observation, index) => ({ observation, index }))
    .filter(
      (entry) =>
        Number.isFinite(entry.observation.start) && Number.isFinite(entry.observation.end),
    )
    .sort(
      (left, right) =>
        left.observation.start - right.observation.start || left.index - right.index,
    )
    .map((entry) => entry.observation);

  const gaps: number[] = [];
  const repeated = new Set<number>();
  let pairCount = 0;
  let themeReturnCount = 0;
  for (let first = 0; first < ordered.length; first += 1) {
    const left = ordered[first]!;
    for (let second = first + 1; second < ordered.length; second += 1) {
      const right = ordered[second]!;
      const gap = right.start - left.end;
      if (gap < distance) continue;
      if (left.motif === right.motif) {
        pairCount += 1;
        repeated.add(first);
        repeated.add(second);
        gaps.push(gap);
      }
      if (
        left.themeKey !== undefined &&
        left.themeKey !== null &&
        left.themeKey !== "" &&
        left.themeKey === right.themeKey
      ) {
        themeReturnCount += 1;
      }
    }
  }

  return {
    minDistanceSec: distance,
    pairCount,
    repeatedSceneCount: repeated.size,
    scenes: ordered.length,
    repeatedSceneShare: ordered.length === 0 ? 0 : repeated.size / ordered.length,
    meanGapSec: gaps.length === 0 ? 0 : mean(gaps),
    maxGapSec: gaps.length === 0 ? 0 : Math.max(...gaps),
    themeReturnCount,
  };
}

/** Scène observée pour l'identité de thème. */
export interface ThemeScene {
  key: string | null;
  family: string;
  hue: number;
}

export interface ThemeIdentityMetrics {
  /** Scènes portant un thème identifié. */
  themedScenes: number;
  themeCount: number;
  /** Part des occurrences qui tiennent la teinte de la première occurrence. */
  hueConsistency: number | null;
  /** Part des occurrences qui tiennent la famille de la première occurrence. */
  familyConsistency: number | null;
  /** Part de toutes les scènes dont la teinte appartient à la palette du morceau. */
  paletteShare: number;
}

/** Mesure l'identité des thèmes et l'adhérence à la palette du morceau. */
export function themeIdentity(
  scenes: readonly ThemeScene[],
  paletteHues: readonly number[] = [],
): ThemeIdentityMetrics {
  const palette = paletteHues.filter((hue) => Number.isFinite(hue)).map(normalizeHue);
  const validScenes = scenes.filter((scene) => Number.isFinite(scene.hue));
  const paletteHits = validScenes.filter((scene) => {
    if (palette.length === 0) return false;
    const hue = normalizeHue(scene.hue);
    return palette.some((candidate) => circularDistance(candidate, hue) <= 1);
  }).length;

  const groups = new Map<string, ThemeScene[]>();
  for (const scene of validScenes) {
    if (scene.key === null || scene.key === "") continue;
    const group = groups.get(scene.key) ?? [];
    group.push(scene);
    groups.set(scene.key, group);
  }
  let themedScenes = 0;
  let hueMatches = 0;
  let familyMatches = 0;
  for (const key of [...groups.keys()].sort(compareIds)) {
    const group = groups.get(key)!;
    const reference = group[0]!;
    for (const scene of group) {
      themedScenes += 1;
      if (circularDistance(reference.hue, scene.hue) <= 1) hueMatches += 1;
      if (reference.family === scene.family) familyMatches += 1;
    }
  }

  return {
    themedScenes,
    themeCount: groups.size,
    hueConsistency: themedScenes === 0 ? null : hueMatches / themedScenes,
    familyConsistency: themedScenes === 0 ? null : familyMatches / themedScenes,
    paletteShare: validScenes.length === 0 ? 0 : paletteHits / validScenes.length,
  };
}

/** Frontière de scène observée dans le plan. */
export interface BoundaryObservation {
  time: number;
  reason?: string;
}

export interface BoundaryAlignment {
  boundaries: number;
  /** Part des frontières à moins de `toleranceSec` d'un début de mesure. */
  barAlignedShare: number;
  /** Part des frontières issues d'un événement musical (hors coupure `beat`). */
  eventShare: number;
  /** Part des frontières forcées par la coupure de sécurité `beat`. */
  beatShare: number;
  meanBarOffsetSec: number;
  toleranceSec: number;
}

/** Alignement des frontières de scènes sur la grille de mesures et les événements. */
export function boundaryAlignment(
  boundaries: readonly BoundaryObservation[],
  barStarts: readonly number[],
  toleranceSec = DEFAULT_BOUNDARY_TOLERANCE_SEC,
): BoundaryAlignment {
  const tolerance = Number.isFinite(toleranceSec)
    ? Math.max(0, toleranceSec)
    : DEFAULT_BOUNDARY_TOLERANCE_SEC;
  const bars = barStarts
    .filter((time) => Number.isFinite(time))
    .sort((left, right) => left - right);
  const valid = boundaries.filter((boundary) => Number.isFinite(boundary.time));
  if (valid.length === 0) {
    return {
      boundaries: 0,
      barAlignedShare: 0,
      eventShare: 0,
      beatShare: 0,
      meanBarOffsetSec: 0,
      toleranceSec: tolerance,
    };
  }
  let aligned = 0;
  let events = 0;
  let beat = 0;
  let offsets = 0;
  for (const boundary of valid) {
    const offset = nearestBarOffset(boundary.time, bars);
    if (Number.isFinite(offset)) {
      offsets += offset;
      if (offset <= tolerance) aligned += 1;
    }
    if (boundary.reason === "beat") beat += 1;
    else if (boundary.reason !== undefined) events += 1;
  }
  return {
    boundaries: valid.length,
    barAlignedShare: aligned / valid.length,
    eventShare: events / valid.length,
    beatShare: beat / valid.length,
    meanBarOffsetSec: bars.length === 0 ? 0 : offsets / valid.length,
    toleranceSec: tolerance,
  };
}

function nearestBarOffset(time: number, bars: readonly number[]): number {
  if (bars.length === 0) return Number.POSITIVE_INFINITY;
  let low = 0;
  let high = bars.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((bars[mid] ?? Number.NEGATIVE_INFINITY) < time) low = mid + 1;
    else high = mid;
  }
  const right = bars[low] ?? Number.POSITIVE_INFINITY;
  const left = bars[Math.max(0, low - 1)] ?? Number.POSITIVE_INFINITY;
  return Math.min(Math.abs(time - left), Math.abs(right - time));
}

/** Image de luminosité observée, par exemple la luminosité du fond. */
export interface BrightnessFrame {
  time: number;
  lightness: number;
}

/** Section musicale ou fenêtre de rendu. */
export interface BrightnessSection {
  label: string;
  kind?: string | null;
  start: number;
  end: number;
}

export interface SectionBrightness {
  label: string;
  kind: string | null;
  startSec: number;
  endSec: number;
  frames: number;
  meanLightness: number;
  minLightness: number;
  maxLightness: number;
  p95Lightness: number;
}

/** Luminosité moyenne par section musicale, bornes et p95 incluses. */
export function brightnessBySection(
  frames: readonly BrightnessFrame[],
  sections: readonly BrightnessSection[],
): SectionBrightness[] {
  const ordered = [...sections]
    .filter((section) => Number.isFinite(section.start) && Number.isFinite(section.end))
    .map((section, index) => ({ section, index }))
    .sort(
      (left, right) =>
        left.section.start - right.section.start || left.index - right.index,
    )
    .map((entry) => entry.section);
  const validFrames = frames
    .filter((frame) => Number.isFinite(frame.time) && Number.isFinite(frame.lightness))
    .map((frame) => ({ time: frame.time, lightness: clamp01(frame.lightness) }))
    .sort((left, right) => left.time - right.time);

  return ordered.map((section) => {
    const values = validFrames
      .filter((frame) => frame.time >= section.start && frame.time < section.end)
      .map((frame) => frame.lightness);
    return {
      label: section.label,
      kind: section.kind ?? null,
      startSec: section.start,
      endSec: section.end,
      frames: values.length,
      meanLightness: mean(values),
      minLightness: values.length === 0 ? 0 : Math.min(...values),
      maxLightness: values.length === 0 ? 0 : Math.max(...values),
      p95Lightness: percentile(values, 0.95),
    };
  });
}

/** Écart entre la section la plus lumineuse et la moins lumineuse. */
export function sectionBrightnessRange(sections: readonly SectionBrightness[]): number {
  const values = sections.filter((section) => section.frames > 0).map((section) => section.meanLightness);
  if (values.length === 0) return 0;
  return Math.max(...values) - Math.min(...values);
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}

function percentile(values: readonly number[], ratio: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function normalizeHue(value: number): number {
  return ((value % 360) + 360) % 360;
}

function circularDistance(left: number, right: number): number {
  return Math.abs((((left - right) % 360) + 540) % 360 - 180);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function finitePositive(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
