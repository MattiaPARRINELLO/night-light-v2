/**
 * Tests des effets manuels DMX (issue #152).
 *
 * Le module est pur : chaque test construit un patch minimal et lit l'univers
 * attendu sans matériel. Les presets sont une photo de valeurs, pas un rendu :
 * on vérifie donc surtout les adresses, les bornes min/max et l'inversion.
 */

import { describe, expect, test } from "bun:test";

import { createEmptyPatch } from "../../src/core/dmx/patch";
import {
  PRESETS_STORAGE_KEY,
  createPreset,
  loadPresets,
  presetUniverse,
  savePresets,
  validatePreset,
  type Preset,
} from "../../src/core/dmx/presets";
import type { ChannelSlot, Fixture, FixtureCategory, Patch } from "../../src/core/dmx/types";

function placement(): Fixture["placement"] {
  return {
    position: { x: 0, y: 3, z: 0 },
    orientation: {
      panZeroDeg: 0,
      tiltZeroDeg: 0,
      panRangeDeg: 540,
      tiltRangeDeg: 180,
    },
    invert: { pan: false, tilt: false },
  };
}

function fixture(
  id: string,
  category: FixtureCategory,
  channels: ChannelSlot[],
): Fixture {
  return { id, name: id, category, channels, placement: placement() };
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

function preset(targets: Preset["targets"], hold = false): Preset {
  return { id: "effet", name: "Effet", targets, hold };
}

describe("presetUniverse", () => {
  test("écrit les valeurs sur les bonnes adresses", () => {
    const univers = presetUniverse(
      preset([{ fixtureId: "a", values: { dimmer: 200, rouge: 10 } }]),
      patchWith(
        fixture("a", "wash-fixe", [
          { address: 1, fn: "rouge" },
          { address: 4, fn: "dimmer" },
        ]),
      ),
    );

    expect(univers[0]).toBe(10);
    expect(univers[3]).toBe(200);
    expect(univers[1]).toBe(0);
  });

  test("respecte min, max et invert du canal", () => {
    const univers = presetUniverse(
      preset([
        {
          fixtureId: "a",
          values: { dimmer: 255, rouge: 0 },
        },
      ]),
      patchWith(
        fixture("a", "wash-fixe", [
          { address: 1, fn: "dimmer", min: 100, max: 200 },
          { address: 2, fn: "rouge", invert: true },
        ]),
      ),
    );

    expect(univers[0]).toBe(200);
    expect(univers[1]).toBe(255);
  });

  test("une cible de catégorie touche tous les appareils de la catégorie", () => {
    const univers = presetUniverse(
      preset([{ category: "lyre", values: { dimmer: 255 } }]),
      patchWith(
        fixture("a", "lyre", [{ address: 1, fn: "dimmer" }]),
        fixture("b", "lyre", [{ address: 2, fn: "dimmer" }]),
        fixture("c", "wash-fixe", [{ address: 3, fn: "dimmer" }]),
      ),
    );

    expect(univers[0]).toBe(255);
    expect(univers[1]).toBe(255);
    expect(univers[2]).toBe(0);
  });

  test("un fixtureId inconnu est ignoré sans lever", () => {
    expect(() =>
      presetUniverse(
        preset([{ fixtureId: "disparu", values: { dimmer: 255 } }]),
        patchWith(fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }])),
      ),
    ).not.toThrow();

    const univers = presetUniverse(
      preset([{ fixtureId: "disparu", values: { dimmer: 255 } }]),
      patchWith(fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }])),
    );
    expect(univers.every((value) => value === 0)).toBe(true);
  });

  test("les appareils non visés restent à zéro", () => {
    const univers = presetUniverse(
      preset([{ fixtureId: "a", values: { dimmer: 255 } }]),
      patchWith(
        fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }]),
        fixture("b", "wash-fixe", [{ address: 2, fn: "dimmer" }]),
      ),
    );

    expect(univers[1]).toBe(0);
  });
});

describe("validatePreset", () => {
  test("accepte un preset complet", () => {
    expect(
      validatePreset(preset([{ category: "strobe", values: { dimmer: 255 } }])),
    ).toEqual([]);
  });

  test("refuse un identifiant ou un nom vide", () => {
    const errors = validatePreset({
      ...preset([{ category: "strobe", values: { dimmer: 1 } }]),
      id: "",
      name: "",
    });

    expect(errors).toContain("id : chaîne non vide attendue");
    expect(errors).toContain("name : chaîne non vide attendue");
  });

  test("refuse un preset sans cible", () => {
    expect(validatePreset(preset([]))).toContain("targets : au moins une cible attendue");
  });

  test("refuse une cible sans appareil ni catégorie", () => {
    const errors = validatePreset(preset([{ values: { dimmer: 1 } }]));
    expect(errors).toContain("cible 1 : fixtureId ou category attendu");
  });

  test("refuse une cible sans fonction", () => {
    const errors = validatePreset(preset([{ fixtureId: "a", values: {} }]));
    expect(errors).toContain("cible 1 : au moins une fonction attendue");
  });

  test("refuse une valeur hors 0..255 ou non entière", () => {
    const errors = validatePreset(
      preset([{ fixtureId: "a", values: { dimmer: 256, strobe: 1.5 } }]),
    );

    expect(errors).toContain("cible 1, dimmer : entier entre 0 et 255 attendu");
    expect(errors).toContain("cible 1, strobe : entier entre 0 et 255 attendu");
  });
});

describe("createPreset", () => {
  test("part en mode ponctuel", () => {
    expect(createPreset("effet", "Effet", [])).toEqual({
      id: "effet",
      name: "Effet",
      targets: [],
      hold: false,
    });
  });
});

describe("persistance des presets", () => {
  test("sauvegarde puis recharge la liste", () => {
    withMemoryStorage((storage) => {
      const list = [preset([{ category: "lyre", values: { dimmer: 128 } }], true)];
      savePresets(list);

      expect(storage.getItem(PRESETS_STORAGE_KEY)).not.toBeNull();
      expect(loadPresets()).toEqual(list);
    });
  });

  test("un stockage corrompu donne une liste vide", () => {
    withMemoryStorage((storage) => {
      storage.setItem(PRESETS_STORAGE_KEY, "{ pas du json");
      expect(loadPresets()).toEqual([]);
    });
  });

  test("ignore les entrées abîmées sans perdre les autres", () => {
    withMemoryStorage((storage) => {
      storage.setItem(
        PRESETS_STORAGE_KEY,
        JSON.stringify([{ id: "", name: "cassé" }, preset([{ category: "lyre", values: { dimmer: 1 } }])]),
      );

      expect(loadPresets()).toHaveLength(1);
    });
  });
});

interface MemoryStorage extends Storage {
  readonly items: Map<string, string>;
}

function withMemoryStorage(run: (storage: MemoryStorage) => void): void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const storage = memoryStorage();

  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  try {
    run(storage);
  } finally {
    if (previous === undefined) {
      Reflect.deleteProperty(globalThis, "localStorage");
    } else {
      Object.defineProperty(globalThis, "localStorage", previous);
    }
  }
}

function memoryStorage(): MemoryStorage {
  const items = new Map<string, string>();
  return {
    items,
    get length(): number {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => {
      items.delete(key);
    },
    setItem: (key, value) => {
      items.set(key, value);
    },
  };
}
