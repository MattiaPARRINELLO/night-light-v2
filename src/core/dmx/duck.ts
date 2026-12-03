/**
 * Espace négatif du directeur DMX.
 *
 * Une salle tout le temps pleine ne fait plus ressortir les impacts : il faut
 * savoir éteindre. Ce module creuse de courts trous d'ambiance autour d'un
 * impact et d'un changement de scène, et choisit la source unique des moments
 * calmes. Tout se calcule depuis la frame, sans état accumulé.
 */

import type { FrameState } from "../families/types";
import type { LightArc } from "./arc";
import { envelopeAt } from "./envelope";
import { hash01 } from "./hash";
import { TUNING } from "./tuning";

/** Creux d'ambiance de la frame courante. */
export interface NegativeSpace {
  /** Facteur multiplicatif du dimmer d'ambiance, 0..1. */
  factor: number;
  /** Vrai quand un creux est réellement appliqué. */
  active: boolean;
}

const OPEN: NegativeSpace = { factor: 1, active: false };

/**
 * Creux d'ambiance autour des événements de la frame.
 *
 * Un impact ouvre un trou très court : les appareils d'accent et le strobe
 * frappent dans le vide, puis l'ambiance revient. Un changement de scène laisse
 * aussi passer un souffle avant que la nouvelle couleur s'installe. Le mode
 * réduit annule tout : on ne retire pas de lumière à qui a demandé la sobriété.
 */
export function negativeSpaceFor(frame: FrameState, reduced: boolean): NegativeSpace {
  if (reduced) return OPEN;

  const impact = envelopeAt(frame.dropAge, {
    attackSec: 0,
    decaySec: TUNING.duckDropSec,
  });
  const sceneAge = Number.isFinite(frame.t) ? frame.t - frame.scene.start : 0;
  const scene = envelopeAt(sceneAge, {
    attackSec: 0,
    decaySec: TUNING.duckSceneSec,
  });

  const depth = Math.max(TUNING.duckDropDepth * impact, TUNING.duckSceneDepth * scene);
  if (depth <= 0) return OPEN;

  return { factor: Math.max(0, 1 - depth), active: true };
}

/**
 * Rang de la source unique d'un moment calme, ou -1 si toutes éclairent.
 *
 * Le choix dépend de la graine et de la scène : deux morceaux ne mettent pas en
 * avant le même appareil. Il ne dépend ni de l'ordre du patch ni du temps, donc
 * la source ne saute pas d'une frame à l'autre dans une même scène.
 */
export function soloSourceRank(
  frame: FrameState,
  arc: LightArc,
  reduced: boolean,
  ambientCount: number,
): number {
  if (reduced || ambientCount <= 0) return -1;
  if (arc.focus !== "sol" || arc.excitement >= TUNING.soloSourceExcitement) return -1;
  const index = Math.floor(hash01(frame.seed, frame.scene.index, 5) * ambientCount);
  return Math.min(ambientCount - 1, Math.max(0, index));
}
