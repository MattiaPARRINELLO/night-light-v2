import type { Analysis, AnalysisGrid, PhraseMeasures } from "../types";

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
