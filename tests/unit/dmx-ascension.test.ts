import { describe, expect, test } from "bun:test";

import { ascensionAt, ascensionTarget } from "../../src/core/dmx/ascension";
import { axisMotorBounds, dmxToDegrees, type Point3 } from "../../src/core/dmx/aim";
import { direct } from "../../src/core/dmx/director";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import type { Scene } from "../../src/core/show";
import { DEFAULT_SETTINGS } from "../../src/types";

const PALETTE = {
  name: "ascension",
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
    role: "couplet",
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

describe("ascension blanche avant une scène sombre", () => {
  const before = scene(0, 0, 10, "pulse");
  const dark = scene(1, 10, 16, "sombre");

  test("reconnaît la fenêtre d'ascension et la scène sombre", () => {
    expect(ascensionAt(frameAt(8.8, before, dark))).toBeNull();
    expect(ascensionAt(frameAt(9, before, dark))).toEqual({ phase: "montee", progress: 0 });
    expect(ascensionAt(frameAt(9.5, before, dark))).toEqual({
      phase: "montee",
      progress: 0.5,
    });
    expect(ascensionAt(frameAt(10, dark))).toEqual({ phase: "noir" });
  });

  test("toutes les lyres montent en blanc max puis se coupent et se replacent", () => {
    const patch = patchOf();
    const start = direct({ frame: frameAt(9, before, dark), settings: DEFAULT_SETTINGS, patch });
    const high = direct({ frame: frameAt(9.9, before, dark), settings: DEFAULT_SETTINGS, patch });
    const black = direct({ frame: frameAt(10.1, dark), settings: DEFAULT_SETTINGS, patch });

    for (const fixture of patch.fixtures) {
      for (const fn of ["rouge", "vert", "bleu", "blanc"]) {
        expect(channel(start, fixture, fn)).toBe(255);
        expect(channel(high, fixture, fn)).toBe(255);
      }
      expect(channel(start, fixture, "dimmer")).toBe(255);
      expect(channel(high, fixture, "dimmer")).toBe(255);
      expect(channel(high, fixture, "strobe")).toBe(0);
      expect(tiltDeg(high, fixture)).toBeGreaterThan(tiltDeg(start, fixture) + 10);
      expect(channel(black, fixture, "dimmer")).toBe(0);
      for (const fn of ["rouge", "vert", "bleu", "blanc", "strobe"]) {
        expect(channel(black, fixture, fn)).toBe(0);
      }
      expect(tiltDeg(black, fixture)).toBeLessThan(tiltDeg(high, fixture));
    }
  });

  test("la cible d'ascension part du centre bas et arrive au plafond", () => {
    const patch = patchOf();
    const bottom = ascensionTarget(patch, { phase: "montee", progress: 0 });
    const top = ascensionTarget(patch, { phase: "montee", progress: 1 });
    const ready: Point3 = ascensionTarget(patch, { phase: "noir" });
    expect(bottom.x).toBe(0);
    expect(bottom.z).toBe(0);
    expect(bottom.y).toBeLessThan(1);
    expect(top.y).toBe(patch.room.height);
    expect(ready.y).toBe(patch.zone.height);
  });
});
