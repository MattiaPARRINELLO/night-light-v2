/**
 * Tests de la matrice des capacités DMX.
 *
 * Ces tests fixent les règles de l'issue #144 : une catégorie déclare ce
 * qu'elle sait faire, les canaux présents décident de ce qui est réellement
 * applicable. Le piège visé est l'appareil patché avec un canal isolé, qui ne
 * doit pas suffire pour recevoir l'effet.
 */

import { describe, expect, test } from "bun:test";

import {
  canApply,
  CATEGORY_CAPABILITIES,
  patchSupports,
  type Effect,
} from "../../src/core/dmx/capabilities";
import type { ChannelFunction, ChannelSlot, Fixture, FixtureCategory } from "../../src/core/dmx/types";

const EFFECTS: readonly Effect[] = ["couleur", "mouvement", "strobe", "gobo", "zoom"];

function placement(): Fixture["placement"] {
  return {
    position: { x: 0, y: 3, z: 0 },
    orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 180, tiltRangeDeg: 90 },
    invert: { pan: false, tilt: false },
  };
}

/** Appareil dont les canaux sont fournis dans l'ordre, à partir de l'adresse 1. */
function fixture(category: FixtureCategory, channels: ChannelFunction[]): Fixture {
  const slots: ChannelSlot[] = channels.map((fn, index) => ({ address: index + 1, fn }));
  return { id: `fixture-${category}`, name: category, category, channels: slots, placement: placement() };
}

/** Canaux complets d'une lyre, utilisés comme base quand un test en retire un. */
const LYRE_CHANNELS: readonly ChannelFunction[] = [
  "pan",
  "tilt",
  "dimmer",
  "rouge",
  "vert",
  "bleu",
  "strobe",
  "gobo",
  "zoom",
];

describe("CATEGORY_CAPABILITIES", () => {
  const expected: Record<FixtureCategory, readonly Effect[]> = {
    "wash-fixe": ["couleur"],
    "wash-mobile": ["couleur", "mouvement"],
    lyre: ["couleur", "mouvement", "strobe", "gobo", "zoom"],
    strobe: ["strobe"],
    barre: ["couleur"],
  };

  for (const category of Object.keys(expected) as FixtureCategory[]) {
    test(`déclare exactement les effets de ${category}`, () => {
      expect([...CATEGORY_CAPABILITIES[category]].sort()).toEqual([...expected[category]].sort());
    });
  }
});

describe("canApply", () => {
  test("refuse le mouvement à un wash fixe même avec un canal pan qui traîne", () => {
    const washFixeAvecPan = fixture("wash-fixe", ["dimmer", "rouge", "pan"]);
    expect(canApply(washFixeAvecPan, "mouvement")).toBe(false);
  });

  test("accepte le mouvement d'une lyre pan et tilt", () => {
    expect(canApply(fixture("lyre", [...LYRE_CHANNELS]), "mouvement")).toBe(true);
  });

  test("refuse le gobo à une lyre sans canal gobo", () => {
    const lyreSansGobo = fixture(
      "lyre",
      LYRE_CHANNELS.filter((fn) => fn !== "gobo"),
    );
    expect(canApply(lyreSansGobo, "gobo")).toBe(false);
  });

  test("refuse la couleur à un strobe", () => {
    const strobe = fixture("strobe", ["strobe", "rouge", "vert", "bleu"]);
    expect(canApply(strobe, "couleur")).toBe(false);
  });

  test("exige pan et tilt ensemble pour le mouvement", () => {
    const lyrePanSeul = fixture("lyre", LYRE_CHANNELS.filter((fn) => fn !== "tilt"));
    const lyreTiltSeul = fixture("lyre", LYRE_CHANNELS.filter((fn) => fn !== "pan"));
    expect(canApply(lyrePanSeul, "mouvement")).toBe(false);
    expect(canApply(lyreTiltSeul, "mouvement")).toBe(false);
  });

  test("accepte la couleur avec un seul canal de couleur quelconque", () => {
    expect(canApply(fixture("wash-fixe", ["dimmer", "blanc"]), "couleur")).toBe(true);
    expect(canApply(fixture("barre", ["dimmer", "couleur"]), "couleur")).toBe(true);
  });

  test("refuse la couleur sans aucun canal de couleur", () => {
    expect(canApply(fixture("wash-fixe", ["dimmer"]), "couleur")).toBe(false);
  });

  test("accepte chaque effet d'une lyre complète", () => {
    const lyre = fixture("lyre", [...LYRE_CHANNELS]);
    for (const effect of EFFECTS) {
      expect(canApply(lyre, effect)).toBe(true);
    }
  });
});

describe("patchSupports", () => {
  test("est vrai dès qu'une lyre est présente", () => {
    const fixtures = [
      fixture("wash-fixe", ["dimmer", "rouge"]),
      fixture("lyre", [...LYRE_CHANNELS]),
    ];
    expect(patchSupports(fixtures, "mouvement")).toBe(true);
  });

  test("est faux quand aucun appareil ne peut rendre l'effet", () => {
    const fixtures = [
      fixture("wash-fixe", ["dimmer", "rouge"]),
      fixture("barre", ["dimmer", "couleur"]),
    ];
    expect(patchSupports(fixtures, "mouvement")).toBe(false);
    expect(patchSupports(fixtures, "strobe")).toBe(false);
  });

  test("est faux sur un patch vide", () => {
    expect(patchSupports([], "couleur")).toBe(false);
  });
});
