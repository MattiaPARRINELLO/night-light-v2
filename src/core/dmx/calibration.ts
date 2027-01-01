/**
 * Calibrage en direct des têtes mobiles sur les points de visée du show.
 *
 * Un seul mécanisme : l'utilisateur relève la position DMX exacte qui touche
 * chaque point 3D choisi. Les relevés sont moyennés pour recalculer le zéro
 * mécanique pan/tilt de l'appareil, et chaque relevé mémorise sa position pour
 * pouvoir y renvoyer la tête directement. Tout est une fonction pure du patch.
 */

import {
  aimAngles,
  angularDeltaDeg,
  axisMotorBounds,
  degreesToDmx,
  degreesToDmx16,
  type Point3,
} from "./aim";
import { isMobile } from "./rig";
import type {
  CalibrationSample,
  ChannelSlot,
  Fixture,
  FixtureCalibrationPoint,
  MechanicalCalibration,
} from "./types";

type Axis = "pan" | "tilt";

/** Un appareil peut être calibré en direct s'il est mobile et a pan + tilt. */
export function canCalibrateLive(fixture: Fixture): boolean {
  if (!isMobile(fixture)) return false;
  return (
    findChannel(fixture, "pan") !== undefined &&
    findChannel(fixture, "tilt") !== undefined
  );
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

  const bounds = axisMotorBounds(fixture.placement.orientation, axis);
  const invert = axis === "pan" ? fixture.placement.invert.pan : fixture.placement.invert.tilt;
  const raw = degreesToDmx(angleDeg, bounds.minDeg, bounds.spanDeg, invert);

  const min = slot.min ?? 0;
  const max = slot.max ?? 255;
  const scaled = Math.round(min + ((max - min) * clamp(raw, 0, 255)) / 255);
  return clamp(slot.invert === true ? 255 - scaled : scaled, 0, 255);
}

/** Couple gros/fin DMX qu'enverrait le directeur pour viser un angle. */
export function axisDmxPairForAngle(
  fixture: Fixture,
  axis: Axis,
  angleDeg: number,
): { coarse: number; fine?: number } {
  const fineSlot = findChannel(fixture, axis === "pan" ? "pan-fin" : "tilt-fin");
  const bounds = axisMotorBounds(fixture.placement.orientation, axis);
  const invert = axis === "pan" ? fixture.placement.invert.pan : fixture.placement.invert.tilt;
  if (fineSlot === undefined) {
    return { coarse: axisDmxForAngle(fixture, axis, angleDeg) };
  }
  const pair = degreesToDmx16(angleDeg, bounds.minDeg, bounds.spanDeg, invert);
  return { coarse: pair.coarse, fine: pair.fine };
}

function pointDmx(
  fixture: Fixture,
  panDeg: number,
  tiltDeg: number,
): FixtureCalibrationPoint {
  const pan = axisDmxPairForAngle(fixture, "pan", panDeg);
  const tilt = axisDmxPairForAngle(fixture, "tilt", tiltDeg);
  const result: FixtureCalibrationPoint = { pan: pan.coarse, tilt: tilt.coarse };
  if (pan.fine !== undefined) result.panFine = pan.fine;
  if (tilt.fine !== undefined) result.tiltFine = tilt.fine;
  return result;
}

/** Angles absolus vers un point 3D quelconque. */
export function calibrationAnglesForTarget(
  fixture: Fixture,
  target: Point3,
): { panDeg: number; tiltDeg: number } {
  return aimAngles(fixture.placement.position, target);
}

/** Valeurs DMX pan/tilt que la géométrie enverrait pour viser un point 3D. */
export function calibrationDmxForTarget(
  fixture: Fixture,
  target: Point3,
): FixtureCalibrationPoint {
  const angles = calibrationAnglesForTarget(fixture, target);
  return pointDmx(fixture, angles.panDeg, angles.tiltDeg);
}

/**
 * Direction de référence par défaut du calibrage mécanique.
 *
 * Déduite du côté où se trouve l'appareil (signe de sa position, jamais des
 * dimensions de la salle) : une tête sur le côté droit regarde vers la gauche,
 * une tête au fond regarde vers l'avant. Au centre exact, on retient l'avant.
 */
export function defaultForwardDeg(fixture: Fixture): number {
  const { x, z } = fixture.placement.position;
  if (Math.abs(x) > Math.abs(z)) return x > 0 ? -90 : 90;
  if (Math.abs(z) > 1e-6) return z > 0 ? 180 : 0;
  return 0;
}

/** Valeurs DMX attendues pour le repère mécanique horizontal d'une tête. */
export function mechanicalReferenceDmx(
  fixture: Fixture,
  forwardDeg: number,
): FixtureCalibrationPoint {
  return pointDmx(fixture, forwardDeg, 0);
}

/**
 * Zéro mécanique déduit d'un repère physique horizontal, sans géométrie de salle.
 *
 * Le pan est relevé quand le faisceau pointe dans une direction cardinale
 * connue (`forwardDeg`), le tilt quand il est parallèle au sol. La course et
 * l'inversion du patch restent celles de l'appareil ; seule la conversion
 * angle/DMX entre en jeu.
 */
export function solveMechanicalCalibration(
  fixture: Fixture,
  reading: MechanicalCalibration,
): Fixture["placement"]["orientation"] {
  const current = fixture.placement.orientation;
  const panZeroDeg = impliedZeroFromDmx(
    fixture,
    "pan",
    reading.pan,
    reading.panFine,
    reading.forwardDeg,
  );
  const tiltZeroDeg = impliedZeroFromDmx(fixture, "tilt", reading.tilt, reading.tiltFine, 0);
  return { ...current, panZeroDeg, tiltZeroDeg };
}

/**
 * Vrai si les relevés décrivent une géométrie cohérente.
 *
 * Des relevés pris à des positions ou orientations différentes produisent des
 * zéros contradictoires : appliquer leur moyenne envoie le faisceau à côté,
 * parfois derrière la tête. Mieux vaut refuser le relevé et le signaler.
 */
export function isCalibrationCoherent(solution: CalibrationSolution): boolean {
  if (solution.rmsDeg > CALIBRATION_MAX_RMS_DEG) return false;
  return solution.residuals.every(
    (residual) =>
      residual.panErrorDeg <= CALIBRATION_MAX_RESIDUAL_DEG &&
      residual.tiltErrorDeg <= CALIBRATION_MAX_RESIDUAL_DEG,
  );
}

/** Relevé actif d'un point de visée, ou `null` s'il n'a pas été enregistré. */
export function recordedSampleForPoint(
  fixture: Fixture,
  pointId: string,
): CalibrationSample | null {
  return (
    fixture.calibrationSamples?.find(
      (sample) => sample.enabled && sample.pointId === pointId,
    ) ?? null
  );
}

/** Valeurs DMX exactes d'un relevé enregistré, pour renvoyer la tête sur ce point. */
export function calibrationDmxForSample(sample: CalibrationSample): FixtureCalibrationPoint {
  const result: FixtureCalibrationPoint = { pan: sample.pan, tilt: sample.tilt };
  if (sample.panFine !== undefined) result.panFine = sample.panFine;
  if (sample.tiltFine !== undefined) result.tiltFine = sample.tiltFine;
  return result;
}

/** Écart quadratique moyen toléré entre relevés, en degrés. */
export const CALIBRATION_MAX_RMS_DEG = 12;
/** Écart maximal toléré d'un relevé isolé, en degrés. */
export const CALIBRATION_MAX_RESIDUAL_DEG = 25;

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
      panZero: impliedZeroFromDmx(
        fixture,
        "pan",
        sample.pan,
        sample.panFine,
        angles.panDeg,
      ),
      tiltZero: impliedZeroFromDmx(
        fixture,
        "tilt",
        sample.tilt,
        sample.tiltFine,
        angles.tiltDeg,
      ),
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

/**
 * Trame de test du calibrage : appareil seul allumé en blanc plein, pan/tilt
 * aux valeurs des curseurs, tous les autres canaux à zéro.
 *
 * Les canaux lumière respectent `min`, `max` et `invert` du patch : un canal
 * inversé ou borné doit s'allumer au maximum réellement disponible, comme le
 * ferait le directeur. Les octets pan/tilt et pan-fin/tilt-fin sont écrits tels
 * quels, car les curseurs manipulent déjà la valeur sortante du câble.
 */
export function calibrationFrameFor(
  fixture: Fixture,
  pan: number,
  tilt: number,
  panFine?: number,
  tiltFine?: number,
): Uint8Array {
  const frame = new Uint8Array(512);
  for (const channel of fixture.channels) {
    const index = channel.address - 1;
    if (index < 0 || index >= frame.length) continue;
    if (channel.fn === "pan") frame[index] = clampByte(pan);
    else if (channel.fn === "tilt") frame[index] = clampByte(tilt);
    else if (channel.fn === "pan-fin" && panFine !== undefined) {
      frame[index] = clampByte(panFine);
    } else if (channel.fn === "tilt-fin" && tiltFine !== undefined) {
      frame[index] = clampByte(tiltFine);
    } else if (CALIBRATION_LIGHT_FUNCTIONS.has(channel.fn)) {
      frame[index] = fullChannelByte(channel);
    }
  }
  return frame;
}

const CALIBRATION_LIGHT_FUNCTIONS: ReadonlySet<ChannelSlot["fn"]> = new Set([
  "dimmer",
  "rouge",
  "vert",
  "bleu",
  "blanc",
]);

function fullChannelByte(channel: ChannelSlot): number {
  const max = channel.max ?? 255;
  const value = clamp(max, 0, 255);
  return channel.invert === true ? 255 - value : value;
}

function clampByte(value: number): number {
  return clamp(Math.round(Number.isFinite(value) ? value : 0), 0, 255);
}

function impliedZeroFromDmx(
  fixture: Fixture,
  axis: Axis,
  outputDmx: number,
  outputFine: number | undefined,
  targetDeg: number,
): number {
  const slot = findChannel(fixture, axis);
  const fineSlot = findChannel(fixture, axis === "pan" ? "pan-fin" : "tilt-fin");
  const orientation = fixture.placement.orientation;
  const bounds = axisMotorBounds(orientation, axis);
  if (slot === undefined) {
    return axis === "pan" ? orientation.panZeroDeg : orientation.tiltZeroDeg;
  }
  let relative: number;
  if (fineSlot !== undefined) {
    const raw = clampByte(outputDmx) * 256 + clampByte(outputFine ?? 0);
    const invert = axis === "pan" ? fixture.placement.invert.pan : fixture.placement.invert.tilt;
    const k = invert ? 65535 - raw : raw;
    relative = (k / 65535) * bounds.spanDeg;
  } else {
    const min = slot.min ?? 0;
    const max = slot.max ?? 255;
    const span = max - min;
    const scaled = clamp(slot.invert === true ? 255 - outputDmx : outputDmx, min, max);
    const raw = span === 0 ? 0 : clamp(((scaled - min) / span) * 255, 0, 255);
    const invert = axis === "pan" ? fixture.placement.invert.pan : fixture.placement.invert.tilt;
    const k = invert ? 255 - raw : raw;
    relative = (k / 255) * bounds.spanDeg;
  }
  const physicalZero = targetDeg - relative;
  const storedZero = axis === "tilt" ? physicalZero + bounds.spanDeg / 2 : physicalZero;
  return roundAngle(
    axis === "pan" && bounds.spanDeg >= 360 ? normalizeDeg(storedZero) : storedZero,
  );
}

function averageAngleDeg(angles: readonly number[]): number {
  if (angles.length === 0) return 0;
  const x = angles.reduce((total, angle) => total + Math.cos((angle * Math.PI) / 180), 0);
  const y = angles.reduce((total, angle) => total + Math.sin((angle * Math.PI) / 180), 0);
  if (Math.abs(x) < 1e-9 && Math.abs(y) < 1e-9) return roundAngle(angles[0]!);
  return roundAngle((Math.atan2(y, x) * 180) / Math.PI);
}

function findChannel(
  fixture: Fixture,
  fn: "pan" | "tilt" | "pan-fin" | "tilt-fin",
): ChannelSlot | undefined {
  return fixture.channels.find((channel) => channel.fn === fn);
}

function normalizeDeg(deg: number): number {
  return ((((deg + 180) % 360) + 360) % 360) - 180;
}

function roundAngle(deg: number): number {
  const rounded = Math.round(deg * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
