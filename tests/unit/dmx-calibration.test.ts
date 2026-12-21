/**
 * Tests du calibrage en direct des têtes mobiles.
 *
 * Un relevé DMX fait quand le faisceau touche le centre ou l'écran enregistre
 * les octets pan/tilt de ce point. Le directeur les utilise comme correction
 * prioritaire sur son calcul géométrique, sans modifier l'orientation.
 */

import { describe, expect, test } from "bun:test";

import {
  applyAxisDelta,
  calibratedOrExpectedDmx,
  calibrationDmxForSample,
  calibrationAngles,
  calibrationCorrection,
  calibrationAnglesForTarget,
  calibrationDmxForPoint,
  calibrationDmxForTarget,
  calibrationFrameFor,
  calibrationTarget,
  canCalibrateLive,
  recordedSampleForPoint,
  solveMultiCalibration,
} from "../../src/core/dmx/calibration";
import { cloneFixture } from "../../src/core/dmx/fixtures";
import { createEmptyPatch, validatePatch } from "../../src/core/dmx/patch";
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

  test("accepte une lyre 16 bits et refuse un appareil fixe", () => {
    const par = TEMPLATES.find((entry) => entry.id === "par-rgbw-4ch");
    const lyre = TEMPLATES.find((entry) => entry.id === "lyre-spot-13ch");
    if (par === undefined || lyre === undefined) throw new Error("gabarit absent");
    expect(canCalibrateLive(instantiateTemplate(par, 1, "par"))).toBe(false);
    expect(canCalibrateLive(instantiateTemplate(lyre, 1, "lyre"))).toBe(true);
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

describe("points calibrés prioritaires sur la géométrie", () => {
  test("sans relevé, la valeur reste celle calculée par la géométrie", () => {
    const fixture = washFixture();
    const patch = patchWith(fixture);
    const expected = calibrationDmxForPoint(patch, fixture, "center");

    expect(calibratedOrExpectedDmx(patch, fixture, "center")).toEqual(expected);
    expect(calibrationCorrection(patch, fixture, 0)).toBeNull();
  });

  test("un relevé enregistré est renvoyé tel quel pour son point", () => {
    const fixture = washFixture();
    fixture.calibration = { center: { pan: 123, tilt: 45 } };
    const patch = patchWith(fixture);

    expect(calibratedOrExpectedDmx(patch, fixture, "center")).toEqual({
      pan: 123,
      tilt: 45,
    });
    expect(calibratedOrExpectedDmx(patch, fixture, "screen")).toEqual(
      calibrationDmxForPoint(patch, fixture, "screen"),
    );
  });

  test("le décalage du centre ne touche pas l'écran et inversement", () => {
    const fixture = washFixture();
    const patch = patchWith(fixture);
    const center = calibrationDmxForPoint(patch, fixture, "center");
    fixture.calibration = {
      center: { pan: center.pan + 10, tilt: center.tilt - 5 },
    };

    expect(calibrationCorrection(patch, fixture, 0)).toEqual({ pan: 10, tilt: -5 });
    // Un seul point calibré sert de repli partout tant que l'autre manque.
    expect(calibrationCorrection(patch, fixture, 1)).toEqual({ pan: 10, tilt: -5 });

    const screen = calibrationDmxForPoint(patch, fixture, "screen");
    fixture.calibration.screen = { pan: screen.pan - 7, tilt: screen.tilt + 3 };
    expect(calibrationCorrection(patch, fixture, 1)).toEqual({ pan: -7, tilt: 3 });
    expect(calibrationCorrection(patch, fixture, 0.5)).toEqual({
      pan: 1.5,
      tilt: -1,
    });
  });

  test("un pan sur un tour complet passe par le plus court chemin autour de 255", () => {
    const fixture = washFixture();
    const patch = patchWith(fixture);
    const centerAngle = calibrationAngles(patch, fixture, "center").panDeg;
    // Règle le zéro pour que le calcul géométrique produise l'octet 254.
    fixture.placement.orientation.panZeroDeg =
      centerAngle - (254 / 255) * fixture.placement.orientation.panRangeDeg;
    const expected = calibrationDmxForPoint(patch, fixture, "center");
    expect(expected.pan).toBe(254);
    fixture.calibration = { center: { pan: 2, tilt: expected.tilt } };

    expect(calibrationCorrection(patch, fixture, 0)).toEqual({ pan: 4, tilt: 0 });
    expect(applyAxisDelta(254, 3, true)).toBe(1);
    expect(applyAxisDelta(254, 3, false)).toBe(255);
  });

  test("le patch valide les points calibrés et refuse une valeur hors octet", () => {
    const valid = washFixture();
    valid.calibration = {
      center: { pan: 12, tilt: 34 },
      screen: { pan: 56, tilt: 78 },
    };
    expect(validatePatch(patchWith(valid)).ok).toBe(true);

    const invalid = washFixture("wash-2");
    invalid.placement.position = { x: -5, y: 0, z: 0 };
    invalid.calibration = { center: { pan: 300, tilt: 20 } };
    const result = validatePatch(patchWith(valid, invalid));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((error) => error.includes("calibration.center.pan"))).toBe(true);
    }
  });

  test("cloneFixture copie les points calibrés sans les partager", () => {
    const source = washFixture();
    source.calibration = { center: { pan: 11, tilt: 22 }, screen: { pan: 33, tilt: 44 } };
    const clone = cloneFixture(source, 20, "copie", "Copie");
    if (clone.calibration?.center === undefined || source.calibration?.center === undefined) {
      throw new Error("point centre absent");
    }

    clone.calibration.center.pan = 99;
    expect(source.calibration.center.pan).toBe(11);
    expect(clone.calibration.screen).toEqual({ pan: 33, tilt: 44 });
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


describe("calibrage 16 bits et trame de test", () => {
  function lyreFixture(): Fixture {
    const template = TEMPLATES.find((entry) => entry.id === "lyre-spot-13ch")!;
    const fixture = instantiateTemplate(template, 1, "lyre");
    fixture.placement = {
      position: { x: -4, y: 3, z: 0 },
      mount: "pont",
      orientation: {
        panZeroDeg: -90,
        tiltZeroDeg: -30,
        panRangeDeg: 540,
        tiltRangeDeg: 180,
      },
      invert: { pan: false, tilt: false },
    };
    return fixture;
  }

  test("les valeurs DMX attendues d'une lyre incluent les octets fins", () => {
    const lyre = lyreFixture();
    const patch = patchWith(lyre);
    const dmx = calibrationDmxForPoint(patch, lyre, "center");

    expect(dmx.panFine).toBeDefined();
    expect(dmx.tiltFine).toBeDefined();
    expect(calibratedOrExpectedDmx(patch, lyre, "center")).toEqual(dmx);
  });

  test("le calibrage multi-points retrouve le zéro avec des relevés 16 bits", () => {
    const reference = lyreFixture();
    const targets = [
      { x: 0, y: 1.5, z: 0 },
      { x: 2, y: 1.5, z: 2 },
      { x: -2, y: 2.5, z: -2 },
    ];
    const samples = targets.map((target, index) => {
      const pan = calibrationDmxForTarget(reference, target);
      return {
        id: `s${index}`,
        pointId: `p${index}`,
        label: `P${index}`,
        target,
        pan: pan.pan,
        panFine: pan.panFine,
        tilt: pan.tilt,
        tiltFine: pan.tiltFine,
        enabled: true,
      };
    });
    const wrong = lyreFixture();
    wrong.placement.orientation = { ...wrong.placement.orientation, panZeroDeg: 20, tiltZeroDeg: -10 };

    const solution = solveMultiCalibration(wrong, samples);

    expect(Math.abs(solution.orientation.panZeroDeg - -90)).toBeLessThan(1);
    expect(Math.abs(solution.orientation.tiltZeroDeg - -30)).toBeLessThan(1);
    expect(solution.rmsDeg).toBeLessThan(1);
    expect(calibrationAnglesForTarget(reference, targets[0]!)).toBeDefined();
  });

  test("la trame de test n'allume que l'appareil et respecte min, max et invert", () => {
    const fixture = washFixture();
    const dimmer = fixture.channels.find((channel) => channel.fn === "dimmer")!;
    dimmer.min = 20;
    dimmer.max = 200;
    dimmer.invert = true;
    const rouge = fixture.channels.find((channel) => channel.fn === "rouge")!;
    rouge.min = 10;
    rouge.max = 180;

    const frame = calibrationFrameFor(fixture, 12, 34, 56, 78);

    expect(frame[dimmer.address - 1]).toBe(255 - 200);
    expect(frame[rouge.address - 1]).toBe(180);
    expect(frame[fixture.channels[0]!.address - 1]).toBe(12);
    expect(frame[fixture.channels[1]!.address - 1]).toBe(34);
    expect(frame.reduce((total, value) => total + value, 0)).toBeLessThan(255 * 8);
  });

  test("la trame de test écrit les canaux fins quand ils existent", () => {
    const lyre = lyreFixture();
    const panFine = lyre.channels.find((channel) => channel.fn === "pan-fin")!;
    const tiltFine = lyre.channels.find((channel) => channel.fn === "tilt-fin")!;

    const frame = calibrationFrameFor(lyre, 10, 20, 30, 40);

    expect(frame[panFine.address - 1]).toBe(30);
    expect(frame[tiltFine.address - 1]).toBe(40);
  });
});


describe("relevé enregistré réutilisable", () => {
  test("retrouve le relevé actif d'un point et ses valeurs DMX exactes", () => {
    const fixture = washFixture();
    fixture.calibrationSamples = [
      {
        id: "s1",
        pointId: "auto-zone-centre",
        label: "Zone centre",
        target: { x: 0, y: 1.5, z: 0 },
        pan: 123,
        tilt: 45,
        enabled: true,
      },
      {
        id: "s2",
        pointId: "auto-ecran-centre",
        label: "Écran centre",
        target: { x: 0, y: 2, z: -3.98 },
        pan: 200,
        tilt: 70,
        enabled: false,
      },
    ];

    const sample = recordedSampleForPoint(fixture, "auto-zone-centre");
    expect(sample).not.toBeNull();
    expect(calibrationDmxForSample(sample!)).toEqual({ pan: 123, tilt: 45 });
    expect(recordedSampleForPoint(fixture, "auto-ecran-centre")).toBeNull();
    expect(recordedSampleForPoint(fixture, "absent")).toBeNull();
  });

  test("conserve les octets fins dans les valeurs d'un relevé", () => {
    const dmx = calibrationDmxForSample({
      id: "s",
      pointId: "p",
      label: "P",
      target: { x: 0, y: 1, z: 0 },
      pan: 10,
      panFine: 20,
      tilt: 30,
      tiltFine: 40,
      enabled: true,
    });
    expect(dmx).toEqual({ pan: 10, panFine: 20, tilt: 30, tiltFine: 40 });
  });
});
