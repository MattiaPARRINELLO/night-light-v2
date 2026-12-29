/**
 * Chorégraphie de drop du couple exact fixe + mobile.
 *
 * Le couple reprend le modèle du drop mono : creux noir sur les deux appareils,
 * blinder blanc porté par le fixe (synthétisé en RVB s'il n'a pas de canal W)
 * pendant que le mobile reste éteint et garde un pan continu, puis groove de
 * strobe coloré avec voyage de teinte en seconde moitié. Ces tests verrouillent
 * les garde-fous et le prédicat exact `fixtures.length === 2 && mobileCount === 1`.
 */

import { describe, expect, test } from "bun:test";

import { direct } from "../../src/core/dmx/director";
import { dropChoreography } from "../../src/core/dmx/drop";
import { monolightFrames, type MonolightFrameSample } from "../../src/core/dmx/monolight";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { rigProfile } from "../../src/core/dmx/rig";
import { strobeFor } from "../../src/core/dmx/strobe";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import { DEFAULT_SETTINGS } from "../../src/types";

const FRAMES = monolightFrames({ seed: 7 });
const DROP_FRAMES = FRAMES.filter((sample) => sample.section === "drop");
const THEME_HUE = 325;
const BEAT_SEC = 0.5;

function pairPatch(fixedWithoutWhite = false): Patch {
  const fixed = instantiateTemplate(TEMPLATES[0]!, 1, "par-fixe");
  if (fixedWithoutWhite) {
    fixed.channels = fixed.channels.filter((channel) => channel.fn !== "blanc");
    fixed.name = "PAR RGB";
  }
  fixed.placement.position = { x: -5, y: 0, z: 3.5 };
  fixed.placement.orientation = {
    panZeroDeg: 0,
    tiltZeroDeg: 13.8,
    panRangeDeg: 360,
    tiltRangeDeg: 180,
  };
  fixed.role = "ambiance";
  const mobile = instantiateTemplate(TEMPLATES[1]!, 5, "wash-mobile");
  mobile.placement.position = { x: 5, y: 0, z: 0 };
  mobile.placement.orientation = {
    panZeroDeg: -90,
    tiltZeroDeg: 16.7,
    panRangeDeg: 360,
    tiltRangeDeg: 180,
  };
  return { ...createEmptyPatch(), fixtures: [fixed, mobile] };
}

function mobileFixture(id: string, startAddress: number, x: number): Fixture {
  const fixture = instantiateTemplate(TEMPLATES[1]!, startAddress, id, id);
  fixture.placement.position = { x, y: 0, z: 0 };
  fixture.placement.orientation = {
    panZeroDeg: x < 0 ? 90 : -90,
    tiltZeroDeg: 16.7,
    panRangeDeg: 360,
    tiltRangeDeg: 180,
  };
  return fixture;
}

function sampleAt(time: number): MonolightFrameSample {
  return FRAMES.find((entry) => Math.abs(entry.time - time) < 0.02)!;
}

function hasChannel(fixture: Fixture, fn: string): boolean {
  return fixture.channels.some((channel) => channel.fn === fn);
}

function rawChannel(univers: Uint8Array, fixture: Fixture, fn: string): number {
  const slot = fixture.channels.find((channel) => channel.fn === fn);
  return slot === undefined ? 0 : (univers[slot.address - 1] ?? 0);
}

function level(univers: Uint8Array, fixture: Fixture): number {
  if (hasChannel(fixture, "dimmer")) {
    return rawChannel(univers, fixture, "dimmer") / 255;
  }
  const colorMax = Math.max(
    rawChannel(univers, fixture, "rouge"),
    rawChannel(univers, fixture, "vert"),
    rawChannel(univers, fixture, "bleu"),
    rawChannel(univers, fixture, "blanc"),
  );
  return colorMax / 255;
}

function hueOf(r: number, g: number, b: number): number | null {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta < 0.02) return null;
  const raw =
    max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return (((raw * 60) % 360) + 360) % 360;
}

function circularDistance(a: number, b: number): number {
  return Math.abs(((a - b + 540) % 360) - 180);
}

function circularMean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let x = 0;
  let y = 0;
  for (const value of values) {
    const radians = (value * Math.PI) / 180;
    x += Math.cos(radians);
    y += Math.sin(radians);
  }
  return (((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360;
}

interface FrameColors {
  time: number;
  dim: number[];
  hue: (number | null)[];
  white: boolean[];
}

function dropColors(patch: Patch): FrameColors[] {
  return DROP_FRAMES.map((sample) => {
    const univers = direct({ frame: sample.frame, settings: DEFAULT_SETTINGS, patch });
    const dim: number[] = [];
    const hue: (number | null)[] = [];
    const white: boolean[] = [];
    for (const fixture of patch.fixtures) {
      const r = rawChannel(univers, fixture, "rouge") / 255;
      const g = rawChannel(univers, fixture, "vert") / 255;
      const b = rawChannel(univers, fixture, "bleu") / 255;
      const w = rawChannel(univers, fixture, "blanc") / 255;
      const fixtureLevel = level(univers, fixture);
      const maxColor = Math.max(r, g, b);
      const whiteByW = w > 0 && w >= maxColor;
      const whiteByRgb = !hasChannel(fixture, "blanc") && maxColor - Math.min(r, g, b) < 0.08 && maxColor > 0.25;
      dim.push(fixtureLevel);
      hue.push(fixtureLevel > 0.02 ? hueOf(r, g, b) : null);
      white.push(fixtureLevel > 0.02 && (whiteByW || whiteByRgb));
    }
    return { time: sample.time, dim, hue, white };
  });
}

function hueTravel(colors: readonly FrameColors[], fixtureIndex: number): number {
  let travel = 0;
  let anchor: number | null = null;
  for (const frame of colors) {
    const hue = frame.hue[fixtureIndex];
    if (hue === null || hue === undefined) continue;
    if (anchor === null) {
      anchor = hue;
      continue;
    }
    const delta = circularDistance(hue, anchor);
    if (delta >= 3) {
      travel += delta;
      anchor = hue;
    }
  }
  return travel;
}

describe("chorégraphie de drop du couple fixe + mobile (seed 7)", () => {
  test("creux noir sur les deux appareils puis blinder blanc du fixe seul", () => {
    const patch = pairPatch();
    const [fixed, mobile] = patch.fixtures as [Fixture, Fixture];

    const creux = direct({ frame: sampleAt(32.05).frame, settings: DEFAULT_SETTINGS, patch });
    expect(level(creux, fixed)).toBe(0);
    expect(level(creux, mobile)).toBe(0);

    const blanc = direct({ frame: sampleAt(32.2).frame, settings: DEFAULT_SETTINGS, patch });
    expect(level(blanc, fixed)).toBe(1);
    for (const fn of ["rouge", "vert", "bleu", "blanc"]) {
      expect(rawChannel(blanc, fixed, fn)).toBe(255);
    }
    expect(level(blanc, mobile)).toBe(0);
    expect(rawChannel(blanc, mobile, "rouge")).toBe(0);
  });

  test("un fixe RVB sans canal blanc synthétise son blinder en RVB", () => {
    const patch = pairPatch(true);
    const [fixed, mobile] = patch.fixtures as [Fixture, Fixture];
    expect(hasChannel(fixed, "blanc")).toBe(false);

    const blanc = direct({ frame: sampleAt(32.2).frame, settings: DEFAULT_SETTINGS, patch });
    expect(rawChannel(blanc, fixed, "rouge")).toBe(255);
    expect(rawChannel(blanc, fixed, "vert")).toBe(255);
    expect(rawChannel(blanc, fixed, "bleu")).toBe(255);
    expect(level(blanc, mobile)).toBe(0);
  });

  test("le mobile garde un pan continu pendant le drop, sans saut ni bouclage", () => {
    for (const fixedWithoutWhite of [false, true]) {
      const patch = pairPatch(fixedWithoutWhite);
      const mobile = patch.fixtures[1]!;
      const before = direct({
        frame: sampleAt(31.98).frame,
        settings: DEFAULT_SETTINGS,
        patch,
      });
      const pans = DROP_FRAMES.map((sample) =>
        rawChannel(
          direct({ frame: sample.frame, settings: DEFAULT_SETTINGS, patch }),
          mobile,
          "pan",
        ),
      );
      // L'entrée de scène change de figure : le premier pas reste borné à la
      // même tolérance angulaire qu'avant (environ 12,7° sur 360°), puis le
      // creux du drop garde un pan continu, sans saut d'un cran brut. La
      // couture de représentation 0/360 est lue en distance circulaire, et un
      // pas de trois crans DMX (4,24° en 25 ms, 170°/s) reste sous la vitesse
      // angulaire maximale de 180°/s.
      expect(Math.abs((pans[0] ?? 0) - rawChannel(before, mobile, "pan"))).toBeLessThanOrEqual(9);
      for (let index = 1; index < pans.length; index += 1) {
        const step = Math.abs((pans[index] ?? 0) - (pans[index - 1] ?? 0));
        expect(Math.min(step, 256 - step)).toBeLessThanOrEqual(3);
      }
      expect(new Set(pans).size).toBeGreaterThanOrEqual(2);
    }
  });

  test("voyage de teinte en seconde moitié, moyenne près du thème et blanc sous 25 %", () => {
    for (const fixedWithoutWhite of [false, true]) {
      const patch = pairPatch(fixedWithoutWhite);
      const colors = dropColors(patch);

      for (const index of [0, 1]) {
        expect(hueTravel(colors, index)).toBeGreaterThan(250);
        const hues = colors
          .map((frame) => frame.hue[index])
          .filter((hue): hue is number => hue !== null && hue !== undefined);
        expect(circularDistance(circularMean(hues)!, THEME_HUE)).toBeLessThan(15);
      }
      const combinedHues = colors
        .flatMap((frame) => frame.hue)
        .filter((hue): hue is number => hue !== null);
      expect(circularDistance(circularMean(combinedHues)!, THEME_HUE)).toBeLessThan(15);

      const lit = colors.filter((frame) => frame.dim.some((value) => value > 0.02));
      const litWhite = lit.filter((frame) => frame.white.some(Boolean));
      const whiteShare = litWhite.length / Math.max(1, lit.length);
      expect(whiteShare).toBeLessThan(0.25);
      expect(whiteShare).toBeGreaterThan(0.02);
    }
  });

  test("le voyage de teinte démarre après le seuil et la pointe blanche reste en fin de mesure", () => {
    const debut = DROP_FRAMES.filter((sample) => sample.time < 34);
    for (const sample of debut) {
      const choreography = dropChoreography(sample.frame, DEFAULT_SETTINGS, true);
      if (choreography.phase === "accent") expect(choreography.hueMix).toBe(0);
    }
    const mixes = DROP_FRAMES.map(
      (sample) => dropChoreography(sample.frame, DEFAULT_SETTINGS, true).hueMix,
    );
    expect(Math.max(...mixes)).toBeGreaterThan(0.6);
    expect(Math.min(...mixes)).toBeLessThan(0.05);
  });

  test("le groove de strobe tient après 2 s et claque sur les temps", () => {
    const patch = pairPatch();
    const rig = rigProfile(patch);
    expect(rig.mode).toBe("solo");
    expect(rig.mobileCount).toBe(1);

    const states = DROP_FRAMES.map((sample) => ({
      time: sample.time,
      state: strobeFor(sample.frame, DEFAULT_SETTINGS, rig.mode),
    }));
    const afterTwo = states.filter((entry) => entry.time >= 34);
    const activeShare =
      afterTwo.filter((entry) => entry.state.active).length / afterTwo.length;
    expect(activeShare).toBeGreaterThan(0.3);

    const starts: number[] = [];
    states.forEach((entry, index) => {
      if (entry.state.active && (index === 0 || !states[index - 1]!.state.active)) {
        starts.push(entry.time);
      }
    });
    const onBeat = starts.filter(
      (time) => Math.abs(time - Math.round(time / BEAT_SEC) * BEAT_SEC) <= 0.08,
    ).length;
    expect(starts.length).toBeGreaterThan(2);
    expect(onBeat / starts.length).toBeGreaterThan(0.6);

    const strobeFrames = states.filter((entry) => entry.state.active);
    const whiteStrobe =
      strobeFrames.filter((entry) => entry.state.color === "blanc").length /
      strobeFrames.length;
    expect(whiteStrobe).toBeLessThan(0.5);
  });

  test("la chorégraphie reste réservée au couple exact deux appareils dont une seule mobile", () => {
    const frame = sampleAt(32.02).frame;

    const duoMobiles: Patch = {
      ...createEmptyPatch(),
      fixtures: [mobileFixture("mob-gauche", 5, -5), mobileFixture("mob-droite", 20, 5)],
    };
    const duoMobilesUnivers = direct({
      frame,
      settings: DEFAULT_SETTINGS,
      patch: duoMobiles,
    });
    expect(level(duoMobilesUnivers, duoMobiles.fixtures[0]!)).toBeGreaterThan(0.05);

    const duoFixes = pairPatch();
    duoFixes.fixtures[1]!.category = "wash-fixe";
    const duoFixesUnivers = direct({
      frame,
      settings: DEFAULT_SETTINGS,
      patch: duoFixes,
    });
    expect(level(duoFixesUnivers, duoFixes.fixtures[0]!)).toBeGreaterThan(0.05);

    const basePair = pairPatch();
    const trio: Patch = {
      ...createEmptyPatch(),
      fixtures: [basePair.fixtures[0]!, basePair.fixtures[1]!, mobileFixture("mob-3", 20, 5)],
    };
    const trioUnivers = direct({ frame, settings: DEFAULT_SETTINGS, patch: trio });
    expect(level(trioUnivers, trio.fixtures[0]!)).toBeGreaterThan(0.05);
  });

  test("le mode réduit de la frame bloque la chorégraphie du couple", () => {
    const patch = pairPatch();
    const [fixed, mobile] = patch.fixtures as [Fixture, Fixture];
    const white = sampleAt(32.2);
    expect(dropChoreography(white.frame, DEFAULT_SETTINGS, true).phase).toBe("blanc");
    expect(dropChoreography({ ...white.frame, reduced: true }, DEFAULT_SETTINGS, true).phase).toBe(
      "aucune",
    );
    const reduced = direct({
      frame: { ...white.frame, reduced: true },
      settings: DEFAULT_SETTINGS,
      patch,
    });
    expect(Math.max(...[fixed, mobile].map((fixture) => level(reduced, fixture)))).toBeLessThan(1);
  });

  test("le noir et le blanc du couple passent avant le rôle accent du mobile", () => {
    const patch = pairPatch();
    patch.fixtures[1]!.role = "accent";
    const [fixed, mobile] = patch.fixtures as [Fixture, Fixture];
    const noir = direct({ frame: sampleAt(32.05).frame, settings: DEFAULT_SETTINGS, patch });
    expect(level(noir, fixed)).toBe(0);
    expect(level(noir, mobile)).toBe(0);
    const blanc = direct({ frame: sampleAt(32.2).frame, settings: DEFAULT_SETTINGS, patch });
    expect(level(blanc, fixed)).toBe(1);
    expect(level(blanc, mobile)).toBe(0);
    expect(rawChannel(blanc, mobile, "rouge")).toBe(0);
    expect(rawChannel(blanc, mobile, "dimmer")).toBe(0);
  });

});
