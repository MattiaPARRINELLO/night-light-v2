/**
 * Caméra et projection de la salle, sans toile ni DOM.
 *
 * Ce module est le socle géométrique du simulateur et du placement à la souris.
 * Il projette un point de la salle vers l'écran et fait l'inverse sous forme de
 * rayon, ce qui permet de savoir où l'utilisateur désigne un plan horizontal.
 * Toutes les fonctions sont pures et testables sans navigateur.
 *
 * Repère : `x` vers la droite, `y` vers le haut, `z` vers le public, origine au
 * sol au centre de la salle, tout en mètres (voir #141).
 */

import type { Fixture, Patch, Room } from "./types";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface ProjectedPoint extends ScreenPoint {
  depth: number;
}

/** Réglages de la caméra orbitale. */
export interface SceneView {
  yawDeg: number;
  pitchDeg: number;
  distance: number;
}

export interface Camera {
  eye: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
}

/** Champ vertical de la caméra, en degrés. */
export const FIELD_OF_VIEW_DEG = 45;
/** En deçà, un point est derrière la caméra et ne se projette pas. */
const NEAR_PLANE_M = 0.1;

/**
 * Projection d'un point de la salle vers les coordonnées de la toile.
 *
 * Renvoie `null` derrière la caméra : un point proche du plan focal partirait à
 * l'infini et dessinerait un faisceau aberrant.
 */
export function projectPoint(
  point: Vec3,
  room: Room,
  view: SceneView,
  width: number,
  height: number,
): ProjectedPoint | null {
  const camera = cameraFor(room, view);
  const relative = subtract(point, camera.eye);

  const depth = dot(relative, camera.forward);
  if (depth <= NEAR_PLANE_M) return null;

  // La focale est exprimée en fraction de la demi-hauteur : un champ vertical
  // de 45° garde des pixels carrés quel que soit le rapport de la toile.
  const focal = 1 / Math.tan(degreesToRadians(FIELD_OF_VIEW_DEG) / 2);
  const scale = (height / 2) * focal;

  return {
    x: width / 2 + (dot(relative, camera.right) / depth) * scale,
    y: height / 2 - (dot(relative, camera.up) / depth) * scale,
    depth,
  };
}

/**
 * Rayon qui part de la caméra et traverse un point de la toile.
 *
 * `null` quand la salle ou la vue est dégénérée : l'appelant ne peut alors pas
 * placer un appareil, mieux vaut ne rien faire qu'écrire une position absurde.
 */
export function screenRay(
  point: ScreenPoint,
  room: Room,
  view: SceneView,
  width: number,
  height: number,
): { origin: Vec3; direction: Vec3 } | null {
  if (!(width > 0) || !(height > 0)) return null;

  const camera = cameraFor(room, view);
  const focal = 1 / Math.tan(degreesToRadians(FIELD_OF_VIEW_DEG) / 2);
  const scale = (height / 2) * focal;
  if (!(scale > 0)) return null;

  const offsetX = (point.x - width / 2) / scale;
  const offsetY = -(point.y - height / 2) / scale;
  const direction = normalize({
    x: camera.forward.x + camera.right.x * offsetX + camera.up.x * offsetY,
    y: camera.forward.y + camera.right.y * offsetX + camera.up.y * offsetY,
    z: camera.forward.z + camera.right.z * offsetX + camera.up.z * offsetY,
  });

  return { origin: camera.eye, direction };
}

/** Intersection d'un rayon avec un plan horizontal `y = planeY`. */
export function intersectHorizontalPlane(
  ray: { origin: Vec3; direction: Vec3 },
  planeY: number,
): Vec3 | null {
  const dy = ray.direction.y;
  if (Math.abs(dy) < 1e-6) return null;

  const distance = (planeY - ray.origin.y) / dy;
  if (!(distance > 0)) return null;

  return {
    x: ray.origin.x + ray.direction.x * distance,
    y: planeY,
    z: ray.origin.z + ray.direction.z * distance,
  };
}

/** Point de la salle sous le curseur, sur un plan horizontal donné. */
export function screenToPlane(
  point: ScreenPoint,
  room: Room,
  view: SceneView,
  width: number,
  height: number,
  planeY: number,
): Vec3 | null {
  const ray = screenRay(point, room, view, width, height);
  if (ray === null) return null;
  return intersectHorizontalPlane(ray, planeY);
}

/**
 * Appareil le plus proche du curseur, ou `null`.
 *
 * Le rayon de clic est exprimé en pixels : le corps est petit sur la toile, un
 * clic exact serait impossible. À distance égale, l'appareil le plus proche de
 * la caméra gagne, pour que l'on attrape celui de devant.
 */
export function hitFixture(
  point: ScreenPoint,
  patch: Patch,
  view: SceneView,
  width: number,
  height: number,
  radiusPx = 14,
): Fixture | null {
  let best: { fixture: Fixture; distance: number; depth: number } | null = null;

  for (const fixture of patch.fixtures) {
    const projected = projectPoint(fixture.placement.position, patch.room, view, width, height);
    if (projected === null) continue;

    const distance = Math.hypot(projected.x - point.x, projected.y - point.y);
    if (distance > radiusPx) continue;
    if (best === null || distance < best.distance - 0.001) {
      best = { fixture, distance, depth: projected.depth };
      continue;
    }
    // Égalité de distance à l'écran : l'appareil le plus proche passe devant.
    if (Math.abs(distance - best.distance) <= 0.001 && projected.depth < best.depth) {
      best = { fixture, distance, depth: projected.depth };
    }
  }

  return best?.fixture ?? null;
}

/**
 * Caméra orbitale : le centre de la salle est toujours au centre de la toile.
 *
 * Exportée pour que le placement et le dessin partagent exactement la même
 * caméra ; un décalage entre les deux ferait glisser les appareils au clic.
 */
export function cameraFor(room: Room, view: SceneView): Camera {
  const target = { x: 0, y: room.height / 2, z: 0 };
  const yaw = degreesToRadians(view.yawDeg);
  const pitch = degreesToRadians(clamp(view.pitchDeg, -89, 89));
  const distance = Math.max(0.1, view.distance);

  const offset = {
    x: Math.sin(yaw) * Math.cos(pitch),
    y: Math.sin(pitch),
    z: Math.cos(yaw) * Math.cos(pitch),
  };
  const eye = {
    x: target.x + offset.x * distance,
    y: target.y + offset.y * distance,
    z: target.z + offset.z * distance,
  };

  const forward = normalize({
    x: target.x - eye.x,
    y: target.y - eye.y,
    z: target.z - eye.z,
  });
  // `right` se déduit du monde et non de l'écran : une caméra ne roule pas,
  // l'horizon reste horizontal quel que soit le yaw.
  const right = normalize(cross(forward, { x: 0, y: 1, z: 0 }));
  const up = cross(right, forward);

  return { eye, right, up, forward };
}

export function subtract(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function normalize(vector: Vec3): Vec3 {
  const length = Math.hypot(vector.x, vector.y, vector.z);
  if (length === 0) return { x: 0, y: 0, z: 1 };
  return { x: vector.x / length, y: vector.y / length, z: vector.z / length };
}

function degreesToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
