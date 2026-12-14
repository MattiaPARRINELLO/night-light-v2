/**
 * Tests des cues simples du mode direct (issue #280).
 *
 * Le direct projette son état musical en un cue court qui réutilise les gestes,
 * les lookbooks, les mouvements et la couleur de la partition programmée. Les
 * tests vérifient la classification des cinq cues, la brièveté, le partage des
 * primitives et le repli sans analyse.
 */

import { describe, expect, test } from "bun:test";

import { soloLookbookForRole, lookbookForRole } from "../../src/core/dmx/looks";
import { CALM_MOVEMENTS, ROLE_MOVEMENTS } from "../../src/core/dmx/movements";
import type { RhythmTheme } from "../../src/core/dmx/patterns";
import {
  buildLiveCue,
  LIVE_CUE_GESTURES,
  LIVE_CUE_KINDS,
  LIVE_CUE_THRESHOLDS,
  liveCueKindFor,
  type LiveCueInput,
  type LiveCueKind,
} from "../../src/core/liveCue";
import { EMPTY_LIVE_MUSIC, type LiveMusic } from "../../src/core/liveDirector";
import { cueColorAt, gestureAt, type PhraseGestureKind } from "../../src/core/score";

function music(overrides: Partial<LiveMusic> = {}): LiveMusic {
  return { ...EMPTY_LIVE_MUSIC, ...overrides };
}

function cueFor(kind: LiveCueKind, overrides: Partial<LiveMusic> = {}) {
  const states: Record<LiveCueKind, Partial<LiveMusic>> = {
    pouls: { level: 0.6, energy: 0.6, pulseRate: 1.6, beat: 0.5, beatIndex: 8, beatAge: 0.1 },
    montee: { level: 0.5, energy: 0.5, build: 0.5, buildStrength: 0.6, beatIndex: 4 },
    impact: {
      level: 0.5,
      energy: 0.6,
      drop: 0.7,
      dropAge: 0.1,
      impactStrength: 0.8,
      beatIndex: 12,
    },
    respiration: { level: 0.1, energy: 0.1, breakdown: true, beatIndex: 2 },
    "fin-breakdown": {
      level: 0.5,
      energy: 0.5,
      afterBreakdownAge: 0.2,
      pulseRate: 1.5,
      beatIndex: 3,
    },
  };
  return buildLiveCue({
    music: music({ ...states[kind], ...overrides }),
    t: 10,
    seed: 42,
  });
}

describe("cues simples du direct", () => {
  test("le sous-ensemble se limite aux cinq gestes attendus", () => {
    const expected: LiveCueKind[] = [
      "pouls",
      "montee",
      "impact",
      "respiration",
      "fin-breakdown",
    ];
    expect([...LIVE_CUE_KINDS].sort()).toEqual([...expected].sort());
    expect(LIVE_CUE_GESTURES.respiration).toBe("respirer");
    expect(LIVE_CUE_GESTURES.montee).toBe("monter");
    expect(LIVE_CUE_GESTURES.impact).toBe("frapper");
  });

  test("classe chaque état live dans le bon cue", () => {
    expect(liveCueKindFor(music({ drop: 0.6, dropAge: 0.1, impactStrength: 0.8 }))).toBe(
      "impact",
    );
    expect(
      liveCueKindFor(
        music({ drop: 0.6, dropAge: 0.1, impactStrength: 0.8, afterBreakdownAge: 0.1 }),
      ),
    ).toBe("impact");
    expect(liveCueKindFor(music({ afterBreakdownAge: 0.3, level: 0.5 }))).toBe(
      "fin-breakdown",
    );
    expect(liveCueKindFor(music({ build: 0.4, level: 0.5 }))).toBe("montee");
    expect(liveCueKindFor(music({ breakdown: true, level: 0.5, pulseRate: 2 }))).toBe(
      "respiration",
    );
    expect(liveCueKindFor(music({ level: 0.6, energy: 0.6, pulseRate: 1.5 }))).toBe("pouls");
    expect(liveCueKindFor(music({ level: 0.6, energy: 0.6, pulseRate: 0 }))).toBe(
      "respiration",
    );
    expect(liveCueKindFor(EMPTY_LIVE_MUSIC)).toBe("respiration");
  });

  test("chaque cue est bref, couvre son instant et reste déterministe", () => {
    for (const kind of LIVE_CUE_KINDS) {
      const first = cueFor(kind);
      const second = cueFor(kind);
      expect(first, kind).toEqual(second);
      const span = first.end - first.start;
      expect(span, kind).toBeGreaterThan(0.2);
      expect(span, kind).toBeLessThanOrEqual(2.1);
      expect(first.start, kind).toBeLessThanOrEqual(10);
      expect(first.end, kind).toBeGreaterThan(10);
      expect(first.gestures, kind).toHaveLength(1);
      expect(first.looks, kind).toHaveLength(1);
      expect(first.colors.length, kind).toBeGreaterThan(0);
      expect(first.section, kind).toBeNull();
      expect(first.rests, kind).toEqual([]);
      expect(first.variation, kind).toBeNull();
      expect(first.transition, kind).toBeNull();
      expect(first.moments, kind).toEqual([]);
    }
  });

  test("porte un motif rythmique cohérent et un budget de sécurité par cue", () => {
    const themes: Record<LiveCueKind, RhythmTheme> = {
      pouls: "refrain",
      montee: "montee",
      impact: "drop",
      respiration: "repos",
      "fin-breakdown": "montee",
    };
    for (const kind of LIVE_CUE_KINDS) {
      const cue = cueFor(kind);
      expect(cue.rhythm.theme, kind).toBe(themes[kind]);
      expect(cue.rhythm.motifs, kind).toHaveLength(1);
      expect(cue.rhythm.startBar, kind).toBe(0);
    }
    expect(cueFor("respiration").rhythm.motifs).toEqual(["silence"]);

    const impact = cueFor("impact").safety;
    expect(impact.white).toBe(true);
    expect(impact.flash).toBe(1);
    expect(impact.strobe).toBe(1);

    const respiration = cueFor("respiration").safety;
    expect(respiration.white).toBe(false);
    expect(respiration.flash).toBe(0.25);
    expect(respiration.strobe).toBe(0.2);

    const montee = cueFor("montee").safety;
    expect(montee.white).toBe(false);
    expect(montee.flash).toBe(0.455);
    expect(montee.strobe).toBe(0.7);

    const pouls = cueFor("pouls").safety;
    expect(pouls.white).toBe(true);
    expect(pouls.flash).toBe(0.553);
    expect(pouls.strobe).toBe(1);
  });

  test("les seuils locaux délimitent la classification", () => {
    const t = LIVE_CUE_THRESHOLDS;
    expect(
      liveCueKindFor(
        music({ drop: t.impactMinDrop, dropAge: 0.1, impactStrength: t.impactMinStrength }),
      ),
    ).toBe("impact");
    expect(liveCueKindFor(music({ drop: t.impactMinDrop * 0.5, impactStrength: 1 }))).not.toBe(
      "impact",
    );
    expect(
      liveCueKindFor(music({ afterBreakdownAge: t.breakdownResumeMaxAgeSec + 0.1, level: 0.5 })),
    ).not.toBe("fin-breakdown");
    expect(liveCueKindFor(music({ build: t.buildMin, level: 0.5 }))).toBe("montee");
    expect(liveCueKindFor(music({ build: t.buildMin - 0.05, level: 0.5 }))).not.toBe(
      "montee",
    );
    expect(liveCueKindFor(music({ level: t.lowLevel, energy: 0.5 }))).toBe("respiration");
    expect(
      liveCueKindFor(music({ level: 0.5, energy: 0.5, pulseRate: t.pulseRateMin })),
    ).toBe("pouls");
  });

  test("partage les primitives de respiration, montée et impact avec la partition", () => {
    const expectations: Record<LiveCueKind, PhraseGestureKind> = {
      pouls: "tenir",
      montee: "monter",
      impact: "frapper",
      respiration: "respirer",
      "fin-breakdown": "varier",
    };
    for (const kind of LIVE_CUE_KINDS) {
      const cue = cueFor(kind);
      const gesture = gestureAt(cue, 10);
      expect(gesture?.kind, kind).toBe(expectations[kind]);
      expect(cue.intent.energy, kind).toBeGreaterThanOrEqual(0);
      expect(cue.intent.energy, kind).toBeLessThanOrEqual(1);
      const look = cue.looks[0]!;
      expect(lookbookForRole(cue.role, cue.mood), kind).toContain(look.look);
      expect(soloLookbookForRole(cue.role, cue.mood), kind).toContain(look.solo);
      const movements =
        cue.role === "couplet" && (cue.mood === "calme" || cue.mood === "sombre")
          ? CALM_MOVEMENTS
          : ROLE_MOVEMENTS[cue.role];
      expect(movements, kind).toContain(look.movement);
    }
  });

  test("l'impact ouvre le blanc du cue puis rend sa dominante", () => {
    const cue = cueFor("impact", { dropAge: 0 });
    expect(cue.role).toBe("drop");
    expect(cueColorAt(cue, cue.start + 0.05)).toBe("blanc");
    const late = cueFor("impact", { dropAge: 0.8 });
    expect(cueColorAt(late, 10)).toBe("dominante");
    expect(cueColorAt(cueFor("respiration"), 10)).toBe("dominante");
    expect(cueColorAt(cueFor("montee"), 10)).toBe("dominante");
    expect(cueColorAt(cueFor("pouls", { beatAge: 0.4 }), 10)).toBe("dominante");
    expect(cueColorAt(cueFor("pouls", { beatAge: 0 }), 10)).toBe("accent");
  });

  test("aligne la fenêtre sur l'évènement pour laisser vieillir la couleur", () => {
    const first = cueFor("impact", { dropAge: 0.4 });
    const next = buildLiveCue({
      music: music({
        level: 0.5,
        energy: 0.6,
        drop: 0.5,
        dropAge: 0.5,
        impactStrength: 0.8,
        beatIndex: 12,
      }),
      t: 10.1,
      seed: 42,
    });
    expect(first.start).toBeCloseTo(9.6, 3);
    expect(next.start).toBeCloseTo(9.6, 3);
  });

  test("le repli sans analyse ni audio reste une respiration calme exploitable", () => {
    const input: LiveCueInput = {
      music: EMPTY_LIVE_MUSIC,
      t: 0,
      seed: 7,
    };
    const cue = buildLiveCue(input);
    expect(cue.role).toBe("couplet");
    expect(cue.mood).toBe("calme");
    expect(cue.gestures[0]!.kind).toBe("respirer");
    expect(cue.looks[0]!.look).toBeTruthy();
    // Le mode réduit coupe tout budget de flash et de mouvement.
    const reduced = buildLiveCue({ ...input, reduced: true });
    expect(reduced.safety).toEqual({ flash: 0, strobe: 0, white: false, motion: false });
  });
});
