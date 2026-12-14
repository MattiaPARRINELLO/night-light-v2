/**
 * Tests de l'espace négatif DMX : creux d'ambiance et source unique.
 *
 * Le directeur doit savoir éteindre pour faire ressortir un impact. Ces creux
 * restent courts, déterministes et annulés par le mode réduit.
 */

import { describe, expect, test } from "bun:test";

import type { LightArc } from "../../src/core/dmx/arc";
import { negativeSpaceFor, plannedDuckDepth, soloSourceRank } from "../../src/core/dmx/duck";
import { TUNING } from "../../src/core/dmx/tuning";
import type { FrameState } from "../../src/core/families/types";
import type { ScoreCue } from "../../src/core/score";
import type { Palette, Scene } from "../../src/core/show";

function scoreCue(overrides: Partial<ScoreCue> = {}): ScoreCue {
  return {
    index: 0,
    start: 0,
    end: 20,
    section: null,
    group: null,
    role: "couplet",
    mood: "pulse",
    reason: "section",
    intent: { energy: 0.8, contrast: 0.5, focus: "salle", color: "track" },
    colors: [{ start: 0, end: 20, role: "dominante" }],
    gestures: [],
    looks: [],
    safety: { flash: 0.5, strobe: 0, white: false, motion: true },
    rhythm: { theme: "couplet", motifs: ["kick"], startBar: 0 },
    rests: [],
    sceneIndex: 0,
    transition: null,
    moments: [],
    ...overrides,
  };
}

function palette(): Palette {
  return { name: "test", hue: 200, accent: 20, spread: 40, saturation: 0.8, lightness: 0.6 };
}

function scene(overrides: Partial<Scene> = {}): Scene {
  return {
    index: 0,
    start: 0,
    end: 20,
    family: "beams",
    variant: "tunnel",
    backdrop: "waves",
    palette: palette(),
    intensity: 0.8,
    fadeIn: 1,
    fadeOut: 1,
    mood: "pulse",
    role: "couplet",
    reason: "ouverture",
    ...overrides,
  };
}

function frame(overrides: Partial<FrameState> = {}): FrameState {
  return {
    t: 10,
    width: 100,
    height: 100,
    dpr: 1,
    scene: scene(),
    palette: palette(),
    energy: 0.8,
    bass: 0.8,
    mid: 0.5,
    high: 0.5,
    beat: 1,
    beatPhase: 0,
    beatIndex: 3,
    build: 0,
    buildStrength: 0,
    drop: 0,
    beatAge: Infinity,
    dropAge: Infinity,
    surge: 0,
    intensity: 1,
    alpha: 1,
    reduced: false,
    quality: 1,
    seed: 1,
    frame: 0,
    ...overrides,
  };
}

function arc(overrides: Partial<LightArc> = {}): LightArc {
  return { excitement: 0.6, motion: 0.5, focus: "salle", ...overrides };
}

describe("negativeSpaceFor", () => {
  test("aucun creux sur une frame ordinaire", () => {
    const space = negativeSpaceFor(frame(), false);

    expect(space.active).toBe(false);
    expect(space.factor).toBe(1);
  });

  test("un impact ouvre un creux franc", () => {
    const space = negativeSpaceFor(frame({ drop: 1, dropAge: 0 }), false);

    expect(space.active).toBe(true);
    expect(space.factor).toBeLessThanOrEqual(1 - TUNING.duckDropDepth);
  });

  test("le creux se referme après la fenêtre d'impact", () => {
    const debut = negativeSpaceFor(frame({ dropAge: 0 }), false);
    const fin = negativeSpaceFor(frame({ dropAge: TUNING.duckDropSec + 0.01 }), false);

    expect(fin.factor).toBeGreaterThan(debut.factor);
    expect(fin.active).toBe(false);
  });

  test("un changement de scène creuse aussi un court trou", () => {
    const space = negativeSpaceFor(
      frame({ t: 0.02, scene: scene({ start: 0, index: 3 }) }),
      false,
    );

    expect(space.active).toBe(true);
    expect(space.factor).toBeLessThan(1);
    expect(space.factor).toBeGreaterThanOrEqual(1 - TUNING.duckSceneDepth);
  });

  test("un riser éteint la salle avant l'impact", () => {
    const bas = negativeSpaceFor(frame({ build: TUNING.duckBuildStart }), false);
    const haut = negativeSpaceFor(frame({ build: 1 }), false);

    expect(bas.active).toBe(false);
    expect(haut.active).toBe(true);
    expect(haut.factor).toBeLessThanOrEqual(1 - TUNING.duckBuildDepth + 0.001);
  });

  test("le creux de montée suit la tension sans sauter", () => {
    const tiede = negativeSpaceFor(
      frame({ build: (TUNING.duckBuildStart + 1) / 2 }),
      false,
    );
    const chaud = negativeSpaceFor(frame({ build: 1 }), false);

    expect(tiede.factor).toBeLessThan(1);
    expect(chaud.factor).toBeLessThan(tiede.factor);
  });

  test("un build sans valeur finie n'éteint rien", () => {
    const space = negativeSpaceFor(frame({ build: Number.NaN }), false);

    expect(space.factor).toBe(1);
    expect(space.active).toBe(false);
  });

  test("le mode réduit n'éteint rien", () => {    const space = negativeSpaceFor(frame({ drop: 1, dropAge: 0 }), true);

    expect(space.active).toBe(false);
    expect(space.factor).toBe(1);
  });

  test("deux appels identiques donnent le même creux", () => {
    const f = frame({ drop: 1, dropAge: 0.03, t: 0.4 });

    expect(negativeSpaceFor(f, false)).toEqual(negativeSpaceFor(f, false));
  });

  test("un repos ou un retrait planifié creuse le dimmer", () => {
    const repos = negativeSpaceFor(frame({ rest: 0.9 }), false);
    const retrait = negativeSpaceFor(frame({ withdrawal: 0.9 }), false);

    expect(repos.active).toBe(true);
    expect(repos.factor).toBeLessThanOrEqual(1 - TUNING.duckRestDepth * 0.9 + 0.001);
    expect(retrait.active).toBe(true);
    expect(retrait.factor).toBeLessThanOrEqual(1 - TUNING.duckWithdrawalDepth * 0.9 + 0.001);
  });

  test("le mode réduit annule aussi les cues planifiés", () => {
    const f = frame({ rest: 1, withdrawal: 1 });

    expect(plannedDuckDepth(f, true)).toBe(0);
    expect(negativeSpaceFor(f, true)).toEqual({ factor: 1, active: false });
    expect(plannedDuckDepth(f, false)).toBeGreaterThan(0);
  });
});

describe("soloSourceRank", () => {
  test("ne choisit rien quand la scène regarde la salle", () => {
    expect(soloSourceRank(frame(), arc(), false, 4)).toBe(-1);
  });

  test("choisit un appareil pendant un moment calme au sol", () => {
    const rang = soloSourceRank(frame(), arc({ focus: "sol", excitement: 0.2 }), false, 4);

    expect(rang).toBeGreaterThanOrEqual(0);
    expect(rang).toBeLessThan(4);
  });

  test("le creux planifié reste effectif pendant un repos ou un retrait, climax ou relance compris", () => {
    const reposClimax = plannedDuckDepth(
      frame({ rest: 0.9, cue: scoreCue({ peak: "climax" }) }),
      false,
    );
    const retraitRelance = plannedDuckDepth(
      frame({ withdrawal: 0.9, cue: scoreCue({ moments: ["relance"] }) }),
      false,
    );
    expect(reposClimax).toBeGreaterThan(0);
    expect(retraitRelance).toBeGreaterThan(0);
    expect(reposClimax).toBeCloseTo(plannedDuckDepth(frame({ rest: 0.9 }), false), 6);
    expect(retraitRelance).toBeCloseTo(
      plannedDuckDepth(frame({ withdrawal: 0.9 }), false),
      6,
    );
    expect(plannedDuckDepth(frame({ cue: scoreCue({ peak: "climax" }) }), false)).toBe(0);
  });

  test("le choix ne dépend ni de l'ordre du patch ni du temps", () => {
    const f = frame();
    const premier = soloSourceRank(f, arc({ focus: "sol", excitement: 0.2 }), false, 4);
    const second = soloSourceRank(
      { ...f, t: 3, frame: 12 },
      arc({ focus: "sol", excitement: 0.2 }),
      false,
      4,
    );

    expect(second).toBe(premier);
  });

  test("le mode réduit ou une salle vide annulent le moment solo", () => {
    expect(soloSourceRank(frame(), arc({ focus: "sol", excitement: 0.2 }), true, 4)).toBe(-1);
    expect(soloSourceRank(frame(), arc({ focus: "sol", excitement: 0.2 }), false, 0)).toBe(-1);
  });
});
