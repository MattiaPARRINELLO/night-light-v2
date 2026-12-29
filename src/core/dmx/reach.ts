/**
 * Diagnostic d'atteignabilité d'un point de visée par une tête mobile.
 *
 * Le même calcul sert au filtrage de la chorégraphie et à l'affichage du setup :
 * une cible n'est retenue que si le pan et le tilt tombent vraiment dans la
 * course mécanique, avec une marge de butée. Les angles restent exprimés dans
 * le repère de la salle ; la conversion en coordonnée moteur est faite ici.
 */

import { aimAngles, angularDeltaDeg, equivalentMotorDeg, type Point3 } from "./aim";
import type { AimPoint, Fixture } from "./types";

/** Atteignabilité d'un point pour une tête donnée. */
export interface AimReach {
  point: AimPoint;
  /** Angles absolus dans le repère de la salle. */
  angles: { panDeg: number; tiltDeg: number };
  /** Coordonnées relatives au zéro mécanique, en degrés. Le tilt est signé. */
  panRelDeg: number;
  tiltRelDeg: number;
  /** Coordonnées angulaires absolues, bornées à la course. */
  panMotorDeg: number;
  tiltMotorDeg: number;
  /** Marge restante avant la butée la plus proche sur chaque axe. */
  panMarginDeg: number;
  tiltMarginDeg: number;
  distanceM: number;
  reachable: boolean;
}

/** Évalue l'atteignabilité d'un point 3D par une tête, avec marge de butée. */
export function aimReach(fixture: Fixture, point: AimPoint, marginDeg = 0): AimReach {
  const { panZeroDeg, panRangeDeg, tiltZeroDeg, tiltRangeDeg } =
    fixture.placement.orientation;
  const position = fixture.placement.position;
  const angles = aimAngles(position, point.position);
  const panRelDeg = panRelativeDeg(angles.panDeg, panZeroDeg, panRangeDeg);
  const tiltRelDeg = tiltRelativeDeg(angles.tiltDeg, tiltZeroDeg, tiltRangeDeg);
  const tiltHalfDeg = tiltRangeDeg / 2;
  const panMarginDeg = panMarginFor(panRelDeg, panRangeDeg);
  const tiltMarginDeg = Math.min(tiltHalfDeg + tiltRelDeg, tiltHalfDeg - tiltRelDeg);
  const distanceM = Math.hypot(
    point.position.x - position.x,
    point.position.y - position.y,
    point.position.z - position.z,
  );
  // Une course d'au moins un tour n'a pas de butée au zéro : toute direction
  // est atteignable et le joint est géré par le lissage de pan. Seule une
  // course finie impose de rester à `marginDeg` des deux extrémités.
  const panReachable =
    panRangeDeg > 2 * marginDeg &&
    (panRangeDeg >= 360 ||
      (panRelDeg >= marginDeg && panRelDeg <= panRangeDeg - marginDeg));
  const tiltReachable =
    tiltRangeDeg > 2 * marginDeg &&
    tiltRelDeg >= -tiltHalfDeg + marginDeg &&
    tiltRelDeg <= tiltHalfDeg - marginDeg;
  const reachable = panReachable && tiltReachable;
  return {
    point,
    angles,
    panRelDeg,
    tiltRelDeg,
    panMotorDeg: panZeroDeg + clamp(panRelDeg, 0, panRangeDeg),
    tiltMotorDeg: tiltZeroDeg + clamp(tiltRelDeg, -tiltHalfDeg, tiltHalfDeg),
    panMarginDeg: Math.max(0, panMarginDeg),
    tiltMarginDeg: Math.max(0, tiltMarginDeg),
    distanceM,
    reachable,
  };
}

/**
 * Marge restante avant la butée la plus proche sur le pan.
 *
 * Sur une course d'au moins un tour, le zéro n'est pas une butée physique :
 * la marge vaut la demi-course, et seule une demande de marge supérieure à la
 * demi-course rend l'axe inatteignable.
 */
function panMarginFor(panRelDeg: number, panRangeDeg: number): number {
  if (panRangeDeg >= 360) return panRangeDeg / 2;
  return Math.min(panRelDeg, panRangeDeg - panRelDeg);
}

/**
 * Coordonnée pan relative au zéro, dans le sens de la course.
 *
 * Sur une course d'au moins un tour, la direction se répète tous les 360° : on
 * retient l'équivalent dans la plage autorisée le plus proche de la référence
 * (position moteur précédente), au lieu d'un modulo sec qui sauterait au zéro.
 * Sans référence, le milieu décalé de la course place la couture à l'opposé du
 * zéro, souvent le centre de la salle.
 */
export function panRelativeDeg(
  angleDeg: number,
  zeroDeg: number,
  rangeDeg: number,
  referenceDeg?: number,
): number {
  const raw = wrapPositive(angleDeg - zeroDeg, 360);
  if (rangeDeg >= 360) {
    return equivalentMotorDeg(zeroDeg + raw, zeroDeg, rangeDeg, referenceDeg) - zeroDeg;
  }
  return raw <= rangeDeg ? raw : raw - 360;
}

/**
 * Coordonnée tilt signée relative au zéro médian.
 *
 * Le tilt est une plage centrée sur `zeroDeg` : une cible sous la ligne de
 * visée donne une valeur négative, atteignable jusqu'à `-range/2`. Sur une
 * course d'au moins un tour, on prend le delta signé le plus court.
 */
export function tiltRelativeDeg(angleDeg: number, zeroDeg: number, rangeDeg: number): number {
  if (rangeDeg >= 360) return angularDeltaDeg(zeroDeg, angleDeg);
  return angleDeg - zeroDeg;
}

/** Pose moteur bornée d'un point, réutilisée par la chorégraphie mobile. */
export function solveAimPose(
  fixture: Fixture,
  point: Point3,
  referencePanMotorDeg?: number,
): { panMotorDeg: number; tiltMotorDeg: number } {
  const { panZeroDeg, panRangeDeg, tiltZeroDeg, tiltRangeDeg } =
    fixture.placement.orientation;
  const angles = aimAngles(fixture.placement.position, point);
  const panRel = panRelativeDeg(angles.panDeg, panZeroDeg, panRangeDeg, referencePanMotorDeg);
  const tiltRel = tiltRelativeDeg(angles.tiltDeg, tiltZeroDeg, tiltRangeDeg);
  const tiltHalf = tiltRangeDeg / 2;
  return {
    panMotorDeg: panZeroDeg + clamp(panRel, 0, panRangeDeg),
    tiltMotorDeg: tiltZeroDeg + clamp(tiltRel, -tiltHalf, tiltHalf),
  };
}

function wrapPositive(value: number, period: number): number {
  return ((value % period) + period) % period;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}
