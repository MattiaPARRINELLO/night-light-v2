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

  const depth = Math.max(
    TUNING.duckDropDepth * impact,
    TUNING.duckSceneDepth * scene,
    buildDuck(frame),
    plannedDuckDepth(frame, false),
  );
  if (depth <= 0) return OPEN;

  return { factor: Math.max(0, 1 - depth), active: true };
}

/**
 * Creux de montée : la salle s'éteint à mesure qu'un riser approche.
 *
 * Une montée qui reste pleine ne laisse aucune place à l'impact : le drop ne
 * peut pas paraître plus fort que ce qui le précède. Le creux suit `build`,
 * donc il se referme de lui-même quand la montée retombe, sans minuterie à
 * suivre. Il ne dépend pas du rôle de la scène : un riser peut monter au milieu
 * d'un refrain.
 */
function buildDuck(frame: FrameState): number {
  if (!Number.isFinite(frame.build)) return 0;

  const tension = smoothstep(TUNING.duckBuildStart, 1, frame.build);
  return TUNING.duckBuildDepth * tension;
}

/**
 * Creux planifié : repos et retrait lus dans la frame, 0..1.
 *
 * Le plan de spectacle a déjà décidé quand retirer de la lumière ; le DMX ne
 * fait qu'appliquer une profondeur propre à la salle. Le mode réduit annule le
 * creux, comme les autres garde-fous : on ne retire pas de lumière à qui a
 * demandé la sobriété.
 */
export function plannedDuckDepth(frame: FrameState, reduced: boolean): number {
  if (reduced) return 0;
  // Le climax et la relance rendent la lumière d'un coup : aucun creux
  // planifié ne doit amortir l'instant où la salle se rallume (#273).
  if (frame.cue?.peak === "climax") return 0;
  if (frame.cue?.moments.includes("relance") === true) return 0;
  const rest = clamp01(frame.rest ?? 0);
  const withdrawal = clamp01(frame.withdrawal ?? 0);
  return Math.max(
    TUNING.duckRestDepth * rest,
    TUNING.duckWithdrawalDepth * withdrawal,
  );
}

/** Interpolation douce entre deux bornes, pour éviter un seuil visible. */
function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge1 <= edge0) return value >= edge1 ? 1 : 0;

  const ratio = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return ratio * ratio * (3 - 2 * ratio);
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

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
