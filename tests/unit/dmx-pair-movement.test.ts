/**
 * Mouvement de la tête mobile du couple fixe + mobile avec un vrai cue.
 *
 * Le wash latéral passe par le pipeline unifié (`mobileAim`) dès que la frame
 * porte un cue. Ces tests vérifient que la figure du cue et la grille musicale
 * font bouger la tête sur la timeline de référence, sans dépendre de l'ancien
 * balayage angulaire borné supprimé du directeur.
 */

import { describe, expect, test } from "bun:test";

import { direct } from "../../src/core/dmx/director";
import { lookbookForRole, soloLookbookForRole } from "../../src/core/dmx/looks";
import {
  MONOLIGHT_SECTIONS,
  monolightFrames,
  type MonolightFrameSample,
} from "../../src/core/dmx/monolight";
import { ROLE_MOVEMENTS } from "../../src/core/dmx/movements";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import type { ShowCue } from "../../src/core/score";
import type { SceneRole } from "../../src/core/show";
import { DEFAULT_SETTINGS } from "../../src/types";

const FRAMES = monolightFrames({ seed: 7 });
const PAN_RANGE = 360;

function pairPatch(): Patch {
  const par = instantiateTemplate(TEMPLATES[0]!, 1, "par-fixe");
  par.placement.position = { x: -5, y: 0, z: 3.5 };
  par.placement.orientation = {
    panZeroDeg: 0,
    tiltZeroDeg: 13.8,
    panRangeDeg: PAN_RANGE,
    tiltRangeDeg: 180,
  };
  par.role = "ambiance";
  const wash = instantiateTemplate(TEMPLATES[1]!, 5, "wash-mobile");
  wash.placement.position = { x: 5, y: 0, z: 0 };
  wash.placement.orientation = {
    panZeroDeg: -90,
    tiltZeroDeg: 16.7,
    panRangeDeg: PAN_RANGE,
    tiltRangeDeg: 180,
  };
  return { ...createEmptyPatch(), fixtures: [par, wash] };
}

function cueFor(section: MonolightFrameSample): ShowCue {
  const index = MONOLIGHT_SECTIONS.findIndex((entry) => entry.name === section.section);
  const spec = MONOLIGHT_SECTIONS[index]!;
  const role = spec.role as SceneRole;
  const book = lookbookForRole(role, spec.mood);
  const soloBook = soloLookbookForRole(role, spec.mood);
  const movements = ROLE_MOVEMENTS[role];
  const looks = [];
  for (let phrase = 0, start = spec.startSec; start < spec.endSec; phrase += 1, start += 8) {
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
    rhythm: { theme: spec.role, motifs: ["kick"], startBar: Math.floor(spec.startSec / 2) },
    rests: [],
    sceneIndex: section.frame.scene.index,
  } as ShowCue;
}

function cuedFrame(sample: MonolightFrameSample, lookMovement?: string): FrameState {
  const cue = cueFor(sample);
  if (lookMovement !== undefined) {
    cue.looks = cue.looks.map((step) => ({
      ...step,
      movement: lookMovement as ShowCue["looks"][number]["movement"],
    }));
  }
  return { ...sample.frame, cue };
}

function rawChannel(univers: Uint8Array, fixture: Fixture, fn: string): number {
  const slot = fixture.channels.find((channel) => channel.fn === fn);
  return slot === undefined ? 0 : (univers[slot.address - 1] ?? 0);
}

function sampleAt(time: number): MonolightFrameSample {
  return FRAMES.find((entry) => Math.abs(entry.time - time) < 0.02)!;
}

describe("couple fixe + mobile : mouvement unifié avec cue", () => {
  test("la figure du cue modifie réellement le pan et le tilt du mobile", () => {
    const patch = pairPatch();
    const sample = sampleAt(10);
    const mobile = patch.fixtures[1]!;
    const balayage = direct({
      frame: cuedFrame(sample, "balayage"),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const cercle = direct({
      frame: cuedFrame(sample, "cercle"),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    expect([rawChannel(balayage, mobile, "pan"), rawChannel(balayage, mobile, "tilt")]).not.toEqual([
      rawChannel(cercle, mobile, "pan"),
      rawChannel(cercle, mobile, "tilt"),
    ]);
  });

  test("le mobile balaie réellement la salle sur la timeline avec cue", () => {
    const patch = pairPatch();
    const mobile = patch.fixtures[1]!;
    const raws: number[] = [];
    for (const sample of FRAMES) {
      const univers = direct({
        frame: cuedFrame(sample),
        settings: DEFAULT_SETTINGS,
        patch,
      });
      const raw = rawChannel(univers, mobile, "pan");
      expect(raw).toBeGreaterThanOrEqual(0);
      expect(raw).toBeLessThanOrEqual(255);
      raws.push(raw);
    }
    expect(new Set(raws).size).toBeGreaterThanOrEqual(8);
    const panDegrees = raws.map((raw) => (raw / 255) * PAN_RANGE);
    const sorted = [...panDegrees].sort((a, b) => a - b);
    const span =
      sorted[Math.floor(sorted.length * 0.95)]! - sorted[Math.floor(sorted.length * 0.05)]!;
    expect(span).toBeGreaterThan(5);
  });

  test("le drop et la montée déplacent le tilt du mobile", () => {
    const patch = pairPatch();
    const mobile = patch.fixtures[1]!;
    const couplet = direct({
      frame: cuedFrame(sampleAt(10)),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const drop = direct({
      frame: cuedFrame(sampleAt(34.5)),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    expect(rawChannel(couplet, mobile, "tilt")).not.toBe(rawChannel(drop, mobile, "tilt"));
  });

  test("le mouvement du couple reste une fonction pure de la frame", () => {
    const patch = pairPatch();
    const frame = cuedFrame(sampleAt(28));
    const first = direct({ frame, settings: DEFAULT_SETTINGS, patch });
    const second = direct({ frame, settings: DEFAULT_SETTINGS, patch });
    expect([...first]).toEqual([...second]);
  });
});
