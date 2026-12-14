/**
 * Tests des réducteurs purs de dramaturgie.
 *
 * Chaque fonction est vérifiée sur des observations fabriquées à la main : cas
 * vide, doublons, seuils, valeurs non finies. Aucun corpus audio n'est requis.
 */

import { describe, expect, test } from "bun:test";

import {
  boundaryAlignment,
  brightnessBySection,
  coveredDuration,
  repetitionAtDistance,
  restShare,
  roleContrast,
  sectionBrightnessRange,
  themeIdentity,
} from "../support/dramaturgy_metrics";

describe("contraste entre rôles", () => {
  test("cas vide et valeurs non finies restent neutres", () => {
    expect(roleContrast([])).toEqual({
      roles: {},
      mean: 0,
      min: 0,
      max: 0,
      range: 0,
      stdDev: 0,
    });
    const contrast = roleContrast([
      { role: "couplet", value: Number.NaN },
      { role: "drop", value: 0.4 },
      { role: "drop", value: Number.POSITIVE_INFINITY },
    ]);
    expect(contrast.roles).toEqual({ drop: 0.4 });
    expect(contrast.range).toBe(0);
  });

  test("moyenne par rôle, amplitude et écart-type", () => {
    const contrast = roleContrast([
      { role: "intro", value: 0.2 },
      { role: "intro", value: 0.4 },
      { role: "drop", value: 0.9 },
      { role: "refrain", value: 0.5 },
    ]);
    expect(contrast.roles.drop).toBeCloseTo(0.9, 6);
    expect(contrast.roles.intro).toBeCloseTo(0.3, 6);
    expect(contrast.roles.refrain).toBeCloseTo(0.5, 6);
    expect(Object.keys(contrast.roles)).toEqual(["drop", "intro", "refrain"]);
    expect(contrast.min).toBeCloseTo(0.3, 6);
    expect(contrast.max).toBeCloseTo(0.9, 6);
    expect(contrast.range).toBeCloseTo(0.6, 6);
    expect(contrast.mean).toBeCloseTo((0.9 + 0.3 + 0.5) / 3, 6);
  });
});

describe("part de repos", () => {
  test("l'union des intervalles évite les doubles comptes et écrête", () => {
    const covered = coveredDuration(
      [
        { start: -5, end: 2 },
        { start: 1, end: 4 },
        { start: 3, end: 8 },
        { start: 20, end: 30 },
        { start: Number.NaN, end: 10 },
      ],
      10,
    );
    expect(covered).toBeCloseTo(8, 6);
  });

  test("sépare repos et retraits, calcule parts et profondeurs", () => {
    const result = restShare(
      [
        { start: 10, end: 14, depth: 0.5 },
        { start: 12, end: 16, depth: 0.7 },
      ],
      [{ start: 40, end: 44, depth: 0.6 }],
      100,
    );
    expect(result.restCount).toBe(2);
    expect(result.restDurationSec).toBeCloseTo(6, 6);
    expect(result.restShare).toBeCloseTo(0.06, 6);
    expect(result.meanRestDepth).toBeCloseTo(0.6, 6);
    expect(result.withdrawalCount).toBe(1);
    expect(result.withdrawalDurationSec).toBeCloseTo(4, 6);
    expect(result.withdrawalShare).toBeCloseTo(0.04, 6);
    expect(result.meanWithdrawalDepth).toBeCloseTo(0.6, 6);
  });

  test("durée nulle ne divise pas par zéro", () => {
    const result = restShare([{ start: 0, end: 2, depth: 1 }], [], 0);
    expect(result.restShare).toBe(0);
    expect(Number.isFinite(result.meanRestDepth)).toBe(true);
  });
});

describe("répétition à distance", () => {
  test("ignore les scènes contiguës et compte les retours au-delà du seuil", () => {
    const result = repetitionAtDistance(
      [
        { start: 0, end: 10, motif: "beams" },
        { start: 10, end: 20, motif: "beams" },
        { start: 40, end: 50, motif: "beams" },
        { start: 60, end: 70, motif: "waves" },
      ],
      15,
    );
    expect(result.pairCount).toBe(2);
    expect(result.repeatedSceneCount).toBe(3);
    expect(result.repeatedSceneShare).toBeCloseTo(3 / 4, 6);
    expect(result.meanGapSec).toBeCloseTo((30 + 20) / 2, 6);
    expect(result.maxGapSec).toBeCloseTo(30, 6);
    expect(result.themeReturnCount).toBe(0);
  });

  test("compte les retours de thème au-delà de la distance", () => {
    const result = repetitionAtDistance(
      [
        { start: 0, end: 20, motif: "beams", themeKey: "A" },
        { start: 30, end: 50, motif: "waves", themeKey: "A" },
        { start: 60, end: 80, motif: "beams", themeKey: "A" },
        { start: 85, end: 90, motif: "beams", themeKey: "A" },
      ],
      20,
    );
    // Paires de thème A à distance >= 20 s : (0,60), (0,85), (30,85).
    // Les paires séparées par moins de 20 s entre fin et début ne comptent pas.
    expect(result.themeReturnCount).toBe(3);
  });

  test("trie les observations par début", () => {
    const ordered = [
      { start: 30, end: 40, motif: "beams" },
      { start: 0, end: 10, motif: "beams" },
    ];
    expect(repetitionAtDistance(ordered, 10).pairCount).toBe(1);
  });
});

describe("identité de thème", () => {
  test("cohérence de teinte et de famille par clé", () => {
    const result = themeIdentity(
      [
        { key: "A", family: "beams", hue: 120 },
        { key: "A", family: "beams", hue: 121 },
        { key: "A", family: "waves", hue: 200 },
        { key: null, family: "rings", hue: 300 },
      ],
      [120, 300],
    );
    expect(result.themedScenes).toBe(3);
    expect(result.themeCount).toBe(1);
    expect(result.hueConsistency).toBeCloseTo(2 / 3, 6);
    expect(result.familyConsistency).toBeCloseTo(2 / 3, 6);
    // 120, 121 (à 1° près) et 300 restent dans la palette [120, 300].
    expect(result.paletteShare).toBeCloseTo(3 / 4, 6);
  });

  test("sans thème, les cohérences sont nulles", () => {
    const result = themeIdentity([{ key: null, family: "beams", hue: 10 }], [10]);
    expect(result.themedScenes).toBe(0);
    expect(result.themeCount).toBe(0);
    expect(result.hueConsistency).toBeNull();
    expect(result.familyConsistency).toBeNull();
    expect(result.paletteShare).toBe(1);
  });

  test("tolère le passage de 360 degrés et les valeurs non finies", () => {
    const result = themeIdentity(
      [
        { key: "A", family: "beams", hue: 359 },
        { key: "A", family: "beams", hue: 0 },
        { key: "B", family: "beams", hue: 40 },
        { key: "B", family: "beams", hue: Number.NaN },
      ],
      [359],
    );
    expect(result.hueConsistency).toBe(1);
    expect(result.paletteShare).toBeCloseTo(2 / 3, 6);
  });
});

describe("alignement des frontières", () => {
  test("mesure l'écart à la mesure et distingue les coupures beat", () => {
    const result = boundaryAlignment(
      [
        { time: 0.05, reason: "section" },
        { time: 2.0, reason: "beat" },
        { time: 4.5, reason: "build" },
      ],
      [0, 2, 4],
      0.1,
    );
    expect(result.boundaries).toBe(3);
    expect(result.barAlignedShare).toBeCloseTo(2 / 3, 6);
    expect(result.eventShare).toBeCloseTo(2 / 3, 6);
    expect(result.beatShare).toBeCloseTo(1 / 3, 6);
    expect(result.meanBarOffsetSec).toBeCloseTo((0.05 + 0 + 0.5) / 3, 6);
    expect(result.toleranceSec).toBe(0.1);
  });

  test("cas vide et grille absente restent finis", () => {
    expect(boundaryAlignment([], [0, 2])).toEqual({
      boundaries: 0,
      barAlignedShare: 0,
      eventShare: 0,
      beatShare: 0,
      meanBarOffsetSec: 0,
      toleranceSec: 0.12,
    });
    const withoutGrid = boundaryAlignment([{ time: 1, reason: "section" }], [], 0.1);
    expect(withoutGrid.meanBarOffsetSec).toBe(0);
    expect(withoutGrid.barAlignedShare).toBe(0);
  });
});

describe("luminosité par section", () => {
  test("répartit les images par section et calcule moyenne, bornes et p95", () => {
    const frames = [
      { time: 0, lightness: 0.1 },
      { time: 1, lightness: 0.3 },
      { time: 2, lightness: 0.5 },
      { time: 3, lightness: 0.9 },
      { time: 4, lightness: 1.5 },
      { time: Number.NaN, lightness: 0.2 },
    ];
    const sections = [
      { label: "couplet", kind: "couplet", start: 0, end: 2 },
      { label: "refrain", kind: "refrain", start: 2, end: 5 },
    ];
    const result = brightnessBySection(frames, sections);
    expect(result.length).toBe(2);
    expect(result[0]).toMatchObject({ label: "couplet", frames: 2 });
    expect(result[0]!.meanLightness).toBeCloseTo(0.2, 6);
    expect(result[0]!.minLightness).toBeCloseTo(0.1, 6);
    expect(result[0]!.maxLightness).toBeCloseTo(0.3, 6);
    expect(result[1]).toMatchObject({ label: "refrain", frames: 3 });
    expect(result[1]!.meanLightness).toBeCloseTo((0.5 + 0.9 + 1) / 3, 6);
    expect(result[1]!.p95Lightness).toBeCloseTo(1, 6);
    expect(sectionBrightnessRange(result)).toBeCloseTo((0.5 + 0.9 + 1) / 3 - 0.2, 6);
  });

  test("sections vides et désordonnées restent déterministes", () => {
    const result = brightnessBySection(
      [{ time: 1, lightness: 0.4 }],
      [
        { label: "b", start: 5, end: 6 },
        { label: "a", start: 0, end: 2 },
      ],
    );
    expect(result.map((section) => section.label)).toEqual(["a", "b"]);
    expect(result[1]!.frames).toBe(0);
    expect(result[1]!.meanLightness).toBe(0);
    expect(sectionBrightnessRange(result)).toBeCloseTo(0, 6);
  });
});
