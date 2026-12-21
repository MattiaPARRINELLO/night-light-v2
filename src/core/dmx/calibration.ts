/**
 * Calibrage en direct des têtes mobiles sur les points du show.
 *
 * Le spectacle vise deux repères géométriques pour une tête mobile : le centre
 * de la zone utile au repos et l'écran au refrain. Quand le faisceau réel ne
 * tombe pas exactement là où la géométrie le prévoit, un relevé fait à la main
 * enregistre les valeurs DMX pan/tilt qui touchent vraiment chaque point. Ces
 * relevés remplacent alors le calcul du directeur pour ces points, sans
 * modifier l'orientation mécanique de l'appareil.
 */

import { aimAngles, degreesToDmx, type Point3 } from "./aim";
import { isMobile } from "./rig";
import { spatialRoom } from "./spatial";
import { TUNING } from "./tuning";
import type {
  ChannelSlot,
  Fixture,
  FixtureCalibrationPoint,
  Patch,
  ProjectionScreen,
} from "./types";
import { zoneCenterPoint } from "./zone";

export type CalibrationPoint = "center" | "screen";

type Axis = "pan" | "tilt";

/** Correction à ajouter aux octets DMX pan et tilt calculés par le directeur. */
export interface AxisCorrection {
  pan: number;
  tilt: number;
}

/** Un appareil peut être calibré en direct s'il est mobile et a pan + tilt 8 bits. */
export function canCalibrateLive(fixture: Fixture): boolean {
  if (!isMobile(fixture)) return false;
  const fine =
    findChannel(fixture, "pan-fin") !== undefined ||
    findChannel(fixture, "tilt-fin") !== undefined;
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

/** Valeurs DMX pan/tilt que la géométrie du show enverrait pour viser un point. */
export function calibrationDmxForPoint(
  patch: Patch,
  fixture: Fixture,
  point: CalibrationPoint,
): FixtureCalibrationPoint {
  const angles = calibrationAngles(patch, fixture, point);
  return {
    pan: axisDmxForAngle(fixture, "pan", angles.panDeg),
    tilt: axisDmxForAngle(fixture, "tilt", angles.tiltDeg),
  };
}

/** Valeur enregistrée pour un point, ou valeur géométrique s'il n'est pas calibré. */
export function calibratedOrExpectedDmx(
  patch: Patch,
  fixture: Fixture,
  point: CalibrationPoint,
): FixtureCalibrationPoint {
  const saved = fixture.calibration?.[point];
  if (saved !== undefined) return { pan: saved.pan, tilt: saved.tilt };
  return calibrationDmxForPoint(patch, fixture, point);
}

/**
 * Décalage DMX à appliquer pour qu'un calcul géométrique tombe sur le relevé.
 *
 * Le panoramique sur une course d'au moins un tour est un cercle d'octets : le
 * plus court écart peut passer par 255 vers 0. Le tilt reste borné à sa course.
 */
export function calibrationCorrection(
  patch: Patch,
  fixture: Fixture,
  screenWeight: number,
): AxisCorrection | null {
  const centerPoint = fixture.calibration?.center;
  const screenPoint = fixture.calibration?.screen;
  if (centerPoint === undefined && screenPoint === undefined) return null;

  const centerDelta =
    centerPoint === undefined ? null : pointDelta(patch, fixture, "center", centerPoint);
  const screenDelta =
    screenPoint === undefined ? null : pointDelta(patch, fixture, "screen", screenPoint);
  const fallback = centerDelta ?? screenDelta ?? { pan: 0, tilt: 0 };
  const center = centerDelta ?? fallback;
  const screen = screenDelta ?? fallback;
  const weight = clamp01(screenWeight);
  return {
    pan: center.pan + (screen.pan - center.pan) * weight,
    tilt: center.tilt + (screen.tilt - center.tilt) * weight,
  };
}

/** Ajoute un décalage à un octet DMX, avec repli circulaire pour un pan complet. */
export function applyAxisDelta(baseByte: number, delta: number, wrap: boolean): number {
  const value = Math.round(baseByte + delta);
  if (wrap) return ((value % 256) + 256) % 256;
  return clamp(value, 0, 255);
}

function pointDelta(
  patch: Patch,
  fixture: Fixture,
  point: CalibrationPoint,
  saved: FixtureCalibrationPoint,
): AxisCorrection {
  const expected = calibrationDmxForPoint(patch, fixture, point);
  const fullTurnPan = fixture.placement.orientation.panRangeDeg >= 360;
  return {
    pan: fullTurnPan
      ? wrapByteDelta(saved.pan - expected.pan)
      : saved.pan - expected.pan,
    tilt: saved.tilt - expected.tilt,
  };
}

function wrapByteDelta(delta: number): number {
  return (((delta + 128) % 256) + 256) % 256 - 128;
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

function screenAimPoint(
  screen: ProjectionScreen,
  deviceIndex: number,
  deviceCount: number,
): Point3 {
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

function findChannel(
  fixture: Fixture,
  fn: "pan" | "tilt" | "pan-fin" | "tilt-fin",
): ChannelSlot | undefined {
  return fixture.channels.find((channel) => channel.fn === fn);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}
