/**
 * Arc dramatique de la scène, lu dans la frame.
 *
 * Le directeur ne doit pas jouer la même chose sur un couplet calme et sur un
 * drop. Cet arc résume l'intention de la scène : à quel point pousser le
 * mouvement, et où poser le regard de la salle.
 */

import type { FrameState } from "../families/types";
import type { ScoreCue } from "../score";

/** Où la lumière doit regarder. */
export type LightFocus = "sol" | "ecran" | "salle";

/** Facteurs de modulation de l'arc par l'énergie cible d'un cue (#273). */
export const CUE_EXCITEMENT_FLOOR = 0.45;
export const CUE_MOTION_FLOOR = 0.6;

export interface LightArc {
  /** Excitation générale, 0..1. */
  excitement: number;
  /** Amplitude de mouvement, 0..1. */
  motion: number;
  /** Cible privilégiée. */
  focus: LightFocus;
}

/** Arc de la frame courante. */
export function lightArc(frame: FrameState, reduced = frame.reduced === true): LightArc {
  const raw = rawLightArc(frame);
  if (reduced) return raw;
  const isDrop = frame.scene.role === "drop" || frame.scene.reason === "drop";
  // Un impact garde toute sa puissance, même si sa cible d'arc est plus basse.
  const cued = isDrop || frame.cue === undefined ? raw : applyCueTarget(raw, frame.cue);
  if (isDrop) return cued;
  const calm = Math.max(clamp01(frame.rest ?? 0), clamp01(frame.withdrawal ?? 0));
  if (calm <= 0) return cued;
  const factor = clamp01(1 - 0.55 * calm);
  return {
    excitement: clamp01(cued.excitement * factor),
    motion: clamp01(cued.motion * factor),
    focus: calm > 0.55 && cued.focus === "ecran" ? "sol" : cued.focus,
  };
}

/**
 * Ajuste l'arc selon l'énergie cible du cue : un cue calme tire l'excitation
 * vers le bas, un cue de climax la laisse monter. Le focus reste porté par le
 * rôle de la scène, pour ne pas changer la direction de la lumière.
 */
function applyCueTarget(arc: LightArc, cue: ScoreCue): LightArc {
  const target = clamp01(cue.intent.energy);
  const excitementFactor = CUE_EXCITEMENT_FLOOR + (1 - CUE_EXCITEMENT_FLOOR) * target;
  const motionFactor = CUE_MOTION_FLOOR + (1 - CUE_MOTION_FLOOR) * target;
  return {
    ...arc,
    excitement: clamp01(arc.excitement * excitementFactor),
    motion: clamp01(arc.motion * motionFactor),
  };
}

function rawLightArc(frame: FrameState): LightArc {
  const role = frame.scene.role;
  const mood = frame.scene.mood;
  const chorus = clamp01(frame.chorus ?? 0);
  const build = clamp01(frame.build);
  const energy = clamp01(frame.energy);
  const hard = frame.hard === true ? 0.06 : 0;
  const dynamic = frame.dynamic === true ? 0.05 : 0;

  if (role === "intro" || role === "finale" || mood === "calme" || mood === "sombre") {
    return { excitement: 0.2 + energy * 0.1, motion: 0.3, focus: "sol" };
  }

  if (role === "drop") {
    return { excitement: 1, motion: 1, focus: "ecran" };
  }

  if (role === "montee") {
    return {
      excitement: clamp01(0.45 + build * 0.55 + hard + dynamic),
      motion: clamp01(0.55 + build * 0.4 + hard + dynamic),
      focus: build > 0.65 ? "ecran" : "salle",
    };
  }

  if (role === "refrain" || chorus > 0.25) {
    return {
      excitement: clamp01(0.7 + chorus * 0.25 + hard + dynamic),
      motion: clamp01(0.75 + hard + dynamic),
      focus: chorus > 0.35 ? "ecran" : "salle",
    };
  }

  return {
    excitement: clamp01(0.45 + energy * 0.2 + hard + dynamic),
    motion: clamp01(0.55 + energy * 0.15 + hard + dynamic),
    focus: "salle",
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
