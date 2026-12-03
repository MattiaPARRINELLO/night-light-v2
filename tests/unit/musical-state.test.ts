import { describe, expect, test } from "bun:test";

import {
  HAT_DECAY_SEC,
  SNARE_DECAY_SEC,
  bandAttacks,
  buildShowPlan,
  musicalGridAt,
  transientAt,
} from "../../src/core/show";
import { renderFrame, setFrameObserver } from "../../src/core/render";
import { TrackView } from "../../src/core/view";
import { DEFAULT_SETTINGS } from "../../src/types";
import type { Analysis, Point } from "../../src/types";
import { fakeContext } from "../support/fake_canvas";

/** Grille régulière de temps forts, arrondie pour éviter les virgules flottantes. */
function beatsUntil(period: number, duration: number): number[] {
  const beats: number[] = [];
  for (let time = 0; time <= duration + 1e-9; time += period) {
    beats.push(Number(time.toFixed(3)));
  }
  return beats;
}

function analysis(overrides: Partial<Analysis> = {}): Analysis {
  const beats = beatsUntil(0.5, 32);
  return {
    schema: 2,
    duration: 32,
    tempo: 120,
    meter: 4,
    beatCount: beats.length,
    beatPeriod: 0.5,
    beats,
    onsets: [],
    energy: [
      [0, 0.5],
      [32, 0.7],
    ],
    bass: [
      [0, 0.5],
      [32, 0.8],
    ],
    mid: [
      [0, 0.4],
      [32, 0.4],
    ],
    high: [
      [0, 0.2],
      [32, 0.4],
    ],
    sections: [{ start: 0, end: 32, label: "intense", energy: 0.6 }],
    builds: [],
    ...overrides,
  };
}

/** Courbe avec des pics isolés : un pic montant puis un retour au plancher. */
function spikes(times: readonly number[], peak = 0.9, floor = 0.05): Point[] {
  const points: Point[] = [[0, floor]];
  for (const time of times) {
    points.push([time - 0.05, floor], [time, peak], [time + 0.05, floor]);
  }
  points.push([32, floor]);
  return points.sort((left, right) => left[0] - right[0]);
}

describe("grille musicale", () => {
  test("4/4 : mesure, temps et phrase depuis la grille réelle", () => {
    const data = analysis({ meter: 4 });
    const plan = buildShowPlan(data, false);

    expect(plan.barStarts.slice(0, 4)).toEqual([0, 8, 16, 24]);
    expect(musicalGridAt(plan, data, 0)).toEqual({
      meterBeats: 4,
      barIndex: 0,
      beatInBar: 0,
      phraseIndex: 0,
      beatInPhrase: 0,
      phraseBeats: 16,
    });
    expect(musicalGridAt(plan, data, 2.2)).toMatchObject({
      meterBeats: 4,
      barIndex: 1,
      beatInBar: 0,
      phraseIndex: 0,
      beatInPhrase: 4,
    });
    expect(musicalGridAt(plan, data, 10.2)).toMatchObject({
      barIndex: 5,
      beatInBar: 0,
      phraseIndex: 1,
      beatInPhrase: 4,
    });
  });

  test("3/4 : une phrase fait douze temps et quatre mesures", () => {
    const data = analysis({ meter: 3 });
    const plan = buildShowPlan(data, false);

    expect(plan.barStarts.slice(0, 3)).toEqual([0, 6, 12]);
    expect(musicalGridAt(plan, data, 1.6)).toEqual({
      meterBeats: 3,
      barIndex: 1,
      beatInBar: 0,
      phraseIndex: 0,
      beatInPhrase: 3,
      phraseBeats: 12,
    });
    expect(musicalGridAt(plan, data, 6.6)).toMatchObject({
      barIndex: 4,
      beatInBar: 1,
      phraseIndex: 1,
      beatInPhrase: 1,
    });
  });

  test("sans analyse, la grille reste sûre et sans division par zéro", () => {
    const data = analysis({ meter: undefined, beats: [], beatPeriod: 0 });
    const plan = buildShowPlan(data, false);

    // Le plan de secours pose un repère toutes les huit secondes.
    expect(plan.barStarts.slice(0, 3)).toEqual([0, 8, 16]);
    expect(musicalGridAt(plan, data, 9)).toMatchObject({
      meterBeats: 4,
      phraseBeats: 16,
      phraseIndex: 1,
      beatInPhrase: 0,
      barIndex: 4,
      beatInBar: 0,
    });

    plan.barStarts = [];
    expect(musicalGridAt(plan, data, 9)).toEqual({
      meterBeats: 4,
      barIndex: 0,
      beatInBar: 0,
      phraseIndex: 0,
      beatInPhrase: 0,
      phraseBeats: 16,
    });
  });
});

describe("transitoires aigus", () => {
  test("les pics d'aigus et de médiums deviennent des attaques datées", () => {
    const data = analysis({
      high: spikes([1, 1.5, 2]),
      mid: spikes([1.25, 3]),
    });
    const plan = buildShowPlan(data, false);

    expect(plan.highAttacks).toEqual([1, 1.5, 2]);
    expect(plan.midAttacks).toEqual([1.25, 3]);
  });

  test("l'enveloppe naît sur l'attaque puis décroît, sans état", () => {
    const attacks = [1, 1.5];
    expect(transientAt(attacks, 0.5, HAT_DECAY_SEC)).toEqual({
      age: Infinity,
      envelope: 0,
    });
    expect(transientAt(attacks, 1, HAT_DECAY_SEC)).toEqual({ age: 0, envelope: 1 });

    const shortly = transientAt(attacks, 1.03, HAT_DECAY_SEC);
    expect(shortly.age).toBeCloseTo(0.03, 6);
    expect(shortly.envelope).toBeCloseTo(Math.exp(-0.03 / HAT_DECAY_SEC), 6);

    // Le même instant redonne exactement la même enveloppe.
    expect(transientAt(attacks, 1.03, HAT_DECAY_SEC)).toEqual(shortly);
  });

  test("une courbe vide ne produit ni attaque ni valeur inventée", () => {
    expect(bandAttacks([])).toEqual([]);
    expect(transientAt([], 4, SNARE_DECAY_SEC)).toEqual({ age: Infinity, envelope: 0 });
  });
});

describe("frame musicale", () => {
  test("renderFrame expose la grille et les transitoires", () => {
    const data = analysis({
      high: spikes([1]),
      mid: spikes([1.25]),
    });
    const plan = buildShowPlan(data, false);
    const { ctx } = fakeContext();
    const frames: Array<Record<string, unknown>> = [];
    setFrameObserver((frame) => frames.push(frame as unknown as Record<string, unknown>));
    try {
      renderFrame({
        ctx,
        width: 640,
        height: 360,
        dpr: 1,
        time: 1,
        view: new TrackView(data),
        plan,
        settings: DEFAULT_SETTINGS,
        reducedMotion: false,
        quality: 1,
        frame: 60,
      });
    } finally {
      setFrameObserver(null);
    }

    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      meterBeats: 4,
      barIndex: 0,
      beatInBar: 2,
      phraseIndex: 0,
      beatInPhrase: 2,
      phraseBeats: 16,
      hatAge: 0,
      snareAge: Infinity,
    });
    expect(frames[0]?.hat).toBe(1);
    expect(frames[0]?.snare).toBe(0);
  });
});
