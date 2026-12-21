/**
 * Tests du calibrage en direct des têtes mobiles.
 *
 * Un relevé DMX fait quand le faisceau touche le centre ou l'écran doit
 * recalibrer le zéro du patch, en gardant les courses, inversions et échelles
 * de canaux. Le test fait le trajet complet : orientation de référence, valeur
 * DMX produite par le directeur, puis retour au zéro.
 */

import { describe, expect, test } from "bun:test";

import {
  axisDmxForAngle,
  axisZeroFromDmx,
  calibratedOrientation,
  calibrationAngles,
  calibrationDmxForPoint,
  calibrationDmxForTarget,
  calibrationTarget,
  canCalibrateLive,
  solveMultiCalibration,
} from "../../src/core/dmx/calibration";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import { zoneCenterPoint } from "../../src/core/dmx/zone";

function washFixture(id = "wash-1"): Fixture {
  const template = TEMPLATES.find((entry) => entry.id === "wash-rgbw-11ch");
  if (template === undefined) throw new Error("gabarit wash 11 canaux absent");
  const fixture = instantiateTemplate(template, 1, id);
  fixture.placement = {
    position: { x: 5, y: 0, z: 0 },
    mount: "sol",
    orientation: {
      panZeroDeg: -90,
      tiltZeroDeg: 16.7,
      panRangeDeg: 360,
      tiltRangeDeg: 180,
    },
    invert: { pan: false, tilt: false },
  };
  return fixture;
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

describe("canCalibrateLive", () => {
  test("accepte un wash mobile 8 bits avec pan et tilt", () => {
    expect(canCalibrateLive(washFixture())).toBe(true);
  });

  test("refuse un appareil fixe ou une lyre à canaux fins", () => {
    const par = TEMPLATES.find((entry) => entry.id === "par-rgbw-4ch");
    const lyre = TEMPLATES.find((entry) => entry.id === "lyre-spot-13ch");
    if (par === undefined || lyre === undefined) throw new Error("gabarit absent");
    expect(canCalibrateLive(instantiateTemplate(par, 1, "par"))).toBe(false);
    expect(canCalibrateLive(instantiateTemplate(lyre, 1, "lyre"))).toBe(false);
  });
});

describe("cibles du calibrage", () => {
  test("le centre est le centre de la zone utile du show", () => {
    const fixture = washFixture();
    const patch = patchWith(fixture);

    expect(calibrationTarget(patch, fixture, "center")).toEqual(zoneCenterPoint(patch.zone));
  });

  test("l'écran d'une tête seule est le centre de l'écran", () => {
    const fixture = washFixture();
    const patch = patchWith(fixture);

    expect(calibrationTarget(patch, fixture, "screen")).toEqual(patch.screen.center);
  });

  test("deux têtes se répartissent sur la largeur de l'écran comme au refrain", () => {
    const left = washFixture("wash-gauche");
    left.placement.position = { x: -5, y: 0, z: 0 };
    const right = washFixture("wash-droite");
    right.placement.position = { x: 5, y: 0, z: 0 };
    const patch = patchWith(right, left);

    const leftTarget = calibrationTarget(patch, left, "screen");
    const rightTarget = calibrationTarget(patch, right, "screen");
    expect(leftTarget.x).toBeLessThan(patch.screen.center.x);
    expect(rightTarget.x).toBeGreaterThan(patch.screen.center.x);
    expect(leftTarget.x).toBeCloseTo(-rightTarget.x, 5);
    expect(leftTarget.y).toBe(patch.screen.center.y);
  });
});

describe("relevé DMX vers zéro mécanique", () => {
  test("retrouve le zéro à partir de la valeur DMX envoyée pour le centre", () => {
    const reference = washFixture();
    const patch = patchWith(reference);
    const angles = calibrationAngles(patch, reference, "center");
    expect(angles.panDeg).toBeCloseTo(-90, 5);
    expect(angles.tiltDeg).toBeCloseTo(16.7, 1);

    const panDmx = axisDmxForAngle(reference, "pan", angles.panDeg);
    const tiltDmx = axisDmxForAngle(reference, "tilt", angles.tiltDeg);
    const wrong = washFixture();
    wrong.placement.orientation = {
      ...wrong.placement.orientation,
      panZeroDeg: 0,
      tiltZeroDeg: 0,
    };

    const result = calibratedOrientation(patch, wrong, "center", panDmx, tiltDmx);
    expect(result.panZeroDeg).toBeCloseTo(-90, 0);
    expect(result.tiltZeroDeg).toBeCloseTo(16.7, 0);
    expect(result.panRangeDeg).toBe(360);
    expect(result.tiltRangeDeg).toBe(180);
  });

  test("retrouve le zéro depuis l'écran", () => {
    const reference = washFixture();
    const patch = patchWith(reference);
    const dmx = calibrationDmxForPoint(patch, reference, "screen");
    const wrong = washFixture();
    wrong.placement.orientation = {
      ...wrong.placement.orientation,
      panZeroDeg: 10,
      tiltZeroDeg: -5,
    };

    const result = calibratedOrientation(patch, wrong, "screen", dmx.pan, dmx.tilt);
    expect(result.panZeroDeg).toBeCloseTo(-90, 0);
    expect(result.tiltZeroDeg).toBeCloseTo(16.7, 0);
  });

  test("tient compte des inversions de placement et du canal", () => {
    const reference = washFixture();
    reference.placement.orientation.panZeroDeg = 30;
    reference.placement.invert.pan = true;
    const panSlot = reference.channels.find((channel) => channel.fn === "pan");
    if (panSlot === undefined) throw new Error("canal pan absent");
    panSlot.invert = true;
    panSlot.min = 10;
    panSlot.max = 250;

    const patch = patchWith(reference);
    const angle = calibrationAngles(patch, reference, "center").panDeg;
    const dmx = axisDmxForAngle(reference, "pan", angle);
    expect(axisZeroFromDmx(reference, "pan", dmx, angle)).toBeCloseTo(30, 0);
  });
});

describe("calibrage multi-points", () => {
  /** Relevant un échantillon tel que le ferait le setup sur un point donné. */
  function sample(
    reference: Fixture,
    id: string,
    target: { x: number; y: number; z: number },
  ) {
    const dmx = calibrationDmxForTarget(reference, target);
    return {
      id,
      pointId: `point-${id}`,
      label: id,
      target,
      pan: dmx.pan,
      tilt: dmx.tilt,
      enabled: true,
    };
  }

  test("retrouve le zéro depuis plusieurs points étalés", () => {
    const reference = washFixture();
    const samples = [
      sample(reference, "centre", { x: 0, y: 1.5, z: 0 }),
      sample(reference, "avant", { x: 0, y: 1.5, z: 2.5 }),
      sample(reference, "arriere", { x: 0, y: 2.4, z: -2.5 }),
    ];
    const wrong = washFixture();
    wrong.placement.orientation = { ...wrong.placement.orientation, panZeroDeg: 20, tiltZeroDeg: -10 };

    const solution = solveMultiCalibration(wrong, samples);

    expect(Math.abs(solution.orientation.panZeroDeg - -90)).toBeLessThan(1);
    expect(Math.abs(solution.orientation.tiltZeroDeg - 16.7)).toBeLessThan(1);
    expect(solution.rmsDeg).toBeLessThan(1.5);
    expect(solution.residuals).toHaveLength(3);
  });

  test("un relevé incohérent laisse un résidu visible", () => {
    const reference = washFixture();
    const samples = [
      sample(reference, "centre", { x: 0, y: 1.5, z: 0 }),
      sample(reference, "avant", { x: 0, y: 1.5, z: 2.5 }),
    ];
    samples[1]!.pan = (samples[1]!.pan + 30) % 256;

    const solution = solveMultiCalibration(washFixture(), samples);

    expect(solution.rmsDeg).toBeGreaterThan(5);
    expect(Math.max(...solution.residuals.map((entry) => entry.panErrorDeg))).toBeGreaterThan(5);
  });

  test("ignore les relevés désactivés et ne modifie rien sans relevé actif", () => {
    const reference = washFixture();
    const sampleOff = {
      ...sample(reference, "centre", { x: 0, y: 1.5, z: 0 }),
      enabled: false,
    };
    const fixture = washFixture();
    const before = { ...fixture.placement.orientation };

    const solution = solveMultiCalibration(fixture, [sampleOff]);

    expect(solution.orientation).toEqual(before);
    expect(solution.residuals).toEqual([]);
  });
});
