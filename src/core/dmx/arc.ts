/**
 * Arc dramatique de la scène, lu dans la frame.
 *
 * Le directeur ne doit pas jouer la même chose sur un couplet calme et sur un
 * drop. Cet arc résume l'intention de la scène : à quel point pousser le
 * mouvement, et où poser le regard de la salle.
 */

import type { FrameState } from "../families/types";

/** Où la lumière doit regarder. */
export type LightFocus = "sol" | "ecran" | "salle";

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
  const arc = rawLightArc(frame);
  if (reduced) return arc;
  if (frame.scene.role === "drop" || frame.scene.reason === "drop") return arc;
  const calm = Math.max(clamp01(frame.rest ?? 0), clamp01(frame.withdrawal ?? 0));
  if (calm <= 0) return arc;
  const factor = clamp01(1 - 0.55 * calm);
  return {
    excitement: clamp01(arc.excitement * factor),
    motion: clamp01(arc.motion * factor),
    focus: calm > 0.55 && arc.focus === "ecran" ? "sol" : arc.focus,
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
