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

  test("plusieurs teintes fortes qui se disputent l'image ne proposent rien", () => {
    const pixels = [
      ...image(255, 0, 0, 32),
      ...image(0, 255, 0, 32),
      ...image(0, 0, 255, 32),
    ];

    expect(dominantHue(pixels)).toBeNull();
  });

  test("deux teintes éloignées de poids proches ne proposent rien", () => {
    const pixels = [...image(255, 0, 0, 32), ...image(0, 255, 255, 30)];

    expect(dominantHue(pixels)).toBeNull();
  });

  test("une teinte franche garde la main malgré un petit accent", () => {
    const pixels = [...image(255, 0, 0, 64), ...image(0, 255, 0, 6)];
    const hue = dominantHue(pixels);

    expect(hue).not.toBeNull();
    expect(hue ?? 360).toBeLessThan(10);
  });

  test("une image bimodale de poids égaux ne propose aucune teinte", () => {
    const pixels = [...image(255, 0, 0, 32), ...image(0, 255, 255, 32)];

    expect(dominantHue(pixels)).toBeNull();
  });

  test("deux teintes voisines sont lues comme une seule et restent stables", () => {
    const pixels = [...image(0, 255, 0, 32), ...image(0, 255, 43, 32)];
    const premiere = dominantHue(pixels);
    const seconde = dominantHue(pixels);

    expect(premiere).not.toBeNull();
    expect(premiere ?? 0).toBeGreaterThan(118);
    expect(premiere ?? 0).toBeLessThan(133);
    expect(seconde).toBe(premiere);
  });

  test("une image blanche ne propose aucune teinte", () => {
    expect(dominantHue(image(255, 255, 255, 64))).toBeNull();
  });
});
