/**
 * Test d'intégration du raccord de playlist dans `startSyncedShow`.
 *
 * On appelle la vraie méthode greffée sur `App`, avec un DOM minimal et des
 * interruptions de boucle neutralisées : le chemin complet de décision, de
 * capture de l'image tenue et de création du fondu est exercé.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { holdForCachedTrack } from "../../src/core/trackGap";
import { ABRUPT_CHAIN_CROSSFADE_MS, CHAIN_CROSSFADE_MS } from "../../src/core/trackTransition";
import type { EndingPlan } from "../../src/core/lyrics";
import type { Analysis } from "../../src/types";
import { DEFAULT_SETTINGS } from "../../src/types";
import { fakeContext } from "../support/fake_canvas";

const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

function fakeElement() {
  return {
    hidden: false,
    textContent: "",
    classList: { toggle: () => undefined, add: () => undefined, remove: () => undefined },
    setAttribute: () => undefined,
    addEventListener: () => undefined,
  };
}

function fakeCanvas(): HTMLCanvasElement {
  const context = fakeContext().ctx;
  return {
    width: 640,
    height: 360,
    clientWidth: 640,
    clientHeight: 360,
    getContext: () => context,
  } as unknown as HTMLCanvasElement;
}

function analysis(): Analysis {
  return {
    schema: 2,
    duration: 30,
    tempo: 120,
    beatCount: 60,
    beatPeriod: 0.5,
    beats: [0, 0.5, 1],
    onsets: [],
    energy: [[0, 0.4], [30, 0.6]],
    bass: [[0, 0.4], [30, 0.6]],
    mid: [[0, 0.4], [30, 0.6]],
    high: [[0, 0.2], [30, 0.4]],
    sections: [],
    builds: [],
  };
}

function ending(kind: EndingPlan["kind"]): EndingPlan {
  return { kind, source: "analyse", contentEnd: 26, start: 27, blackAt: 30 };
}

async function buildApp(options: {
  gapKey: string;
  transitionMode: "black" | "crossfade";
  endingKind: EndingPlan["kind"];
}) {
  Object.defineProperty(globalThis, "document", {
    value: {
      getElementById: () => fakeElement(),
      createElement: () => {
        const canvas = fakeCanvas();
        return canvas;
      },
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, "window", {
    value: {
      setInterval: () => 1,
      clearInterval: () => undefined,
      setTimeout: () => 1,
      clearTimeout: () => undefined,
    },
    configurable: true,
  });
  const { App } = await import("../../src/browser/app");
  const app = Object.create(App.prototype) as Record<string, unknown> & {
    crossfade: { from: string; to: string; durationMs: number; active: boolean } | null;
    startSyncedShow: (
      analysis: Analysis,
      initialMs: number,
      title: string,
      state?: undefined,
      colorKey?: string,
    ) => Promise<void>;
  };
  const stops: string[] = [];
  const snapshotCanvas = fakeCanvas();
  Object.assign(app, {
    canvas: fakeCanvas(),
    ctx: fakeContext().ctx,
    audio: { pause: () => undefined },
    settings: { ...DEFAULT_SETTINGS },
    reducedMotion: false,
    quality: 1,
    frame: 0,
    view: null,
    plan: null,
    gapHold: options.gapKey === "" ? null : holdForCachedTrack(Date.now(), options.gapKey),
    transitionMode: options.transitionMode,
    liveMode: false,
    syncedMode: false,
    syncedView: null,
    syncedPlan: { ending: ending(options.endingKind) },
    syncedTitle: "Morceau précédent",
    syncedStartMs: 0,
    syncedStartedAtEpoch: 0,
    syncedRaf: 0,
    syncedTimer: null,
    syncedLatencyMs: 0,
    syncedPaused: false,
    syncDriftMs: 0,
    syncProbe: { reset: () => undefined },
    pendingPlanAt: null,
    pendingSynced: null,
    pendingAnalysisKey: "",
    trackTimings: null,
    debugSync: {
      phase: "SHOW_SYNCED",
      source: "",
      playerTitle: "",
      expectedTitle: "",
      playerMs: 0,
      showMs: 0,
      driftMs: 0,
      latencyMs: 0,
      attempts: 0,
      match: "",
      correlation: null,
      audioOffsetMs: null,
      resyncAt: 0,
    },
    crossfade: null,
    transitionStart: 0,
    startSyncedLoop: () => undefined,
    markSynced: () => undefined,
    watchLyricsAlignment: () => undefined,
    resize: () => undefined,
    stopLoop: () => undefined,
    stopLiveMode: () => stops.push("live-mode"),
    stopLiveRender: () => stops.push("live-render"),
    startCrossfade: () => {
      throw new Error("le direct ne doit pas servir de couche sortante");
    },
    beginTransition: () => {
      throw new Error("aucune ouverture depuis le noir en enchaînement direct");
    },
    snapshot: () => snapshotCanvas,
    debug: () => undefined,
    effectiveReduced: () => false,
  });
  return { app, stops, snapshotCanvas, App };
}

afterEach(() => {
  if (originalDocument === undefined) Reflect.deleteProperty(globalThis, "document");
  else Object.defineProperty(globalThis, "document", originalDocument);
  if (originalWindow === undefined) Reflect.deleteProperty(globalThis, "window");
  else Object.defineProperty(globalThis, "window", originalWindow);
});

describe("startSyncedShow : enchaînement d'une piste en cache", () => {
  test("enchaîne depuis l'image tenue, sans direct ni ouverture depuis le noir", async () => {
    const { app, stops } = await buildApp({
      gapKey: "Suivante|Artiste",
      transitionMode: "crossfade",
      endingKind: "decay",
    });
    await app.startSyncedShow(analysis(), 4000, "Suivante", undefined, "Suivante|Artiste");

    expect(app.crossfade).not.toBeNull();
    expect(app.crossfade?.from).toBe("snapshot");
    expect(app.crossfade?.to).toBe("show");
    expect(app.crossfade?.durationMs).toBe(CHAIN_CROSSFADE_MS);
    expect(app.crossfade?.active).toBe(true);
    expect(app.liveMode).toBe(false);
    expect(stops).toEqual(["live-mode", "live-render"]);
    expect(app.transitionStart).toBe(0);
    expect(app.gapHold).toBeNull();
    expect(app.syncedMode).toBe(true);
  });

  test("raccourcit le fondu quand le morceau précédent finit de façon abrupte", async () => {
    const { app } = await buildApp({
      gapKey: "Suivante|Artiste",
      transitionMode: "black",
      endingKind: "abrupt",
    });
    await app.startSyncedShow(analysis(), 4000, "Suivante", undefined, "Suivante|Artiste");

    expect(app.crossfade?.from).toBe("snapshot");
    expect(app.crossfade?.durationMs).toBe(ABRUPT_CHAIN_CROSSFADE_MS);
    expect(app.liveMode).toBe(false);
  });

  test("sans attente de piste en cache, le comportement d'entrée reste celui du mode choisi", async () => {
    const { app } = await buildApp({
      gapKey: "",
      transitionMode: "black",
      endingKind: "decay",
    });
    const before = { beginCalled: false };
    app.beginTransition = () => {
      before.beginCalled = true;
    };
    app.transitionStart = 0;
    await app.startSyncedShow(analysis(), 4000, "Morceau", undefined, "Morceau|Artiste");

    expect(before.beginCalled).toBe(true);
    expect(app.crossfade).toBeNull();
    expect(app.gapHold).toBeNull();
  });
});
