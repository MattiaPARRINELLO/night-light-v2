/**
 * Tests des helpers d'appareils (#150) : plages, conflits, duplication et
 * noms uniques. Ils servent à la page de setup mais restent sans DOM.
 */

import { describe, expect, test } from "bun:test";

import {
  addressRange,
  cloneFixture,
  conflictingAddresses,
  hasAddressConflict,
  slugify,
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
