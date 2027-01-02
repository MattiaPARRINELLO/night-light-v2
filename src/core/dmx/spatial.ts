/**
 * Modèle de salle spatial déduit du patch (issue #276).
 *
 * Les rangs de mouvement ne doivent pas dépendre de l'ordre du patch ni des
 * identifiants : deux salles identiques doivent donner les mêmes groupes, même
 * si l'utilisateur a ajouté les appareils dans un autre ordre. Ce module lit
 * donc la géométrie réelle (position, accroche, dimensions de la salle) et en
 * tire un classement gauche vers droite et des rôles fonctionnels.
 *
 * Repère de l'epic #141 : `x` vers la droite, `y` vers le haut, `z` vers le
 * public, origine au sol au centre de la salle, tout en mètres.
 */

import type { Point3 } from "./aim";
import { TUNING } from "./tuning";
import type { Fixture, FixtureCategory, Patch, Room } from "./types";

/** Côté de la salle occupé par un appareil. */
export type SpatialSide = "gauche" | "centre" | "droite";

/** Rôle fonctionnel d'un appareil dans la salle. */
export type SpatialRole = "sol" | "fond" | "cotes" | "pont";

/** Appareil replacé dans la géométrie de la salle. */
export interface SpatialFixture {
  fixtureId: string;
  /** Catégorie de l'appareil, pour distinguer les washes mobiles du trio. */
  category?: FixtureCategory;
  position: Point3;
  /** Rang spatial gauche vers droite, 0..n-1. */
  rank: number;
  /** Position latérale normalisée, -1 à gauche, 0 au centre, 1 à droite. */
  lateral: number;
  /** Position en profondeur normalisée, -1 au fond, 1 côté public. */
  depth: number;
  side: SpatialSide;
  /** Rôles que l'appareil occupe réellement dans la salle. */
  roles: readonly SpatialRole[];
}

/** Groupes fonctionnels déduits de la salle. */
export interface SpatialGroups {
  /** Appareils posés au sol ou très bas. */
  sol: readonly string[];
  /** Appareils de la zone du fond, autour de l'écran. */
  fond: readonly string[];
  /** Appareils latéraux, séparés par côté. */
  cotes: { readonly gauche: readonly string[]; readonly droite: readonly string[] };
  /** Appareils accrochés au pont. */
  pont: readonly string[];
}

/** Salle vue par les primitives spatiales. */
export interface SpatialRoom {
  fixtures: readonly SpatialFixture[];
  groups: SpatialGroups;
  sides: { readonly gauche: readonly string[]; readonly centre: readonly string[]; readonly droite: readonly string[] };
}

/** Tolérance verticale d'accroche au sol ou au pont, en mètres. */
const HEIGHT_TOLERANCE_M = 0.25;
/** Part de la profondeur occupée par la zone du fond. */
const BACK_ZONE_RATIO = 0.25;

/** Classe les appareils de gauche à droite, avec des départages stables. */
export function sortFixturesSpatially(
  fixtures: readonly Fixture[],
  room: Room,
): Fixture[] {
  const halfWidth = Math.max(0.01, finiteOr(room.width, 10) / 2);
  const halfDepth = Math.max(0.01, finiteOr(room.depth, 8) / 2);
  return [...fixtures].sort((left, right) => {
    const a = left.placement.position;
    const b = right.placement.position;
    const ax = finiteOr(a.x, 0) / halfWidth;
    const bx = finiteOr(b.x, 0) / halfWidth;
    if (ax !== bx) return ax - bx;
    const az = finiteOr(a.z, 0) / halfDepth;
    const bz = finiteOr(b.z, 0) / halfDepth;
    if (az !== bz) return az - bz;
    const ay = finiteOr(a.y, 0);
    const by = finiteOr(b.y, 0);
    if (ay !== by) return ay - by;
    return compareIds(left.id, right.id);
  });
}

/** Modèle spatial complet d'un patch, indépendant de l'ordre d'insertion. */
export function spatialRoom(patch: Patch): SpatialRoom {
  const room = patch.room;
  const ordered = sortFixturesSpatially(patch.fixtures, room);
  const fixtures = ordered.map((fixture, rank) => spatialFixture(fixture, rank, room));

  const sol: string[] = [];
  const fond: string[] = [];
  const gauche: string[] = [];
  const droite: string[] = [];
  const pont: string[] = [];
  const sides = { gauche: [] as string[], centre: [] as string[], droite: [] as string[] };

  for (const entry of fixtures) {
    if (entry.roles.includes("sol")) sol.push(entry.fixtureId);
    if (entry.roles.includes("fond")) fond.push(entry.fixtureId);
    if (entry.roles.includes("pont")) pont.push(entry.fixtureId);
    if (entry.roles.includes("cotes")) {
      if (entry.side === "gauche") gauche.push(entry.fixtureId);
      if (entry.side === "droite") droite.push(entry.fixtureId);
    }
    sides[entry.side].push(entry.fixtureId);
  }

  return {
    fixtures,
    groups: { sol, fond, cotes: { gauche, droite }, pont },
    sides,
  };
}

/** Décrit un appareil dans la salle et lui attribue ses rôles. */
export function spatialFixture(
  fixture: Fixture,
  rank: number,
  room: Room,
): SpatialFixture {
  const position = fixture.placement.position;
  const x = finiteOr(position.x, 0);
  const y = finiteOr(position.y, 0);
  const z = finiteOr(position.z, 0);
  const width = Math.max(0.01, finiteOr(room.width, 10));
  const depth = Math.max(0.01, finiteOr(room.depth, 8));
  const trussHeight = finiteOr(room.trussHeight, Math.max(0, finiteOr(room.height, 4) - 0.5));
  const side = sideOf(x);
  const roles: SpatialRole[] = [];

  if (isOnTruss(fixture, y, trussHeight)) roles.push("pont");
  if (z <= -depth / 2 + depth * BACK_ZONE_RATIO) roles.push("fond");
  if (side !== "centre") roles.push("cotes");
  if (isOnFloor(fixture, y)) roles.push("sol");

  return {
    fixtureId: fixture.id,
    category: fixture.category,
    position: { x, y, z },
    rank,
    lateral: clamp(x / (width / 2), -1, 1),
    depth: clamp(z / (depth / 2), -1, 1),
    side,
    roles,
  };
}

/** Côté de la salle pour une coordonnée `x`, avec la même marge que les kicks. */
export function sideOf(x: number): SpatialSide {
  if (!Number.isFinite(x)) return "centre";
  if (x < -TUNING.doubleKickSideMarginM) return "gauche";
  if (x > TUNING.doubleKickSideMarginM) return "droite";
  return "centre";
}

function isOnFloor(fixture: Fixture, y: number): boolean {
  if (fixture.placement.mount === "sol") return true;
  return Math.abs(y) <= HEIGHT_TOLERANCE_M;
}

function isOnTruss(fixture: Fixture, y: number, trussHeight: number): boolean {
  if (fixture.placement.mount === "pont") return true;
  return Math.abs(y - trussHeight) <= HEIGHT_TOLERANCE_M;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
