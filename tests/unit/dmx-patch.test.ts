/**
 * Tests du socle DMX : validation, adresses et persistance.
 *
 * Ces tests fixent les règles de l'issue #142. Ils ne simulent aucun matériel :
 * le patch est de la donnée pure, la persistance est remplacée par un faux
 * `localStorage` pour rester déterministe en CI.
 */

import { afterEach, describe, expect, test } from "bun:test";

import {
  allocateAddress,
  createEmptyPatch,
  loadPatch,
  PATCH_STORAGE_KEY,
  parsePatch,
  savePatch,
  serializePatch,
  UNIVERSE_SIZE,
  validatePatch,
} from "../../src/core/dmx/patch";
import type { ChannelSlot, Fixture, FixtureCategory, Patch } from "../../src/core/dmx/types";

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

afterEach(() => {
  if (originalStorage === undefined) {
    Reflect.deleteProperty(globalThis, "localStorage");
  } else {
    Object.defineProperty(globalThis, "localStorage", originalStorage);
  }
});

function placement(): Fixture["placement"] {
  return {
    position: { x: 0, y: 3, z: 0 },
    orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 180, tiltRangeDeg: 90 },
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

/** Wash fixe minimal : un seul dimmer, donc valide pour sa catégorie. */
function wash(id: string, address: number): Fixture {
  return fixture(id, "wash-fixe", [{ address, fn: "dimmer" }]);
}

/** Lyre mobile minimale : pan, tilt et dimmer. */
function lyre(id: string, address: number): Fixture {
  return fixture(id, "lyre", [
    { address, fn: "pan" },
    { address: address + 1, fn: "tilt" },
    { address: address + 2, fn: "dimmer" },
  ]);
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

function fakeStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    key(index: number) {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
  };
}

function useStorage(storage: Storage): void {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: storage,
  });
}

/** Reproduit un navigateur où l'accès à `localStorage` lève. */
function blockStorage(): void {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new Error("stockage bloqué");
    },
  });
}

describe("createEmptyPatch", () => {
  test("produit un patch valide", () => {
    const patch = createEmptyPatch();

    expect(validatePatch(patch)).toEqual({ ok: true, patch });
    expect(patch.version).toBe(1);
    expect(patch.fixtures).toEqual([]);
    expect(patch.room.width).toBeGreaterThan(0);
    expect(patch.transport.protocol).toBe("open-dmx");
  });

  test("l'univers fait 512 canaux, adresses 1 à 512", () => {
    expect(UNIVERSE_SIZE).toBe(512);
    expect(allocateAddress(createEmptyPatch(), UNIVERSE_SIZE)).toBe(1);
    expect(allocateAddress(createEmptyPatch(), UNIVERSE_SIZE + 1)).toBeNull();
  });
});

describe("validatePatch", () => {
  test("refuse deux canaux qui partagent une adresse", () => {
    const result = validatePatch(patchWith(wash("gauche", 1), wash("droite", 1)));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    const message = result.errors.join(" | ");
    expect(message).toContain("conflit d'adresse");
    expect(message).toContain('"gauche"');
    expect(message).toContain('"droite"');
    expect(message).toContain("(1)");
  });

  test("refuse un pan sur un wash fixe", () => {
    const moved = fixture("wash-mobile-par-erreur", "wash-fixe", [
      { address: 1, fn: "dimmer" },
      { address: 2, fn: "pan" },
    ]);

    const result = validatePatch(patchWith(moved));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("pan");
  });

  test("refuse une lyre sans tilt", () => {
    const sansTilt = fixture("lyre-sans-tilt", "lyre", [
      { address: 10, fn: "pan" },
      { address: 11, fn: "dimmer" },
    ]);

    const result = validatePatch(patchWith(sansTilt));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("tilt");
  });

  test("accepte une lyre complète", () => {
    expect(validatePatch(patchWith(lyre("lyre-1", 10))).ok).toBe(true);
  });

  test("cumule les erreurs au lieu de s'arrêter à la première", () => {
    const broken = fixture("mauvais id", "inconnue" as FixtureCategory, [
      { address: 0, fn: "dimmer" },
    ]);

    const result = validatePatch({ ...patchWith(broken), version: 2 });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.length).toBeGreaterThanOrEqual(3);
  });

  test("refuse une couleur contrôlée par deux sources", () => {
    const mixte = fixture("mixte", "wash-fixe", [
      { address: 1, fn: "dimmer" },
      { address: 2, fn: "rouge" },
      { address: 3, fn: "couleur" },
    ]);
    mixte.colorWheel = [{ slot: 0, hue: 0 }];

    const result = validatePatch(patchWith(mixte));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("roue");
  });

  test("accepte un canal blanc dédié à côté d'une roue", () => {
    const lyreBlanche = fixture("lyre-blanche", "lyre", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
      { address: 3, fn: "dimmer" },
      { address: 4, fn: "couleur" },
      { address: 5, fn: "blanc" },
    ]);
    lyreBlanche.colorWheel = [{ slot: 0, hue: 0 }];

    expect(validatePatch(patchWith(lyreBlanche)).ok).toBe(true);
  });

  test("exige une roue avec un canal couleur et la valide", () => {
    const sansRoue = fixture("sans-roue", "wash-fixe", [
      { address: 1, fn: "dimmer" },
      { address: 2, fn: "couleur" },
    ]);
    const desordre = fixture("roue-desordre", "wash-fixe", [
      { address: 10, fn: "dimmer" },
      { address: 11, fn: "couleur" },
    ]);
    desordre.colorWheel = [
      { slot: 100, hue: 10 },
      { slot: 50, hue: 20 },
    ];

    expect(validatePatch(patchWith(sansRoue)).ok).toBe(false);
    expect(validatePatch(patchWith(desordre)).ok).toBe(false);
  });

  test("refuse min supérieur à max", () => {
    const inversee = fixture("inversee", "wash-fixe", [
      { address: 1, fn: "dimmer", min: 200, max: 10 },
    ]);

    const result = validatePatch(patchWith(inversee));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("min");
  });

  test("refuse un protocole inconnu", () => {
    const patch = createEmptyPatch();
    const result = validatePatch({
      ...patch,
      transport: { protocol: "artnet", device: "" },
    });

    expect(result.ok).toBe(false);
  });
});

describe("allocateAddress", () => {
  test("évite les intervalles occupés", () => {
    const occupy = fixture("occupe", "wash-fixe", [
      { address: 1, fn: "dimmer" },
      { address: 2, fn: "dimmer" },
    ]);

    expect(allocateAddress(patchWith(occupy), 2)).toBe(3);
    expect(allocateAddress(patchWith(occupy), 1)).toBe(3);
  });

  test("renvoie la première adresse quand l'univers est vide", () => {
    expect(allocateAddress(createEmptyPatch(), 4)).toBe(1);
  });

  test("renvoie null quand il ne reste pas la place", () => {
    const debut = wash("debut", 1);

    expect(allocateAddress(patchWith(debut), 512)).toBeNull();
    expect(allocateAddress(createEmptyPatch(), 0)).toBeNull();
    expect(allocateAddress(createEmptyPatch(), 513)).toBeNull();
  });
});

describe("persistance", () => {
  test("sérialise puis relit un patch identique", () => {
    const patch = patchWith(lyre("lyre-1", 10), wash("wash-1", 1));
    const json = serializePatch(patch);

    expect(json).toContain('\n  "version": 1');
    expect(parsePatch(json)).toEqual({ ok: true, patch });
  });

  test("parsePatch ne lève pas sur un JSON invalide", () => {
    const result = parsePatch("{ pas du json");

    expect(result.ok).toBe(false);
  });

  test("loadPatch renvoie le patch vide sur une valeur corrompue", () => {
    useStorage(fakeStorage({ [PATCH_STORAGE_KEY]: "{ corrompu" }));

    expect(loadPatch()).toEqual(createEmptyPatch());
  });

  test("loadPatch renvoie le patch vide sur un patch invalide", () => {
    useStorage(fakeStorage({ [PATCH_STORAGE_KEY]: JSON.stringify({ version: 1 }) }));

    expect(loadPatch()).toEqual(createEmptyPatch());
  });

  test("loadPatch et savePatch ne lèvent jamais si le stockage est bloqué", () => {
    blockStorage();

    expect(() => loadPatch()).not.toThrow();
    expect(loadPatch()).toEqual(createEmptyPatch());
    expect(() => savePatch(createEmptyPatch())).not.toThrow();
  });

  test("savePatch puis loadPatch redonnent le même patch", () => {
    useStorage(fakeStorage());
    const patch = patchWith(wash("wash-1", 1));

    savePatch(patch);

    expect(loadPatch()).toEqual(patch);
  });
});
