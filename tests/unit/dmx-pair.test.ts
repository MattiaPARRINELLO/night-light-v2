/**
 * Couple exact fixe + mobile : ponctuation blanche et garde-fous.
 *
 * Le couple (deux appareils dont un seul mobile) reçoit un blanc dédié : le
 * fixe ponctue sur kicks et contretemps, le mobile dose son strobe blanc. Ces
 * tests fixent les métriques du show, la synthèse RGB sans canal W, le mode
 * réduit, la teinte par section et l'invariance octet pour octet des trois
 * autres salles témoins (mono, duo de mobiles, troupe).
 */

import { describe, expect, test } from "bun:test";

import { direct } from "../../src/core/dmx/director";
import { createMonolightPatch, MONOLIGHT_SECTIONS, monolightFrames } from "../../src/core/dmx/monolight";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { rigProfile } from "../../src/core/dmx/rig";
import { strobeFor } from "../../src/core/dmx/strobe";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import { DEFAULT_SETTINGS, type RenderSettings } from "../../src/types";

function pairPatch(removeWhite = false): Patch {
  const par = instantiateTemplate(TEMPLATES[0]!, 1, "par-fixe");
  if (removeWhite) par.channels = par.channels.filter((channel) => channel.fn !== "blanc");
  par.placement.position = { x: -5, y: 0, z: 3.5 };
  par.placement.orientation = {
    panZeroDeg: 0,
    tiltZeroDeg: 13.8,
    panRangeDeg: 360,
    tiltRangeDeg: 180,
  };
  par.role = "ambiance";
  const wash = instantiateTemplate(TEMPLATES[1]!, 5, "wash-mobile");
  wash.placement.position = { x: 5, y: 0, z: 0 };
  wash.placement.orientation = {
    panZeroDeg: -90,
    tiltZeroDeg: 16.7,
    panRangeDeg: 360,
    tiltRangeDeg: 180,
  };
  return { ...createEmptyPatch(), fixtures: [par, wash] };
}

function channel(univers: Uint8Array, fixture: Fixture, fn: string): number {
  const slot = fixture.channels.find((candidate) => candidate.fn === fn);
  return slot === undefined ? 0 : (univers[slot.address - 1] ?? 0) / 255;
}

function hasChannel(fixture: Fixture, fn: string): boolean {
  return fixture.channels.some((candidate) => candidate.fn === fn);
}

function rgbHue(r: number, g: number, b: number): number | null {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta < 0.02) return null;
  const hue =
    max === r
      ? ((g - b) / delta) % 6
      : max === g
        ? (b - r) / delta + 2
        : (r - g) / delta + 4;
  return ((((hue * 60) % 360) + 360) % 360);
}

/** Vrai si la teinte est sur le plus court arc entre la palette et son accent. */
function inPaletteArc(hue: number, hueA: number, hueB: number, tolerance = 15): boolean {
  const delta = ((((hueB - hueA) % 360) + 540) % 360) - 180;
  const relative = ((((hue - hueA) % 360) + 540) % 360) - 180;
  if (delta >= 0) return relative >= -tolerance && relative <= delta + tolerance;
  return relative >= delta - tolerance && relative <= tolerance;
}

interface PairFrameObservation {
  time: number;
  section: string;
  fixtureLit: boolean[];
  fixtureWhite: boolean[];
  chromatic: boolean[];
  hue: (number | null)[];
  strobe: boolean;
}

function observePair(options: { reduced?: boolean; removeWhite?: boolean } = {}) {
  const patch = pairPatch(options.removeWhite === true);
  const rig = rigProfile(patch);
  const settings: RenderSettings = {
    ...DEFAULT_SETTINGS,
    ...(options.reduced === true ? { reduced: true } : {}),
  };
  const frames = monolightFrames({ seed: 7 });
  const observations: PairFrameObservation[] = [];
  for (const sample of frames) {
    const univers = direct({ frame: sample.frame, settings, patch });
    const strobe = strobeFor(sample.frame, settings, rig.mode);
    const fixtureLit: boolean[] = [];
    const fixtureWhite: boolean[] = [];
    const chromatic: boolean[] = [];
    const hue: (number | null)[] = [];
    for (const fixture of patch.fixtures) {
      const r = channel(univers, fixture, "rouge");
      const g = channel(univers, fixture, "vert");
      const b = channel(univers, fixture, "bleu");
      const w = channel(univers, fixture, "blanc");
      const dimmer = hasChannel(fixture, "dimmer")
        ? channel(univers, fixture, "dimmer")
        : Math.max(r, g, b, w);
      fixtureLit.push(dimmer > 0.02);
      const maxColor = Math.max(r, g, b);
      fixtureWhite.push(dimmer > 0.02 && w > 0 && w >= maxColor);
      chromatic.push(maxColor - Math.min(r, g, b) >= 0.02);
      hue.push(rgbHue(r, g, b));
    }
    observations.push({
      time: sample.time,
      section: sample.section,
      fixtureLit,
      fixtureWhite,
      chromatic,
      hue,
      strobe: !settings.blackout && strobe.active,
    });
  }
  return { patch, settings, observations };
}

function share(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

function punctuationShare(
  observations: readonly PairFrameObservation[],
  which: "fixe" | "mobile" | "combined",
): number {
  let lit = 0;
  let white = 0;
  for (const observation of observations) {
    if (observation.strobe) continue;
    const fixtureIndexes = which === "combined" ? [0, 1] : [which === "fixe" ? 0 : 1];
    const anyLit = fixtureIndexes.some((index) => observation.fixtureLit[index]);
    if (!anyLit) continue;
    lit += 1;
    if (fixtureIndexes.some((index) => observation.fixtureLit[index] && observation.fixtureWhite[index])) {
      white += 1;
    }
  }
  return share(white, lit);
}

function globalWhiteShare(observations: readonly PairFrameObservation[]): number {
  let lit = 0;
  let white = 0;
  for (const observation of observations) {
    if (!observation.fixtureLit.some(Boolean)) continue;
    lit += 1;
    if (observation.fixtureWhite.some((value, index) => value && observation.fixtureLit[index])) {
      white += 1;
    }
  }
  return share(white, lit);
}

function dropWhiteShare(observations: readonly PairFrameObservation[]): number {
  return globalWhiteShare(observations.filter((observation) => observation.section === "drop"));
}

describe("couple fixe + mobile : ponctuation blanche", () => {
  const base = observePair();

  test("le fixe ponctue hors strobe sur 3 à 6 % du temps allumé", () => {
    const fixe = punctuationShare(base.observations, "fixe");
    const mobile = punctuationShare(base.observations, "mobile");
    const combined = punctuationShare(base.observations, "combined");

    expect(rigProfile(base.patch)).toEqual({
      mode: "couple",
      mobileCount: 1,
      hasLeft: false,
      hasRight: true,
    });
    expect(fixe).toBeGreaterThanOrEqual(0.03);
    expect(fixe).toBeLessThanOrEqual(0.06);
    expect(mobile).toBe(0);
    expect(combined).toBeGreaterThanOrEqual(0.03);
    expect(combined).toBeLessThanOrEqual(0.06);
  });

  test("le blanc global reste contenu, surtout pendant le drop", () => {
    expect(globalWhiteShare(base.observations)).toBeLessThan(0.25);
    expect(dropWhiteShare(base.observations)).toBeLessThan(0.25);
  });

  test("le couple ne déclenche pas la pointe blanche réservée au solo", () => {
    const frames = monolightFrames({ seed: 7 });
    const sample = frames.find((entry) => Math.abs(entry.time - 37.5) < 0.02)!;
    const rig = rigProfile(base.patch);
    expect(rig.mode).toBe("couple");
    expect(strobeFor(sample.frame, DEFAULT_SETTINGS, rig.mode).color).toBe("couleur");
    expect(strobeFor(sample.frame, DEFAULT_SETTINGS, "solo").color).toBe("blanc");
  });

  test("chaque teinte reste dans la palette ou son accent, sans derive hors palette", () => {
    // Avec le contrepoint, le répondeur prend l'accent de palette pendant que
    // le meneur tient la teinte de section : la moyenne d'une section mélange
    // donc les deux pôles. On vérifie chaque frame prise dans la palette
    // (teinte ou accent), pas la moyenne des rôles.
    for (const spec of MONOLIGHT_SECTIONS) {
      for (const observation of base.observations.filter(
        (entry) => entry.section === spec.name,
      )) {
        for (const fixtureIndex of [0, 1]) {
          const hue = observation.hue[fixtureIndex];
          if (hue === null || hue === undefined) continue;
          // Teinte de section, accent du répondeur, ou arc de voyage du drop.
          // Marge de 20 deg pour la quantification RGB en bord d'arc.
          expect(
            inPaletteArc(hue, spec.palette.hue, spec.palette.accent, 20),
          ).toBe(true);
        }
      }
    }
  });

  test("le mode réduit coupe toute ponctuation blanche", () => {
    const reduced = observePair({ reduced: true });
    expect(punctuationShare(reduced.observations, "fixe")).toBe(0);
    expect(punctuationShare(reduced.observations, "mobile")).toBe(0);
    expect(punctuationShare(reduced.observations, "combined")).toBe(0);
    expect(globalWhiteShare(reduced.observations)).toBe(0);
  });
});

describe("couple fixe + mobile : synthèse du blanc et kick", () => {
  test("sans canal blanc, le fixe synthétise la frappe en R+G+B", () => {
    const withWhite = observePair();
    const withoutWhite = pairPatch(true);
    const frames = monolightFrames({ seed: 7 });
    const settings = withWhite.settings;
    const rig = rigProfile(withWhite.patch);
    let checked = 0;
    let brightChecked = false;

    for (let index = 0; index < frames.length; index += 1) {
      const sample = frames[index]!;
      if (strobeFor(sample.frame, settings, rig.mode).active) continue;
      const univers = direct({ frame: sample.frame, settings, patch: withWhite.patch });
      const fixed = withWhite.patch.fixtures[0]!;
      const maxColor = Math.max(
        channel(univers, fixed, "rouge"),
        channel(univers, fixed, "vert"),
        channel(univers, fixed, "bleu"),
      );
      const white = channel(univers, fixed, "blanc");
      if (white <= 0 || white < maxColor) continue;

      const rgb = direct({ frame: sample.frame, settings, patch: withoutWhite });
      const rgbFixed = withoutWhite.fixtures[0]!;
      expect(hasChannel(rgbFixed, "blanc")).toBe(false);
      const r = (rgb[rgbFixed.channels.find((c) => c.fn === "rouge")!.address - 1] ?? 0) / 255;
      const g = (rgb[rgbFixed.channels.find((c) => c.fn === "vert")!.address - 1] ?? 0) / 255;
      const b = (rgb[rgbFixed.channels.find((c) => c.fn === "bleu")!.address - 1] ?? 0) / 255;
      const spread = Math.max(r, g, b) - Math.min(r, g, b);
      // La frappe RGB est désormais dosée : même une impulsion partielle
      // qualifiée par le canal W reste proche du blanc sans être parfaite.
      expect(spread).toBeLessThanOrEqual(0.12);
      expect(Math.max(r, g, b)).toBeGreaterThan(0);
      if (Math.max(r, g, b) >= 10 / 255) brightChecked = true;
      checked += 1;
    }

    expect(checked).toBeGreaterThan(10);
    expect(brightChecked).toBe(true);
  });

  test("sans canal W, un petit budget garde une petite touche blanche", () => {
    const palette = {
      name: "test",
      hue: 200,
      accent: 20,
      spread: 40,
      saturation: 0.8,
      lightness: 0.6,
    };
    const offbeat: FrameState = {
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
        palette,
        intensity: 0.8,
        fadeIn: 1,
        fadeOut: 1,
        mood: "pulse",
        role: "couplet",
        reason: "ouverture",
      },
      palette,
      energy: 0.8,
      bass: 0.8,
      mid: 0.5,
      high: 0.5,
      beat: 1,
      beatPhase: 0.5,
      beatIndex: 3,
      build: 0,
      buildStrength: 0,
      drop: 0,
      beatAge: 0.25,
      dropAge: Infinity,
      beatGap: 0.25,
      beatGapAverage: 0.5,
      surge: 0,
      intensity: 1,
      alpha: 1,
      reduced: false,
      quality: 1,
      seed: 7,
      frame: 0,
    };
    const patch = pairPatch(true);
    const fixed = patch.fixtures[0]!;
    const spreadFor = (flashes: number): number => {
      const univers = direct({
        frame: offbeat,
        settings: { ...DEFAULT_SETTINGS, flashes },
        patch,
      });
      const r = channel(univers, fixed, "rouge");
      const g = channel(univers, fixed, "vert");
      const b = channel(univers, fixed, "bleu");
      return Math.max(r, g, b) - Math.min(r, g, b);
    };
    const small = spreadFor(0.01);
    const full = spreadFor(1.5);
    expect(small).toBeGreaterThan(0.05);
    expect(full).toBeLessThan(0.02);
  });

  test("un kick doublé blanchit le fixe, avec ou sans canal W", () => {
    const palette = {
      name: "test",
      hue: 200,
      accent: 20,
      spread: 40,
      saturation: 0.8,
      lightness: 0.6,
    };
    const kickFrame: FrameState = {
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
        palette,
        intensity: 0.8,
        fadeIn: 1,
        fadeOut: 1,
        mood: "pulse",
        role: "couplet",
        reason: "ouverture",
      },
      palette,
      energy: 0.8,
      bass: 0.8,
      mid: 0.5,
      high: 0.5,
      beat: 1,
      beatPhase: 0,
      beatIndex: 20,
      build: 0,
      buildStrength: 0,
      drop: 0,
      beatAge: 0,
      dropAge: Infinity,
      beatGap: 0.25,
      beatGapAverage: 0.5,
      surge: 0,
      intensity: 1,
      alpha: 1,
      reduced: false,
      quality: 1,
      seed: 1,
      frame: 0,
    };
    const settings: RenderSettings = { ...DEFAULT_SETTINGS, flashes: 1.5 };
    const withWhite = pairPatch();
    const withoutWhite = pairPatch(true);
    const univers = direct({ frame: kickFrame, settings, patch: withWhite });
    const fixed = withWhite.fixtures[0]!;
    expect(channel(univers, fixed, "blanc")).toBeGreaterThan(
      Math.max(
        channel(univers, fixed, "rouge"),
        channel(univers, fixed, "vert"),
        channel(univers, fixed, "bleu"),
      ),
    );

    const rgb = direct({ frame: kickFrame, settings, patch: withoutWhite });
    const rgbFixed = withoutWhite.fixtures[0]!;
    expect(channel(rgb, rgbFixed, "rouge")).toBe(channel(rgb, rgbFixed, "vert"));
    expect(channel(rgb, rgbFixed, "vert")).toBe(channel(rgb, rgbFixed, "bleu"));
    expect(channel(rgb, rgbFixed, "rouge")).toBeGreaterThan(0);
  });
});

describe("couple fixe + mobile : témoins des autres salles inchangés", () => {
  function washAt(id: string, start: number, x: number): Fixture {
    const wash = instantiateTemplate(TEMPLATES[1]!, start, id);
    wash.placement.position = { x, y: 0, z: 0 };
    return wash;
  }

  function witnessPatches(): Record<string, Patch> {
    const mono = createMonolightPatch();
    const duo = {
      ...createEmptyPatch(),
      fixtures: [washAt("gauche", 1, -3), washAt("droite", 20, 3)],
    };
    const troupeFixtures: Fixture[] = [];
    for (let index = 0; index < 2; index += 1) {
      const par = instantiateTemplate(TEMPLATES[0]!, 1 + index * 4, `par-${index}`);
      par.placement.position = { x: index === 0 ? -4 : 4, y: 0, z: 0 };
      par.role = "ambiance";
      troupeFixtures.push(par);
    }
    for (let index = 0; index < 2; index += 1) {
      troupeFixtures.push(washAt(`wash-${index}`, 10 + index * 9, index === 0 ? -3 : 3));
    }
    const troupe = { ...createEmptyPatch(), fixtures: troupeFixtures };
    return { mono, duo, troupe };
  }

  test("mono, duo de mobiles et troupe restent octet pour octet identiques", () => {
    const frames = monolightFrames({ seed: 7 });
    // Empreintes mises à jour le 2026-12-29 avec la planification cinématique,
    // la chorégraphie et le calage musical des lyres, la bascule latérale du
    // strobe, puis le 2027-01-01 pour le balayage angulaire ample des lyres.
    const expected: Record<string, string> = {
      mono: "d6cfe9ba16e60a75a377e39ac1a0012c7d04b506d6af8ef655fc1d62bd6fe34d",
      duo: "88a78842ddbf785a3c2bd4eb0b8d27c77b5e0c926dc33c2e79d51ca7cb288731",
      troupe: "76354fed8473c41364ef53485316b8f4a1a6fcf94e78dc8be860201cf448eafd",
    };
    for (const [name, patch] of Object.entries(witnessPatches())) {
      const hash = new Bun.CryptoHasher("sha256");
      for (const sample of frames) {
        const univers = direct({ frame: sample.frame, settings: DEFAULT_SETTINGS, patch });
        hash.update(`${sample.time.toFixed(6)}:${sample.section}:`);
        hash.update(univers);
      }
      expect({ name, sha: hash.digest("hex") }).toEqual({ name, sha: expected[name]! });
    }
  });
});
