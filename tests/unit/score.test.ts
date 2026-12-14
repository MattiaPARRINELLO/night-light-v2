/**
 * Tests de la partition de show (#270).
 *
 * La partition projette le plan courant : un cue par scène, aux mêmes bornes,
 * avec une intention, des gestes de phrase alignés sur la grille et un budget
 * de sécurité. Les tests couvrent la couverture sans trou ni recouvrement, le
 * déterminisme, les intentions, les gestes, les capacités du patch, les replis
 * sans analyse et la lecture du cue courant.
 */

import { describe, expect, test } from "bun:test";

import { createEmptyPatch } from "../../src/core/dmx/patch";
import { gridPositionAt } from "../../src/core/grid";
import { TEMPLATES, instantiateTemplate } from "../../src/core/dmx/templates";
import type { Patch } from "../../src/core/dmx/types";
import {
  buildShowScore,
  cueAt,
  gestureAt,
  scoreCapabilities,
  scorePhraseLevel,
  type ColorPolicy,
  type CueFocus,
  type PhraseGestureKind,
  type ShowScore,
} from "../../src/core/score";
import { buildShowPlan, type ShowPlan } from "../../src/core/show";
import type { Analysis, AnalysisGrid } from "../../src/types";
import { corpusAnalyses, longTrackAnalysis } from "../support/corpus";

function analysis(overrides: Partial<Analysis> = {}): Analysis {
  return {
    schema: 2,
    duration: 120,
    tempo: 128,
    beatCount: 200,
    beatPeriod: 60 / 128,
    beats: [],
    onsets: [],
    energy: [
      [0, 0.2],
      [40, 0.5],
      [80, 0.95],
      [120, 0.3],
    ],
    bass: [
      [0, 0.2],
      [120, 0.6],
    ],
    mid: [
      [0, 0.3],
      [120, 0.5],
    ],
    high: [
      [0, 0.2],
      [120, 0.6],
    ],
    sections: [],
    builds: [],
    ...overrides,
  };
}

/** Grille fiable de 4/4 à 120 BPM : mesures de 2 s, phrases de 8, 16 et 32 s. */
function gridFor(duration: number): AnalysisGrid {
  const bars: number[] = [];
  for (let time = 0; time < duration; time += 2) bars.push(Number(time.toFixed(3)));
  const every = (step: number): number[] => bars.filter((_, index) => index % step === 0);
  return {
    confidence: 0.92,
    stable: true,
    downbeat: 0,
    downbeatIndex: 0,
    barPeriod: 2,
    meter: 4,
    bars,
    phrases: { "4": every(4), "8": every(8), "16": every(16) },
    phraseConfidence: { "4": 0.9, "8": 0.85, "16": 0.8 },
  };
}

function griddedAnalysis(overrides: Partial<Analysis> = {}): Analysis {
  const beats: number[] = [];
  for (let time = 0; time <= 64; time += 0.5) beats.push(Number(time.toFixed(3)));
  return analysis({
    duration: 64,
    tempo: 120,
    beatPeriod: 0.5,
    beatCount: beats.length,
    beats,
    onsets: [...beats],
    grid: gridFor(64),
    sections: [
      { start: 0, end: 16, label: "calme", energy: 0.3, kind: "couplet", group: "A" },
      { start: 16, end: 40, label: "montee", energy: 0.6, kind: "developpement", group: "B" },
      { start: 40, end: 64, label: "intense", energy: 0.9, kind: "refrain", group: "A" },
    ],
    builds: [{ start: 36, end: 40, strength: 0.9 }],
    energy: [
      [0, 0.25],
      [16, 0.5],
      [40, 0.95],
      [52, 0.8],
      [64, 0.5],
    ],
    ...overrides,
  });
}

function expectContinuous(score: ShowScore, duration: number): void {
  expect(score.duration).toBeCloseTo(duration, 2);
  expect(score.cues.length).toBeGreaterThan(0);
  expect(score.cues[0]!.start).toBeCloseTo(0, 3);
  for (let index = 0; index < score.cues.length; index += 1) {
    const cue = score.cues[index]!;
    expect(cue.index).toBe(index);
    expect(cue.end).toBeGreaterThan(cue.start);
    if (index > 0) {
      expect(Math.abs(cue.start - score.cues[index - 1]!.end)).toBeLessThanOrEqual(0.002);
    }
    expect(Number.isFinite(cue.start)).toBe(true);
    expect(Number.isFinite(cue.end)).toBe(true);
    expect(cue.intent.energy).toBeGreaterThanOrEqual(0);
    expect(cue.intent.energy).toBeLessThanOrEqual(1);
    expect(cue.intent.contrast).toBeGreaterThanOrEqual(0);
    expect(cue.intent.contrast).toBeLessThanOrEqual(1);
    expect(cue.safety.flash).toBeGreaterThanOrEqual(0);
    expect(cue.safety.flash).toBeLessThanOrEqual(1);
    expect(cue.safety.strobe).toBeGreaterThanOrEqual(0);
    expect(cue.safety.strobe).toBeLessThanOrEqual(1);
    for (const gesture of cue.gestures) {
      expect(gesture.intensity).toBeGreaterThanOrEqual(0);
      expect(gesture.intensity).toBeLessThanOrEqual(1);
      expect(gesture.end).toBeGreaterThan(gesture.start);
      expect(gesture.start).toBeGreaterThanOrEqual(cue.start - 0.002);
      expect(gesture.end).toBeLessThanOrEqual(cue.end + 0.002);
    }
    if (cue.gestures.length > 0) {
      expect(cue.gestures[0]!.start).toBeCloseTo(cue.start, 2);
      expect(cue.gestures[cue.gestures.length - 1]!.end).toBeCloseTo(cue.end, 2);
      for (let index = 1; index < cue.gestures.length; index += 1) {
        expect(cue.gestures[index]!.start).toBeCloseTo(cue.gestures[index - 1]!.end, 3);
      }
    }
  }
  expect(score.cues[score.cues.length - 1]!.end).toBeCloseTo(duration, 2);
}

describe("partition de show : projection du plan", () => {
  test("un cue par scène, mêmes bornes, rôle et raison", () => {
    const data = griddedAnalysis();
    const plan = buildShowPlan(data, false);
    const score = plan.score!;
    expect(score).toBeDefined();
    expect(score.cues).toHaveLength(plan.scenes.length);
    for (let index = 0; index < plan.scenes.length; index += 1) {
      const scene = plan.scenes[index]!;
      const cue = score.cues[index]!;
      expect(cue.sceneIndex).toBe(scene.index);
      expect(cue.start).toBe(scene.start);
      expect(cue.end).toBe(scene.end);
      expect(cue.role).toBe(scene.role);
      expect(cue.reason).toBe(scene.reason);
      expect(cue.intent.energy).toBeCloseTo(scene.intensity, 3);
    }
    expectContinuous(score, plan.duration);
  });

  test("couverture, bornes et déterminisme sur le corpus et la piste longue", () => {
    const tracks = [
      ...corpusAnalyses().map((track) => ({ name: track.name, analysis: track.analysis })),
      { name: "long", analysis: longTrackAnalysis() },
    ];
    for (const track of tracks) {
      const plan = buildShowPlan(track.analysis, false);
      const first = plan.score!;
      const second = buildShowScore(plan, track.analysis, { reduced: false });
      expect(first, track.name).toBeDefined();
      expectContinuous(first, plan.duration);
      expect(second.cues).toEqual(first.cues);
      expect(buildShowPlan(track.analysis, false).score).toEqual(first);
    }
  });

  test("un plan manuel troué ou qui se chevauche est recalé sans trou ni recouvrement", () => {
    const data = griddedAnalysis();
    const base = buildShowPlan(data, false);
    const scenes = base.scenes.map((scene, index) =>
      index === 0
        ? { ...scene, start: 4, end: 12 }
        : index === 1
          ? { ...scene, start: 8, end: 20 }
          : scene,
    );
    const plan: ShowPlan = { ...base, scenes };
    const score = buildShowScore(plan, data);
    expectContinuous(score, plan.duration);
    expect(score.cues).toHaveLength(scenes.length);
  });

  test("les sections locales et les groupes sont repris, pas la section globale", () => {
    const data = griddedAnalysis();
    const plan = buildShowPlan(data, false);
    const score = plan.score!;
    const groups = new Set(score.cues.map((cue) => cue.group));
    expect(groups.has("A") || groups.has("B")).toBe(true);
    const opening = score.cues[0]!;
    expect(opening.section?.label).toBe("calme");
    expect(opening.section?.kind).toBe("couplet");
    expect(opening.group).toBe("A");

    const global = analysis({
      duration: 64,
      sections: [{ start: 0, end: 64, label: "intense", energy: 0.5, group: "Z" }],
    });
    const globalScore = buildShowPlan(global, false).score!;
    for (const cue of globalScore.cues) {
      expect(cue.section).toBeNull();
      expect(cue.group).toBeNull();
    }
  });
});

describe("partition de show : repli et mode direct", () => {
  test("sans analyse complète ni grille, le repli reste continu et sûr", () => {
    const empty = analysis({
      duration: 30,
      beats: [],
      onsets: [],
      grid: undefined,
      sections: [],
      builds: [],
      energy: [[0, 0.3]],
    });
    const plan = buildShowPlan(empty, false);
    const score = plan.score!;
    expect(score.phraseLevel).toBe("4");
    expectContinuous(score, 30);
    expect(score.cues.every((cue) => cue.safety.flash > 0)).toBe(true);
    expect(score.cues.every((cue) => cue.gestures.length > 0)).toBe(true);

    const viaNull = buildShowScore(plan, null);
    expect(viaNull.cues).toEqual(score.cues);
    expect(scorePhraseLevel(undefined)).toBe("4");
  });

  test("un plan sans scène retombe sur un cue de repli", () => {
    const data = griddedAnalysis();
    const plan: ShowPlan = { ...buildShowPlan(data, false), scenes: [] };
    delete plan.score;
    const score = buildShowScore(plan, data);
    expect(score.cues).toHaveLength(1);
    expect(score.cues[0]!.start).toBe(0);
    expect(score.cues[0]!.end).toBeCloseTo(plan.duration, 2);
    expect(score.cues[0]!.role).toBe("intro");
    expect(score.cues[0]!.gestures).toHaveLength(1);
  });

  test("le mode réduit durcit le budget de sécurité", () => {
    const plan = buildShowPlan(griddedAnalysis(), true);
    const score = plan.score!;
    expect(score.cues.length).toBeGreaterThan(0);
    for (const cue of score.cues) {
      expect(cue.safety).toEqual({ flash: 0, strobe: 0, white: false, motion: false });
    }
  });
});

describe("partition de show : motifs et repos planifiés (#272)", () => {
  test("chaque cue porte un thème et un motif par mesure, déterministes", () => {
    const data = griddedAnalysis();
    const plan = buildShowPlan(data, false);
    const score = plan.score!;
    const themes = new Set(["montee", "drop", "refrain", "couplet", "repos"]);
    const motifs = new Set(["kick", "contretemps", "croches", "silence"]);
    const roundedRests = plan.rests.map((window) => ({
      ...window,
      start: Math.round(window.start * 1000) / 1000,
      end: Math.round(window.end * 1000) / 1000,
    }));
    expect(score.rests).toEqual(roundedRests);
    expect(score.withdrawals).toEqual(plan.withdrawals);
    for (const cue of score.cues) {
      expect(themes.has(cue.rhythm.theme)).toBe(true);
      expect(cue.rhythm.motifs.length).toBeGreaterThan(0);
      expect(cue.rhythm.motifs.every((motif) => motifs.has(motif))).toBe(true);
      if (cue.role === "drop") expect(cue.rhythm.theme).toBe("drop");
      if (cue.role === "montee") expect(cue.rhythm.theme).toBe("montee");
      if (cue.role === "refrain") expect(cue.rhythm.theme).toBe("refrain");
      expect(cue.rhythm.startBar).toBe(gridPositionAt(plan.barStarts, data, cue.start).barIndex);
      expect(cue.safety.strobe).toBeGreaterThan(0);
      for (const window of cue.rests) {
        expect(
          score.rests.some(
            (rest) =>
              rest.start === window.start &&
              rest.end === window.end &&
              rest.source === window.source,
          ),
        ).toBe(true);
        expect(window.start).toBe(Math.round(window.start * 1000) / 1000);
        expect(window.end).toBe(Math.round(window.end * 1000) / 1000);
        expect(window.start).toBeLessThan(cue.end);
        expect(window.end).toBeGreaterThan(cue.start);
      }
    }
    expect(score.cues.some((cue) => cue.role === "couplet" && cue.rhythm.theme === "couplet")).toBe(
      true,
    );
    const rebuilt = buildShowScore(plan, data);
    expect(rebuilt.rests).toEqual(score.rests);
    expect(rebuilt.cues.map((cue) => cue.rhythm)).toEqual(
      score.cues.map((cue) => cue.rhythm),
    );
  });

  test("les fenêtres de repos du plan sont reprises dans la partition", () => {
    const data = griddedAnalysis();
    const plan = buildShowPlan(data, false);
    const rests = plan.rests.map((window) => ({
      ...window,
      start: Math.round(window.start * 1000) / 1000,
      end: Math.round(window.end * 1000) / 1000,
    }));
    const score = plan.score!;
    expect(score.rests).toEqual(rests);
    const covered = score.cues.flatMap((cue) => cue.rests);
    for (const window of rests) {
      expect(
        covered.some(
          (rest) =>
            rest.start === window.start &&
            rest.end === window.end &&
            rest.source === window.source,
        ),
      ).toBe(true);
    }
  });

  test("les couplets gardent un budget de strobe non nul", () => {
    const data = griddedAnalysis();
    const plan = buildShowPlan(data, false);
    for (const cue of plan.score!.cues) {
      expect(cue.safety.strobe).toBeGreaterThan(0);
    }
    const reduced = buildShowPlan(data, true).score!;
    for (const cue of reduced.cues) {
      expect(cue.safety.strobe).toBe(0);
    }
  });
});

describe("partition de show : intentions et gestes", () => {
  test("focus, politique de couleur et contraste restent cohérents et bornés", () => {
    const data = griddedAnalysis();
    const score = buildShowPlan(data, false).score!;
    const focuses: readonly CueFocus[] = ["sol", "ecran", "salle"];
    const policies: readonly ColorPolicy[] = ["track", "accent", "contrast", "white"];
    for (const cue of score.cues) {
      expect(focuses).toContain(cue.intent.focus);
      expect(policies).toContain(cue.intent.color);
      if (cue.role === "refrain") {
        expect(cue.intent.focus).toBe("ecran");
        expect(cue.intent.color).toBe("accent");
      }
      if (cue.role === "drop") {
        expect(cue.intent.focus).toBe("ecran");
        expect(["accent", "contrast", "white"]).toContain(cue.intent.color);
      }
      if (cue.role === "intro" || cue.role === "finale") {
        expect(cue.intent.focus).toBe("sol");
      }
      if (cue.intent.color === "track") expect(cue.role).not.toBe("drop");
    }
    expect(score.cues.some((cue) => cue.role === "drop")).toBe(true);
    expect(score.cues.some((cue) => cue.intent.contrast > 0)).toBe(true);
  });

  test("les gestes couvrent le cue et suivent le niveau de phrase le plus confiant", () => {
    const data = griddedAnalysis();
    const plan = buildShowPlan(data, false);
    const score = plan.score!;
    expect(scorePhraseLevel(data)).toBe("16");
    expect(score.phraseLevel).toBe("16");
    const kinds: readonly PhraseGestureKind[] = [
      "tenir",
      "varier",
      "monter",
      "frapper",
      "respirer",
      "retomber",
    ];
    const grid = data.grid!;
    const starts = new Set(grid.phrases["16"]);
    for (const cue of score.cues) {
      for (const gesture of cue.gestures) {
        expect(kinds).toContain(gesture.kind);
        expect(gesture.level).toBe("16");
        const onPhrase = [...starts].some((start) => Math.abs(start - gesture.start) < 0.002);
        const atCueStart = Math.abs(gesture.start - cue.start) < 0.002;
        expect(onPhrase || atCueStart).toBe(true);
      }
    }
    const dropGesture = score.cues
      .filter((cue) => cue.role === "drop")
      .flatMap((cue) => cue.gestures)
      .find((gesture) => gesture.kind === "frapper");
    expect(dropGesture).toBeDefined();
    const finalGesture = score.cues[score.cues.length - 1]!.gestures;
    expect(finalGesture.some((gesture) => gesture.kind === "retomber")).toBe(true);
  });

  test("sans grille fiable, les gestes retombent sur les repères de phrases du plan", () => {
    const old = analysis({ duration: 64, sections: [], builds: [] });
    const plan = buildShowPlan(old, false);
    const score = plan.score!;
    expect(score.phraseLevel).toBe("4");
    const starts = new Set(plan.barStarts);
    for (const cue of score.cues) {
      for (const gesture of cue.gestures) {
        const onGrid = [...starts].some((start) => Math.abs(start - gesture.start) < 0.002);
        const onCueStart = Math.abs(gesture.start - cue.start) < 0.002;
        expect(onGrid || onCueStart).toBe(true);
        expect(gesture.level).toBe("4");
      }
    }
  });

  test("gestureAt retrouve le geste actif et reste borné au cue", () => {
    const data = griddedAnalysis();
    const cue = buildShowPlan(data, false).score!.cues[0]!;
    expect(gestureAt(cue, cue.start - 0.1)).toBeNull();
    expect(gestureAt(cue, cue.end)).toBeNull();
    const first = gestureAt(cue, cue.start + 0.01);
    expect(first).not.toBeNull();
    expect(first!.start).toBeCloseTo(cue.start, 2);
    expect(gestureAt(cue, cue.end - 0.01)).not.toBeNull();
  });
});

describe("partition de show : capacités du patch", () => {
  test("sans patch, les capacités d'écran sont complètes et non marquées patch", () => {
    const capabilities = scoreCapabilities();
    expect(capabilities.fromPatch).toBe(false);
    expect(capabilities.color).toBe(true);
    expect(capabilities.movement).toBe(true);
    expect(capabilities.strobe).toBe(true);
    expect(capabilities.gobo).toBe(true);
    expect(capabilities.zoom).toBe(true);
  });

  test("un patch vide retire couleur, mouvement et strobe", () => {
    const data = griddedAnalysis();
    const patch = createEmptyPatch();
    const capabilities = scoreCapabilities(patch);
    expect(capabilities.fromPatch).toBe(true);
    expect(capabilities.fixtures).toBe(0);
    expect(capabilities.color).toBe(false);
    expect(capabilities.movement).toBe(false);
    expect(capabilities.strobe).toBe(false);
    const plan = buildShowPlan(data, false);
    const full = buildShowScore(plan, data);
    const empty = buildShowScore(plan, data, { patch });
    expect(empty.capabilities.fromPatch).toBe(true);
    expect(empty.cues.every((cue) => cue.safety.motion === false)).toBe(true);
    const fullStrobe = Math.max(...full.cues.map((cue) => cue.safety.strobe));
    const emptyStrobe = Math.max(...empty.cues.map((cue) => cue.safety.strobe));
    expect(emptyStrobe).toBeLessThan(fullStrobe);
    expect(emptyStrobe).toBeGreaterThan(0);
  });

  test("une lyre seule donne un solo mobile avec toutes les capacités", () => {
    const template = TEMPLATES.find((candidate) => candidate.id === "lyre-spot-13ch");
    expect(template).toBeDefined();
    const patch: Patch = createEmptyPatch();
    patch.fixtures = [instantiateTemplate(template!, 1, "lyre-1", "Lyre 1")];
    const capabilities = scoreCapabilities(patch);
    expect(capabilities.fixtures).toBe(1);
    expect(capabilities.rig).toBe("solo");
    expect(capabilities.mobileCount).toBe(1);
    expect(capabilities.color).toBe(true);
    expect(capabilities.movement).toBe(true);
    expect(capabilities.strobe).toBe(true);
    expect(capabilities.gobo).toBe(true);
    expect(capabilities.zoom).toBe(true);
  });
});

describe("partition de show : lecture du cue courant", () => {
  test("la frontière appartient au cue qui commence et la fin au dernier cue", () => {
    const data = griddedAnalysis();
    const plan = buildShowPlan(data, false);
    const score = plan.score!;
    expect(cueAt(score, -5)).toBe(score.cues[0]!);
    for (let index = 1; index < score.cues.length; index += 1) {
      const boundary = score.cues[index]!.start;
      expect(cueAt(score, boundary)).toBe(score.cues[index]!);
      expect(cueAt(score, boundary - 0.001)).toBe(score.cues[index - 1]!);
    }
    expect(cueAt(score, 1000)).toBe(score.cues[score.cues.length - 1]!);
    expect(() => cueAt({ ...score, cues: [] }, 0)).toThrow();
  });

  test("la construction des cues d'un morceau long reste rapide", () => {
    const data = longTrackAnalysis();
    const plan = buildShowPlan(data, false);
    const start = performance.now();
    const score = buildShowScore(plan, data);
    const elapsed = performance.now() - start;
    expect(score.cues.length).toBe(plan.scenes.length);
    expect(elapsed).toBeLessThan(250);
  });
});
