/**
 * Tests de la grammaire solo DMX.
 *
 * Quand le patch ne contient qu'un appareil, les looks multi-appareils
 * dégénèrent en variations de dimmer. Le directeur joue alors un vocabulaire
 * temporel dédié, tiré par phrase avec la même règle que les looks, toujours
 * sans état ni aléa.
 */

import { describe, expect, test } from "bun:test";

import { mixHue, soloAmbientLook } from "../../src/core/dmx/ambient";
import { direct } from "../../src/core/dmx/director";
import {
  SOLO_LOOKS,
  SOLO_LOOK_NAMES,
  soloLookAt,
  soloLookForPhrase,
  soloLookIndexAt,
  type SoloLookName,
} from "../../src/core/dmx/looks";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import type { ChannelSlot, Fixture, FixtureCategory, Patch } from "../../src/core/dmx/types";
import { TUNING } from "../../src/core/dmx/tuning";
import type { FrameState } from "../../src/core/families/types";
import type { Palette } from "../../src/core/show";
import { DEFAULT_SETTINGS, type RenderSettings } from "../../src/types";

function palette(overrides: Partial<Palette> = {}): Palette {
  return {
    name: "test",
    hue: 0,
    accent: 120,
    spread: 40,
    saturation: 1,
    lightness: 0.6,
    ...overrides,
  };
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

function fixture(
  id: string,
  category: FixtureCategory,
  channels: ChannelSlot[],
  x: number,
): Fixture {
  return {
    id,
    name: id,
    category,
    channels,
    placement: {
      position: { x, y: 3, z: -4 },
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 180, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

function rgbwWash(id: string, x = 0): Fixture {
  return fixture(
    id,
    "wash-fixe",
    [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "vert" },
      { address: 3, fn: "bleu" },
      { address: 4, fn: "blanc" },
      { address: 5, fn: "dimmer" },
    ],
    x,
  );
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

/** Cherche une phrase qui tire le look solo demandé. */
function phraseFor(name: SoloLookName): { seed: number; phraseIndex: number } {
  for (let seed = 1; seed <= 60; seed += 1) {
    for (let phraseIndex = 0; phraseIndex < 30; phraseIndex += 1) {
      if (soloLookForPhrase(seed, 0, phraseIndex).name === name) {
        return { seed, phraseIndex };
      }
    }
  }
  throw new Error(`aucune phrase pour le look solo ${name}`);
}

describe("vocabulaire des looks solo", () => {
  test("les noms sont uniques et complets", () => {
    expect(new Set(SOLO_LOOK_NAMES).size).toBe(SOLO_LOOK_NAMES.length);
    expect(SOLO_LOOK_NAMES.length).toBe(SOLO_LOOKS.length);
    for (const name of ["pose", "pouls", "bascule", "derive", "respiration"]) {
      expect(SOLO_LOOK_NAMES).toContain(name as SoloLookName);
    }
  });

  test("ne rejoue jamais le même look solo deux phrases de suite", () => {
    for (const seed of [1, 7, 42]) {
      for (const sceneIndex of [0, 2]) {
        for (let phraseIndex = 1; phraseIndex <= 80; phraseIndex += 1) {
          const state = soloLookAt({ seed, sceneIndex, phraseIndex, beatInPhrase: 8 });

          expect(state.current.name).not.toBe(state.previous.name);
        }
      }
    }
  });

  test("les cinq looks sortent réellement sur une plage de phrases", () => {
    const vus = new Set<SoloLookName>();
    for (let phraseIndex = 0; phraseIndex < 80; phraseIndex += 1) {
      vus.add(soloLookForPhrase(7, 2, phraseIndex).name);
    }

    expect([...vus].sort()).toEqual([...SOLO_LOOK_NAMES].sort());
  });

  test("le tirage solo reste déterministe et fond depuis la phrase précédente", () => {
    const input = { seed: 7, sceneIndex: 2, beatInPhrase: 0.75, phraseIndex: 4 };
    expect(soloLookAt(input)).toEqual(soloLookAt(input));
    expect(soloLookIndexAt(7, 2, 4)).toBe(soloLookIndexAt(7, 2, 4));

    const debut = soloLookAt({ ...input, phraseIndex: 0, beatInPhrase: 0 });
    expect(debut.mix).toBe(1);
    expect(debut.previous.name).toBe(debut.current.name);

    const transition = soloLookAt({ ...input, phraseIndex: 4, beatInPhrase: 0 });
    expect(transition.mix).toBe(0);
    expect(transition.previous.name).not.toBe(transition.current.name);
  });
});

describe("soloAmbientLook", () => {
  const base = frame({ beatIndex: 4, beatPhase: 0.5 });

  test("chaque look solo a une sortie distincte en teinte ou en niveau", () => {
    const sorties = SOLO_LOOK_NAMES.map((pattern) =>
      JSON.stringify(soloAmbientLook({ frame: base, hue: 200, pattern })),
    );
    expect(new Set(sorties).size).toBe(SOLO_LOOK_NAMES.length);
  });

  test("pose garde la teinte principale et un niveau moderé", () => {
    const look = soloAmbientLook({ frame: base, hue: 200, pattern: "pose" });
    expect(look.hue).toBeCloseTo(200, 9);
    expect(look.dimmerScale).toBe(1);
  });

  test("pouls frappe sur le temps puis retombe sans s'éteindre", () => {
    const temps = soloAmbientLook({
      frame: frame({ beatIndex: 4, beatPhase: 0 }),
      hue: 200,
      pattern: "pouls",
    });
    const creux = soloAmbientLook({
      frame: frame({ beatIndex: 4, beatPhase: 0.5 }),
      hue: 200,
      pattern: "pouls",
    });
    expect(temps.dimmerScale).toBeCloseTo(1, 9);
    expect(creux.dimmerScale).toBeLessThan(temps.dimmerScale);
    expect(creux.dimmerScale).toBeGreaterThanOrEqual(TUNING.soloPulseFloor);
  });

  test("bascule alterne teinte principale et accent, franche en énergie haute", () => {
    const haute = (beatIndex: number) =>
      soloAmbientLook({
        frame: frame({ beatIndex, beatPhase: 0, energy: 1 }),
        hue: 0,
        pattern: "bascule",
      });
    expect(haute(0).hue).toBeCloseTo(0, 9);
    expect(haute(TUNING.soloFlipBeats).hue).toBeCloseTo(120, 9);
    expect(haute(TUNING.soloFlipBeats * 2).hue).toBeCloseTo(0, 9);
  });

  test("bascule fond en douceur quand l'énergie est calme", () => {
    const calme = frame({ beatIndex: TUNING.soloFlipBeats, beatPhase: 0, energy: 0.1 });
    const debut = soloAmbientLook({ frame: calme, hue: 0, pattern: "bascule" });
    const plusTard = soloAmbientLook({
      frame: { ...calme, beatPhase: 0.75 },
      hue: 0,
      pattern: "bascule",
    });

    expect(debut.hue).toBeCloseTo(0, 9);
    expect(plusTard.hue).not.toBeCloseTo(0, 0);
    expect(plusTard.hue).not.toBeCloseTo(120, 0);
    expect(mixHue(0, 120, 0.5)).toBeCloseTo(60, 9);
  });

  test("dérive fait tourner la teinte lentement sur sa période", () => {
    const a = soloAmbientLook({
      frame: frame({ beatIndex: TUNING.soloDriftBeats / 4, beatPhase: 0 }),
      hue: 200,
      pattern: "derive",
    });
    const b = soloAmbientLook({
      frame: frame({ beatIndex: (TUNING.soloDriftBeats * 3) / 4, beatPhase: 0 }),
      hue: 200,
      pattern: "derive",
    });
    expect(a.hue).toBeCloseTo(200 + TUNING.soloMonoDriftHueDeg, 6);
    expect(b.hue).toBeCloseTo(200 - TUNING.soloMonoDriftHueDeg, 6);
  });

  test("la dérive reste bornée à la dominante sur toute une section", () => {
    const dominante = 200;
    let maxEcart = 0;
    for (let beat = 0; beat < 64; beat += 0.25) {
      const look = soloAmbientLook({
        frame: frame({ beatIndex: beat, beatPhase: 0 }),
        hue: dominante,
        pattern: "derive",
      });
      const ecart = Math.abs((((look.hue - dominante + 540) % 360) - 180));
      maxEcart = Math.max(maxEcart, ecart);
    }
    // Amplitude mono dédiée : visible en couplet, toujours bornée à la palette.
    // La clé partagée soloDriftHueDeg ne bouge pas pour les autres grammaires.
    expect(maxEcart).toBeLessThanOrEqual(30);
    expect(maxEcart).toBeCloseTo(TUNING.soloMonoDriftHueDeg, 0);
    expect(TUNING.soloMonoDriftHueDeg).toBeGreaterThan(TUNING.soloDriftHueDeg);
    expect(TUNING.soloDriftHueDeg).toBeLessThanOrEqual(15);
  });

  test("respiration monte et descend sur sa période", () => {
    const haut = soloAmbientLook({
      frame: frame({ beatIndex: 0, beatPhase: 0 }),
      hue: 200,
      pattern: "respiration",
    });
    const bas = soloAmbientLook({
      frame: frame({ beatIndex: TUNING.soloBreathBeats / 2, beatPhase: 0 }),
      hue: 200,
      pattern: "respiration",
    });
    expect(haut.dimmerScale).toBeCloseTo(1, 9);
    expect(bas.dimmerScale).toBeCloseTo(TUNING.soloBreathFloor, 9);
  });
});

describe("direct : grammaire solo", () => {
  test("un seul appareil ne reçoit plus de chenillard décalé par sa position", () => {
    // Cette frame tire le look multi-appareils chenillard : avec un seul
    // appareil, sa position ne doit plus décaler le motif.
    const f = frame({ beatIndex: 10, beatPhase: 0.25, energy: 0.8, seed: 1 });
    const gauche = direct({
      frame: f,
      settings: settings(),
      patch: patchWith(rgbwWash("seule", -3)),
    });
    const droite = direct({
      frame: f,
      settings: settings(),
      patch: patchWith(rgbwWash("seule", 3)),
    });

    expect([...gauche]).toEqual([...droite]);
  });

  test("les cinq looks solo produisent des univers DMX distincts", () => {
    const univers = SOLO_LOOK_NAMES.map((name) => {
      const { seed, phraseIndex } = phraseFor(name);
      // Douzième temps : le fondu d'entrée est fini et la bascule est sur sa
      // seconde moitié, donc la teinte d'accent.
      const beat = phraseIndex * 16 + 12;
      const f = frame({
        seed,
        phraseIndex,
        phraseBeats: 16,
        beatIndex: beat,
        beatInPhrase: 12,
        beatPhase: 0.5,
        palette: palette({ hue: 0, accent: 120, saturation: 1 }),
      });
      return direct({
        frame: f,
        settings: settings(),
        patch: patchWith(rgbwWash("seule")),
      }).slice(0, 5);
    });

    const cles = univers.map((canaux) => [...canaux].join(","));
    expect(new Set(cles).size).toBe(SOLO_LOOK_NAMES.length);
  });

  test("une même frame solo redonne toujours le même univers", () => {
    const f = frame({
      seed: 7,
      phraseIndex: 2,
      beatInPhrase: 3,
      beatIndex: 35,
      beatPhase: 0.35,
      palette: palette({ hue: 200, accent: 20, saturation: 0.8 }),
    });
    const patch = patchWith(rgbwWash("seule"));
    const entree = { frame: f, settings: settings(), patch };

    const premier = direct(entree);
    // Un autre appel entre les deux ne doit laisser aucun état.
    direct({ frame: frame({ seed: 9, beatIndex: 77 }), settings: settings(), patch });
    expect([...direct(entree)]).toEqual([...premier]);
  });
});
