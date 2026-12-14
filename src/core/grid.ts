import type { Analysis, AnalysisGrid, PhraseMeasures } from "../types";
import { lowerBoundNumbers } from "./series";

/**
 * Seuil de confiance à partir duquel le spectacle s'ancre sur la grille de
 * mesures estimée par le serveur. En dessous (ou sans grille), il retombe sur
 * l'ancienne grille ancrée sur le premier temps fort.
 */
export const GRID_CONFIDENCE_THRESHOLD = 0.55;

/**
 * Grille utilisable pour ancrer le plan, ou `null`.
 *
 * Fonction pure : elle ne valide que la forme minimale et la confiance. Une
 * grille instable ou trop incertaine est ignorée sans bruit, ce qui garde les
 * analyses anciennes et les morceaux sans rythme net parfaitement lisibles.
 */
export function usableGrid(analysis: Analysis): AnalysisGrid | null {
  const grid = analysis.grid;
  if (grid === undefined || grid === null) return null;
  if (grid.stable === false) return null;
  const confidence = Number.isFinite(grid.confidence) ? grid.confidence : 0;
  if (confidence < GRID_CONFIDENCE_THRESHOLD) return null;
  if (!Array.isArray(grid.bars) || grid.bars.length === 0) return null;
  if (grid.meter !== 3 && grid.meter !== 4) return null;
  return grid;
}

/** Débuts de phrases du niveau demandé, ou `[]` si la grille n'est pas retenue. */
export function gridPhraseStarts(analysis: Analysis, measures: PhraseMeasures): number[] {
  const grid = usableGrid(analysis);
  if (grid === null) return [];
  const starts = grid.phrases?.[measures];
  return Array.isArray(starts) ? starts.filter((time) => Number.isFinite(time)) : [];
}

/** Confiance du niveau de phrase demandé, 0 si la grille est absente. */
export function gridPhraseConfidence(analysis: Analysis, measures: PhraseMeasures): number {
  const grid = usableGrid(analysis);
  if (grid === null) return 0;
  const value = grid.phraseConfidence?.[measures];
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value as number)) : 0;
}

/**
 * Point de grille le plus proche de `time`, si l'écart reste sous `tolerance`.
 * Sans point à portée, renvoie `time` inchangé : on ne déplace jamais une
 * frontière vers une mesure lointaine.
 */
export function snapToGrid(time: number, points: readonly number[], tolerance: number): number {
  if (!Number.isFinite(time) || points.length === 0 || !(tolerance > 0)) return time;
  let best = time;
  let bestDelta = tolerance;
  for (const point of points) {
    if (!Number.isFinite(point)) continue;
    const delta = Math.abs(point - time);
    if (delta <= bestDelta) {
      bestDelta = delta;
      best = point;
    }
  }
  return best;
}


/** Position d'un instant dans la grille de mesures et de phrases. */
export interface GridPosition {
  /** Nombre de temps par mesure : 3 ou 4. */
  meterBeats: 3 | 4;
  /** Numéro de la mesure depuis le début du morceau. */
  barIndex: number;
  /** Temps dans la mesure courante, 0..meterBeats-1. */
  beatInBar: number;
  /** Numéro de la phrase courante (quatre mesures). */
  phraseIndex: number;
  /** Temps dans la phrase courante, 0..phraseBeats-1. */
  beatInPhrase: number;
  /** Nombre de temps d'une phrase (meterBeats × 4). */
  phraseBeats: number;
}

/** Nombre de temps forts écoulés depuis `start` jusqu'à `time`. */
function beatsSince(analysis: Analysis, start: number, time: number): number {
  if (time <= start) return 0;
  if (analysis.beats.length > 0) {
    const from = lowerBoundNumbers(analysis.beats, start);
    const to = lowerBoundNumbers(analysis.beats, time);
    if (to < 0) return 0;
    return Math.max(0, to - Math.max(from, -1));
  }
  const period = analysis.beatPeriod > 0 ? analysis.beatPeriod : 0;
  if (period <= 0) return 0;
  return Math.max(0, Math.floor((time - start) / period + 1e-9));
}

/**
 * Position dans la grille musicale à l'instant `time`, pure et sûre.
 *
 * `barStarts` marque un repère toutes les quatre mesures, donc un début de
 * phrase. Les temps forts réels sont comptés depuis ce repère, ce qui garde la
 * grille juste sur un tempo irrégulier, et on retombe sur une grille régulière
 * sans temps forts. La partition et le rendu partagent ainsi exactement le même
 * numéro de mesure.
 */
export function gridPositionAt(
  barStarts: readonly number[],
  analysis: Analysis,
  time: number,
): GridPosition {
  const meterBeats = analysis.meter === 3 ? 3 : 4;
  const phraseBeats = meterBeats * 4;
  const safeTime = Number.isFinite(time) ? Math.max(0, time) : 0;
  const anchorIndex = lowerBoundNumbers(barStarts, safeTime);
  const anchor = anchorIndex >= 0 ? barStarts[anchorIndex]! : 0;
  const since = beatsSince(analysis, anchor, safeTime);
  const phraseOffset = Math.floor(since / phraseBeats);
  const beatInPhrase = since - phraseOffset * phraseBeats;
  const phraseIndex = Math.max(anchorIndex, 0) + phraseOffset;
  const barInPhrase = Math.floor(beatInPhrase / meterBeats);
  return {
    meterBeats,
    barIndex: phraseIndex * 4 + barInPhrase,
    beatInBar: beatInPhrase - barInPhrase * meterBeats,
    phraseIndex,
    beatInPhrase,
    phraseBeats,
  };
}
