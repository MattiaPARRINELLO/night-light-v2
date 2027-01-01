/**
 * Tests du calibrage en direct unique des têtes mobiles.
 *
 * Un relevé DMX enregistre la position qui touche réellement un point de visée.
 * Les relevés sont moyennés pour recalculer le zéro pan/tilt de la tête et
 * chaque relevé garde sa position exacte pour pouvoir y renvoyer la tête.
 */

import { describe, expect, test } from "bun:test";

import {
  calibrationAnglesForTarget,
  calibrationDmxForSample,
  calibrationDmxForTarget,
  calibrationFrameFor,
  canCalibrateLive,
  defaultForwardDeg,
  isCalibrationCoherent,
  mechanicalReferenceDmx,
  recordedSampleForPoint,
  solveMechanicalCalibration,
  solveMultiCalibration,
} from "../../src/core/dmx/calibration";
import { cloneFixture } from "../../src/core/dmx/fixtures";
import {
  createEmptyPatch,
  PATCH_VERSION,
  parsePatch,
  validatePatch,
} from "../../src/core/dmx/patch";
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

function lyreFixture(): Fixture {
  const template = TEMPLATES.find((entry) => entry.id === "lyre-spot-13ch")!;
  const fixture = instantiateTemplate(template, 1, "lyre");
  fixture.placement = {
    position: { x: -4, y: 3, z: 0 },
    mount: "pont",
    orientation: {
      panZeroDeg: -90,
      tiltZeroDeg: -30,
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
    panFine: dmx.panFine,
    tilt: dmx.tilt,
    tiltFine: dmx.tiltFine,
    enabled: true,
  };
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

describe("calibrage multi-points", () => {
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

describe("plage de tilt centrée dans le calibrage", () => {
  test("le tilt au zéro tombe au milieu du canal et le bas reste atteignable", () => {
    const fixture = washFixture();
    const center = calibrationDmxForTarget(fixture, { x: 0, y: 1.5, z: 0 });
    const low = calibrationDmxForTarget(fixture, { x: 0, y: 0.7, z: 0 });

    expect(center.tilt).toBeGreaterThanOrEqual(127);
    expect(center.tilt).toBeLessThanOrEqual(128);
    expect(low.tilt).toBeLessThan(center.tilt);
  });
});

describe("calibrage 16 bits et trame de test", () => {
  test("les valeurs DMX attendues d'une lyre incluent les octets fins", () => {
    const lyre = lyreFixture();
    const dmx = calibrationDmxForTarget(lyre, zoneCenterPoint(createEmptyPatch().zone));

    expect(dmx.panFine).toBeDefined();
    expect(dmx.tiltFine).toBeDefined();
  });

  test("le calibrage multi-points retrouve le zéro avec des relevés 16 bits", () => {
    const reference = lyreFixture();
    const targets = [
      { x: 0, y: 1.5, z: 0 },
      { x: 2, y: 1.5, z: 2 },
      { x: -2, y: 2.5, z: -2 },
    ];
    const samples = targets.map((target, index) => sample(reference, `P${index}`, target));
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

  test("le patch valide les relevés et refuse une valeur hors octet", () => {
    const valid = washFixture();
    valid.calibrationSamples = [
      {
        id: "s1",
        pointId: "auto-zone-centre",
        label: "Zone centre",
        target: { x: 0, y: 1.5, z: 0 },
        pan: 12,
        tilt: 34,
        enabled: true,
      },
    ];
    expect(validatePatch(patchWith(valid)).ok).toBe(true);

    const invalid = washFixture("wash-2");
    invalid.calibrationSamples = [
      {
        id: "s2",
        pointId: null,
        label: "Invalide",
        target: { x: 0, y: 1.5, z: 0 },
        pan: 300,
        tilt: 20,
        enabled: true,
      },
    ];
    const result = validatePatch(patchWith(invalid));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((error) => error.includes("pan entre 0 et 255"))).toBe(true);
    }
  });

  test("cloneFixture copie les relevés sans les partager", () => {
    const source = washFixture();
    source.calibrationSamples = [
      {
        id: "s1",
        pointId: "auto-zone-centre",
        label: "Zone centre",
        target: { x: 0, y: 1.5, z: 0 },
        pan: 11,
        tilt: 22,
        enabled: true,
      },
    ];
    const clone = cloneFixture(source, 20, "copie", "Copie");
    clone.calibrationSamples![0]!.pan = 99;
    clone.calibrationSamples![0]!.target.x = 5;

    expect(source.calibrationSamples![0]!.pan).toBe(11);
    expect(source.calibrationSamples![0]!.target.x).toBe(0);
  });
});


describe("migration des orientations de tilt vers la plage centrée", () => {
  function legacyPatch(fixture: Fixture): Record<string, unknown> {
    return {
      ...createEmptyPatch(),
      version: 5,
      fixtures: [fixture],
    };
  }

  test("un relevé v5 au centre (tilt 0) garde son octet et la même direction physique", () => {
    const fixture = washFixture();
    fixture.calibrationSamples = [
      {
        id: "centre",
        pointId: "auto-zone-centre",
        label: "Zone centre",
        target: { x: 0, y: 1.5, z: 0 },
        pan: 0,
        tilt: 0,
        enabled: true,
      },
    ];
    const parsed = parsePatch(JSON.stringify(legacyPatch(fixture)));

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.patch.version).toBe(PATCH_VERSION);
    const migrated = parsed.patch.fixtures[0]!;
    const sample = migrated.calibrationSamples![0]!;
    expect(sample.enabled).toBe(true);
    expect(sample.tilt).toBe(0);
    expect(migrated.placement.orientation.tiltZeroDeg).toBeCloseTo(106.7, 5);
    expect(calibrationDmxForSample(sample)).toEqual({ pan: 0, tilt: 0 });
    const targetDmx = calibrationDmxForTarget(migrated, { x: 0, y: 1.5, z: 0 });
    expect(Math.abs(sample.tilt - targetDmx.tilt)).toBeLessThanOrEqual(1);
    const solution = solveMultiCalibration(migrated, [sample]);
    expect(Math.abs(solution.orientation.tiltZeroDeg - 106.7)).toBeLessThan(1);
    expect(solution.rmsDeg).toBeLessThan(1);
  });

  test("respecte l'inversion de placement et min, max, inversion du canal tilt", () => {
    const fixture = washFixture();
    fixture.placement.invert.tilt = true;
    const tilt = fixture.channels.find((channel) => channel.fn === "tilt")!;
    tilt.min = 20;
    tilt.max = 200;
    tilt.invert = true;
    fixture.calibrationSamples = [
      {
        id: "centre",
        pointId: "auto-zone-centre",
        label: "Zone centre",
        target: { x: 0, y: 1.5, z: 0 },
        pan: 0,
        tilt: 55,
        enabled: true,
      },
    ];
    const parsed = parsePatch(JSON.stringify(legacyPatch(fixture)));

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const migrated = parsed.patch.fixtures[0]!;
    const sample = migrated.calibrationSamples![0]!;
    expect(sample.enabled).toBe(true);
    expect(sample.tilt).toBe(55);
    expect(
      Math.abs(
        sample.tilt - calibrationDmxForTarget(migrated, { x: 0, y: 1.5, z: 0 }).tilt,
      ),
    ).toBeLessThanOrEqual(1);
    const solution = solveMultiCalibration(migrated, [sample]);
    expect(Math.abs(solution.orientation.tiltZeroDeg - 106.7)).toBeLessThan(1);
  });

  test("migre aussi un relevé 16 bits", () => {
    const fixture = lyreFixture();
    const target = { x: 0, y: 1.5, z: 0 };
    fixture.placement.orientation.tiltZeroDeg = calibrationAnglesForTarget(
      fixture,
      target,
    ).tiltDeg;
    fixture.calibrationSamples = [
      {
        id: "lyre-centre",
        pointId: "auto-zone-centre",
        label: "Zone centre",
        target,
        pan: 85,
        tilt: 0,
        tiltFine: 0,
        enabled: true,
      },
    ];
    const parsed = parsePatch(JSON.stringify(legacyPatch(fixture)));

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const migrated = parsed.patch.fixtures[0]!;
    const sample = migrated.calibrationSamples![0]!;
    expect(sample.enabled).toBe(true);
    expect(sample.tilt).toBe(0);
    expect(sample.tiltFine).toBe(0);
    const targetDmx = calibrationDmxForTarget(migrated, target);
    expect(Math.abs(sample.tilt - targetDmx.tilt)).toBeLessThanOrEqual(1);
    const solution = solveMultiCalibration(migrated, [sample]);
    expect(
      Math.abs(
        solution.orientation.tiltZeroDeg - migrated.placement.orientation.tiltZeroDeg,
      ),
    ).toBeLessThan(1);
    expect(solution.rmsDeg).toBeLessThan(1);
  });

  test("conserve un relevé legacy hors du demi-tour sans le désactiver", () => {
    const fixture = washFixture();
    fixture.calibrationSamples = [
      {
        id: "legacy",
        pointId: "auto-zone-centre",
        label: "Legacy",
        target: { x: 0, y: 1.5, z: 0 },
        pan: 0,
        tilt: 200,
        enabled: true,
      },
    ];
    const parsed = parsePatch(JSON.stringify(legacyPatch(fixture)));

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const migrated = parsed.patch.fixtures[0]!;
    const sample = migrated.calibrationSamples![0]!;
    expect(sample.enabled).toBe(true);
    expect(sample.tilt).toBe(200);
    expect(calibrationDmxForSample(sample)).toEqual({ pan: 0, tilt: 200 });
    expect(migrated.placement.orientation.tiltZeroDeg).toBeCloseTo(106.7, 5);
    expect(recordedSampleForPoint(migrated, "auto-zone-centre")).not.toBeNull();
  });
});

describe("cohérence des relevés", () => {
  test("accepte des relevés géométriquement cohérents", () => {
    const reference = washFixture();
    const samples = [
      sample(reference, "centre", { x: 0, y: 1.5, z: 0 }),
      sample(reference, "avant", { x: 0, y: 1.5, z: 2.5 }),
      sample(reference, "gauche", { x: -2, y: 1.5, z: 0 }),
    ];
    const solution = solveMultiCalibration(washFixture(), samples);
    expect(isCalibrationCoherent(solution)).toBe(true);
  });

  test("refuse des relevés contradictoires", () => {
    const reference = washFixture();
    const samples = [
      sample(reference, "centre", { x: 0, y: 1.5, z: 0 }),
      sample(reference, "avant", { x: 0, y: 1.5, z: 2.5 }),
    ];
    samples[1]!.pan = (samples[1]!.pan + 35) % 256;
    const solution = solveMultiCalibration(washFixture(), samples);
    expect(solution.rmsDeg).toBeGreaterThan(8);
    expect(isCalibrationCoherent(solution)).toBe(false);
  });
});

describe("calibrage mécanique indépendant de la salle", () => {
  test("retrouve le zéro pan et tilt depuis un repère horizontal", () => {
    const reference = washFixture();
    const forwardDeg = defaultForwardDeg(reference);
    const dmx = mechanicalReferenceDmx(reference, forwardDeg);
    const reading = {
      forwardDeg,
      pan: dmx.pan,
      ...(dmx.panFine !== undefined ? { panFine: dmx.panFine } : {}),
      tilt: dmx.tilt,
      ...(dmx.tiltFine !== undefined ? { tiltFine: dmx.tiltFine } : {}),
    };
    const wrong = washFixture();
    wrong.placement.orientation = {
      ...wrong.placement.orientation,
      panZeroDeg: 20,
      tiltZeroDeg: -10,
    };

    const orientation = solveMechanicalCalibration(wrong, reading);

    expect(Math.abs(orientation.panZeroDeg - -90)).toBeLessThan(1);
    expect(Math.abs(orientation.tiltZeroDeg - 16.7)).toBeLessThan(1);
  });

  test("retrouve le zéro d'une lyre 16 bits", () => {
    const reference = lyreFixture();
    const forwardDeg = defaultForwardDeg(reference);
    const dmx = mechanicalReferenceDmx(reference, forwardDeg);
    const wrong = lyreFixture();
    wrong.placement.orientation = {
      ...wrong.placement.orientation,
      panZeroDeg: 20,
      tiltZeroDeg: -10,
    };

    const orientation = solveMechanicalCalibration(wrong, {
      forwardDeg,
      pan: dmx.pan,
      panFine: dmx.panFine,
      tilt: dmx.tilt,
      tiltFine: dmx.tiltFine,
    });

    expect(Math.abs(orientation.panZeroDeg - -90)).toBeLessThan(1);
    expect(Math.abs(orientation.tiltZeroDeg - -30)).toBeLessThan(1);
  });

  test("la direction de référence ne dépend pas des dimensions de la salle", () => {
    const fixture = washFixture();
    fixture.placement.position = { x: 2, y: 0, z: 0 };
    const expected = defaultForwardDeg(fixture);
    const rooms = [
      { width: 10, depth: 8, height: 4, trussHeight: 3.5 },
      { width: 20, depth: 15, height: 8, trussHeight: 7 },
    ];

    for (const room of rooms) {
      const patch: Patch = { ...createEmptyPatch(), room };
      const solution = validatePatch({
        ...patch,
        fixtures: [{ ...fixture, mechanicalCalibration: { forwardDeg: expected, pan: 128, tilt: 128 } }],
      });
      expect(solution.ok).toBe(true);
      if (!solution.ok) continue;
      expect(defaultForwardDeg(solution.patch.fixtures[0]!)).toBe(expected);
      expect(solution.patch.fixtures[0]!.mechanicalCalibration?.forwardDeg).toBe(expected);
    }
  });

  test("le patch refait le zéro depuis le calibrage mécanique sauvegardé", () => {
    const fixture = washFixture();
    const forwardDeg = defaultForwardDeg(fixture);
    const dmx = mechanicalReferenceDmx(fixture, forwardDeg);
    const saved = {
      ...fixture,
      mechanicalCalibration: {
        forwardDeg,
        pan: dmx.pan,
        tilt: dmx.tilt,
      },
    };
    const result = parsePatch(
      JSON.stringify({ ...patchWith(saved), version: PATCH_VERSION }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const restored = result.patch.fixtures[0]!;
    expect(restored.mechanicalCalibration?.forwardDeg).toBe(forwardDeg);
    const orientation = solveMechanicalCalibration(restored, restored.mechanicalCalibration!);
    expect(Math.abs(orientation.panZeroDeg - -90)).toBeLessThan(1);
    expect(Math.abs(orientation.tiltZeroDeg - 16.7)).toBeLessThan(1);
  });
});
