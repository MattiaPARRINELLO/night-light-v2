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
import type { Fixture, FixtureRole, Patch } from "../../src/core/dmx/types";
import { buildLiveCue } from "../../src/core/liveCue";
import { EMPTY_LIVE_MUSIC } from "../../src/core/liveDirector";
import type { ShowCue } from "../../src/core/score";
import { DEFAULT_SETTINGS } from "../../src/types";

function refrainCue(sceneIndex: number): ShowCue {
  return {
    index: 0,
    start: 0,
    end: 60,
    section: null,
    group: null,
    role: "refrain",
    mood: "explosif",
    reason: "section",
    intent: { energy: 0.9, contrast: 0.8, focus: "ecran", color: "accent" },
    colors: [{ start: 0, end: 60, role: "accent" }],
    gestures: [{ level: "4", start: 0, end: 60, kind: "frapper", intensity: 0.9 }],
    looks: [
      {
        start: 0,
        end: 60,
        phraseIndex: 0,
        look: "coupe",
        solo: "bascule",
        movement: "croisement",
      },
    ],
    safety: { flash: 1, strobe: 1, white: true, motion: true },
    rhythm: { theme: "refrain", motifs: ["kick", "contretemps", "silence"], startBar: 0 },
    rests: [],
    sceneIndex,
  };
}

function cueForSample(sample: MonolightFrameSample, seed: number): ShowCue {
  const { time, frame } = sample;
  if (time >= 42 && time < 43) {
    return buildLiveCue({
      music: {
        ...EMPTY_LIVE_MUSIC,
        level: 0.7,
        energy: 0.8,
        beat: 0.9,
        beatAge: 0.05,
        beatIndex: Math.floor(time / 0.5),
        beatInterval: 0.5,
        drop: 0.9,
        dropAge: 0.05,
        impactStrength: 0.9,
      },
      t: time,
      seed,
      sceneIndex: frame.scene.index,
    });
  }
  if (time >= 43 && time < 44) {
    return buildLiveCue({
      music: {
        ...EMPTY_LIVE_MUSIC,
        level: 0.7,
        energy: 0.6,
        beat: 0.9,
        beatAge: 0.05,
        beatIndex: Math.floor(time / 0.5),
        beatInterval: 0.5,
        pulseRate: 1,
      },
      t: time,
      seed,
      sceneIndex: frame.scene.index,
    });
  }
  return refrainCue(frame.scene.index);
}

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
    panRangeDeg: 360,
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

  test("la timeline avec cue tient la fréquence du canal strobe pour plusieurs seeds et rôles", () => {
    const template = TEMPLATES.find((entry) => entry.id === "par-rgb-strobe-5ch");
    if (template === undefined) throw new Error("gabarit PAR 5 canaux dimmer RGB + strobe absent");
    for (const role of ["ambiance", "accent"] as const) {
      const fixture = instantiateTemplate(template, 1, "par-strobe");
      fixture.placement.position = { x: -5, y: 0, z: 3.5 };
      fixture.role = role;
      const patch: Patch = { ...createEmptyPatch(), fixtures: [fixture] };
      const strobeChannel = fixture.channels.find((slot) => slot.fn === "strobe")!;
      for (const seed of [1, 7, 23]) {
        let last: { value: number; since: number } | null = null;
        let lit = 0;
        let changes = 0;
        for (const raw of monolightFrames({ seed })) {
          const frame = { ...raw.frame, cue: cueForSample(raw, seed) };
          const univers = direct({ frame, settings: DEFAULT_SETTINGS, patch });
          const value = univers[strobeChannel.address - 1] ?? 0;
          if (value === 0) continue;
          lit += 1;
          expect(value).toBe(strobeChannelDmx(heldStrobeFrequency(frame)));
          if (last === null) {
            last = { value, since: raw.time };
            continue;
          }
          if (value === last.value) continue;
          expect(raw.time - last.since).toBeGreaterThanOrEqual(TUNING.strobeHoldSec);
          last = { value, since: raw.time };
          changes += 1;
        }
        expect(lit).toBeGreaterThan(0);
        expect(changes).toBeGreaterThanOrEqual(1);
      }
    }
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
