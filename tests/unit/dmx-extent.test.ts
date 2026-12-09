/**
 * Étendue DMX annoncée par le show.
 *
 * Le serveur n'écrit que les slots déclarés : `AppDmx` doit donc transmettre
 * l'étendue de son patch au transport, au démarrage puis quand le patch change.
 * Sans matériel : un faux transport enregistre les appels.
 */

import { describe, expect, test } from "bun:test";

import { AppDmx } from "../../src/browser/app-dmx";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import { DEFAULT_SETTINGS } from "../../src/types";

function wash(id: string, address: number): Fixture {
  return {
    id,
    name: id,
    category: "wash-fixe",
    channels: [{ address, fn: "dimmer" }],
    placement: {
      position: { x: 0, y: 3, z: 0 },
      orientation: {
        panZeroDeg: 0,
        tiltZeroDeg: 0,
        panRangeDeg: 540,
        tiltRangeDeg: 180,
      },
      invert: { pan: false, tilt: false },
    },
  };
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

/** Monte un AppDmx sur un faux transport qui note l'étendue déclarée. */
function startApp(patch: Patch) {
  const extents: number[] = [];
  const app = new AppDmx(
    { setFrameObserver: () => {} },
    {
      settings: () => DEFAULT_SETTINGS,
      transport: {
        connect: () => {},
        send: () => {},
        close: () => {},
        setExtent: (channels) => {
          extents.push(channels);
        },
      },
      loadPatch: () => patch,
      loadPresets: () => [],
      loadActivePreset: () => null,
    },
  );
  app.start();
  return { app, extents };
}

describe("étendue annoncée par AppDmx", () => {
  test("le démarrage déclare le dernier canal du patch", () => {
    const { app, extents } = startApp(patchWith(wash("a", 1), wash("b", 60)));

    expect(extents).toEqual([60]);
    app.stop();
  });

  test("un patch vide déclare un seul slot", () => {
    const { app, extents } = startApp(createEmptyPatch());

    expect(extents).toEqual([1]);
    app.stop();
  });

  test("un transport sans setExtent ne casse pas le démarrage", () => {
    const app = new AppDmx(
      { setFrameObserver: () => {} },
      {
        settings: () => DEFAULT_SETTINGS,
        transport: { connect: () => {}, send: () => {}, close: () => {} },
        loadPatch: () => patchWith(wash("a", 1)),
        loadPresets: () => [],
        loadActivePreset: () => null,
      },
    );

    expect(() => app.start()).not.toThrow();
    app.stop();
  });
});
