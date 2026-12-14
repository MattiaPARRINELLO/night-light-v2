/**
 * Lissage du niveau et de la couleur dans `AppDmx`.
 *
 * Le directeur réécrit chaque canal à chaque image : sans filtre, un changement
 * de scène ou de palette saute d'une valeur à l'autre. Un faux transport et une
 * horloge injectable suffisent à observer la transition, sans matériel.
 */

import { describe, expect, test } from "bun:test";

import { AppDmx } from "../../src/browser/app-dmx";
import { direct } from "../../src/core/dmx/director";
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

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

/**
 * Monte `AppDmx` sur un faux transport, horloge à 40 Hz.
 *
 * `send` copie l'univers : le directeur réutilise le même tampon d'une image à
 * l'autre, le garder tel quel ne raconterait rien de la transition.
 */
function startApp(patch: Patch, settings: RenderSettings) {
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
