/**
 * Calibrage en direct des têtes mobiles sur les points du show.
 *
 * Le spectacle vise deux repères géométriques pour une tête mobile : le centre
 * de la zone utile au repos et l'écran au refrain. Ce module traduit un
 * relevé de valeurs DMX pan/tilt, fait à la main quand le faisceau touche
 * réellement un de ces points, en zéro mécanique du patch. Tout est pur : la
 * page de setup ne fait que lire les curseurs et appeler ces fonctions.
 */

import { aimAngles, degreesToDmx, angularDeltaDeg, type Point3 } from "./aim";
import { isMobile } from "./rig";
import { spatialRoom } from "./spatial";
import { TUNING } from "./tuning";
import type { CalibrationSample, ChannelSlot, Fixture, Patch, ProjectionScreen } from "./types";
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

/**
 * Orientation complète déduite d'un relevé pan/tilt fait sur un point.
 *
 * Les courses et les inversions restent celles du patch ; seuls les zéros sont
 * recalés pour que la valeur DMX relevée pointe désormais exactement sur la
 * cible.
 */
export function calibratedOrientation(
  patch: Patch,
  fixture: Fixture,
  point: CalibrationPoint,
  panDmx: number,
  tiltDmx: number,
): Fixture["placement"]["orientation"] {
  const angles = calibrationAngles(patch, fixture, point);
  return {
    ...fixture.placement.orientation,
    panZeroDeg: axisZeroFromDmx(fixture, "pan", panDmx, angles.panDeg),
    tiltZeroDeg: axisZeroFromDmx(fixture, "tilt", tiltDmx, angles.tiltDeg),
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

/** Résidu angulaire d'un relevé après calibrage multi-points. */
export interface CalibrationResidual {
  sampleId: string;
  label: string;
  panErrorDeg: number;
  tiltErrorDeg: number;
}

/** Solution d'un calibrage multi-points et résidus par relevé. */
export interface CalibrationSolution {
  orientation: Fixture["placement"]["orientation"];
  residuals: CalibrationResidual[];
  rmsDeg: number;
}

/**
 * Calibre le zéro mécanique à partir de plusieurs relevés.
 *
 * Chaque relevé donne un zéro implicite pour le pan et le tilt ; le zéro retenu
 * est la moyenne circulaire des zéros pan et la moyenne linéaire des zéros
 * tilt. Les résidus mesurent l'écart de chaque relevé au zéro moyen, ce qui
 * révèle une position ou une course mal déclarée sans tordre le calibrage.
 */
export function solveMultiCalibration(
  fixture: Fixture,
  samples: readonly CalibrationSample[],
): CalibrationSolution {
  const enabled = samples.filter((sample) => sample.enabled);
  const current = fixture.placement.orientation;
  if (enabled.length === 0) {
    return { orientation: { ...current }, residuals: [], rmsDeg: 0 };
  }

  const implied = enabled.map((sample) => {
    const angles = aimAngles(fixture.placement.position, sample.target);
    return {
      sample,
      panZero: axisZeroFromDmx(fixture, "pan", sample.pan, angles.panDeg),
      tiltZero: axisZeroFromDmx(fixture, "tilt", sample.tilt, angles.tiltDeg),
    };
  });

  const panZeroDeg = averageAngleDeg(implied.map((entry) => entry.panZero));
  const tiltZeroDeg = roundAngle(
    implied.reduce((total, entry) => total + entry.tiltZero, 0) / implied.length,
  );
  const orientation = { ...current, panZeroDeg, tiltZeroDeg };

  let sumSquares = 0;
  const residuals = implied.map((entry) => {
    const panErrorDeg = Math.abs(angularDeltaDeg(panZeroDeg, entry.panZero));
    const tiltErrorDeg = Math.abs(entry.tiltZero - tiltZeroDeg);
    sumSquares += panErrorDeg * panErrorDeg + tiltErrorDeg * tiltErrorDeg;
    return {
      sampleId: entry.sample.id,
      label: entry.sample.label,
      panErrorDeg,
      tiltErrorDeg,
    };
  });
  const rmsDeg = Math.sqrt(sumSquares / (2 * implied.length));
  return { orientation, residuals, rmsDeg };
}

/** Angles absolus vers un point 3D quelconque, pour le calibrage guidé. */
export function calibrationAnglesForTarget(
  fixture: Fixture,
  target: Point3,
): { panDeg: number; tiltDeg: number } {
  return aimAngles(fixture.placement.position, target);
}

/** Valeurs DMX pan/tilt à envoyer pour viser un point 3D quelconque. */
export function calibrationDmxForTarget(
  fixture: Fixture,
  target: Point3,
): { pan: number; tilt: number } {
  const angles = calibrationAnglesForTarget(fixture, target);
  return {
    pan: axisDmxForAngle(fixture, "pan", angles.panDeg),
    tilt: axisDmxForAngle(fixture, "tilt", angles.tiltDeg),
  };
}

function averageAngleDeg(angles: readonly number[]): number {
  if (angles.length === 0) return 0;
  const x = angles.reduce((total, angle) => total + Math.cos((angle * Math.PI) / 180), 0);
  const y = angles.reduce((total, angle) => total + Math.sin((angle * Math.PI) / 180), 0);
  if (Math.abs(x) < 1e-9 && Math.abs(y) < 1e-9) return roundAngle(angles[0]!);
  return roundAngle((Math.atan2(y, x) * 180) / Math.PI);
}
