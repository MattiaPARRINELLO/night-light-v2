/**
 * Zone visée au sol par les appareils DMX (issue #182).
 *
 * Le directeur ne vise plus un point unique au centre de la salle : il répartit
 * les faisceaux sur une surface utile et évite une surface morte. Ce module
 * calcule les points visés, sans lire d'horloge ni tirer au hasard, pour que
 * deux appels avec la même frame donnent toujours le même univers.
 *
 * Repère de l'epic #141 : `x` vers la droite, `z` vers le public, origine au sol
 * au centre de la salle, tout en mètres.
 */

import type { Point3 } from "./aim";
import { TUNING } from "./tuning";
import type { AimZone, Room, ZoneCircle } from "./types";

/** Zone par défaut d'une salle qui n'en déclare pas encore. */
export function defaultZone(room: Room): AimZone {
  return {
    // Le centre de la salle est le seul point dont on sache qu'il est praticable
    // avant que l'utilisateur n'ait rien réglé.
    area: {
      center: { x: 0, z: 0 },
      radius: Math.min(room.width, room.depth) * TUNING.zoneRadiusRatio,
    },
    dead: null,
    // Une salle basse ne doit pas faire viser au-dessus du plafond.
    height: Math.min(TUNING.zonePreferredHeightM, room.height),
  };
}

/** Point visé par un appareil fixe : le centre de la zone utile. */
export function zoneCenterPoint(zone: AimZone): Point3 {
  return { x: zone.area.center.x, y: zone.height, z: zone.area.center.z };
}

/**
 * Point visé par un appareil mobile, déterministe à partir de la musique.
 *
 * Le point décrit une spirale dans la zone utile : l'angle avance d'un tour par
 * `zoneSweepBeats` temps forts, le rayon respire deux fois plus vite. L'index de
 * l'appareil décale la phase, ce qui écarte les faisceaux les uns des autres au
 * lieu de les superposer. Tout est une fonction pure de `beatIndex` et de
 * `beatPhase`, sans aléa ni horloge.
 */
export function zoneAimPoint(
  zone: AimZone,
  deviceIndex: number,
  beatIndex: number,
  beatPhase: number,
): Point3 {
  const beats = beatIndex + clamp(beatPhase, 0, 1);
  const devicePhase = deviceIndex * TUNING.zoneDevicePhaseStep;
  const angle = 2 * Math.PI * (beats / TUNING.zoneSweepBeats + devicePhase);
  const breath =
    0.5 +
    0.5 *
      Math.sin(2 * Math.PI * (beats / (TUNING.zoneSweepBeats / 2) + devicePhase));
  const radius =
    zone.area.radius *
    (TUNING.zoneRadiusMin + (TUNING.zoneRadiusMax - TUNING.zoneRadiusMin) * breath);

  const candidate = {
    x: zone.area.center.x + radius * Math.cos(angle),
    z: zone.area.center.z + radius * Math.sin(angle),
  };
  const safe = pushOutOfDead(candidate, zone);

  return { x: safe.x, y: zone.height, z: safe.z };
}

/** Vrai si le point tombe strictement dans le disque. */
export function circleContains(circle: ZoneCircle, x: number, z: number): boolean {
  return Math.hypot(x - circle.center.x, z - circle.center.z) < circle.radius;
}

/**
 * Ramène un point hors de la zone morte, en restant dans la zone utile.
 *
 * Un point qui tombe dans la zone morte est projeté sur son bord, dans la
 * direction qui l'en éloigne déjà. Si la projection sort de la zone utile, elle
 * est ramenée sur le bord du disque utile. Quand les deux disques se touchent,
 * le point de la zone utile le plus éloigné du centre de la zone morte est le
 * seul refuge sûr : il est choisi dans la direction opposée.
 */
function pushOutOfDead(point: { x: number; z: number }, zone: AimZone): { x: number; z: number } {
  const dead = zone.dead;
  if (dead === null) return point;

  const margin = TUNING.zoneDeadMarginM;
  const distance = Math.hypot(point.x - dead.center.x, point.z - dead.center.z);
  if (distance >= dead.radius + margin) return point;

  const direction = unitFrom(dead.center, point);
  const pushed = {
    x: dead.center.x + direction.x * (dead.radius + margin),
    z: dead.center.z + direction.z * (dead.radius + margin),
  };
  const inside = clampToArea(pushed, zone.area);
  if (!circleContains(dead, inside.x, inside.z)) return inside;

  // Zone morte qui touche le bord de la zone utile : viser le point opposé.
  const away = unitFrom(dead.center, zone.area.center);
  const farthest = {
    x: zone.area.center.x + away.x * zone.area.radius,
    z: zone.area.center.z + away.z * zone.area.radius,
  };
  // Une zone morte qui couvrirait toute la zone utile ne laisse aucun point
  // sûr : le centre est alors renvoyé plutôt que de lever.
  return circleContains(dead, farthest.x, farthest.z) ? zone.area.center : farthest;
}

/** Ramène un point dans le disque utile, par une homothétie depuis son centre. */
function clampToArea(point: { x: number; z: number }, area: ZoneCircle): { x: number; z: number } {
  const distance = Math.hypot(point.x - area.center.x, point.z - area.center.z);
  if (distance <= area.radius) return point;

  const scale = area.radius / distance;
  return {
    x: area.center.x + (point.x - area.center.x) * scale,
    z: area.center.z + (point.z - area.center.z) * scale,
  };
}

/** Vecteur unitaire de `from` vers `to`, avec un repli stable si les points coïncident. */
function unitFrom(
  from: { x: number; z: number },
  to: { x: number; z: number },
): { x: number; z: number } {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const length = Math.hypot(dx, dz);
  if (length === 0) return { x: 1, z: 0 };
  return { x: dx / length, z: dz / length };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
