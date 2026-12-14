/**
 * Tests de la conversion couleur (issue #146).
 *
 * Le directeur ne doit jamais envoyer une teinte fausse : ces tests fixent les
 * cas de référence (primaire, blanc pur, gris) et la sélection du cran de roue,
 * sans dépendre d'un appareil réel.
 */

import { describe, expect, test } from "bun:test";

import { hslToRgbw, nearestWheelStop, perceptualDimmer } from "../../src/core/dmx/color";
import { TUNING } from "../../src/core/dmx/tuning";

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

  test("une couleur saturée ne reçoit pas de blanc", () => {
    const sature = hslToRgbw(0, 0.9, 0.6);
    const pale = hslToRgbw(0, 0.2, 0.6);

    expect(sature.w).toBeLessThan(pale.w);
    expect(sature.r).toBeGreaterThan(0);
  });
});

describe("perceptualDimmer", () => {
  test("garde les extrêmes", () => {
    expect(perceptualDimmer(0)).toBe(0);
    expect(perceptualDimmer(1)).toBe(1);
  });

  test("est monotone et borné", () => {
    let precedent = perceptualDimmer(0);

    for (let niveau = 0; niveau <= 1; niveau += 0.02) {
      const valeur = perceptualDimmer(niveau);
      expect(valeur).toBeGreaterThanOrEqual(precedent);
      expect(valeur).toBeGreaterThanOrEqual(0);
      expect(valeur).toBeLessThanOrEqual(1);
      precedent = valeur;
    }
  });

  test("assombrit les niveaux intermédiaires", () => {
    for (const niveau of [0.2, 0.4, 0.6, 0.8]) {
      expect(perceptualDimmer(niveau)).toBeLessThan(niveau);
    }
    expect(TUNING.dimmerGamma).toBeGreaterThan(1);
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

describe("hslToRgbw : part de blanc demandée", () => {
  test("sans demande, la conversion garde exactement ses valeurs", () => {
    for (const hue of [0, 60, 200, 320]) {
      expect(hslToRgbw(hue, 0.75, 0.5, 0)).toEqual(hslToRgbw(hue, 0.75, 0.5));
    }
  });

  test("une part de blanc monte W et retire les trois composantes", () => {
    const tint = hslToRgbw(200, 0.6, 0.6);
    const washed = hslToRgbw(200, 0.6, 0.6, 0.5);

    expect(washed.w).toBeGreaterThan(tint.w);
    expect(washed.r).toBeLessThan(tint.r);
    expect(washed.g).toBeLessThan(tint.g);
    expect(washed.b).toBeLessThan(tint.b);
  });

  test("une demande totale remplit W et vide le rouge", () => {
    const white = hslToRgbw(200, 0.6, 0.6, 1);

    expect(white.w).toBe(255);
    expect(white.r).toBe(0);
    // Le bleu résiste le plus : le blanc obtenu est froid, pas neutre.
    expect(white.b).toBeGreaterThan(white.g);
  });

  test("le canal blanc reste entier et borné pour toute teinte", () => {
    for (let hue = 0; hue < 360; hue += 17) {
      for (const saturation of [0, 0.5, 1]) {
        for (const lightness of [0, 0.3, 0.5, 0.7, 1]) {
          for (const mix of [0, 0.3, 0.7, 1]) {
            const { r, g, b, w } = hslToRgbw(hue, saturation, lightness, mix);
            for (const value of [r, g, b, w]) {
              expect(Number.isInteger(value)).toBe(true);
              expect(value).toBeGreaterThanOrEqual(0);
              expect(value).toBeLessThanOrEqual(255);
            }
          }
        }
      }
    }
  });

  test("le résidu de teinte tire vers le bleu, donc vers le froid", () => {
    const tint = hslToRgbw(200, 0.6, 0.6);
    const washed = hslToRgbw(200, 0.6, 0.6, 0.6);
    const share = (color: { r: number; g: number; b: number }): number =>
      color.b / (color.r + color.g + color.b);

    expect(share(washed)).toBeGreaterThan(share(tint));
  });
});

describe("hslToRgbw : délavage vers le canal blanc", () => {
  test("sans part blanche, la conversion ne bouge pas", () => {
    expect(hslToRgbw(200, 0.6, 0.6, 0)).toEqual(hslToRgbw(200, 0.6, 0.6));
  });

  test("une part blanche monte W et retire des composantes colorées", () => {
    const teinte = hslToRgbw(200, 0.6, 0.6);
    const lave = hslToRgbw(200, 0.6, 0.6, 0.5);

    expect(lave.w).toBeGreaterThan(teinte.w);
    expect(lave.r).toBeLessThan(teinte.r);
    expect(lave.g).toBeLessThan(teinte.g);
    expect(lave.b).toBeLessThan(teinte.b);
  });

  test("un délavage total remplit W et vide le rouge", () => {
    const blanc = hslToRgbw(200, 0.6, 0.6, 1);

    expect(blanc.w).toBe(255);
    expect(blanc.r).toBe(0);
    // Le résidu garde du bleu : le blanc est froid, pas gris.
    expect(blanc.b).toBeGreaterThan(blanc.g);
  });

  test("le résidu se refroidit quand la teinte se délave", () => {
    const teinte = hslToRgbw(200, 0.6, 0.6);
    const lave = hslToRgbw(200, 0.6, 0.6, 0.6);
    const partBleue = (c: { r: number; g: number; b: number }): number =>
      c.b / (c.r + c.g + c.b);

    expect(partBleue(lave)).toBeGreaterThan(partBleue(teinte));
  });

  test("le mélange reste entier et borné pour toute teinte", () => {
    for (let hue = 0; hue < 360; hue += 17) {
      for (const saturation of [0, 0.5, 1]) {
        for (const lightness of [0, 0.5, 1]) {
          for (const mix of [0, 0.3, 0.7, 1]) {
            const { r, g, b, w } = hslToRgbw(hue, saturation, lightness, mix);
            for (const value of [r, g, b, w]) {
              expect(Number.isInteger(value)).toBe(true);
              expect(value).toBeGreaterThanOrEqual(0);
              expect(value).toBeLessThanOrEqual(255);
            }
          }
        }
      }
    }
  });
});
