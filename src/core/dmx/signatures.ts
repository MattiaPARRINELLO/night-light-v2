/**
 * Gestes de transition blancs avant les grands moments du morceau.
 *
 * Trois figures collectives, fonctions pures de la frame :
 * - ascension : avant une scène sombre, les lyres partent du centre bas et
 *   montent vers le plafond en blanc max, puis se coupent et se replacent dans
 *   le noir ;
 * - éventail : avant un drop, elles s'ouvrent du centre bas vers les deux
 *   côtés du plafond, en blanc max ;
 * - plongée : avant un refrain, elles descendent du plafond vers le centre bas,
 *   en blanc max.
 */

import type { FrameState } from "../families/types";
import type { Point3 } from "./aim";
import { TUNING } from "./tuning";
import type { Fixture, Patch } from "./types";

/** État du geste d'ascension vers une scène sombre. */
export type AscensionState =
  | { phase: "montee"; progress: number }
  | { phase: "noir" };

/** Geste spécial de transition, ou `null` hors fenêtre. */
export type SpecialGesture =
  | { kind: "ascension"; phase: "montee"; progress: number }
  | { kind: "ascension"; phase: "noir" }
  | { kind: "eventail"; progress: number }
  | { kind: "plongee"; progress: number };

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function beatPeriodSec(frame: FrameState): number {
  const gap = frame.beatGapAverage ?? frame.beatGap ?? TUNING.movementDefaultBeatSec;
  if (!Number.isFinite(gap)) return TUNING.movementDefaultBeatSec;
  return Math.min(TUNING.movementMaxBeatSec, Math.max(TUNING.movementMinBeatSec, gap));
}

function transitionWindow(frame: FrameState, end: number): { progress: number } | null {
  const lead = Math.max(0.05, TUNING.ascensionLeadBeats * beatPeriodSec(frame));
  const start = end - lead;
  if (frame.t < start - 1e-9 || frame.t >= end - 1e-9) return null;
  return { progress: clamp01((frame.t - start) / Math.max(1e-6, end - start)) };
}

/** Geste spécial actif pour la frame, selon la scène à venir. */
export function specialGestureAt(frame: FrameState): SpecialGesture | null {
  if (frame.scene.mood === "sombre") return { kind: "ascension", phase: "noir" };
  const next = frame.nextScene;
  if (next === undefined) return null;
  if (next.mood === "sombre") {
    const window = transitionWindow(frame, next.start);
    return window === null
      ? null
      : { kind: "ascension", phase: "montee", progress: window.progress };
  }
  if (next.role === "drop" || next.reason === "drop") {
    const window = transitionWindow(frame, next.start);
    return window === null ? null : { kind: "eventail", progress: window.progress };
  }
  if (next.role === "refrain") {
    const window = transitionWindow(frame, next.start);
    return window === null ? null : { kind: "plongee", progress: window.progress };
  }
  return null;
}

/** Phase d'ascension de la frame, ou `null` hors de ce geste. */
export function ascensionAt(frame: FrameState): AscensionState | null {
  const gesture = specialGestureAt(frame);
  if (gesture === null || gesture.kind !== "ascension") return null;
  return gesture.phase === "noir"
    ? { phase: "noir" }
    : { phase: "montee", progress: gesture.progress };
}

function bottomHeight(patch: Patch): number {
  return Math.max(0, Math.min(TUNING.ascensionLowHeightM, patch.zone.height));
}

function ceilHeight(patch: Patch): number {
  return Number.isFinite(patch.room.trussHeight)
    ? Math.max(patch.room.trussHeight, patch.room.height)
    : patch.room.height;
}

/** Point visé par les lyres pendant le geste d'ascension. */
export function ascensionTarget(patch: Patch, state: AscensionState): Point3 {
  const center = patch.zone.area.center;
  if (state.phase === "noir") {
    return { x: center.x, y: patch.zone.height, z: center.z };
  }
  const eased = state.progress * state.progress;
  const bottom = bottomHeight(patch);
  return {
    x: center.x,
    y: bottom + (ceilHeight(patch) - bottom) * eased,
    z: center.z,
  };
}

/** Point visé par une lyre pour le geste spécial courant. */
export function specialGestureTarget(
  patch: Patch,
  fixture: Fixture,
  gesture: SpecialGesture,
): Point3 {
  if (gesture.kind === "ascension") {
    return ascensionTarget(
      patch,
      gesture.phase === "noir" ? { phase: "noir" } : { phase: "montee", progress: gesture.progress },
    );
  }
  const center = patch.zone.area.center;
  const bottom = bottomHeight(patch);
  const top = ceilHeight(patch);
  const eased = gesture.progress * gesture.progress;
  if (gesture.kind === "eventail") {
    const side = fixture.placement.position.x >= center.x ? 1 : -1;
    const spread = Math.max(0, patch.room.width * TUNING.eventailSpreadShare);
    return {
      x: center.x + side * spread * eased,
      y: bottom + (top - bottom) * eased,
      z: center.z,
    };
  }
  return {
    x: center.x,
    y: top + (bottom - top) * eased,
    z: center.z,
  };
}
