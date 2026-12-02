/**
 * Tests de l'écart entre attaques, base de la détection des kicks doublés.
 *
 * Le rendu lit ces deux valeurs pour savoir si une frappe est nettement plus
 * rapprochée que le tempo courant, puis passe le relais au directeur DMX.
 */

import { describe, expect, test } from "bun:test";

import { TrackView } from "../../src/core/view";
import type { Analysis } from "../../src/types";

function analysis(pulses: number[]): Analysis {
  const beats: number[] = [];
  for (let t = 0; t <= 10; t += 0.5) beats.push(Number(t.toFixed(3)));

  return {
    schema: 2,
    duration: 10,
    tempo: 120,
    beatCount: beats.length,
    beatPeriod: 0.5,
    beats,
    onsets: [...beats],
    pulses,
    energy: [
      [0, 0.6],
      [10, 0.6],
    ],
    bass: [
      [0, 0.6],
      [10, 0.6],
    ],
    mid: [
      [0, 0.4],
      [10, 0.4],
    ],
    high: [
      [0, 0.3],
      [10, 0.3],
    ],
    sections: [{ start: 0, end: 10, label: "intense", energy: 0.6 }],
    builds: [],
  };
}

describe("TrackView.beatGapAt", () => {
  const view = new TrackView(analysis([0, 0.5, 1, 1.25, 2, 2.5]));

  test("renvoie l'écart des deux derniers coups", () => {
    expect(view.beatGapAt(1.3)).toBeCloseTo(0.25, 6);
    expect(view.beatGapAt(2.6)).toBeCloseTo(0.5, 6);
  });

  test("renvoie zéro sans deux coups connus", () => {
    expect(view.beatGapAt(0)).toBe(0);
    const vide = new TrackView({ ...analysis([]), beats: [], onsets: [] });
    expect(vide.beatGapAt(5)).toBe(0);
  });

  test("l'écart moyen ignore le doublé ponctuel", () => {
    expect(view.beatGapAverageAt(1.3)).toBeCloseTo((0.5 + 0.5 + 0.25) / 3, 6);
  });
});
