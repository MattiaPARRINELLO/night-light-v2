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
import type { Fixture, FixtureRole, Patch } from "../../src/core/dmx/types";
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

  test("le canal strobe suit le tirage tenu pour plusieurs seeds, rôles et tailles de troupe", () => {
    const template = TEMPLATES.find((entry) => entry.id === "par-rgb-strobe-5ch");
    if (template === undefined) throw new Error("gabarit PAR 5 canaux dimmer RGB + strobe absent");
    const roles: readonly FixtureRole[] = ["ambiance", "accent"];
    for (const count of [1, 2, 4] as const) {
      for (const seed of [1, 7, 23]) {
        const fixtures = Array.from({ length: count }, (_, index) => {
          const fixture = instantiateTemplate(template, 1 + index * 5, `par-${index}`);
          fixture.placement.position = { x: -5 + index, y: 0, z: 3.5 };
          fixture.role = roles[index % roles.length]!;
          return fixture;
        });
        const patch: Patch = { ...createEmptyPatch(), fixtures };
        for (const sample of monolightFrames({ seed })) {
          const univers = direct({ frame: sample.frame, settings: DEFAULT_SETTINGS, patch });
          const expected = strobeChannelDmx(heldStrobeFrequency(sample.frame));
          for (const fixture of fixtures) {
            const channel = fixture.channels.find((slot) => slot.fn === "strobe")!;
            const value = univers[channel.address - 1] ?? 0;
            expect(value === 0 || value === expected).toBe(true);
          }
        }
      }
    }
  });

  test("la valeur du canal ne change pas avant strobeHoldSec sur la timeline avec cue", () => {
    const template = TEMPLATES.find((entry) => entry.id === "par-rgb-strobe-5ch");
    if (template === undefined) throw new Error("gabarit PAR 5 canaux dimmer RGB + strobe absent");
    const fixture = instantiateTemplate(template, 1, "par-strobe");
    fixture.placement.position = { x: -5, y: 0, z: 3.5 };
    fixture.role = "accent";
    const patch: Patch = { ...createEmptyPatch(), fixtures: [fixture] };
    const samples = monolightFrames({ seed: 11 });
    let last: { value: number; since: number } | null = null;
    let changes = 0;
    for (const sample of samples) {
      const univers = direct({ frame: sample.frame, settings: DEFAULT_SETTINGS, patch });
      const value = univers[4] ?? 0;
      if (value === 0) continue;
      expect(value).toBe(strobeChannelDmx(heldStrobeFrequency(sample.frame)));
      if (last === null) {
        last = { value, since: sample.time };
        continue;
      }
      if (value === last.value) continue;
      expect(sample.time - last.since).toBeGreaterThanOrEqual(TUNING.strobeHoldSec);
      last = { value, since: sample.time };
      changes += 1;
    }
    expect(changes).toBeGreaterThanOrEqual(1);
  });
});
