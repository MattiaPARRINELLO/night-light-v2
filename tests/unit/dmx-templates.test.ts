/**
 * Tests des gabarits d'appareils (issue #143).
 *
 * Un gabarit n'a de valeur que s'il produit un appareil que le patch accepte :
 * chaque test instancie puis valide dans un patch réel plutôt que de comparer
 * des structures à la main.
 */

import { describe, expect, test } from "bun:test";

import { allocateAddress, createEmptyPatch, validatePatch } from "../../src/core/dmx/patch";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { Fixture, Patch } from "../../src/core/dmx/types";

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

function addresses(fixture: Fixture): number[] {
  return fixture.channels.map((channel) => channel.address);
}

describe("gabarits", () => {
  test("expose les sept profils dans l'ordre attendu", () => {
    expect(TEMPLATES.map((template) => template.id)).toEqual([
      "par-rgbw-4ch",
      "wash-rgbw-9ch",
      "wash-rgbw-11ch",
      "lyre-spot-13ch",
      "strobe-2ch",
      "barre-rgbw-7ch",
      "par-rgb-strobe-5ch",
    ]);
  });

  test("chaque gabarit instancié passe la validation du patch", () => {
    const fixtures = TEMPLATES.map((template, index) =>
      instantiateTemplate(template, 1 + index * 20, `appareil-${index + 1}`),
    );

    const result = validatePatch(patchWith(...fixtures));

    expect(result.ok).toBe(true);
    if (!result.ok) expect(result.errors).toEqual([]);
  });
});

describe("instantiateTemplate", () => {
  test("alloue les adresses consécutives à partir de l'adresse de départ", () => {
    const par = TEMPLATES[0];
    if (par === undefined) throw new Error("gabarit absent");

    const fixture = instantiateTemplate(par, 1, "par-1");

    expect(addresses(fixture)).toEqual([1, 2, 3, 4]);
  });

  test("reprend un placement neutre", () => {
    const par = TEMPLATES[0];
    if (par === undefined) throw new Error("gabarit absent");

    const fixture = instantiateTemplate(par, 1, "par-1");

    expect(fixture.placement).toEqual({
      position: { x: 0, y: 0, z: 0 },
      orientation: {
        panZeroDeg: 0,
        tiltZeroDeg: 0,
        panRangeDeg: 360,
        tiltRangeDeg: 180,
      },
      invert: { pan: false, tilt: false },
    });
  });

  test("utilise le nom du gabarit par défaut et accepte un nom explicite", () => {
    const par = TEMPLATES[0];
    if (par === undefined) throw new Error("gabarit absent");

    expect(instantiateTemplate(par, 1, "par-1").name).toBe(par.name);
    expect(instantiateTemplate(par, 1, "par-1", "PAR gauche").name).toBe("PAR gauche");
  });

  test("refuse un débordement de l'univers avec un message explicite", () => {
    const par = TEMPLATES[0];
    if (par === undefined) throw new Error("gabarit absent");

    expect(() => instantiateTemplate(par, 510, "par-1")).toThrow(/510.*4 canaux/);
  });

  test("refuse une adresse de départ inférieure à 1", () => {
    const par = TEMPLATES[0];
    if (par === undefined) throw new Error("gabarit absent");

    expect(() => instantiateTemplate(par, 0, "par-1")).toThrow(/0.*4 canaux/);
  });

  test("deux instanciations successives ne se chevauchent pas via allocateAddress", () => {
    const par = TEMPLATES[0];
    if (par === undefined) throw new Error("gabarit absent");

    const first = instantiateTemplate(par, 1, "par-1");
    const secondStart = allocateAddress(patchWith(first), par.channels.length);

    expect(secondStart).toBe(5);
    const second = instantiateTemplate(par, 5, "par-2");
    expect(validatePatch(patchWith(first, second)).ok).toBe(true);
  });

  test("copie la roue de couleurs au lieu de partager celle du gabarit", () => {
    const lyre = TEMPLATES.find((template) => template.id === "lyre-spot-13ch");
    if (lyre?.colorWheel === undefined) throw new Error("roue absente du gabarit");

    const fixture = instantiateTemplate(lyre, 1, "lyre-1");
    const stop = fixture.colorWheel?.[0];
    if (stop === undefined) throw new Error("roue absente de l'appareil");

    stop.hue = 42;

    expect(lyre.colorWheel[0]?.hue).toBe(0);
  });
});

describe("PAR RGBW 4 canaux", () => {
  test("décrit les quatre composantes dans l'ordre du matériel", () => {
    const par = TEMPLATES.find((template) => template.id === "par-rgbw-4ch");

    expect(par?.channels.map((channel) => channel.fn)).toEqual([
      "rouge",
      "vert",
      "bleu",
      "blanc",
    ]);
  });
});

describe("Wash RGBW 9 canaux", () => {
  test("déclare la course réelle de pan 360° et de tilt 180°", () => {
    const wash = TEMPLATES.find((template) => template.id === "wash-rgbw-9ch");
    if (wash === undefined) throw new Error("gabarit wash 9 canaux absent");

    const fixture = instantiateTemplate(wash, 1, "wash-9ch");

    expect(fixture.placement.orientation.panRangeDeg).toBe(360);
    expect(fixture.placement.orientation.tiltRangeDeg).toBe(180);
  });
});

describe("Wash mobile RGBW 11 canaux", () => {
  test("suit l'ordre du matériel avec les deux canaux intégrés réservés", () => {
    const wash = TEMPLATES.find((template) => template.id === "wash-rgbw-11ch");

    expect(wash?.category).toBe("wash-mobile");
    expect(wash?.channels.map((channel) => channel.fn)).toEqual([
      "pan",
      "tilt",
      "vitesse",
      "dimmer",
      "strobe",
      "rouge",
      "vert",
      "bleu",
      "blanc",
      "reserve",
      "reset",
    ]);
  });

  test("instancie onze adresses consécutives et une course de pan de 360°", () => {
    const wash = TEMPLATES.find((template) => template.id === "wash-rgbw-11ch");
    if (wash === undefined) throw new Error("gabarit wash 11 canaux absent");

    const fixture = instantiateTemplate(wash, 1, "wash-1");

    expect(addresses(fixture)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(fixture.placement.orientation.panRangeDeg).toBe(360);
    expect(fixture.placement.orientation.tiltRangeDeg).toBe(180);
  });
});

describe("PAR 5 canaux dimmer RGB + strobe", () => {
  test("expose dimmer, rouge, vert, bleu et strobe dans l'ordre du matériel", () => {
    const par = TEMPLATES.find((template) => template.id === "par-rgb-strobe-5ch");

    expect(par?.channels.map((channel) => channel.fn)).toEqual([
      "dimmer",
      "rouge",
      "vert",
      "bleu",
      "strobe",
    ]);
  });
});

describe("lyre spot 13 canaux", () => {
  test("contient 13 canaux et une roue de sept crans", () => {
    const lyre = TEMPLATES.find((template) => template.id === "lyre-spot-13ch");

    expect(lyre?.channels).toHaveLength(13);
    expect(lyre?.colorWheel).toEqual([
      { slot: 0, hue: 0 },
      { slot: 16, hue: 30 },
      { slot: 32, hue: 60 },
      { slot: 48, hue: 120 },
      { slot: 64, hue: 180 },
      { slot: 80, hue: 240 },
      { slot: 96, hue: 300 },
    ]);
  });
});
