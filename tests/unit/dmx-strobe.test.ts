/**
 * Tests de la couche strobe DMX.
 *
 * Le strobe ne doit pas être un métronome : il naît sur un drop, une montée,
 * un temps de refrain ou un passage chaud, change de style selon la graine et
 * respecte le mode réduit et le budget de flashs.
 */

import { describe, expect, test } from "bun:test";

import { hash01 } from "../../src/core/dmx/hash";
import { planRhythm } from "../../src/core/dmx/patterns";
import { TUNING } from "../../src/core/dmx/tuning";
import type { ScoreCue } from "../../src/core/score";
import {
  heldStrobeFrequency,
  quantizeSoftwareFrequency,
  SOFTWARE_STROBE_SPEEDS,
  softwareStrobeSpeed,
  strobeChannelDmx,
  strobeDmxFrequencyHz,
  strobeFor,
  strobeGate,
  strobeHoldBlock,
  strobeRestWindow,
  type StrobeStyle,
} from "../../src/core/dmx/strobe";
import type { FrameState } from "../../src/core/families/types";
import type { ScoreCue } from "../../src/core/score";
import { buildShowPlan, type DropSignature, type Palette, type Scene } from "../../src/core/show";
import type { Analysis } from "../../src/types";
import { DEFAULT_SETTINGS, type RenderSettings } from "../../src/types";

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

function settings(overrides: Partial<RenderSettings> = {}): RenderSettings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

function drop(overrides: Partial<FrameState> = {}): FrameState {
  return frame({
    drop: 1,
    dropAge: 0,
    scene: scene({ role: "drop", reason: "drop", mood: "explosif" }),
    ...overrides,
  });
}

function cue(overrides: Partial<ScoreCue> = {}): ScoreCue {
  return {
    index: 0,
    start: 0,
    end: 20,
    section: null,
    group: null,
    role: "drop",
    mood: "explosif",
    reason: "drop",
    intent: { energy: 0.8, contrast: 0.6, focus: "salle", color: "track" },
    colors: [{ start: 0, end: 20, role: "dominante" }],
    gestures: [],
    looks: [],
    safety: { flash: 1, strobe: 1, white: true, motion: true },
    rhythm: { theme: "couplet", motifs: [], startBar: 0 },
    rests: [],
    sceneIndex: 0,
    ...overrides,
  };
}

describe("strobeFor : sources", () => {
  test("un drop déclenche un strobe fort", () => {
    const state = strobeFor(drop(), settings({ flashes: 1.5 }));

    expect(state.active).toBe(true);
    expect(state.intensity).toBeGreaterThan(0.6);
    expect(state.frequencyHz).toBeGreaterThanOrEqual(10);
  });

  test("sans drop, sans montée et sans refrain, rien ne claque", () => {
    const state = strobeFor(frame(), settings({ flashes: 1.5 }));

    expect(state.active).toBe(false);
  });

  test("la montée strobe gagne en intensité sans changer de vitesse en phrase", () => {
    const debut = strobeFor(
      frame({ build: 0.5, scene: scene({ role: "montee", reason: "build" }) }),
      settings({ flashes: 1.5 }),
    );
    const fin = strobeFor(
      frame({ build: 0.95, scene: scene({ role: "montee", reason: "build" }) }),
      settings({ flashes: 1.5 }),
    );

    expect(debut.active).toBe(true);
    expect(fin.active).toBe(true);
    expect(fin.frequencyHz).toBe(debut.frequencyHz);
    expect(fin.intensity).toBeGreaterThan(debut.intensity);
  });

  test("le refrain ne claque pas à chaque temps, mais parfois", () => {
    let actifs = 0;
    for (let seed = 1; seed <= 40; seed += 1) {
      const state = strobeFor(
        frame({ chorus: 1, beat: 1, beatAge: 0, dropAge: Infinity, seed, beatIndex: 4 }),
        settings({ flashes: 1.5 }),
      );
      if (state.active) actifs += 1;
    }

    expect(actifs).toBeGreaterThan(0);
    // Un refrain qui claquerait partout serait un métronome.
    expect(actifs).toBeLessThan(40);
  });

  test("les passages chauds ont aussi des coups isolés", () => {
    let actifs = 0;
    for (let seed = 1; seed <= 40; seed += 1) {
      const state = strobeFor(
        frame({
          beat: 1,
          beatAge: 0,
          dropAge: Infinity,
          seed,
          beatIndex: 8,
          scene: scene({ role: "drop", mood: "explosif" }),
        }),
        settings({ flashes: 1.5 }),
      );
      if (state.active) actifs += 1;
    }

    expect(actifs).toBeGreaterThan(0);
  });
});

describe("strobeFor : variété et sécurité", () => {
  test("le style d'un drop change avec la graine", () => {
    const styles = new Set<StrobeStyle>();
    for (let seed = 1; seed <= 60; seed += 1) {
      styles.add(strobeFor(drop({ seed }), settings({ flashes: 1.5 })).style);
    }

    expect(styles.size).toBeGreaterThanOrEqual(3);
  });

  test("deux appels identiques donnent le même strobe", () => {
    const frameState = drop({ seed: 7 });
    expect(strobeFor(frameState, settings())).toEqual(strobeFor(frameState, settings()));
  });

  test("le mode réduit éteint tout", () => {
    expect(strobeFor(drop(), settings({ reduced: true })).active).toBe(false);
  });

  test("un budget de flashs nul éteint tout", () => {
    expect(strobeFor(drop(), settings({ flashes: 0 })).active).toBe(false);
  });

  test("un budget faible garde quand même un strobe audible", () => {
    const faible = strobeFor(drop(), settings({ flashes: 0.3 }));
    const plein = strobeFor(drop(), settings({ flashes: 1.5 }));

    expect(faible.active).toBe(true);
    expect(faible.intensity).toBeLessThan(plein.intensity);
  });

  test("un style coupe commence par un noir franc", () => {
    const coupe = (() => {
      for (let seed = 1; seed <= 80; seed += 1) {
        const state = strobeFor(drop({ seed, dropAge: 0.05 }), settings({ flashes: 1.5 }));
        if (state.style === "coupe") return state;
      }
      return null;
    })();

    expect(coupe).not.toBeNull();
    if (coupe === null) return;
    expect(coupe.blackout).toBe(true);
    expect(coupe.gate).toBe(0);
  });
});

describe("strobeGate et canal strobe", () => {
  test("le shutter s'ouvre et se ferme au rythme demandé", () => {
    const ouvert = strobeGate(0, 10);
    const ferme = strobeGate(0.06, 10);

    expect(ouvert).toBe(1);
    expect(ferme).toBe(0);
  });
  test("le canal strobe suit la table mesurée du wash", () => {
    expect(strobeChannelDmx(0)).toBe(0);
    expect(strobeChannelDmx(2.2933)).toBe(8);
    expect(strobeChannelDmx(4)).toBe(116);
    expect(strobeChannelDmx(4.3003)).toBe(128);
    expect(strobeChannelDmx(19.7046)).toBe(255);
    expect(strobeChannelDmx(25)).toBe(255);
    expect(strobeDmxFrequencyHz(0)).toBe(0);
    expect(strobeDmxFrequencyHz(7)).toBe(0);
    expect(strobeDmxFrequencyHz(8)).toBeCloseTo(2.2933, 3);
    expect(strobeDmxFrequencyHz(255)).toBeCloseTo(19.7046, 3);
    expect(strobeDmxFrequencyHz(100)).toBeGreaterThan(strobeDmxFrequencyHz(64));
  });

  test("une fréquence tenue reste fixe sur au moins cinq secondes", () => {
    const base = frame({
      beatGap: 0.5,
      beatGapAverage: 0.5,
      phraseBeats: 16,
      phraseIndex: 0,
      scene: scene({ role: "drop", reason: "drop", mood: "explosif" }),
      drop: 1,
      dropAge: 0.4,
      build: 0.8,
    });
    expect(strobeHoldBlock(base)).toBe(0);
    const reference = heldStrobeFrequency(base);
    for (const t of [0, 1, 2, 3, 4, 4.9]) {
      expect(heldStrobeFrequency({ ...base, t })).toBe(reference);
    }
    // Une phrase plus courte que 5 s regroupe plusieurs phrases dans le même bloc.
    const court = { ...base, phraseBeats: 4, beatGap: 0.25, beatGapAverage: 0.25 };
    expect(strobeHoldBlock({ ...court, phraseIndex: 0 })).toBe(0);
    expect(strobeHoldBlock({ ...court, phraseIndex: 4 })).toBe(0);
    expect(strobeHoldBlock({ ...court, phraseIndex: 5 })).toBe(1);
  });

  test("un changement de scène dans le même bloc ne change pas la fréquence tenue", () => {
    const base = frame({
      beatGap: 0.5,
      beatGapAverage: 0.5,
      phraseBeats: 16,
      phraseIndex: 0,
      t: 2,
      seed: 7,
      scene: scene({ role: "couplet", reason: "section" }),
    });
    const reference = heldStrobeFrequency(base);
    expect(heldStrobeFrequency({ ...base, scene: scene({ role: "drop", reason: "drop" }) })).toBe(
      reference,
    );
    expect(
      heldStrobeFrequency({ ...base, scene: { ...base.scene, index: base.scene.index + 1 } }),
    ).toBe(reference);
    expect(strobeHoldBlock({ ...base, scene: { ...base.scene, index: 3 } })).toBe(0);
  });

  test("la fréquence tenue reste dans la plage franche [10, 19,7] Hz", () => {
    for (let seed = 1; seed <= 30; seed += 1) {
      for (let block = 0; block < 6; block += 1) {
        const frameState = frame({
          seed,
          beatGap: 0.5,
          beatGapAverage: 0.5,
          phraseBeats: 16,
          phraseIndex: block * 16,
        });
        const frequency = heldStrobeFrequency(frameState);
        expect(frequency).toBeGreaterThanOrEqual(TUNING.strobeHoldMinHz);
        expect(frequency).toBeLessThanOrEqual(TUNING.strobeMaxDmxHz);
      }
    }
  });

  test("le hachage reste stable et borné", () => {
    expect(hash01(1, 2, 3)).toBe(hash01(1, 2, 3));
    expect(hash01(1, 2, 3)).not.toBe(hash01(1, 2, 4));
    expect(hash01(1, 2, 3)).toBeGreaterThanOrEqual(0);
    expect(hash01(1, 2, 3)).toBeLessThan(1);
  });
});

describe("strobeFor : aigus, montée et cadence", () => {
  test("un temps fort ordinaire claque parfois par défaut", () => {
    let actifs = 0;
    for (let seed = 1; seed <= 60; seed += 1) {
      const state = strobeFor(
        frame({ beat: 0.95, beatAge: 0, beatIndex: 7, high: 0.5, seed }),
        settings({ flashes: 0.9 }),
      );
      if (state.active) actifs += 1;
    }

    expect(actifs).toBeGreaterThan(0);
    expect(actifs).toBeLessThan(60);
  });

  test("les hats déclenchent des coups, une frame sans aigus non", () => {
    let actifs = 0;
    for (let seed = 1; seed <= 60; seed += 1) {
      const state = strobeFor(
        frame({ high: 0.95, beat: 0, beatAge: Infinity, seed, beatIndex: 5 }),
        settings({ flashes: 1.5 }),
      );
      if (state.active) actifs += 1;
    }

    expect(actifs).toBeGreaterThan(0);
    expect(
      strobeFor(frame({ high: 0.4, beat: 0, beatAge: Infinity }), settings({ flashes: 1.5 }))
        .active,
    ).toBe(false);
  });

  test("l'enveloppe de hat prime sur l'ancien seuil de bande", () => {
    // Le niveau d'aigus est haut, mais l'enveloppe réelle dit qu'aucune attaque
    // n'a eu lieu : le transitoire gagne et rien ne claque.
    const sansAttaque = frame({
      hat: 0,
      hatAge: 0,
      high: 0.95,
      beat: 0,
      beatAge: Infinity,
      seed: 1,
    });

    expect(strobeFor(sansAttaque, settings({ flashes: 1.5 })).active).toBe(false);
  });

  test("une attaque de hat claque, une attaque trop vieille non", () => {
    let actifs = 0;
    for (let seed = 1; seed <= 30; seed += 1) {
      const state = strobeFor(
        frame({ hat: 1, hatAge: 0, high: 0.2, beat: 0, beatAge: Infinity, seed, beatIndex: 5 }),
        settings({ flashes: 1.5 }),
      );
      if (state.active) actifs += 1;
    }

    expect(actifs).toBeGreaterThan(0);
    expect(
      strobeFor(
        frame({ hat: 1, hatAge: TUNING.hatStrobeWindowSec + 0.05, high: 0.2, beat: 0, beatAge: Infinity }),
        settings({ flashes: 1.5 }),
      ).active,
    ).toBe(false);
  });

  test("une montée frappe d'abord un temps par mesure, puis tous les temps", () => {
    const montee = scene({ role: "montee", reason: "build" });
    const t = (() => {
      for (let essai = 0; essai < 24; essai += 1) {
        const candidat = essai / 4;
        if (!strobeRestWindow(candidat, 1, montee.index)) return candidat;
      }
      throw new Error("aucun instant hors repos trouvé");
    })();
    const base = frame({
      t,
      beat: 0,
      beatAge: Infinity,
      high: 0.5,
      scene: montee,
      seed: 1,
    });
    const debut = (beatInBar: number) =>
      strobeFor({ ...base, build: 0.5, beatIndex: beatInBar, beatInBar }, settings({ flashes: 1.5 }));
    const fin = (beatInBar: number) =>
      strobeFor({ ...base, build: 0.95, beatIndex: beatInBar, beatInBar }, settings({ flashes: 1.5 }));

    // Début de montée : seul le dernier temps de la mesure claque.
    expect(debut(0).active).toBe(false);
    expect(debut(1).active).toBe(false);
    expect(debut(2).active).toBe(false);
    expect(debut(3).active).toBe(true);

    // Fin de montée : chaque temps claque, plus fort qu'au début.
    for (let beat = 0; beat < 4; beat += 1) {
      expect(fin(beat).active).toBe(true);
    }
    expect(fin(3).intensity).toBeGreaterThan(debut(3).intensity);
    // La vitesse ne bouge pas d'une frame à l'autre : elle est tenue par phrase.
    expect(fin(3).frequencyHz).toBe(debut(3).frequencyHz);
  });

  test("un drop long garde des salves de strobe après l'éclat initial", () => {
    const sceneDrop = scene({ role: "drop", reason: "drop", mood: "explosif" });
    const base = frame({
      t: 5,
      beat: 0,
      beatAge: Infinity,
      high: 0.5,
      drop: 0,
      dropAge: 5,
      scene: sceneDrop,
      seed: 7,
    });
    const etats = Array.from({ length: 8 }, (_, beatIndex) =>
      strobeFor({ ...base, beatIndex, beatInBar: beatIndex % 4 }, settings({ flashes: 1.5 })),
    );

    expect(etats.some((state) => state.active)).toBe(true);
    expect(etats.filter((state) => state.active).length).toBeGreaterThanOrEqual(3);
    // Deux appels identiques donnent le même groove.
    const meme = strobeFor({ ...base, beatIndex: 0, beatInBar: 0 }, settings({ flashes: 1.5 }));
    expect(meme).toEqual(etats[0]!);

    // Sorti de la scène de drop, les mêmes temps ne claquent plus.
    const horsDrop = strobeFor(
      { ...base, scene: scene({ role: "couplet" }), beatIndex: 3, beatInBar: 3 },
      settings({ flashes: 1.5 }),
    );
    expect(horsDrop.active).toBe(false);
  });

  test("la première seconde du drop reste pleine malgré la respiration", () => {
    const sceneDrop = scene({ role: "drop", reason: "drop", mood: "explosif" });
    for (const seed of [1, 7, 11, 23]) {
      for (let step = 0; step < 20; step += 1) {
        const dropAge = 0.1 + step * 0.045;
        const state = strobeFor(
          drop({
            t: 10 + dropAge,
            seed,
            drop: 1,
            dropAge,
            scene: sceneDrop,
            beat: 1,
            beatInBar: Math.floor(dropAge / 0.5) % 4,
            beatPhase: (dropAge / 0.5) % 1,
          }),
          settings({ flashes: 1.5 }),
        );
        expect(state.active).toBe(true);
      }
    }
  });

  test("la respiration borne la durée d'une salve continue sur plusieurs graines", () => {
    const sceneDrop = scene({ role: "drop", reason: "drop", mood: "explosif" });
    const barSec = 2;
    // Deux blocs consécutifs peuvent placer leur repos aux extrémités
    // opposées : le trou maximal vaut alors 2 × période - 2 mesures.
    const maxRunBars = Math.max(
      TUNING.dropGrooveRestStartBars + TUNING.dropGrooveRestPeriodBars - 1,
      2 * TUNING.dropGrooveRestPeriodBars - 2,
    );
    for (const seed of [1, 7, 11, 23, 42]) {
      let run = 0;
      let maxRun = 0;
      let restWindows = 0;
      for (let bar = 0; bar < 32; bar += 1) {
        let barActive = false;
        for (let quarter = 0; quarter < 8; quarter += 1) {
          const dropAge = bar * barSec + quarter * (barSec / 8);
          const state = strobeFor(
            drop({
              t: dropAge + 1,
              seed,
              drop: 0,
              dropAge,
              scene: sceneDrop,
              beat: 0,
              beatAge: Infinity,
              high: 0.5,
              barIndex: bar,
              beatInBar: Math.floor(quarter / 2),
              beatPhase: (quarter % 2) * 0.5,
            }),
            settings({ flashes: 1.5 }),
          );
          if (state.active) {
            barActive = true;
            run += 1;
            maxRun = Math.max(maxRun, run);
          } else {
            run = 0;
          }
        }
        if (!barActive && bar >= TUNING.dropGrooveRestStartBars) restWindows += 1;
      }
      expect(restWindows).toBeGreaterThanOrEqual(1);
      expect(maxRun / 8).toBeLessThanOrEqual(maxRunBars);
    }
  });

  test("la respiration borne la salve continue du drop sur plusieurs seeds", () => {
    const maxRun = Math.max(
      TUNING.dropGrooveRestStartBars + TUNING.dropGrooveRestPeriodBars - 1,
      2 * TUNING.dropGrooveRestPeriodBars - 2,
    );
    for (const seed of [1, 7, 11, 23, 42]) {
      const planCue: ScoreCue = {
        index: 0,
        start: 0,
        end: 48,
        section: null,
        group: null,
        role: "drop",
        mood: "explosif",
        reason: "drop",
        intent: { energy: 0.8, contrast: 0.6, focus: "salle", color: "track" },
        colors: [{ start: 0, end: 48, role: "dominante" }],
        gestures: [],
        looks: [],
        safety: { flash: 1, strobe: 1, white: true, motion: true },
        rhythm: { theme: "drop", motifs: planRhythm("drop", seed, 0, 24), startBar: 0 },
        rests: [],
        sceneIndex: 0,
      };
      let run = 0;
      let longest = 0;
      let restBars = 0;
      for (let bar = 0; bar < 24; bar += 1) {
        let activeInBar = false;
        for (let beatInBar = 0; beatInBar < 4 && !activeInBar; beatInBar += 1) {
          for (const beatPhase of [0, 0.75]) {
            const dropAge = bar * 2 + beatInBar * 0.5 + beatPhase * 0.5;
            const state = strobeFor(
              drop({
                t: dropAge,
                seed,
                beat: 0,
                beatAge: Infinity,
                high: 0.5,
                drop: 0,
                dropAge,
                barIndex: bar,
                beatInBar,
                beatPhase,
                cue: planCue,
              }),
              settings({ flashes: 1.5 }),
            );
            if (state.active) activeInBar = true;
          }
        }
        if (!activeInBar) {
          restBars += 1;
          run = 0;
        } else {
          run += 1;
          longest = Math.max(longest, run);
        }
      }
      expect(longest).toBeGreaterThan(0);
      expect(longest).toBeLessThanOrEqual(maxRun);
      expect(restBars).toBeGreaterThan(0);
    }
  });

  test("la respiration ne répète pas le même décalage d'un bloc au suivant", () => {
    const planCue: ScoreCue = {
      index: 0,
      start: 0,
      end: 64,
      section: null,
      group: null,
      role: "drop",
      mood: "explosif",
      reason: "drop",
      intent: { energy: 0.8, contrast: 0.6, focus: "salle", color: "track" },
      colors: [{ start: 0, end: 64, role: "dominante" }],
      gestures: [],
      looks: [],
      safety: { flash: 1, strobe: 1, white: true, motion: true },
      rhythm: { theme: "drop", motifs: ["croches"], startBar: 0 },
      rests: [],
      sceneIndex: 0,
    };
    const startBar = TUNING.dropGrooveRestStartBars;
    const period = TUNING.dropGrooveRestPeriodBars;
    const offsetsFor = (seed: number): number[] => {
      const offsets: number[] = [];
      for (let block = 0; block < 6; block += 1) {
        let restOffset = -1;
        for (let position = 0; position < period; position += 1) {
          const bar = startBar + block * period + position;
          const state = strobeFor(
            drop({
              t: bar * 2,
              seed,
              beat: 0,
              beatAge: Infinity,
              high: 0.5,
              drop: 0,
              dropAge: bar * 2,
              barIndex: bar,
              beatInBar: 0,
              beatPhase: 0,
              cue: planCue,
            }),
            settings({ flashes: 1.5 }),
          );
          if (!state.active) restOffset = position;
        }
        expect(restOffset).toBeGreaterThanOrEqual(0);
        offsets.push(restOffset);
      }
      return offsets;
    };
    for (const seed of [1, 7, 11, 23, 42]) {
      const offsets = offsetsFor(seed);
      for (let block = 1; block < offsets.length; block += 1) {
        expect(offsets[block]).not.toBe(offsets[block - 1]);
      }
      expect(offsetsFor(seed)).toEqual(offsets);
    }
  });

  test("la mesure locale du drop reste calée quand beatGapAverage vaut zéro", () => {
    const planCue: ScoreCue = {
      index: 0,
      start: 0,
      end: 64,
      section: null,
      group: null,
      role: "drop",
      mood: "explosif",
      reason: "drop",
      intent: { energy: 0.8, contrast: 0.6, focus: "salle", color: "track" },
      colors: [{ start: 0, end: 64, role: "dominante" }],
      gestures: [],
      looks: [],
      safety: { flash: 1, strobe: 1, white: true, motion: true },
      rhythm: { theme: "drop", motifs: ["croches"], startBar: 0 },
      rests: [],
      sceneIndex: 0,
    };
    const beatSec = 0.3;
    const barSec = beatSec * 4;
    for (const seed of [1, 7, 23]) {
      let restBars = 0;
      for (let bar = 0; bar < 12; bar += 1) {
        const actives: boolean[] = [];
        for (const beat of [0, 0.5, 1, 1.5]) {
          const dropAge = bar * barSec + beat * beatSec;
          const state = strobeFor(
            drop({
              t: dropAge,
              seed,
              beat: 0,
              beatAge: Infinity,
              high: 0.5,
              drop: 0,
              dropAge,
              beatGapAverage: 0,
              beatGap: beatSec,
              meterBeats: 4,
              barIndex: bar,
              beatInBar: Math.floor(beat),
              beatPhase: beat % 1,
              cue: planCue,
            }),
            settings({ flashes: 1.5 }),
          );
          actives.push(state.active);
        }
        // Une mesure est soit entièrement active, soit entièrement au repos :
        // un découpage en deux ne coupe jamais au milieu d'une mesure.
        const activeCount = actives.filter(Boolean).length;
        expect(activeCount === 0 || activeCount === actives.length).toBe(true);
        if (activeCount === 0 && bar >= TUNING.dropGrooveRestStartBars) restBars += 1;
      }
      expect(restBars).toBeGreaterThanOrEqual(1);
    }
  });

  test("le groove sans partition reste robuste sans tempo", () => {
    const sceneDrop = scene({ role: "drop", reason: "drop", mood: "explosif" });
    for (const overrides of [
      { beatGapAverage: 0, beatGap: undefined, meterBeats: undefined },
      { beatGapAverage: undefined, beatGap: undefined, meterBeats: Number.NaN },
    ]) {
      const base = drop({
        t: 10,
        seed: 7,
        dropAge: 5,
        beat: 0,
        beatAge: Infinity,
        high: 0.5,
        drop: 0,
        scene: sceneDrop,
        ...overrides,
      });
      const states = Array.from({ length: 8 }, (_, beatIndex) =>
        strobeFor(
          { ...base, barIndex: Math.floor(beatIndex / 4), beatIndex, beatInBar: beatIndex % 4 },
          settings({ flashes: 1.5 }),
        ),
      );
      expect(states.some((state) => state.active)).toBe(true);
      for (const state of states) {
        expect(Number.isFinite(state.intensity)).toBe(true);
      }
      expect(states).toEqual(
        Array.from({ length: 8 }, (_, beatIndex) =>
          strobeFor(
            { ...base, barIndex: Math.floor(beatIndex / 4), beatIndex, beatInBar: beatIndex % 4 },
            settings({ flashes: 1.5 }),
          ),
        ),
      );
    }
  });

  test("le groove de drop varie avec le rang et la force", () => {
    const signature = (overrides: Partial<DropSignature>): DropSignature => ({
      plateau: "pont",
      lyres: "convergence",
      barres: "rideau",
      blinders: "tous",
      strobes: "simple",
      hue: "accent",
      rank: 0,
      strength: 1,
      ...overrides,
    });
    const base = drop({
      t: 5,
      seed: 7,
      beat: 0,
      beatAge: Infinity,
      high: 0.5,
      drop: 0,
      dropAge: 5,
    });
    const collect = (sig: DropSignature) =>
      Array.from({ length: 8 }, (_, beatIndex) =>
        strobeFor(
          {
            ...base,
            beatIndex,
            beatInBar: beatIndex % 4,
            barIndex: Math.floor(beatIndex / 4),
            scene: scene({ role: "drop", reason: "drop", mood: "explosif", drop: sig }),
          },
          settings({ flashes: 1.5 }),
        ),
      );
    const fort = collect(signature({ rank: 0, strength: 1 }));
    const faible = collect(signature({ rank: 2, strength: 0.35 }));
    const etatsFort = fort.filter((state) => state.active);
    const etatsFaible = faible.filter((state) => state.active);
    expect(etatsFort.length).toBeGreaterThan(0);
    expect(etatsFaible.length).toBeGreaterThan(0);
    expect(etatsFort).not.toEqual(etatsFaible);
    expect(Math.max(...etatsFaible.map((state) => state.intensity))).toBeLessThan(
      Math.max(...etatsFort.map((state) => state.intensity)),
    );
  });

  test("le blanc du groove reste une pointe brève sur le dernier temps", () => {
    const signature: DropSignature = {
      plateau: "pont",
      lyres: "convergence",
      barres: "rideau",
      blinders: "tous",
      strobes: "simple",
      hue: "accent",
      rank: 0,
      strength: 1,
    };
    let total = 0;
    let blancs = 0;
    let horsDernierTemps = 0;
    for (const seed of [1, 7, 11, 23]) {
      for (let barIndex = 0; barIndex < 8; barIndex += 1) {
        for (let beatInBar = 0; beatInBar < 4; beatInBar += 1) {
          const state = strobeFor(
            drop({
              t: 5,
              seed,
              beat: 0,
              beatAge: Infinity,
              high: 0.5,
              drop: 0,
              dropAge: 5,
              beatIndex: barIndex * 4 + beatInBar,
              barIndex,
              beatInBar,
              scene: scene({ role: "drop", reason: "drop", mood: "explosif", drop: signature }),
            }),
            settings({ flashes: 1.5 }),
          );
          if (!state.active) continue;
          total += 1;
          if (state.style !== "blanc") continue;
          blancs += 1;
          if (beatInBar !== 3) horsDernierTemps += 1;
        }
      }
    }
    expect(total).toBeGreaterThan(0);
    expect(blancs).toBeGreaterThan(0);
    expect(blancs / total).toBeLessThan(0.2);
    expect(horsDernierTemps).toBe(0);
  });

  test("un strobe latéral tient son côté sur une mesure et bascule au temps fort suivant", () => {
    const signature: DropSignature = {
      plateau: "pont",
      lyres: "convergence",
      barres: "rideau",
      blinders: "tous",
      strobes: "double",
      hue: "accent",
      rank: 0,
      strength: 1,
    };
    const sideAt = (
      barIndex: number | undefined,
      beatInBar: number,
      beatGap: number,
      beatIndex = (barIndex ?? 0) * 4 + beatInBar,
    ): number => {
      const frameDrop: FrameState = drop({
        t: 5 + beatGap * beatIndex,
        seed: 7,
        beat: 0,
        beatAge: Infinity,
        beatGap,
        beatGapAverage: beatGap,
        high: 0.5,
        drop: 1,
        dropAge: 0.05,
        beatIndex,
        barIndex,
        beatInBar,
        scene: scene({ role: "drop", reason: "drop", mood: "explosif", drop: signature }),
      });
      const state = strobeFor(frameDrop, settings({ flashes: 1.5 }), "troupe");
      expect(state.style).toBe("cotes");
      return state.side;
    };
    // Même mesure à 90, 120 et 180 BPM : le côté ne bouge pas dans la mesure.
    for (const beatGap of [60 / 90, 0.5, 60 / 180]) {
      const first = sideAt(0, 0, beatGap);
      expect([-1, 1]).toContain(first);
      for (const beatInBar of [1, 2, 3]) {
        expect(sideAt(0, beatInBar, beatGap)).toBe(first);
      }
      expect(sideAt(1, 0, beatGap)).toBe(-first);
      expect(sideAt(1, 3, beatGap)).toBe(-first);
    }
    // Sans barIndex explicite, la frontière de mesure se déduit des temps.
    expect(sideAt(undefined, 3, 0.5, 3)).toBe(-1);
    expect(sideAt(undefined, 0, 0.5, 4)).toBe(1);
  });

  test("le groove de drop ne tombe pas dans la fenêtre de repos", () => {
    const repos = (() => {
      for (let essai = 0; essai < 240; essai += 1) {
        const t = essai / TUNING.dmxRefreshHz;
        if (strobeRestWindow(t, 1, 0)) return t;
      }
      throw new Error("aucune fenêtre de repos trouvée");
    })();
    const sceneDrop = scene({ role: "drop", reason: "drop", mood: "explosif" });
    let actifs = 0;

    for (let beatIndex = 0; beatIndex < 8; beatIndex += 1) {
      const state = strobeFor(
        frame({
          t: repos,
          beat: 0,
          beatAge: Infinity,
          high: 0.5,
          drop: 0,
          dropAge: 5,
          beatIndex,
          beatInBar: beatIndex % 4,
          scene: sceneDrop,
          seed: 1,
        }),
        settings({ flashes: 1.5 }),
      );
      if (state.active) actifs += 1;
    }

    expect(actifs).toBeGreaterThan(0);
  });

  test("une montée du signal ne change pas la vitesse tenue du strobe", () => {
    const base = frame({
      build: 0.55,
      buildStrength: 0.5,
      scene: scene({ role: "montee", reason: "build" }),
      seed: 1,
    });
    const calme = strobeFor({ ...base, surge: 0 }, settings({ flashes: 1.5 }));
    const monte = strobeFor({ ...base, surge: 1 }, settings({ flashes: 1.5 }));

    expect(calme.active).toBe(true);
    expect(monte.frequencyHz).toBe(calme.frequencyHz);
    expect(monte.frequencyHz).toBe(heldStrobeFrequency({ ...base, surge: 1 }));
  });

  test("la fréquence logicielle tombe sur la table de la grille 40 Hz", () => {
    for (const demande of [4, 6, 9.7, 11, 14, 18, 25]) {
      const frequence = quantizeSoftwareFrequency(demande);
      const trames = TUNING.dmxRefreshHz / frequence;

      expect(frequence).toBeGreaterThan(0);
      expect(frequence).toBeLessThanOrEqual(TUNING.strobeSoftwareMaxHz);
      expect(Math.abs(trames - Math.round(trames))).toBeLessThan(1e-9);
    }

    expect(SOFTWARE_STROBE_SPEEDS.map((speed) => speed.framesPerCycle)).toEqual([5, 4, 3]);
    expect(quantizeSoftwareFrequency(8)).toBeCloseTo(TUNING.dmxRefreshHz / 5, 6);
    expect(quantizeSoftwareFrequency(10)).toBeCloseTo(TUNING.dmxRefreshHz / 4, 6);
    expect(quantizeSoftwareFrequency(14)).toBeCloseTo(TUNING.dmxRefreshHz / 3, 6);
    expect(quantizeSoftwareFrequency(0)).toBe(0);
  });

  test("le shutter reste stable autour d'une échéance non multiple de 25 ms", () => {
    const frequence = quantizeSoftwareFrequency(10);

    // Autour du tick 3 (75 ms), une arrivée à 73 ou 77 ms doit donner le même
    // état : la gigue de rendu ne fait plus basculer le shutter.
    expect(strobeGate(0.073, frequence)).toBe(strobeGate(0.077, frequence));
    expect(strobeGate(0.073, frequence)).toBe(strobeGate(0.075, frequence));
    // Le tick 1 (25 ms) est ouvert, le tick 2 (50 ms) est fermé.
    expect(strobeGate(0.025, frequence)).toBe(1);
    expect(strobeGate(0.05, frequence)).toBe(0);
  });

  test("un rendu à 20 Hz garde des salves stables malgré la gigue", () => {
    const frequence = quantizeSoftwareFrequency(12);
    const exact: number[] = [];
    const gigue: number[] = [];

    for (let index = 0; index < 80; index += 1) {
      const t = index * 0.05;
      const jitter = index % 2 === 0 ? -0.008 : 0.008;
      exact.push(strobeGate(t, frequence));
      gigue.push(strobeGate(t + jitter, frequence));
    }

    // Le motif échantillonné à 20 Hz est identique à celui de la grille exacte
    // et alterne bien ouvert/fermé au lieu de sauter irrégulièrement.
    expect(gigue).toEqual(exact);
    expect(new Set(exact)).toEqual(new Set([0, 1]));
  });

  test("deux fréquences tenues distinctes produisent deux vitesses et deux motifs", () => {
    // Les deux fréquences sortent du tirage tenu réel, pas de constantes posées
    // à la main : la plage 10 à 19,7 Hz doit atteindre deux vitesses de table.
    const frequencesParVitesse = new Map<number, number>();
    for (let seed = 1; seed <= 400 && frequencesParVitesse.size < 2; seed += 1) {
      const frequence = heldStrobeFrequency(drop({ seed }));
      const vitesse = softwareStrobeSpeed(frequence)?.frequencyHz ?? 0;
      if (vitesse > 0 && !frequencesParVitesse.has(vitesse)) {
        frequencesParVitesse.set(vitesse, frequence);
      }
    }

    expect(frequencesParVitesse.size).toBeGreaterThanOrEqual(2);
    const [lente, rapide] = [...frequencesParVitesse.values()];
    expect(lente).toBeDefined();
    expect(rapide).toBeDefined();
    expect(quantizeSoftwareFrequency(lente!)).not.toBeCloseTo(
      quantizeSoftwareFrequency(rapide!),
      3,
    );

    let difference = 0;
    for (let trame = 0; trame < TUNING.dmxRefreshHz; trame += 1) {
      const t = trame / TUNING.dmxRefreshHz;
      if (strobeGate(t, lente!) !== strobeGate(t, rapide!)) difference += 1;
    }
    expect(difference).toBeGreaterThan(0);
  });

  test("chaque vitesse ouvre le nombre de trames fixé par la table", () => {
    for (const speed of SOFTWARE_STROBE_SPEEDS) {
      let ouverts = 0;
      for (let trame = 0; trame < speed.framesPerCycle; trame += 1) {
        ouverts += strobeGate(trame / TUNING.dmxRefreshHz, speed.frequencyHz);
      }
      expect(ouverts).toBe(speed.openFrames);
      expect(speed.openFrames).toBeGreaterThan(0);
      expect(speed.openFrames).toBeLessThan(speed.framesPerCycle);

      let ouvertsParSeconde = 0;
      for (let trame = 0; trame < TUNING.dmxRefreshHz; trame += 1) {
        ouvertsParSeconde += strobeGate(trame / TUNING.dmxRefreshHz, speed.frequencyHz);
      }
      expect(ouvertsParSeconde).toBe(
        Math.round((TUNING.dmxRefreshHz / speed.framesPerCycle) * speed.openFrames),
      );
    }
  });

  test("le motif logiciel est périodique sur la durée d'un cycle", () => {
    for (const speed of SOFTWARE_STROBE_SPEEDS) {
      const periode = speed.framesPerCycle / TUNING.dmxRefreshHz;
      for (const t of [0, 0.0123, 0.037, 0.5, 1.234]) {
        const reference = strobeGate(t, speed.frequencyHz);
        expect(strobeGate(t + periode, speed.frequencyHz)).toBe(reference);
        expect(strobeGate(t + 2 * periode, speed.frequencyHz)).toBe(reference);
      }
    }
  });

  test("la voie logicielle suit le motif de table même avec un cue actif", () => {
    const etat = strobeFor(
      drop({ seed: 7, t: 0.3, cue: cue({ safety: { flash: 1, strobe: 1, white: true, motion: true } }) }),
      settings({ flashes: 1.5 }),
    );
    expect(etat.active).toBe(true);
    expect(etat.style).not.toBe("coupe");

    const frequence = quantizeSoftwareFrequency(etat.frequencyHz);
    expect(frequence).toBeGreaterThan(0);
    const periode = 1 / frequence;
    for (let trame = 0; trame < TUNING.dmxRefreshHz; trame += 1) {
      const t = trame / TUNING.dmxRefreshHz;
      const attendu = strobeGate(t, etat.frequencyHz);
      const suivant = strobeFor(
        drop({
          seed: 7,
          t: t + periode,
          cue: cue({ safety: { flash: 1, strobe: 1, white: true, motion: true } }),
        }),
        settings({ flashes: 1.5 }),
      );
      expect(suivant.gate).toBe(attendu);
    }
    expect(etat.gate).toBe(strobeGate(0.3, etat.frequencyHz));
  });

  test("le garde-fou impose des fenêtres de repos déterministes", () => {
    let repos = 0;
    let actifs = 0;

    for (let t = 0; t < 24; t += 0.05) {
      if (strobeRestWindow(t, 1, 0)) repos += 1;
      else actifs += 1;
    }

    expect(repos).toBeGreaterThan(0);
    expect(actifs).toBeGreaterThan(0);
    // Un garde-fou qui reposerait plus de la moitié du temps éteindrait le show.
    expect(repos).toBeLessThan(actifs);
    expect(strobeRestWindow(3.1, 1, 0)).toBe(strobeRestWindow(3.1, 1, 0));
  });

  test("le repos coupe une source continue mais jamais un drop", () => {
    let repos = 0;
    for (let t = 0; t < 12; t += 0.05) {
      if (strobeRestWindow(t, 1, 0)) {
        repos = t;
        break;
      }
    }

    expect(strobeRestWindow(repos, 1, 0)).toBe(true);

    const continu = frame({
      t: repos,
      chorus: 1,
      beat: 1,
      beatAge: 0,
      high: 0.95,
      dropAge: Infinity,
      beatIndex: 4,
      seed: 1,
    });
    expect(strobeFor(continu, settings({ flashes: 1.5 })).active).toBe(false);

    const impact = drop({ t: repos, seed: 1 });
    expect(strobeFor(impact, settings({ flashes: 1.5 })).active).toBe(true);
  });

  test("un repos planifié coupe le strobe ordinaire mais jamais un drop", () => {
    let repos = 0;
    for (let t = 0; t < 20; t += 0.05) {
      if (strobeRestWindow(t, 1, 0)) {
        repos = t;
        break;
      }
    }
    expect(strobeRestWindow(repos, 1, 0)).toBe(true);
    const continu = frame({
      t: repos,
      rest: 1,
      chorus: 1,
      beat: 1,
      beatAge: 0,
      high: 0.95,
      dropAge: Infinity,
      beatIndex: 4,
      seed: 1,
    });
    expect(strobeFor(continu, settings({ flashes: 1.5 })).active).toBe(false);
    const impact = drop({ t: repos, seed: 1, rest: 1 });
    expect(strobeFor(impact, settings({ flashes: 1.5 })).active).toBe(true);
  });

  test("la graine de soirée change le rythme du strobe de drop, pas sa palette", () => {
    const data: Analysis = {
      schema: 2,
      duration: 60,
      tempo: 120,
      beatCount: 120,
      beatPeriod: 0.5,
      beats: [],
      onsets: [],
      energy: [
        [0, 0.2],
        [60, 0.9],
      ],
      bass: [
        [0, 0.9],
        [60, 0.9],
      ],
      mid: [
        [0, 0.4],
        [60, 0.6],
      ],
      high: [
        [0, 0.2],
        [60, 0.8],
      ],
      sections: [
        { start: 0, end: 20, label: "calme", energy: 0.3 },
        { start: 20, end: 40, label: "montee", energy: 0.6 },
        { start: 40, end: 60, label: "intense", energy: 0.9 },
      ],
      builds: [{ start: 18, end: 22, strength: 0.8 }],
    };
    const first = buildShowPlan(data, false, 7, { eveningSeed: 11 });
    const again = buildShowPlan(data, false, 7, { eveningSeed: 11 });
    const second = buildShowPlan(data, false, 7, { eveningSeed: 29 });
    const reference = buildShowPlan(data, false, 7);
    expect(first.track).toEqual(second.track);
    expect(first.track).toEqual(reference.track);
    expect(first.scenes.map((scene) => scene.palette)).toEqual(
      reference.scenes.map((scene) => scene.palette),
    );
    expect(second.scenes.map((scene) => scene.palette)).toEqual(
      reference.scenes.map((scene) => scene.palette),
    );
    expect(first.motifSeed).toBeDefined();
    const etat = (seed: number) =>
      strobeFor(drop({ seed, beatIndex: 3 }), settings({ flashes: 1.5 }));
    const a = etat(first.motifSeed!);
    expect(etat(again.motifSeed!)).toEqual(a);
    const b = etat(second.motifSeed!);
    expect(a.active).toBe(true);
    expect(b.active).toBe(true);
    expect(b.frequencyHz).not.toBe(a.frequencyHz);
  });
});
