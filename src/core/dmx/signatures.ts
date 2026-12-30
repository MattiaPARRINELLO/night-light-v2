/**
 * Gestes de transition blancs avant les grands moments du morceau.
 *
 * Deux figures collectives, fonctions pures de la frame :
 * - éventail : avant un drop, les lyres s'ouvrent du centre bas vers les deux
 *   côtés du plafond, en blanc max ;
 * - plongée : avant un refrain, elles descendent du plafond vers le centre bas,
 *   en blanc max.
 */

import type { FrameState } from "../families/types";
import type { Point3 } from "./aim";
import { TUNING } from "./tuning";
import type { Fixture, Patch } from "./types";

/** Geste spécial de transition, ou `null` hors fenêtre. */
export type SpecialGesture =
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
  const lead = Math.max(0.05, TUNING.specialGestureLeadBeats * beatPeriodSec(frame));
  const start = end - lead;
  if (frame.t < start - 1e-9 || frame.t >= end - 1e-9) return null;
  return { progress: clamp01((frame.t - start) / Math.max(1e-6, end - start)) };
}

/** Geste spécial actif pour la frame, selon la scène à venir. */
export function specialGestureAt(frame: FrameState): SpecialGesture | null {
  const next = frame.nextScene;
  if (next === undefined) return null;
  if (next.role === "drop" || next.reason === "drop") {
    // Une scène sombre juste avant ne doit pas se terminer par un blanc
    // aveuglant : l'éventail ne se déclenche que depuis une scène allumée.
    if (frame.scene.mood === "sombre") return null;
    const window = transitionWindow(frame, next.start);
    return window === null ? null : { kind: "eventail", progress: window.progress };
  }
  if (next.role === "refrain") {
    const window = transitionWindow(frame, next.start);
    return window === null ? null : { kind: "plongee", progress: window.progress };
  }
  return null;
}

function bottomHeight(patch: Patch): number {
  return Math.max(0, Math.min(TUNING.specialGestureLowHeightM, patch.zone.height));
}

function ceilHeight(patch: Patch): number {
  return Number.isFinite(patch.room.trussHeight)
    ? Math.max(patch.room.trussHeight, patch.room.height)
    : patch.room.height;
}

/** Point visé par une lyre pour le geste spécial courant. */
export function specialGestureTarget(
  patch: Patch,
  fixture: Fixture,
  gesture: SpecialGesture,
): Point3 {
  const center = patch.zone.area.center;
  const bottom = bottomHeight(patch);
  const top = ceilHeight(patch);
  // Départ franc et rapide, arrivée qui se pose : le geste doit claquer avant
  // le drop ou le refrain, pas démarrer mollement.
  const rest = 1 - gesture.progress;
  const eased = 1 - rest * rest * rest;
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
