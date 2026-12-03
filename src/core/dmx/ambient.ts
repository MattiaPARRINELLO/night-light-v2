/**
 * Effets d'ambiance DMX, indépendants du mouvement.
 *
 * Un appareil fixe n'a que sa couleur et son dimmer : sans effet dédié, il ne
 * fait que varier en intensité. Ce module donne aux appareils d'ambiance une
 * vraie vie lumineuse (roulement de couleurs, chenillard le long de la salle,
 * respiration) et se sert de la position de chacun dans la pièce pour décaler
 * les phases. Une seule tête mobile en profite déjà : elle roule ses couleurs.
 *
 * Tout est une fonction pure de la frame : `t`, `beatPhase` et l'énergie, sans
 * aléa ni horloge.
 */

import type { FrameState } from "../families/types";
import { hash01 } from "./hash";
import { TUNING } from "./tuning";

/** Effet d'ambiance joué pendant quelques temps. */
export type AmbientPattern = "palette" | "roule" | "chenillard" | "respiration";

/** Ordre de passage des effets d'ambiance. */
export const AMBIENT_PATTERNS: readonly AmbientPattern[] = [
  "palette",
  "roule",
  "chenillard",
  "respiration",
];

export interface AmbientLookInput {
  frame: FrameState;
  /** Rang de l'appareil dans la salle, pour alterner les teintes de palette. */
  fixtureIndex: number;
  /** Position de l'appareil sur la largeur, de 0 (gauche) à 1 (droite). */
  positionRatio: number;
  pattern: AmbientPattern;
}

/** Couleur et facteur de dimmer d'un appareil d'ambiance. */
export interface AmbientLook {
  hue: number;
  saturation: number;
  /** Correction de luminosité, à ajouter à la luminosité de base. */
  lightnessDelta: number;
  /** Facteur multiplicatif du dimmer, 0..1. */
  dimmerScale: number;
}

/**
 * Effet d'ambiance de la période courante, déterministe.
 *
 * L'ordre vient de la graine et de la scène : deux morceaux ne défilent pas les
 * mêmes effets dans le même ordre, et deux périodes voisines ne se répètent pas.
 */
export function ambientPatternFor(beatIndex: number, seed = 0, sceneIndex = 0): AmbientPattern {
  const period = Math.floor((beatIndex + TUNING.ambientPatternBeats) / TUNING.ambientPatternBeats);
  const previous = patternIndex(period - 1, seed, sceneIndex);
  let index = patternIndex(period, seed, sceneIndex);
  if (index === previous) index = (index + 1) % AMBIENT_PATTERNS.length;
  return AMBIENT_PATTERNS[index]!;
}

function patternIndex(period: number, seed: number, sceneIndex: number): number {
  const raw = Math.floor(hash01(seed, sceneIndex, period + 101) * AMBIENT_PATTERNS.length);
  return ((raw % AMBIENT_PATTERNS.length) + AMBIENT_PATTERNS.length) % AMBIENT_PATTERNS.length;
}

/**
 * Plancher du dimmer d'ambiance selon l'excitation de la scène.
 *
 * Un plancher fixe garde la salle allumée même sur un couplet nu : l'écart avec
 * un drop se réduit alors à peu de chose. Le plancher suit l'arc, bas au calme,
 * haut quand la scène pousse, pour rendre l'espace négatif lisible.
 */
export function ambientFloor(excitement: number): number {
  const level = clamp01(excitement);
  return (
    TUNING.dimmerFloorCalm + (TUNING.dimmerFloor - TUNING.dimmerFloorCalm) * level
  );
}

/** Couleur et dimmer d'un appareil d'ambiance pour la frame courante. */
export function ambientLook(input: AmbientLookInput): AmbientLook {
  const { frame, fixtureIndex, positionRatio, pattern } = input;
  const chorus = clamp01(frame.chorus ?? 0);
  const energy = clamp01(frame.energy);
  const beats = frame.beatIndex + clamp01(frame.beatPhase);

  switch (pattern) {
    case "palette":
      return {
        hue: fixtureIndex % 2 === 0 ? frame.palette.hue : frame.palette.accent,
        saturation: clamp01(frame.palette.saturation),
        lightnessDelta: 0,
        dimmerScale: 1,
      };

    case "roule": {
      // Le temps fait défiler la teinte, la position décale les appareils : une
      // seule tête roule déjà, plusieurs forment un arc-en-ciel qui tourne.
      const drift = finiteOr(frame.t, 0) * TUNING.colorRollDegPerSec;
      const spread = positionRatio * TUNING.colorRollSpreadDeg;
      const chorusSweep = chorus * TUNING.chorusColorSweepDeg;
      return {
        hue: wrapHue(frame.palette.hue + drift + spread + chorusSweep),
        saturation: clamp01(frame.palette.saturation),
        lightnessDelta: 0.05 * chorus,
        dimmerScale: 1,
      };
    }

    case "chenillard": {
      // L'onde de dimmer parcourt la largeur : chaque appareil s'allume quand
      // la crête l'atteint. Au centre, elle tombe pile sur le temps fort.
      const pulse = 0.5 + 0.5 * Math.cos(2 * Math.PI * (clamp01(frame.beatPhase) - (positionRatio - 0.5)));
      const hue = frame.palette.hue + positionRatio * TUNING.chaseSpreadDeg;
      return {
        hue: wrapHue(hue),
        saturation: clamp01(frame.palette.saturation),
        lightnessDelta: 0,
        dimmerScale: TUNING.chaseFloor + (1 - TUNING.chaseFloor) * pulse,
      };
    }

    case "respiration": {
      // Un souffle lent sur la durée de l'effet, plus lumineux avec l'énergie.
      const breath = 0.5 + 0.5 * Math.cos((2 * Math.PI * beats) / TUNING.ambientPatternBeats);
      return {
        hue: wrapHue(frame.palette.hue),
        saturation: clamp01(frame.palette.saturation * 0.85),
        lightnessDelta: 0.1 * energy,
        dimmerScale: 0.7 + 0.3 * breath,
      };
    }
  }
}

/**
 * Mélange deux effets d'ambiance pendant le fondu d'entrée d'un look.
 *
 * La teinte suit le plus court chemin sur le cercle : passer de 350° à 10° ne
 * traverse pas tout le spectre à l'envers. Les autres grandeurs sont linéaires.
 */
export function mixAmbientLook(from: AmbientLook, to: AmbientLook, mix: number): AmbientLook {
  const t = clamp01(mix);
  return {
    hue: mixHue(from.hue, to.hue, t),
    saturation: from.saturation + (to.saturation - from.saturation) * t,
    lightnessDelta:
      from.lightnessDelta + (to.lightnessDelta - from.lightnessDelta) * t,
    dimmerScale: from.dimmerScale + (to.dimmerScale - from.dimmerScale) * t,
  };
}

/** Interpolation circulaire de deux teintes, par le plus court chemin. */
export function mixHue(from: number, to: number, mix: number): number {
  const delta = ((((to - from) % 360) + 540) % 360) - 180;
  return wrapHue(from + delta * clamp01(mix));
}

function wrapHue(hue: number): number {
  return ((hue % 360) + 360) % 360;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
