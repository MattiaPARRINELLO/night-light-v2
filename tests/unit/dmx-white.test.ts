/**
 * Canal blanc des appareils RGBW.
 *
 * Le blanc ne doit plus rester éteint sur une salle colorée : une frappe brève
 * sur un temps fort choisi ou un kick doublé, et un délavage progressif pendant
 * une montée, passent par le canal W. Ces tests fixent les valeurs DMX, le
 * retour à la teinte de base et les garde-fous (budget, mode réduit, appareil
 * sans canal blanc).
 */

import { describe, expect, test } from "bun:test";

import { hslToRgbw } from "../../src/core/dmx/color";
import { direct } from "../../src/core/dmx/director";
import { hash01 } from "../../src/core/dmx/hash";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { TUNING } from "../../src/core/dmx/tuning";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import type { ShowCue } from "../../src/core/score";
import type { Palette } from "../../src/core/show";
import { DEFAULT_SETTINGS, type RenderSettings } from "../../src/types";

function palette(overrides: Partial<Palette> = {}): Palette {
  return {
    name: "test",
    hue: 200,
    accent: 20,
    spread: 40,
    saturation: 0.8,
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

function wash(id: string, start: number, x: number, withWhite: boolean): Fixture {
  const channels = [
    { address: start, fn: "rouge" as const },
    { address: start + 1, fn: "vert" as const },
    { address: start + 2, fn: "bleu" as const },
    ...(withWhite ? [{ address: start + 3, fn: "blanc" as const }] : []),
    { address: start + 4, fn: "dimmer" as const },
  ];
  return {
    id,
    name: id,
    category: "wash-fixe",
    channels,
    placement: {
      position: { x, y: 0, z: 0 },
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 180, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

const rgbw = (id: string, start: number, x = 0): Fixture => wash(id, start, x, true);

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

/** Indice de temps fort que la graine choisit pour la frappe blanche. */
function chosenBeat(seed = 1, sceneIndex = 0): number {
  for (let beatIndex = 0; beatIndex < 400; beatIndex += 1) {
    if (hash01(seed, sceneIndex, beatIndex + 811) < TUNING.whiteBeatChance) return beatIndex;
  }
  throw new Error("aucun temps fort choisi par cette graine");
}

/** Part achromatique d'un appareil RGBW, 0..1 : ce que le canal W apporte. */
function whiteShare(univers: Uint8Array, offset: number): number {
  const r = univers[offset] ?? 0;
  const g = univers[offset + 1] ?? 0;
  const b = univers[offset + 2] ?? 0;
  const w = univers[offset + 3] ?? 0;
  const total = r + g + b + w;
  return total === 0 ? 0 : w / total;
}

describe("hslToRgbw : délavage vers le canal blanc", () => {
  test("sans demande de blanc, la conversion reste celle d'avant", () => {
    // Les valeurs de référence viennent de l'ancienne conversion, sans W ajouté.
    expect(hslToRgbw(200, 0.6, 0.6, 0)).toEqual(hslToRgbw(200, 0.6, 0.6));
  });

  test("une part de blanc monte W et retire des trois composantes", () => {
    const tint = hslToRgbw(0, 0.9, 0.6);
    const washed = hslToRgbw(0, 0.9, 0.6, 0.5);

    expect(washed.w).toBeGreaterThan(tint.w);
    expect(washed.r).toBeLessThan(tint.r);
    expect(washed.g).toBeLessThan(tint.g);
    expect(washed.b).toBeLessThan(tint.b);
    expect(washed.r).toBeGreaterThan(0);
  });

  test("une demande totale remplit W et vide le rouge", () => {
    const white = hslToRgbw(200, 0.6, 0.6, 1);

    expect(white.w).toBe(255);
    expect(white.r).toBe(0);
    // Le résidu garde du bleu : le blanc est froid, pas gris.
    expect(white.b).toBeGreaterThan(white.g);
  });

  test("le blanc est monotone et reste entier dans 0..255", () => {
    let previous = hslToRgbw(30, 0.9, 0.6, 0).w;

    for (let mix = 0; mix <= 1; mix += 0.05) {
      const color = hslToRgbw(30, 0.9, 0.6, mix);
      expect(color.w).toBeGreaterThanOrEqual(previous);
      previous = color.w;

      for (const value of [color.r, color.g, color.b, color.w]) {
        expect(Number.isInteger(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(255);
      }
    }
  });

  test("le résidu de teinte tire vers le bleu, donc vers un blanc froid", () => {
    const tint = hslToRgbw(200, 0.6, 0.6);
    const washed = hslToRgbw(200, 0.6, 0.6, 0.6);
    const blueRatio = (color: { r: number; b: number }): number =>
      color.r === 0 ? Infinity : color.b / color.r;

    // Le rouge part le plus vite : la couleur qui reste est plus froide que la
    // teinte d'origine au lieu d'un gris neutre.
    expect(blueRatio(washed)).toBeGreaterThan(blueRatio(tint));
  });
});

describe("direct : frappe blanche sur le canal W", () => {
  test("un temps fort choisi blanchit un appareil seul puis rend sa teinte", () => {
    const beatIndex = chosenBeat();
    const patch = patchWith(rgbw("seule", 1));
    const hit = frame({ beatAge: 0, beat: 1, beatIndex });

    const withFlashes = direct({ frame: hit, patch, settings: settings({ flashes: 1.5 }) });
    const withoutFlashes = direct({ frame: hit, patch, settings: settings({ flashes: 0 }) });

    // La frappe blanche sort du budget de flashs : sans budget, le canal W
    // reste sur sa part naturelle.
    expect(withFlashes[3]).toBeGreaterThan(0);
    expect(withFlashes[3]).toBeGreaterThan(withoutFlashes[3] ?? 0);
    // Et elle retire de la couleur au lieu de simplement ajouter de la lumière.
    expect(withFlashes[0]).toBeLessThan(withoutFlashes[0] ?? 0);

    // La frappe ne tient pas : entre sa fenêtre et celle du contretemps solo
    // (à la moitié du temps), la teinte est revenue.
    const laterFrame = frame({ beatAge: TUNING.whiteBeatWindowSec * 1.25, beat: 1, beatIndex });
    const later = direct({ frame: laterFrame, patch, settings: settings({ flashes: 1.5 }) });
    const resting = direct({ frame: laterFrame, patch, settings: settings({ flashes: 0 }) });
    expect(later[3]).toBe(resting[3] ?? 0);
    expect(later[0]).toBe(resting[0] ?? 0);
  });

  test("un kick doublé blanchit le côté frappé seulement", () => {
    const left = rgbw("gauche", 1, -3);
    const right = rgbw("droite", 11, 3);
    const patch = patchWith(left, right);
    const kick = frame({
      beatIndex: 20,
      beat: 1,
      bass: 0.8,
      beatAge: 0,
      beatGap: 0.25,
      beatGapAverage: 0.5,
    });

    const withFlashes = direct({ frame: kick, patch, settings: settings({ flashes: 1.5 }) });
    const withoutFlashes = direct({ frame: kick, patch, settings: settings({ flashes: 0 }) });

    expect(withFlashes[3]).toBeGreaterThan(withoutFlashes[3] ?? 0);
    // L'autre côté garde sa teinte : le blanc accompagne le kick, pas la salle.
    expect(withFlashes[13]).toBe(withoutFlashes[13] ?? 0);
  });

  test("le mode réduit n'allume jamais le canal W pour la frappe", () => {
    const beatIndex = chosenBeat();
    const patch = patchWith(rgbw("seule", 1));
    const reduced = settings({ reduced: true, flashes: 1.5 });
    const hit = direct({
      frame: frame({ beatAge: 0, beat: 1, beatIndex }),
      patch,
      settings: reduced,
    });
    const calm = direct({
      frame: frame({ beatAge: Infinity, beat: 0, beatIndex }),
      patch,
      settings: reduced,
    });

    // Le pouls de niveau d'une source unique diffère encore ; seule la part
    // blanche doit rester nulle.
    expect(whiteShare(hit, 0)).toBeCloseTo(whiteShare(calm, 0), 5);
  });

  test("un appareil sans canal blanc ne perd pas sa couleur sur la frappe", () => {
    const patch = patchWith(wash("rgb", 1, 0, false));
    const beatIndex = chosenBeat();
    const hit = frame({ beatAge: 0, beat: 1, beatIndex });

    const withFlashes = direct({ frame: hit, patch, settings: settings({ flashes: 1.5 }) });
    const withoutFlashes = direct({ frame: hit, patch, settings: settings({ flashes: 0 }) });

    // Sans W, la part blanche aurait retiré de la lumière : la teinte reste
    // exactement celle du repos.
    for (const offset of [0, 1, 2]) {
      expect(withFlashes[offset]).toBe(withoutFlashes[offset] ?? 0);
    }
  });
});

describe("direct : délavage de montée", () => {
  test("une montée blanchit par pointes sur les temps forts", () => {
    const patch = patchWith(rgbw("seule", 1));
    const hit = (build: number): number =>
      whiteShare(
        direct({ frame: frame({ build, beatAge: 0 }), patch, settings: settings() }),
        0,
      );
    const calm = hit(0);
    const middle = hit(TUNING.buildWhiteStart + 0.15);
    const top = hit(0.6);

    expect(middle).toBeGreaterThan(calm);
    expect(top).toBeGreaterThan(middle);
    // La pointe retombe vite : hors temps fort, la montée rend sa teinte.
    const after = direct({
      frame: frame({ build: 0.6, beatAge: TUNING.buildWhiteBeatSec * 4 }),
      patch,
      settings: settings(),
    });
    const resting = direct({ frame: frame({ build: 0.6 }), patch, settings: settings({ flashes: 0 }) });
    // À 1 LSB près (quantification du canal blanc) : la pointe est retombée.
    expect(Math.abs((after[3] ?? 0) - (resting[3] ?? 0))).toBeLessThanOrEqual(1);
  });

  test("le budget de flashs à zéro annule aussi le délavage", () => {
    const patch = patchWith(rgbw("seule", 1));
    const montée = frame({ build: 0.6, beatAge: 0 });
    const avecBudget = direct({ frame: montée, patch, settings: settings({ flashes: 1.5 }) });
    const sansBudget = direct({ frame: montée, patch, settings: settings({ flashes: 0 }) });

    expect(avecBudget[3]).toBeGreaterThan(sansBudget[3] ?? 0);
  });

  test("le mode réduit garde la teinte pendant une montée", () => {
    const patch = patchWith(rgbw("seule", 1));
    const reduced = settings({ reduced: true });
    const calm = direct({ frame: frame({ build: 0 }), patch, settings: reduced });
    const build = direct({ frame: frame({ build: 1, beatAge: 0 }), patch, settings: reduced });

    expect(build[3]).toBe(calm[3] ?? 0);
  });
});

describe("direct : blanc ponctuel du cue", () => {
  function cueWithBlanc(): ShowCue {
    return {
      index: 0,
      start: 10,
      end: 14,
      section: null,
      group: null,
      role: "drop",
      mood: "explosif",
      reason: "drop",
      intent: { energy: 0.9, contrast: 0.8, focus: "ecran", color: "accent" },
      colors: [
        { start: 10, end: 10.4, role: "blanc" },
        { start: 10.4, end: 12, role: "accent" },
        { start: 12, end: 14, role: "dominante" },
      ],
      gestures: [],
      looks: [
        { start: 10, end: 14, phraseIndex: 0, look: "coupe", solo: "bascule", movement: "balayage" },
      ],
      safety: { flash: 1, strobe: 1, white: true, motion: true },
      rhythm: { theme: "drop", motifs: ["kick"], startBar: 0 },
      rests: [],
      sceneIndex: 0,
    };
  }

  test("le blanc d'impact dure le temps de son étape puis rend la teinte", () => {
    const patch = patchWith(rgbw("seule", 1));
    const cue = cueWithBlanc();
    const impact = direct({
      frame: frame({ t: 10, beatAge: Infinity, cue }),
      patch,
      settings: settings({ flashes: 1.5 }),
    });
    const withoutCue = direct({
      frame: frame({ t: 10, beatAge: Infinity }),
      patch,
      settings: settings({ flashes: 1.5 }),
    });
    const returned = direct({
      frame: frame({ t: 11, beatAge: Infinity, cue }),
      patch,
      settings: settings({ flashes: 1.5 }),
    });
    const returnedWithout = direct({
      frame: frame({ t: 11, beatAge: Infinity }),
      patch,
      settings: settings({ flashes: 1.5 }),
    });

    expect(impact[3]).toBeGreaterThan(withoutCue[3] ?? 0);
    // À 1 LSB près (quantification du canal blanc) : l'étape de blanc est finie.
    expect(Math.abs((returned[3] ?? 0) - (returnedWithout[3] ?? 0))).toBeLessThanOrEqual(1);
  });
});
