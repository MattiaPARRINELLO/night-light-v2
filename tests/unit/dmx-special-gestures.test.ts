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

function frameAt(t: number, current: Scene, next?: Scene): FrameState {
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
    seed: 3,
    frame: 0,
  } as FrameState;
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

  test("déclenche l'éventail avant un drop et la plongée avant un refrain", () => {
    const drop = scene(1, 10, 18, "explosif", "drop");
    const refrain = scene(1, 10, 18, "explosif", "refrain");
    expect(specialGestureAt(frameAt(9.5, before, drop))).toEqual({
      kind: "eventail",
      progress: 0.5,
    });
    expect(specialGestureAt(frameAt(9.5, before, refrain))).toEqual({
      kind: "plongee",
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
    const start = direct({ frame: frameAt(9, before, drop), settings: DEFAULT_SETTINGS, patch });
    const late = direct({ frame: frameAt(9.9, before, drop), settings: DEFAULT_SETTINGS, patch });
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
    const start = direct({
      frame: frameAt(9, before, refrain),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const late = direct({
      frame: frameAt(9.9, before, refrain),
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

});
