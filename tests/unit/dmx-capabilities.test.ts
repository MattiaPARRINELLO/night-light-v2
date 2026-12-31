/**
 * Tests des capacités d'appareils (issue #144).
 *
 * Le directeur ne doit jamais demander un effet qu'un appareil ne sait pas
 * rendre : ces tests fixent la matrice des catégories et la double condition
 * catégorie + canaux présents.
 */

import { describe, expect, test } from "bun:test";

import { canApply, CATEGORY_CAPABILITIES, patchSupports } from "../../src/core/dmx/capabilities";
import { TEMPLATES, instantiateTemplate } from "../../src/core/dmx/templates";
import type { ChannelFunction, Fixture, FixtureCategory } from "../../src/core/dmx/types";

function fixtureOf(
  category: FixtureCategory,
  functions: readonly ChannelFunction[],
  id = "appareil-1",
): Fixture {
  return {
    id,
    name: id,
    category,
    channels: functions.map((fn, index) => ({ address: index + 1, fn })),
    placement: {
      position: { x: 0, y: 0, z: 0 },
      orientation: {
        panZeroDeg: 0,
        tiltZeroDeg: 0,
        panRangeDeg: 360,
        tiltRangeDeg: 180,
      },
      invert: { pan: false, tilt: false },
    },
  };
}

const lyre = fixtureOf(
  "lyre",
  [
    "pan",
    "pan-fin",
    "tilt",
    "tilt-fin",
    "dimmer",
    "strobe",
    "couleur",
    "gobo",
    "zoom",
  ],
  "lyre-1",
);

const lyreSansGobo = fixtureOf(
  "lyre",
  ["pan", "tilt", "dimmer", "strobe", "couleur", "zoom"],
  "lyre-2",
);

const strobe = fixtureOf("strobe", ["dimmer", "strobe"], "strobe-1");

const washFixeAvecPan = fixtureOf("wash-fixe", ["pan", "dimmer", "rouge"], "wash-1");

describe("CATEGORY_CAPABILITIES", () => {
  test("respecte la matrice exacte des catégories", () => {
    expect(CATEGORY_CAPABILITIES).toEqual({
      "wash-fixe": ["couleur", "strobe"],
      "wash-mobile": ["couleur", "mouvement", "strobe"],
      lyre: ["couleur", "mouvement", "strobe", "gobo", "zoom"],
      scanner: ["couleur", "mouvement", "strobe", "gobo"],
      strobe: ["strobe"],
      barre: ["couleur", "strobe"],
    });
  });
});

describe("canApply", () => {
  test("refuse le mouvement à un wash fixe même si un canal pan traîne", () => {
    expect(canApply(washFixeAvecPan, "mouvement")).toBe(false);
  });

  test("accepte le mouvement d'une lyre", () => {
    expect(canApply(lyre, "mouvement")).toBe(true);
  });

  test("refuse le gobo à une lyre privée du canal gobo", () => {
    expect(canApply(lyreSansGobo, "gobo")).toBe(false);
  });

  test("refuse la couleur à un strobe", () => {
    expect(canApply(strobe, "couleur")).toBe(false);
  });

  test("exige pan et tilt ensemble pour le mouvement", () => {
    const panSeul = fixtureOf("wash-mobile", ["pan", "rouge"], "wash-2");
    expect(canApply(panSeul, "mouvement")).toBe(false);
  });

  test("accepte le strobe d'un wash mobile qui déclare le canal", () => {
    const washAvecStrobe = fixtureOf("wash-mobile", ["pan", "tilt", "rouge", "strobe"], "wash-3");

    expect(canApply(washAvecStrobe, "strobe")).toBe(true);
  });

  test("accepte le strobe d'un wash fixe qui déclare le canal", () => {
    const parAvecStrobe = fixtureOf("wash-fixe", ["rouge", "vert", "bleu", "strobe"], "par-1");

    expect(canApply(parAvecStrobe, "strobe")).toBe(true);
    expect(canApply(fixtureOf("wash-fixe", ["rouge", "vert", "bleu"], "par-2"), "strobe")).toBe(false);
  });

  test("refuse le strobe à un wash mobile qui n'a pas le canal", () => {
    const washSansStrobe = fixtureOf("wash-mobile", ["pan", "tilt", "rouge"], "wash-4");

    expect(canApply(washSansStrobe, "strobe")).toBe(false);
  });

  test("refuse le zoom à une lyre sans canal zoom", () => {
    const sansZoom = fixtureOf("lyre", ["pan", "tilt", "gobo"], "lyre-4");

    expect(canApply(sansZoom, "zoom")).toBe(false);
  });

  test("accepte la couleur par un seul canal, RGB ou roue", () => {
    expect(canApply(fixtureOf("barre", ["rouge"], "barre-1"), "couleur")).toBe(true);
    expect(canApply(fixtureOf("lyre", ["couleur"], "lyre-3"), "couleur")).toBe(true);
    expect(canApply(fixtureOf("wash-fixe", ["dimmer"], "wash-5"), "couleur")).toBe(false);
  });

  test("un canal réservé ne confère aucune capacité", () => {
    const appareil = fixtureOf(
      "lyre",
      ["pan", "tilt", "reserve"],
      "lyre-reserve",
    );

    expect(canApply(appareil, "couleur")).toBe(false);
    expect(canApply(appareil, "strobe")).toBe(false);
    expect(canApply(appareil, "gobo")).toBe(false);
    expect(canApply(appareil, "zoom")).toBe(false);
    expect(canApply(appareil, "mouvement")).toBe(true);
  });

  test("reconnaît le zoom et le gobo d'une lyre complète", () => {
    expect(canApply(lyre, "zoom")).toBe(true);
    expect(canApply(lyre, "gobo")).toBe(true);
  });

  test("chaque gabarit du catalogue produit un appareil cohérent", () => {
    const par = TEMPLATES.find((template) => template.id === "par-rgbw-4ch");
    const wash = TEMPLATES.find((template) => template.id === "wash-rgbw-9ch");
    const barre = TEMPLATES.find((template) => template.id === "barre-rgbw-7ch");
    const scanner = TEMPLATES.find((template) => template.id === "dymano-scan-led-9ch");
    if (par === undefined || wash === undefined || barre === undefined || scanner === undefined) {
      throw new Error("gabarit absent");
    }

    expect(canApply(instantiateTemplate(par, 1, "p1"), "mouvement")).toBe(false);
    expect(canApply(instantiateTemplate(wash, 1, "w1"), "mouvement")).toBe(true);
    expect(canApply(instantiateTemplate(barre, 1, "b1"), "mouvement")).toBe(false);
    const scan = instantiateTemplate(scanner, 1, "s1");
    expect(canApply(scan, "mouvement")).toBe(true);
    expect(canApply(scan, "gobo")).toBe(true);
    expect(canApply(scan, "zoom")).toBe(false);
  });
});

describe("patchSupports", () => {
  test("vrai dès qu'une lyre est présente", () => {
    expect(patchSupports([washFixeAvecPan, strobe, lyre], "mouvement")).toBe(true);
  });

  test("faux sur un patch sans appareil mobile", () => {
    expect(patchSupports([washFixeAvecPan, strobe], "mouvement")).toBe(false);
  });

  test("vrai pour un effet partagé par au moins un appareil", () => {
    expect(patchSupports([washFixeAvecPan, strobe], "couleur")).toBe(true);
    expect(patchSupports([strobe], "gobo")).toBe(false);
  });

  test("faux sur un patch vide", () => {
    expect(patchSupports([], "couleur")).toBe(false);
  });
});
