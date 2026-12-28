/**
 * Calibration du canal strobe et tenue de sa valeur.
 *
 * La table vient des mesures au matériel du 2026-12-16 : palier allumé fixe
 * de 0 à 7, strobe de 2,29 à 19,70 Hz entre 8 et 255. Les tests vérifient la
 * double lecture de la table puis la sortie réelle du directeur sur la
 * timeline monolight : une valeur non nulle reste tenue au moins cinq secondes.
 */

import { describe, expect, test } from "bun:test";

import { direct } from "../../src/core/dmx/director";
import { monolightFrames, type MonolightFrameSample } from "../../src/core/dmx/monolight";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import {
  STROBE_CALIBRATION,
  heldStrobeFrequency,
  strobeChannelDmx,
  strobeDmxFrequencyHz,
} from "../../src/core/dmx/strobe";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import { TUNING } from "../../src/core/dmx/tuning";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import type { ShowCue } from "../../src/core/score";
import { DEFAULT_SETTINGS } from "../../src/types";

function parFixStrobe(): { patch: Patch; fixture: Fixture } {
  const template = TEMPLATES.find((entry) => entry.id === "par-rgb-strobe-5ch");
  if (template === undefined) throw new Error("gabarit PAR 5 canaux dimmer RGB + strobe absent");
  const fixture = instantiateTemplate(template, 1, "par-strobe");
  fixture.placement.position = { x: -5, y: 0, z: 3.5 };
  fixture.placement.orientation = {
    panZeroDeg: 0,
    tiltZeroDeg: 13.8,
    panRangeDeg: 540,
    tiltRangeDeg: 180,
  };
  fixture.role = "ambiance";
  return { patch: { ...createEmptyPatch(), fixtures: [fixture] }, fixture };
}

describe("table mesurée du strobe", () => {
  test("chaque point se relit dans les deux sens", () => {
    for (const point of STROBE_CALIBRATION) {
      expect(strobeChannelDmx(point.hz)).toBe(point.dmx);
      expect(strobeDmxFrequencyHz(point.dmx)).toBeCloseTo(point.hz, 4);
    }
  });

  test("le palier 0 à 7 reste allumé fixe, le strobe démarre à 8", () => {
    for (let dmx = 0; dmx <= 7; dmx += 1) {
      expect(strobeDmxFrequencyHz(dmx)).toBe(0);
    }
    expect(strobeDmxFrequencyHz(8)).toBeGreaterThan(0);
    expect(strobeDmxFrequencyHz(255)).toBeCloseTo(19.7046, 3);
  });
});

describe("sortie réelle du canal strobe", () => {
  test("le PAR fixe écrit la table calibrée et tient chaque valeur au moins cinq secondes", () => {
    const { patch } = parFixStrobe();
    const strobeChannel = 5; // dimmer, rouge, vert, bleu, strobe
    let current: number | null = null;
    let since = 0;
    let changes = 0;
    for (const sample of monolightFrames({ seed: 7 })) {
      const univers = direct({
        frame: sample.frame,
        settings: DEFAULT_SETTINGS,
        patch,
      });
      const value = univers[strobeChannel - 1] ?? 0;
      if (value === 0) continue;
      expect(value).toBe(strobeChannelDmx(heldStrobeFrequency(sample.frame)));
      if (current === null) {
        current = value;
        since = sample.time;
        continue;
      }
      if (value === current) continue;
      expect(sample.time - since).toBeGreaterThanOrEqual(TUNING.strobeHoldSec);
      current = value;
      since = sample.time;
      changes += 1;
    }
    expect(changes).toBeGreaterThanOrEqual(2);
  });
});

function cueFor(sample: MonolightFrameSample): ShowCue {
  const scene = sample.frame.scene;
  const intense = sample.section === "drop" || sample.section === "refrain";
  return {
    index: scene.index,
    start: scene.start,
    end: scene.end,
    section: null,
    group: null,
    role: scene.role ?? "couplet",
    mood: scene.mood,
    reason: scene.reason ?? "section",
    intent: {
      energy: intense ? 0.9 : 0.7,
      contrast: 0.7,
      focus: "ecran",
      color: "accent",
    },
    colors: [{ start: 0, end: 100, role: "accent" }],
    gestures: [
      { level: "4", start: 0, end: 100, kind: intense ? "varier" : "tenir", intensity: 0.7 },
    ],
    looks: [
      {
        start: 0,
        end: 100,
        phraseIndex: 0,
        look: "coupe",
        solo: "bascule",
        movement: "croisement",
      },
    ],
    safety: { flash: 1, strobe: 1, white: true, motion: true },
    rhythm: { theme: "drop", motifs: ["kick"], startBar: 0 },
    rests: [],
    sceneIndex: scene.index,
  };
}

describe("tenue du canal strobe avec un cue actif", () => {
  test("la timeline portée par frame.cue change le canal strobe au plus tôt après strobeHoldSec", () => {
    const { patch } = parFixStrobe();
    let current: number | null = null;
    let since = 0;
    let changes = 0;
    for (const base of monolightFrames({ seed: 7 })) {
      const sample = { ...base, frame: { ...base.frame, cue: cueFor(base) } };
      const univers = direct({
        frame: sample.frame,
        settings: DEFAULT_SETTINGS,
        patch,
      });
      const value = univers[4] ?? 0;
      if (value === 0) continue;
      if (current === null) {
        current = value;
        since = sample.time;
        continue;
      }
      if (value === current) continue;
      expect(sample.time - since).toBeGreaterThanOrEqual(TUNING.strobeHoldSec);
      changes += 1;
      current = value;
      since = sample.time;
    }
    expect(changes).toBeGreaterThanOrEqual(1);
  });
});
