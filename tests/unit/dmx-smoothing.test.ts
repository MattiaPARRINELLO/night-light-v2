/**
 * Lissage du niveau et de la couleur dans `AppDmx`.
 *
 * Le directeur réécrit chaque canal à chaque image : sans filtre, un changement
 * de scène ou de palette saute d'une valeur à l'autre. Un faux transport et une
 * horloge injectable suffisent à observer la transition, sans matériel.
 */

import { describe, expect, test } from "bun:test";

import { AppDmx, fixtureIsDark } from "../../src/browser/app-dmx";
import { direct } from "../../src/core/dmx/director";
import { dominantHue } from "../../src/core/dmx/screenColor";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import type { Palette, Scene } from "../../src/core/show";
import { DEFAULT_SETTINGS, type RenderSettings } from "../../src/types";

const PALETTE: Palette = {
  name: "test",
  hue: 270,
  accent: 30,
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

/** Un PAR dont seul le dimmer est lu : le lissage n'a qu'un canal à suivre. */
function wash(id: string, address: number): Fixture {
  return {
    id,
    name: id,
    category: "wash-fixe",
    channels: [{ address, fn: "dimmer" }],
    placement: {
      position: { x: 0, y: 3, z: 0 },
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 180, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

/** Wash RGBW à cinq canaux, pour lire la teinte écrite par le directeur. */
function rgbwWash(id: string, address: number): Fixture {
  return {
    ...wash(id, address),
    channels: [
      { address, fn: "rouge" },
      { address: address + 1, fn: "vert" },
      { address: address + 2, fn: "bleu" },
      { address: address + 3, fn: "blanc" },
      { address: address + 4, fn: "dimmer" },
    ],
  };
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

/** Teinte lue sur les canaux RVB d'un univers, en degrés. */
function hueOf(univers: Uint8Array, offset: number): number {
  const r = univers[offset] ?? 0;
  const g = univers[offset + 1] ?? 0;
  const b = univers[offset + 2] ?? 0;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return -1;
  const d = max - min;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

/**
 * Monte `AppDmx` sur un faux transport, horloge à 40 Hz.
 *
 * `send` copie l'univers : le directeur réutilise le même tampon d'une image à
 * l'autre, le garder tel quel ne raconterait rien de la transition.
 */
function startApp(
  patch: Patch,
  settings: RenderSettings,
  screenHue: () => number | null = () => null,
) {
  let observer: ((frame: FrameState) => void) | null = null;
  let now = 0;
  const sent: Uint8Array[] = [];
  const app = new AppDmx(
    {
      setFrameObserver: (next) => {
        observer = next;
      },
    },
    {
      settings: () => settings,
      now: () => now,
      transport: {
        connect: () => {},
        send: (univers) => sent.push(Uint8Array.from(univers)),
        close: () => {},
      },
      loadPatch: () => patch,
      loadPresets: () => [],
      loadActivePreset: () => null,
      screenHue,
    },
  );
  app.start();
  return {
    app,
    sent,
    emit: (image: FrameState): void => {
      now += 25;
      observer?.(image);
    },
  };
}

describe("lissage du niveau", () => {
  test("un saut de niveau arrive sur plusieurs images", () => {
    const patch = patchWith(wash("par", 1));
    const settings: RenderSettings = { ...DEFAULT_SETTINGS, flashes: 0 };
    const fort = frame({ intensity: 1.2, energy: 0.9 });
    const doux = frame({ intensity: 0.2, energy: 0.1 });
    const { app, sent, emit } = startApp(patch, settings);

    const cible = (image: FrameState): number =>
      direct({ frame: image, settings, patch })[0] ?? 0;

    emit(fort);
    const haut = sent[0]?.[0] ?? 0;
    emit(doux);

    // Le canal descend, mais pas encore jusqu'à la cible : le fondu se voit.
    const milieu = sent[1]?.[0] ?? 0;
    expect(milieu).toBeLessThan(haut);
    expect(milieu).toBeGreaterThan(cible(doux));

    for (let index = 0; index < 40; index += 1) emit(doux);
    expect(sent.at(-1)?.[0]).toBe(cible(doux));

    app.stop();
  });

  test("le blackout n'est jamais retardé par le filtre", () => {
    const patch = patchWith(wash("par", 1));
    const allume = startApp(patch, { ...DEFAULT_SETTINGS, flashes: 0 });

    allume.emit(frame({ intensity: 1.2, energy: 0.9 }));
    allume.app.stop();

    const noir = startApp(patch, {
      ...DEFAULT_SETTINGS,
      flashes: 0,
      blackout: true,
    });
    noir.emit(frame({ intensity: 1.2, energy: 0.9 }));

    // Le blackout écrit une ambiance fixe : le premier envoi la contient déjà.
    expect(noir.sent[0]?.[0]).toBe(direct({
      frame: frame({ intensity: 1.2, energy: 0.9 }),
      settings: { ...DEFAULT_SETTINGS, flashes: 0, blackout: true },
      patch,
    })[0]);

    noir.app.stop();
  });

  test("un strobe garde ses coupures nettes", () => {
    const patch = patchWith(wash("par", 1));
    const settings: RenderSettings = { ...DEFAULT_SETTINGS, flashes: 1.5 };
    const { app, sent, emit } = startApp(patch, settings);

    // Un fond bas, puis l'impact : un filtre garderait un niveau intermédiaire,
    // la porte du strobe doit au contraire passer telle quelle.
    emit(frame({ intensity: 0.2, energy: 0.1 }));
    const impact = frame({ t: 20, drop: 1, dropAge: 0.25, intensity: 1.2, energy: 0.8 });
    emit(impact);

    expect(sent[1]?.[0]).toBe(direct({ frame: impact, settings, patch })[0] ?? 0);

    app.stop();
  });
});

test("un strobe matériel ne fait pas sauter la couleur du wash", () => {
  const par: Fixture = {
    ...wash("par", 1),
    channels: [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "vert" },
      { address: 3, fn: "bleu" },
      { address: 4, fn: "dimmer" },
      { address: 5, fn: "strobe" },
    ],
  };
  const patch = patchWith(par);
  const settings: RenderSettings = { ...DEFAULT_SETTINGS, flashes: 1.5 };
  const { app, sent, emit } = startApp(patch, settings);

  emit(frame({ intensity: 0.2, energy: 0.1 }));
  const avant = sent[0]?.[0] ?? 0;
  const impact = frame({ t: 20, drop: 1, dropAge: 0.25, intensity: 1.2, energy: 0.8 });
  emit(impact);
  const cible = direct({ frame: impact, settings, patch })[0] ?? 0;
  const apres = sent[1]?.[0] ?? 0;

  // Le canal strobe porte le clignotement : la couleur RVB du wash, elle, glisse
  // au lieu de sauter d'une image à l'autre.
  if (cible !== avant) {
    expect(apres).not.toBe(cible);
    expect(Math.abs(apres - cible)).toBeLessThan(Math.abs(avant - cible));
  }

  app.stop();
});

/** Écart le plus court entre deux teintes, de 0 à 180 degrés. */
function hueGap(a: number, b: number): number {
  return Math.abs(((a - b + 540) % 360) - 180);
}

describe("lissage de la teinte du mur", () => {
  // Phrase 1, graine 2 : look poursuite, l'accent ne s'applique pas. Seule la
  // teinte mesurée sur le mur décide de la couleur.
  const image = frame({ beatIndex: 16, seed: 2 });

  test("la teinte mesurée est lissée avant d'entrer dans le directeur", () => {
    const patch = patchWith(rgbwWash("par", 1));
    const settings: RenderSettings = { ...DEFAULT_SETTINGS, flashes: 0 };
    let measured = 270;
    const { app, sent, emit } = startApp(patch, settings, () => measured);

    for (let index = 0; index < 10; index += 1) emit(image);
    measured = 240;
    emit(image);

    // La teinte du mur a changé de 30°, la lampe n'a pas encore suivi.
    const apresUnPas = hueOf(sent.at(-1) ?? new Uint8Array(0), 0);
    expect(hueGap(apresUnPas, 240)).toBeGreaterThan(10);

    for (let index = 0; index < 80; index += 1) emit(image);
    const stabilisee = hueOf(sent.at(-1) ?? new Uint8Array(0), 0);

    // Une fois le filtre posé, la salle suit quand même le mur.
    expect(hueGap(stabilisee, 240)).toBeLessThan(6);

    app.stop();
  });

  test("un mur à deux couleurs dominantes ne fait pas sauter la lampe", () => {
    const patch = patchWith(rgbwWash("par", 1));
    const settings: RenderSettings = { ...DEFAULT_SETTINGS, flashes: 0 };
    let measured = 270;
    const { app, sent, emit } = startApp(patch, settings, () => measured);

    emit(image);
    for (let index = 0; index < 60; index += 1) {
      measured = index % 2 === 0 ? 30 : 270;
      emit(image);
    }

    // Sans filtre de teinte, la lampe sauterait de 240° d'une image à l'autre.
    let pire = 0;
    for (let index = 1; index < sent.length; index += 1) {
      const avant = hueOf(sent[index - 1] ?? new Uint8Array(0), 0);
      const apres = hueOf(sent[index] ?? new Uint8Array(0), 0);
      pire = Math.max(pire, hueGap(avant, apres));
    }
    expect(pire).toBeLessThan(20);

    app.stop();
  });

  test("un mur partagé entre rouge, vert et bleu retombe sur la palette", () => {
    const patch = patchWith(rgbwWash("par", 1));
    const settings: RenderSettings = { ...DEFAULT_SETTINGS, flashes: 0 };
    const pixels = [
      ...imageOf(255, 0, 0, 32),
      ...imageOf(0, 255, 0, 32),
      ...imageOf(0, 0, 255, 32),
    ];
    const { app, sent, emit } = startApp(patch, settings, () => dominantHue(pixels));

    for (let index = 0; index < 80; index += 1) emit(image);

    // Le mur n'a pas de teinte dominante stable : la lampe reste sur la palette
    // au lieu de traverser des teintes intermédiaires entre rouge, vert et bleu.
    for (const univers of sent) {
      const hue = hueOf(univers, 0);
      expect(hueGap(hue, PALETTE.hue)).toBeLessThan(12);
    }

    app.stop();
  });

  test("un mur mono-teinte stable est toujours suivi", () => {
    const patch = patchWith(rgbwWash("par", 1));
    const settings: RenderSettings = { ...DEFAULT_SETTINGS, flashes: 0 };
    const pixels = imageOf(0, 255, 0, 64);
    const { app, sent, emit } = startApp(patch, settings, () => dominantHue(pixels));

    for (let index = 0; index < 80; index += 1) emit(image);

    const hue = hueOf(sent.at(-1) ?? new Uint8Array(0), 0);
    expect(hueGap(hue, 120)).toBeLessThan(10);

    app.stop();
  });

  test("deux couleurs alternées ne produisent aucune teinte intermédiaire", () => {
    const patch = patchWith(rgbwWash("par", 1));
    const settings: RenderSettings = { ...DEFAULT_SETTINGS, flashes: 0 };
    let measured = 270;
    const { app, sent, emit } = startApp(patch, settings, () => measured);
    emit(image);

    for (let index = 0; index < 60; index += 1) {
      measured = index % 2 === 0 ? 30 : 270;
      emit(image);
    }

    // La cible stable reste la première teinte : la lampe ne glisse pas vers
    // une teinte absente de l'écran (cyan, orangé) en traversant le cercle.
    for (const univers of sent) {
      const hue = hueOf(univers, 0);
      expect(hueGap(hue, 270)).toBeLessThan(10);
    }

    app.stop();
  });

  test("deux teintes voisines d'une dizaine de degrés n'oscillent pas", () => {
    const patch = patchWith(rgbwWash("par", 1));
    const settings: RenderSettings = { ...DEFAULT_SETTINGS, flashes: 0 };
    let measured = 110;
    const { app, sent, emit } = startApp(patch, settings, () => measured);

    for (let index = 0; index < 60; index += 1) {
      measured = index % 2 === 0 ? 110 : 120;
      emit(image);
    }

    for (const univers of sent) {
      const hue = hueOf(univers, 0);
      expect(hueGap(hue, 110)).toBeLessThan(8);
    }

    app.stop();
  });

  test("un mur brièvement noir ou blanc garde la dernière teinte valide", () => {
    const patch = patchWith(rgbwWash("par", 1));
    const settings: RenderSettings = { ...DEFAULT_SETTINGS, flashes: 0 };
    let measured: number | null = 120;
    const { app, sent, emit } = startApp(patch, settings, () => measured);

    for (let index = 0; index < 20; index += 1) emit(image);
    measured = null;
    for (let index = 0; index < 5; index += 1) emit(image);

    // Un éclair blanc bref ne doit pas faire sauter la lampe sur la palette.
    const pendantEclair = hueOf(sent.at(-1) ?? new Uint8Array(0), 0);
    expect(hueGap(pendantEclair, 120)).toBeLessThan(10);

    for (let index = 0; index < 80; index += 1) emit(image);
    const apresMaintien = hueOf(sent.at(-1) ?? new Uint8Array(0), 0);
    expect(hueGap(apresMaintien, PALETTE.hue)).toBeLessThan(10);

    app.stop();
  });

  test("le plafond de vitesse de teinte tient même quand le strobe est actif", () => {
    const patch = patchWith(rgbwWash("par", 1));
    const settings: RenderSettings = { ...DEFAULT_SETTINGS, flashes: 1.5 };
    let measured: number | null = 0;
    const impact = frame({
      drop: 1,
      dropAge: 0.1,
      intensity: 1.2,
      energy: 0.8,
      beatIndex: 16,
      seed: 2,
    });
    const { app, sent, emit } = startApp(patch, settings, () => measured);

    for (let index = 0; index < 8; index += 1) emit(impact);
    measured = 180;
    for (let index = 0; index < 100; index += 1) emit(impact);

    let pire = 0;
    for (let index = 1; index < sent.length; index += 1) {
      const avant = hueOf(sent[index - 1] ?? new Uint8Array(0), 0);
      const apres = hueOf(sent[index] ?? new Uint8Array(0), 0);
      pire = Math.max(pire, hueGap(avant, apres));
    }
    expect(pire).toBeLessThan(8);

    app.stop();
  });
});

/** Pixels RGBA d'une couleur unie, comme ceux lus sur la vignette du canvas. */
function imageOf(r: number, g: number, b: number, count: number): number[] {
  const pixels: number[] = [];
  for (let index = 0; index < count; index += 1) pixels.push(r, g, b, 255);
  return pixels;
}


describe("move-in-black", () => {
  test("un appareil à dimmer est sombre quand son dimmer est éteint", () => {
    const fixture = wash("par", 1);
    const univers = new Uint8Array(512);

    expect(fixtureIsDark(univers, fixture)).toBe(true);
    univers[0] = 20;
    expect(fixtureIsDark(univers, fixture)).toBe(false);
  });

  test("un appareil sans dimmer suit ses composantes couleur", () => {
    const fixture = rgbwWash("rgb", 1);
    fixture.channels = fixture.channels.filter((channel) => channel.fn !== "dimmer");
    const univers = new Uint8Array(512);

    expect(fixtureIsDark(univers, fixture)).toBe(true);
    univers[2] = 40;
    expect(fixtureIsDark(univers, fixture)).toBe(false);
    univers[2] = 0;
    univers[3] = 30;
    expect(fixtureIsDark(univers, fixture)).toBe(false);
  });
});
