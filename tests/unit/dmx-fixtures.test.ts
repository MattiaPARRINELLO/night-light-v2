/**
 * Tests des helpers d'appareils (#150) : plages, conflits, duplication et
 * noms uniques. Ils servent à la page de setup mais restent sans DOM.
 */

import { describe, expect, test } from "bun:test";

import {
  addressRange,
  appendChannelAddress,
  cloneFixture,
  conflictingAddresses,
  hasAddressConflict,
  slugify,
  suggestChannelFunction,
  uniqueId,
  uniqueName,
} from "../../src/core/dmx/fixtures";
import { createEmptyPatch, validatePatch } from "../../src/core/dmx/patch";
import type { Fixture, Patch } from "../../src/core/dmx/types";

function fixture(id: string, addresses: number[]): Fixture {
  return {
    id,
    name: id,
    category: "wash-fixe",
    channels: addresses.map((address) => ({ address, fn: "dimmer" })),
    placement: {
      position: { x: 1, y: 2, z: 3 },
      mount: "pont",
      orientation: { panZeroDeg: 10, tiltZeroDeg: -20, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: true },
    },
  };
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

describe("addressRange", () => {
  test("donne la plage occupée", () => {
    expect(addressRange(fixture("a", [10, 11, 12]))).toEqual({ first: 10, last: 12, count: 3 });
  });

  test("renvoie null sans canal", () => {
    expect(addressRange(fixture("vide", []))).toBeNull();
  });
});

describe("canaux réservés", () => {
  test("la plage et les conflits incluent les canaux réservés", () => {
    const avecReserve = fixture("a", [1, 2, 3, 4, 5]);
    avecReserve.channels.push(
      { address: 6, fn: "reserve" },
      { address: 7, fn: "reserve" },
    );

    expect(addressRange(avecReserve)).toEqual({ first: 1, last: 7, count: 7 });
    // Un canal voisin qui revendique l'adresse 7 est en conflit : le réservé
    // protège la place contre la superposition.
    expect(conflictingAddresses(patchWith(avecReserve, fixture("b", [7]))).has(7)).toBe(true);
  });

  test("l'ajout de canal suit le dernier canal réservé", () => {
    const avecReserve = fixture("a", [1, 2]);
    avecReserve.channels.push({ address: 3, fn: "reserve" });

    expect(appendChannelAddress(patchWith(avecReserve), avecReserve)).toBe(4);
  });
});

describe("conflictingAddresses", () => {
  test("signale une adresse partagée par deux appareils", () => {
    const conflicts = conflictingAddresses(patchWith(fixture("a", [1, 2]), fixture("b", [2, 3])));

    expect([...conflicts.keys()]).toEqual([2]);
    expect(conflicts.get(2)?.sort()).toEqual(["a", "b"]);
  });

  test("ignore les adresses uniques", () => {
    expect(conflictingAddresses(patchWith(fixture("a", [1]), fixture("b", [2]))).size).toBe(0);
  });

  test("hasAddressConflict cible le bon appareil", () => {
    const patch = patchWith(fixture("a", [1, 2]), fixture("b", [2, 3]));

    expect(hasAddressConflict(patch, "a")).toBe(true);
    expect(hasAddressConflict(patch, "seul")).toBe(false);
  });
});

describe("cloneFixture", () => {
  test("décale les canaux et copie le placement", () => {
    const source = fixture("a", [10, 11]);
    const clone = cloneFixture(source, 20, "b", "B");

    expect(clone.channels.map((channel) => channel.address)).toEqual([20, 21]);
    expect(clone.placement).toEqual(source.placement);
    expect(clone.placement).not.toBe(source.placement);
    expect(clone.placement.orientation).not.toBe(source.placement.orientation);

    clone.channels[0]!.address = 99;
    clone.placement.position.x = 42;
    expect(source.channels[0]?.address).toBe(10);
    expect(source.placement.position.x).toBe(1);
  });

  test("copie la roue de couleurs sans la partager", () => {
    const source = fixture("a", [1]);
    source.colorWheel = [{ slot: 0, hue: 0 }];

    const clone = cloneFixture(source, 2, "b", "B");
    clone.colorWheel![0]!.hue = 120;

    expect(source.colorWheel[0]?.hue).toBe(0);
  });

  test("produit un patch valide", () => {
    const source = fixture("a", [1, 2, 3]);
    const clone = cloneFixture(source, 10, "b", "B");

    expect(validatePatch(patchWith(source, clone)).ok).toBe(true);
  });

  test("refuse un débordement de l'univers", () => {
    expect(() => cloneFixture(fixture("a", [1, 2]), 512, "b", "B")).toThrow(/512/);
  });

  test("refuse une adresse de départ invalide", () => {
    expect(() => cloneFixture(fixture("a", [1]), 0, "b", "B")).toThrow(/0/);
  });

  test("conserve les trous d'adresse du profil source", () => {
    const source = fixture("a", [10, 20]);
    const clone = cloneFixture(source, 30, "b", "B");

    // Les offsets relatifs sont conservés : si le profil source a un trou, la
    // copie garde le même espacement plutôt que de tasser les canaux.
    expect(clone.channels.map((channel) => channel.address)).toEqual([30, 40]);
  });
});

describe("appendChannelAddress", () => {
  test("propose l'adresse qui suit la plage de l'appareil", () => {
    const a = fixture("a", [1, 2, 3, 4]);

    expect(appendChannelAddress(patchWith(a), a)).toBe(5);
  });

  test("refuse un trou qui appartient déjà à un autre appareil", () => {
    const a = fixture("a", [1, 2, 3, 4]);
    const b = fixture("b", [5, 6, 7, 8]);

    expect(appendChannelAddress(patchWith(a, b), a)).toBeNull();
  });

  test("refuse au-delà du dernier canal de l'univers", () => {
    const a = fixture("a", [511, 512]);

    expect(appendChannelAddress(patchWith(a), a)).toBeNull();
  });

  test("remplit un appareil vide à la première adresse libre", () => {
    const vide = fixture("vide", []);
    const b = fixture("b", [1]);

    expect(appendChannelAddress(patchWith(vide, b), vide)).toBe(2);
  });
});

describe("suggestChannelFunction", () => {
  test("propose le dimmer quand il manque", () => {
    const rgbw = fixture("rgbw", [1, 2, 3, 4]);
    rgbw.channels = [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "vert" },
      { address: 3, fn: "bleu" },
      { address: 4, fn: "blanc" },
    ];

    expect(suggestChannelFunction(rgbw)).toBe("dimmer");
  });

  test("propose la composante de couleur absente", () => {
    const par = fixture("par", [1, 2, 3, 4]);
    par.channels = [
      { address: 1, fn: "dimmer" },
      { address: 2, fn: "rouge" },
      { address: 3, fn: "vert" },
      { address: 4, fn: "bleu" },
    ];

    expect(suggestChannelFunction(par)).toBe("blanc");
  });

  test("retombe sur macro quand tout est déjà là", () => {
    const complet = fixture("complet", [1, 2, 3, 4, 5, 6]);
    complet.channels = [
      { address: 1, fn: "dimmer" },
      { address: 2, fn: "rouge" },
      { address: 3, fn: "vert" },
      { address: 4, fn: "bleu" },
      { address: 5, fn: "blanc" },
      { address: 6, fn: "strobe" },
    ];

    expect(suggestChannelFunction(complet)).toBe("macro");
  });
});

describe("noms", () => {
  test("uniqueName suffixe à partir de 2", () => {
    expect(uniqueName("PAR", [])).toBe("PAR");
    expect(uniqueName("PAR", ["PAR"])).toBe("PAR 2");
    expect(uniqueName("PAR", ["PAR", "PAR 2"])).toBe("PAR 3");
  });

  test("uniqueId suffixe à partir de 2", () => {
    expect(uniqueId("par", [])).toBe("par");
    expect(uniqueId("par", ["par"])).toBe("par-2");
  });

  test("slugify retire accents et ponctuation", () => {
    expect(slugify("Lyre d'Église")).toBe("lyre-d-eglise");
    expect(slugify("  ")).toBe("appareil");
  });
});
