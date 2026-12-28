/**
 * Tests de la géométrie des faisceaux DMX (issue #151).
 *
 * Le modèle est pur : on vérifie l'ouverture, l'arrêt sur les parois, les axes
 * 16 bits, le strobe et le gobo sans toile ni matériel.
 */

import { describe, expect, test } from "bun:test";

import {
  MAX_OPENING_DEG,
  MIN_OPENING_DEG,
  beamDirection,
  beamGeometry,
  beamIntensity,
  goboPattern,
  openingAngleDeg,
  strobeFrequencyHz,
  strobeGate,
} from "../../src/core/dmx/beam";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import type { Fixture, Patch } from "../../src/core/dmx/types";

function fixtureWith(overrides: Partial<Fixture> = {}): Fixture {
  return {
    id: "lyre",
    name: "Lyre",
    category: "lyre",
    channels: [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
      { address: 3, fn: "dimmer" },
      { address: 4, fn: "zoom" },
      { address: 5, fn: "strobe" },
      { address: 6, fn: "gobo" },
    ],
    placement: {
      position: { x: 0, y: 3, z: 0 },
      orientation: { panZeroDeg: 0, tiltZeroDeg: 90, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
    ...overrides,
  };
}

function patchWith(fixture: Fixture): Patch {
  const patch = createEmptyPatch();
  patch.fixtures.push(fixture);
  return patch;
}

function universe(values: Record<number, number> = {}): Uint8Array {
  const bytes = new Uint8Array(512);
  for (const [address, value] of Object.entries(values)) {
    bytes[Number(address) - 1] = value;
  }
  return bytes;
}

describe("ouverture", () => {
  test("le zoom ouvre le faisceau du plus serré au plus large", () => {
    const fixture = fixtureWith();

    const narrow = openingAngleDeg(fixture, universe({ 4: 0 }));
    const wide = openingAngleDeg(fixture, universe({ 4: 255 }));

    expect(narrow).toBe(MIN_OPENING_DEG);
    expect(wide).toBe(MAX_OPENING_DEG);
  });

  test("sans canal zoom, la catégorie donne une ouverture plausible", () => {
    const fixture = fixtureWith({ category: "wash-fixe" });
    fixture.channels = fixture.channels.filter((channel) => channel.fn !== "zoom");

    expect(openingAngleDeg(fixture, universe({ 4: 255 }))).toBe(40);
  });
});

describe("direction", () => {
  test("un appareil fixe vise le centre de la zone utile", () => {
    const patch = patchWith(fixtureWith());
    const fixed = fixtureWith({
      placement: {
        position: { x: 0, y: 3, z: -4 },
        orientation: { panZeroDeg: 0, tiltZeroDeg: 90, panRangeDeg: 180, tiltRangeDeg: 180 },
        invert: { pan: false, tilt: false },
      },
    });
    fixed.channels = fixed.channels.filter(
      (channel) => channel.fn !== "pan" && channel.fn !== "tilt",
    );

    const direction = beamDirection(fixed, patch, universe());

    // Vers le centre (z = 0) depuis l'arrière : la composante z est positive.
    expect(direction.z).toBeGreaterThan(0);
    expect(direction.y).toBeLessThan(0);
  });

  test("le canal fin déplace l'axe sous le pas du gros canal", () => {
    const patch = patchWith(fixtureWith());
    const fine = fixtureWith();
    fine.channels = [
      ...fine.channels,
      { address: 7, fn: "pan-fin" },
      { address: 8, fn: "tilt-fin" },
    ];

    const coarseOnly = beamDirection(fine, patch, universe({ 1: 0, 2: 64, 7: 0, 8: 0 }));
    const withFine = beamDirection(fine, patch, universe({ 1: 0, 2: 64, 7: 128, 8: 0 }));

    expect(withFine.x).toBeGreaterThan(coarseOnly.x);
  });
});

describe("géométrie", () => {
  test("un faisceau vers le sol s'arrête à la hauteur de l'appareil", () => {
    const patch = patchWith(fixtureWith());
    const down = fixtureWith({
      placement: {
        position: { x: 0, y: 3, z: 0 },
        orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
        invert: { pan: false, tilt: false },
      },
    });

    const geometry = beamGeometry(down, patch, universe());

    expect(geometry).not.toBeNull();
    expect(geometry?.length).toBeCloseTo(3, 6);
    expect(geometry?.impact.y).toBeCloseTo(0, 6);
  });

  test("un faisceau rasant s'arrête sur le mur qu'il touche", () => {
    const patchWall = patchWith(fixtureWith());
    patchWall.room = { width: 10, depth: 8, height: 4, trussHeight: 3.5 };    const flat = fixtureWith({
      placement: {
        position: { x: 0, y: 2, z: -3 },
        orientation: { panZeroDeg: 0, tiltZeroDeg: 90, panRangeDeg: 360, tiltRangeDeg: 180 },
        invert: { pan: false, tilt: false },
      },
    });

    const geometry = beamGeometry(flat, patchWall, universe());

    expect(geometry).not.toBeNull();
    // Depuis z = -3 vers +z, le mur avant est à z = 4 : 7 m de course.
    expect(geometry?.length).toBeCloseTo(7, 6);
    expect(geometry?.impact.z).toBeCloseTo(4, 6);
  });

  test("une tête sur une paroi qui vise vers l'extérieur n'émet pas hors salle", () => {
    const patch = patchWith(fixtureWith());
    const wall = fixtureWith({
      placement: {
        position: { x: 5, y: 2, z: 0 },
        orientation: {
          panZeroDeg: 90,
          tiltZeroDeg: 90,
          panRangeDeg: 360,
          tiltRangeDeg: 180,
        },
        invert: { pan: false, tilt: false },
      },
    });

    expect(beamGeometry(wall, patch, universe())).toBeNull();
  });

  test("l'impact porte un bord de cône de la taille de l'ouverture", () => {
    const patch = patchWith(fixtureWith());
    const down = fixtureWith({
      placement: {
        position: { x: 0, y: 3, z: 0 },
        orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
        invert: { pan: false, tilt: false },
      },
    });

    const geometry = beamGeometry(down, patch, universe({ 4: 255 }));
    expect(geometry).not.toBeNull();
    if (geometry === null) return;

    const expected = Math.tan((geometry.halfAngleRad ?? 0)) * geometry.length;
    expect(expected).toBeGreaterThan(0);
    for (const point of geometry.rim) {
      const radius = Math.hypot(point.x - geometry.impact.x, point.z - geometry.impact.z);
      expect(radius).toBeCloseTo(expected, 5);
    }
  });
});

describe("interpolation", () => {
  test("le mélange place l'axe entre les deux trames", () => {
    const patch = patchWith(fixtureWith());
    const fixture = fixtureWith();
    const previous = universe({ 1: 0, 2: 64 });
    const current = universe({ 1: 14, 2: 64 });

    const full = beamDirection(fixture, patch, current);
    const mid = beamDirection(fixture, patch, current, { previous, mix: 0.5 });

    expect(mid.x).toBeGreaterThan(0);
    expect(mid.x).toBeLessThan(full.x);
    // La projection du pan n'est pas linéaire, mais le point médian doit rester
    // à mi-chemin des deux directions.
    expect(mid.x / full.x).toBeCloseTo(0.5, 1);
  });

  test("une course de 540 interpole la vraie course du moteur", () => {
    const fixture = fixtureWith({
      placement: {
        position: { x: 0, y: 3, z: 0 },
        orientation: { panZeroDeg: 0, tiltZeroDeg: 90, panRangeDeg: 540, tiltRangeDeg: 180 },
        invert: { pan: false, tilt: false },
      },
    });
    const patch = patchWith(fixture);
    // 165/255 de 540° valent environ 349°, puis le moteur est commandé à 0°.
    const previous = universe({ 1: 165, 2: 0 });
    const current = universe({ 1: 0, 2: 0 });

    const mid = beamDirection(fixture, patch, current, { previous, mix: 0.5 });

    // La coordonnée moteur passe par ~175°, derrière la lyre, et non par 350°.
    expect(mid.z).toBeLessThan(-0.5);
    expect(Math.abs(mid.x)).toBeLessThan(0.3);
  });

  test("un franchissement du zéro ne fait pas le tour à l'envers", () => {
    const patch = patchWith(fixtureWith());
    const fixture = fixtureWith();
    const previous = universe({ 1: 254, 2: 64 });
    const current = universe({ 1: 2, 2: 64 });

    const mid = beamDirection(fixture, patch, current, { previous, mix: 0.5 });

    // 358,6° puis 2,8° : le plus court chemin passe par 0°, pas par 180°.
    expect(mid.x).toBeGreaterThan(0);
    expect(mid.x).toBeLessThan(0.05);
  });
});

describe("strobe", () => {  test("sans canal actif, le shutter reste ouvert", () => {
    expect(strobeGate(fixtureWith(), universe({ 5: 0 }), 0.123)).toBe(1);
  });

  test("une fréquence pleine donne un shutter qui clignote", () => {
    const fixture = fixtureWith();
    const bytes = universe({ 5: 255 });
    const frequency = strobeFrequencyHz(fixture, bytes);

    expect(frequency).toBeGreaterThan(0);
    // Les deux premiers demi-cycles sont ouverts puis fermés.
    expect(strobeGate(fixture, bytes, 0)).toBe(1);
    expect(strobeGate(fixture, bytes, 0.5 / frequency)).toBe(0);
  });

  test("un canal supérieur à zéro accélère avec la valeur", () => {
    const fixture = fixtureWith();

    const slow = strobeFrequencyHz(fixture, universe({ 5: 64 }));
    const fast = strobeFrequencyHz(fixture, universe({ 5: 192 }));

    expect(fast).toBeGreaterThan(slow);
  });
});

describe("intensité d'émission", () => {
  test("le master dimmer porte l'intensité quand il existe", () => {
    const fixture = fixtureWith();

    expect(beamIntensity(fixture, universe({ 3: 0 }))).toBe(0);
    expect(beamIntensity(fixture, universe({ 3: 128 }))).toBeCloseTo(128 / 255, 5);
  });

  test("sans dimmer, la couleur est déjà le niveau final", () => {
    const fixture = fixtureWith({
      channels: [
        { address: 1, fn: "rouge" },
        { address: 2, fn: "vert" },
        { address: 3, fn: "bleu" },
        { address: 4, fn: "blanc" },
      ],
    });

    // Un rouge partiel émet à pleine intensité de faisceau : c'est la couleur
    // qui porte le niveau, la multiplier ici le compterait deux fois.
    expect(beamIntensity(fixture, universe({ 1: 40 }))).toBe(1);
    expect(beamIntensity(fixture, universe({ 1: 128 }))).toBe(1);
    expect(beamIntensity(fixture, universe({ 4: 255 }))).toBe(1);
  });

  test("un appareil sans composante allumée n'émet rien", () => {
    const fixture = fixtureWith({
      channels: [{ address: 1, fn: "rouge" }],
    });

    expect(beamIntensity(fixture, universe({ 1: 0 }))).toBe(0);
  });

  test("un appareil sans aucun canal lumineux renvoie null", () => {
    const fixture = fixtureWith({
      channels: [{ address: 1, fn: "zoom" }],
    });

    expect(beamIntensity(fixture, universe({ 1: 255 }))).toBeNull();
  });
});

describe("gobo", () => {
  test("la roue reste ouverte sur les valeurs basses", () => {
    expect(goboPattern(fixtureWith(), universe({ 6: 0 }))).toBeNull();
    expect(goboPattern(fixtureWith(), universe({ 6: 12 }))).toBeNull();
  });

  test("un cran de roue donne un motif stable", () => {
    const first = goboPattern(fixtureWith(), universe({ 6: 60 }));
    const second = goboPattern(fixtureWith(), universe({ 6: 60 }));
    const other = goboPattern(fixtureWith(), universe({ 6: 140 }));

    expect(first).not.toBeNull();
    expect(first).toEqual(second);
    expect(other?.index).not.toBe(first?.index);
  });
});
