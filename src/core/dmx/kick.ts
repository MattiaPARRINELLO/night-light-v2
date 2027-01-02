/**
 * Détection d'un kick doublé et choix du côté qui frappe.
 *
 * Un doublé est un temps fort arrivé nettement plus tôt que l'écart habituel :
 * deux kicks rapprochés, pas simplement un morceau rapide. Le côté alterne à
 * chaque temps fort, donc deux kicks consécutifs frappent chacun leur côté.
 *
 * Tout est une fonction pure de la frame : aucun état, aucune horloge.
 */

import type { FrameState } from "../families/types";
import { envelopeAt } from "./envelope";
import { rhythmHitAt } from "./patterns";
import { TUNING } from "./tuning";

/** Côté de la salle qui reçoit le flash. */
export type KickSide = -1 | 1;

export interface KickFlash {
  /** Vrai quand la frame tombe sur un kick doublé. */
  active: boolean;
  /** Côté choisi pour ce temps fort. */
  side: KickSide;
  /** Force du flash, 0..1, tirée de l'attaque. */
  strength: number;
}

const NO_FLASH: KickFlash = { active: false, side: 1, strength: 0 };

/** Flash de doublé de la frame courante, ou inactif. */
export function doubleKickFor(frame: FrameState): KickFlash {
  if (!Number.isFinite(frame.beatAge) || frame.beatAge > TUNING.doubleKickWindowSec) {
    return NO_FLASH;
  }
  // Quand la frame porte la partition, le motif planifié décide si ce pas
  // accepte un coup ; l'écart des kicks réels ne fait que caler l'instant.
  const rhythm = rhythmHitAt(frame);
  if (rhythm !== null && !rhythm.active) return NO_FLASH;

  const gap = nonNegative(frame.beatGap);
  const average = nonNegative(frame.beatGapAverage);
  if (gap <= 0 || gap > TUNING.doubleKickMaxGapSec) return NO_FLASH;
  // Sans moyenne connue, l'écart absolu suffit ; sinon le doublé doit être
  // nettement plus court que le tempo courant.
  if (average > 0 && gap > average * TUNING.doubleKickRatio) return NO_FLASH;

  const attack = clamp01(frame.beat * 0.75 + frame.bass * 0.35);
  // Le flash ne tient pas toute la fenêtre : il descend après l'attaque, sinon
  // le kick doublé reste un plateau au lieu d'être une frappe.
  const strength =
    attack *
    envelopeAt(frame.beatAge, {
      attackSec: TUNING.envelopeAttackSec,
      decaySec: TUNING.doubleKickWindowSec,
    });
  if (strength <= 0) return NO_FLASH;

  return {
    active: true,
    side: frame.beatIndex % 2 === 0 ? -1 : 1,
    strength,
  };
}

/**
 * Côté d'un appareil d'après sa position.
 *
 * Un appareil au centre est neutre : il reçoit les deux côtés, sinon une salle
 * sans appareil à gauche ne verrait jamais le flash de gauche.
 */
export function fixtureSide(x: number): -1 | 0 | 1 {
  if (x < -TUNING.doubleKickSideMarginM) return -1;
  if (x > TUNING.doubleKickSideMarginM) return 1;
  return 0;
}

/** Vrai si le flash de doublé concerne un appareil de ce côté. */
export function kickApplies(kick: KickFlash, side: -1 | 0 | 1): boolean {
  return kick.active && (side === 0 || side === kick.side);
}

/** Rôle d'un wash mobile dans la rotation du trio. */
export type TrioRole = "meneur" | "repondant" | "relais";

/** Ordre fixe des rôles du trio, de gauche à droite au premier pas. */
export const TRIO_ROLES: readonly TrioRole[] = ["meneur", "repondant", "relais"];

/** Pas de rotation des rôles du trio, aligné sur les frontières musicales. */
export function trioRoleStep(beatIndex: number): number {
  const beat = Number.isFinite(beatIndex) ? Math.max(0, beatIndex) : 0;
  return Math.floor(beat / TUNING.trioRoleBeats);
}

/** Rang 0..2 (gauche, centre, droite) d'un rang latéral normalisé -1..1. */
export function trioSlotForRank(rank: number): 0 | 1 | 2 {
  if (!Number.isFinite(rank)) return 0;
  return Math.max(0, Math.min(2, Math.round(rank) + 1)) as 0 | 1 | 2;
}

/**
 * Rôle d'un rang du trio à un temps donné.
 *
 * La rotation est cyclique sur les trois rangs : chacun est meneur, répondant
 * puis relais une fois par cycle de trois pas, sans privilège du centre. Le
 * relais est la tête qui s'efface du couple actif et prépare le pas suivant.
 */
export function trioRoleAtRank(rank: number, beatIndex: number): TrioRole {
  const slot = trioSlotForRank(rank);
  const step = trioRoleStep(beatIndex);
  const index = (((slot - step) % 3) + 3) % 3;
  return TRIO_ROLES[index]!;
}

/** Poids d'un rôle du trio, 0..1. */
export function trioRoleWeight(role: TrioRole): number {
  if (role === "meneur") return TUNING.trioRoleLeaderWeight;
  if (role === "repondant") return TUNING.trioRoleResponderWeight;
  return TUNING.trioRoleRelayWeight;
}

/**
 * Poids de participation ordinaire d'un rôle, 0 pour le relais.
 *
 * Par défaut seuls le meneur et le répondant portent l'accent ou le strobe ;
 * le relais ne participe que lorsqu'un wash fixe d'accent le prend en relais.
 */
export function trioParticipationWeight(role: TrioRole): number {
  return role === "relais" ? 0 : trioRoleWeight(role);
}

/** Côté (-1 gauche, 0 centre, +1 droite) du meneur du trio sur ce pas. */
export function trioActiveSide(beatIndex: number): -1 | 0 | 1 {
  const step = trioRoleStep(beatIndex);
  return (((step % 3) + 3) % 3 - 1) as -1 | 0 | 1;
}

/** Côté numérique (-1, 0, +1) d'un rang latéral normalisé. */
export function trioRankSide(rank: number): -1 | 0 | 1 {
  const slot = trioSlotForRank(rank);
  return (slot - 1) as -1 | 0 | 1;
}

function nonNegative(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
