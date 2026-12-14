/**
 * Tests multi-appareils du directeur DMX et du simulateur (issue #276).
 *
 * Un même morceau est joué sur des patches de 1, 2, 4 et 6 appareils ; les
 * lectures décodées passent par `computeDmxMetrics`, puis le simulateur dessine
 * la salle sans matériel pour vérifier que chaque appareil émet bien.
 */

import { describe, expect, test } from "bun:test";

import { dmxToDegrees } from "../../src/core/dmx/aim";
import { direct } from "../../src/core/dmx/director";
import {
  computeDmxMetrics,
  type DmxFixtureReading,
  type DmxSample,
  type DmxSide,
} from "../../src/core/dmx/metrics";
import { LOOK_NAMES, type CueLookStep } from "../../src/core/dmx/looks";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { spatialRoom } from "../../src/core/dmx/spatial";
import type { ShowCue } from "../../src/core/score";
import type { Fixture, Patch, Room } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import {
  SIMULATOR_HEIGHT,
  SIMULATOR_WIDTH,
  createSimulatorView,
  drawSimulator,
} from "../../src/dmx/simulator";
import type { Palette } from "../../src/core/show";
import { DEFAULT_SETTINGS } from "../../src/types";

const ROOM: Room = { width: 10, depth: 8, height: 4, trussHeight: 3.5 };
const WIDTHS: Record<number, number[]> = {
  1: [0],
  2: [-3, 3],
  4: [-4, -1.3, 1.3, 4],
  6: [-4.2, -2.5, -0.8, 0.8, 2.5, 4.2],
};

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

function lyre(id: string, x: number, base: number): Fixture {
  return {
    id,
    name: id,
    category: "lyre",
    channels: [
      { address: base, fn: "pan" },
      { address: base + 1, fn: "tilt" },
      { address: base + 2, fn: "dimmer" },
      { address: base + 3, fn: "rouge" },
      { address: base + 4, fn: "vert" },
      { address: base + 5, fn: "bleu" },
    ],
    placement: {
      position: { x, y: 3.5, z: -2 },
      mount: "pont",
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

function patchOf(count: 1 | 2 | 4 | 6): Patch {
  const fixtures = WIDTHS[count]!.map((x, index) => lyre(`lyre-${index}`, x, 1 + index * 8));
  return { ...createEmptyPatch(), room: { ...ROOM }, fixtures };
}

function sideLabel(side: "gauche" | "centre" | "droite"): DmxSide {
  return side;
}

function readingOf(patch: Patch, fixture: Fixture, universe: Uint8Array): DmxFixtureReading {
  const spatial = spatialRoom(patch).fixtures.find((entry) => entry.fixtureId === fixture.id);
  const value = (fn: Fixture["channels"][number]["fn"]): number => {
    const channel = fixture.channels.find((slot) => slot.fn === fn);
    return channel === undefined ? 0 : (universe[channel.address - 1] ?? 0);
  };
  const orientation = fixture.placement.orientation;
  const pan = dmxToDegrees(
    value("pan"),
    orientation.panZeroDeg,
    orientation.panRangeDeg,
    fixture.placement.invert.pan,
  );
  const tilt = dmxToDegrees(
    value("tilt"),
    orientation.tiltZeroDeg,
    orientation.tiltRangeDeg,
    fixture.placement.invert.tilt,
  );
  return {
    fixtureId: fixture.id,
    side: sideLabel(spatial?.side ?? "centre"),
    role: fixture.role ?? "ambiance",
    dimmer: value("dimmer") / 255,
    strobe: 0,
    panDeg: pan,
    tiltDeg: tilt,
  };
}

function samplesFor(patch: Patch): DmxSample[] {
  const samples: DmxSample[] = [];
  for (let beatIndex = 0; beatIndex < 32; beatIndex += 2) {
    const current = frame({
      beatIndex,
      beatPhase: 0.25,
      energy: 0.75,
      seed: 1,
    });
    const universe = direct({ frame: current, settings: DEFAULT_SETTINGS, patch });
    samples.push({
      time: beatIndex * 0.5,
      fixtures: patch.fixtures.map((fixture) => readingOf(patch, fixture, universe)),
    });
  }
  return samples;
}

function cueWithLook(look: CueLookStep["look"]): ShowCue {
  const step: CueLookStep = {
    start: 0,
    end: 20,
    phraseIndex: 0,
    look,
    solo: "pose",
    movement: "balayage",
  };
  return {
    index: 0,
    start: 0,
    end: 20,
    section: null,
    group: null,
    role: "refrain",
    mood: "explosif",
    reason: "ouverture",
    intent: { energy: 0.8, contrast: 0.7, focus: "ecran", color: "accent" },
    colors: [{ start: 0, end: 20, role: "accent" }],
    gestures: [],
    looks: [step],
    variation: null,
    safety: { flash: 1, strobe: 1, white: true, motion: true },
    rhythm: { theme: "refrain", motifs: ["kick"], startBar: 0 },
    rests: [],
    sceneIndex: 0,
  };
}

describe("directeur multi-appareils", () => {
  test("le rang spatial ne dépend pas des identifiants", () => {
    const left = { ...lyre("z", -3, 1) };
    const right = { ...lyre("a", 3, 11) };
    const patchA: Patch = { ...createEmptyPatch(), room: { ...ROOM }, fixtures: [left, right] };
    const patchB: Patch = {
      ...createEmptyPatch(),
      room: { ...ROOM },
      fixtures: [{ ...lyre("a", -3, 1) }, { ...lyre("z", 3, 11) }],
    };
    const current = frame({ beatIndex: 5, beatPhase: 0.25, seed: 1 });

    const resultA = direct({ frame: current, settings: DEFAULT_SETTINGS, patch: patchA });
    const resultB = direct({ frame: current, settings: DEFAULT_SETTINGS, patch: patchB });

    expect([...resultB]).toEqual([...resultA]);
  });

  test("le résultat ne dépend pas de l'ordre du patch", () => {
    const patch = patchOf(4);
    const shuffled: Patch = { ...patch, fixtures: [patch.fixtures[2]!, patch.fixtures[0]!, patch.fixtures[3]!, patch.fixtures[1]!] };
    const current = frame({ beatIndex: 9, beatPhase: 0.5, seed: 2 });

    expect([
      ...direct({ frame: current, settings: DEFAULT_SETTINGS, patch: shuffled }),
    ]).toEqual([...direct({ frame: current, settings: DEFAULT_SETTINGS, patch })]);
  });

  test("les métriques couvrent la salle et latéralisent sur 1, 2, 4 et 6 appareils", () => {
    for (const count of [1, 2, 4, 6] as const) {
      const patch = patchOf(count);
      const metrics = computeDmxMetrics(samplesFor(patch));

      expect(metrics.fixtureCount).toBe(count);
      expect(metrics.fixtures).toHaveLength(count);
      for (const fixture of metrics.fixtures) {
        expect(fixture.dimmerMean).toBeGreaterThan(0.02);
        expect(Number.isFinite(fixture.angularSpeedMeanDegPerSec)).toBe(true);
        expect(fixture.angularSpeedMeanDegPerSec).toBeGreaterThanOrEqual(0);
      }
      if (count === 1) {
        expect(metrics.sides.centre.frames).toBeGreaterThan(0);
        expect(metrics.sides.gauche.frames).toBe(0);
        expect(metrics.sides.droite.frames).toBe(0);
      } else {
        expect(metrics.sides.gauche.frames).toBeGreaterThan(0);
        expect(metrics.sides.droite.frames).toBeGreaterThan(0);
        expect(metrics.sides.gauche.dimmerMean).toBeGreaterThan(0);
        expect(metrics.sides.droite.dimmerMean).toBeGreaterThan(0);
      }
      expect(metrics.angularSpeedMaxDegPerSec).toBeLessThan(2000);
    }
  });

  test("la latéralisation n'est pas un miroir figé : les côtés diffèrent selon l'instant", () => {
    for (const count of [2, 4, 6] as const) {
      const samples = samplesFor(patchOf(count));
      const asymétrique = samples.some((sample) => {
        const left = sample.fixtures.filter((entry) => entry.side === "gauche");
        const right = sample.fixtures.filter((entry) => entry.side === "droite");
        const mean = (entries: readonly DmxFixtureReading[]): number =>
          entries.reduce((total, entry) => total + entry.dimmer, 0) / Math.max(1, entries.length);
        return Math.abs(mean(left) - mean(right)) > 0.005;
      });
      expect(asymétrique).toBe(true);
    }
  });

  test("un cue pilote chaque look sans casser les salles de 1, 2, 4 et 6 appareils", () => {
    for (const count of [1, 2, 4, 6] as const) {
      const patch = patchOf(count);
      for (const look of LOOK_NAMES) {
        const current = frame({
          beatIndex: 10,
          beatPhase: 0.25,
          energy: 0.75,
          seed: 1,
          cue: cueWithLook(look),
        });
        const universe = direct({ frame: current, settings: DEFAULT_SETTINGS, patch });
        expect(universe.length, `${count}/${look}`).toBe(512);
        expect([...universe].some((value) => value !== 0)).toBe(true);
        expect([...direct({ frame: current, settings: DEFAULT_SETTINGS, patch })]).toEqual([
          ...universe,
        ]);
      }
    }
  });

  test("deux appels identiques donnent le même univers sur chaque taille de patch", () => {
    for (const count of [1, 2, 4, 6] as const) {
      const patch = patchOf(count);
      const current = frame({ beatIndex: 12, beatPhase: 0.6, seed: 3 });
      expect([...direct({ frame: current, settings: DEFAULT_SETTINGS, patch })]).toEqual([
        ...direct({ frame: current, settings: DEFAULT_SETTINGS, patch }),
      ]);
    }
  });
});

interface FakeFill {
  composite: string;
}

/** Faux contexte minimal, suffisant pour le simulateur sans navigateur. */
function stubContext(): { ctx: CanvasRenderingContext2D; fills: FakeFill[]; rects: number } {
  const fills: FakeFill[] = [];
  let rects = 0;
  const gradient = { stops: [] as unknown[], addColorStop() {} };
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    save() {},
    restore() {},
    fillRect() {
      rects += 1;
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc() {},
    createLinearGradient() {
      return gradient;
    },
    createRadialGradient() {
      return gradient;
    },
    fill() {
      fills.push({ composite: ctx.globalCompositeOperation });
    },
    stroke() {},
    clip() {},
    transform() {},
    drawImage() {},
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    fills,
    get rects() {
      return rects;
    },
  };
}

describe("simulateur DMX multi-appareils", () => {
  test("la salle se dessine avec des faisceaux sur 1, 2, 4 et 6 appareils", () => {
    for (const count of [1, 2, 4, 6] as const) {
      const patch = patchOf(count);
      const current = frame({ beatIndex: 0, beatPhase: 0.1, seed: 1, energy: 0.8 });
      const universe = direct({ frame: current, settings: DEFAULT_SETTINGS, patch });
      const stub = stubContext();

      expect(() =>
        drawSimulator(
          stub.ctx,
          patch,
          universe,
          createSimulatorView(),
          SIMULATOR_WIDTH,
          SIMULATOR_HEIGHT,
        ),
      ).not.toThrow();

      const beams = stub.fills.filter((fill) => fill.composite === "lighter");
      expect(beams.length).toBeGreaterThanOrEqual(count);
      expect(stub.rects).toBeGreaterThanOrEqual(count + 1);
    }
  });
});
