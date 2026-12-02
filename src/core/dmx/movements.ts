/**
 * Mouvements de wash chorégraphiés.
 *
 * La spirale d'avant bougeait, mais sans forme lisible : chaque appareil
 * décalait sa phase d'un tiers de tour et le résultat ressemblait à un tirage
 * au sort. Ici chaque mouvement est une figure nommée, partagée par la salle,
 * et les appareils se répartissent dans la figure au lieu de s'écarter.
 *
 * Tout est une fonction pure du temps musical (`beatIndex`, `beatPhase`) et de
 * l'énergie. Aucun aléa, aucune horloge : deux frames identiques visent le même
 * point, ce qui garde le rendu testable et reproductible.
 */

import type { Point3 } from "./aim";
import { TUNING } from "./tuning";
import type { AimZone } from "./types";
import { clampToArea, pushOutOfDead, zonePoint } from "./zone";

/** Figure jouée par les washes pendant une phrase. */
export type MovementKind = "balayage" | "vague" | "croisement" | "cercle";

/** Ordre de passage des figures : une phrase chacune, puis on recommence. */
export const MOVEMENT_KINDS: readonly MovementKind[] = [
  "balayage",
  "vague",
  "croisement",
  "cercle",
];

export interface MovementInput {
  /** Rang de l'appareil dans la salle, 0..deviceCount-1. */
  deviceIndex: number;
  /** Nombre d'appareils mobiles de la salle. */
  deviceCount: number;
  beatIndex: number;
  beatPhase: number;
  energy: number;
  build: number;
  drop: number;
}

/**
 * Figure de la phrase courante.
 *
 * Le passage se fait toutes les `movementPhraseBeats` pulsations, décalé pour
 * qu'une salle qui démarre au milieu d'une phrase ne commence pas toujours par
 * la même figure.
 */
export function movementFor(beatIndex: number): MovementKind {
  const phrase = Math.floor((beatIndex + TUNING.movementPhraseBeats) / TUNING.movementPhraseBeats);
  return MOVEMENT_KINDS[((phrase % MOVEMENT_KINDS.length) + MOVEMENT_KINDS.length) % MOVEMENT_KINDS.length]!;
}

/**
 * Point visé au sol par un appareil mobile.
 *
 * La figure donne des coordonnées normalisées dans le disque utile. Elles sont
 * resserrées à l'impact et élargies pendant une montée, puis bornées et
 * repoussées hors de la zone morte avant de remonter à la hauteur visée.
 */
export function movementPoint(zone: AimZone, input: MovementInput): Point3 {
  const beats = input.beatIndex + clampPhase(input.beatPhase);
  const figure = movementFor(input.beatIndex);
  const offset = pattern(figure, input, beats);

  // L'impact resserre la figure sous les faisceaux, la montée l'ouvre : le
  // corps suit la musique au lieu de tourner à vide.
  const tighten = 1 - TUNING.movementDropTighten * clamp01(input.drop);
  const swell = 1 + TUNING.movementBuildSwell * clamp01(input.build);
  const reach = TUNING.movementReach * tighten * swell;

  const candidate = {
    x: zone.area.center.x + offset.x * reach * zone.area.radius,
    z: zone.area.center.z + offset.z * reach * zone.area.radius,
  };
  const safe = pushOutOfDead(clampToArea(candidate, zone.area), zone);
  return zonePoint(zone, safe.x, safe.z);
}

/** Coordonnées normalisées dans [-1, 1] : x vers la droite, z vers le public. */
function pattern(
  kind: MovementKind,
  input: MovementInput,
  beats: number,
): { x: number; z: number } {
  const cycle = beats / TUNING.movementCycleBeats;
  switch (kind) {
    case "balayage":
      return sweep(input, cycle);
    case "vague":
      return wave(input, cycle);
    case "croisement":
      return cross(input, cycle);
    case "cercle":
      return circle(input, cycle);
  }
}

/**
 * Balayage : toute la salle part du même côté, chacun sur sa ligne de profondeur.
 *
 * C'est la figure la plus lisible de loin : les faisceaux dessinent un éventail
 * qui va et vient, au lieu de tourner sur place.
 */
function sweep(input: MovementInput, cycle: number): { x: number; z: number } {
  const phase = 2 * Math.PI * cycle;
  return {
    x: Math.sin(phase) * (0.55 + 0.45 * clamp01(input.energy)),
    z: lane(input) * TUNING.movementFanRatio + Math.cos(phase) * 0.15,
  };
}

/**
 * Vague : les appareils suivent la même figure, décalés dans le temps.
 *
 * Le retard crée une ondulation qui traverse la scène de gauche à droite, au
 * lieu d'un mouvement solidaire.
 */
function wave(input: MovementInput, cycle: number): { x: number; z: number } {
  const delay = input.deviceIndex * (TUNING.movementWaveDelayBeats / TUNING.movementCycleBeats);
  const phase = 2 * Math.PI * (cycle - delay);
  return {
    x: Math.sin(phase) * 0.75,
    z: Math.sin(2 * phase) * 0.35,
  };
}

/**
 * Croisement : les appareils arrivent de deux bords opposés et se croisent au
 * centre sur le temps fort, puis rouvrent.
 *
 * Les appareils de gauche visent à droite, ceux de droite visent à gauche :
 * l'éventail se referme puis s'ouvre en pulse.
 */
function cross(input: MovementInput, cycle: number): { x: number; z: number } {
  const side = lane(input) >= 0 ? 1 : -1;
  const pulse = 0.5 + 0.5 * Math.cos(2 * Math.PI * cycle);
  return {
    x: side * (1 - 0.8 * pulse),
    z: lane(input) * TUNING.movementFanRatio * 0.8,
  };
}

/** Cercle : la salle tourne autour du centre, appareils répartis sur l'anneau. */
function circle(input: MovementInput, cycle: number): { x: number; z: number } {
  const count = Math.max(1, input.deviceCount);
  const phase = 2 * Math.PI * (cycle + input.deviceIndex / count);
  return {
    x: Math.cos(phase),
    z: Math.sin(phase) * 0.85,
  };
}

/** Position normalisée de l'appareil dans l'éventail, de -1 à 1. */
function lane(input: MovementInput): number {
  const count = Math.max(1, input.deviceCount);
  if (count === 1) return 0;
  return (input.deviceIndex / (count - 1)) * 2 - 1;
}

function clampPhase(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
