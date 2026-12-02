/**
 * Orientation 3D vers pan/tilt, et lissage des mouvements.
 *
 * Le directeur connaît la position des appareils et le point à éclairer, mais
 * les moteurs ne comprennent que deux angles et des valeurs DMX. Ce module fait
 * la traduction, sans accéder au patch ni écrire sur le bus : il reste une
 * fonction pure, testable sans matériel.
 *
 * Repère de l'epic #141 : `x` vers la droite, `y` vers le haut, `z` vers le
 * public, origine au sol au centre de la salle, tout en mètres.
 */

import type { Room } from "./types";

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

export interface AimAngles {
  panDeg: number;
  tiltDeg: number;
}

/** Direction du regard depuis `from` vers `target`. */
export function aimAngles(from: Point3, target: Point3): AimAngles {
  const dx = target.x - from.x;
  const dy = target.y - from.y;
  const dz = target.z - from.z;

  // Deux points confondus n'ont pas de direction : renvoyer zéro évite un
  // atan2(0, 0) qui vaut 0 mais laisserait croire à une orientation choisie.
  if (dx === 0 && dy === 0 && dz === 0) return { panDeg: 0, tiltDeg: 0 };

  const panDeg = normalizeDeg((Math.atan2(dx, dz) * 180) / Math.PI);
  const tiltDeg = (Math.atan2(dy, Math.hypot(dx, dz)) * 180) / Math.PI;
  return { panDeg, tiltDeg };
}

/** Conversion angle vers valeur DMX, avec zéro mécanique, amplitude et inversion. */
export function degreesToDmx(
  deg: number,
  zeroDeg: number,
  rangeDeg: number,
  invert: boolean,
): number {
  if (rangeDeg <= 0) throw new Error("rangeDeg doit être strictement positif");

  const raw = ((deg - zeroDeg) / rangeDeg) * 255;
  const value = Math.round(clamp(raw, 0, 255));
  return invert ? 255 - value : value;
}

/** Delta angulaire le plus court, dans [-180, 180). */
export function angularDeltaDeg(fromDeg: number, toDeg: number): number {
  return ((toDeg - fromDeg + 540) % 360) - 180;
}

/**
 * Lissage exponentiel, indépendant de la fréquence d'image.
 *
 * Le facteur dépend du temps écoulé et non du nombre d'images : la même durée
 * totale donne le même mouvement à 30 ou 60 images par seconde. Sans cela, les
 * moteurs fileraient deux fois plus vite sur un écran plus fluide.
 */
export function smoothAngle(
  currentDeg: number,
  targetDeg: number,
  dtSec: number,
  tauSec: number,
): number {
  // Un delta de temps aberrant (onglet en arrière-plan, pause) ferait sauter
  // les moteurs ; on borne l'intervalle pris en compte.
  const dt = clamp(dtSec, 0, 0.1);
  if (tauSec <= 0) return targetDeg;

  const factor = 1 - Math.exp(-dt / tauSec);
  const delta = angularDeltaDeg(currentDeg, targetDeg);
  return currentDeg + delta * factor;
}

/**
 * Borne le pas d'un canal mécanique à la vitesse d'un vrai moteur.
 *
 * Le lissage exponentiel rapproche vite une cible lointaine : un saut de
 * preset ferait traverser la salle en quelques images. Cette limite traduit
 * une vitesse en degrés par seconde dans l'échelle du canal, 8 bits sur
 * `rangeDeg`, pour que les appareils gardent une allure crédible.
 */
export function limitStep(
  previous: number,
  target: number,
  maxSpeedDegPerSec: number,
  rangeDeg: number,
  dtSec: number,
): number {
  if (dtSec <= 0 || maxSpeedDegPerSec <= 0) return previous;

  const span = Math.max(1, rangeDeg);
  const maxStep = (maxSpeedDegPerSec * dtSec * 255) / span;
  const delta = target - previous;
  if (Math.abs(delta) <= maxStep) return target;
  return previous + Math.sign(delta) * maxStep;
}

/** Point visé par défaut : centre de la salle, à 1,5 m du sol. */
export function aimTarget(room: Room): Point3 {
  // Une salle basse ne doit pas faire viser au-dessus du plafond.
  return { x: 0, y: Math.min(1.5, room.height), z: 0 };
}

/** Ramène un angle dans [-180, 180), 180 devenant -180. */
function normalizeDeg(deg: number): number {
  return ((deg + 180) % 360 + 360) % 360 - 180;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
