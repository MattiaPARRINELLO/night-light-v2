import { describe, expect, test } from "bun:test";

import { installControl } from "../../src/browser/app-control";
import type { Analysis } from "../../src/types";

function analysis(duration = 12): Analysis {
  return {
    schema: 2,
    duration,
    tempo: 120,
    meter: 4,
    beatCount: 24,
    beatPeriod: 0.5,
    beats: [0, 0.5, 1],
    onsets: [],
    pulses: [],
    energy: [[0, 0.5]],
    bass: [[0, 0.5]],
    mid: [[0, 0.5]],
    midLow: [[0, 0.5]],
    midHigh: [[0, 0.5]],
    high: [[0, 0.5]],
    sections: [],
    builds: [],
    drops: [],
  } as unknown as Analysis;
}

function fakeApp() {
  return {
    jobId: "",
    pendingTitle: "",
    pendingAnalysisKey: "",
    pendingAnalysis: null as Analysis | null,
    lastError: null,
    syncedMode: false,
    syncedTitle: "",
    view: null as unknown,
    tryAutoSyncedCalls: [] as string[],
    startShowCalls: [] as string[],
    updateLocalCalls: [] as string[],
    updateSyncedCalls: [] as string[],
    clearNotice() {},
    beginTrackTimings() {},
    applyJobTimings() {},
    debug() {},
    tryAutoSynced(title: string) {
      this.tryAutoSyncedCalls.push(title);
      return Promise.resolve();
    },
    startShow() {
      this.startShowCalls.push("start");
      this.view = {};
      return Promise.resolve();
    },
    updateLocalAnalysis(value: Analysis) {
      this.updateLocalCalls.push(value.duration.toFixed(1));
      return true;
    },
    updateSyncedAnalysis(value: Analysis) {
      this.updateSyncedCalls.push(value.duration.toFixed(1));
      return true;
    },
  };
}

const prototype: Record<string, unknown> = {};
installControl({ prototype } as never);
const receiveAnalysis = prototype.receiveAnalysis as (
  this: ReturnType<typeof fakeApp>,
  command: Record<string, unknown>,
) => void;

describe("analyse rapide reçue du dashboard", () => {
  test("une analyse partielle non locale tente la synchronisation tout de suite", () => {
    const app = fakeApp();
    receiveAnalysis.call(app, {
      type: "analysis-ready",
      jobId: "job-1",
      title: "Titre",
      artist: "Artiste",
      analysis: analysis(),
      partial: true,
    });

    expect(app.tryAutoSyncedCalls).toEqual(["Titre"]);
    expect(app.startShowCalls).toEqual([]);
  });

  test("une analyse partielle locale démarre le show local immédiatement", () => {
    const app = fakeApp();
    receiveAnalysis.call(app, {
      type: "analysis-ready",
      jobId: "job-local",
      title: "Titre",
      artist: "",
      analysis: analysis(),
      local: true,
      partial: true,
    });

    expect(app.startShowCalls).toEqual(["start"]);
  });

  test("l'analyse complète locale remplace le plan sans relancer le show", () => {
    const app = fakeApp();
    receiveAnalysis.call(app, {
      type: "analysis-ready",
      jobId: "job-local",
      title: "Titre",
      artist: "",
      analysis: analysis(),
      local: true,
      partial: true,
    });
    receiveAnalysis.call(app, {
      type: "analysis-ready",
      jobId: "job-local",
      title: "Titre",
      artist: "",
      analysis: analysis(12),
      local: true,
    });

    expect(app.startShowCalls).toEqual(["start"]);
    expect(app.updateLocalCalls).toEqual(["12.0"]);
  });

  test("l'analyse complète non locale met à jour un show synchronisé du même titre", () => {
    const app = fakeApp();
    app.syncedMode = true;
    app.syncedTitle = "Titre";
    receiveAnalysis.call(app, {
      type: "analysis-ready",
      jobId: "job-1",
      title: "Titre",
      artist: "Artiste",
      analysis: analysis(20),
    });

    expect(app.updateSyncedCalls).toEqual(["20.0"]);
    expect(app.tryAutoSyncedCalls).toEqual([]);
  });
});
