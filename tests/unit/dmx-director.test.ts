/**
 * Tests du directeur DMX (issue #146).
 *
 * Le directeur est pur : chaque test construit une frame et un patch minimal,
 * puis lit l'univers attendu sans matériel. Les cas figés sont ceux des
 * critères d'acceptation, plus les règles d'écriture (adresses, bornes,
 * immuabilité).
 */

import { describe, expect, test } from "bun:test";

import { hslToRgbw } from "../../src/core/dmx/color";
import { direct, type DirectorInput } from "../../src/core/dmx/director";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import type { ChannelSlot, Fixture, FixtureCategory, Patch } from "../../src/core/dmx/types";
import { TUNING } from "../../src/core/dmx/tuning";
import type { FrameState } from "../../src/core/families/types";
import type { Palette } from "../../src/core/show";
import { DEFAULT_SETTINGS, type RenderSettings } from "../../src/types";

function palette(overrides: Partial<Palette> = {}): Palette {
  return { name: "test", hue: 200, accent: 20, spread: 40, saturation: 0.8, lightness: 0.6, ...overrides };
}

function frame(overrides: Partial<FrameState> = {}): FrameState {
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
      palette: palette(),
      intensity: 0.8,
      fadeIn: 1,
      fadeOut: 1,
      mood: "pulse",
      role: "couplet",
      reason: "ouverture",
    },
    palette: palette(),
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
    ...overrides,
  };
}

function settings(overrides: Partial<RenderSettings> = {}): RenderSettings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

function placement(
  position: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 },
): Fixture["placement"] {
  return {
    position,
    orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 180, tiltRangeDeg: 180 },
    invert: { pan: false, tilt: false },
  };
}

function fixture(
  id: string,
  category: FixtureCategory,
  channels: ChannelSlot[],
  options: { colorWheel?: Fixture["colorWheel"]; placement?: Fixture["placement"] } = {},
): Fixture {
  const result: Fixture = { id, name: id, category, channels, placement: placement() };
  if (options.colorWheel !== undefined) result.colorWheel = options.colorWheel;
  if (options.placement !== undefined) result.placement = options.placement;
  return result;
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

function run(overrides: Partial<DirectorInput> = {}): Uint8Array {
  return direct({
    frame: frame(),
    settings: settings(),
    patch: createEmptyPatch(),
    ...overrides,
  });
}

/** Dimmer attendu, recalculé depuis la formule de la spécification. */
function expectedDimmer01(f: FrameState): number {
  const base = Math.min(1, Math.max(0, f.intensity / TUNING.intensityScale));
  const energy = Math.min(1, Math.max(0, f.energy));
  const chorus = Math.min(1, Math.max(0, f.chorus ?? 0));
  return Math.min(1, base * (TUNING.dimmerFloor + TUNING.dimmerGain * energy) + TUNING.chorusBoost * chorus);
}

function expectedDimmer(f: FrameState): number {
  return Math.round(255 * expectedDimmer01(f));
}

/** Wash RGBW à quatre canaux à partir de `start`. */
function rgbwWash(id: string, start: number): Fixture {
  return fixture(id, "wash-fixe", [
    { address: start, fn: "rouge" },
    { address: start + 1, fn: "vert" },
    { address: start + 2, fn: "bleu" },
    { address: start + 3, fn: "blanc" },
    { address: start + 4, fn: "dimmer" },
  ]);
}

describe("direct : sécurité et override", () => {
  test("le blackout rend 512 octets à zéro", () => {
    const univers = run({ settings: settings({ blackout: true }) });

    expect(univers.length).toBe(512);
    expect(univers.every((value) => value === 0)).toBe(true);
  });

  test("le blackout prime sur un override", () => {
    const override = new Uint8Array(512).fill(200);
    const univers = run({ settings: settings({ blackout: true }), override });

    expect(univers.every((value) => value === 0)).toBe(true);
  });

  test("un override est recopié octet pour octet", () => {
    const override = new Uint8Array(512);
    for (let address = 0; address < override.length; address += 1) {
      override[address] = (address * 7) % 256;
    }

    const univers = run({ override });

    expect([...univers]).toEqual([...override]);
  });

  test("un override de mauvaise taille est refusé", () => {
    expect(() => run({ override: new Uint8Array(10) })).toThrow();
  });
});

describe("direct : couleur et dimmer", () => {
  test("l'indice 0 reçoit la teinte principale, l'indice 1 l'accent", () => {
    const f = frame({ palette: palette({ hue: 0, accent: 120, saturation: 1 }) });
    const univers = run({
      frame: f,
      patch: patchWith(rgbwWash("a", 1), rgbwWash("b", 11)),
    });

    const dimmer01 = expectedDimmer01(f);
    const primary = hslToRgbw(0, 1, TUNING.baseLightness + TUNING.lightnessGain * (f.intensity / TUNING.intensityScale));
    const accent = hslToRgbw(120, 1, TUNING.baseLightness + TUNING.lightnessGain * (f.intensity / TUNING.intensityScale));

    expect(univers[0]).toBe(Math.round(primary.r * dimmer01));
    expect(univers[1]).toBe(Math.round(primary.g * dimmer01));
    expect(univers[2]).toBe(Math.round(primary.b * dimmer01));
    expect(univers[3]).toBe(Math.round(primary.w * dimmer01));

    expect(univers[10]).toBe(Math.round(accent.r * dimmer01));
    expect(univers[11]).toBe(Math.round(accent.g * dimmer01));
    expect(univers[12]).toBe(Math.round(accent.b * dimmer01));
    expect(univers[13]).toBe(Math.round(accent.w * dimmer01));
  });

  test("une hausse d'énergie ne fait jamais baisser le dimmer", () => {
    const patch = patchWith(rgbwWash("a", 1));
    const low = run({ patch, frame: frame({ energy: 0.2 }) });
    const high = run({ patch, frame: frame({ energy: 0.9 }) });

    expect(high[4]).toBeGreaterThanOrEqual(low[4] ?? 0);
  });

  test("le refrain remonte le dimmer sans changer de couleur", () => {
    const patch = patchWith(rgbwWash("a", 1));
    const sans = run({ patch, frame: frame({ chorus: 0 }) });
    const avec = run({ patch, frame: frame({ chorus: 1 }) });

    expect(avec[4]).toBeGreaterThan(sans[4] ?? 0);
  });

  test("un appareil sans canal de couleur écrit quand même son dimmer", () => {
    const univers = run({
      patch: patchWith(
        fixture("strobe", "strobe", [
          { address: 1, fn: "dimmer" },
          { address: 2, fn: "strobe" },
        ]),
      ),
    });

    expect(univers[0]).toBe(expectedDimmer(frame()));
    expect(univers[1]).toBe(0);
  });

  test("une roue de couleurs reçoit un cran, jamais une valeur interpolée", () => {
    const wheel = [
      { slot: 0, hue: 0 },
      { slot: 10, hue: 120 },
      { slot: 20, hue: 240 },
    ];
    const univers = run({
      frame: frame({ palette: palette({ hue: 118, saturation: 1 }) }),
      patch: patchWith(
        fixture("lyre", "lyre", [
          { address: 1, fn: "couleur" },
          { address: 2, fn: "dimmer" },
        ], { colorWheel: wheel }),
      ),
    });

    expect(univers[0]).toBe(10);
  });

  test("une lyre utilise sa roue plutôt que son segment blanc", () => {
    const univers = run({
      frame: frame({ palette: palette({ hue: 200, saturation: 1 }) }),
      patch: patchWith(
        fixture("lyre", "lyre", [
          { address: 1, fn: "couleur" },
          { address: 2, fn: "blanc" },
          { address: 3, fn: "dimmer" },
        ], {
          colorWheel: [
            { slot: 0, hue: 0 },
            { slot: 20, hue: 200 },
          ],
        }),
      ),
    });

    expect(univers[0]).toBe(20);
    expect(univers[1]).toBe(0);
  });
});

describe("direct : mouvement", () => {
  test("une lyre reçoit un pan et un tilt, un wash fixe non", () => {
    const f = frame({ beatIndex: 4 });
    const univers = run({
      frame: f,
      patch: patchWith(
        fixture("lyre", "lyre", [
          { address: 1, fn: "pan" },
          { address: 2, fn: "tilt" },
          { address: 3, fn: "dimmer" },
        ]),
        fixture("wash", "wash-fixe", [
          { address: 11, fn: "pan" },
          { address: 12, fn: "tilt" },
          { address: 13, fn: "dimmer" },
        ]),
      ),
    });

    expect(univers[0]).toBeGreaterThan(0);
    expect(univers[1]).toBeGreaterThan(0);
    expect(univers[10]).toBe(0);
    expect(univers[11]).toBe(0);
  });

  test("la montée lève le tilt, l'impact l'abaisse", () => {
    const lyre = fixture("lyre", "lyre", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
    ]);

    const neutre = run({ patch: patchWith(lyre), frame: frame({ build: 0, drop: 0 }) });
    const montee = run({ patch: patchWith(lyre), frame: frame({ build: 1, drop: 0 }) });
    const impact = run({ patch: patchWith(lyre), frame: frame({ build: 0, drop: 1 }) });

    expect(montee[1]).toBeGreaterThan(neutre[1] ?? 0);
    expect(impact[1]).toBeLessThan(neutre[1] ?? 0);
  });
});

describe("direct : règles d'écriture", () => {
  test("deux appels identiques donnent les mêmes octets", () => {
    const input = {
      frame: frame(),
      settings: settings(),
      patch: patchWith(rgbwWash("b", 1), rgbwWash("a", 11)),
    };

    expect([...direct(input)]).toEqual([...direct(input)]);
  });

  test("l'ordre du patch ne change pas l'univers", () => {
    const a = rgbwWash("a", 1);
    const b = rgbwWash("b", 11);

    expect([...direct({ frame: frame(), settings: settings(), patch: patchWith(a, b) })]).toEqual([
      ...direct({ frame: frame(), settings: settings(), patch: patchWith(b, a) }),
    ]);
  });

  test("deux canaux d'appareils différents sur une même adresse lèvent une erreur", () => {
    const patch = patchWith(
      fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }]),
      fixture("b", "wash-fixe", [{ address: 1, fn: "dimmer" }]),
    );

    expect(() => run({ patch })).toThrow();
  });

  test("une adresse hors de 1..512 lève une erreur", () => {
    const patch = patchWith(fixture("a", "wash-fixe", [{ address: 513, fn: "dimmer" }]));

    expect(() => run({ patch })).toThrow();
  });

  test("les entrées ne sont pas modifiées", () => {
    const f = frame();
    const patch = patchWith(rgbwWash("b", 1), rgbwWash("a", 11));
    const beforeFrame = structuredClone(f);
    const beforePatch = structuredClone(patch);

    direct({ frame: f, settings: settings(), patch });

    expect(f).toEqual(beforeFrame);
    expect(patch).toEqual(beforePatch);
  });

  test("min, max et inversion sont appliqués à chaque canal", () => {
    const univers = run({
      patch: patchWith(
        fixture("a", "wash-fixe", [
          { address: 1, fn: "dimmer", min: 100, max: 200 },
          { address: 2, fn: "blanc", invert: true },
        ]),
      ),
      frame: frame({ intensity: 0, energy: 0 }),
    });

    expect(univers[0]).toBeGreaterThanOrEqual(100);
    expect(univers[0]).toBeLessThanOrEqual(200);
    expect(univers[1]).toBe(255);
  });

  test("toutes les valeurs écrites restent dans 0..255", () => {
    const univers = run({
      patch: patchWith(
        rgbwWash("a", 1),
        fixture("b", "wash-fixe", [{ address: 20, fn: "dimmer", min: 0, max: 300 }]),
      ),
    });

    for (const value of univers) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(255);
    }
  });
});
