/**
 * Effets d'ambiance DMX, indépendants du mouvement.
 *
 * Un appareil fixe n'a que sa couleur et son dimmer : sans effet dédié, il ne
 * fait que varier en intensité. Ce module donne aux appareils d'ambiance une
 * vraie vie lumineuse (respiration, chenillard le long de la salle) et se sert
 * de la position de chacun dans la pièce pour décaler les phases.
 *
 * La couleur, elle, ne vient pas d'ici : la salle suit la palette de l'écran.
 * Une figure d'ambiance ne change donc que le niveau et la luminosité, jamais
 * la teinte. Un effet de couleur locale ferait diverger la salle de la
 * projection, qui reste la référence.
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

/** Vocabulaire temporel des looks quand la salle n'a qu'un appareil. */
export type SoloAmbientPattern =
  | "pose"
  | "pouls"
  | "bascule"
  | "derive"
  | "respiration"
  | "eclat"
  | "onde";

export interface AmbientLookInput {
  frame: FrameState;
  /** Teinte imposée, quand le show mesure celle du mur. Sinon la palette. */
  hue?: number;
  /** Position de l'appareil sur la largeur, de 0 (gauche) à 1 (droite). */
  positionRatio: number;
  /**
   * Vrai quand l'appareil est seul dans la salle.
   *
   * Un chenillard à plusieurs appareils décale l'onde selon l'emplacement. Seul,
   * ce décalage n'a plus de sens : l'appareil tomberait à contretemps du temps
   * fort s'il n'est pas au centre. Un appareil seul pulse donc sur le temps, où
   * qu'il soit placé.
   */
  solo?: boolean;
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
  const { frame, positionRatio, pattern } = input;
  const chorus = clamp01(frame.chorus ?? 0);
  const energy = clamp01(frame.energy);
  const beats = frame.beatIndex + clamp01(frame.beatPhase);
  // Une seule teinte pour toute la salle : celle de l'écran. La teinte
  // d'accent ne sert qu'à marquer un impact, jamais de fond permanent.
  const hue = wrapHue(
    input.hue !== undefined && Number.isFinite(input.hue)
      ? input.hue
      : frame.palette.hue,
  );
  const saturation = clamp01(frame.palette.saturation);

  switch (pattern) {
    case "palette":
      return {
        hue,
        saturation,
        lightnessDelta: 0,
        dimmerScale: 1,
      };

    case "roule": {
      // Le roulement ne tourne plus la teinte : il fait seulement passer la
      // salle par une respiration de luminosité, pour que le regard suive un
      // mouvement sans quitter la couleur de l'écran.
      const breath = 0.5 + 0.5 * Math.cos((2 * Math.PI * beats) / TUNING.ambientPatternBeats);
      return {
        hue,
        saturation,
        lightnessDelta: 0.05 * chorus,
        dimmerScale: 0.82 + 0.18 * breath,
      };
    }

    case "chenillard": {
      // L'onde de dimmer parcourt la largeur : chaque appareil s'allume quand
      // la crête l'atteint. Au centre, elle tombe pile sur le temps fort. Un
      // appareil seul n'a pas de voisin à devancer : sa crête reste sur le temps,
      // sinon il pulse à contretemps selon l'endroit où il est posé.
      const anchor = input.solo === true ? 0.5 : positionRatio;
      const pulse = 0.5 + 0.5 * Math.cos(2 * Math.PI * (clamp01(frame.beatPhase) - (anchor - 0.5)));
      return {
        hue,
        saturation,
        lightnessDelta: 0,
        dimmerScale: TUNING.chaseFloor + (1 - TUNING.chaseFloor) * pulse,
      };
    }

    case "respiration": {
      // Un souffle lent sur la durée de l'effet, plus lumineux avec l'énergie.
      const breath = 0.5 + 0.5 * Math.cos((2 * Math.PI * beats) / TUNING.ambientPatternBeats);
      return {
        hue,
        saturation: clamp01(saturation * 0.85),
        lightnessDelta: 0.1 * energy,
        dimmerScale: 0.7 + 0.3 * breath,
      };
    }
  }
}

/** Entrée d'un effet d'ambiance solo, sans position dans la salle. */
export interface SoloAmbientInput {
  frame: FrameState;
  /** Teinte principale imposée, quand le show mesure celle du mur. */
  hue?: number;
  pattern: SoloAmbientPattern;
}

/**
 * Effet d'un look solo, lisible par un seul appareil.
 *
 * Le vocabulaire remplace les motifs multi-appareils (chenillard, opposition)
 * qui dégénèrent en simples variations de dimmer quand il n'y a qu'une lampe.
 * Tout vient du temps musical et de la palette : aucun état, aucun aléa, et
 * aucune dépendance à la position de l'appareil dans la salle.
 */
export function soloAmbientLook(input: SoloAmbientInput): AmbientLook {
  const { frame, pattern } = input;
  const energy = clamp01(frame.energy);
  const beats = frame.beatIndex + clamp01(frame.beatPhase);
  const primary = wrapHue(
    input.hue !== undefined && Number.isFinite(input.hue)
      ? input.hue
      : frame.palette.hue,
  );
  const accent = wrapHue(frame.palette.accent);
  const saturation = clamp01(frame.palette.saturation);

  switch (pattern) {
    case "pose":
      return { hue: primary, saturation, lightnessDelta: 0, dimmerScale: 1 };

    case "pouls": {
      const phase = clamp01(frame.beatPhase);
      const pulse = Math.pow(1 - phase, TUNING.soloPulseDecay);
      return {
        hue: primary,
        saturation,
        lightnessDelta: 0,
        dimmerScale: TUNING.soloPulseFloor + (1 - TUNING.soloPulseFloor) * pulse,
      };
    }

    case "bascule": {
      const segment = Math.floor(beats / TUNING.soloFlipBeats);
      const within = beats - segment * TUNING.soloFlipBeats;
      const accentOn = modulo(segment, 2) === 1;
      const calm = 1 - clamp01(energy / TUNING.soloFlipEnergyThreshold);
      const blendBeats = TUNING.soloFlipCalmBlendBeats * calm;
      const blend = blendBeats > 0 ? clamp01(within / blendBeats) : 1;
      const accentWeight = accentOn ? blend : 1 - blend;
      return {
        hue: mixHue(primary, accent, accentWeight),
        saturation,
        lightnessDelta: 0,
        dimmerScale: 1,
      };
    }

    case "derive": {
      // Dérive bornée autour de la dominante, dans l'amplitude mono dédiée
      // (±soloMonoDriftHueDeg) : ce vocabulaire n'existe qu'à un seul appareil,
      // qui n'a que sa couleur pour vivre. La sinusoïde symétrique garde sa
      // moyenne circulaire sur la dominante, le public reconnaît la palette de
      // la section et la transition signifiante reste portée par la scène.
      const phase = (2 * Math.PI * beats) / TUNING.soloDriftBeats;
      const offset = TUNING.soloMonoDriftHueDeg * Math.sin(phase);
      return {
        hue: wrapHue(primary + offset),
        saturation,
        lightnessDelta: 0,
        dimmerScale: 1,
      };
    }

    case "respiration": {
      const breath = 0.5 + 0.5 * Math.cos((2 * Math.PI * beats) / TUNING.soloBreathBeats);
      return {
        hue: primary,
        saturation,
        lightnessDelta: TUNING.soloBreathLightness * energy,
        dimmerScale: TUNING.soloBreathFloor + (1 - TUNING.soloBreathFloor) * breath,
      };
    }

    case "eclat": {
      // Éclat syncopé : une frappe brève au début du temps, puis un creux franc
      // jusqu'au suivant. Les temps pairs claquent à pleine force, les impairs
      // ne répondent qu'à une part réduite : la syncope se lit dans la durée,
      // sans jamais frapper hors du temps. La teinte reste celle de la palette.
      const phase = clamp01(frame.beatPhase);
      const decayed = Math.pow(1 - phase, TUNING.soloMonoEclatDecay);
      const weight =
        modulo(frame.beatIndex, 2) === 0 ? 1 : TUNING.soloMonoEclatOffWeight;
      const spike = clamp01(decayed * weight);
      return {
        hue: primary,
        saturation,
        lightnessDelta: TUNING.soloMonoEclatLightness * spike * energy,
        dimmerScale: TUNING.soloMonoEclatFloor + (1 - TUNING.soloMonoEclatFloor) * spike,
      };
    }

    case "onde": {
      // Onde lente de luminosité sur deux phrases : la salle monte et redescend
      // lentement, là où la respiration souffle sur une seule phrase. Aucun
      // pic par temps : l'effet vit dans la durée, pas dans la frappe.
      const wave = 0.5 + 0.5 * Math.cos((2 * Math.PI * beats) / TUNING.soloMonoOndeBeats);
      return {
        hue: primary,
        saturation,
        lightnessDelta: TUNING.soloMonoOndeLightness * wave * energy,
        dimmerScale: TUNING.soloMonoOndeFloor + (1 - TUNING.soloMonoOndeFloor) * wave,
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

function modulo(value: number, divisor: number): number {
  const remainder = value % divisor;
  return remainder < 0 ? remainder + divisor : remainder;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
