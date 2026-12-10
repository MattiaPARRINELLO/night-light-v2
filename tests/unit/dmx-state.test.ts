/**
 * Synchronisation du setup DMX avec le serveur.
 *
 * Le stockage du navigateur est temporaire (profil du lanceur) : c'est le
 * serveur qui rend le patch durable. Ces tests vérifient l'hydratation au
 * démarrage et le renvoi des écritures, sans réseau réel.
 */

import { afterEach, describe, expect, test } from "bun:test";

import { createEmptyPatch, PATCH_STORAGE_KEY, savePatch } from "../../src/core/dmx/patch";
import { ACTIVE_PRESET_STORAGE_KEY, PRESETS_STORAGE_KEY } from "../../src/core/dmx/presets";
import {
  applyDmxState,
  flushDmxPersistence,
  installDmxPersistence,
  resetDmxPersistenceForTests,
} from "../../src/shared/dmxState";

class MemoryStorage {
  readonly items = new Map<string, string>();
  get length(): number {
    return this.items.size;
  }
  clear(): void {
    this.items.clear();
  }
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
}

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

function useStorage(storage: Storage): void {
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
}

afterEach(() => {
  resetDmxPersistenceForTests();
  if (originalStorage === undefined) Reflect.deleteProperty(globalThis, "localStorage");
  else Object.defineProperty(globalThis, "localStorage", originalStorage);
});

describe("setup DMX durable", () => {
  test("l'état du serveur est réécrit dans le stockage local", () => {
    const storage = new MemoryStorage();
    useStorage(storage);

    applyDmxState({
      patch: { version: 3, room: { width: 10 } },
      presets: [{ id: "plein" }],
      active: { id: "plein", serial: 2, at: 10 },
    });

    expect(JSON.parse(storage.getItem(PATCH_STORAGE_KEY) ?? "null")).toEqual({
      version: 3,
      room: { width: 10 },
    });
    expect(JSON.parse(storage.getItem(PRESETS_STORAGE_KEY) ?? "null")).toEqual([{ id: "plein" }]);
    expect(JSON.parse(storage.getItem(ACTIVE_PRESET_STORAGE_KEY) ?? "null")).toEqual({
      id: "plein",
      serial: 2,
      at: 10,
    });
  });

  test("un preset actif nul efface l'entrée locale", () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    storage.setItem(ACTIVE_PRESET_STORAGE_KEY, JSON.stringify({ id: "vieux" }));

    applyDmxState({ active: null });

    expect(storage.getItem(ACTIVE_PRESET_STORAGE_KEY)).toBeNull();
  });

  test("un état sans champ ne touche pas au stockage local", () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    storage.setItem(PATCH_STORAGE_KEY, "déjà là");

    applyDmxState({});

    expect(storage.getItem(PATCH_STORAGE_KEY)).toBe("déjà là");
  });

  test("une écriture de patch part vers le serveur, regroupée", async () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const previousFetch = globalThis.fetch;
    globalThis.fetch = ((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as typeof fetch;

    try {
      installDmxPersistence();
      const patch = createEmptyPatch();
      savePatch(patch);
      savePatch(patch);
      await flushDmxPersistence();
    } finally {
      globalThis.fetch = previousFetch;
    }

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("/api/dmx");
    expect(calls[0]?.init?.method).toBe("PUT");
    expect(JSON.parse(String(calls[0]?.init?.body))).toHaveProperty("patch");
  });
});
