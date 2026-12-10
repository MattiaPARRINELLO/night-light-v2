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
  discardStaleActivePreset,
  flushDmxPersistence,
  hydrateDmxState,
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
const UPDATED_AT_KEY = "night-light-dmx-updated-at";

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
    });

    expect(JSON.parse(storage.getItem(PATCH_STORAGE_KEY) ?? "null")).toEqual({
      version: 3,
      room: { width: 10 },
    });
    expect(JSON.parse(storage.getItem(PRESETS_STORAGE_KEY) ?? "null")).toEqual([{ id: "plein" }]);
  });

  test("un champ active reçu du serveur est ignoré", () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    const etat = {
      patch: { version: 3 },
      active: { id: "rejeu", serial: 1, at: 1 },
    };

    applyDmxState(etat as Parameters<typeof applyDmxState>[0]);

    expect(storage.getItem(ACTIVE_PRESET_STORAGE_KEY)).toBeNull();
  });

  test("le démarrage oublie un preset actif d'un lancement précédent", () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    storage.setItem(
      ACTIVE_PRESET_STORAGE_KEY,
      JSON.stringify({ id: "rejeu", serial: 1, at: Date.now() - 60_000 }),
    );

    discardStaleActivePreset();

    expect(storage.getItem(ACTIVE_PRESET_STORAGE_KEY)).toBeNull();
  });

  test("une autre page de la même session garde son preset actif", () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    storage.setItem(
      ACTIVE_PRESET_STORAGE_KEY,
      JSON.stringify({ id: "encours", serial: 2, at: Date.now() - 1000 }),
    );

    discardStaleActivePreset();

    expect(storage.getItem(ACTIVE_PRESET_STORAGE_KEY)).not.toBeNull();
  });

  test("un état sans champ ne touche pas au stockage local", () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    storage.setItem(PATCH_STORAGE_KEY, "déjà là");

    applyDmxState({});

    expect(storage.getItem(PATCH_STORAGE_KEY)).toBe("déjà là");
  });

  test("un état serveur plus ancien n'écrase pas une écriture locale récente", () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    storage.setItem(UPDATED_AT_KEY, "1000");
    storage.setItem(PATCH_STORAGE_KEY, JSON.stringify({ version: 3, marque: "local" }));

    applyDmxState({ patch: { version: 3, marque: "serveur" }, updatedAt: 500 });

    expect(JSON.parse(storage.getItem(PATCH_STORAGE_KEY) ?? "null")).toEqual({
      version: 3,
      marque: "local",
    });
  });

  test("ce que le serveur ignore encore est repris du stockage local", async () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    const patch = createEmptyPatch();
    storage.setItem(PATCH_STORAGE_KEY, JSON.stringify(patch));
    const bodies: unknown[] = [];
    const previousFetch = globalThis.fetch;
    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as typeof fetch;

    try {
      installDmxPersistence();
      applyDmxState({}, { backfill: true });
      await flushDmxPersistence();
    } finally {
      globalThis.fetch = previousFetch;
    }

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toHaveProperty("patch");
  });

  test("la valeur est figée au moment où elle est programmée", async () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    const body: { patch?: { room?: { width?: number } } } = {};
    const previousFetch = globalThis.fetch;
    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      Object.assign(body, JSON.parse(String(init?.body)));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as typeof fetch;

    try {
      installDmxPersistence();
      const patch = createEmptyPatch();
      patch.room.width = 10;
      savePatch(patch);
      patch.room.width = 99;
      await flushDmxPersistence();
    } finally {
      globalThis.fetch = previousFetch;
    }

    expect(body.patch?.room?.width).toBe(10);
  });

  test("un envoi refusé est conservé et renvoyé au coup suivant", async () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    let attempts = 0;
    const bodies: unknown[] = [];
    const previousFetch = globalThis.fetch;
    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      attempts += 1;
      if (attempts === 1) return Promise.reject(new Error("réseau"));
      bodies.push(JSON.parse(String(init?.body)));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as typeof fetch;

    try {
      installDmxPersistence();
      savePatch(createEmptyPatch());
      await flushDmxPersistence();
      await flushDmxPersistence();
    } finally {
      globalThis.fetch = previousFetch;
    }

    expect(attempts).toBe(2);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toHaveProperty("patch");
  });

  test("un envoi à vide ne bloque pas les écritures suivantes", async () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    const bodies: unknown[] = [];
    const previousFetch = globalThis.fetch;
    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as typeof fetch;

    try {
      installDmxPersistence();
      // File vide : le minuteur d'un envoi précédent peut arriver ici.
      await flushDmxPersistence();
      savePatch(createEmptyPatch());
      await flushDmxPersistence();
    } finally {
      globalThis.fetch = previousFetch;
    }

    expect(bodies).toHaveLength(1);
  });

  test("un acquittement ne marque pas les champs non envoyés comme synchronisés", async () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    storage.setItem(UPDATED_AT_KEY, "100");
    const previousFetch = globalThis.fetch;
    globalThis.fetch = ((_url: string, _init?: RequestInit) =>
      Promise.resolve(new Response(JSON.stringify({ updatedAt: 200 }), { status: 200 }))) as typeof fetch;

    try {
      installDmxPersistence();
      savePatch(createEmptyPatch());
      await flushDmxPersistence();
    } finally {
      globalThis.fetch = previousFetch;
    }

    expect(storage.getItem(UPDATED_AT_KEY)).toBe("100");
  });

  test("une écriture locale pendant la lecture du corps est protégée", async () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    const previousFetch = globalThis.fetch;
    let releaseHeaders: (response: Response) => void = () => {};
    let releaseBody: (payload: unknown) => void = () => {};
    const headers = new Promise<Response>((resolve) => {
      releaseHeaders = resolve;
    });
    const body = new Promise<unknown>((resolve) => {
      releaseBody = resolve;
    });
    const puts: unknown[] = [];
    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        puts.push(JSON.parse(String(init.body)));
        return Promise.resolve(new Response("{}", { status: 200 }));
      }
      return headers;
    }) as typeof fetch;

    try {
      installDmxPersistence();
      const hydrating = hydrateDmxState();
      // Les en-têtes arrivent, mais le corps reste en attente : c'est pendant
      // cette attente qu'une autre fenêtre enregistre.
      releaseHeaders({
        ok: true,
        json: () => body,
      } as unknown as Response);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const patch = createEmptyPatch();
      patch.room.width = 12;
      savePatch(patch);
      releaseBody({ patch: { version: 3, marque: "serveur" }, updatedAt: 1 });
      await hydrating;
      await flushDmxPersistence();
    } finally {
      globalThis.fetch = previousFetch;
    }

    expect(JSON.parse(storage.getItem(PATCH_STORAGE_KEY) ?? "null")).toEqual(
      expect.objectContaining({ room: expect.objectContaining({ width: 12 }) }),
    );
    expect(puts).toHaveLength(1);
    expect(puts[0]).toEqual(
      expect.objectContaining({ patch: expect.objectContaining({ room: expect.objectContaining({ width: 12 }) }) }),
    );
  });

  test("l'hydratation applique le GET quand aucune écriture ne concourt", async () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    const previousFetch = globalThis.fetch;
    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return Promise.resolve(new Response("{}", { status: 200 }));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            patch: { version: 3, room: { width: 9 }, marque: "serveur" },
            presets: [{ id: "serveur" }],
            updatedAt: 5,
          }),
          { status: 200 },
        ),
      );
    }) as typeof fetch;

    try {
      await hydrateDmxState();
    } finally {
      globalThis.fetch = previousFetch;
    }

    expect(JSON.parse(storage.getItem(PATCH_STORAGE_KEY) ?? "null")).toEqual(
      expect.objectContaining({ marque: "serveur" }),
    );
    expect(JSON.parse(storage.getItem(PRESETS_STORAGE_KEY) ?? "null")).toEqual([
      { id: "serveur" },
    ]);
  });

  test("une écriture locale horodate le cache partagé", () => {
    const storage = new MemoryStorage();
    useStorage(storage);
    installDmxPersistence();

    savePatch(createEmptyPatch());

    expect(Number(storage.getItem("night-light-dmx-local-write-at"))).toBeGreaterThan(0);
    resetDmxPersistenceForTests();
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
