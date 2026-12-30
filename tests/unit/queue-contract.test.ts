import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  QUEUE_STATE_PATH,
  QUEUE_TOKEN_STORAGE,
  QUEUE_WS_PATH,
  addQueueEntriesBulk,
  addQueueEntry,
  clearAutoQueue,
  clearQueue,
  fetchPlaylistAllTracks,
  fetchPlaylistTracks,
  fetchPlaylists,
  fetchQueueState,
  moveQueueEntry,
  nextQueue,
  parseQueueState,
  playQueueEntry,
  queueSocketUrl,
  removeQueueEntry,
  reportPlayback,
  setAutoPlay,
  setQueuePaused,
  takeQueueToken,
  type QueueEntry,
  type QueueState,
} from "../../src/shared/queue";

function entry(overrides: Partial<QueueEntry> = {}): QueueEntry {
  return {
    id: "q_0123456789ab",
    source: "library",
    title: "One More Time",
    artist: "Daft Punk",
    album: "Discovery",
    durationSec: 320,
    path: "Daft Punk/Discovery/01 One More Time.mp3",
    deezerId: null,
    isrc: null,
    coverUrl: null,
    preparation: "ready",
    preparationError: "",
    previewUrl: null,
    addedBy: "",
    ownerTag: "",
    addedAt: 1000,
    ...overrides,
  };
}

function state(overrides: Partial<QueueState> = {}): QueueState {
  return {
    version: 1,
    revision: 3,
    queue: [entry()],
    autoQueue: [],
    current: null,
    currentAuto: false,
    autoPlay: true,
    playback: { status: "paused", positionSec: 12.3, updatedAt: 2000, pausedByUser: false },
    updatedAt: 2000,
    ...overrides,
  };
}

const originals = {
  location: globalThis.location,
  history: globalThis.history,
  localStorage: globalThis.localStorage,
  sessionStorage: globalThis.sessionStorage,
  fetch: globalThis.fetch,
};

beforeEach(() => {
  installBrowser();
});

function installBrowser(options: { href?: string } = {}): {
  setHash: (hash: string) => void;
  stored: Map<string, string>;
  replaced: string[];
} {
  const stored = new Map<string, string>();
  const local = new Map<string, string>();
  const replaced: string[] = [];
  const location = {
    hash: options.href ?? "",
    pathname: "/remote",
    search: "?x=1",
    protocol: "http:",
    host: "127.0.0.1:8787",
  };
  Object.defineProperty(globalThis, "location", { value: location, configurable: true, writable: true });
  Object.defineProperty(globalThis, "history", {
    value: {
      replaceState: (_data: unknown, _title: string, url: string) => {
        replaced.push(url);
        location.hash = "";
      },
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => {
        local.set(key, value);
      },
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => {
        local.set(key, value);
      },
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => {
        stored.set(key, value);
      },
    },
    configurable: true,
    writable: true,
  });
  return {
    setHash: (hash: string) => {
      location.hash = hash;
    },
    stored,
    replaced,
  };
}

afterEach(() => {
  Object.defineProperty(globalThis, "location", { value: originals.location, configurable: true, writable: true });
  Object.defineProperty(globalThis, "history", { value: originals.history, configurable: true, writable: true });
  Object.defineProperty(globalThis, "localStorage", {
    value: originals.localStorage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    value: originals.sessionStorage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "fetch", { value: originals.fetch, configurable: true, writable: true });
});

describe("parseQueueState", () => {
  it("accepte un état valide et le reproduit", () => {
    const raw = state();
    expect(parseQueueState(raw)).toEqual(raw);
  });

  it("accepte un état vide avec current null", () => {
    const raw = state({
      queue: [],
      current: entry({ id: "q_aaaaaaaaaaaa", source: "deezer", path: null, deezerId: "3135556" }),
      playback: { status: "idle", positionSec: 0, updatedAt: 3000, pausedByUser: false },
    });
    expect(parseQueueState(raw)).toEqual(raw);
  });

  it("rejette une version inconnue", () => {
    expect(parseQueueState({ ...state(), version: 2 })).toBeNull();
    expect(parseQueueState({ ...state(), version: "1" })).toBeNull();
  });

  it("rejette un revision non entier ou négatif", () => {
    expect(parseQueueState({ ...state(), revision: 1.5 })).toBeNull();
    expect(parseQueueState({ ...state(), revision: -1 })).toBeNull();
    expect(parseQueueState({ ...state(), revision: "3" })).toBeNull();
  });

  it("rejette les champs manquants", () => {
    const { queue: _queue, ...withoutQueue } = state();
    expect(parseQueueState(withoutQueue)).toBeNull();
    const { playback: _playback, ...withoutPlayback } = state();
    expect(parseQueueState(withoutPlayback)).toBeNull();
    expect(parseQueueState({ ...state(), updatedAt: undefined })).toBeNull();
  });

  it("rejette les entrées invalides", () => {
    expect(parseQueueState({ ...state(), queue: [entry({ source: "spotify" as never })] })).toBeNull();
    expect(parseQueueState({ ...state(), queue: [entry({ preparation: "done" as never })] })).toBeNull();
    expect(parseQueueState({ ...state(), queue: [entry({ durationSec: Number.NaN })] })).toBeNull();
    expect(parseQueueState({ ...state(), queue: [entry({ path: 3 as never })] })).toBeNull();
    const { title: _title, ...noTitle } = entry();
    expect(parseQueueState({ ...state(), queue: [noTitle] })).toBeNull();
    expect(parseQueueState({ ...state(), queue: "pas un tableau" })).toBeNull();
  });

  it("rejette un current ou un playback invalides", () => {
    expect(parseQueueState({ ...state(), current: { id: "q_1" } })).toBeNull();
    expect(parseQueueState({ ...state(), playback: { status: "playing" } })).toBeNull();
    expect(
      parseQueueState({ ...state(), playback: { status: "ended", positionSec: 0, updatedAt: 1 } }),
    ).toBeNull();
    expect(parseQueueState(null)).toBeNull();
    expect(parseQueueState("texte")).toBeNull();
    expect(parseQueueState([])).toBeNull();
  });
});

describe("takeQueueToken", () => {
  it("lit le jeton dans le fragment, le mémorise et nettoie l'URL", () => {
    const browser = installBrowser();
    browser.setHash("#t=secret-token");
    expect(takeQueueToken()).toBe("secret-token");
    expect(browser.stored.get(QUEUE_TOKEN_STORAGE)).toBe("secret-token");
    expect(browser.replaced).toEqual(["/remote?x=1"]);
  });

  it("retombe sur sessionStorage sans toucher l'URL", () => {
    const browser = installBrowser();
    browser.stored.set(QUEUE_TOKEN_STORAGE, "jeton-stocke");
    expect(takeQueueToken()).toBe("jeton-stocke");
    expect(browser.replaced).toEqual([]);
  });

  it("renvoie undefined sans jeton", () => {
    const browser = installBrowser();
    expect(takeQueueToken()).toBeUndefined();
    expect(browser.stored.size).toBe(0);
    expect(browser.replaced).toEqual([]);
  });

  it("le fragment prioritaire écrase le jeton stocké", () => {
    const browser = installBrowser();
    browser.stored.set(QUEUE_TOKEN_STORAGE, "ancien");
    browser.setHash("#t=nouveau");
    expect(takeQueueToken()).toBe("nouveau");
    expect(browser.stored.get(QUEUE_TOKEN_STORAGE)).toBe("nouveau");
  });
});

describe("queueSocketUrl", () => {
  it("utilise ws sur http et wss sur https", () => {
    installBrowser();
    const location = (globalThis as unknown as { location: { protocol: string; host: string } }).location;
    location.protocol = "http:";
    location.host = "127.0.0.1:8787";
    expect(queueSocketUrl()).toBe(`ws://127.0.0.1:8787${QUEUE_WS_PATH}`);
    location.protocol = "https:";
    location.host = "night-light.localhost";
    expect(queueSocketUrl()).toBe(`wss://night-light.localhost${QUEUE_WS_PATH}`);
    expect(QUEUE_STATE_PATH).toBe("/api/player/state");
  });
});

describe("appels REST de la file", () => {
  function mockFetch(body: unknown, status = 200): { calls: Array<{ url: string; init: RequestInit }> } {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    Object.defineProperty(globalThis, "fetch", {
      value: (url: string, init: RequestInit = {}) => {
        calls.push({ url, init });
        return Promise.resolve(new Response(JSON.stringify(body), { status }));
      },
      configurable: true,
      writable: true,
    });
    return { calls };
  }

  it("envoie l'en-tête Authorization quand un jeton est fourni", async () => {
    const payload = state();
    const { calls } = mockFetch(payload);
    expect(await fetchQueueState("jeton-1")).toEqual(payload);
    expect(calls[0]?.url).toBe(QUEUE_STATE_PATH);
    expect(calls[0]?.init.method).toBe("GET");
    expect(((calls[0]?.init.headers ?? {}) as Record<string, string>).Authorization).toBe("Bearer jeton-1");
  });

  it("n'envoie aucun en-tête Authorization sans jeton", async () => {
    const payload = state();
    const { calls } = mockFetch(payload);
    await fetchQueueState();
    const headers = (calls[0]?.init.headers ?? {}) as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
  });

  it("ajoute une entrée avec le corps JSON attendu", async () => {
    const payload = state();
    const { calls } = mockFetch(payload);
    const input = {
      source: "library" as const,
      path: "A/B.mp3",
      title: "Titre",
      artist: "Artiste",
      durationSec: 120,
    };
    await addQueueEntry(input, "jeton-2");
    expect(calls[0]?.url).toBe("/api/player/queue/entries");
    expect(calls[0]?.init.method).toBe("POST");
    const headers = (calls[0]?.init.headers ?? {}) as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers.Authorization).toBe("Bearer jeton-2");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual(input);
  });

  it("appelle les bonnes routes pour retirer, déplacer, jouer, suivant, pause, vider et rapporter", async () => {
    const payload = state();
    const { calls } = mockFetch(payload);
    await removeQueueEntry("q_1");
    await moveQueueEntry("q_1", 2, "jeton");
    await playQueueEntry("q_1");
    await nextQueue();
    await setQueuePaused(true, "jeton");
    await clearQueue();
    await reportPlayback({ entryId: "q_1", positionSec: 4.5, status: "playing" });
    expect(calls.map((call) => `${call.init.method} ${call.url}`)).toEqual([
      "DELETE /api/player/queue/entries/q_1",
      "POST /api/player/queue/entries/q_1/move",
      "POST /api/player/queue/entries/q_1/play",
      "POST /api/player/queue/next",
      "POST /api/player/queue/pause",
      "POST /api/player/queue/clear",
      "POST /api/player/playback",
    ]);
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({ index: 2 });
    expect(JSON.parse(String(calls[4]?.init.body))).toEqual({ paused: true });
    expect(JSON.parse(String(calls[6]?.init.body))).toEqual({
      entryId: "q_1",
      positionSec: 4.5,
      status: "playing",
    });
  });

  it("lève une Error avec le detail du serveur en cas d'échec", async () => {
    mockFetch({ detail: "Jeton absent ou invalide." }, 403);
    await expect(fetchQueueState()).rejects.toThrow("Jeton absent ou invalide.");
    mockFetch({ detail: "Entrée inconnue." }, 404);
    await expect(removeQueueEntry("q_x", "jeton")).rejects.toThrow("Entrée inconnue.");
  });

  it("lève une Error si la réponse de succès n'est pas un état valide", async () => {
    mockFetch({ version: 2 });
    await expect(fetchQueueState()).rejects.toThrow("État de file invalide reçu du serveur.");
  });
});


describe("pochettes et playlists Deezer", () => {
  it("parse une entrée avec coverUrl et tolère l'ancien format sans coverUrl", () => {
    const withCover = { ...entry(), coverUrl: "https://example.test/c.jpg" };
    expect(parseQueueState(state({ queue: [withCover] }))?.queue[0]?.coverUrl).toBe(
      "https://example.test/c.jpg",
    );
    const { coverUrl: _removed, ...legacy } = entry();
    expect(parseQueueState(state({ queue: [legacy as QueueEntry] }))?.queue[0]?.coverUrl).toBeNull();
  });

  it("récupère les playlists et leurs morceaux avec le jeton", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("/tracks")) {
        return new Response(
          JSON.stringify({ items: [{ deezerId: "9", title: "T" }], total: 42, offset: 10, limit: 25 }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          items: [{ id: "1", title: "Soirée", trackCount: 3, coverUrl: null, owner: "M", owned: true }],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const playlists = await fetchPlaylists("jeton");
    expect(playlists[0]?.title).toBe("Soirée");
    const page = await fetchPlaylistTracks("1", 25, 10, "jeton");
    expect(page.items[0]?.deezerId).toBe("9");
    expect(page.total).toBe(42);
    const all = await fetchPlaylistAllTracks("1", 5000, "jeton");
    expect(all.items[0]?.deezerId).toBe("9");
    expect(calls[0]?.url).toBe("/api/player/playlists");
    expect(calls[1]?.url).toBe("/api/player/playlists/1/tracks?limit=25&offset=10");
    expect(calls[2]?.url).toBe("/api/player/playlists/1/tracks/all?limit=5000");
    expect((calls[0]?.init.headers as Record<string, string> | undefined)?.Authorization).toBe(
      "Bearer jeton",
    );
  });
});


describe("ajout groupé", () => {
  it("envoie une playlist entière à mélanger et lancer", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(state()), { status: 200 });
    }) as unknown as typeof fetch;
    const entries = [{ source: "library" as const, path: "a.mp3", title: "A", artist: "Artiste" }];
    await addQueueEntriesBulk({ entries, shuffle: true, play: true, replace: true }, "jeton");
    expect(calls[0]?.url).toBe("/api/player/queue/entries/bulk");
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      entries,
      shuffle: true,
      play: true,
      replace: true,
    });
  });
});


describe("file automatique", () => {
  it("tolère un état serveur sans champs auto et applique les valeurs par défaut", () => {
    const legacy = state();
    const { autoQueue: _aq, currentAuto: _ca, autoPlay: _ap, ...withoutAuto } = legacy;
    const parsed = parseQueueState(withoutAuto);
    expect(parsed?.autoQueue).toEqual([]);
    expect(parsed?.currentAuto).toBe(false);
    expect(parsed?.autoPlay).toBe(true);
  });

  it("appelle les routes de la radio automatique", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(state()), { status: 200 });
    }) as unknown as typeof fetch;
    await clearAutoQueue("jeton");
    await setAutoPlay(false, "jeton");
    expect(calls[0]?.url).toBe("/api/player/queue/auto/clear");
    expect(calls[1]?.url).toBe("/api/player/queue/auto");
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({ enabled: false });
    expect((calls[0]?.init.headers as Record<string, string> | undefined)?.Authorization).toBe(
      "Bearer jeton",
    );
  });
});
