import { describe, expect, test } from "bun:test";

import { axisMotorBounds, aimAngles, dmxToDegrees } from "../../src/core/dmx/aim";
import {
  HOUSE_LIGHT_PRESET_ID,
  isHouseLightPresetId,
  overlayHouseLight,
} from "../../src/core/dmx/houseLight";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { TEMPLATES, instantiateTemplate } from "../../src/core/dmx/templates";
import type { Fixture, Patch } from "../../src/core/dmx/types";

function template(id: string) {
  const found = TEMPLATES.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`gabarit absent : ${id}`);
  return found;
}

function testPatch(): { patch: Patch; wash: Fixture; scanner: Fixture } {
  const empty = createEmptyPatch();
  const wash = instantiateTemplate(template("wash-rgbw-11ch"), 1, "lav-wash");
  wash.category = "wash-mobile";
  wash.placement.position = { x: -4, y: 2, z: -3 };
  wash.placement.orientation = {
    panZeroDeg: -120,
    panRangeDeg: 360,
    tiltZeroDeg: 40,
    tiltRangeDeg: 180,
  };
  const scanner = instantiateTemplate(template("dymano-scan-led-9ch"), 20, "balai-x");
  scanner.placement.position = { x: 0, y: 3.5, z: -2 };
  scanner.placement.orientation = {
    panZeroDeg: -150,
    panRangeDeg: 360,
    tiltZeroDeg: -30,
    tiltRangeDeg: 180,
  };
  const patch: Patch = {
    ...empty,
    room: { ...empty.room, width: 10, depth: 8, height: 4 },
    fixtures: [wash, scanner],
  };
  return { patch, wash, scanner };
}

function valueFor(fixture: Fixture, univers: Uint8Array, fn: string): number {
  const slot = fixture.channels.find((channel) => channel.fn === fn);
  if (slot === undefined) throw new Error(`canal absent : ${fn}`);
  return univers[slot.address - 1] ?? 0;
}

function angleFor(fixture: Fixture, axis: "pan" | "tilt", raw: number): number {
  const bounds = axisMotorBounds(fixture.placement.orientation, axis);
  const invert =
    axis === "pan" ? fixture.placement.invert.pan : fixture.placement.invert.tilt;
  return dmxToDegrees(raw, bounds.minDeg, bounds.spanDeg, invert);
}

describe("éclairage salle universel", () => {
  test("pilote tous les appareils sans dépendre de leurs identifiants", () => {
    const { patch, wash, scanner } = testPatch();
    const univers = overlayHouseLight(new Uint8Array(512).fill(200), patch);

    for (const fixture of [wash, scanner]) {
      expect(valueFor(fixture, univers, "dimmer")).toBe(255);
      expect(valueFor(fixture, univers, "strobe")).toBe(0);
    }
    expect(valueFor(scanner, univers, "macro")).toBe(0);
    expect(valueFor(wash, univers, "rouge")).toBe(255);
    expect(valueFor(wash, univers, "vert")).toBe(255);
    expect(valueFor(wash, univers, "bleu")).toBe(255);
    expect(valueFor(wash, univers, "blanc")).toBe(255);
    expect(valueFor(scanner, univers, "couleur")).toBe(0);
    expect(valueFor(scanner, univers, "gobo")).toBe(124);
  });

  test("le wash pointe verticalement et le scanner vise le mur avant", () => {
    const { patch, wash, scanner } = testPatch();
    const univers = overlayHouseLight(new Uint8Array(512), patch);

    const washTilt = angleFor(wash, "tilt", valueFor(wash, univers, "tilt"));
    expect(washTilt).toBeGreaterThan(88);
    expect(washTilt).toBeLessThan(92);

    const pan = angleFor(scanner, "pan", valueFor(scanner, univers, "pan"));
    const tilt = angleFor(scanner, "tilt", valueFor(scanner, univers, "tilt"));
    const target = { x: 0, y: patch.room.height / 2, z: patch.room.depth / 2 };
    const expected = aimAngles(scanner.placement.position, target);
    const gap = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);
    expect(gap(pan, expected.panDeg)).toBeLessThan(2);
    expect(Math.abs(tilt - expected.tiltDeg)).toBeLessThan(2);
  });

  test("reconnaît l'identifiant du mode", () => {
    expect(isHouseLightPresetId(HOUSE_LIGHT_PRESET_ID)).toBe(true);
    expect(isHouseLightPresetId("effet-1")).toBe(false);
  });
});
