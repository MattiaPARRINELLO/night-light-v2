import { describe, expect, test } from "bun:test";

import { specialGestureAt, specialGestureTarget } from "../../src/core/dmx/signatures";
import { axisMotorBounds, dmxToDegrees } from "../../src/core/dmx/aim";
import { direct } from "../../src/core/dmx/director";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { TUNING } from "../../src/core/dmx/tuning";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import type { Scene } from "../../src/core/show";
import { DEFAULT_SETTINGS } from "../../src/types";

const PALETTE = {
  name: "gestes",
  hue: 200,
  accent: 320,
  spread: 120,
  saturation: 0.8,
  lightness: 0.6,
};

function mobile(id: string, address: number, x: number) {
  const fixture = instantiateTemplate(
    TEMPLATES.find((entry) => entry.id === "wash-rgbw-9ch")!,
    address,
    id,
  );
  fixture.placement.position = { x, y: 0, z: 0 };
  fixture.placement.orientation = {
    panZeroDeg: x < 0 ? 90 : -90,
    tiltZeroDeg: 16.7,
    panRangeDeg: 360,
    tiltRangeDeg: 180,
  };
  return fixture;
}

function patchOf(): Patch {
  return {
    ...createEmptyPatch(),
    zone: { area: { center: { x: 0, z: 0 }, radius: 3 }, dead: null, height: 1.6 },
    fixtures: [mobile("gauche", 1, -5), mobile("droite", 12, 5)],
  };
}

function patchOfMono(): Patch {
  return {
    ...createEmptyPatch(),
    zone: { area: { center: { x: 0, z: 0 }, radius: 3 }, dead: null, height: 1.6 },
    fixtures: [mobile("gauche", 1, -5)],
  };
}

function scene(
  index: number,
  start: number,
  end: number,
  mood: Scene["mood"],
  role: Scene["role"] = "couplet",
): Scene {
  return {
    index,
    start,
    end,
    family: "beams",
    variant: "tunnel",
    backdrop: "waves",
    palette: PALETTE,
    intensity: 0.8,
    fadeIn: 1,
    fadeOut: 1,
    mood,
    role,
    reason: "section",
  };
}

function frameAt(t: number, current: Scene, next?: Scene, seed = 3): FrameState {
  return {
    t,
    width: 128,
    height: 72,
    dpr: 1,
    scene: current,
    ...(next !== undefined ? { nextScene: next } : {}),
    palette: PALETTE,
    energy: 0.8,
    bass: 0.7,
    mid: 0.5,
    high: 0.4,
    beat: 0.6,
    beatPhase: 0.2,
    beatIndex: Math.floor(t * 2),
    beatGap: 0.5,
    beatGapAverage: 0.5,
    meterBeats: 4,
    phraseIndex: 0,
    beatInPhrase: 0,
    phraseBeats: 16,
    hat: 0,
    hatAge: Infinity,
    snare: 0,
    snareAge: Infinity,
    build: 0,
    buildStrength: 0,
    drop: 0,
    beatAge: 0.05,
    dropAge: Infinity,
    surge: 0,
    intensity: 1,
    alpha: 1,
    reduced: false,
    quality: 1,
    seed,
    frame: 0,
  } as FrameState;
}

function seedFor(
  current: Scene,
  next: Scene,
  kind: string,
): { seed: number; frame: FrameState } {
  for (let seed = 0; seed < 200; seed += 1) {
    const frame = frameAt(9.5, current, next, seed);
    const gesture = specialGestureAt(frame);
    if (gesture?.kind === kind) return { seed, frame };
  }
  throw new Error(`aucune graine pour le geste ${kind}`);
}

function channel(univers: Uint8Array, fixture: Patch["fixtures"][number], fn: string): number {
  const slot = fixture.channels.find((entry) => entry.fn === fn);
  return slot === undefined ? 0 : (univers[slot.address - 1] ?? 0);
}

function tiltDeg(univers: Uint8Array, fixture: Patch["fixtures"][number]): number {
  const orientation = fixture.placement.orientation;
  const bounds = axisMotorBounds(orientation, "tilt");
  return dmxToDegrees(
    channel(univers, fixture, "tilt"),
    bounds.minDeg,
    bounds.spanDeg,
    fixture.placement.invert.tilt,
  );
}

describe("gestes blancs de transition", () => {
  const before = scene(0, 0, 10, "pulse");

  test("n'annonce pas de geste blanc avant une scène sombre", () => {
    const dark = scene(1, 10, 16, "sombre");
    expect(specialGestureAt(frameAt(9, before, dark))).toBeNull();
    expect(specialGestureAt(frameAt(9.5, before, dark))).toBeNull();
    expect(specialGestureAt(frameAt(10, dark))).toBeNull();
  });

  test("supprime l'éventail quand une scène sombre précède le drop", () => {
    const dark = scene(0, 0, 10, "sombre");
    const drop = scene(1, 10, 18, "explosif", "drop");
    expect(specialGestureAt(frameAt(9, dark, drop))).toBeNull();
    expect(specialGestureAt(frameAt(9.5, dark, drop))).toBeNull();
  });

  test("choisit un geste selon la section à venir et la graine", () => {
    const drop = scene(1, 10, 18, "explosif", "drop");
    const refrain = scene(1, 10, 18, "explosif", "refrain");
    const montee = scene(1, 10, 18, "pulse", "montee");
    const dropKinds = new Set<string>();
    const refrainKinds = new Set<string>();
    for (let seed = 0; seed < 50; seed += 1) {
      const dropGesture = specialGestureAt(frameAt(9.5, before, drop, seed));
      const refrainGesture = specialGestureAt(frameAt(9.5, before, refrain, seed));
      expect(dropGesture?.progress).toBe(0.5);
      expect(refrainGesture?.progress).toBe(0.5);
      dropKinds.add(dropGesture?.kind ?? "");
      refrainKinds.add(refrainGesture?.kind ?? "");
    }
    expect(dropKinds).toEqual(new Set(["eventail", "ciseau"]));
    expect(refrainKinds).toEqual(new Set(["plongee", "balayage"]));
    expect(specialGestureAt(frameAt(9.5, before, montee))).toEqual({
      kind: "helice",
      progress: 0.5,
    });
    expect(specialGestureAt(frameAt(8.8, before, drop))).toBeNull();
  });

  test("la course du geste part vite puis ralentit en arrivant", () => {
    const patch = patchOf();
    const fixture = patch.fixtures[1]!;
    const gesture = (progress: number) => ({ kind: "eventail" as const, progress });
    const bottom = specialGestureTarget(patch, fixture, gesture(0));
    const early = specialGestureTarget(patch, fixture, gesture(0.1));
    const mid = specialGestureTarget(patch, fixture, gesture(0.5));
    const late = specialGestureTarget(patch, fixture, gesture(0.9));
    const top = specialGestureTarget(patch, fixture, gesture(1));
    const startJump = Math.abs(early.y - bottom.y);
    const endJump = Math.abs(top.y - late.y);
    expect(startJump).toBeGreaterThan(endJump * 4);
    expect(mid.y).toBeGreaterThan((bottom.y + top.y) / 2 + 0.1);
  });

  test("l'éventail ouvre les lyres en blanc vers le plafond avant un drop", () => {
    const patch = patchOf();
    const drop = scene(1, 10, 18, "explosif", "drop");
    const { seed } = seedFor(before, drop, "eventail");
    const start = direct({
      frame: frameAt(9, before, drop, seed),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const late = direct({
      frame: frameAt(9.9, before, drop, seed),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const level = Math.round(255 * TUNING.specialGestureWhiteLevel);
    for (const fixture of patch.fixtures) {
      expect(channel(start, fixture, "dimmer")).toBe(level);
      expect(channel(start, fixture, "blanc")).toBe(level);
      expect(channel(late, fixture, "dimmer")).toBe(level);
      expect(channel(late, fixture, "blanc")).toBe(level);
      expect(tiltDeg(late, fixture)).toBeGreaterThan(tiltDeg(start, fixture) + 4);
    }
  });

  test("la plongée descend les lyres en blanc du plafond vers le centre bas avant un refrain", () => {
    const patch = patchOf();
    const refrain = scene(1, 10, 18, "explosif", "refrain");
    const { seed } = seedFor(before, refrain, "plongee");
    const start = direct({
      frame: frameAt(9, before, refrain, seed),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const late = direct({
      frame: frameAt(9.9, before, refrain, seed),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const level = Math.round(255 * TUNING.specialGestureWhiteLevel);
    for (const fixture of patch.fixtures) {
      expect(channel(start, fixture, "dimmer")).toBe(level);
      expect(channel(start, fixture, "blanc")).toBe(level);
      expect(channel(late, fixture, "dimmer")).toBe(level);
      expect(channel(late, fixture, "blanc")).toBe(level);
      expect(tiltDeg(late, fixture)).toBeLessThan(tiltDeg(start, fixture) - 2);
    }
  });

  test("en mono, l'éventail monte droit au centre", () => {
    const patch = patchOfMono();
    const fixture = patch.fixtures[0]!;
    const mid = specialGestureTarget(patch, fixture, { kind: "eventail", progress: 0.5 });
    const top = specialGestureTarget(patch, fixture, { kind: "eventail", progress: 1 });
    expect(mid.x).toBe(0);
    expect(top.x).toBe(0);
    expect(top.y).toBeGreaterThan(mid.y);
  });

  test("le ciseau traverse la scène en diagonale et se croise au centre", () => {
    const patch = patchOf();
    const [left, right] = patch.fixtures;
    const l0 = specialGestureTarget(patch, left!, { kind: "ciseau", progress: 0 });
    const r0 = specialGestureTarget(patch, right!, { kind: "ciseau", progress: 0 });
    const l1 = specialGestureTarget(patch, left!, { kind: "ciseau", progress: 1 });
    const r1 = specialGestureTarget(patch, right!, { kind: "ciseau", progress: 1 });
    expect(l0.x).toBeLessThan(0);
    expect(r0.x).toBeGreaterThan(0);
    expect(l1.x).toBeGreaterThan(0);
    expect(r1.x).toBeLessThan(0);
    expect(l1.y).toBeGreaterThan(l0.y);
    expect(r1.y).toBeGreaterThan(r0.y);
  });

  test("le balayage traverse la scène en couleur, pas en blanc", () => {
    const patch = patchOf();
    const fixture = patch.fixtures[0]!;
    const start = specialGestureTarget(patch, fixture, { kind: "balayage", progress: 0 });
    const end = specialGestureTarget(patch, fixture, { kind: "balayage", progress: 1 });
    expect((end.x - start.x) * (fixture.placement.position.x >= 0 ? 1 : -1)).toBeLessThan(0);
    const refrain = scene(1, 10, 18, "explosif", "refrain");
    const { seed } = seedFor(before, refrain, "balayage");
    const univers = direct({
      frame: frameAt(9.5, before, refrain, seed),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    for (const item of patch.fixtures) {
      expect(channel(univers, item, "dimmer")).toBe(
        Math.round(255 * TUNING.specialGestureWhiteLevel),
      );
      expect(channel(univers, item, "blanc")).toBeLessThan(20);
      expect(
        channel(univers, item, "rouge") + channel(univers, item, "vert") + channel(univers, item, "bleu"),
      ).toBeGreaterThan(0);
    }
  });

  test("l'hélice tourne autour du centre en gagnant de la hauteur", () => {
    const patch = patchOf();
    const fixture = patch.fixtures[1]!;
    const at = (progress: number) =>
      specialGestureTarget(patch, fixture, { kind: "helice", progress });
    const start = at(0);
    const quarter = at(0.25);
    const mid = at(0.5);
    expect(Math.abs(quarter.x - start.x)).toBeGreaterThan(0.5);
    expect(Math.abs(mid.z - start.z)).toBeGreaterThan(0.2);
    expect(mid.y).toBeGreaterThan(start.y);
  });
});
