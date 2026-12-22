import { afterEach, describe, expect, test } from "bun:test";

import type { App } from "../../src/browser/app";
import {
  installPlayerQueue,
  queuePlaybackAction,
  queueTransition,
  shouldReportEnded,
} from "../../src/browser/app-queue";
import type { QueueEntry, QueueState } from "../../src/shared/queue";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function entry(id: string, overrides: Partial<QueueEntry> = {}): QueueEntry {
  return {
    id,
    source: "library",
    title: `Titre ${id}`,
    artist: "Artiste",
    album: "",
    durationSec: 120,
    path: `artiste/${id}.mp3`,
    deezerId: null,
    isrc: null,
    coverUrl: null,
    preparation: "ready",
    preparationError: "",
    addedAt: 1,
    ...overrides,
  };
}

function state(current: QueueEntry | null, status: QueueState["playback"]["status"]): QueueState {
  return {
    version: 1,
    revision: 1,
    queue: [],
    autoQueue: [],
    current,
    currentAuto: false,
    autoPlay: true,
    playback: { status, positionSec: 0, updatedAt: 1 },
    updatedAt: 1,
  };
}

interface QueueProto {
  bindPlayerQueue(): void;
  applyPlayerState(state: QueueState): void;
  startQueueEntry(entry: QueueEntry): void;
  reportPlayback(status: "playing" | "paused" | "ended", positionSec: number): void;
}

function installProto(): QueueProto {
  const proto: Record<string, unknown> = {};
  installPlayerQueue({ prototype: proto } as unknown as { prototype: App });
  return proto as unknown as QueueProto;
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("décisions pures de l'écran lecteur", () => {
  test("un état sans morceau courant arrête, un nouvel identifiant charge, le même synchronise", () => {
    const current = entry("q_1");
    expect(queueTransition("q_1", null)).toBe("stop");
    expect(queueTransition("q_1", current)).toBe("sync");
    expect(queueTransition(null, current)).toBe("load");
    expect(queueTransition("q_2", current)).toBe("load");
  });

  test("la synchronisation pause/reprise respecte l'état de l'audio et du show", () => {
    expect(queuePlaybackAction("paused", false, true)).toBe("pause");
    expect(queuePlaybackAction("paused", true, true)).toBe("none");
    expect(queuePlaybackAction("playing", true, true)).toBe("play");
    expect(queuePlaybackAction("playing", true, false)).toBe("none");
    expect(queuePlaybackAction("playing", false, true)).toBe("none");
    expect(queuePlaybackAction("idle", true, true)).toBe("none");
  });

  test("la fin de morceau n'est rapportée qu'une fois et jamais sans entrée", () => {
    expect(shouldReportEnded(null, false)).toBe(false);
    expect(shouldReportEnded("q_1", false)).toBe(true);
    expect(shouldReportEnded("q_1", true)).toBe(false);
  });
});

describe("reportPlayback", () => {
  test("envoie le rapport à l'API de la file avec le jeton éventuel", async () => {
    const proto = installProto();
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(state(null, "idle")), { status: 200 });
    }) as unknown as typeof fetch;

    const app = {
      queueEntryId: "q_1",
      queueToken: "secret",
      debug: () => undefined,
      reportPlayback: proto.reportPlayback,
    };
    app.reportPlayback.call(app, "playing", 12.5);
    await flush();

    expect(calls.length).toBe(1);
    const call = calls[0]!;
    expect(call.url).toBe("/api/player/playback");
    expect(call.init.method).toBe("POST");
    const headers = call.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer secret");
    expect(JSON.parse(String(call.init.body))).toEqual({
      entryId: "q_1",
      positionSec: 12.5,
      status: "playing",
    });
  });

  test("n'envoie rien sans entrée courante", async () => {
    const proto = installProto();
    let called = 0;
    globalThis.fetch = (async () => {
      called += 1;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    const app = {
      queueEntryId: null,
      queueToken: undefined,
      debug: () => undefined,
      reportPlayback: proto.reportPlayback,
    };
    app.reportPlayback.call(app, "playing", 3);
    await flush();
    expect(called).toBe(0);
  });

  test("un échec de rapport est journalisé sans rejeter", async () => {
    const proto = installProto();
    const logs: string[] = [];
    globalThis.fetch = (async () => {
      throw new Error("réseau coupé");
    }) as unknown as typeof fetch;

    const app = {
      queueEntryId: "q_1",
      queueToken: undefined,
      debug: (_category: string, message: string) => logs.push(message),
      reportPlayback: proto.reportPlayback,
    };
    app.reportPlayback.call(app, "playing", 3);
    await flush();
    expect(logs).toEqual(["rapport de lecture non transmis"]);
  });
});

describe("applyPlayerState", () => {
  function fakeApp(proto: QueueProto) {
    const calls: string[] = [];
    const app = {
      queueEntryId: null as string | null,
      queueLoadController: null as AbortController | null,
      queueEndedReported: false,
      queueReady: true,
      queueToken: undefined,
      view: null as object | null,
      audio: {
        paused: false,
        element: { currentTime: 4 },
        pause: () => calls.push("pause"),
        play: () => {
          calls.push("play");
          return Promise.resolve();
        },
      },
      backToDrop: () => calls.push("drop"),
      startQueueEntry: (item: QueueEntry) => calls.push(`start:${item.id}`),
      debug: () => undefined,
      applyPlayerState: proto.applyPlayerState,
    };
    return { app, calls };
  }

  test("current null annule le chargement, arrête l'audio et revient au dépôt", () => {
    const proto = installProto();
    const { app, calls } = fakeApp(proto);
    const controller = new AbortController();
    app.queueEntryId = "q_old";
    app.queueLoadController = controller;
    app.queueEndedReported = true;

    app.applyPlayerState.call(app, state(null, "idle"));

    expect(controller.signal.aborted).toBe(true);
    expect(app.queueLoadController).toBeNull();
    expect(app.queueEntryId).toBeNull();
    expect(app.queueEndedReported).toBe(false);
    expect(calls).toEqual(["pause", "drop"]);
  });

  test("un état vide sans entrée connue ne coupe pas un morceau lancé hors file", () => {
    const proto = installProto();
    const { app, calls } = fakeApp(proto);
    app.queueEntryId = null;

    app.applyPlayerState.call(app, state(null, "idle"));

    expect(calls).toEqual([]);
    expect(app.queueEntryId).toBeNull();
  });

  test("un nouvel identifiant annule l'ancien chargement et démarre la nouvelle entrée", () => {
    const proto = installProto();
    const { app, calls } = fakeApp(proto);
    const controller = new AbortController();
    app.queueEntryId = "q_old";
    app.queueLoadController = controller;
    app.queueEndedReported = true;
    const next = entry("q_new");

    app.applyPlayerState.call(app, state(next, "playing"));

    expect(controller.signal.aborted).toBe(true);
    expect(app.queueEntryId).toBe("q_new");
    expect(app.queueEndedReported).toBe(false);
    expect(calls).toEqual(["start:q_new"]);
  });

  test("le même identifiant synchronise pause et reprise", () => {
    const proto = installProto();
    const { app, calls } = fakeApp(proto);
    const current = entry("q_1");
    app.queueEntryId = "q_1";

    app.audio.paused = false;
    app.applyPlayerState.call(app, state(current, "paused"));
    expect(calls).toEqual(["pause"]);

    calls.length = 0;
    app.audio.paused = true;
    app.view = null;
    app.applyPlayerState.call(app, state(current, "playing"));
    expect(calls).toEqual([]);

    app.view = {};
    app.applyPlayerState.call(app, state(current, "playing"));
    expect(calls).toEqual(["play"]);
  });
});

describe("startQueueEntry", () => {
  test("un échec hors annulation journalise et rapporte la fin du morceau", async () => {
    const proto = installProto();
    const calls: Array<{ url: string; body?: string }> = [];
    const logs: Array<{ category: string; message: string }> = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body === undefined ? undefined : String(init.body) });
      if (url === "/api/library/play") throw new Error("serveur absent");
      return new Response(JSON.stringify(state(null, "idle")), { status: 200 });
    }) as unknown as typeof fetch;

    const app = {
      queueEntryId: "q_1",
      queueToken: undefined,
      queueLoadController: null as AbortController | null,
      queueEndedReported: false,
      debug: (category: string, message: string) => logs.push({ category, message }),
      receiveAnalysis: () => undefined,
      reportPlayback: proto.reportPlayback,
      startQueueEntry: proto.startQueueEntry,
    };
    app.startQueueEntry.call(app, entry("q_1"));
    await flush();
    await flush();

    expect(logs.length).toBe(1);
    expect(logs[0]!.category).toBe("erreur");
    const report = calls.find((call) => call.url === "/api/player/playback");
    expect(report).toBeDefined();
    expect(JSON.parse(String(report!.body))).toEqual({
      entryId: "q_1",
      positionSec: 0,
      status: "ended",
    });
  });
});
