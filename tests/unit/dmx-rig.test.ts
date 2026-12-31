/**
 * Tests du profil de salle.
 *
 * Le directeur choisit sa grammaire selon ce qui est réellement installé :
 * une tête seule ne doit pas jouer du gauche-droite, un fixe et une mobile
 * forment un couple, deux têtes se répondent, trois et plus forment une troupe.
 */

import { describe, expect, test } from "bun:test";

import { rigProfile } from "../../src/core/dmx/rig";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import type { Fixture, FixtureCategory, Patch } from "../../src/core/dmx/types";

function mobile(id: string, x: number): Fixture {
  return {
    id,
    name: id,
    category: "wash-mobile",
    channels: [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
      { address: 3, fn: "dimmer" },
    ],
    placement: {
      position: { x, y: 3, z: -3 },
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

function fixed(id: string): Fixture {
  return {
    id,
    name: id,
    category: "wash-fixe" as FixtureCategory,
    channels: [{ address: 1, fn: "dimmer" }],
    placement: {
      position: { x: 0, y: 3, z: -3 },
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

describe("rigProfile", () => {
  test("une tête mobile donne le mode solo", () => {
    const rig = rigProfile(patchWith(mobile("a", -3)));

    expect(rig.mode).toBe("solo");
    expect(rig.mobileCount).toBe(1);
    expect(rig.hasLeft).toBe(true);
    expect(rig.hasRight).toBe(false);
  });

  test("un fixe et une tête mobile donnent le mode couple", () => {
    const rig = rigProfile(patchWith(fixed("fixe"), mobile("a", 3)));

    expect(rig.mode).toBe("couple");
    expect(rig.mobileCount).toBe(1);
  });

  test("une mobile entourée de deux fixes reste une troupe", () => {
    const rig = rigProfile(
      patchWith(fixed("gauche"), mobile("mobile", 0), fixed("droite")),
    );

    expect(rig.mode).toBe("troupe");
    expect(rig.mobileCount).toBe(1);
  });

  test("deux têtes donnent le mode duo", () => {
    const rig = rigProfile(patchWith(mobile("a", -3), mobile("b", 3)));

    expect(rig.mode).toBe("duo");
    expect(rig.hasLeft).toBe(true);
    expect(rig.hasRight).toBe(true);
  });

  test("trois têtes donnent la troupe", () => {
    expect(rigProfile(patchWith(mobile("a", -3), mobile("b", 0), mobile("c", 3))).mode).toBe(
      "troupe",
    );
  });

  test("un patch sans tête mobile ne prend pas le mode solo", () => {
    expect(rigProfile(patchWith(fixed("a"))).mode).toBe("troupe");
    expect(rigProfile(createEmptyPatch()).mode).toBe("troupe");
  });

  test("un appareil au centre n'est ni à gauche ni à droite", () => {
    const rig = rigProfile(patchWith(mobile("a", 0)));

    expect(rig.hasLeft).toBe(false);
    expect(rig.hasRight).toBe(false);
  });

  test("deux scanners comptent comme deux têtes mobiles", () => {
    const scanner = (id: string, x: number): Fixture => ({
      ...mobile(id, x),
      category: "scanner",
    });
    const rig = rigProfile(patchWith(scanner("a", -3), scanner("b", 3)));

    expect(rig.mode).toBe("duo");
    expect(rig.mobileCount).toBe(2);
    expect(rig.hasLeft).toBe(true);
    expect(rig.hasRight).toBe(true);
  });

  test("des scanners renforts ne transforment ni le couple ni le duo en troupe", () => {
    const scanner = (id: string): Fixture => ({ ...mobile(id, 0), category: "scanner" });
    const couple = rigProfile(
      patchWith(mobile("a", -3), fixed("p"), scanner("s1"), scanner("s2")),
    );
    expect(couple.mode).toBe("couple");
    expect(couple.mobileCount).toBe(1);
    const duo = rigProfile(
      patchWith(mobile("a", -3), mobile("b", 3), scanner("s1"), scanner("s2")),
    );
    expect(duo.mode).toBe("duo");
    expect(duo.mobileCount).toBe(2);
  });
});
