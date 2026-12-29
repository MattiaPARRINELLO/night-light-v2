import type { FrameState } from "../families/types";
import type { Point3 } from "./aim";
import { TUNING } from "./tuning";
import type { Patch } from "./types";

/** État du geste d'ascension vers une scène sombre. */
export type AscensionState =
  | { phase: "montee"; progress: number }
  | { phase: "noir" };

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function beatPeriodSec(frame: FrameState): number {
  const gap = frame.beatGapAverage ?? frame.beatGap ?? TUNING.movementDefaultBeatSec;
  if (!Number.isFinite(gap)) return TUNING.movementDefaultBeatSec;
  return Math.min(TUNING.movementMaxBeatSec, Math.max(TUNING.movementMinBeatSec, gap));
}

/**
 * Gestes d'ascension blanche avant les scènes sombres.
 *
 * Dans les derniers temps de la scène qui précède une scène sombre, toutes les
 * lyres montent du centre bas vers le plafond en blanc. Dès l'entrée dans la
 * scène sombre, le faisceau se coupe et les têtes se replacent dans le noir.
 */
export function ascensionAt(frame: FrameState): AscensionState | null {
  if (frame.scene.mood === "sombre") {
    return { phase: "noir" };
  }
  const next = frame.nextScene;
  if (next === undefined || next.mood !== "sombre") return null;
  const leadSec = Math.max(0.05, TUNING.ascensionLeadBeats * beatPeriodSec(frame));
  const start = next.start - leadSec;
  if (frame.t < start - 1e-9 || frame.t >= next.start - 1e-9) return null;
  const progress = clamp01((frame.t - start) / Math.max(1e-6, next.start - start));
  return { phase: "montee", progress };
}

/** Point visé par les lyres pendant le geste, en ascension ou en noir. */
export function ascensionTarget(patch: Patch, state: AscensionState): Point3 {
  const center = patch.zone.area.center;
  if (state.phase === "noir") {
    return { x: center.x, y: patch.zone.height, z: center.z };
  }
  const bottom = Math.max(0, Math.min(TUNING.ascensionLowHeightM, patch.zone.height));
  const top = Number.isFinite(patch.room.trussHeight)
    ? Math.max(patch.room.trussHeight, patch.room.height)
    : patch.room.height;
  const eased = state.progress * state.progress;
  return {
    x: center.x,
    y: bottom + (top - bottom) * eased,
    z: center.z,
  };
}
