import { describe, expect, test } from "bun:test";

import { aimReach, panRelativeDeg, solveAimPose } from "../../src/core/dmx/reach";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { AimPoint, Fixture } from "../../src/core/dmx/types";

function sideWash(panRangeDeg = 360, tiltRangeDeg = 180): Fixture {
  const template = TEMPLATES.find((entry) => entry.id === "wash-rgbw-11ch")!;
  const fixture = instantiateTemplate(template, 1, "wash");
  fixture.placement.position = { x: 5, y: 0, z: 0 };
  fixture.placement.orientation = {
    panZeroDeg: 73.8,
    tiltZeroDeg: 5.4,
    panRangeDeg,
    tiltRangeDeg,
  };
  return fixture;
}

function point(x: number, y: number, z: number): AimPoint {
  return { id: "test", name: "Test", position: { x, y, z }, kind: "custom" };
}

describe("diagnostic d'atteignabilité", () => {
  test("un point dans la course est atteignable avec des marges positives", () => {
    const fixture = sideWash();
    const reach = aimReach(fixture, point(0, 1.5, 0));

    expect(reach.reachable).toBe(true);
    expect(reach.panMarginDeg).toBeGreaterThan(20);
    expect(reach.tiltMarginDeg).toBeGreaterThan(0);
    expect(reach.panMotorDeg).toBeGreaterThanOrEqual(fixture.placement.orientation.panZeroDeg);
  });

  test("un point sous le zéro de tilt est refusé", () => {
    const fixture = sideWash();
    const reach = aimReach(fixture, point(4.5, 0, 0));

    expect(reach.reachable).toBe(false);
    expect(reach.tiltRelDeg).toBeLessThan(0);
  });

  test("une course de pan courte borne vraiment les points latéraux", () => {
    const fixture = sideWash(120);
    fixture.placement.orientation.panZeroDeg = -90;
    const back = aimReach(fixture, point(0, 1.5, -3));
    const front = aimReach(fixture, point(0, 1.5, 3));

    expect(front.reachable).toBe(true);
    expect(back.reachable).toBe(false);
  });

  test("la marge de butée s'applique aux deux extrémités", () => {
    const fixture = sideWash();
    const target = point(0, 1.5, -2);
    const full = aimReach(fixture, target, 0);
    const tight = aimReach(fixture, target, 200);

    expect(full.reachable).toBe(true);
    expect(tight.reachable).toBe(false);
    expect(tight.panMarginDeg).toBeLessThan(200);
  });

  test("le zéro de pan est circulaire sur une course de 360 degrés", () => {
    expect(panRelativeDeg(73.8, 73.8, 360)).toBeCloseTo(0, 6);
    expect(panRelativeDeg(-100, 73.8, 360)).toBeCloseTo(186.2, 6);
    expect(panRelativeDeg(-100, 73.8, 180)).toBeLessThan(0);
  });

  test("la pose moteur reste bornée à la course", () => {
    const fixture = sideWash(120);
    const pose = solveAimPose(fixture, { x: -4, y: 3, z: 3 });
    const orientation = fixture.placement.orientation;

    expect(pose.panMotorDeg).toBeGreaterThanOrEqual(orientation.panZeroDeg);
    expect(pose.panMotorDeg).toBeLessThanOrEqual(orientation.panZeroDeg + orientation.panRangeDeg);
    expect(pose.tiltMotorDeg).toBeGreaterThanOrEqual(orientation.tiltZeroDeg);
    expect(pose.tiltMotorDeg).toBeLessThanOrEqual(orientation.tiltZeroDeg + orientation.tiltRangeDeg);
  });
});
