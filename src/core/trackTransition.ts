/**
 * Raccord entre deux morceaux d'une playlist.
 *
 * La fin du morceau précédent est déjà décidée par son plan de sortie (#266) :
 * tenue courte, extinction rapide, noir bref. Ce module décide de ce qui suit
 * cette sortie, selon la seule information dont on dispose réellement : la
 * piste suivante est-elle déjà sur disque ou seulement annoncée ?
 *
 * - piste suivante en cache : enchaînement direct, fondu court depuis l'image
 *   précédente, sans passer par le direct ni par un noir complet ;
 * - piste encore inconnue ou en préparation : veilleuse à faible niveau dans
 *   la teinte du morceau qui vient de finir, pour ne laisser la salle ni noire
 *   ni éblouissante dans le vide ;
 * - plus rien à attendre : retour au direct, comportement existant.
 *
 * Toutes les fonctions sont pures : le niveau de veilleuse ne dépend que du
 * temps écoulé depuis la fin du morceau.
 */

import type { EndingPlan } from "./lyrics";

/** Mode de raccord retenu à la frontière entre deux morceaux. */
export type HandoffMode = "enchainement" | "veilleuse" | "direct";

export interface HandoffDecision {
  mode: HandoffMode;
  /** Durée du fondu d'enchaînement en millisecondes, 0 hors enchaînement. */
  crossfadeMs: number;
  /** Niveau de veilleuse pendant l'attente, 0..1. */
  veil: number;
}

/** Durée d'un enchaînement direct depuis la dernière image du morceau précédent. */
export const CHAIN_CROSSFADE_MS = 900;
/** Enchaînement plus court après une fin abrupte, pour ne pas étirer la coupe. */
export const ABRUPT_CHAIN_CROSSFADE_MS = 550;
/** Niveau de veilleuse pendant l'attente d'une piste suivante. */
export const VEILLEUSE_LEVEL = 0.12;
/** Montée douce de la veilleuse après le noir de fin de morceau. */
export const VEILLEUSE_RAMP_MS = 400;

/**
 * Décide du raccord à appliquer à la frontière entre deux morceaux.
 *
 * `ending` est la décision de fin du morceau précédent : une fin abrupte garde
 * un raccord plus court, une fin décroissante laisse le temps d'un vrai fondu.
 */
export function handoffForTrackEnd(input: {
  cached: boolean;
  gapActive: boolean;
  ending?: EndingPlan;
}): HandoffDecision {
  if (input.cached) {
    return {
      mode: "enchainement",
      crossfadeMs: input.ending?.kind === "abrupt" ? ABRUPT_CHAIN_CROSSFADE_MS : CHAIN_CROSSFADE_MS,
      veil: VEILLEUSE_LEVEL,
    };
  }
  if (input.gapActive) {
    return { mode: "veilleuse", crossfadeMs: 0, veil: VEILLEUSE_LEVEL };
  }
  return { mode: "direct", crossfadeMs: 0, veil: 0 };
}

/**
 * Niveau de veilleuse, en fonction du temps écoulé depuis la fin du morceau.
 *
 * La rampe évite un saut de luminosité au moment où le noir de sortie cède la
 * place à la veilleuse.
 */
export function veilleuseAt(elapsedMs: number, level = VEILLEUSE_LEVEL): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  const rampe = Math.min(1, elapsedMs / VEILLEUSE_RAMP_MS);
  return Math.max(0, level) * rampe;
}
