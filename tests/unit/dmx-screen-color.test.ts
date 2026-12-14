/**
 * Lecture de la teinte dominante d'une image.
 *
 * Le directeur s'en sert pour suivre ce que le mur affiche, au lieu de la seule
 * palette de la scène. Les tests fournissent des pixels synthétiques : pas de
 * canvas, pas de navigateur.
 */

import { describe, expect, test } from "bun:test";

import { dominantHue } from "../../src/core/dmx/screenColor";

/** Image RGBA unie d'une couleur HSL approximative. */
function image(r: number, g: number, b: number, count: number): number[] {
  const pixels: number[] = [];
  for (let index = 0; index < count; index += 1) pixels.push(r, g, b, 255);
  return pixels;
}

describe("dominantHue", () => {
  test("trouve la teinte d'une image violette", () => {
    const hue = dominantHue(image(128, 0, 255, 64));

    expect(hue).not.toBeNull();
    expect(hue ?? 0).toBeGreaterThan(260);
    expect(hue ?? 0).toBeLessThan(290);
  });

  test("ignore les pixels sombres et gris", () => {
    const pixels = [...image(10, 10, 10, 64), ...image(0, 0, 0, 64)];

    expect(dominantHue(pixels)).toBeNull();
  });

  test("la couleur franche l'emporte sur un fond pale", () => {
    const pixels = [...image(250, 250, 245, 64), ...image(0, 200, 40, 8)];
    const hue = dominantHue(pixels) ?? -1;

    expect(hue).toBeGreaterThan(100);
    expect(hue).toBeLessThan(150);
  });

  test("une image vide ne propose aucune teinte", () => {
    expect(dominantHue([])).toBeNull();
  });
});
