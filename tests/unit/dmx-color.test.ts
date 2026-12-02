/**
 * Tests de la conversion couleur (issue #146).
 *
 * Le directeur ne doit jamais envoyer une teinte fausse : ces tests fixent les
 * cas de référence (primaire, blanc pur, gris) et la sélection du cran de roue,
 * sans dépendre d'un appareil réel.
 */

import { describe, expect, test } from "bun:test";

import { hslToRgbw, nearestWheelStop } from "../../src/core/dmx/color";

const WHEEL = [
  { slot: 0, hue: 0 },
  { slot: 16, hue: 30 },
  { slot: 32, hue: 60 },
  { slot: 48, hue: 120 },
  { slot: 64, hue: 180 },
  { slot: 80, hue: 240 },
  { slot: 96, hue: 300 },
];

describe("hslToRgbw", () => {
  test("le rouge pur reste dans le canal R", () => {
    expect(hslToRgbw(0, 1, 0.5)).toEqual({ r: 255, g: 0, b: 0, w: 0 });
  });

  test("le vert et le bleu purs suivent la même logique", () => {
    expect(hslToRgbw(120, 1, 0.5)).toEqual({ r: 0, g: 255, b: 0, w: 0 });
    expect(hslToRgbw(240, 1, 0.5)).toEqual({ r: 0, g: 0, b: 255, w: 0 });
  });

  test("le blanc pur remplit le canal blanc et vide les couleurs", () => {
    expect(hslToRgbw(0, 0, 1)).toEqual({ r: 0, g: 0, b: 0, w: 255 });
  });

  test("un gris ne laisse aucune composante colorée", () => {
    expect(hslToRgbw(200, 0, 0.5)).toEqual({ r: 0, g: 0, b: 0, w: 128 });
  });

  test("une teinte hors bornes est ramenée sur le cercle", () => {
    expect(hslToRgbw(360, 1, 0.5)).toEqual(hslToRgbw(0, 1, 0.5));
    expect(hslToRgbw(-120, 1, 0.5)).toEqual(hslToRgbw(240, 1, 0.5));
  });

  test("les composantes restent entières dans 0..255", () => {
    for (let hue = 0; hue < 360; hue += 7) {
      for (const saturation of [0, 0.4, 1]) {
        for (const lightness of [0, 0.3, 0.5, 1]) {
          const { r, g, b, w } = hslToRgbw(hue, saturation, lightness);
          for (const value of [r, g, b, w]) {
            expect(Number.isInteger(value)).toBe(true);
            expect(value).toBeGreaterThanOrEqual(0);
            expect(value).toBeLessThanOrEqual(255);
          }
        }
      }
    }
  });
});

describe("nearestWheelStop", () => {
  test("choisit le cran exact quand la teinte correspond", () => {
    expect(nearestWheelStop(WHEEL, 120)).toBe(48);
    expect(nearestWheelStop(WHEEL, 300)).toBe(96);
  });

  test("choisit le cran le plus proche entre deux valeurs", () => {
    expect(nearestWheelStop(WHEEL, 20)).toBe(16);
    expect(nearestWheelStop(WHEEL, 25)).toBe(16);
  });

  test("passe par le tour du cercle au lieu de traverser le spectre", () => {
    // 350 degrés est plus proche de 0 que de 300.
    expect(nearestWheelStop(WHEEL, 350)).toBe(0);
  });

  test("une égalité de distance prend le plus petit slot", () => {
    const stops = [
      { slot: 40, hue: 10 },
      { slot: 12, hue: 350 },
    ];
    expect(nearestWheelStop(stops, 0)).toBe(12);
  });

  test("une roue vide lève une erreur", () => {
    expect(() => nearestWheelStop([], 0)).toThrow();
  });
});
