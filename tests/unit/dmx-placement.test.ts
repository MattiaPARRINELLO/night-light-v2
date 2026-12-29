/**
 * Tests du placement DMX (#150) : valeurs de départ, bornage, accrochage et
 * visée. Aucun DOM ni matériel : le module est une fonction pure de la salle.
 */

import { describe, expect, test } from "bun:test";

import {
  DEFAULT_PAN_RANGE_DEG,
  DEFAULT_TILT_RANGE_DEG,
  GRID_STEP_M,
  clampToRoom,
  defaultPlacement,
  defaultTrussHeight,
  moveOnPlane,
  orientationTowards,
  snapPosition,
} from "../../src/core/dmx/placement";
import type { FixtureCategory, Room } from "../../src/core/dmx/types";

const ROOM: Room = { width: 10, depth: 8, height: 4, trussHeight: 3.5 };

describe("defaultTrussHeight", () => {
  test("se place un demi-mètre sous le plafond", () => {
    expect(defaultTrussHeight(ROOM)).toBe(3.5);
  });

  test("ne descend jamais sous zéro", () => {
    expect(defaultTrussHeight({ height: 0.2 })).toBe(0);
  });

  test("retombe sur une hauteur saine si la salle est invalide", () => {
    expect(defaultTrussHeight({ height: Number.NaN })).toBe(3.5);
  });
});

describe("defaultPlacement", () => {
  test("pose les appareils fixes au sol côté public", () => {
    const placement = defaultPlacement("wash-fixe", ROOM);

    expect(placement.position).toEqual({ x: -2.5, y: 0, z: 2 });
    expect(placement.mount).toBe("sol");
  });

  test("accroche les appareils mobiles au pont à l'arrière", () => {
    const mobile = defaultPlacement("lyre", ROOM);
    const wash = defaultPlacement("wash-mobile", ROOM);

    expect(mobile.position).toEqual({ x: 0, y: 3.5, z: -2 });
    expect(wash.position).toEqual(mobile.position);
    expect(mobile.mount).toBe("pont");
  });

  test("fixe le strobe au mur du fond et la barre au sol", () => {
    expect(defaultPlacement("strobe", ROOM).position).toEqual({ x: 0, y: 2, z: -4 });
    expect(defaultPlacement("strobe", ROOM).mount).toBe("mur");
    expect(defaultPlacement("barre", ROOM).position).toEqual({ x: 0, y: 0, z: -2 });
  });

  test("vise déjà le centre de la salle", () => {
    const lyre = defaultPlacement("lyre", ROOM);

    expect(lyre.orientation.panZeroDeg).toBe(0);
    expect(lyre.orientation.tiltZeroDeg).toBeLessThan(0);
    expect(DEFAULT_PAN_RANGE_DEG).toBe(360);
    expect(lyre.orientation.panRangeDeg).toBe(DEFAULT_PAN_RANGE_DEG);
    expect(lyre.orientation.tiltRangeDeg).toBe(DEFAULT_TILT_RANGE_DEG);
    expect(lyre.invert).toEqual({ pan: false, tilt: false });
  });

  test("reste dans la salle pour chaque catégorie et une salle étroite", () => {
    const small: Room = { width: 2, depth: 2, height: 1.5, trussHeight: 1 };
    const categories: FixtureCategory[] = [
      "wash-fixe",
      "wash-mobile",
      "lyre",
      "strobe",
      "barre",
    ];

    for (const category of categories) {
      const { position } = defaultPlacement(category, small);
      expect(Math.abs(position.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(position.z)).toBeLessThanOrEqual(1);
      expect(position.y).toBeGreaterThanOrEqual(0);
      expect(position.y).toBeLessThanOrEqual(1.5);
    }
  });

  test("ne modifie pas la salle reçue", () => {
    const room: Room = { ...ROOM };
    const snapshot = { ...room };

    defaultPlacement("lyre", room);

    expect(room).toEqual(snapshot);
  });
});

describe("clampToRoom", () => {
  test("ramène un point hors des murs et du plafond", () => {
    expect(clampToRoom({ x: 12, y: 9, z: -20 }, ROOM)).toEqual({ x: 5, y: 4, z: -4 });
    expect(clampToRoom({ x: -12, y: -3, z: 20 }, ROOM)).toEqual({ x: -5, y: 0, z: 4 });
  });

  test("remplace une coordonnée non finie par zéro", () => {
    expect(clampToRoom({ x: Number.NaN, y: Infinity, z: 1 }, ROOM)).toEqual({
      x: 0,
      y: 0,
      z: 1,
    });
  });
});

describe("snapPosition", () => {
  test("accroche les murs, le sol et le pont", () => {
    expect(snapPosition({ x: -4.9, y: 0.1, z: 3.9 }, ROOM, { trussHeightM: 3.5 })).toEqual({
      x: -5,
      y: 0,
      z: 4,
    });
    expect(snapPosition({ x: 0, y: 3.4, z: 0 }, ROOM, { trussHeightM: 3.5 })).toEqual({
      x: 0,
      y: 3.5,
      z: 0,
    });
  });

  test("arrondit le reste à la grille", () => {
    expect(GRID_STEP_M).toBe(0.5);
    expect(snapPosition({ x: 1.24, y: 1.24, z: -1.26 }, ROOM)).toEqual({
      x: 1,
      y: 1,
      z: -1.5,
    });
  });

  test("borne avant d'arrondir", () => {
    expect(snapPosition({ x: 100, y: 100, z: 100 }, ROOM)).toEqual({ x: 5, y: 4, z: 4 });
  });

  test("ne renvoie jamais -0", () => {
    const snapped = snapPosition({ x: -0.1, y: -0.1, z: -0.1 }, ROOM);

    expect(Object.is(snapped.x, -0)).toBe(false);
    expect(Object.is(snapped.y, -0)).toBe(false);
    expect(Object.is(snapped.z, -0)).toBe(false);
  });

  test("un pas de grille nul désactive l'arrondi horizontal", () => {
    expect(snapPosition({ x: 1.24, y: 1, z: 1.24 }, ROOM, { gridStepM: 0 })).toEqual({
      x: 1.24,
      y: 1,
      z: 1.24,
    });
  });
});

describe("orientationTowards", () => {
  test("place le zéro mécanique sur la cible", () => {
    const orientation = orientationTowards({ x: 0, y: 3, z: -2 }, { x: 0, y: 1, z: 0 });

    expect(orientation.panZeroDeg).toBe(0);
    expect(orientation.tiltZeroDeg).toBeLessThan(0);
  });

  test("conserve les amplitudes fournies", () => {
    const orientation = orientationTowards({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 1 }, 270, 90);

    expect(orientation.panRangeDeg).toBe(270);
    expect(orientation.tiltRangeDeg).toBe(90);
    expect(orientation.panZeroDeg).toBe(45);
  });

  test("retombe sur les amplitudes par défaut si elles sont invalides", () => {
    const orientation = orientationTowards({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 0, -5);

    expect(orientation.panRangeDeg).toBe(DEFAULT_PAN_RANGE_DEG);
    expect(orientation.tiltRangeDeg).toBe(DEFAULT_TILT_RANGE_DEG);
  });
});

describe("moveOnPlane", () => {
  test("déplace horizontalement en gardant la hauteur", () => {
    const moved = moveOnPlane({ x: 0, y: 3.5, z: -2 }, { x: 1.24, y: 0, z: 2.26 }, ROOM, {
      trussHeightM: 3.5,
    });

    expect(moved).toEqual({ x: 1, y: 3.5, z: 2.5 });
  });
});
