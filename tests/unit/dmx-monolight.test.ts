/**
 * Tests des métriques du show monolight.
 *
 * Deux niveaux : le réducteur pur sur des observations fabriquées à la main,
 * puis la timeline musicale réaliste rejouée dans le directeur à la cadence
 * DMX. Les seuils sont choisis au-dessus du bruit de quantification des canaux,
 * sans recopier les valeurs mesurées au centième.
 */

import { describe, expect, test } from "bun:test";

import {
  MONOLIGHT_BEAT_SEC,
  MONOLIGHT_SECTIONS,
  createMonolightPatch,
  measureMonolight,
  measureMonolightByCue,
  monolightFrames,
  monolightObservations,
  monolightSectionCues,
  reduceMonolightByCue,
  reduceMonolightMetrics,
  type MonolightObservation,
} from "../../src/core/dmx/monolight";
import { direct } from "../../src/core/dmx/director";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { strobeFor } from "../../src/core/dmx/strobe";
import { TUNING } from "../../src/core/dmx/tuning";
import { DEFAULT_SETTINGS } from "../../src/types";

function obs(
  time: number,
  overrides: Partial<MonolightObservation> = {},
): MonolightObservation {
  return {
    time,
    section: "couplet",
    dimmer: 0.5,
    flashExcess: 0,
    strobe: false,
    strobeWhite: false,
    hueDeg: null,
    white: false,
    ...overrides,
  };
}

function circularDistance(a: number, b: number): number {
  return Math.abs(((a - b + 540) % 360) - 180);
}

function collectNumbers(value: unknown, out: number[] = []): number[] {
  if (typeof value === "number") {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectNumbers(entry, out);
    return out;
  }
  if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value)) collectNumbers(entry, out);
  }
  return out;
}

describe("réducteur monolight", () => {
  test("dimmer : moyenne, p5, p95 et écart-type", () => {
    const samples = [0.1, 0.2, 0.3, 0.4, 0.5].map((dimmer, index) =>
      obs(index, { dimmer }),
    );

    const metrics = reduceMonolightMetrics(samples);

    expect(metrics.dimmer.mean).toBeCloseTo(0.3, 6);
    expect(metrics.dimmer.p5).toBeCloseTo(0.1, 6);
    expect(metrics.dimmer.p95).toBeCloseTo(0.5, 6);
    expect(metrics.dimmer.stdDev).toBeCloseTo(Math.sqrt(0.02), 6);
    expect(metrics.dimmer.min).toBeCloseTo(0.1, 6);
    expect(metrics.dimmer.max).toBeCloseTo(0.5, 6);
  });

  test("compte les événements de strobe séparés par le silence", () => {
    const samples = [
      obs(0, { strobe: true, strobeWhite: true }),
      obs(0.05, { strobe: true, strobeWhite: true }),
      obs(0.3),
      obs(0.35, { strobe: true, strobeWhite: false }),
      obs(0.4, { strobe: true, strobeWhite: false }),
    ];

    const metrics = reduceMonolightMetrics(samples);

    expect(metrics.strobeEventCount).toBe(2);
    expect(metrics.strobeEventsPerMinute).toBeCloseTo(300, 6);
    expect(metrics.whiteStrobeShare).toBeCloseTo(0.5, 6);
  });

  test("compte les flashs au-dessus du seuil, jamais pendant un strobe", () => {
    const samples = [
      obs(0, { flashExcess: 0.3 }),
      obs(0.05, { flashExcess: 0.3 }),
      obs(0.2, { strobe: true, flashExcess: 0.5 }),
      obs(0.4, { flashExcess: 0.15 }),
      obs(0.45, { flashExcess: 0.3 }),
      obs(0.55, { flashExcess: 0.3 }),
    ];

    const metrics = reduceMonolightMetrics(samples);

    // 0 et 0,45 comptent ; 0,05 et 0,55 sont dans la fenêtre du précédent ;
    // 0,2 est un strobe ; 0,4 est sous le seuil.
    expect(metrics.flashEventCount).toBe(2);
  });

  test("partage du blanc parmi les images allumées", () => {
    const samples = [
      obs(0, { dimmer: 0, white: true }),
      obs(1, { dimmer: 0.5, white: true }),
      obs(2, { dimmer: 0.5, white: false }),
      obs(3, { dimmer: 0.5, white: true }),
    ];

    const metrics = reduceMonolightMetrics(samples);

    expect(metrics.whiteShare).toBeCloseTo(2 / 3, 6);
  });

  test("la part de blanc de ponctuation ignore le blanc des strobes", () => {
    const samples = [
      obs(0, { dimmer: 0.5, white: true, strobe: false }),
      obs(1, { dimmer: 0.5, white: false, strobe: false }),
      obs(2, { dimmer: 0.5, white: true, strobe: true }),
      obs(3, { dimmer: 0, white: true, strobe: false }),
    ];

    const metrics = reduceMonolightMetrics(samples);

    expect(metrics.whiteShare).toBeCloseTo(2 / 3, 6);
    expect(metrics.whitePunctuationShare).toBeCloseTo(1 / 2, 6);
  });

  test("teinte parcourue par le plus court chemin et changements comptés", () => {
    const samples = [
      obs(0, { hueDeg: 350 }),
      obs(0.25, { hueDeg: 10 }),
      obs(0.5, { hueDeg: 10 }),
      obs(0.75, { hueDeg: 40 }),
    ];

    const metrics = reduceMonolightMetrics(samples);
    const couplet = metrics.sections.find((section) => section.name === "couplet");

    expect(metrics.hue.travelDeg).toBeCloseTo(50, 6);
    expect(metrics.hue.changeCount).toBe(2);
    expect(metrics.hue.changesPerMinute).toBeCloseTo(160, 6);
    expect(couplet?.hue.travelDeg).toBeCloseTo(50, 6);
  });

  test("le bruit de teinte ne gonfle pas la distance parcourue", () => {
    const samples = Array.from({ length: 20 }, (_, index) =>
      obs(index * 0.05, { hueDeg: index % 2 === 0 ? 100 : 101.5 }),
    );

    const metrics = reduceMonolightMetrics(samples);

    expect(metrics.hue.travelDeg).toBe(0);
  });

  test("aligne les pics sur les temps forts à la tolérance près", () => {
    const samples = [
      obs(0.02, { flashExcess: 0.3 }),
      obs(0.4, { flashExcess: 0.3 }),
      obs(0.52, { strobe: true }),
    ];

    const metrics = reduceMonolightMetrics(samples, {
      beatTimes: [0, 0.5, 1],
      beatToleranceSec: 0.05,
    });

    expect(metrics.alignment.peaks).toBe(3);
    expect(metrics.alignment.onBeatShare).toBeCloseTo(2 / 3, 6);
    expect(metrics.alignment.meanOffsetSec).toBeCloseTo((0.02 + 0.1 + 0.02) / 3, 6);
  });

  test("neutralise les valeurs non finies sans produire de NaN", () => {
    const samples = [
      obs(Number.NaN, { dimmer: 1 }),
      obs(0, { dimmer: Number.NaN, hueDeg: Number.NaN, flashExcess: Number.POSITIVE_INFINITY }),
      obs(1, { dimmer: 0.5, hueDeg: Number.POSITIVE_INFINITY }),
    ];

    const metrics = reduceMonolightMetrics(samples);

    expect(metrics.frames).toBe(2);
    expect(metrics.dimmer.mean).toBeCloseTo(0.25, 6);
    expect(metrics.hue.meanDeg).toBeNull();
    for (const value of collectNumbers(metrics)) expect(Number.isFinite(value)).toBe(true);
  });

  test("rapport par cue : fenêtre demi-ouverte, rôle et cue vide", () => {
    const samples = [
      obs(0, { section: "intro", dimmer: 0.2 }),
      obs(1, { section: "intro", dimmer: 0.2 }),
      obs(2, { section: "drop", dimmer: 0.9, strobe: true }),
      obs(2.05, { section: "drop", dimmer: 0.9, strobe: true }),
      obs(3, { section: "drop", dimmer: 0.9 }),
    ];

    const cues = reduceMonolightByCue(samples, [
      { cue: "drop", role: "drop", startSec: 2, endSec: 4 },
      { cue: "intro", role: "intro", startSec: 0, endSec: 2 },
      { cue: "vide", role: "repos", startSec: 10, endSec: 12 },
    ]);

    expect(cues.map((cue) => cue.cue)).toEqual(["intro", "drop", "vide"]);
    expect(cues[0]).toMatchObject({ role: "intro", startSec: 0, endSec: 2 });
    expect(cues[0]!.metrics.frames).toBe(2);
    expect(cues[0]!.metrics.dimmer.mean).toBeCloseTo(0.2, 6);
    expect(cues[0]!.metrics.strobeEventCount).toBe(0);
    expect(cues[1]!.metrics.dimmer.mean).toBeCloseTo(0.9, 6);
    expect(cues[1]!.metrics.strobeEventCount).toBe(1);
    expect(cues[2]!.metrics.frames).toBe(0);
    expect(cues[2]!.metrics.dimmer.mean).toBe(0);
    for (const value of collectNumbers(cues)) expect(Number.isFinite(value)).toBe(true);
  });

  test("rapport monolight par cue de section", () => {
    const cues = monolightSectionCues();
    expect(cues.map((cue) => cue.cue)).toEqual(MONOLIGHT_SECTIONS.map((section) => section.name));
    expect(cues.map((cue) => cue.role)).toEqual(
      MONOLIGHT_SECTIONS.map((section) => section.role),
    );

    const first = measureMonolightByCue({ seed: 7 });
    const second = measureMonolightByCue({ seed: 7 });
    expect(second).toEqual(first);
    const byName = new Map(first.map((cue) => [cue.cue, cue]));
    expect(byName.get("intro")!.metrics.dimmer.mean).toBeLessThan(
      byName.get("drop")!.metrics.dimmer.mean,
    );
    expect(byName.get("drop")!.metrics.strobeEventCount).toBeGreaterThan(0);
    expect(byName.get("intro")!.metrics.strobeEventCount).toBe(0);
  });
});

describe("timeline monolight", () => {
  test("un seul wash fixe RGBW, à la cadence DMX", () => {
    const patch = createMonolightPatch();
    expect(patch.fixtures.length).toBe(1);
    expect(patch.fixtures[0]?.category).toBe("wash-fixe");
    expect(patch.fixtures[0]?.channels.map((channel) => channel.fn)).toEqual([
      "rouge",
      "vert",
      "bleu",
      "blanc",
      "dimmer",
    ]);

    const frames = monolightFrames();
    const totalSec = MONOLIGHT_SECTIONS[MONOLIGHT_SECTIONS.length - 1]!.endSec;
    expect(frames.length).toBe(Math.round(totalSec * TUNING.dmxRefreshHz));
    expect(frames[1]!.time - frames[0]!.time).toBeCloseTo(1 / TUNING.dmxRefreshHz, 9);
    expect(new Set(frames.map((sample) => sample.section))).toEqual(
      new Set(MONOLIGHT_SECTIONS.map((section) => section.name)),
    );
    for (const section of MONOLIGHT_SECTIONS) {
      const count = frames.filter((sample) => sample.section === section.name).length;
      expect(count).toBeGreaterThan(0);
    }
  });

  test("la mesure est déterministe", () => {
    const first = measureMonolight({ seed: 7 });
    const second = measureMonolight({ seed: 7 });

    expect(second).toEqual(first);
  });
});

describe("show monolight mesuré", () => {
  const normal = measureMonolight({ seed: 7 });

  test("dimmer contrasté entre l'intro et les explosions", () => {
    expect(normal.dimmer.mean).toBeGreaterThan(0.2);
    expect(normal.dimmer.mean).toBeLessThan(0.7);
    expect(normal.dimmer.stdDev).toBeGreaterThan(0.1);
    expect(normal.dimmer.p95 - normal.dimmer.p5).toBeGreaterThan(0.3);

    const byName = new Map(normal.sections.map((section) => [section.name, section]));
    expect(byName.get("intro")!.dimmer.mean).toBeLessThan(byName.get("couplet")!.dimmer.mean);
    expect(byName.get("couplet")!.dimmer.mean).toBeLessThan(byName.get("montee")!.dimmer.mean);
    expect(byName.get("montee")!.dimmer.mean).toBeLessThan(byName.get("drop")!.dimmer.mean);
  });

  test("suit la palette de chaque section", () => {
    for (const spec of MONOLIGHT_SECTIONS) {
      const report = normal.sections.find((section) => section.name === spec.name);
      expect(report).toBeDefined();
      expect(report!.hue.meanDeg).not.toBeNull();
      // Le drop commence par la chorégraphie d'accent : comme les frames
      // blanches du groove ne comptent pas dans la teinte moyenne, la phase
      // d'accent pèse plus lourd sans que la lampe quitte la palette.
      const tolerance = spec.name === "drop" ? 15 : 5;
      expect(circularDistance(report!.hue.meanDeg!, spec.palette.hue)).toBeLessThan(tolerance);
    }
  });

  test("le drop garde un strobe soutenu jusqu'à la fin de la section", () => {
    const drop = MONOLIGHT_SECTIONS.find((section) => section.name === "drop")!;
    const debut = drop.startSec + 2;
    const observations = monolightObservations({ seed: 7 }).filter(
      (sample) => sample.section === "drop" && sample.time >= debut && sample.time < drop.endSec,
    );

    expect(observations.length).toBeGreaterThan(0);
    const part = observations.filter((sample) => sample.strobe).length / observations.length;
    expect(part).toBeGreaterThan(0.4);
  });

  test("la teinte parcourt les palettes et change aux transitions", () => {
    expect(normal.hue.changeCount).toBeGreaterThanOrEqual(4);
    expect(normal.hue.changesPerMinute).toBeGreaterThan(0);
    expect(normal.hue.travelDeg).toBeGreaterThan(200);
    for (const section of normal.sections) {
      if (section.name === "intro") continue;
      expect(section.hue.travelDeg).toBeGreaterThan(10);
    }
  });

  test("utilise le blanc des strobes et claque aux temps forts", () => {
    expect(normal.whiteShare).toBeGreaterThan(0.02);
    expect(normal.whiteShare).toBeLessThan(0.6);
    // Le groove de drop réserve désormais le blanc à de brèves pointes : le
    // partage global baisse sans supprimer le blanc des autres sections.
    expect(normal.whiteStrobeShare).toBeGreaterThan(0.3);
    expect(normal.whiteStrobeShare).toBeLessThan(0.7);
    expect(normal.strobeEventsPerMinute).toBeGreaterThan(10);
    expect(normal.flashEventsPerMinute).toBeGreaterThan(5);

    const montee = normal.sections.find((section) => section.name === "montee")!;
    expect(montee.whiteShare).toBeGreaterThan(0.1);
    expect(montee.whiteStrobeShare).toBeGreaterThan(0.8);

    expect(normal.alignment.peaks).toBeGreaterThan(20);
    expect(normal.alignment.onBeatShare).toBeGreaterThan(0.6);
    expect(normal.alignment.meanOffsetSec).toBeLessThan(0.08);
  });

  test("le groove de drop reste aligné sur les temps de la timeline", () => {
    const drop = MONOLIGHT_SECTIONS.find((section) => section.name === "drop")!;
    const observations = monolightObservations({ seed: 7 }).filter(
      (sample) => sample.section === "drop" && sample.time < drop.endSec,
    );
    const starts: number[] = [];
    let previous = false;
    for (const sample of observations) {
      if (sample.strobe && !previous) starts.push(sample.time);
      previous = sample.strobe;
    }
    expect(starts.length).toBeGreaterThan(0);
    for (const time of starts) {
      const nearest = Math.round(time / MONOLIGHT_BEAT_SEC) * MONOLIGHT_BEAT_SEC;
      expect(Math.abs(time - nearest)).toBeLessThanOrEqual(0.08 + 1e-9);
    }
  });

  test("le blanc ponctue hors strobe sans laver le fond ni le drop", () => {
    expect(normal.whitePunctuationShare).toBeGreaterThanOrEqual(0.04);
    expect(normal.whitePunctuationShare).toBeLessThanOrEqual(0.08);
    expect(normal.whiteShare).toBeGreaterThanOrEqual(0.02);
    expect(normal.whiteShare).toBeLessThanOrEqual(0.6);

    const drop = normal.sections.find((section) => section.name === "drop")!;
    expect(drop.whiteShare).toBeLessThan(0.25);
    // Les garde-fous des autres axes tiennent toujours.
    expect(normal.dimmer.mean).toBeGreaterThan(0.2);
    expect(normal.dimmer.mean).toBeLessThan(0.3);
    expect(normal.alignment.onBeatShare).toBeGreaterThan(0.8);
  });

  test("sans canal W, la frappe blanche solo passe par les trois composantes", () => {
    const rgbw = createMonolightPatch();
    const fixture = rgbw.fixtures[0]!;
    const rgbOnly = {
      ...rgbw,
      fixtures: [{ ...fixture, channels: fixture.channels.filter((c) => c.fn !== "blanc") }],
    };
    const settings = { ...DEFAULT_SETTINGS };
    let checked = false;
    for (const sample of monolightFrames({ seed: 7 })) {
      if (strobeFor(sample.frame, settings, "solo").active) continue;
      if (sample.frame.beatAge < 0.2 || sample.frame.beatAge > 0.3) continue;
      const univers = direct({ frame: sample.frame, settings, patch: rgbw });
      const dominant = Math.max(univers[0]!, univers[1]!, univers[2]!);
      if (univers[4]! <= 10 || univers[3]! < dominant) continue;
      const rgb = direct({ frame: sample.frame, settings, patch: rgbOnly });
      const channels = [rgb[0]!, rgb[1]!, rgb[2]!];
      const spread = Math.max(...channels) - Math.min(...channels);
      expect(spread).toBeLessThanOrEqual(10);
      checked = true;
      break;
    }
    expect(checked).toBe(true);
  });

  test("la frappe blanche solo ne joue pas avec deux appareils", () => {
    const mono = createMonolightPatch();
    const fixture = mono.fixtures[0]!;
    const duo = {
      ...mono,
      fixtures: [
        fixture,
        {
          ...fixture,
          id: "second",
          channels: fixture.channels.map((c) => ({ ...c, address: c.address + 5 })),
        },
      ],
    };
    const settings = { ...DEFAULT_SETTINGS };
    let checked = false;
    for (const sample of monolightFrames({ seed: 7 })) {
      if (strobeFor(sample.frame, settings, "solo").active) continue;
      if (sample.frame.beatAge < 0.2 || sample.frame.beatAge > 0.3) continue;
      const univers = direct({ frame: sample.frame, settings, patch: mono });
      const dominant = Math.max(univers[0]!, univers[1]!, univers[2]!);
      if (univers[4]! <= 10 || univers[3]! < dominant) continue;
      const duoUnivers = direct({ frame: sample.frame, settings, patch: duo });
      const duoDominant = Math.max(duoUnivers[0]!, duoUnivers[1]!, duoUnivers[2]!);
      expect(duoUnivers[3]!).toBeLessThan(duoDominant);
      checked = true;
      break;
    }
    expect(checked).toBe(true);
  });

  test("le mode réduit coupe flashes et strobe sans éteindre la salle", () => {
    const reduced = measureMonolight({ seed: 7, settings: { reduced: true } });

    expect(reduced.flashEventCount).toBe(0);
    expect(reduced.flashEventsPerMinute).toBe(0);
    expect(reduced.strobeEventCount).toBe(0);
    expect(reduced.strobeEventsPerMinute).toBe(0);
    expect(reduced.whiteStrobeShare).toBe(0);
    expect(reduced.whitePunctuationShare).toBe(0);
    for (const section of reduced.sections) {
      expect(section.flashEventCount).toBe(0);
      expect(section.strobeEventCount).toBe(0);
    }

    // La salle reste allumée et la palette continue de la traverser.
    expect(reduced.dimmer.mean).toBeGreaterThan(0.2);
    expect(reduced.hue.meanDeg).not.toBeNull();
    expect(reduced.hue.changeCount).toBeGreaterThanOrEqual(4);
  });

  test("le drop réserve le blanc aux pointes et garde son groove aligné", () => {
    const drop = normal.sections.find((section) => section.name === "drop")!;
    const intro = normal.sections.find((section) => section.name === "intro")!;
    expect(drop.whiteShare).toBeLessThan(0.25);
    expect(drop.whiteShare).toBeGreaterThan(0.02);
    expect(drop.whiteStrobeShare).toBeLessThan(0.5);
    expect(drop.strobeEventCount).toBeGreaterThan(0);
    expect(drop.alignment.onBeatShare).toBeGreaterThan(0.6);
    expect(drop.dimmer.mean).toBeGreaterThan(intro.dimmer.mean * 3);
    expect(drop.alignment.peaks).toBeGreaterThan(0);
  });

  test("deux drops de force ou de rang différents mesurent des séquences distinctes", () => {
    const dropOf = (choices: {
      rank?: number;
      strength?: number;
      hue?: "accent" | "contraste" | "blanc" | "bicolore";
    }) => {
      const metrics = measureMonolight({ seed: 7, drop: choices });
      return metrics.sections.find((section) => section.name === "drop")!;
    };

    const fort = dropOf({ rank: 0, strength: 1, hue: "contraste" });
    const faible = dropOf({ rank: 0, strength: 0.4, hue: "contraste" });
    const autreRang = dropOf({ rank: 2, strength: 1, hue: "contraste" });
    const accent = dropOf({ rank: 0, strength: 1, hue: "accent" });

    expect(Math.abs(fort.dimmer.mean - faible.dimmer.mean)).toBeGreaterThan(0.05);
    expect(fort.whiteShare).not.toBeCloseTo(faible.whiteShare, 3);
    expect(Math.abs(fort.dimmer.mean - autreRang.dimmer.mean)).toBeGreaterThan(0.005);
    expect(accent.hue.meanDeg).not.toBeNull();
    expect(fort.hue.meanDeg).not.toBeNull();
    expect(circularDistance(accent.hue.meanDeg!, fort.hue.meanDeg!)).toBeGreaterThan(10);
  });

  test("un budget nul n'allume ni noir ni blanc d'impact dans le drop", () => {
    const sansFlash = measureMonolight({ seed: 7, settings: { flashes: 0 } });
    const drop = sansFlash.sections.find((section) => section.name === "drop")!;
    expect(drop.flashEventCount).toBe(0);
    expect(drop.strobeEventCount).toBe(0);
    expect(drop.whiteShare).toBeLessThan(0.1);
  });

  test("présence relevée en intro et couplet sans saturer le drop", () => {
    const byName = new Map(normal.sections.map((section) => [section.name, section]));
    const intro = byName.get("intro")!;
    const couplet = byName.get("couplet")!;
    const drop = byName.get("drop")!;
    const refrain = byName.get("refrain")!;

    // L'unique wash fixe est toute la lumière de la salle : le plancher et la
    // compression réservés au mono relèvent durablement les sections calmes
    // (avant : intro 7 %, couplet 16 %, moyenne 23 %) sans gain uniforme.
    expect(normal.dimmer.mean).toBeGreaterThan(0.27);
    expect(intro.dimmer.mean).toBeGreaterThan(0.11);
    expect(couplet.dimmer.mean).toBeGreaterThan(0.2);
    // Le contraste reste lisible et les sections déjà fortes ne saturent pas.
    expect(drop.dimmer.mean).toBeGreaterThan(intro.dimmer.mean * 3);
    expect(refrain.dimmer.mean).toBeLessThan(0.6);
    expect(normal.dimmer.p95).toBeLessThan(0.8);
  });

  test("la présence ne relève que le mono : les valeurs duo sont inchangées", () => {
    const mono = createMonolightPatch();
    const premier = mono.fixtures[0]!;
    const deuxieme = {
      ...premier,
      id: "deuxieme",
      channels: premier.channels.map((channel) => ({
        ...channel,
        address: channel.address + 10,
      })),
    };
    const duo = { ...mono, fixtures: [premier, deuxieme] };
    const frames = monolightFrames({ seed: 7 });
    const dimmerAt = (patch: typeof duo, index: number, canal: number): number => {
      const sample = frames[index]!;
      return direct({ frame: sample.frame, settings: DEFAULT_SETTINGS, patch })[canal]!;
    };

    // Valeurs de référence du chemin multi-appareils, mesurées avant le
    // plancher de présence solo : elles ne doivent pas bouger.
    expect(dimmerAt(duo, 80, 4)).toBe(19);
    expect(dimmerAt(duo, 80, 14)).toBe(28);
    expect(dimmerAt(duo, 480, 4)).toBe(85);
    expect(dimmerAt(duo, 480, 14)).toBe(85);
    expect(dimmerAt(duo, 1200, 4)).toBe(55);
    expect(dimmerAt(duo, 1200, 14)).toBe(53);
    // Sur la même frame d'intro, l'appareil seul émet nettement plus fort
    // que chacun des deux appareils du duo.
    expect(dimmerAt(mono, 80, 4)).toBeGreaterThan(dimmerAt(duo, 80, 4) * 2);
  });

  test("le blackout garde une ambiance blanche stable", () => {
    const blackout = measureMonolight({ seed: 7, settings: { blackout: true } });

    expect(blackout.dimmer.mean).toBeCloseTo(0.45, 2);
    expect(blackout.dimmer.stdDev).toBeLessThan(1e-6);
    expect(blackout.dimmer.min).toBeCloseTo(blackout.dimmer.max, 6);
    expect(blackout.whiteShare).toBe(1);
    expect(blackout.hue.meanDeg).toBeNull();
    expect(blackout.flashEventCount).toBe(0);
    expect(blackout.strobeEventCount).toBe(0);
  });
});

describe("drop monolight enrichi : voyage et pointes blanches (seed 7)", () => {
  const metrics = measureMonolight({ seed: 7 });
  const drop = metrics.sections.find((section) => section.name === "drop")!;

  test("le voyage de teinte du drop dépasse largement la tenue historique", () => {
    // Tenue historique mesurée : 153 deg en 8 s. L'excursion thème-accent de
    // la seconde moitié doit porter la section au-delà de 300 deg.
    expect(drop.hue.travelDeg).toBeGreaterThan(300);
    expect(drop.hue.meanDeg).not.toBeNull();
    expect(circularDistance(drop.hue.meanDeg!, 325)).toBeLessThan(15);
    expect(drop.dimmer.p95).toBeGreaterThan(0.8);
  });

  test("le blanc de strobe du drop remonte en pointes, sans laver la section", () => {
    // Historique : 9 % de blanc en strobe sur le drop.
    expect(drop.whiteStrobeShare).toBeGreaterThan(0.18);
    expect(drop.whiteStrobeShare).toBeLessThan(0.5);
    const finDeDrop = monolightObservations({ seed: 7 }).filter(
      (sample) => sample.section === "drop" && sample.time >= 36,
    );
    const strobes = finDeDrop.filter((sample) => sample.strobe);
    expect(strobes.length).toBeGreaterThan(0);
    expect(strobes.filter((sample) => sample.strobeWhite).length).toBeGreaterThan(0);
    // Le blanc reste une pointe : la part globale ne grimpe pas.
    expect(metrics.whiteShare).toBeLessThan(0.25);
  });

  test("le multi-appareils reste bit à bit conforme à sa référence", () => {
    const base = createMonolightPatch();
    const first = base.fixtures[0]!;
    const second = {
      ...first,
      id: "second",
      name: "second",
      channels: first.channels.map((channel) => ({ ...channel, address: channel.address + 10 })),
      placement: { ...first.placement, position: { x: 2, y: 0, z: 0 } },
    };
    const patch = { ...createEmptyPatch(), fixtures: [first, second] };
    const frames = monolightFrames({ seed: 7 });
    // 33,25 s et 35 s mis à jour le 2026-12-28 pour la bascule gauche-droite
    // du strobe latéral calée sur la mesure.
    const attendu = new Map<number, string>([
      [10, "3,9,8,1,61|3,10,9,1,63"],
      [33.25, "226,104,175,18,141|41,14,30,2,78"],
      [35, "226,104,175,18,0|226,104,175,18,0"],
      [37.5, "226,104,175,18,166|34,14,25,2,128"],
      [44, "22,68,29,5,129|32,13,42,3,99"],
    ]);
    for (const [time, expected] of attendu) {
      const sample = frames.find((entry) => Math.abs(entry.time - time) < 0.02)!;
      const univers = direct({ frame: sample.frame, settings: DEFAULT_SETTINGS, patch });
      const got = `${Array.from(univers.slice(0, 5)).join(",")}|${Array.from(univers.slice(10, 15)).join(",")}`;
      expect(got).toBe(expected);
    }
    // La pointe blanche du groove est réservée au solo : en troupe ou duo,
    // le même instant reste coloré.
    const pointe = frames.find((entry) => Math.abs(entry.time - 37.5) < 0.02)!;
    expect(strobeFor(pointe.frame, DEFAULT_SETTINGS, "solo").color).toBe("blanc");
    expect(strobeFor(pointe.frame, DEFAULT_SETTINGS, "couple").color).toBe("couleur");
    expect(strobeFor(pointe.frame, DEFAULT_SETTINGS, "troupe").color).toBe("couleur");
    expect(strobeFor(pointe.frame, DEFAULT_SETTINGS, "duo").color).toBe("couleur");
  });
});

describe("cadence et bornes", () => {
  test("les décisions restent dans les bornes du DMX et du temps", () => {
    const normal = measureMonolight({ seed: 7 });
    expect(normal.frames).toBe(monolightFrames().length);
    expect(normal.durationSec).toBeGreaterThan(50);
    expect(normal.durationSec).toBeLessThan(60);

    for (const value of collectNumbers(normal)) {
      expect(Number.isFinite(value)).toBe(true);
    }
    expect(normal.dimmer.min).toBeGreaterThanOrEqual(0);
    expect(normal.dimmer.max).toBeLessThanOrEqual(1);
    expect(normal.hue.changeCount).toBeGreaterThanOrEqual(0);
    expect(normal.alignment.onBeatShare).toBeLessThanOrEqual(1);

    // La grille des temps forts suit le tempo de la timeline.
    expect(MONOLIGHT_BEAT_SEC).toBeCloseTo(0.5, 9);
  });
});
