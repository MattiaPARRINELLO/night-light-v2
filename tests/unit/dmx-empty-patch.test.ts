/**
 * Patch vide et sortie DMX.
 *
 * Le serveur maintient le dernier univers reçu : sans trame, supprimer le
 * dernier appareil laisserait les projecteurs allumés sur leurs anciennes
 * valeurs. Le show doit donc envoyer le noir, pas se taire.
 */

import { describe, expect, test } from "bun:test";

import { AppDmx } from "../../src/browser/app-dmx";
import { UNIVERSE_SIZE, createEmptyPatch } from "../../src/core/dmx/patch";
import type { FrameState } from "../../src/core/families/types";
import { DEFAULT_SETTINGS } from "../../src/types";

function frame(): FrameState {
  const palette = {
    name: "test",
    hue: 200,
    accent: 20,
    spread: 40,
    saturation: 0.8,
    lightness: 0.6,
  };
  return {
    t: 10,
    width: 100,
    height: 100,
    dpr: 1,
    scene: {
      index: 0,
      start: 0,
      end: 20,
      family: "beams",
      variant: "tunnel",
      backdrop: "waves",
      palette,
      intensity: 0.8,
      fadeIn: 1,
      fadeOut: 1,
      mood: "pulse",
      role: "couplet",
      reason: "ouverture",
    },
    palette,
    energy: 0.8,
    bass: 0.8,
    mid: 0.5,
    high: 0.5,
    beat: 0.9,
    beatPhase: 0,
    beatIndex: 3,
    build: 0,
    buildStrength: 0,
    drop: 0,
    beatAge: Infinity,
    dropAge: Infinity,
    surge: 0,
    intensity: 1,
    alpha: 1,
    reduced: false,
    quality: 1,
    seed: 1,
    frame: 0,
  };
}

describe("show sans appareil", () => {
  test("un patch vide envoie le noir, il ne se tait pas", () => {
    const sent: Uint8Array[] = [];
    let observer: ((image: FrameState) => void) | null = null;
    const app = new AppDmx(
      {
        setFrameObserver: (fn) => {
          observer = fn;
        },
      },
      {
        settings: () => DEFAULT_SETTINGS,
        transport: {
          connect: () => {},
          send: (values) => sent.push(new Uint8Array(values)),
          close: () => {},
        },
        loadPatch: () => createEmptyPatch(),
        loadPresets: () => [],
        loadActivePreset: () => null,
      },
    );

    app.start();
    expect(observer).not.toBeNull();
    observer!(frame());

    expect(sent).toHaveLength(1);
    expect(sent[0]).toHaveLength(UNIVERSE_SIZE);
    expect(sent[0]!.every((value) => value === 0)).toBe(true);
    app.stop();
  });
});
