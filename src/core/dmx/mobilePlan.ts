/**
 * Planification cinématique des figures de lyres.
 *
 * Les figures 3D sont dessinées librement autour de leur ancre, puis repliées
 * dans le cône réellement atteignable de la tête avec une marge de butée. Une
 * figure qui déborde ou qui demande trop de vitesse est réduite
 * homothétiquement autour de son ancre, puis sa période est étirée si la
 * réduction deviendrait illisible. Tout reste une fonction pure des points
 * échantillonnés et de la géométrie de la tête.
 */

import { aimAngles, angularDeltaDeg, type Point3 } from "./aim";
import { planSwing } from "./movements";
import { panRelativeDeg, tiltRelativeDeg } from "./reach";
import type { Fixture } from "./types";
import { TUNING } from "./tuning";

/** Plan cinématique d'une figure : ancre projetée, amplitude et période. */
export interface MobileTrajectoryPlan {
  /** Ancre réellement utilisée, ramenée dans le cône avec marge si besoin. */
  anchor: Point3;
  amplitudeScale: number;
  cycleStretch: number;
}

interface AxisPlan {
  amplitudeScale: number;
  cycleStretch: number;
}

interface AxisBudget {
  /** Demi-course utilisable autour de l'ancre, en degrés. */
  allowedHalfDeg: number;
  /** Écarts angulaires signés des échantillons par rapport à l'ancre. */
  offsets: number[];
}

interface AxisPlannerInput {
  amplitudeDeg: number;
  peakSpeedDegPerSec: number;
  spanDeg: number;
  periodSec: number;
  maxSpeedDegPerSec: number;
}

/**
 * Replie une trajectoire échantillonnée dans le cône et la vitesse de la tête.
 *
 * L'amplitude est estimée autour de l'ancre qui sert aussi de centre
 * d'homothétie : la figure garde sa forme et se rapproche de l'ancre au lieu
 * de s'aplatir contre une butée. La vitesse de pointe mesurée sur le cycle est
 * convertie en facteur de pointe pour `planSwing`, ce qui réutilise exactement
 * le même planificateur que les primitives de wash.
 */
export function planMobileTrajectory(
  fixture: Fixture,
  anchor: Point3,
  samples: readonly Point3[],
  periodSec: number,
  marginDeg: number = TUNING.mobilePointMarginDeg,
): MobileTrajectoryPlan {
  const safeAnchor = projectAnchorToReach(fixture, anchor, marginDeg);
  if (samples.length === 0) {
    return { anchor: safeAnchor, amplitudeScale: 1, cycleStretch: 1 };
  }
  const position = fixture.placement.position;
  const anchorAngles = aimAngles(position, safeAnchor);
  const pan = axisBudget(fixture, anchorAngles, samples, "pan", marginDeg);
  const tilt = axisBudget(fixture, anchorAngles, samples, "tilt", marginDeg);

  const panPlan = planAxis(
    {
      amplitudeDeg: maxAbs(pan.offsets),
      peakSpeedDegPerSec: peakSpeed(pan.offsets, periodSec, true),
      spanDeg: spanFor(pan.allowedHalfDeg),
      periodSec,
      maxSpeedDegPerSec: TUNING.panMaxSpeedDegPerSec * TUNING.mobileSpeedSafety,
    },
  );
  const tiltPlan = planAxis(
    {
      amplitudeDeg: maxAbs(tilt.offsets),
      peakSpeedDegPerSec: peakSpeed(tilt.offsets, periodSec, false),
      spanDeg: spanFor(tilt.allowedHalfDeg),
      periodSec,
      maxSpeedDegPerSec: TUNING.tiltMaxSpeedDegPerSec * TUNING.mobileSpeedSafety,
    },
  );

  return {
    anchor: safeAnchor,
    amplitudeScale: Math.min(panPlan.amplitudeScale, tiltPlan.amplitudeScale),
    cycleStretch: Math.max(panPlan.cycleStretch, tiltPlan.cycleStretch),
  };
}

/**
 * Projette une ancre hors cône vers la direction atteignable la plus proche.
 *
 * On garde la distance et on borne pan et tilt avec la marge de butée, puis on
 * reconstruit le point sur ce rayon. L'ancre projetée sert de centre
 * d'homothétie sûr : une figure repliée dessus ne colle jamais une butée.
 */
export function projectAnchorToReach(
  fixture: Fixture,
  anchor: Point3,
  marginDeg: number = TUNING.mobilePointMarginDeg,
): Point3 {
  const position = fixture.placement.position;
  const distance = Math.hypot(
    anchor.x - position.x,
    anchor.y - position.y,
    anchor.z - position.z,
  );
  if (distance <= 1e-6) return anchor;
  const angles = aimAngles(position, anchor);
  const { panZeroDeg, panRangeDeg, tiltZeroDeg, tiltRangeDeg } =
    fixture.placement.orientation;
  const margin = Math.max(0, marginDeg) + 1e-6;
  const tiltHalf = tiltRangeDeg / 2;
  const tiltRaw = tiltRelativeDeg(angles.tiltDeg, tiltZeroDeg, tiltRangeDeg);
  const tiltUsableHalf = Math.max(0, tiltHalf - margin);
  const tiltFloor = Math.min(TUNING.mobileAnchorMinHalfDeg, tiltUsableHalf);
  const tiltLow = -tiltHalf + margin + tiltFloor;
  const tiltHigh = tiltHalf - margin - tiltFloor;
  const tiltRel =
    tiltRangeDeg > 2 * margin
      ? tiltLow <= tiltHigh
        ? clamp(tiltRaw, tiltLow, tiltHigh)
        : 0
      : 0;
  const tiltAbsDeg = clamp(tiltZeroDeg + tiltRel, -90, 90);

  let panAbsDeg = angles.panDeg;
  let panChanged = false;
  if (panRangeDeg < 360) {
    const panRaw = panRelativeDeg(angles.panDeg, panZeroDeg, panRangeDeg);
    const panUsableHalf = Math.max(0, panRangeDeg / 2 - margin);
    const panFloor = Math.min(TUNING.mobileAnchorMinHalfDeg, panUsableHalf);
    const panLow = margin + panFloor;
    const panHigh = panRangeDeg - margin - panFloor;
    const panRel =
      panRangeDeg > 2 * margin
        ? panLow <= panHigh
          ? clamp(panRaw, panLow, panHigh)
          : panRangeDeg / 2
        : panRangeDeg / 2;
    panChanged = Math.abs(panRel - panRaw) > 1e-9;
    panAbsDeg = panZeroDeg + panRel;
  }
  const tiltChanged = Math.abs(tiltRel - tiltRaw) > 1e-9;
  if (!panChanged && !tiltChanged && reachesWithMargin(fixture, anchor, marginDeg)) {
    return anchor;
  }
  const panRad = (panAbsDeg * Math.PI) / 180;
  const tiltRad = (tiltAbsDeg * Math.PI) / 180;
  return {
    x: position.x + distance * Math.cos(tiltRad) * Math.sin(panRad),
    y: position.y + distance * Math.sin(tiltRad),
    z: position.z + distance * Math.cos(tiltRad) * Math.cos(panRad),
  };
}

/**
 * Ancre de frontière stable, écartée du joint moteur du pan sur une course
 * d'un tour : viser exactement le zéro mécanique ferait basculer la
 * représentation 0/360 d'une image à l'autre.
 */
export function stableBoundaryAnchor(
  fixture: Fixture,
  anchor: Point3,
  marginDeg: number = TUNING.mobilePointMarginDeg,
): Point3 {
  const projected = projectAnchorToReach(fixture, anchor, marginDeg);
  const orientation = fixture.placement.orientation;
  if (orientation.panRangeDeg < 360) return projected;
  const position = fixture.placement.position;
  const distance = Math.hypot(
    projected.x - position.x,
    projected.y - position.y,
    projected.z - position.z,
  );
  if (distance <= 1e-6) return projected;
  const angles = aimAngles(position, projected);
  const panRel = panRelativeDeg(
    angles.panDeg,
    orientation.panZeroDeg,
    orientation.panRangeDeg,
  );
  // Seuls les multiples de 360° dans la course sont des coutures de
  // représentation (0 et 360 sur un tour, 0 et 360 encore sur 540°) : la borne
  // haute d'une course de 540° est une vraie butée, pas un joint à éviter.
  const joint = nearestPanJoint(panRel, orientation.panRangeDeg);
  if (joint === null || joint.distance >= 5) return projected;
  const nudgedRel = joint.joint + 5 <= orientation.panRangeDeg ? joint.joint + 5 : joint.joint - 5;
  const panAbsDeg = orientation.panZeroDeg + nudgedRel;
  const tiltAbsDeg = clamp(angles.tiltDeg, -90, 90);
  const panRad = (panAbsDeg * Math.PI) / 180;
  const tiltRad = (tiltAbsDeg * Math.PI) / 180;
  const nudged = {
    x: position.x + distance * Math.cos(tiltRad) * Math.sin(panRad),
    y: position.y + distance * Math.sin(tiltRad),
    z: position.z + distance * Math.cos(tiltRad) * Math.cos(panRad),
  };
  return projectAnchorToReach(fixture, nudged, marginDeg);
}

function nearestPanJoint(
  panRelDeg: number,
  rangeDeg: number,
): { joint: number; distance: number } | null {
  if (!(rangeDeg >= 360 - 1e-9)) return null;
  let best: { joint: number; distance: number } | null = null;
  const base = Math.round(panRelDeg / 360) * 360;
  for (const joint of [base - 360, base, base + 360]) {
    if (joint < -1e-9 || joint > rangeDeg + 1e-9) continue;
    const distance = Math.abs(panRelDeg - joint);
    if (best === null || distance < best.distance) best = { joint, distance };
  }
  return best;
}

/**
 * Réduit homothétiquement un point vers l'ancre jusqu'à ce qu'il tienne dans
 * le cône avec la marge demandée.
 *
 * Le point n'est modifié que s'il sort réellement du cône : la planification
 * périodique en amont garde la forme de la figure, cette sécurité ne rattrape
 * que les déformations d'un instant.
 */
export function fitPointToReach(
  fixture: Fixture,
  point: Point3,
  anchor: Point3,
  marginDeg: number = TUNING.mobilePointMarginDeg,
): Point3 {
  if (reachesWithMargin(fixture, point, marginDeg)) return point;
  const safeAnchor = projectAnchorToReach(fixture, anchor, marginDeg);
  return fitTowardAnchor(fixture, point, safeAnchor, marginDeg);
}

function fitTowardAnchor(
  fixture: Fixture,
  point: Point3,
  safeAnchor: Point3,
  marginDeg: number,
): Point3 {
  if (reachesWithMargin(fixture, point, marginDeg)) return point;
  if (!reachesWithMargin(fixture, safeAnchor, marginDeg)) return point;
  let low = 0;
  let high = 1;
  for (let iteration = 0; iteration < 20; iteration += 1) {
    const mid = (low + high) / 2;
    const candidate = lerpPoint(safeAnchor, point, mid);
    if (reachesWithMargin(fixture, candidate, marginDeg)) low = mid;
    else high = mid;
  }
  return lerpPoint(safeAnchor, point, low);
}

/**
 * Replie une séquence de sauts dans le cône et sous la vitesse angulaire.
 *
 * Chaque transition de saut dure `moveSec`, avec la pente de pointe de
 * `smootherstep`. Les points de la séquence sont rapprochés de l'ancre d'un
 * même facteur jusqu'à ce que tous les écarts angulaires consécutifs, y compris
 * le bouclage de fin de séquence, tiennent sous la vitesse maximale.
 */
export function fitSnapSequenceToKinematics(
  fixture: Fixture,
  anchor: Point3,
  points: readonly Point3[],
  moveSec: number,
  marginDeg: number = TUNING.mobilePointMarginDeg,
): Point3[] {
  if (points.length === 0) return [];
  const safeAnchor = projectAnchorToReach(fixture, anchor, marginDeg);
  if (points.length === 1) {
    return [fitTowardAnchor(fixture, points[0]!, safeAnchor, marginDeg)];
  }
  const peakSlope = 1.875;
  const maxPanStep =
    (TUNING.panMaxSpeedDegPerSec * TUNING.mobileSnapSpeedSafety * Math.max(0, moveSec)) /
    peakSlope;
  const maxTiltStep =
    (TUNING.tiltMaxSpeedDegPerSec * TUNING.mobileSnapSpeedSafety * Math.max(0, moveSec)) /
    peakSlope;
  const position = fixture.placement.position;
  const anchorAngles = aimAngles(position, safeAnchor);
  const panHalf = panAllowedHalf(fixture, anchorAngles, marginDeg);
  const tiltHalf = tiltAllowedHalf(fixture, anchorAngles, marginDeg);

  let scale = 1;
  for (let iteration = 0; iteration < 32; iteration += 1) {
    const scaled = points.map((entry) => lerpPoint(safeAnchor, entry, scale));
    const offsets = scaled.map((entry) => relativeOffsets(fixture, anchorAngles, entry));
    let ratio = 1;
    for (const entry of offsets) {
      ratio = Math.min(ratio, coneRatio(entry.pan, panHalf));
      ratio = Math.min(ratio, coneRatio(entry.tilt, tiltHalf));
    }
    for (let index = 0; index < offsets.length; index += 1) {
      const current = offsets[index]!;
      const next = offsets[(index + 1) % offsets.length]!;
      const deltaPan = Math.abs(angularDeltaDeg(current.pan, next.pan));
      const deltaTilt = Math.abs(next.tilt - current.tilt);
      if (deltaPan > maxPanStep && deltaPan > 1e-9) {
        ratio = Math.min(ratio, maxPanStep / deltaPan);
      }
      if (deltaTilt > maxTiltStep && deltaTilt > 1e-9) {
        ratio = Math.min(ratio, maxTiltStep / deltaTilt);
      }
    }
    if (ratio < 1 - 1e-9) {
      scale *= ratio * 0.995;
      if (scale <= 1e-5) return points.map(() => ({ ...safeAnchor }));
      continue;
    }
    let maxPan = 0;
    let maxTilt = 0;
    for (const entry of offsets) {
      maxPan = Math.max(maxPan, Math.abs(entry.pan));
      maxTilt = Math.max(maxTilt, Math.abs(entry.tilt));
    }
    const radialRatio = Math.min(
      1,
      maxPan > TUNING.mobileSnapMaxPanDeg ? TUNING.mobileSnapMaxPanDeg / maxPan : 1,
      maxTilt > TUNING.mobileSnapMaxTiltDeg ? TUNING.mobileSnapMaxTiltDeg / maxTilt : 1,
    );
    if (radialRatio < 1 - 1e-9) {
      return scaled.map((entry) => lerpPoint(safeAnchor, entry, radialRatio));
    }
    return scaled;
  }
  return points.map((entry) => lerpPoint(safeAnchor, entry, scale));
}

function planAxis(input: AxisPlannerInput): AxisPlan {
  if (!(input.amplitudeDeg > 1e-6)) return { amplitudeScale: 1, cycleStretch: 1 };
  const periodSec = Math.max(input.periodSec, TUNING.movementMinFigurePeriodSec);
  const sinusPeak = (2 * Math.PI * input.amplitudeDeg) / periodSec;
  const measuredPeak = input.peakSpeedDegPerSec;
  const peakFactor =
    measuredPeak > 1e-6 && sinusPeak > 1e-6
      ? Math.max(1, measuredPeak / sinusPeak)
      : 1;
  const plan = planSwing(
    input.amplitudeDeg,
    periodSec,
    input.maxSpeedDegPerSec,
    input.spanDeg,
    peakFactor,
  );
  // Un étirement entier changerait la phase d'un coup quand il bascule d'un
  // cycle à deux : on le convertit en réduction d'amplitude, continue, pour
  // garder un cycle calé sur la mesure et une cible sans saut.
  if (plan.cycleStretch > 1) {
    return {
      amplitudeScale: clamp(plan.amplitudeScale / plan.cycleStretch, 0, 1),
      cycleStretch: 1,
    };
  }
  return plan;
}

function axisBudget(
  fixture: Fixture,
  anchorAngles: { panDeg: number; tiltDeg: number },
  samples: readonly Point3[],
  axis: "pan" | "tilt",
  marginDeg: number,
): AxisBudget {
  const position = fixture.placement.position;
  const offsets = samples.map((sample) => {
    const angles = aimAngles(position, sample);
    const offset = relativeOffsets(fixture, anchorAngles, sample, angles);
    return axis === "pan" ? offset.pan : offset.tilt;
  });
  const allowedHalfDeg =
    axis === "pan"
      ? panAllowedHalf(fixture, anchorAngles, marginDeg)
      : tiltAllowedHalf(fixture, anchorAngles, marginDeg);
  return { allowedHalfDeg, offsets };
}

function relativeOffsets(
  fixture: Fixture,
  anchorAngles: { panDeg: number; tiltDeg: number },
  point: Point3,
  solved?: { panDeg: number; tiltDeg: number },
): { pan: number; tilt: number } {
  const angles = solved ?? aimAngles(fixture.placement.position, point);
  const { panZeroDeg, panRangeDeg, tiltZeroDeg, tiltRangeDeg } =
    fixture.placement.orientation;
  const pan = panRangeDeg >= 360
    ? angularDeltaDeg(anchorAngles.panDeg, angles.panDeg)
    : panRelativeDeg(angles.panDeg, panZeroDeg, panRangeDeg) -
      panRelativeDeg(anchorAngles.panDeg, panZeroDeg, panRangeDeg);
  const tilt =
    tiltRelativeDeg(angles.tiltDeg, tiltZeroDeg, tiltRangeDeg) -
    tiltRelativeDeg(anchorAngles.tiltDeg, tiltZeroDeg, tiltRangeDeg);
  return { pan, tilt };
}

function panAllowedHalf(
  fixture: Fixture,
  anchorAngles: { panDeg: number; tiltDeg: number },
  marginDeg: number,
): number {
  const { panZeroDeg, panRangeDeg } = fixture.placement.orientation;
  if (panRangeDeg >= 360) return panRangeDeg / 2;
  const anchorRel = panRelativeDeg(anchorAngles.panDeg, panZeroDeg, panRangeDeg);
  return Math.max(
    0,
    Math.min(anchorRel - marginDeg, panRangeDeg - marginDeg - anchorRel),
  );
}

function tiltAllowedHalf(
  fixture: Fixture,
  anchorAngles: { panDeg: number; tiltDeg: number },
  marginDeg: number,
): number {
  const { tiltZeroDeg, tiltRangeDeg } = fixture.placement.orientation;
  const half = tiltRangeDeg / 2;
  const anchorRel = tiltRelativeDeg(anchorAngles.tiltDeg, tiltZeroDeg, tiltRangeDeg);
  return Math.max(
    0,
    Math.min(anchorRel + half - marginDeg, half - marginDeg - anchorRel),
  );
}

function reachesWithMargin(fixture: Fixture, point: Point3, marginDeg: number): boolean {
  const { panZeroDeg, panRangeDeg, tiltZeroDeg, tiltRangeDeg } =
    fixture.placement.orientation;
  const angles = aimAngles(fixture.placement.position, point);
  const panRel = panRelativeDeg(angles.panDeg, panZeroDeg, panRangeDeg);
  const tiltRel = tiltRelativeDeg(angles.tiltDeg, tiltZeroDeg, tiltRangeDeg);
  const half = tiltRangeDeg / 2;
  const panOk =
    panRangeDeg >= 360 ||
    (panRangeDeg > 2 * marginDeg &&
      panRel >= marginDeg &&
      panRel <= panRangeDeg - marginDeg);
  const tiltOk =
    tiltRangeDeg > 2 * marginDeg &&
    tiltRel >= -half + marginDeg &&
    tiltRel <= half - marginDeg;
  return panOk && tiltOk;
}

function peakSpeed(
  offsets: readonly number[],
  periodSec: number,
  circular: boolean,
): number {
  if (offsets.length < 2 || !(periodSec > 0)) return 0;
  const dt = periodSec / offsets.length;
  let peak = 0;
  for (let index = 0; index < offsets.length; index += 1) {
    const current = offsets[index]!;
    const next = offsets[(index + 1) % offsets.length]!;
    const delta = circular
      ? Math.abs(angularDeltaDeg(current, next))
      : Math.abs(next - current);
    peak = Math.max(peak, delta / dt);
  }
  return peak;
}

function maxAbs(values: readonly number[]): number {
  let max = 0;
  for (const value of values) max = Math.max(max, Math.abs(value));
  return max;
}

function spanFor(allowedHalfDeg: number): number {
  if (!Number.isFinite(allowedHalfDeg) || allowedHalfDeg <= 0) return 0;
  return allowedHalfDeg * 2;
}

function coneRatio(offset: number, allowedHalf: number): number {
  const magnitude = Math.abs(offset);
  if (magnitude <= 1e-9) return 1;
  if (!Number.isFinite(allowedHalf) || allowedHalf >= 180) return 1;
  if (magnitude <= allowedHalf) return 1;
  return allowedHalf / magnitude;
}

function lerpPoint(a: Point3, b: Point3, t: number): Point3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
