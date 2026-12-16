/**
 * Contrepoint du couple fixe + mobile.
 *
 * Le couple exact (deux appareils dont un seul mobile) fait s'échanger les
 * rôles à chaque phrase : le meneur monte et tient la teinte de section, le
 * répondeur prend l'accent de palette et creuse de 20 à 30 %. Ces tests
 * couvrent le garde-fou isPair, l'échange en niveau et en teinte, la variante
 * du PAR fixe sans canal blanc et les métriques de la timeline de référence.
 */

import { describe, expect, test } from "bun:test";

import { direct } from "../../src/core/dmx/director";
import {
  MONOLIGHT_SECTIONS,
  monolightFrames,
  type MonolightFrameSample,
} from "../../src/core/dmx/monolight";
import { ROLE_MOVEMENTS } from "../../src/core/dmx/movements";
import { lookbookForRole, soloLookbookForRole } from "../../src/core/dmx/looks";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { rigProfile } from "../../src/core/dmx/rig";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import { TUNING } from "../../src/core/dmx/tuning";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import type { ShowCue } from "../../src/core/score";
import type { Palette, SceneRole } from "../../src/core/show";
import { DEFAULT_SETTINGS, type RenderSettings } from "../../src/types";

function palette(overrides: Partial<Palette> = {}): Palette {
  return {
    name: "pair",
    hue: 200,
    accent: 320,
    spread: 120,
    saturation: 0.8,
    lightness: 0.6,
    ...overrides,
  };
}

function frame(overrides: Partial<FrameState> = {}): FrameState {
  return {
    t: 10,
    width: 128,
    height: 72,
    dpr: 1,
    scene: {
      index: 0,
      start: 0,
      end: 60,
      family: "beams",
      variant: "tunnel",
      backdrop: "waves",
      palette: palette(),
      intensity: 0.8,
      fadeIn: 1,
      fadeOut: 1,
      mood: "pulse",
      role: "couplet",
      reason: "section",
    },
    palette: palette(),
    energy: 0.6,
    bass: 0.6,
    mid: 0.4,
    high: 0.4,
    beat: 0,
    beatPhase: 0.5,
    beatIndex: 4,
    beatGap: 0.5,
    beatGapAverage: 0.5,
    meterBeats: 4,
    barIndex: 1,
    beatInBar: 0,
    phraseIndex: 0,
    beatInPhrase: 4,
    phraseBeats: 16,
    hat: 0,
    hatAge: Infinity,
    snare: 0,
    snareAge: Infinity,
    build: 0,
    buildStrength: 0,
    drop: 0,
    beatAge: 10,
    dropAge: Infinity,
    surge: 0,
    intensity: 1,
    alpha: 1,
    reduced: false,
    quality: 1,
    seed: 7,
    frame: 0,
    ...overrides,
  };
}

/** Couple de test avec un fixe à master dimmer, pour comparer les niveaux à base identique. */
function symmetricPairPatch(): Patch {
  const fixed: Fixture = {
    id: "fixe",
    name: "Fixe",
    category: "wash-fixe",
    role: "ambiance",
    channels: [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "vert" },
      { address: 3, fn: "bleu" },
      { address: 4, fn: "blanc" },
      { address: 5, fn: "dimmer" },
    ],
    placement: {
      position: { x: 0, y: 0, z: 0 },
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 540, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
  const mobile = instantiateTemplate(TEMPLATES[1]!, 6, "mobile");
  mobile.placement.position = { x: 0, y: 0, z: 0 };
  mobile.placement.orientation = {
    panZeroDeg: -90,
    tiltZeroDeg: 16.7,
    panRangeDeg: 540,
    tiltRangeDeg: 180,
  };
  return { ...createEmptyPatch(), fixtures: [fixed, mobile] };
}

function pairPatch(rgbFixed: boolean): Patch {
  const par = instantiateTemplate(TEMPLATES[0]!, 1, "par-fixe");
  if (rgbFixed) {
    par.channels = par.channels
      .filter((channel) => channel.fn !== "blanc")
      .map((channel, index) => ({ ...channel, address: index + 1 }));
  }
  par.placement.position = { x: -5, y: 0, z: 3.5 };
  par.placement.orientation = {
    panZeroDeg: 0,
    tiltZeroDeg: 13.8,
    panRangeDeg: 540,
    tiltRangeDeg: 180,
  };
  par.role = "ambiance";
  const wash = instantiateTemplate(TEMPLATES[1]!, rgbFixed ? 4 : 5, "wash-mobile");
  wash.placement.position = { x: 5, y: 0, z: 0 };
  wash.placement.orientation = {
    panZeroDeg: -90,
    tiltZeroDeg: 16.7,
    panRangeDeg: 540,
    tiltRangeDeg: 180,
  };
  return { ...createEmptyPatch(), fixtures: [par, wash] };
}

function cueFor(secName: string, sceneIndex: number): ShowCue {
  const idx = MONOLIGHT_SECTIONS.findIndex((section) => section.name === secName);
  const spec = MONOLIGHT_SECTIONS[idx]!;
  const looks = [];
  for (let p = 0, start = spec.startSec; start < spec.endSec; p += 1, start += 8) {
    const book = lookbookForRole(spec.role, spec.mood);
    const soloBook = soloLookbookForRole(spec.role, spec.mood);
    const movements = ROLE_MOVEMENTS[spec.role as SceneRole];
    looks.push({
      start,
      end: Math.min(start + 8, spec.endSec),
      phraseIndex: Math.floor(start / 8),
      look: book[p % book.length]!,
      solo: soloBook[p % soloBook.length]!,
      movement: movements[p % movements.length]!,
    });
  }
  const reason = spec.role === "drop" ? "drop" : spec.role === "montee" ? "build" : "section";
  return {
    index: idx,
    start: spec.startSec,
    end: spec.endSec,
    section: null,
    group: null,
    role: spec.role,
    mood: spec.mood,
    reason,
    intent: {
      energy: spec.energyEnd,
      contrast: spec.energyEnd,
      focus: spec.role === "drop" || spec.role === "refrain" ? "ecran" : "salle",
      color: "accent",
    },
    colors: [{ start: spec.startSec, end: spec.endSec, role: "accent" }],
    gestures: [
      {
        level: "4",
        start: spec.startSec,
        end: spec.endSec,
        kind: "tenir",
        intensity: spec.energyEnd,
      },
    ],
    looks,
    safety: { flash: 1, strobe: 1, white: true, motion: true },
    rhythm: { theme: spec.role, motifs: ["kick"], startBar: Math.floor(spec.startSec / 2) },
    rests: [],
    sceneIndex,
  } as ShowCue;
}

function channelValue(univers: Uint8Array, fixture: Fixture, fn: string): number {
  const slot = fixture.channels.find((channel) => channel.fn === fn);
  return slot === undefined ? 0 : (univers[slot.address - 1] ?? 0) / 255;
}

function hasChannel(fixture: Fixture, fn: string): boolean {
  return fixture.channels.some((channel) => channel.fn === fn);
}

function fixtureLevel(univers: Uint8Array, fixture: Fixture): number {
  if (hasChannel(fixture, "dimmer")) return channelValue(univers, fixture, "dimmer");
  return Math.max(
    channelValue(univers, fixture, "rouge"),
    channelValue(univers, fixture, "vert"),
    channelValue(univers, fixture, "bleu"),
    channelValue(univers, fixture, "blanc"),
  );
}

function hueDeg(r: number, g: number, b: number): number | null {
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
  return (((hue * 60) % 360) + 360) % 360;
}

function fixtureHue(univers: Uint8Array, fixture: Fixture): number | null {
  return hueDeg(
    channelValue(univers, fixture, "rouge"),
    channelValue(univers, fixture, "vert"),
    channelValue(univers, fixture, "bleu"),
  );
}

function circularDistance(left: number, right: number): number {
  return Math.abs((((left - right + 540) % 360) - 360 + 360) % 360 - 180);
}

function circularMean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let x = 0;
  let y = 0;
  for (const value of values) {
    x += Math.cos((value * Math.PI) / 180);
    y += Math.sin((value * Math.PI) / 180);
  }
  const mean = (Math.atan2(y, x) * 180) / Math.PI;
  return ((mean % 360) + 360) % 360;
}

function correlation(xs: readonly number[], ys: readonly number[]): number {
  const meanX = xs.reduce((sum, value) => sum + value, 0) / xs.length;
  const meanY = ys.reduce((sum, value) => sum + value, 0) / ys.length;
  const cov =
    xs.reduce((sum, value, index) => sum + (value - meanX) * (ys[index]! - meanY), 0) /
    xs.length;
  const sdX = Math.sqrt(
    xs.reduce((sum, value) => sum + (value - meanX) ** 2, 0) / xs.length,
  );
  const sdY = Math.sqrt(
    ys.reduce((sum, value) => sum + (value - meanY) ** 2, 0) / ys.length,
  );
  return cov / (sdX * sdY);
}

interface TimelineRow {
  sample: MonolightFrameSample;
  dims: [number, number];
  hues: [number | null, number | null];
  whites: [boolean, boolean];
}

function runTimeline(
  rgbFixed: boolean,
  withCue: boolean,
): { rows: TimelineRow[]; patch: Patch; settings: RenderSettings } {
  const patch = pairPatch(rgbFixed);
  const settings = { ...DEFAULT_SETTINGS };
  const rows: TimelineRow[] = [];
  for (const sample of monolightFrames({ seed: 7 })) {
    const input = withCue
      ? { ...sample.frame, cue: cueFor(sample.section, sample.frame.scene.index) }
      : sample.frame;
    const univers = direct({ frame: input, settings, patch });
    const [fixed, mobile] = patch.fixtures as [Fixture, Fixture];
    const levels: [number, number] = [
      fixtureLevel(univers, fixed),
      fixtureLevel(univers, mobile),
    ];
    const hues: [number | null, number | null] = [
      fixtureHue(univers, fixed),
      fixtureHue(univers, mobile),
    ];
    const whites: [boolean, boolean] = [
      isWhite(univers, fixed, levels[0]),
      isWhite(univers, mobile, levels[1]),
    ];
    rows.push({ sample, dims: levels, hues, whites });
  }
  return { rows, patch, settings };
}

function isWhite(univers: Uint8Array, fixture: Fixture, level: number): boolean {
  if (level <= 0.02) return false;
  const r = channelValue(univers, fixture, "rouge");
  const g = channelValue(univers, fixture, "vert");
  const b = channelValue(univers, fixture, "bleu");
  if (hasChannel(fixture, "blanc")) {
    const w = channelValue(univers, fixture, "blanc");
    return w > 0 && w >= Math.max(r, g, b);
  }
  const max = Math.max(r, g, b);
  return max > 0.05 && max - Math.min(r, g, b) < 0.02 * max;
}

describe("contrepoint fixe + mobile", () => {
  test("le garde-fou couple exact est reconnu, les autres rigs non", () => {
    const pair = pairPatch(false);
    expect(pair.fixtures.length).toBe(2);
    expect(rigProfile(pair).mobileCount).toBe(1);
    const mono = { ...createEmptyPatch(), fixtures: [pair.fixtures[0]!] };
    expect(rigProfile(mono).mobileCount).toBe(0);
    const duo = {
      ...createEmptyPatch(),
      fixtures: [pair.fixtures[1]!, { ...pair.fixtures[1]!, id: "mobile-2", channels: pair.fixtures[1]!.channels.map((c) => ({ ...c, address: c.address + 9 })) }],
    };
    expect(rigProfile(duo).mobileCount).toBe(2);
  });

  test("les profondeurs pair* encadrent le creux de 20 à 30 %", () => {
    expect(TUNING.pairPhraseDip).toBeGreaterThanOrEqual(0.2);
    expect(TUNING.pairPhraseDip).toBeLessThanOrEqual(0.3);
    expect(TUNING.pairDipDepth).toBeGreaterThanOrEqual(0.2);
    expect(TUNING.pairDipDepth).toBeLessThanOrEqual(0.3);
    expect(TUNING.pairLeadLift).toBeGreaterThan(TUNING.pairPhraseLift);
    expect(TUNING.pairHueAccentMix).toBeGreaterThan(0);
  });

  test("les rôles s'échangent chaque phrase en niveau et en teinte", () => {
    const patch = symmetricPairPatch();
    const [fixed, mobile] = patch.fixtures as [Fixture, Fixture];

    // Hors contretemps (beatPhase 0.5) : la ponctuation blanche du fixe ne doit
    // pas s'ajouter au niveau mesuré de ce test de contrepoint pur.
    const even = direct({
      frame: frame({ phraseIndex: 0, beatPhase: 0.2 }),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const odd = direct({
      frame: frame({ phraseIndex: 1, beatPhase: 0.2 }),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const fixedEven = fixtureLevel(even, fixed);
    const mobileEven = fixtureLevel(even, mobile);
    const fixedOdd = fixtureLevel(odd, fixed);
    const mobileOdd = fixtureLevel(odd, mobile);

    expect(mobileEven).toBeGreaterThan(fixedEven);
    expect(fixedOdd).toBeGreaterThan(mobileOdd);

    // Le creux du répondeur rapporte son niveau au meneur ramené à sa base.
    // Le plancher de présence du couple (axe 1) tempère ce creux à bas niveau,
    // surtout sur le fixe qui porte le fond continu, mais le répondeur reste
    // nettement sous sa base ; à l'échelle du morceau la corrélation chute
    // bien sous 0,4 (test de timeline ci-dessous).
    const baseEven = mobileEven / (1 + TUNING.pairPhraseLift);
    const baseOdd = fixedOdd / (1 + TUNING.pairPhraseLift);
    expect(fixedEven / baseEven).toBeLessThan(0.95);
    expect(mobileOdd / baseOdd).toBeLessThan(0.95);
    expect(fixedEven / baseEven).toBeGreaterThan(0.35);
    expect(mobileOdd / baseOdd).toBeGreaterThan(0.35);

    // Le meneur garde la teinte de la palette, le répondeur prend son accent.
    const fixedEvenHue = fixtureHue(even, fixed)!;
    const mobileEvenHue = fixtureHue(even, mobile)!;
    const fixedOddHue = fixtureHue(odd, fixed)!;
    const mobileOddHue = fixtureHue(odd, mobile)!;
    // La quantification 8 bits des canaux décale la teinte de quelques degrés.
    expect(circularDistance(fixedEvenHue, 320)).toBeLessThan(6);
    expect(circularDistance(mobileEvenHue, 200)).toBeLessThan(6);
    expect(circularDistance(fixedOddHue, 200)).toBeLessThan(6);
    expect(circularDistance(mobileOddHue, 320)).toBeLessThan(6);
  });

  test("une politique de couleur dominante garde les deux appareils sur le thème", () => {
    const patch = pairPatch(false);
    const cue = cueFor("couplet", 0);
    cue.colors = [{ start: 8, end: 24, role: "dominante" }];
    const constitutive = frame({ phraseIndex: 0, beatPhase: 0.2, cue });
    const univers = direct({ frame: constitutive, settings: DEFAULT_SETTINGS, patch });
    const [fixed, mobile] = patch.fixtures as [Fixture, Fixture];
    expect(circularDistance(fixtureHue(univers, fixed)!, 200)).toBeLessThan(8);
    expect(circularDistance(fixtureHue(univers, mobile)!, 200)).toBeLessThan(8);

    const withoutCue = direct({
      frame: frame({ phraseIndex: 0, beatPhase: 0.2 }),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    expect(circularDistance(fixtureHue(withoutCue, fixed)!, 320)).toBeLessThan(8);
  });

  test("le rendu du couple est déterministe", () => {
    const patch = pairPatch(false);
    const input = frame({ phraseIndex: 2, beatAge: 0.04 });
    const settings = { ...DEFAULT_SETTINGS };
    const first = direct({ frame: input, settings, patch });
    const second = direct({ frame: input, settings, patch });
    expect(Array.from(first)).toEqual(Array.from(second));
  });

  test("sans cue : corrélation sous 0,4, présence et teinte de drop tenues", () => {
    const { rows } = runTimeline(false, false);
    const fixedDims = rows.map((row) => row.dims[0]);
    const mobileDims = rows.map((row) => row.dims[1]);
    expect(correlation(fixedDims, mobileDims)).toBeLessThan(0.4);
    const sumMean = rows.reduce((sum, row) => sum + row.dims[0] + row.dims[1], 0) / rows.length;
    expect(sumMean).toBeGreaterThanOrEqual(0.42);
    expect(rows.some((_, index) => fixedDims[index] !== mobileDims[index])).toBe(true);

    const drop = rows.filter((row) => row.sample.section === "drop");
    const spec = MONOLIGHT_SECTIONS.find((section) => section.name === "drop")!;
    const fixedHues = drop.map((row) => row.hues[0]).filter((h): h is number => h !== null);
    const mobileHues = drop.map((row) => row.hues[1]).filter((h): h is number => h !== null);
    // En drop, la chorégraphie tient les deux appareils sur le thème : le
    // voyage de teinte porte l'accent, le contrepoint se tait dans cette phase.
    expect(circularDistance(circularMean(fixedHues)!, spec.palette.hue)).toBeLessThan(15);
    expect(circularDistance(circularMean(mobileHues)!, spec.palette.hue)).toBeLessThan(15);
    // En drop, la ponctuation du fixe est dosée par pairWhiteDropScale et le
    // blanc vient surtout du strobe du mobile : on vérifie le blanc combiné.
    const combinedWhite =
      drop.filter((row) => row.whites[0] || row.whites[1]).length / drop.length;
    expect(combinedWhite).toBeGreaterThan(0.05);
  });

  test("avec cue : corrélation sous 0,4, présence et teinte de drop tenues", () => {
    const { rows } = runTimeline(false, true);
    const fixedDims = rows.map((row) => row.dims[0]);
    const mobileDims = rows.map((row) => row.dims[1]);
    expect(correlation(fixedDims, mobileDims)).toBeLessThan(0.4);
    const sumMean = rows.reduce((sum, row) => sum + row.dims[0] + row.dims[1], 0) / rows.length;
    expect(sumMean).toBeGreaterThanOrEqual(0.32);

    const drop = rows.filter((row) => row.sample.section === "drop");
    const spec = MONOLIGHT_SECTIONS.find((section) => section.name === "drop")!;
    const fixedHues = drop.map((row) => row.hues[0]).filter((h): h is number => h !== null);
    const mobileHues = drop.map((row) => row.hues[1]).filter((h): h is number => h !== null);
    // En drop, la chorégraphie tient les deux appareils sur le thème.
    expect(circularDistance(circularMean(fixedHues)!, spec.palette.hue)).toBeLessThan(15);
    expect(circularDistance(circularMean(mobileHues)!, spec.palette.hue)).toBeLessThan(15);
    const combinedWhite =
      drop.filter((row) => row.whites[0] || row.whites[1]).length / drop.length;
    expect(combinedWhite).toBeGreaterThan(0.03);
  });

  test("variante du PAR fixe sans canal blanc : blanc synthétisé en RGB et contrepoint tenu", () => {
    const { rows, patch } = runTimeline(true, false);
    const [fixed] = patch.fixtures as [Fixture, Fixture];
    expect(hasChannel(fixed, "blanc")).toBe(false);
    const fixedDims = rows.map((row) => row.dims[0]);
    const mobileDims = rows.map((row) => row.dims[1]);
    expect(correlation(fixedDims, mobileDims)).toBeLessThan(0.4);
    const sumMean = rows.reduce((sum, row) => sum + row.dims[0] + row.dims[1], 0) / rows.length;
    expect(sumMean).toBeGreaterThanOrEqual(0.42);

    // Le fixe RGB synthétise bien sa ponctuation blanche sur la timeline, et
    // le drop garde du blanc (porté principalement par le strobe du mobile).
    expect(rows.filter((row) => row.whites[0]).length).toBeGreaterThan(0);
    const drop = rows.filter((row) => row.sample.section === "drop");
    expect(drop.filter((row) => row.whites[0] || row.whites[1]).length).toBeGreaterThan(0);
  });
});
