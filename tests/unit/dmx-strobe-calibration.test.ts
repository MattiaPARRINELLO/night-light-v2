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
import { monolightFrames } from "../../src/core/dmx/monolight";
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
import { DEFAULT_SETTINGS } from "../../src/types";

function accentAndCompanion(): { patch: Patch; strobeChannel: number } {
  const template = TEMPLATES.find((entry) => entry.id === "par-rgb-strobe-5ch");
  if (template === undefined) throw new Error("gabarit PAR 5 canaux dimmer RGB + strobe absent");
  const accent = instantiateTemplate(template, 1, "par-accent");
  accent.role = "accent";
  accent.placement.position = { x: -5, y: 0, z: 3.5 };
  const companion = instantiateTemplate(template, 6, "par-voisin");
  companion.role = "ambiance";
  companion.placement.position = { x: 5, y: 0, z: 3.5 };
  return {
    patch: { ...createEmptyPatch(), fixtures: [accent, companion] },
    strobeChannel: 5, // dimmer, rouge, vert, bleu, strobe
  };
}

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

  test("un appareil d'accent tient la table calibrée sur la salve d'impact, pas sur les temps", () => {
    const { patch, strobeChannel } = accentAndCompanion();
    const base = monolightFrames({ seed: 7 })[0]?.frame;
    if (base === undefined) throw new Error("timeline monolight vide");
    const universFor = (overrides: Partial<typeof base>): Uint8Array =>
      direct({
        frame: { ...base, ...overrides },
        settings: DEFAULT_SETTINGS,
        patch,
      });

    const ages = [0, 0.05, 0.1, 0.2, 0.3, 0.4];
    const values = ages.map((dropAge) => {
      const frame = {
        ...base,
        t: 10 + dropAge,
        drop: 1,
        dropAge,
        beat: 0,
        beatAge: Infinity,
      };
      const value = universFor(frame)[strobeChannel - 1] ?? 0;
      expect(value).toBe(strobeChannelDmx(heldStrobeFrequency(frame)));
      return value;
    });
    expect(values[0]).toBeGreaterThan(0);
    expect(new Set(values).size).toBe(1);

    const beat = direct({
      frame: {
        ...base,
        t: 10,
        drop: 0,
        dropAge: Infinity,
        beat: 1,
        beatAge: 0,
        scene: { ...base.scene, role: "intro", mood: "calme" },
      },
      settings: DEFAULT_SETTINGS,
      patch,
    });
    expect(beat[strobeChannel - 1]).toBe(0);
  });
});
