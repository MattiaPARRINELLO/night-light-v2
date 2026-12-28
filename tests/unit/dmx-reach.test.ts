import { describe, expect, test } from "bun:test";

import { angularDeltaDeg, motorDegreesToDmx, motorDegreesToDmx16 } from "../../src/core/dmx/aim";
import { aimReach, panRelativeDeg, solveAimPose, tiltRelativeDeg } from "../../src/core/dmx/reach";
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

  test("un point sous le zéro de tilt reste atteignable dans la plage signée", () => {
    const fixture = sideWash();
    const reach = aimReach(fixture, point(4.5, 0, 0));

    expect(reach.reachable).toBe(true);
    expect(reach.tiltRelDeg).toBeLessThan(0);
    expect(reach.tiltMotorDeg).toBeLessThan(fixture.placement.orientation.tiltZeroDeg);
  });

  test("un point sous la butée basse du tilt est refusé et borné", () => {
    const fixture = sideWash();
    fixture.placement.orientation.tiltZeroDeg = 80;
    fixture.placement.orientation.tiltRangeDeg = 90;
    const reach = aimReach(fixture, point(4.5, 0, 0));

    expect(reach.reachable).toBe(false);
    expect(reach.tiltRelDeg).toBeLessThan(-45);
    expect(reach.tiltMotorDeg).toBeCloseTo(35, 6);
  });

  test("la plage de tilt est signée des deux côtés du zéro", () => {
    expect(tiltRelativeDeg(30, 16.7, 180)).toBeCloseTo(13.3, 6);
    expect(tiltRelativeDeg(0, 16.7, 180)).toBeCloseTo(-16.7, 6);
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

  test("le zéro du pan n'est pas une butée sur une course de 360 ou 540", () => {
    const radians = (73.8 * Math.PI) / 180;
    const aligned = point(5 + 5 * Math.sin(radians), 1.5, 5 * Math.cos(radians));
    for (const range of [360, 540]) {
      const fixture = sideWash(range);
      const reach = aimReach(fixture, aligned, 2);
      expect(reach.panRelDeg % 360).toBeCloseTo(0, 3);
      expect(reach.reachable).toBe(true);
      expect(reach.panMarginDeg).toBeGreaterThanOrEqual(2);
    }
  });

  test("une course finie sous 360 garde une marge de butée réelle au zéro", () => {
    const radians = (73.8 * Math.PI) / 180;
    const aligned = point(5 + 5 * Math.sin(radians), 1.5, 5 * Math.cos(radians));
    const fixture = sideWash(120);
    const reach = aimReach(fixture, aligned, 2);

    expect(reach.panRelDeg).toBeCloseTo(0, 3);
    expect(reach.reachable).toBe(false);
  });

  test("le zéro de pan est circulaire sur une course de 360 degrés", () => {
    expect(panRelativeDeg(73.8, 73.8, 360)).toBeCloseTo(0, 6);
    expect(panRelativeDeg(-100, 73.8, 360)).toBeCloseTo(186.2, 6);
    expect(panRelativeDeg(-100, 73.8, 180)).toBeLessThan(0);
  });

  test("une course de 540 traverse le joint du zéro sans saut dans les deux sens", () => {
    const zero = 73.8;
    const offsets = [-4, -0.5, -0.05, 0.05, 0.5, 4];
    const traverse = (order: readonly number[]): number[] => {
      const relative: number[] = [];
      for (const offset of order) {
        const previous = relative.length === 0 ? undefined : zero + relative.at(-1)!;
        relative.push(panRelativeDeg(zero + offset, zero, 540, previous));
      }
      return relative;
    };

    for (const order of [offsets, [...offsets].reverse()]) {
      const relatives = traverse(order);
      for (let index = 0; index < relatives.length; index += 1) {
        if (index === 0) continue;
        expect(Math.abs(relatives[index]! - relatives[index - 1]!)).toBeLessThanOrEqual(4.1);
      }
      const dmx = relatives.map((rel) => motorDegreesToDmx16(rel + zero, zero, 540, false));
      for (let index = 1; index < dmx.length; index += 1) {
        const before = dmx[index - 1]!.coarse * 256 + dmx[index - 1]!.fine;
        const after = dmx[index]!.coarse * 256 + dmx[index]!.fine;
        // 4,1° sur 540° valent moins de 500 pas 16 bits : aucun saut de joint.
        expect(Math.abs(after - before)).toBeLessThan(500);
      }
    }
  });

  test("une course de 360 garde une direction continue autour du joint", () => {
    const zero = 73.8;
    const offsets = [-4, -0.5, -0.05, 0.05, 0.5, 4];
    const traverse = (order: readonly number[]): number[] => {
      const motor: number[] = [];
      for (const offset of order) {
        const previous = motor.length === 0 ? undefined : motor.at(-1)!;
        motor.push(zero + panRelativeDeg(zero + offset, zero, 360, previous));
      }
      return motor;
    };

    for (const order of [offsets, [...offsets].reverse()]) {
      const motors = traverse(order);
      for (const motor of motors) {
        expect(motor).toBeGreaterThanOrEqual(zero - 1e-6);
        expect(motor).toBeLessThanOrEqual(zero + 360 + 1e-6);
      }
      for (let index = 1; index < motors.length; index += 1) {
        expect(Math.abs(angularDeltaDeg(motors[index - 1]!, motors[index]!))).toBeLessThanOrEqual(
          4.1,
        );
      }
      const dmx = motors.map((motor) => motorDegreesToDmx(motor, zero, 360, false));
      const decoded = dmx.map((value) => zero + (value / 255) * 360);
      for (let index = 1; index < decoded.length; index += 1) {
        expect(Math.abs(angularDeltaDeg(decoded[index - 1]!, decoded[index]!))).toBeLessThanOrEqual(
          6,
        );
      }
    }
  });

  test("la pose moteur reste bornée à la course, tilt signé compris", () => {
    const fixture = sideWash(120);
    const orientation = fixture.placement.orientation;
    const pose = solveAimPose(fixture, { x: -4, y: 3, z: 3 });

    expect(pose.panMotorDeg).toBeGreaterThanOrEqual(orientation.panZeroDeg);
    expect(pose.panMotorDeg).toBeLessThanOrEqual(orientation.panZeroDeg + orientation.panRangeDeg);
    expect(pose.tiltMotorDeg).toBeGreaterThanOrEqual(
      orientation.tiltZeroDeg - orientation.tiltRangeDeg / 2,
    );
    expect(pose.tiltMotorDeg).toBeLessThanOrEqual(
      orientation.tiltZeroDeg + orientation.tiltRangeDeg / 2,
    );

    const low = solveAimPose(fixture, { x: 4.5, y: 0, z: 0 });
    expect(low.tiltMotorDeg).toBeGreaterThanOrEqual(
      orientation.tiltZeroDeg - orientation.tiltRangeDeg / 2,
    );
  });
});
