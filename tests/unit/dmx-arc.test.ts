/**
 * Tests de l'arc dramatique : ce que la scène demande en mouvement et en focus.
 */

import { describe, expect, test } from "bun:test";

import { lightArc } from "../../src/core/dmx/arc";
import type { FrameState } from "../../src/core/families/types";
import type { ScoreCue } from "../../src/core/score";
import type { Palette, Scene } from "../../src/core/show";

function scoreCue(energy: number, overrides: Partial<ScoreCue> = {}): ScoreCue {
  return {
    index: 0,
    start: 0,
    end: 20,
    section: null,
    group: null,
    role: "couplet",
    mood: "pulse",
    reason: "section",
    intent: { energy, contrast: 0.5, focus: "salle", color: "track" },
    gestures: [],
    safety: { flash: 0.5, strobe: 0, white: false, motion: true },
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
    energy: 0.6,
    bass: 0.6,
    mid: 0.5,
    high: 0.4,
    beat: 0.5,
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

describe("lightArc", () => {
  test("le calme vise le sol et bouge peu", () => {
    const arc = lightArc(frame({ scene: scene({ role: "intro", mood: "calme" }) }));

    expect(arc.focus).toBe("sol");
    expect(arc.motion).toBeLessThan(0.4);
    expect(arc.excitement).toBeLessThan(0.4);
  });

  test("le drop vise l'écran et pousse tout à fond", () => {
    const arc = lightArc(frame({ scene: scene({ role: "drop", mood: "explosif" }) }));

    expect(arc.focus).toBe("ecran");
    expect(arc.motion).toBe(1);
    expect(arc.excitement).toBe(1);
  });

  test("une montée avancée vise l'écran", () => {
    const tot = lightArc(frame({ build: 0.2, scene: scene({ role: "montee", reason: "build" }) }));
    const tard = lightArc(frame({ build: 0.9, scene: scene({ role: "montee", reason: "build" }) }));

    expect(tot.focus).toBe("salle");
    expect(tard.focus).toBe("ecran");
    expect(tard.motion).toBeGreaterThan(tot.motion);
  });

  test("un refrain chanté vise l'écran", () => {
    const arc = lightArc(
      frame({ chorus: 0.8, scene: scene({ role: "refrain" }) }),
    );

    expect(arc.focus).toBe("ecran");
  });

  test("le profil dynamique pousse un peu plus", () => {
    const standard = lightArc(frame());
    const dynamic = lightArc(frame({ dynamic: true }));

    expect(dynamic.excitement).toBeGreaterThan(standard.excitement);
    expect(dynamic.motion).toBeGreaterThan(standard.motion);
  });

  test("un repos ou un retrait planifié calme l'arc sans l'éteindre", () => {
    const normal = lightArc(frame());
    const repose = lightArc(frame({ rest: 0.9 }));
    const retrait = lightArc(frame({ withdrawal: 0.9 }));

    expect(repose.excitement).toBeLessThan(normal.excitement);
    expect(repose.motion).toBeLessThan(normal.motion);
    expect(retrait.excitement).toBeLessThan(normal.excitement);
    expect(repose.motion).toBeGreaterThan(0);
  });

  test("l'arc d'un drop et le mode réduit ignorent le cue planifié", () => {
    const drop = lightArc(
      frame({
        scene: scene({ role: "drop" }),
        withdrawal: 1,
        cue: scoreCue(0.2, { role: "drop", peak: "climax" }),
      }),
    );
    const reduced = lightArc(frame({ rest: 1, reduced: true, cue: scoreCue(1) }));
    const plain = lightArc(frame({ reduced: true }));

    expect(drop.excitement).toBe(1);
    expect(drop.motion).toBe(1);
    expect(reduced).toEqual(plain);
  });

  test("la cible du cue module l'excitation et le mouvement sans changer le focus", () => {
    const normal = lightArc(frame());
    const bas = lightArc(frame({ cue: scoreCue(0.2) }));
    const haut = lightArc(frame({ cue: scoreCue(1) }));

    expect(bas.excitement).toBeLessThan(normal.excitement);
    expect(bas.motion).toBeLessThan(normal.motion);
    expect(haut.excitement).toBeGreaterThan(bas.excitement);
    expect(haut.motion).toBeGreaterThan(bas.motion);
    expect(bas.focus).toBe(normal.focus);
  });

  test("un cue de climax marqué pousse l'arc sans dépasser 1", () => {
    const arc = lightArc(frame({ cue: scoreCue(1, { peak: "climax" }) }));

    expect(arc.excitement).toBeLessThanOrEqual(1);
    expect(arc.excitement).toBeGreaterThan(0);
  });
});
