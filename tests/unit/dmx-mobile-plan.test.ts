/**
 * Planification cinématique des lyres.
 *
 * Une figure qui déborde du cône ou demande trop de vitesse est repliée
 * homothétiquement autour de son ancre : elle reste lisible, ne colle pas en
 * butée et respecte les vitesses angulaires du moteur.
 */

import { describe, expect, test } from "bun:test";

import { aimAngles, angularDeltaDeg, type Point3 } from "../../src/core/dmx/aim";
import { mobileAim } from "../../src/core/dmx/mobileShow";
import {
  fitPointToReach,
  fitSnapSequenceToKinematics,
  planMobileTrajectory,
  projectAnchorToReach,
} from "../../src/core/dmx/mobilePlan";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { panRelativeDeg, tiltRelativeDeg } from "../../src/core/dmx/reach";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";

const MARGIN = 2;

function fixtureAt(
  position: { x: number; z: number },
  orientation: {
    panZeroDeg: number;
    panRangeDeg: number;
    tiltZeroDeg: number;
    tiltRangeDeg: number;
  },
): Fixture {
  const fixture = instantiateTemplate(
    TEMPLATES.find((entry) => entry.id === "wash-rgbw-9ch")!,
    1,
    "wash-mobile",
  );
  fixture.placement.position = { x: position.x, y: 0, z: position.z };
  fixture.placement.mount = "sol";
  fixture.placement.orientation = orientation;
  return fixture;
}

function patchWith(fixture: Fixture): Patch {
  const patch = createEmptyPatch();
  patch.zone = { area: { center: { x: 0, z: 0 }, radius: 3 }, dead: null, height: 1.6 };
  patch.screen = {
    center: { x: 0, y: 2, z: -3.98 },
    width: 4.977777777777777,
    height: 2.8,
    yawDeg: 0,
  };
  patch.fixtures = [fixture];
  return patch;
}

function frameOf(beatIndex: number, beatPhase: number): FrameState {
  return {
    t: beatIndex * 0.5 + beatPhase * 0.5,
    width: 128,
    height: 72,
    dpr: 1,
    scene: {
      role: "couplet",
      mood: "pulse",
      reason: "section",
      index: 0,
      start: 0,
      end: 20,
      family: "beams",
      variant: "tunnel",
      backdrop: "waves",
    } as unknown as FrameState["scene"],
    palette: { hue: 200, accent: 320, saturation: 0.8 } as unknown as FrameState["palette"],
    energy: 0.7,
    bass: 0.5,
    mid: 0.5,
    high: 0.4,
    beat: 0.6,
    beatPhase,
    beatIndex,
    beatGap: 0.5,
    beatGapAverage: 0.5,
    phraseIndex: 0,
    phraseBeats: 16,
    build: 0,
    buildStrength: 0,
    drop: 0,
    beatAge: 0,
    dropAge: Infinity,
    surge: 0,
    intensity: 1,
    alpha: 1,
    reduced: false,
    seed: 3,
    frame: 0,
  } as unknown as FrameState;
}

function anglesInCourse(fixture: Fixture, point: Point3): { panRel: number; tiltRel: number } {
  const angles = aimAngles(fixture.placement.position, point);
  const orientation = fixture.placement.orientation;
  return {
    panRel: panRelativeDeg(
      angles.panDeg,
      orientation.panZeroDeg,
      orientation.panRangeDeg,
    ),
    tiltRel: tiltRelativeDeg(
      angles.tiltDeg,
      orientation.tiltZeroDeg,
      orientation.tiltRangeDeg,
    ),
  };
}

function pointAtAngles(
  fixture: Fixture,
  distance: number,
  panRelDeg: number,
  tiltRelDeg: number,
): Point3 {
  const orientation = fixture.placement.orientation;
  const panRad = ((orientation.panZeroDeg + panRelDeg) * Math.PI) / 180;
  const tiltRad = ((orientation.tiltZeroDeg + tiltRelDeg) * Math.PI) / 180;
  const position = fixture.placement.position;
  return {
    x: position.x + distance * Math.cos(tiltRad) * Math.sin(panRad),
    y: position.y + distance * Math.sin(tiltRad),
    z: position.z + distance * Math.cos(tiltRad) * Math.cos(panRad),
  };
}

describe("planification cinématique mobile", () => {
  test("une figure qui déborde du cône est réduite sans toucher les butées", () => {
    const fixture = fixtureAt(
      { x: 5, z: 0 },
      { panZeroDeg: 210, panRangeDeg: 120, tiltZeroDeg: 17.7, tiltRangeDeg: 60 },
    );
    const anchor: Point3 = { x: 0, y: 1.6, z: 0 };
    const samples: Point3[] = Array.from({ length: 16 }, (_, index) => {
      const phase = (index / 16) * 2 * Math.PI;
      return {
        x: Math.cos(phase) * 3.2,
        y: 1.6 + Math.sin(phase) * 1.8,
        z: Math.sin(phase) * 2.4,
      };
    });
    const plan = planMobileTrajectory(fixture, anchor, samples, 2, MARGIN);

    expect(plan.amplitudeScale).toBeGreaterThan(0);
    expect(plan.amplitudeScale).toBeLessThan(1);
    const orientation = fixture.placement.orientation;
    const halfTilt = orientation.tiltRangeDeg / 2;
    for (const sample of samples) {
      const scaled = {
        x: anchor.x + (sample.x - anchor.x) * plan.amplitudeScale,
        y: anchor.y + (sample.y - anchor.y) * plan.amplitudeScale,
        z: anchor.z + (sample.z - anchor.z) * plan.amplitudeScale,
      };
      const angles = anglesInCourse(fixture, scaled);
      expect(angles.panRel).toBeGreaterThanOrEqual(MARGIN - 1e-3);
      expect(angles.panRel).toBeLessThanOrEqual(orientation.panRangeDeg - MARGIN + 1e-3);
      expect(angles.tiltRel).toBeGreaterThanOrEqual(-halfTilt + MARGIN - 1e-3);
      expect(angles.tiltRel).toBeLessThanOrEqual(halfTilt - MARGIN + 1e-3);
    }
  });

  test("la vitesse angulaire de la trajectoire repliée reste dans les limites", () => {
    const fixture = fixtureAt(
      { x: 5, z: 0 },
      { panZeroDeg: -90, panRangeDeg: 360, tiltZeroDeg: 16.7, tiltRangeDeg: 180 },
    );
    const anchor: Point3 = { x: 0, y: 1.6, z: 0 };
    const count = 24;
    const periodSec = 0.4;
    const samples: Point3[] = Array.from({ length: count }, (_, index) => {
      const phase = (index / count) * 2 * Math.PI;
      return {
        x: Math.cos(phase) * 4,
        y: 1.6 + Math.sin(phase) * 2,
        z: Math.sin(phase) * 4,
      };
    });
    const plan = planMobileTrajectory(fixture, anchor, samples, periodSec, MARGIN);
    const scaled = samples.map((sample) => ({
      x: anchor.x + (sample.x - anchor.x) * plan.amplitudeScale,
      y: anchor.y + (sample.y - anchor.y) * plan.amplitudeScale,
      z: anchor.z + (sample.z - anchor.z) * plan.amplitudeScale,
    }));
    const dt = (periodSec * plan.cycleStretch) / count;
    const panAngles = scaled.map((point) => aimAngles(fixture.placement.position, point).panDeg);
    const tiltAngles = scaled.map((point) => aimAngles(fixture.placement.position, point).tiltDeg);
    let maxPanSpeed = 0;
    let maxTiltSpeed = 0;
    for (let index = 0; index < count; index += 1) {
      const next = (index + 1) % count;
      maxPanSpeed = Math.max(maxPanSpeed, Math.abs(angularDeltaDeg(panAngles[index]!, panAngles[next]!)) / dt);
      maxTiltSpeed = Math.max(maxTiltSpeed, Math.abs(tiltAngles[index]! - tiltAngles[next]!) / dt);
    }
    // Une marge de quantification absorbe l'écart entre le modèle sinusoïdal et
    // l'échantillonnage fini.
    expect(maxPanSpeed).toBeLessThanOrEqual(180 * 1.02);
    expect(maxTiltSpeed).toBeLessThanOrEqual(120 * 1.02);
    expect(plan.amplitudeScale < 1 || plan.cycleStretch > 1).toBe(true);
  });

  test("une figure mobile confinée reste dans la course avec marge et garde son mouvement", () => {
    const fixture = fixtureAt(
      { x: 5, z: 0 },
      { panZeroDeg: 210, panRangeDeg: 120, tiltZeroDeg: 17.7, tiltRangeDeg: 60 },
    );
    const patch = patchWith(fixture);
    const orientation = fixture.placement.orientation;
    const halfTilt = orientation.tiltRangeDeg / 2;

    for (const figure of ["balayage", "vague", "cercle"] as const) {
      const pans: number[] = [];
      const tilts: number[] = [];
      let nearBoundFrames = 0;
      for (let beat = 0; beat <= 8 + 1e-9; beat += 0.05) {
        const beatIndex = Math.floor(beat);
        const pose = mobileAim({
          patch,
          fixture,
          frame: frameOf(beatIndex, beat - beatIndex),
          figure,
          deviceIndex: 0,
          deviceCount: 1,
        });
        const angles = anglesInCourse(fixture, pose.target);
        expect(angles.panRel).toBeGreaterThanOrEqual(MARGIN - 1e-2);
        expect(angles.panRel).toBeLessThanOrEqual(orientation.panRangeDeg - MARGIN + 1e-2);
        expect(angles.tiltRel).toBeGreaterThanOrEqual(-halfTilt + MARGIN - 1e-2);
        expect(angles.tiltRel).toBeLessThanOrEqual(halfTilt - MARGIN + 1e-2);
        pans.push(angles.panRel);
        tilts.push(angles.tiltRel);
        const onPanEdge =
          Math.abs(angles.panRel - MARGIN) <= 0.05 ||
          Math.abs(angles.panRel - (orientation.panRangeDeg - MARGIN)) <= 0.05;
        const onTiltEdge =
          Math.abs(angles.tiltRel + halfTilt - MARGIN) <= 0.05 ||
          Math.abs(angles.tiltRel - halfTilt + MARGIN) <= 0.05;
        if (onPanEdge || onTiltEdge) nearBoundFrames += 1;
      }
      expect(Math.max(...pans) - Math.min(...pans)).toBeGreaterThan(5);
      expect(Math.max(...tilts) - Math.min(...tilts)).toBeGreaterThan(1.5);
      expect(nearBoundFrames).toBeLessThan(5);
    }
  });

  test("un point hors cône est ramené homothétiquement vers l'ancre", () => {
    const fixture = fixtureAt(
      { x: 5, z: 0 },
      { panZeroDeg: 210, panRangeDeg: 120, tiltZeroDeg: 17.7, tiltRangeDeg: 60 },
    );
    const anchor: Point3 = { x: 0, y: 1.6, z: 0 };
    const fitted = fitPointToReach(fixture, { x: 8, y: 5, z: 8 }, anchor, MARGIN);
    const angles = anglesInCourse(fixture, fitted);
    const orientation = fixture.placement.orientation;
    const halfTilt = orientation.tiltRangeDeg / 2;
    expect(angles.panRel).toBeGreaterThanOrEqual(MARGIN - 1e-2);
    expect(angles.panRel).toBeLessThanOrEqual(orientation.panRangeDeg - MARGIN + 1e-2);
    expect(angles.tiltRel).toBeGreaterThanOrEqual(-halfTilt + MARGIN - 1e-2);
    expect(angles.tiltRel).toBeLessThanOrEqual(halfTilt - MARGIN + 1e-2);
    expect(fitted).not.toEqual({ x: 8, y: 5, z: 8 });
  });

  test("une ancre hors cône est projetée dans la zone atteignable avant planification", () => {
    const fixture = fixtureAt(
      { x: 5, z: 0 },
      { panZeroDeg: 0, panRangeDeg: 120, tiltZeroDeg: 16.7, tiltRangeDeg: 180 },
    );
    const anchor: Point3 = { x: 0, y: 1.6, z: 0 };
    const orientation = fixture.placement.orientation;
    const halfTilt = orientation.tiltRangeDeg / 2;
    const safe = projectAnchorToReach(fixture, anchor, MARGIN);
    const safeAngles = anglesInCourse(fixture, safe);
    expect(safeAngles.panRel).toBeGreaterThanOrEqual(MARGIN);
    expect(safeAngles.panRel).toBeLessThanOrEqual(orientation.panRangeDeg - MARGIN);
    expect(safeAngles.tiltRel).toBeGreaterThanOrEqual(-halfTilt + MARGIN);
    expect(safeAngles.tiltRel).toBeLessThanOrEqual(halfTilt - MARGIN);

    const samples = [
      pointAtAngles(fixture, 5.25, 5, -2),
      pointAtAngles(fixture, 5.25, 45, 2),
      pointAtAngles(fixture, 5.25, 20, 10),
    ];
    const plan = planMobileTrajectory(fixture, anchor, samples, 2, MARGIN);
    expect(plan.anchor).toEqual(safe);
    expect(plan.amplitudeScale).toBeGreaterThan(0.1);
    const scaled = samples.map((sample) => ({
      x: plan.anchor.x + (sample.x - plan.anchor.x) * plan.amplitudeScale,
      y: plan.anchor.y + (sample.y - plan.anchor.y) * plan.amplitudeScale,
      z: plan.anchor.z + (sample.z - plan.anchor.z) * plan.amplitudeScale,
    }));
    const scaledAngles = scaled.map((sample) => anglesInCourse(fixture, sample));
    const panAmplitude =
      Math.max(...scaledAngles.map((entry) => entry.panRel)) -
      Math.min(...scaledAngles.map((entry) => entry.panRel));
    expect(panAmplitude).toBeGreaterThan(5);
    for (const entry of scaledAngles) {
      expect(entry.panRel).toBeGreaterThanOrEqual(MARGIN - 1e-2);
      expect(entry.panRel).toBeLessThanOrEqual(orientation.panRangeDeg - MARGIN + 1e-2);
      expect(entry.tiltRel).toBeGreaterThanOrEqual(-halfTilt + MARGIN - 1e-2);
      expect(entry.tiltRel).toBeLessThanOrEqual(halfTilt - MARGIN + 1e-2);
    }
    const fitted = fitPointToReach(fixture, { x: -4, y: 4, z: -4 }, anchor, MARGIN);
    const fittedAngles = anglesInCourse(fixture, fitted);
    expect(fittedAngles.panRel).toBeGreaterThanOrEqual(MARGIN - 1e-2);
    expect(fittedAngles.panRel).toBeLessThanOrEqual(orientation.panRangeDeg - MARGIN + 1e-2);
    expect(fittedAngles.tiltRel).toBeGreaterThanOrEqual(-halfTilt + MARGIN - 1e-2);
    expect(fittedAngles.tiltRel).toBeLessThanOrEqual(halfTilt - MARGIN + 1e-2);
  });

  test("une séquence de saut à un seul point est repliée dans le cône", () => {
    const fixture = fixtureAt(
      { x: 5, z: 0 },
      { panZeroDeg: 0, panRangeDeg: 120, tiltZeroDeg: 16.7, tiltRangeDeg: 180 },
    );
    const anchor: Point3 = { x: 0, y: 1.6, z: 0 };
    const outside: Point3 = { x: -4, y: 4, z: -4 };
    const [fitted] = fitSnapSequenceToKinematics(fixture, anchor, [outside], 0.35, MARGIN);
    const angles = anglesInCourse(fixture, fitted!);
    const orientation = fixture.placement.orientation;
    const halfTilt = orientation.tiltRangeDeg / 2;
    expect(angles.panRel).toBeGreaterThanOrEqual(MARGIN - 1e-2);
    expect(angles.panRel).toBeLessThanOrEqual(orientation.panRangeDeg - MARGIN + 1e-2);
    expect(angles.tiltRel).toBeGreaterThanOrEqual(-halfTilt + MARGIN - 1e-2);
    expect(angles.tiltRel).toBeLessThanOrEqual(halfTilt - MARGIN + 1e-2);
  });
});
