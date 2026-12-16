/**
 * Présence du couple fixe + mobile et lisibilité de l'intro.
 *
 * Le couple (un PAR fixe d'ambiance et un wash mobile) relevait son plancher
 * sans combler les creux planifiés. Ces tests figent les cibles de présence,
 * le dosage fixe/mobile, le garde-fou du creux planifié et le cas d'un PAR
 * réel sans canal blanc.
 */

import { describe, expect, test } from "bun:test";

import { direct } from "../../src/core/dmx/director";
import { lookbookForRole, soloLookbookForRole } from "../../src/core/dmx/looks";
import { MONOLIGHT_SECTIONS, monolightFrames } from "../../src/core/dmx/monolight";
import { ROLE_MOVEMENTS } from "../../src/core/dmx/movements";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import type { ShowCue } from "../../src/core/score";
import { DEFAULT_SETTINGS } from "../../src/types";

const PAR_TEMPLATE = TEMPLATES.find((template) => template.id === "par-rgbw-4ch")!;
const WASH_TEMPLATE = TEMPLATES.find((template) => template.id === "wash-rgbw-9ch")!;

function pairPatch(parWithoutWhite = false): Patch {
  const par = instantiateTemplate(PAR_TEMPLATE, 1, "par-fixe");
  par.placement.position = { x: -5, y: 0, z: 3.5 };
  par.placement.orientation = {
    panZeroDeg: 0,
    tiltZeroDeg: 13.8,
    panRangeDeg: 540,
    tiltRangeDeg: 180,
  };
  par.role = "ambiance";
  if (parWithoutWhite) {
    par.channels = par.channels.filter((channel) => channel.fn !== "blanc");
  }
  const wash = instantiateTemplate(WASH_TEMPLATE, 5, "wash-mobile");
  wash.placement.position = { x: 5, y: 0, z: 0 };
  wash.placement.orientation = {
    panZeroDeg: -90,
    tiltZeroDeg: 16.7,
    panRangeDeg: 540,
    tiltRangeDeg: 180,
  };
  return { ...createEmptyPatch(), fixtures: [par, wash] };
}

function cueFor(frame: FrameState, sectionName: string): ShowCue {
  const index = MONOLIGHT_SECTIONS.findIndex((section) => section.name === sectionName);
  const spec = MONOLIGHT_SECTIONS[index]!;
  const looks = [];
  for (let phrase = 0, start = spec.startSec; start < spec.endSec; phrase += 1, start += 8) {
    const book = lookbookForRole(spec.role, spec.mood);
    const soloBook = soloLookbookForRole(spec.role, spec.mood);
    const movements = ROLE_MOVEMENTS[spec.role];
    looks.push({
      start,
      end: Math.min(start + 8, spec.endSec),
      phraseIndex: Math.floor(start / 8),
      look: book[phrase % book.length]!,
      solo: soloBook[phrase % soloBook.length]!,
      movement: movements[phrase % movements.length]!,
    });
  }
  return {
    index,
    start: spec.startSec,
    end: spec.endSec,
    section: null,
    group: null,
    role: spec.role,
    mood: spec.mood,
    reason: spec.role === "drop" ? "drop" : spec.role === "montee" ? "build" : "section",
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
    rhythm: {
      theme: spec.role as ShowCue["rhythm"]["theme"],
      motifs: ["kick"],
      startBar: Math.floor(spec.startSec / 2),
    },
    rests: [],
    sceneIndex: frame.scene.index,
  };
}

function channel01(univers: Uint8Array, fixture: Fixture, fn: string): number {
  const slot = fixture.channels.find((channel) => channel.fn === fn);
  return slot === undefined ? 0 : (univers[slot.address - 1] ?? 0) / 255;
}

function fixtureDimmer(univers: Uint8Array, fixture: Fixture): number {
  if (fixture.channels.some((channel) => channel.fn === "dimmer")) {
    return channel01(univers, fixture, "dimmer");
  }
  return Math.max(
    channel01(univers, fixture, "rouge"),
    channel01(univers, fixture, "vert"),
    channel01(univers, fixture, "bleu"),
    channel01(univers, fixture, "blanc"),
  );
}

function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((total, value) => total + value, 0) / values.length;
}

function percentile(values: readonly number[], ratio: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(ratio * sorted.length))] ?? 0;
}

interface PairReport {
  introCombined: number;
  introFixed: number;
  introMobile: number;
  sumMean: number;
  dropOverIntro: number;
  dropFixed: number;
  dropMobile: number;
  refrainP95: number;
}

function measurePair(patch: Patch, withCue = false): PairReport {
  const frames = monolightFrames({ seed: 7 });
  const samples = frames.map((sample) => {
    const frame = withCue
      ? { ...sample.frame, cue: cueFor(sample.frame, sample.section) }
      : sample.frame;
    const univers = direct({ frame, settings: DEFAULT_SETTINGS, patch });
    return {
      section: sample.section,
      dims: patch.fixtures.map((fixture) => fixtureDimmer(univers, fixture)),
    };
  });
  const combined = samples.map((sample) => (sample.dims[0]! + sample.dims[1]!) / 2);
  const sum = samples.map((sample) => sample.dims[0]! + sample.dims[1]!);
  const sectionValues = (name: string, values: readonly number[]): number[] =>
    samples
      .map((sample, index) => (sample.section === name ? values[index]! : null))
      .filter((value): value is number => value !== null);
  const sectionMean = (name: string, values: readonly number[]): number =>
    mean(sectionValues(name, values));
  const sectionDims = (name: string, fixtureIndex: number): number[] =>
    samples
      .filter((sample) => sample.section === name)
      .map((sample) => sample.dims[fixtureIndex]!);
  const introCombined = sectionMean("intro", combined);
  const dropCombined = sectionMean("drop", combined);
  const refrainCombined = samples
    .filter((sample) => sample.section === "refrain")
    .map((sample) => (sample.dims[0]! + sample.dims[1]!) / 2);
  return {
    introCombined,
    introFixed: mean(sectionDims("intro", 0)),
    introMobile: mean(sectionDims("intro", 1)),
    sumMean: mean(sum),
    dropOverIntro: introCombined > 0 ? dropCombined / introCombined : 0,
    dropFixed: mean(sectionDims("drop", 0)),
    dropMobile: mean(sectionDims("drop", 1)),
    refrainP95: percentile(refrainCombined, 0.95),
  };
}

describe("présence du couple fixe + mobile", () => {
  const patch = pairPatch();

  for (const withCue of [false, true]) {
    test(`intro lisible et présence mesurée ${withCue ? "avec cue" : "sans cue"}`, () => {
      const report = measurePair(patch, withCue);
      expect(report.introCombined).toBeGreaterThanOrEqual(0.05);
      expect(report.introCombined).toBeLessThanOrEqual(0.08);
      expect(report.sumMean).toBeGreaterThan(0.42);
      expect(report.dropOverIntro).toBeGreaterThanOrEqual(3);
      expect(report.refrainP95).toBeLessThan(0.65);
    });
  }

  test("le fixe tient le fond, la tête mobile reste portée par ses accents", () => {
    for (const withCue of [false, true]) {
      const report = measurePair(patch, withCue);
      expect(report.introFixed).toBeGreaterThan(report.introMobile);
      expect(report.introFixed).toBeLessThan(0.25);
      expect(report.dropMobile).toBeGreaterThan(report.dropFixed);
    }
  });

  test("le PAR réel sans canal blanc garde la même présence", () => {
    const withWhite = measurePair(patch);
    const withoutWhite = measurePair(pairPatch(true));
    expect(withoutWhite.introCombined).toBeCloseTo(withWhite.introCombined, 3);
    // La ponctuation blanche du fixe (axe blanc) passe par le canal W s'il
    // existe et par R=G=B sinon : l'écart de somme reste sous 1 % du niveau.
    expect(Math.abs(withoutWhite.sumMean - withWhite.sumMean)).toBeLessThan(0.01);
    expect(withoutWhite.introCombined).toBeGreaterThanOrEqual(0.05);
    expect(withoutWhite.introCombined).toBeLessThanOrEqual(0.08);
  });

  test("un creux planifié n'est jamais comblé par le plancher du couple", () => {
    const sample = monolightFrames({ seed: 7 }).find(
      (entry) => Math.abs(entry.time - 4) < 0.02,
    )!;
    const base = direct({ frame: sample.frame, settings: DEFAULT_SETTINGS, patch });
    const rest = direct({
      frame: { ...sample.frame, rest: 1 },
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const withdrawal = direct({
      frame: { ...sample.frame, withdrawal: 1 },
      settings: DEFAULT_SETTINGS,
      patch,
    });
    patch.fixtures.forEach((fixture) => {
      const baseDimmer = fixtureDimmer(base, fixture);
      expect(fixtureDimmer(rest, fixture)).toBeLessThan(baseDimmer * 0.7);
      expect(fixtureDimmer(withdrawal, fixture)).toBeLessThan(baseDimmer * 0.5);
    });
  });

  test("le directeur reste une fonction pure du temps musical", () => {
    const sample = monolightFrames({ seed: 7 }).find(
      (entry) => Math.abs(entry.time - 16) < 0.02,
    )!;
    const first = direct({ frame: sample.frame, settings: DEFAULT_SETTINGS, patch });
    const second = direct({ frame: sample.frame, settings: DEFAULT_SETTINGS, patch });
    expect([...first]).toEqual([...second]);
  });
});
