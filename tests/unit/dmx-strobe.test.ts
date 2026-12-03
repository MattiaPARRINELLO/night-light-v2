/**
 * Tests de la couche strobe DMX.
 *
 * Le strobe ne doit pas être un métronome : il naît sur un drop, une montée,
 * un temps de refrain ou un passage chaud, change de style selon la graine et
 * respecte le mode réduit et le budget de flashs.
 */

import { describe, expect, test } from "bun:test";

import { hash01 } from "../../src/core/dmx/hash";
import {
  strobeChannelDmx,
  strobeFor,
  strobeGate,
  type StrobeStyle,
} from "../../src/core/dmx/strobe";
import type { FrameState } from "../../src/core/families/types";
import type { Palette, Scene } from "../../src/core/show";
import { DEFAULT_SETTINGS, type RenderSettings } from "../../src/types";

function palette(): Palette {
  return { name: "test", hue: 200, accent: 20, spread: 40, saturation: 0.8, lightness: 0.6 };
}

function scene(overrides: Partial<Scene> = {}): Scene {
  return {
    index: 0,
    start: 0,
    end: 20,
    family: "beams",
    variant: "tunnel",
    backdrop: "waves",
    palette: palette(),
    intensity: 0.8,
    fadeIn: 1,
    fadeOut: 1,
    mood: "pulse",
    role: "couplet",
    reason: "ouverture",
    ...overrides,
  };
}

function frame(overrides: Partial<FrameState> = {}): FrameState {
  return {
    t: 10,
    width: 100,
    height: 100,
    dpr: 1,
    scene: scene(),
    palette: palette(),
    energy: 0.8,
    bass: 0.8,
    mid: 0.5,
    high: 0.5,
    beat: 1,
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
    ...overrides,
  };
}

function settings(overrides: Partial<RenderSettings> = {}): RenderSettings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

function drop(overrides: Partial<FrameState> = {}): FrameState {
  return frame({
    drop: 1,
    dropAge: 0,
    scene: scene({ role: "drop", reason: "drop", mood: "explosif" }),
    ...overrides,
  });
}

describe("strobeFor : sources", () => {
  test("un drop déclenche un strobe fort", () => {
    const state = strobeFor(drop(), settings({ flashes: 1.5 }));

    expect(state.active).toBe(true);
    expect(state.intensity).toBeGreaterThan(0.6);
    expect(state.frequencyHz).toBeGreaterThanOrEqual(10);
  });

  test("sans drop, sans montée et sans refrain, rien ne claque", () => {
    const state = strobeFor(frame(), settings({ flashes: 1.5 }));

    expect(state.active).toBe(false);
  });

  test("la montée strobe de plus en plus vite", () => {
    const debut = strobeFor(
      frame({ build: 0.3, scene: scene({ role: "montee", reason: "build" }) }),
      settings({ flashes: 1.5 }),
    );
    const fin = strobeFor(
      frame({ build: 0.95, scene: scene({ role: "montee", reason: "build" }) }),
      settings({ flashes: 1.5 }),
    );

    expect(debut.frequencyHz).toBeLessThan(fin.frequencyHz);
    expect(fin.intensity).toBeGreaterThan(0);
  });

  test("le refrain ne claque pas à chaque temps, mais parfois", () => {
    let actifs = 0;
    for (let seed = 1; seed <= 40; seed += 1) {
      const state = strobeFor(
        frame({ chorus: 1, beat: 1, beatAge: 0, dropAge: Infinity, seed, beatIndex: 4 }),
        settings({ flashes: 1.5 }),
      );
      if (state.active) actifs += 1;
    }

    expect(actifs).toBeGreaterThan(0);
    // Un refrain qui claquerait partout serait un métronome.
    expect(actifs).toBeLessThan(40);
  });

  test("les passages chauds ont aussi des coups isolés", () => {
    let actifs = 0;
    for (let seed = 1; seed <= 40; seed += 1) {
      const state = strobeFor(
        frame({
          beat: 1,
          beatAge: 0,
          dropAge: Infinity,
          seed,
          beatIndex: 8,
          scene: scene({ role: "drop", mood: "explosif" }),
        }),
        settings({ flashes: 1.5 }),
      );
      if (state.active) actifs += 1;
    }

    expect(actifs).toBeGreaterThan(0);
  });
});

describe("strobeFor : variété et sécurité", () => {
  test("le style d'un drop change avec la graine", () => {
    const styles = new Set<StrobeStyle>();
    for (let seed = 1; seed <= 60; seed += 1) {
      styles.add(strobeFor(drop({ seed }), settings({ flashes: 1.5 })).style);
    }

    expect(styles.size).toBeGreaterThanOrEqual(3);
  });

  test("deux appels identiques donnent le même strobe", () => {
    const frameState = drop({ seed: 7 });
    expect(strobeFor(frameState, settings())).toEqual(strobeFor(frameState, settings()));
  });

  test("le mode réduit éteint tout", () => {
    expect(strobeFor(drop(), settings({ reduced: true })).active).toBe(false);
  });

  test("un budget de flashs nul éteint tout", () => {
    expect(strobeFor(drop(), settings({ flashes: 0 })).active).toBe(false);
  });

  test("un budget faible garde quand même un strobe audible", () => {
    const faible = strobeFor(drop(), settings({ flashes: 0.3 }));
    const plein = strobeFor(drop(), settings({ flashes: 1.5 }));

    expect(faible.active).toBe(true);
    expect(faible.intensity).toBeLessThan(plein.intensity);
  });

  test("un style coupe commence par un noir franc", () => {
    const coupe = (() => {
      for (let seed = 1; seed <= 80; seed += 1) {
        const state = strobeFor(drop({ seed, dropAge: 0.05 }), settings({ flashes: 1.5 }));
        if (state.style === "coupe") return state;
      }
      return null;
    })();

    expect(coupe).not.toBeNull();
    if (coupe === null) return;
    expect(coupe.blackout).toBe(true);
    expect(coupe.gate).toBe(0);
  });
});

describe("strobeGate et canal strobe", () => {
  test("le shutter s'ouvre et se ferme au rythme demandé", () => {
    const ouvert = strobeGate(0, 10);
    const ferme = strobeGate(0.06, 10);

    expect(ouvert).toBe(1);
    expect(ferme).toBe(0);
  });

  test("le canal strobe est croissant avec la fréquence", () => {
    expect(strobeChannelDmx(4)).toBe(0);
    expect(strobeChannelDmx(25)).toBe(255);
    expect(strobeChannelDmx(15)).toBeGreaterThan(strobeChannelDmx(8));
  });

  test("le hachage reste stable et borné", () => {
    expect(hash01(1, 2, 3)).toBe(hash01(1, 2, 3));
    expect(hash01(1, 2, 3)).not.toBe(hash01(1, 2, 4));
    expect(hash01(1, 2, 3)).toBeGreaterThanOrEqual(0);
    expect(hash01(1, 2, 3)).toBeLessThan(1);
  });
});
