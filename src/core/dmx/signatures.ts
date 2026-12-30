/**
 * Gestes de transition avant les grands moments du morceau.
 *
 * Cinq figures, fonctions pures de la frame :
 * - éventail : avant un drop, les lyres montent du centre bas vers le plafond,
 *   en écartant les côtés en duo et en montée verticale seule en mono ;
 * - ciseau : avant un drop, les lyres traversent la scène en diagonale et se
 *   croisent au centre ;
 * - plongée : avant un refrain, elles descendent du plafond vers le centre bas ;
 * - balayage : avant un refrain, elles balaient la salle de gauche à droite
 *   dans la couleur de la scène ;
 * - hélice : avant une montée, elles tournent en cercle en gagnant de la hauteur.
 *
 * Le choix entre deux gestes d'un même moment est déterministe (graine et
 * scène), jamais aléatoire.
 */

import type { FrameState } from "../families/types";
import { hash01 } from "../series";
import type { Point3 } from "./aim";
import { rigProfile } from "./rig";
import { TUNING } from "./tuning";
import type { Fixture, Patch } from "./types";

export type GestureKind = "eventail" | "ciseau" | "plongee" | "balayage" | "helice";

/** Geste spécial de transition, ou `null` hors fenêtre. */
export type SpecialGesture = { kind: GestureKind; progress: number };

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

function gestureChoice(frame: FrameState, index: number, salt: number): number {
  return hash01(frame.seed * 31 + index * 17 + salt);
}

/** Geste spécial actif pour la frame, selon la scène à venir. */
export function specialGestureAt(frame: FrameState): SpecialGesture | null {
  const next = frame.nextScene;
  if (next === undefined) return null;
  if (next.role === "drop" || next.reason === "drop") {
    // Une scène sombre juste avant ne doit pas se terminer par un blanc
    // aveuglant : l'éventail et le ciseau ne partent que d'une scène allumée.
    if (frame.scene.mood === "sombre") return null;
    const window = transitionWindow(frame, next.start);
    if (window === null) return null;
    const kind: GestureKind =
      gestureChoice(frame, next.index, 5) < 0.5 ? "eventail" : "ciseau";
    return { kind, progress: window.progress };
  }
  if (next.role === "refrain") {
    const window = transitionWindow(frame, next.start);
    if (window === null) return null;
    const kind: GestureKind =
      gestureChoice(frame, next.index, 11) < 0.5 ? "plongee" : "balayage";
    return { kind, progress: window.progress };
  }
  if (next.role === "montee" || next.reason === "build") {
    const window = transitionWindow(frame, next.start);
    if (window === null) return null;
    return { kind: "helice", progress: window.progress };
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
  const height = top - bottom;
  const side = fixture.placement.position.x >= center.x ? 1 : -1;
  const singleHead = rigProfile(patch).mobileCount <= 1;
  // Départ franc et rapide, arrivée qui se pose : le geste doit claquer avant
  // le drop ou le refrain, pas démarrer mollement.
  const rest = 1 - gesture.progress;
  const eased = 1 - rest * rest * rest;
  if (gesture.kind === "eventail") {
    const spread = Math.max(0, patch.room.width * TUNING.eventailSpreadShare);
    return {
      x: singleHead ? center.x : center.x + side * spread * eased,
      y: bottom + height * eased,
      z: center.z,
    };
  }
  if (gesture.kind === "ciseau") {
    const spread = Math.max(0, patch.room.width * TUNING.eventailSpreadShare);
    return {
      x: center.x + side * spread * (1 - 2 * eased),
      y: bottom + height * eased,
      z: center.z,
    };
  }
  if (gesture.kind === "balayage") {
    const span = Math.max(0, patch.room.width * TUNING.balayageSpanShare);
    return {
      x: center.x - side * span * (2 * eased - 1),
      y: bottom + height * TUNING.balayageHeightShare,
      z: center.z,
    };
  }
  if (gesture.kind === "helice") {
    const radiusX = Math.max(0, patch.room.width * TUNING.heliceRadiusXShare);
    const radiusZ = Math.max(0, patch.room.depth * TUNING.heliceRadiusZShare);
    const phase = side < 0 ? 0 : Math.PI;
    const angle = phase + eased * Math.PI * 2;
    return {
      x: center.x + radiusX * Math.cos(angle),
      y: bottom + height * (TUNING.heliceHeightShare + TUNING.heliceRiseShare * eased),
      z: center.z + radiusZ * Math.sin(angle),
    };
  }
  return {
    x: center.x,
    y: top - height * eased,
    z: center.z,
  };
}
