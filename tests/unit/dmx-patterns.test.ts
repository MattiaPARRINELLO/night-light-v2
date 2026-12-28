/**
 * Tests des motifs rythmiques planifiés (#272).
 *
 * La banque de motifs est indexée par graine et thème, la partition choisit le
 * motif de chaque mesure selon le cue, et les strobes, kicks et flashs suivent
 * ce plan sans perdre le calage sur les transitoires réels.
 */

import { describe, expect, test } from "bun:test";

import { doubleKickFor } from "../../src/core/dmx/kick";
import {
  MOTIF_BANK,
  RHYTHM_MOTIFS,
  cueFlashCap,
  cueRestDepth,
  cueStrobeCap,
  cueWhiteAllowed,
  motifForBar,
  motifHitsPerBar,
  motifStepActive,
  planRhythm,
  rhythmHitAt,
  rhythmThemeFor,
  type CueRhythm,
  type RhythmMotif,
} from "../../src/core/dmx/patterns";
import { strobeFor, strobeRestWindow } from "../../src/core/dmx/strobe";
import { TUNING } from "../../src/core/dmx/tuning";
import type { FrameState } from "../../src/core/families/types";
import type { RestWindow } from "../../src/core/rests";
import type { ScoreCue } from "../../src/core/score";
import type { Palette, Scene } from "../../src/core/show";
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

function rhythm(
  theme: CueRhythm["theme"],
  motifs: RhythmMotif[],
  startBar = 0,
): CueRhythm {
  return { theme, motifs, startBar };
}

function cue(overrides: Partial<ScoreCue> = {}): ScoreCue {
  return {
    index: 0,
    start: 0,
    end: 20,
    section: null,
    group: null,
    role: "couplet",
    mood: "pulse",
    reason: "cycle",
    intent: { energy: 0.8, contrast: 0.6, focus: "salle", color: "track" },
    colors: [{ start: 0, end: 20, role: "dominante" }],
    gestures: [],
    looks: [],
    safety: { flash: 1, strobe: 1, white: true, motion: true },
    rhythm: rhythm("couplet", ["kick", "kick", "kick", "kick"]),
    rests: [],
    sceneIndex: 0,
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
    beatIndex: 0,
    meterBeats: 4,
    barIndex: 0,
    beatInBar: 0,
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
    seed: 7,
    frame: 0,
    ...overrides,
  };
}

function settings(overrides: Partial<RenderSettings> = {}): RenderSettings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

function dropFrame(overrides: Partial<FrameState> = {}): FrameState {
  return frame({
    drop: 1,
    dropAge: 0,
    scene: scene({ role: "drop", reason: "drop", mood: "explosif" }),
    cue: cue({ role: "drop", reason: "drop", mood: "explosif", rhythm: rhythm("drop", ["kick"]) }),
    ...overrides,
  });
}

function restWindow(start: number, end: number): RestWindow {
  return { start, end, bars: 1, depth: 0.8, source: "creux" };
}

describe("banque de motifs rythmiques", () => {
  test("les quatre motifs existent et frappent sur les bons pas", () => {
    for (const motif of RHYTHM_MOTIFS) {
      expect(Object.values(MOTIF_BANK).some((bank) => bank.includes(motif))).toBe(true);
    }
    expect(motifHitsPerBar("kick")).toBe(4);
    expect(motifHitsPerBar("contretemps")).toBe(4);
    expect(motifHitsPerBar("croches")).toBe(8);
    expect(motifHitsPerBar("silence")).toBe(0);
    expect(motifHitsPerBar("kick", 3)).toBe(3);
    expect(motifHitsPerBar("croches", 3)).toBe(6);

    expect(motifStepActive("kick", 0)).toBe(true);
    expect(motifStepActive("kick", 1)).toBe(false);
    expect(motifStepActive("contretemps", 1)).toBe(true);
    expect(motifStepActive("contretemps", 0)).toBe(false);
    expect(motifStepActive("croches", 5)).toBe(true);
    expect(motifStepActive("silence", 0)).toBe(false);
  });

  test("le plan de motifs est déterministe, indexé par graine et thème", () => {
    const first = planRhythm("drop", 7, 1, 16);
    const second = planRhythm("drop", 7, 1, 16);
    expect(second).toEqual(first);
    expect(first).toHaveLength(16);

    const variants = new Set<string>();
    for (let seed = 1; seed <= 30; seed += 1) {
      variants.add(planRhythm("drop", seed, 1, TUNING.rhythmCycleBars).join(","));
    }
    expect(variants.size).toBeGreaterThan(1);

    for (let index = TUNING.rhythmCycleBars; index < first.length; index += 1) {
      expect(first[index]).toBe(first[index % TUNING.rhythmCycleBars]);
    }
    expect(planRhythm("repos", 7, 1, 8).every((motif) => motif === "silence")).toBe(true);
  });

  test("une montée accélère : les dernières mesures frappent plus que les premières", () => {
    let early = 0;
    let late = 0;
    for (let seed = 1; seed <= 20; seed += 1) {
      const motifs = planRhythm("montee", seed, 2, 24);
      for (const motif of motifs.slice(0, 6)) early += motifHitsPerBar(motif);
      for (const motif of motifs.slice(-6)) late += motifHitsPerBar(motif);
    }
    expect(late).toBeGreaterThan(early);
  });

  test("le thème d'un cue suit son rôle, sa raison et son humeur", () => {
    expect(rhythmThemeFor({ role: "drop", reason: "drop", mood: "explosif" })).toBe("drop");
    expect(rhythmThemeFor({ role: "montee", reason: "build", mood: "pulse" })).toBe("montee");
    expect(rhythmThemeFor({ role: "refrain", reason: "section", mood: "pulse" })).toBe("refrain");
    expect(rhythmThemeFor({ role: "couplet", reason: "cycle", mood: "calme" })).toBe("repos");
    expect(rhythmThemeFor({ role: "couplet", reason: "cycle", mood: "pulse" })).toBe("couplet");
  });

  test("le motif d'une mesure locale se lit dans la partition", () => {
    const plan = rhythm("drop", ["kick", "contretemps"], 3);
    expect(motifForBar(plan, 0)).toBe("kick");
    expect(motifForBar(plan, 1)).toBe("contretemps");
    expect(motifForBar(plan, 2)).toBe("kick");
  });
});

describe("stration rythmique des cues", () => {
  test("rhythmHitAt suit la mesure, le temps et la phase", () => {
    const planCue = cue({
      rhythm: rhythm("drop", ["kick", "contretemps"], 2),
    });
    const base = frame({ cue: planCue, barIndex: 2, beatInBar: 1, beatPhase: 0 });
    const kick = rhythmHitAt(base);
    expect(kick?.motif).toBe("kick");
    expect(kick?.active).toBe(true);
    expect(rhythmHitAt({ ...base, beatPhase: 0.75 })?.active).toBe(false);

    const offbeat = frame({ cue: planCue, barIndex: 3, beatInBar: 1, beatPhase: 0.75 });
    const contretemps = rhythmHitAt(offbeat);
    expect(contretemps?.motif).toBe("contretemps");
    expect(contretemps?.active).toBe(true);
    expect(rhythmHitAt({ ...offbeat, beatPhase: 0 })?.active).toBe(false);
  });

  test("le groove de drop suit les pas actifs du motif de la partition", () => {
    const sceneDrop = scene({ role: "drop", reason: "drop", mood: "explosif" });
    const base = dropFrame({
      t: 5,
      beat: 0,
      beatAge: Infinity,
      high: 0.5,
      drop: 0,
      dropAge: 5,
      scene: sceneDrop,
      beatInBar: 0,
      barIndex: 0,
    });
    const kick = dropFrame({
      ...base,
      cue: cue({
        role: "drop",
        reason: "drop",
        mood: "explosif",
        rhythm: rhythm("drop", ["kick"]),
      }),
    });
    const contretemps = dropFrame({
      ...base,
      cue: cue({
        role: "drop",
        reason: "drop",
        mood: "explosif",
        rhythm: rhythm("drop", ["contretemps"]),
      }),
    });

    const kickOn = strobeFor(kick, settings({ flashes: 1.5 }));
    const kickOff = strobeFor({ ...kick, beatPhase: 0.75 }, settings({ flashes: 1.5 }));
    expect(kickOn.active).toBe(true);
    // Le motif kick frappe sur le temps : la phase 0.75 est un pas inactif et
    // ne doit pas produire de salve décalée.
    expect(kickOff.active).toBe(false);
    expect(strobeFor(kick, settings({ flashes: 1.5 }))).toEqual(kickOn);

    const offbeatOn = strobeFor({ ...contretemps, beatPhase: 0.75 }, settings({ flashes: 1.5 }));
    const offbeatOff = strobeFor(contretemps, settings({ flashes: 1.5 }));
    expect(offbeatOn.active).toBe(true);
    expect(offbeatOff.active).toBe(false);

    // La première mesure reste sans coupure, même sur un pas inactif du motif.
    for (let step = 0; step < 16; step += 1) {
      const dropAge = 0.3 + step * 0.05;
      const beatInBar = Math.floor(dropAge / 0.5) % 4;
      const beatPhase = (dropAge / 0.5) % 1;
      const state = strobeFor(
        { ...kick, dropAge, beatInBar, beatPhase },
        settings({ flashes: 1.5 }),
      );
      expect(state.active).toBe(true);
    }

    const silence = dropFrame({
      ...base,
      cue: cue({
        role: "drop",
        reason: "drop",
        mood: "explosif",
        rhythm: rhythm("drop", ["silence"]),
      }),
    });
    expect(strobeFor(silence, settings({ flashes: 1.5 })).active).toBe(false);
  });

  test("un drop long contient une mesure de repos entière tirée par la graine", () => {
    for (const seed of [1, 7, 11, 23, 42]) {
      const planCue = cue({
        role: "drop",
        reason: "drop",
        mood: "explosif",
        rhythm: rhythm("drop", ["croches"]),
      });
      const statesByBar: boolean[][] = [];
      for (let bar = 0; bar < 12; bar += 1) {
        const actives: boolean[] = [];
        for (let beatInBar = 0; beatInBar < 4; beatInBar += 1) {
          for (const beatPhase of [0, 0.75]) {
            const dropAge = bar * 2 + beatInBar * 0.5 + beatPhase * 0.5;
            const state = strobeFor(
              dropFrame({
                t: dropAge + 1,
                seed,
                beat: 0,
                beatAge: Infinity,
                high: 0.5,
                drop: 0,
                dropAge,
                scene: scene({ role: "drop", reason: "drop", mood: "explosif" }),
                barIndex: bar,
                beatInBar,
                beatPhase,
                cue: planCue,
              }),
              settings({ flashes: 1.5 }),
            );
            actives.push(state.active);
          }
        }
        statesByBar.push(actives);
      }
      // La première mesure du drop reste pleine, sans repos ni coupure.
      expect(statesByBar[0]!.every(Boolean)).toBe(true);
      // Au moins une mesure entière plus loin est une respiration complète.
      const restBars = statesByBar
        .slice(TUNING.dropGrooveRestStartBars)
        .filter((actives) => actives.every((active) => !active));
      expect(restBars.length).toBeGreaterThanOrEqual(1);
    }
  });

  test("une montée planifiée ne claque que sur les pas de son motif", () => {
    const montee = scene({ role: "montee", reason: "build", mood: "pulse" });
    const base = frame({
      t: 5,
      beat: 0,
      beatAge: Infinity,
      high: 0.5,
      build: 0.8,
      buildStrength: 0.5,
      scene: montee,
      beatInBar: 0,
      barIndex: 0,
      cue: cue({
        role: "montee",
        reason: "build",
        mood: "pulse",
        rhythm: rhythm("montee", ["kick"]),
      }),
    });
    expect(strobeFor(base, settings({ flashes: 1.5 })).active).toBe(true);
    expect(
      strobeFor({ ...base, beatPhase: 0.75 }, settings({ flashes: 1.5 })).active,
    ).toBe(false);
  });

  test("l'attaque réelle de hat cale l'instant, pas la décision du motif", () => {
    const planCue = cue({
      rhythm: rhythm("drop", ["croches"]),
    });
    const base = frame({
      t: 5,
      beat: 0,
      beatAge: Infinity,
      high: 0.95,
      beatInBar: 1,
      beatPhase: 0.75,
      cue: planCue,
    });
    expect(strobeFor({ ...base, hat: 1, hatAge: 0 }, settings({ flashes: 1.5 })).active).toBe(
      true,
    );
    // Le motif est actif, mais aucune attaque réelle n'a eu lieu.
    expect(strobeFor({ ...base, hat: 0, hatAge: 0 }, settings({ flashes: 1.5 })).active).toBe(
      false,
    );
    expect(
      strobeFor(
        { ...base, hat: 1, hatAge: TUNING.hatStrobeWindowSec + 0.05 },
        settings({ flashes: 1.5 }),
      ).active,
    ).toBe(false);
  });

  test("le kick doublé respecte le motif du cue", () => {
    const base = frame({
      beatIndex: 20,
      beatInBar: 0,
      beatPhase: 0,
      beatAge: 0,
      beatGap: 0.25,
      beatGapAverage: 0.5,
    });
    const active = doubleKickFor({
      ...base,
      cue: cue({ rhythm: rhythm("drop", ["kick"]) }),
    });
    const silence = doubleKickFor({
      ...base,
      cue: cue({ rhythm: rhythm("repos", ["silence"]) }),
    });
    const offbeat = doubleKickFor({
      ...base,
      beatPhase: 0.75,
      cue: cue({ rhythm: rhythm("drop", ["kick"]) }),
    });
    expect(active.active).toBe(true);
    expect(silence.active).toBe(false);
    expect(offbeat.active).toBe(false);
  });
});

describe("garde-fous de partition", () => {
  test("une fenêtre de repos du cue coupe les sources continues, jamais un drop", () => {
    const rest = restWindow(10, 12);
    const planCue = cue({
      start: 8,
      end: 14,
      rests: [rest],
      rhythm: rhythm("refrain", ["croches"]),
    });
    const continu = frame({
      t: 10.5,
      chorus: 1,
      beat: 1,
      beatAge: 0,
      high: 0.95,
      beatInBar: 1,
      beatIndex: 4,
      cue: planCue,
    });
    expect(cueRestDepth(continu)).toBeGreaterThan(0.7);
    expect(strobeFor(continu, settings({ flashes: 1.5 })).active).toBe(false);

    const impact = dropFrame({
      t: 10.5,
      rest: 0,
      withdrawal: 0,
      cue: cue({
        start: 8,
        end: 14,
        role: "drop",
        reason: "drop",
        mood: "explosif",
        rests: [rest],
        rhythm: rhythm("drop", ["kick"]),
      }),
    });
    expect(strobeFor(impact, settings({ flashes: 1.5 })).active).toBe(true);
  });


  test("un couplet garde son motif et son strobe de base", () => {
    const planCue = cue({
      role: "couplet",
      mood: "pulse",
      reason: "cycle",
      safety: { flash: 0.65, strobe: 0.5, white: false, motion: true },
      rhythm: rhythm("couplet", ["kick"]),
    });
    let t = 0;
    for (let essai = 0; essai < 240; essai += 1) {
      const candidat = essai / TUNING.dmxRefreshHz;
      if (!strobeRestWindow(candidat, 7, 0)) {
        t = candidat;
        break;
      }
    }
    expect(strobeRestWindow(t, 7, 0)).toBe(false);
    const base = frame({
      t,
      seed: 7,
      beat: 1,
      beatAge: 0,
      high: 0.2,
      beatInBar: 0,
      barIndex: 0,
      beatPhase: 0,
      cue: planCue,
    });
    expect(strobeFor(base, settings({ flashes: 1.5 })).active).toBe(true);
    expect(
      strobeFor({ ...base, beatPhase: 0.75 }, settings({ flashes: 1.5 })).active,
    ).toBe(false);
  });

  test("le garde-fou périodique coupe aussi une frame avec partition", () => {
    const planCue = cue({
      role: "refrain",
      mood: "explosif",
      safety: { flash: 1, strobe: 1, white: true, motion: true },
      rhythm: rhythm("refrain", ["croches"]),
    });
    let t = 0;
    for (let essai = 0; essai < 240; essai += 1) {
      const candidat = essai / TUNING.dmxRefreshHz;
      if (strobeRestWindow(candidat, 7, 0)) {
        t = candidat;
        break;
      }
    }
    expect(strobeRestWindow(t, 7, 0)).toBe(true);
    const continu = frame({
      t,
      seed: 7,
      chorus: 1,
      beat: 1,
      beatAge: 0,
      high: 0.95,
      beatInBar: 1,
      beatPhase: 0.75,
      barIndex: 0,
      cue: planCue,
    });
    expect(strobeFor(continu, settings({ flashes: 1.5 })).active).toBe(false);

    const impact = dropFrame({ t, seed: 7, rest: 0, withdrawal: 0 });
    expect(strobeFor(impact, settings({ flashes: 1.5 })).active).toBe(true);
  });

  test("le mode réduit, le budget nul et le plafond de strobe restent prioritaires", () => {
    const impact = dropFrame();
    expect(strobeFor(impact, settings({ reduced: true })).active).toBe(false);
    expect(strobeFor(impact, settings({ flashes: 0 })).active).toBe(false);

    const noStrobe = dropFrame({
      cue: cue({
        role: "drop",
        reason: "drop",
        mood: "explosif",
        safety: { flash: 0, strobe: 0, white: false, motion: false },
        rhythm: rhythm("drop", ["kick"]),
      }),
    });
    expect(strobeFor(noStrobe, settings({ flashes: 1.5 })).active).toBe(false);

    const half = dropFrame({
      cue: cue({
        role: "drop",
        reason: "drop",
        mood: "explosif",
        safety: { flash: 1, strobe: 0.5, white: true, motion: true },
        rhythm: rhythm("drop", ["kick"]),
      }),
    });
    const full = strobeFor(impact, settings({ flashes: 1.5 }));
    const capped = strobeFor(half, settings({ flashes: 1.5 }));
    expect(capped.active).toBe(true);
    expect(capped.intensity).toBeLessThan(full.intensity);
    expect(capped.intensity).toBeCloseTo(full.intensity * 0.5, 5);
  });

  test("le blanc du cue est respecté et le blackout du style coupe reste franc", () => {
    const whiteSeed = (() => {
      for (let seed = 1; seed <= 80; seed += 1) {
        const state = strobeFor(dropFrame({ seed }), settings({ flashes: 1.5 }));
        if (state.style === "blanc") return seed;
      }
      return null;
    })();
    expect(whiteSeed).not.toBeNull();
    if (whiteSeed === null) return;
    const colored = strobeFor(
      dropFrame({
        seed: whiteSeed,
        cue: cue({
          role: "drop",
          reason: "drop",
          mood: "explosif",
          safety: { flash: 1, strobe: 1, white: false, motion: true },
          rhythm: rhythm("drop", ["kick"]),
        }),
      }),
      settings({ flashes: 1.5 }),
    );
    expect(colored.style).toBe("couleur");

    const coupe = (() => {
      for (let seed = 1; seed <= 80; seed += 1) {
        const state = strobeFor(
          dropFrame({ seed, dropAge: 0.05 }),
          settings({ flashes: 1.5 }),
        );
        if (state.style === "coupe") return state;
      }
      return null;
    })();
    expect(coupe).not.toBeNull();
    if (coupe === null) return;
    expect(coupe.blackout).toBe(true);
    expect(coupe.gate).toBe(0);
  });

  test("les plafonds et autorisations du cue se lisent directement", () => {
    const planCue = cue({
      safety: { flash: 0.25, strobe: 0.5, white: false, motion: false },
      rests: [restWindow(10, 12)],
    });
    const state = frame({ t: 10.5, cue: planCue });
    expect(cueFlashCap(state)).toBe(0.25);
    expect(cueStrobeCap(state)).toBe(0.5);
    expect(cueWhiteAllowed(state)).toBe(false);
    expect(cueRestDepth(state)).toBeCloseTo(0.8, 6);
    expect(cueFlashCap(frame())).toBe(1);
    expect(cueStrobeCap(frame())).toBe(1);
    expect(cueWhiteAllowed(frame())).toBe(true);
  });
});
