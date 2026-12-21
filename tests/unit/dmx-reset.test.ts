/**
 * Reset matériel des têtes mobiles entre deux morceaux.
 *
 * Le canal reset n'est pas piloté par le show : seul AppDmx le pulse à 255
 * pendant trois secondes quand un show calé laisse la main au live entre deux
 * pistes. Un enchaînement direct de piste en cache ne doit pas déclencher ce
 * reset au milieu du morceau suivant.
 */

import { describe, expect, test } from "bun:test";

import { AppDmx } from "../../src/browser/app-dmx";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { applyResetPulse, RESET_DMX_VALUE, RESET_PULSE_MS } from "../../src/core/dmx/reset";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import type { Palette, Scene } from "../../src/core/show";

const PALETTE: Palette = {
  name: "test",
  hue: 200,
  accent: 20,
  spread: 40,
  saturation: 0.8,
  lightness: 0.6,
};

function scene(): Scene {
  return {
    index: 0,
    start: 0,
    end: 60,
    family: "beams",
    variant: "tunnel",
    backdrop: "waves",
    palette: PALETTE,
    intensity: 0.8,
    fadeIn: 1,
    fadeOut: 1,
    mood: "pulse",
    role: "couplet",
    reason: "ouverture",
  };
}

function frame(overrides: Partial<FrameState> = {}): FrameState {
  return {
    t: 10,
    width: 100,
    height: 100,
    dpr: 1,
    scene: scene(),
    palette: PALETTE,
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
    intensity: 1.2,
    alpha: 1,
    reduced: false,
    quality: 1,
    seed: 1,
    frame: 0,
    ...overrides,
  };
}

function mobileWash(): Fixture {
  const template = TEMPLATES.find((entry) => entry.id === "wash-rgbw-11ch");
  if (template === undefined) throw new Error("gabarit wash mobile absent");
  return instantiateTemplate(template, 1, "wash-1");
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

describe("pulse de reset matériel", () => {
  test("éteint l'appareil à reset et met son canal reset à 255", () => {
    const fixture = mobileWash();
    const other: Fixture = {
      id: "par",
      name: "par",
      category: "wash-fixe",
      channels: [{ address: 20, fn: "dimmer" }],
      placement: fixture.placement,
    };
    const univers = new Uint8Array(512).fill(80);

    applyResetPulse(univers, patchWith(fixture, other));

    for (let address = 1; address <= 10; address += 1) {
      expect(univers[address - 1]).toBe(0);
    }
    expect(univers[10]).toBe(RESET_DMX_VALUE);
    expect(univers[19]).toBe(80);
  });

  test("AppDmx pulse au passage du show calé au live puis rend la main", () => {
    const patch = patchWith(mobileWash());
    const sent: Uint8Array[] = [];
    let observer: ((image: FrameState) => void) | null = null;
    let now = 0;
    const app = new AppDmx(
      {
        setFrameObserver: (next) => {
          observer = next;
        },
      },
      {
        now: () => now,
        transport: {
          connect: () => {},
          send: (values) => sent.push(new Uint8Array(values)),
          close: () => {},
        },
        loadPatch: () => patch,
        loadPresets: () => [],
        loadActivePreset: () => null,
      },
    );
    app.start();
    const emit = (image: FrameState): void => {
      now += 25;
      observer?.(image);
    };

    emit(frame({ live: false }));
    expect(sent.at(-1)![10]).toBe(0);

    emit(frame({ live: true }));
    expect(sent.at(-1)![10]).toBe(RESET_DMX_VALUE);
    expect(sent.at(-1)![3]).toBe(0);

    emit(frame({ live: true }));
    now += RESET_PULSE_MS - 100;
    emit(frame({ live: true }));
    expect(sent.at(-1)![10]).toBe(RESET_DMX_VALUE);

    now += 100;
    emit(frame({ live: true }));
    expect(sent.at(-1)![10]).toBe(0);
    expect(sent.at(-1)![3]).toBeGreaterThan(0);
    app.stop();
  });

  test("un enchaînement direct entre deux shows calés ne déclenche pas de reset", () => {
    const patch = patchWith(mobileWash());
    const sent: Uint8Array[] = [];
    let observer: ((image: FrameState) => void) | null = null;
    let now = 0;
    const app = new AppDmx(
      {
        setFrameObserver: (next) => {
          observer = next;
        },
      },
      {
        now: () => now,
        transport: {
          connect: () => {},
          send: (values) => sent.push(new Uint8Array(values)),
          close: () => {},
        },
        loadPatch: () => patch,
        loadPresets: () => [],
        loadActivePreset: () => null,
      },
    );
    app.start();
    const emit = (image: FrameState): void => {
      now += 25;
      observer?.(image);
    };

    emit(frame({ live: false }));
    emit(frame({ live: false, veilleuse: 0.12 }));
    emit(frame({ live: false }));
    expect(sent.every((univers) => univers[10] === 0)).toBe(true);
    app.stop();
  });
});
