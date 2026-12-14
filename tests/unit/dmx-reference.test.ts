/**
 * Univers de référence du directeur DMX.
 *
 * Ce cas fige une frame complète sur un patch minimal : si une constante ou une
 * formule change le rendu, ce test le dit. Une évolution artistique assumée se
 * met à jour ici, en même temps que le commentaire qui l'explique.
 */

import { describe, expect, test } from "bun:test";

import { direct } from "../../src/core/dmx/director";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import type { FrameState } from "../../src/core/families/types";
import type { Palette, Scene } from "../../src/core/show";
import { DEFAULT_SETTINGS } from "../../src/types";

function palette(): Palette {
  return { name: "ref", hue: 210, accent: 30, spread: 40, saturation: 0.7, lightness: 0.6 };
}

function scene(): Scene {
  return {
    index: 0,
    start: 0,
    end: 20,
    family: "beams",
    variant: "tunnel",
    backdrop: "waves",
    palette: palette(),
    intensity: 0.8,
    fadeIn: 1,
    fadeOut: 1,
    mood: "pulse",
    role: "couplet",
    reason: "ouverture",
  };
}

function frame(): FrameState {
  return {
    t: 12,
    width: 100,
    height: 100,
    dpr: 1,
    scene: scene(),
    palette: palette(),
    energy: 0.7,
    bass: 0.6,
    mid: 0.4,
    high: 0.4,
    beat: 0.8,
    beatPhase: 0.25,
    beatIndex: 24,
    build: 0.2,
    buildStrength: 0.2,
    drop: 0,
    beatAge: 0.1,
    dropAge: Infinity,
    surge: 0,
    intensity: 1,
    alpha: 1,
    reduced: false,
    quality: 1,
    seed: 42,
    frame: 7,
  };
}

function patch() {
  const result = createEmptyPatch();
  result.fixtures.push({
    id: "wash-1",
    name: "wash-1",
    category: "wash-fixe",
    channels: [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "vert" },
      { address: 3, fn: "bleu" },
      { address: 4, fn: "blanc" },
      { address: 5, fn: "dimmer" },
      { address: 6, fn: "strobe" },
    ],
    placement: {
      position: { x: -3, y: 2, z: -3 },
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 180, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  });
  return result;
}

describe("univers de référence", () => {
  test("une frame fixe donne toujours les mêmes octets", () => {
    const univers = direct({
      frame: frame(),
      settings: { ...DEFAULT_SETTINGS },
      patch: patch(),
    });

    expect(univers.length).toBe(512);
    // Phrase 1, graine 42 : le look chenillard assombrit le chenillard au
    // milieu de la salle. Un seul appareil d'ambiance, donc couleur puis
    // dimmer. Le look oppose deux couleurs et la lampe seule prend donc
    // l'accent de la palette (30°) plutôt que la teinte principale (210°) :
    // c'est la seule façon qu'elle traverse les deux couleurs du mur. Comme
    // elle est seule, son plancher monte pour tenir le fond de la salle et son
    // niveau respire avec le temps ; le strobe reste à zéro sur cette frame.
    expect(Array.from(univers.slice(0, 6))).toEqual([28, 18, 8, 4, 37, 0]);
    expect(univers.slice(6).every((value) => value === 0)).toBe(true);
  });

  test("le même cas relu deux fois reste identique", () => {
    const input = { frame: frame(), settings: { ...DEFAULT_SETTINGS }, patch: patch() };

    expect([...direct(input)]).toEqual([...direct(input)]);
  });
});
