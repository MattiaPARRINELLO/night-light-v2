/**
 * Calibrage en direct des têtes mobiles sur les points du show.
 *
 * Le spectacle vise deux repères géométriques pour une tête mobile : le centre
 * de la zone utile au repos et l'écran au refrain. Ce module traduit un
 * relevé de valeurs DMX pan/tilt, fait à la main quand le faisceau touche
 * réellement un de ces points, en zéro mécanique du patch. Tout est pur : la
 * page de setup ne fait que lire les curseurs et appeler ces fonctions.
 */

import { aimAngles, degreesToDmx, type Point3 } from "./aim";
import { isMobile } from "./rig";
import { spatialRoom } from "./spatial";
import { TUNING } from "./tuning";
import type { ChannelSlot, Fixture, Patch, ProjectionScreen } from "./types";
import { zoneCenterPoint } from "./zone";

export type CalibrationPoint = "center" | "screen";

type Axis = "pan" | "tilt";

/** Un appareil peut être calibré en direct s'il est mobile et a pan + tilt 8 bits. */
export function canCalibrateLive(fixture: Fixture): boolean {
  if (!isMobile(fixture)) return false;
  const fine = findChannel(fixture, "pan-fin") !== undefined || findChannel(fixture, "tilt-fin") !== undefined;
  return (
    !fine &&
    findChannel(fixture, "pan") !== undefined &&
    findChannel(fixture, "tilt") !== undefined
  );
}

/** Cible réelle du point demandé, avec la même géométrie que le directeur. */
export function calibrationTarget(
  patch: Patch,
  fixture: Fixture,
  point: CalibrationPoint,
): Point3 {
  if (point === "center") return zoneCenterPoint(patch.zone);
  return screenTargetFor(patch, fixture);
}

/** Angles absolus qu'une tête doit prendre pour viser le point demandé. */
export function calibrationAngles(
  patch: Patch,
  fixture: Fixture,
  point: CalibrationPoint,
): { panDeg: number; tiltDeg: number } {
  return aimAngles(fixture.placement.position, calibrationTarget(patch, fixture, point));
}

/**
 * Valeur DMX pan ou tilt réellement écrite pour viser un angle.
 *
 * Reproduit la conversion du directeur, y compris l'inversion de placement et
 * celle du canal, pour que la page puisse proposer la valeur attendue d'un
 * point sans lancer le show.
 */
export function axisDmxForAngle(fixture: Fixture, axis: Axis, angleDeg: number): number {
  const slot = findChannel(fixture, axis);
  if (slot === undefined) return 0;

  const orientation = fixture.placement.orientation;
  const zeroDeg = axis === "pan" ? orientation.panZeroDeg : orientation.tiltZeroDeg;
  const rangeDeg = axis === "pan" ? orientation.panRangeDeg : orientation.tiltRangeDeg;
  const invert = axis === "pan" ? fixture.placement.invert.pan : fixture.placement.invert.tilt;
  const raw = degreesToDmx(angleDeg, zeroDeg, rangeDeg, invert);

  const min = slot.min ?? 0;
  const max = slot.max ?? 255;
  const scaled = Math.round(min + ((max - min) * clamp(raw, 0, 255)) / 255);
  return clamp(slot.invert === true ? 255 - scaled : scaled, 0, 255);
}

/** Valeurs DMX pan/tilt que le show enverrait pour viser un point avec l'orientation actuelle. */
export function calibrationDmxForPoint(
  patch: Patch,
  fixture: Fixture,
  point: CalibrationPoint,
): { pan: number; tilt: number } {
  const angles = calibrationAngles(patch, fixture, point);
  return {
    pan: axisDmxForAngle(fixture, "pan", angles.panDeg),
    tilt: axisDmxForAngle(fixture, "tilt", angles.tiltDeg),
  };
}

/** Nouveau zéro d'un axe, déduit de la valeur DMX observée quand le faisceau touche la cible. */
export function axisZeroFromDmx(
  fixture: Fixture,
  axis: Axis,
  outputDmx: number,
  targetDeg: number,
): number {
  const slot = findChannel(fixture, axis);
  const orientation = fixture.placement.orientation;
  const rangeDeg = axis === "pan" ? orientation.panRangeDeg : orientation.tiltRangeDeg;
  if (slot === undefined) return axis === "pan" ? orientation.panZeroDeg : orientation.tiltZeroDeg;

  const min = slot.min ?? 0;
  const max = slot.max ?? 255;
  const span = max - min;
  const scaled = clamp(slot.invert === true ? 255 - outputDmx : outputDmx, min, max);
  const raw = span === 0 ? 0 : clamp(((scaled - min) / span) * 255, 0, 255);
  const invert = axis === "pan" ? fixture.placement.invert.pan : fixture.placement.invert.tilt;
  const k = invert ? 255 - raw : raw;
  const relative = (k / 255) * rangeDeg;
  const zero = targetDeg - relative;
  return roundAngle(rangeDeg >= 360 ? normalizeDeg(zero) : zero);
}

/** Axes à recalibrer lors d'un relevé : un axe non bougé garde son zéro. */
export interface CalibrationAxes {
  pan: boolean;
  tilt: boolean;
}

/**
 * Orientation complète déduite d'un relevé pan/tilt fait sur un point.
 *
 * Les courses et les inversions restent celles du patch ; seuls les zéros des
 * axes demandés sont recalés pour que la valeur DMX relevée pointe désormais
 * exactement sur la cible. Sans axe précisé, les deux sont recalés.
 */
export function calibratedOrientation(
  patch: Patch,
  fixture: Fixture,
  point: CalibrationPoint,
  panDmx: number,
  tiltDmx: number,
  axes: CalibrationAxes = { pan: true, tilt: true },
): Fixture["placement"]["orientation"] {
  const angles = calibrationAngles(patch, fixture, point);
  const orientation = fixture.placement.orientation;
  return {
    ...orientation,
    panZeroDeg: axes.pan
      ? axisZeroFromDmx(fixture, "pan", panDmx, angles.panDeg)
      : orientation.panZeroDeg,
    tiltZeroDeg: axes.tilt
      ? axisZeroFromDmx(fixture, "tilt", tiltDmx, angles.tiltDeg)
      : orientation.tiltZeroDeg,
  };
}

/** Point de l'écran visé par une tête pendant le refrain, même répartition que le directeur. */
function screenTargetFor(patch: Patch, fixture: Fixture): Point3 {
  const byId = new Map(patch.fixtures.map((entry) => [entry.id, entry]));
  let rank = 0;
  let count = 0;
  for (const entry of spatialRoom(patch).fixtures) {
    const candidate = byId.get(entry.fixtureId);
    if (candidate === undefined || !isMobile(candidate)) continue;
    if (candidate.id === fixture.id) rank = count;
    count += 1;
  }
  return screenAimPoint(patch.screen, rank, Math.max(1, count));
}

function screenAimPoint(screen: ProjectionScreen, deviceIndex: number, deviceCount: number): Point3 {
  const count = Math.max(1, deviceCount);
  const lane = count === 1 ? 0 : (deviceIndex / (count - 1)) * 2 - 1;
  const yaw = (screen.yawDeg * Math.PI) / 180;
  const offset = (lane * screen.width * TUNING.showSpreadRatio) / 2;
  return {
    x: screen.center.x + Math.cos(yaw) * offset,
    y: screen.center.y,
    z: screen.center.z - Math.sin(yaw) * offset,
  };
}

function findChannel(fixture: Fixture, fn: "pan" | "tilt" | "pan-fin" | "tilt-fin"): ChannelSlot | undefined {
  return fixture.channels.find((channel) => channel.fn === fn);
}

function normalizeDeg(deg: number): number {
  return ((deg + 180) % 360 + 360) % 360 - 180;
}

function roundAngle(deg: number): number {
  const rounded = Math.round(deg * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
