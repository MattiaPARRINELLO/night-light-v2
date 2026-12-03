/**
 * Strobe DMX : événements courts, variés et lisibles.
 *
 * Le strobe n'est pas une variation de dimmer de plus : c'est une couche qui
 * décide, à certains moments seulement, que la salle claque. Quatre sources se
 * disputent la frame : un drop, une montée qui monte, un temps de refrain et un
 * temps explosif. La plus forte gagne.
 *
 * Le style et la durée d'un drop changent avec la graine du morceau et l'index
 * de scène : deux drops ne claquent pas pareil. Le tout reste une fonction pure
 * de la frame, sans aléa système ni état accumulé.
 */

import type { FrameState } from "../families/types";
import type { RenderSettings } from "../../types";
import { hash01 } from "./hash";
import type { RigMode } from "./rig";
import { TUNING } from "./tuning";

/** Couleur d'un strobe : blanc pur ou teinte du morceau. */
export type StrobeColor = "blanc" | "couleur";

/** Forme du strobe. */
export type StrobeStyle = "blanc" | "couleur" | "cotes" | "coupe";

export interface StrobeState {
  /** Vrai quand la frame est dans un événement de strobe. */
  active: boolean;
  /** Intensité du strobe, 0..1. */
  intensity: number;
  /** Fréquence du strobe, en hertz. */
  frequencyHz: number;
  style: StrobeStyle;
  color: StrobeColor;
  /** Côté visé par un strobe latéral, 0 pour toute la salle. */
  side: -1 | 0 | 1;
  /** Ouverture du shutter pour un appareil sans canal strobe, 0 ou 1. */
  gate: number;
  /** Phase de coupure : la salle doit rester noire malgré l'événement. */
  blackout: boolean;
}

const INACTIVE: StrobeState = {
  active: false,
  intensity: 0,
  frequencyHz: 0,
  style: "blanc",
  color: "blanc",
  side: 0,
  gate: 0,
  blackout: false,
};

/** Strobe applicable à la frame, ou inactif. */
export function strobeFor(
  frame: FrameState,
  settings: RenderSettings,
  mode: RigMode = "troupe",
): StrobeState {
  if (settings.reduced) return INACTIVE;
  const budget = clamp01(settings.flashes / 1.5);
  if (budget <= 0) return INACTIVE;

  // Le budget calme le strobe sans l'éteindre tant qu'il reste des flashs : sans
  // ce plancher, un curseur à 30 % rendait les drops totalement muets.
  const force = TUNING.strobeBudgetFloor + (1 - TUNING.strobeBudgetFloor) * budget;
  const candidates: StrobeState[] = [];
  const drop = dropStrobe(frame, force);
  if (drop !== null) candidates.push(drop);
  const build = buildStrobe(frame, force);
  if (build !== null) candidates.push(build);
  const chorus = chorusStrobe(frame, force);
  if (chorus !== null) candidates.push(chorus);
  const explosive = explosiveStrobe(frame, force);
  if (explosive !== null) candidates.push(explosive);

  if (candidates.length === 0) return INACTIVE;
  candidates.sort((left, right) => right.intensity - left.intensity);
  const best = candidates[0]!;

  // Avec une seule tête, un strobe « côtés » n'a aucun sens : elle claque
  // toujours, au centre. En duo et en troupe, l'alternance reste lisible.
  if (mode === "solo" && best.style === "cotes") {
    return { ...best, style: "blanc", color: "blanc", side: 0 };
  }
  return best;
}

/** Valeur DMX d'un canal strobe pour une fréquence donnée. */
export function strobeChannelDmx(frequencyHz: number): number {
  const span = TUNING.strobeMaxDmxHz - TUNING.strobeMinHz;
  const ratio = clamp01((frequencyHz - TUNING.strobeMinHz) / Math.max(span, 0.001));
  return Math.round(ratio * 255);
}

/** Strobe de drop : le grand moment, celui qui doit surprendre. */
function dropStrobe(frame: FrameState, force: number): StrobeState | null {
  if (!Number.isFinite(frame.dropAge)) return null;

  // L'heure du drop entre dans le sel : deux drops de la même scène ne prennent
  // pas forcément le même style.
  const dropTime = Math.round(frame.t - frame.dropAge);
  const variant = hash01(frame.seed, frame.scene.index, dropTime * 31 + 17);
  const duration = TUNING.dropStrobeMinSec + variant * TUNING.dropStrobeSecSpan;
  if (frame.dropAge > duration) return null;

  const drop = clamp01(frame.drop);
  // Le drop doit vraiment exister : un impact très ancien ou nul ne déclenche
  // pas un strobe de politesse.
  if (drop <= 0.04 && frame.dropAge > 0.2) return null;

  const fade = 1 - frame.dropAge / duration;
  const intensity = clamp01((0.35 + 0.65 * drop) * (0.5 + 0.5 * fade)) * force;
  const style = dropStyle(variant);
  return stateOf(frame, style, intensity, TUNING.dropStrobeBaseHz + variant * TUNING.dropStrobeHzSpan);
}

/** Strobe de montée : il accélère à mesure que la salle monte. */
function buildStrobe(frame: FrameState, force: number): StrobeState | null {
  const build = clamp01(frame.build);
  if (build < TUNING.buildStrobeStart) return null;
  if (frame.scene.role !== "montee" && frame.scene.reason !== "build" && build < 0.65) {
    return null;
  }

  const progress = (build - TUNING.buildStrobeStart) / (1 - TUNING.buildStrobeStart);
  const intensity = clamp01(progress * progress * 0.7) * force;
  const variant = hash01(frame.seed, frame.scene.index, 31);
  const style: StrobeStyle = variant < 0.6 ? "blanc" : "couleur";
  return stateOf(
    frame,
    style,
    intensity,
    TUNING.buildStrobeBaseHz + progress * TUNING.buildStrobeHzSpan,
  );
}

/** Strobe de refrain : quelques temps claquent, pas tous, sinon c'est un métronome. */
function chorusStrobe(frame: FrameState, force: number): StrobeState | null {
  const chorus = clamp01(frame.chorus ?? 0);
  if (chorus < 0.3 || frame.beat < 0.6) return null;

  const chance = hash01(frame.seed, frame.scene.index, Math.floor(frame.beatIndex / 2));
  if (chance > TUNING.chorusStrobeChance) return null;

  const intensity = clamp01((0.3 + 0.55 * chorus) * frame.beat) * force;
  const style: StrobeStyle = chance < 0.22 ? "blanc" : "couleur";
  return stateOf(frame, style, intensity, TUNING.chorusStrobeHz + chance * 4);
}

/** Strobe explosif : un coup de temps en temps dans les passages chauds. */
function explosiveStrobe(frame: FrameState, force: number): StrobeState | null {
  const chaud =
    frame.scene.mood === "explosif" ||
    frame.scene.role === "drop" ||
    frame.scene.role === "refrain";
  if (!chaud || frame.beat < 0.7) return null;

  const slot = Math.floor(frame.beatIndex / 4);
  const chance = hash01(frame.seed, frame.scene.index, slot + 73);
  if (chance > TUNING.explosiveStrobeChance) return null;

  const intensity = clamp01(frame.beat * 0.55 + frame.energy * 0.2) * force;
  const style: StrobeStyle = chance < 0.12 ? "cotes" : "blanc";
  return stateOf(frame, style, intensity, TUNING.explosiveStrobeHz);
}

/** Style d'un drop, tiré de sa variation : aucun drop ne ressemble au précédent. */
function dropStyle(variant: number): StrobeStyle {
  if (variant < 0.3) return "blanc";
  if (variant < 0.58) return "couleur";
  if (variant < 0.82) return "cotes";
  return "coupe";
}

function stateOf(
  frame: FrameState,
  style: StrobeStyle,
  intensity: number,
  frequencyHz: number,
): StrobeState {
  const frequency = clamp(frequencyHz, TUNING.strobeMinHz, TUNING.strobeMaxDmxHz);
  const blackout = style === "coupe" && frame.dropAge < 0.18;
  const side: -1 | 0 | 1 =
    style === "cotes" ? (Math.floor(frame.t * TUNING.strobeSideSwitchHz) % 2 === 0 ? -1 : 1) : 0;
  return {
    active: intensity > 0.02,
    intensity,
    frequencyHz: frequency,
    style,
    color: style === "blanc" || style === "coupe" ? "blanc" : "couleur",
    side,
    gate: blackout
      ? 0
      : strobeGate(frame.t, Math.min(frequency, TUNING.strobeSoftwareMaxHz)),
    blackout,
  };
}

/** Shutter ouvert ou fermé à l'instant `t` pour une fréquence donnée. */
export function strobeGate(t: number, frequencyHz: number): number {
  if (!Number.isFinite(t) || frequencyHz <= 0) return 0;
  const phase = (t * frequencyHz) % 1;
  return phase < TUNING.strobeDutyCycle ? 1 : 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
