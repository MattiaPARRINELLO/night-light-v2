/**
 * Tests de l'orientation DMX : angles pan/tilt, conversion en valeur DMX,
 * delta angulaire et lissage.
 *
 * Ces tests fixent les formules de l'issue #145. Aucun matériel n'est requis :
 * tout est du calcul pur, donc vérifiable en CI.
 */

import { describe, expect, test } from "bun:test";

import {
  aimAngles,
  aimTarget,
  angularDeltaDeg,
  degreesToDmx,
  limitStep,
  smoothAngle,
} from "../../src/core/dmx/aim";

describe("aimAngles", () => {
  test("vise droit devant depuis un appareil reculé", () => {
    const angles = aimAngles({ x: 0, y: 2, z: -5 }, { x: 0, y: 1.5, z: 0 });
    expect(angles.panDeg).toBe(0);
    expect(angles.tiltDeg).toBeCloseTo(-5.71, 2);
  });

  test("vise à droite quand la cible est sur +x", () => {
    const angles = aimAngles({ x: -5, y: 2, z: 0 }, { x: 0, y: 2, z: 0 });
    expect(angles.panDeg).toBeCloseTo(90, 6);
  });

  test("renvoie zéro pour deux points confondus", () => {
    expect(aimAngles({ x: 1, y: 2, z: 3 }, { x: 1, y: 2, z: 3 })).toEqual({
      panDeg: 0,
      tiltDeg: 0,
    });
  });

  test("normalise le pan dans [-180, 180)", () => {
    const angles = aimAngles({ x: 0, y: 2, z: 1 }, { x: 0, y: 2, z: 0 });
    expect(angles.panDeg).toBeGreaterThanOrEqual(-180);
    expect(angles.panDeg).toBeLessThan(180);
  });
});

describe("degreesToDmx", () => {
  test("mappe le zéro mécanique sur 0", () => {
    expect(degreesToDmx(0, 0, 540, false)).toBe(0);
  });

  test("mappe l'amplitude maximale sur 255", () => {
    expect(degreesToDmx(540, 0, 540, false)).toBe(255);
  });

  test("inverse la valeur quand demandé", () => {
    expect(degreesToDmx(540, 0, 540, true)).toBe(0);
  });

  test("borne hors de l'amplitude mécanique", () => {
    expect(degreesToDmx(-30, 0, 540, false)).toBe(0);
    expect(degreesToDmx(900, 0, 540, false)).toBe(255);
  });

  test("refuse une amplitude nulle ou négative", () => {
    expect(() => degreesToDmx(0, 0, 0, false)).toThrow("rangeDeg");
    expect(() => degreesToDmx(0, 0, -10, false)).toThrow("rangeDeg");
  });
});

describe("angularDeltaDeg", () => {
  test("franchit le passage par 180 dans le sens court", () => {
    expect(angularDeltaDeg(170, -170)).toBe(20);
  });

  test("reste dans [-180, 180)", () => {
    expect(angularDeltaDeg(-170, 170)).toBe(-20);
    expect(angularDeltaDeg(0, 180)).toBe(-180);
  });
});

describe("smoothAngle", () => {
  test("avance sans atteindre la cible en un pas", () => {
    const next = smoothAngle(0, 90, 0.016, 0.12);
    expect(next).toBeGreaterThan(0);
    expect(next).toBeLessThan(90);
  });

  test("atteint la cible immédiatement sans constante de temps", () => {
    expect(smoothAngle(0, 90, 0.016, 0)).toBe(90);
  });

  test("donne le même résultat à 30 et 60 images par seconde", () => {
    // 0,3 s exactement : 9 pas à 30 ips, 18 pas à 60 ips.
    const tau = 0.12;

    let at30 = 0;
    for (let frame = 0; frame < 9; frame += 1) {
      at30 = smoothAngle(at30, 90, 1 / 30, tau);
    }

    let at60 = 0;
    for (let frame = 0; frame < 18; frame += 1) {
      at60 = smoothAngle(at60, 90, 1 / 60, tau);
    }

    expect(Math.abs(at60 - at30) / at30).toBeLessThan(0.01);
  });
});

describe("aimTarget", () => {
  test("vise le centre de la salle à 1,5 m", () => {
    expect(aimTarget({ width: 10, depth: 8, height: 4, trussHeight: 3.5 })).toEqual({
      x: 0,
      y: 1.5,
      z: 0,
    });
  });

  test("ne vise pas au-dessus du plafond d'une salle basse", () => {
    expect(aimTarget({ width: 6, depth: 4, height: 1.2, trussHeight: 0.7 })).toEqual({
      x: 0,
      y: 1.2,
      z: 0,
    });
  });
});

describe("limitStep", () => {
  test("borne un saut à la distance parcourue en un pas", () => {
    // 180°/s sur 180° de course valent 255 unités par seconde, donc 6,375
    // unités en 25 ms : un saut de 0 à 255 ne peut pas se faire d'un coup.
    const next = limitStep(0, 255, 180, 180, 0.025);

    expect(next).toBeCloseTo(6.375, 6);
  });

  test("laisse passer une cible déjà à portée", () => {
    expect(limitStep(10, 12, 180, 180, 0.025)).toBe(12);
  });

  test("ne dépasse jamais la cible, même en reculant", () => {
    expect(limitStep(255, 0, 180, 180, 0.025)).toBeCloseTo(248.625, 6);
    expect(limitStep(1, 0, 180, 180, 0.025)).toBe(0);
  });

  test("sans temps écoulé, la position ne bouge pas", () => {
    expect(limitStep(50, 200, 180, 180, 0)).toBe(50);
  });
});
