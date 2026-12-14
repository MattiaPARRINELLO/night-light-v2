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

import {
  CALM_LOOKBOOK,
  CALM_SOLO_LOOKBOOK,
  ROLE_LOOKBOOKS,
  SOLO_LOOKBOOKS,
} from "../../src/core/dmx/looks";
import { CALM_MOVEMENTS, ROLE_MOVEMENTS } from "../../src/core/dmx/movements";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { gridPositionAt } from "../../src/core/grid";
import { TEMPLATES, instantiateTemplate } from "../../src/core/dmx/templates";
import type { Patch } from "../../src/core/dmx/types";
import { buildLivePlan } from "../../src/core/livePlan";
import {
  buildShowScore,
  cueAt,
  cueColorAt,
  gestureAt,
  MAX_TRANSITION_DURATION_SEC,
  MAX_TRANSITION_GRID_TOLERANCE_SEC,
  MIN_IMPACT_CONTRAST,
  scoreCapabilities,
  scorePhraseLevel,
  type ColorPolicy,
  type CueFocus,
  type CueTransitionKind,
  type PhraseGestureKind,
  type ShowScore,
} from "../../src/core/score";
import { buildShowPlan, type ShowPlan } from "../../src/core/show";
import type { Analysis, AnalysisGrid } from "../../src/types";
import { corpusAnalyses, longTrackAnalysis } from "../support/corpus";

// Les analyses du corpus sont générées à froid par des scripts Python : on les
// charge une seule fois hors du chrono des tests, comme les autres suites qui
// utilisent ces fixtures. Sans cela, la première génération (plusieurs
// secondes en CI) était imputée au timeout de 5 s du test.
const corpusTracks = corpusAnalyses();
const longTrack = longTrackAnalysis();
const analysisTracks = [
  ...corpusTracks.map((track) => ({ name: track.name, analysis: track.analysis })),
  { name: "long", analysis: longTrack },
];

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
    expect(cue.looks.length).toBeGreaterThan(0);
    for (let stepIndex = 0; stepIndex < cue.looks.length; stepIndex += 1) {
      const step = cue.looks[stepIndex]!;
      expect(step.end).toBeGreaterThan(step.start);
      expect(step.start).toBeGreaterThanOrEqual(cue.start - 0.002);
      expect(step.end).toBeLessThanOrEqual(cue.end + 0.002);
      if (stepIndex > 0) {
        expect(step.start).toBeCloseTo(cue.looks[stepIndex - 1]!.end, 3);
      }
    }
    expect(cue.looks[0]!.start).toBeCloseTo(cue.start, 2);
    expect(cue.looks[cue.looks.length - 1]!.end).toBeCloseTo(cue.end, 2);
    const variation = cue.variation ?? null;
    if (variation !== null) {
      expect(variation.end).toBeGreaterThan(variation.start);
      expect(variation.start).toBeGreaterThanOrEqual(cue.start - 0.002);
      expect(variation.end).toBeLessThanOrEqual(cue.end + 0.002);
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
      // L'énergie cible suit désormais l'arc global (#273), elle n'est plus
      // une simple copie de l'intensité brute de scène.
      expect(cue.intent.energy).toBeGreaterThanOrEqual(0);
      expect(cue.intent.energy).toBeLessThanOrEqual(1);
    }
    expectContinuous(score, plan.duration);
  });

  test(
    "couverture, bornes et déterminisme sur le corpus et la piste longue",
    () => {
      for (const track of analysisTracks) {
        const plan = buildShowPlan(track.analysis, false);
        const first = plan.score!;
        const second = buildShowScore(plan, track.analysis, { reduced: false });
        expect(first, track.name).toBeDefined();
        expectContinuous(first, plan.duration);
        expect(second.cues).toEqual(first.cues);
        expect(buildShowPlan(track.analysis, false).score).toEqual(first);
      }
    },
    30_000,
  );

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

  test("les rôles de couleur commencent et finissent sur la dominante", () => {
    const data = griddedAnalysis();
    const score = buildShowPlan(data, false, undefined, { dramaturgy: true }).score!;
    const roles = ["dominante", "accent", "blanc"] as const;
    for (const cue of score.cues) {
      expect(cue.colors.length).toBeGreaterThan(0);
      expect(cue.colors[0]!.start).toBeCloseTo(cue.start, 3);
      expect(cue.colors[cue.colors.length - 1]!.end).toBeCloseTo(cue.end, 3);
      if (cue.role === "drop") expect(cue.colors[0]!.role).toBe("blanc");
      else if (cue.role === "refrain") expect(cue.colors[0]!.role).toBe("accent");
      else expect(cue.colors[0]!.role).toBe("dominante");
      expect(cue.colors[cue.colors.length - 1]!.role).toBe("dominante");
      for (let index = 1; index < cue.colors.length; index += 1) {
        expect(cue.colors[index]!.start).toBeCloseTo(cue.colors[index - 1]!.end, 3);
      }
      let nonDominant = 0;
      for (const step of cue.colors) {
        expect(roles).toContain(step.role);
        expect(step.end).toBeGreaterThan(step.start);
        if (step.role !== "dominante") {
          nonDominant += step.end - step.start;
          // Accent et blanc restent dans la première moitié du cue.
          expect(step.start).toBeLessThan(cue.start + (cue.end - cue.start) * 0.5 + 1e-6);
        }
        if (step.role === "blanc") {
          expect(cue.role).toBe("drop");
          expect(step.end - step.start).toBeLessThanOrEqual(0.4 + 1e-3);
        }
        if (step.role === "accent") {
          expect(["drop", "refrain"]).toContain(cue.role);
        }
      }
      expect(nonDominant).toBeLessThanOrEqual((cue.end - cue.start) * 0.5 + 1e-3);
      expect(cueColorAt(cue, cue.start)).toBe(cue.colors[0]!.role);
      expect(cueColorAt(cue, cue.end - 0.001)).toBe("dominante");
      expect(cueColorAt(cue, cue.end)).toBe("dominante");
    }
    expect(score.cues.some((cue) => cue.role === "drop" && cue.colors[0]!.role === "blanc")).toBe(true);
    expect(score.cues.some((cue) => cue.role === "refrain" && cue.colors[0]!.role === "accent")).toBe(true);
    // Les rôles restent déterministes.
    const second = buildShowPlan(data, false, undefined, { dramaturgy: true }).score!;
    expect(second.cues.map((cue) => cue.colors)).toEqual(score.cues.map((cue) => cue.colors));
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

describe("dramaturgie : arc global, climax et contrastes (issue #273)", () => {
  test("le climax tombe dans le dernier tiers sur la majorité du corpus", () => {
    let late = 0;
    let measured = 0;
    for (const track of analysisTracks) {
      const plan = buildShowPlan(track.analysis, false);
      const score = plan.score!;
      const arc = score.arc;
      expect(arc.climaxCue, track.name).toBeGreaterThanOrEqual(0);
      expect(arc.climaxCue, track.name).toBeLessThan(score.cues.length);
      expect(score.cues[arc.climaxCue]!.peak, track.name).toBe("climax");
      for (const index of arc.secondaryPeaks) {
        expect(index, track.name).not.toBe(arc.climaxCue);
        expect(score.cues[index]!.peak, track.name).toBe("secondaire");
      }
      measured += 1;
      if (arc.climaxTime >= plan.duration * (2 / 3)) late += 1;
    }
    expect(measured).toBeGreaterThan(0);
    expect(late).toBeGreaterThan(measured / 2);
    const synthetic = buildShowPlan(griddedAnalysis(), false).score!;
    expect(synthetic.cues[synthetic.arc.climaxCue]!.peak).toBe("climax");
    expect(synthetic.arc.climaxTime).toBeGreaterThanOrEqual(64 * (2 / 3) - 1);
  });

  test("l'écart cible entre un creux et son impact est mesurable et suffisant", () => {
    const categorical = buildShowPlan(griddedAnalysis(), false).score!;
    expect(categorical.arc.shape).toBe("contraste");
    expect(categorical.arc.minImpactContrast).toBeGreaterThanOrEqual(MIN_IMPACT_CONTRAST);
    const dropIndex = categorical.cues.findIndex((cue) => cue.role === "drop");
    expect(dropIndex).toBeGreaterThan(0);
    expect(
      categorical.cues[dropIndex]!.intent.energy - categorical.cues[dropIndex - 1]!.intent.energy,
    ).toBeGreaterThanOrEqual(MIN_IMPACT_CONTRAST - 0.001);

    let checkedContrast = 0;
    for (const track of analysisTracks) {
      const score = buildShowPlan(track.analysis, false).score!;
      if (score.arc.shape !== "contraste") continue;
      if (score.arc.minImpactContrast <= 0) continue;
      checkedContrast += 1;
      expect(score.arc.minImpactContrast, track.name).toBeGreaterThanOrEqual(
        MIN_IMPACT_CONTRAST - 0.001,
      );
    }
    expect(checkedContrast).toBeGreaterThan(0);
  });

  test("un morceau linéaire reçoit une progression douce, sans contraste artificiel", () => {
    const data = griddedAnalysis();
    const base = buildShowPlan(data, false);
    const flatScenes = base.scenes.map((scene) => ({ ...scene, intensity: 0.5 }));
    const plan: ShowPlan = { ...base, scenes: flatScenes, rests: [], withdrawals: [] };
    delete plan.score;
    const score = buildShowScore(plan, data);
    expect(score.arc.shape).toBe("lineaire");
    expect(score.arc.range).toBeLessThanOrEqual(0.16);
    const energies = score.cues.map((cue) => cue.intent.energy);
    expect(energies[energies.length - 1]!).toBeGreaterThan(energies[0]!);
    for (const energy of energies) {
      expect(Math.abs(energy - 0.5)).toBeLessThanOrEqual(0.16);
    }
  });

  test("les transitions entre rôles sont typées et alignées sur la grille", () => {
    const data = griddedAnalysis();
    const plan = buildShowPlan(data, false);
    const score = plan.score!;
    const kinds: readonly CueTransitionKind[] = [
      "coupe",
      "montee",
      "descente",
      "respiration",
      "relance",
      "continuite",
    ];
    const bars = new Set(plan.barStarts.map((time) => Number(time.toFixed(3))));
    expect(score.arc.transitions).toHaveLength(score.cues.length - 1);
    expect(score.cues[0]!.transition).toBeNull();
    for (let index = 0; index < score.arc.transitions.length; index += 1) {
      const transition = score.arc.transitions[index]!;
      expect(transition.fromCue).toBe(index);
      expect(transition.toCue).toBe(index + 1);
      expect(kinds).toContain(transition.kind);
      expect(bars.has(transition.at), `transition ${index} alignée sur ${transition.at}`).toBe(true);
      expect(transition.offset).toBeGreaterThanOrEqual(0);
      expect(transition.duration).toBeGreaterThan(0);
      expect(score.cues[index + 1]!.transition).toEqual(transition);
    }
    expect(new Set(score.arc.transitions.map((transition) => transition.kind)).size).toBeGreaterThan(1);
  });

  test("les repos, retraits et relances sont exposés et rattachés aux cues", () => {
    const data = griddedAnalysis();
    const plan = buildShowPlan(data, false);
    const score = plan.score!;
    const arc = score.arc;
    expect(arc.restShare).toBeGreaterThan(0);
    expect(arc.withdrawalShare).toBeGreaterThan(0);
    const kinds = new Set(arc.moments.map((moment) => moment.kind));
    expect(kinds.has("repos")).toBe(true);
    expect(kinds.has("retrait")).toBe(true);
    expect(kinds.has("relance")).toBe(true);
    for (const moment of arc.moments) {
      expect(moment.cueIndex).toBeGreaterThanOrEqual(0);
      expect(moment.cueIndex).toBeLessThan(score.cues.length);
      expect(moment.end).toBeGreaterThan(moment.start);
      expect(moment.depth).toBeGreaterThan(0);
      expect(moment.depth).toBeLessThanOrEqual(1);
      expect(score.cues[moment.cueIndex]!.moments).toContain(moment.kind);
    }
    const relance = arc.moments.filter((moment) => moment.kind === "relance");
    expect(relance.length).toBeGreaterThan(0);
    const anchors = [
      ...(plan.rests ?? []).map((rest) => rest.end),
      ...(plan.withdrawals ?? []).map((withdrawal) => withdrawal.impact),
    ];
    for (const moment of relance) {
      const cue = score.cues[moment.cueIndex]!;
      expect(moment.start).toBeGreaterThanOrEqual(cue.start - 0.002);
      expect(moment.start).toBeLessThan(cue.end);
      expect(anchors.some((anchor) => Math.abs(anchor - moment.start) < 0.002)).toBe(true);
    }
  });

  test("la relance est ancrée à la fin du repos, pas au début du cue", () => {
    const data = griddedAnalysis();
    const base = buildShowPlan(data, false);
    const inside: ShowPlan = {
      ...base,
      rests: [{ start: 3, end: 5, bars: 1, depth: 0.8, source: "creux" }],
      withdrawals: [],
    };
    delete inside.score;
    const insideScore = buildShowScore(inside, data);
    const insideRelance = insideScore.arc.moments.find((moment) => moment.kind === "relance");
    expect(insideRelance).toBeDefined();
    expect(insideRelance!.start).toBeCloseTo(5, 3);
    expect(insideRelance!.cueIndex).toBe(0);
    expect(insideScore.cues[0]!.start).toBe(0);
    expect(insideScore.cues[insideRelance!.cueIndex]!.moments).toContain("relance");

    const boundary: ShowPlan = {
      ...base,
      rests: [{ start: 4, end: 8, bars: 2, depth: 0.7, source: "break" }],
      withdrawals: [],
    };
    delete boundary.score;
    const boundaryScore = buildShowScore(boundary, data);
    const boundaryRelance = boundaryScore.arc.moments.find((moment) => moment.kind === "relance");
    expect(boundaryRelance).toBeDefined();
    expect(boundaryRelance!.start).toBeCloseTo(8, 3);
    expect(boundaryRelance!.cueIndex).toBe(1);
  });

  test("une grille incomplète ne décale pas les transitions de plusieurs secondes", () => {
    const data = griddedAnalysis();
    const base = buildShowPlan(data, false);
    const plan: ShowPlan = { ...base, barStarts: [0, 16] };
    delete plan.score;
    const score = buildShowScore(plan, data);
    expect(score.arc.transitions.length).toBeGreaterThan(0);
    let folded = 0;
    for (const transition of score.arc.transitions) {
      const cue = score.cues[transition.toCue]!;
      expect(Math.abs(transition.at - cue.start)).toBeLessThanOrEqual(
        MAX_TRANSITION_GRID_TOLERANCE_SEC + 0.002,
      );
      expect(transition.offset).toBeLessThanOrEqual(MAX_TRANSITION_GRID_TOLERANCE_SEC + 0.002);
      expect(transition.duration).toBeGreaterThan(0);
      expect(transition.duration).toBeLessThanOrEqual(MAX_TRANSITION_DURATION_SEC + 0.002);
      if (transition.offset === 0) {
        folded += 1;
        expect(transition.at).toBeCloseTo(cue.start, 3);
      }
    }
    expect(folded).toBeGreaterThan(0);
  });

  test("le mode direct et une partition sans analyse replient proprement les transitions", () => {
    const live = buildLivePlan(42);
    const liveScore = live.score!;
    expect(liveScore.arc.transitions.length).toBeGreaterThan(0);
    for (const transition of liveScore.arc.transitions) {
      const cue = liveScore.cues[transition.toCue]!;
      expect(transition.offset).toBe(0);
      expect(transition.at).toBeCloseTo(cue.start, 3);
      expect(transition.duration).toBeGreaterThan(0);
      expect(transition.duration).toBeLessThanOrEqual(MAX_TRANSITION_DURATION_SEC + 0.002);
    }

    const data = griddedAnalysis();
    const base = buildShowPlan(data, false);
    const plan: ShowPlan = { ...base, barStarts: [] };
    delete plan.score;
    const score = buildShowScore(plan, null);
    expect(score.arc.transitions.length).toBeGreaterThan(0);
    for (const transition of score.arc.transitions) {
      const cue = score.cues[transition.toCue]!;
      expect(transition.offset).toBe(0);
      expect(transition.at).toBeCloseTo(cue.start, 3);
      expect(transition.duration).toBeGreaterThan(0);
      expect(transition.duration).toBeLessThanOrEqual(MAX_TRANSITION_DURATION_SEC + 0.002);
    }
  });

  test("deux impacts consécutifs ne créent pas de contraste artificiel", () => {
    const data = griddedAnalysis();
    const base = buildShowPlan(data, false);
    const scenes = base.scenes.map((scene, index) =>
      index === 1 || index === 2
        ? { ...scene, role: "drop" as const, mood: "explosif" as const, intensity: 0.85 }
        : scene,
    );
    const plan: ShowPlan = { ...base, scenes, rests: [], withdrawals: [] };
    delete plan.score;
    const score = buildShowScore(plan, data);
    const first = score.cues[1]!;
    const second = score.cues[2]!;
    expect(first.role).toBe("drop");
    expect(second.role).toBe("drop");
    expect(Math.abs(second.intent.energy - first.intent.energy)).toBeLessThan(
      MIN_IMPACT_CONTRAST,
    );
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

  test(
    "la construction des cues d'un morceau long reste rapide",
    () => {
      const plan = buildShowPlan(longTrack, false);
      // Chauffe le JIT et les structures avant de mesurer : on veut le coût
      // réel de construction, pas le premier appel à froid.
      for (let warmup = 0; warmup < 3; warmup += 1) {
        buildShowScore(plan, longTrack);
      }
      const durations: number[] = [];
      let score = buildShowScore(plan, longTrack);
      for (let run = 0; run < 7; run += 1) {
        const start = performance.now();
        score = buildShowScore(plan, longTrack);
        durations.push(performance.now() - start);
      }
      durations.sort((left, right) => left - right);
      const median = durations[Math.floor(durations.length / 2)]!;
      expect(score.cues.length).toBe(plan.scenes.length);
      expect(median, `construction médiane ${median.toFixed(2)} ms`).toBeLessThan(100);
    },
    30_000,
  );
});

describe("partition de show : looks et mouvements par cue", () => {
  test("chaque cue tire ses looks et figures dans le vocabulaire de son rôle", () => {
    const plan = buildShowPlan(griddedAnalysis(), false);
    const score = plan.score!;
    for (const cue of score.cues) {
      const calm = cue.role === "couplet" && (cue.mood === "calme" || cue.mood === "sombre");
      const looks = calm ? CALM_LOOKBOOK : ROLE_LOOKBOOKS[cue.role];
      const solos = calm ? CALM_SOLO_LOOKBOOK : SOLO_LOOKBOOKS[cue.role];
      const movements = calm ? CALM_MOVEMENTS : ROLE_MOVEMENTS[cue.role];
      for (const step of cue.looks) {
        expect(looks).toContain(step.look);
        expect(solos).toContain(step.solo);
        expect(movements).toContain(step.movement);
      }
      if (cue.role === "refrain" || cue.role === "drop") {
        for (const step of cue.looks) {
          expect(["nappe", "respiration", "mono"]).not.toContain(step.look);
        }
      }
    }
  });

  test("un long cue de refrain change de look par phrase sans sortir de son rôle", () => {
    const data = griddedAnalysis();
    const base = buildShowPlan(data, false);
    const scene = {
      ...base.scenes[0]!,
      role: "refrain" as const,
      mood: "explosif" as const,
      start: 0,
      end: 64,
    };
    const plan: ShowPlan = { ...base, scenes: [scene] };
    const score = buildShowScore(plan, data);
    const cue = score.cues[0]!;
    expect(cue.looks.length).toBeGreaterThan(1);
    const noms = new Set(cue.looks.map((step) => step.look));
    expect(noms.size).toBeGreaterThan(1);
    for (const step of cue.looks) {
      expect(ROLE_LOOKBOOKS.refrain).toContain(step.look);
      expect(ROLE_MOVEMENTS.refrain).toContain(step.movement);
      expect(["nappe", "respiration", "mono"]).not.toContain(step.look);
    }
    expect(buildShowScore(plan, data).cues[0]!.looks).toEqual(cue.looks);
  });

  test("le cue de repli porte aussi un look et un mouvement cohérents", () => {
    const plan: ShowPlan = { ...buildShowPlan(griddedAnalysis(), false), scenes: [] };
    delete plan.score;
    const score = buildShowScore(plan, griddedAnalysis());
    const cue = score.cues[0]!;
    expect(cue.looks).toHaveLength(1);
    expect(ROLE_LOOKBOOKS.intro).toContain(cue.looks[0]!.look);
    expect(ROLE_MOVEMENTS.intro).toContain(cue.looks[0]!.movement);
  });

  test("la graine de soirée change looks, motifs rythmiques et variations sans toucher à la partition", () => {
    const data = griddedAnalysis();
    const reference = buildShowPlan(data, false, 5);
    const first = buildShowPlan(data, false, 5, { eveningSeed: 11 });
    const again = buildShowPlan(data, false, 5, { eveningSeed: 11 });
    const second = buildShowPlan(data, false, 5, { eveningSeed: 29 });
    expect(first.score!.seed).toBe(first.seed);
    expect(again.score).toEqual(first.score);

    const looks = (plan: typeof first) => plan.score!.cues.map((cue) => cue.looks);
    const rhythms = (plan: typeof first) => plan.score!.cues.map((cue) => cue.rhythm);
    const variations = (plan: typeof first) => plan.score!.cues.map((cue) => cue.variation ?? null);
    expect(looks(second)).not.toEqual(looks(first));
    expect(rhythms(second)).not.toEqual(rhythms(first));
    expect(rhythms(second)).not.toEqual(rhythms(reference));
    expect(variations(second)).not.toEqual(variations(first));

    // Palette, thèmes de refrain et structure de partition restent stables.
    expect(first.track).toEqual(reference.track);
    expect(second.track).toEqual(reference.track);
    expect(first.scenes.map((scene) => scene.palette)).toEqual(
      reference.scenes.map((scene) => scene.palette),
    );
    expect(second.scenes.map((scene) => scene.palette)).toEqual(
      reference.scenes.map((scene) => scene.palette),
    );
    expect(second.scenes.map((scene) => scene.refrain ?? null)).toEqual(
      first.scenes.map((scene) => scene.refrain ?? null),
    );
    expect(second.score!.cues.map((cue) => [cue.start, cue.end, cue.role, cue.intent])).toEqual(
      first.score!.cues.map((cue) => [cue.start, cue.end, cue.role, cue.intent]),
    );
    expect(second.score!.cues.map((cue) => cue.colors)).toEqual(
      first.score!.cues.map((cue) => cue.colors),
    );
    expect(second.score!.cues.map((cue) => cue.rhythm.theme)).toEqual(
      first.score!.cues.map((cue) => cue.rhythm.theme),
    );
  });
});
