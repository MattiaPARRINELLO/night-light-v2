/**
 * Pilotage du calibrage DMX à la manette de jeu.
 *
 * Module pur : les sticks donnent une vitesse continue et bornée aux quatre
 * valeurs DMX du calibrage (pan/tilt et leurs canaux fins), sans accès au DOM
 * ni au Gamepad API. La page de setup lit la manette et applique ce pas.
 */

export interface GamepadStick {
  x: number;
  y: number;
}

export interface GamepadCalibrationValues {
  pan: number;
  tilt: number;
  panFine: number;
  tiltFine: number;
}

export interface GamepadCalibrationInput {
  values: GamepadCalibrationValues;
  left: GamepadStick;
  right: GamepadStick;
  hasPanFine: boolean;
  hasTiltFine: boolean;
  /** Durée écoulée depuis l'image précédente, en secondes. */
  dtSec: number;
}

/** Boutons standard d'une manette (mapping W3C). */
export const GAMEPAD_BUTTONS = {
  record: 0,
  send: 1,
  previousPoint: 4,
  nextPoint: 5,
} as const;

/** Zone morte des sticks, en fraction de course. */
export const GAMEPAD_DEADZONE = 0.14;
/** Vitesse des grands sticks : pleine course en environ 2,8 secondes. */
const COARSE_SPEED_PER_SEC = 92;
/** Vitesse des sticks fins sur un canal fin. */
const FINE_SPEED_PER_SEC = 140;
/** Vitesse de réglage lent du gros canal quand la tête n'a pas de canal fin. */
const SLOW_COARSE_SPEED_PER_SEC = 22;

/**
 * Courbe d'un axe de stick : zone morte, puis réponse progressive.
 *
 * Un stick à fond garde une vitesse franche, un petit écart permet un réglage
 * au pas près sans trembler autour du centre.
 */
export function gamepadAxisCurve(raw: number): number {
  if (!Number.isFinite(raw)) return 0;
  const clamped = Math.min(1, Math.max(-1, raw));
  const magnitude = Math.abs(clamped);
  if (magnitude <= GAMEPAD_DEADZONE) return 0;
  const scaled = (magnitude - GAMEPAD_DEADZONE) / (1 - GAMEPAD_DEADZONE);
  return Math.sign(clamped) * Math.pow(scaled, 1.7);
}

/**
 * Applique les sticks aux valeurs de calibrage.
 *
 * Stick gauche : pan (horizontal) et tilt (vertical, poussé vers le haut pour
 * monter). Stick droit : canaux fins quand ils existent, sinon réglage lent des
 * gros canaux. Le résultat est arrondi et borné à [0, 255].
 */
export function applyGamepadSticks(input: GamepadCalibrationInput): GamepadCalibrationValues {
  const dt = Number.isFinite(input.dtSec) ? Math.min(0.1, Math.max(0, input.dtSec)) : 0;
  const leftX = gamepadAxisCurve(input.left.x);
  const leftY = gamepadAxisCurve(input.left.y);
  const rightX = gamepadAxisCurve(input.right.x);
  const rightY = gamepadAxisCurve(input.right.y);
  const { values } = input;

  let pan = values.pan + leftX * COARSE_SPEED_PER_SEC * dt;
  let tilt = values.tilt - leftY * COARSE_SPEED_PER_SEC * dt;
  let panFine = values.panFine;
  let tiltFine = values.tiltFine;

  if (input.hasPanFine) {
    panFine += rightX * FINE_SPEED_PER_SEC * dt;
  } else {
    pan += rightX * SLOW_COARSE_SPEED_PER_SEC * dt;
  }
  if (input.hasTiltFine) {
    tiltFine -= rightY * FINE_SPEED_PER_SEC * dt;
  } else {
    tilt -= rightY * SLOW_COARSE_SPEED_PER_SEC * dt;
  }

  return {
    pan: clampByte(pan),
    tilt: clampByte(tilt),
    panFine: clampByte(panFine),
    tiltFine: clampByte(tiltFine),
  };
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(255, Math.max(0, Math.round(value)));
}
