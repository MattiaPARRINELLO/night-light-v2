import { describe, expect, test } from "bun:test";

import {
  buildShowPlan,
  DYNAMIC_FAMILIES,
  familyBranchFor,
  resolveShowProfile,
} from "../../src/core/show";
import { dynamicStrobeAlpha, dynamicStrobeDivisions, flashAdmitted, concertRoomPulse, concertFlashBurst } from "../../src/core/render";
import { forceGrosBlinders } from "../../src/core/families/concert-rig";
import { dansGroupeFlash, flashGroupeLyres } from "../../src/core/families";
import { motifBordure } from "../../src/core/families/bordure";
import type { FrameState } from "../../src/core/families";
import { TrackView } from "../../src/core/view";
import type { Analysis, RenderSettings } from "../../src/types";
import type { ScoreCue } from "../../src/core/score";

function points(value: number): [number, number][] {
  return [
    [0, value],
    [60, value],
  ];
}

/** Analyse énergique mais claire : le profil concert doit pouvoir la prendre. */
function energeticAnalysis(): Analysis {
  return {
    schema: 2,
    duration: 60,
    tempo: 128,
    beatCount: 128,
    beatPeriod: 60 / 128,
    beats: Array.from({ length: 129 }, (_, index) => index * (60 / 128)),
    onsets: Array.from({ length: 90 }, (_, index) => index * 0.66),
    energy: points(0.8),
    bass: points(0.75),
    mid: points(0.6),
    high: points(0.55),
    sections: [{ start: 0, end: 60, label: "intense", energy: 0.85 }],
    builds: [],
  };
}

describe("profil concert dynamique", () => {
  test("le réglage dynamic force le profil concert", () => {
    expect(resolveShowProfile(energeticAnalysis(), "dynamic")).toBe("dynamic");
  });

  test("la branche concert est prioritaire, même sur une scène calme", () => {
    const caractere = { energy: 0.2, density: 1, brightness: 0.1 };
    expect(familyBranchFor(caractere, false, "couplet", false, true, false, true)).toBe("concert");
  });

  test("le plan concert reste dans le réservoir de concert", () => {
    const plan = buildShowPlan(energeticAnalysis(), false, 7, { hard: "dynamic" });
    expect(plan.profile).toBe("dynamic");
    expect(plan.scenes.length).toBeGreaterThan(0);
    for (const scene of plan.scenes) {
      expect(DYNAMIC_FAMILIES).toContain(scene.family);
    }
  });

  test("deux scènes voisines changent de couleur", () => {
    const plan = buildShowPlan(energeticAnalysis(), false, 7, { hard: "dynamic" });
    const hues = plan.scenes.map((scene) => scene.palette.hue);
    expect(new Set(hues).size).toBeGreaterThan(1);
    for (let index = 1; index < hues.length; index += 1) {
      expect(hues[index]).not.toBe(hues[index - 1]);
    }
  });

  test("le strobe concert est réservé aux vrais impacts", () => {
    const settings = { intensity: 1, flashes: 0.9, reduced: false, hard: "dynamic" } as RenderSettings;
    const frame = (overrides: Partial<FrameState> = {}) =>
      ({
        dynamic: true,
        reduced: false,
        energy: 0.95,
        beat: 1,
        bass: 0.9,
        beatPhase: 0,
        beatIndex: 0,
        t: 0,
        ...overrides,
      }) as unknown as FrameState;
    const divisions = dynamicStrobeDivisions(frame(), 0.8);
    expect(divisions).toBeGreaterThanOrEqual(2);
    expect(divisions).toBeLessThanOrEqual(4);
    // Il faut un impact franc et un passage fort.
    expect(dynamicStrobeAlpha(frame(), settings, 0.8)).toBeGreaterThan(0);
    expect(
      dynamicStrobeAlpha(
        frame({ scene: { index: 0, role: "intro", start: 0, end: 120 } as unknown as FrameState["scene"] }),
        settings,
        0.8,
      ),
    ).toBe(0);
    expect(dynamicStrobeAlpha(frame(), settings, 0.2)).toBe(0);
    expect(dynamicStrobeAlpha(frame({ energy: 0.5 }), settings, 0.8)).toBe(0);
    expect(dynamicStrobeAlpha(frame({ dynamic: false }), settings, 0.8)).toBe(0);
    expect(dynamicStrobeAlpha(frame({ reduced: true }), settings, 0.8)).toBe(0);
    expect(
      dynamicStrobeAlpha(frame(), { ...settings, flashes: 0 } as RenderSettings, 0.8),
    ).toBe(0);
  });

  test("la salle pulse sur le temps fort, même hors impact", () => {
    const settings = { intensity: 1, flashes: 0.9, reduced: false, hard: "dynamic" } as RenderSettings;
    const frame = (overrides: Partial<FrameState> = {}) =>
      ({
        dynamic: true,
        reduced: false,
        energy: 0.6,
        beat: 0.05,
        bass: 0.6,
        beatAge: 0.02,
        beatIndex: 0,
        scene: { role: "couplet" },
        ...overrides,
      }) as unknown as FrameState;
    // La frappe du temps fort suffit : l'enveloppe `beat` du couplet est trop
    // faible pour porter une nappe de salle à elle seule.
    expect(concertRoomPulse(frame(), settings)).toBeGreaterThan(0.1);
    expect(concertRoomPulse(frame({ beatAge: 2, beat: 0 }), settings)).toBe(0);
    expect(concertRoomPulse(frame({ dynamic: false }), settings)).toBe(0);
    expect(concertRoomPulse(frame({ reduced: true }), settings)).toBe(0);
    expect(concertRoomPulse(frame(), { ...settings, flashes: 0 } as RenderSettings)).toBe(0);
    // Le premier temps de la mesure pèse plus que les suivants.
    const premier = concertRoomPulse(frame({ beatIndex: 0 }), settings);
    const troisieme = concertRoomPulse(frame({ beatIndex: 2 }), settings);
    expect(premier).toBeGreaterThan(troisieme);
  });

  test("le concert ajoute des séries de un ou deux flashs, jamais un strobe", () => {
    const settings = { intensity: 1, flashes: 0.9, reduced: false, hard: "dynamic" } as RenderSettings;
    const frame = (beat: number, overrides: Partial<FrameState> = {}) =>
      ({
        dynamic: true,
        reduced: false,
        energy: 0.9,
        bass: 0.8,
        beat: 0.6,
        beatAge: 0.02,
        beatIndex: beat,
        beatPhase: 0.05,
        seed: 7,
        palette: { name: "test", hue: 190, accent: 40, spread: 40, saturation: 1, lightness: 0.6 },
        scene: { index: 0, role: "couplet", start: 0, end: 120 },
        ...overrides,
      }) as unknown as FrameState;
    // Le geste est réservé au concert, au mode non réduit et au budget de flashs.
    expect(concertFlashBurst(frame(0, { dynamic: false }), settings).alpha).toBe(0);
    expect(concertFlashBurst(frame(0, { reduced: true }), settings).alpha).toBe(0);
    expect(
      concertFlashBurst(frame(0), { ...settings, flashes: 0 } as RenderSettings).alpha,
    ).toBe(0);

    // Sur 128 temps, les séries ne dépassent jamais deux temps d'affilée.
    let run = 0;
    let maxRun = 0;
    let count = 0;
    const couleurs = new Set<string>();
    for (let beat = 0; beat < 128; beat += 1) {
      const burst = concertFlashBurst(frame(beat), settings);
      if (burst.alpha > 0) {
        run += 1;
        maxRun = Math.max(maxRun, run);
        count += 1;
        if (burst.hue === null) couleurs.add("blanc");
        else if (burst.hue === 190) couleurs.add("principale");
        else if (burst.hue === 40) couleurs.add("accent");
        else couleurs.add("hors palette");
      } else {
        run = 0;
      }
    }
    expect(count).toBeGreaterThan(0);
    expect(maxRun).toBeLessThanOrEqual(2);
    // Blanc et couleurs servent tous les deux, sans jamais sortir de la palette.
    expect(couleurs.has("blanc")).toBe(true);
    expect(couleurs.size).toBeGreaterThan(1);
    expect(couleurs.has("hors palette")).toBe(false);
  });

  test("les flashs locaux n'allument qu'un groupe de lyres", () => {
    const frame = (beat: number, overrides: Partial<FrameState> = {}) =>
      ({
        dynamic: true,
        reduced: false,
        energy: 0.9,
        bass: 0.8,
        beat: 0.6,
        beatAge: 0.02,
        beatIndex: beat,
        beatPhase: 0.05,
        seed: 7,
        flashes: 0.9,
        palette: { name: "test", hue: 190, accent: 40, spread: 40, saturation: 1, lightness: 0.6 },
        scene: { index: 0, role: "couplet", start: 0, end: 120 },
        ...overrides,
      }) as unknown as FrameState;
    const settings = { intensity: 1, flashes: 0.9, reduced: false, hard: "dynamic" } as RenderSettings;

    // Le groupe est bien une partition des têtes.
    expect(dansGroupeFlash("gauche", 0)).toBe(true);
    expect(dansGroupeFlash("gauche", 7)).toBe(false);
    expect(dansGroupeFlash("droite", 7)).toBe(true);
    expect(dansGroupeFlash("pairs", 2)).toBe(true);
    expect(dansGroupeFlash("impairs", 2)).toBe(false);

    expect(flashGroupeLyres(frame(2, { dynamic: false })).alpha).toBe(0);
    expect(flashGroupeLyres(frame(2, { reduced: true })).alpha).toBe(0);
    expect(flashGroupeLyres(frame(2, { flashes: 0 })).alpha).toBe(0);
    expect(
      flashGroupeLyres(
        frame(2, {
          scene: { index: 0, role: "intro", start: 0, end: 120 } as unknown as FrameState["scene"],
        }),
      ).alpha,
    ).toBe(0);

    let run = 0;
    let maxRun = 0;
    let count = 0;
    const groupes = new Set<string>();
    for (let beat = 0; beat < 128; beat += 1) {
      const courant = frame(beat);
      const groupesActifs = flashGroupeLyres(courant);
      if (groupesActifs.alpha > 0) {
        run += 1;
        maxRun = Math.max(maxRun, run);
        count += 1;
        groupes.add(groupesActifs.groupe);
        // Un flash local ne part jamais en même temps qu'un flash plein écran.
        expect(concertFlashBurst(courant, settings).alpha).toBe(0);
      } else {
        run = 0;
      }
    }
    expect(count).toBeGreaterThan(0);
    expect(maxRun).toBeLessThanOrEqual(2);
    expect(groupes.size).toBeGreaterThan(1);
  });

  test("la signature du drop choisit le motif de strobe", () => {
    const settings = { intensity: 1, flashes: 0.9, reduced: false, hard: "dynamic" } as RenderSettings;
    const frame = (strobes: string, beatIndex = 0) =>
      ({
        dynamic: true,
        reduced: false,
        energy: 0.95,
        beat: 1,
        bass: 0.9,
        beatPhase: 0,
        beatIndex,
        t: 0,
        scene: { drop: { strobes } },
      }) as unknown as FrameState;
    const divisions = (strobes: string, beatIndex = 0) =>
      dynamicStrobeDivisions(frame(strobes, beatIndex), 0.8);

    expect(divisions("aucun")).toBe(0);
    expect(divisions("simple")).toBe(2);
    expect(divisions("double")).toBe(4);
    // La cascade change de cadence d'un temps à l'autre au lieu de répéter.
    expect(new Set([0, 1, 2, 3].map((beat) => divisions("cascade", beat))).size).toBeGreaterThan(1);
    expect(dynamicStrobeAlpha(frame("aucun"), settings, 0.8)).toBe(0);
    expect(dynamicStrobeAlpha(frame("simple"), settings, 0.8)).toBeGreaterThan(0);
  });

  test("le profil concert admet les temps forts des passages énergiques", () => {
    const view = new TrackView(energeticAnalysis());
    let admitted = 0;
    for (let time = 0; time < 20; time += 0.05) {
      if (flashAdmitted(view, time, false, true)) admitted += 1;
    }
    expect(admitted).toBeGreaterThan(0);
  });

  test("les gros blinders ne claquent que sur un impact récent", () => {
    const frame = (overrides: Partial<FrameState> = {}) =>
      ({
        dynamic: true,
        reduced: false,
        dropAge: Infinity,
        energy: 0.9,
        ...overrides,
      }) as unknown as FrameState;
    expect(forceGrosBlinders(frame({ dropAge: 0.05 }), 1)).toBeGreaterThan(0.5);
    expect(forceGrosBlinders(frame({ dropAge: 0.3 }), 1)).toBeGreaterThan(0);
    expect(forceGrosBlinders(frame({ dropAge: 1 }), 1)).toBe(0);
    expect(forceGrosBlinders(frame(), 1)).toBe(0);
    expect(forceGrosBlinders(frame({ dropAge: 0.05, reduced: true }), 1)).toBe(0);
    expect(forceGrosBlinders(frame({ dropAge: 0.05 }), 0)).toBe(0);
  });

  test("la bordure LED strobe souvent en concert, sans être permanente", () => {
    const view = new TrackView(energeticAnalysis());
    const frame = (seed: number, role: string) =>
      ({
        dynamic: true,
        hard: false,
        reduced: false,
        energy: 0.8,
        beat: 1,
        bass: 0.8,
        beatIndex: 0,
        beatPhase: 0,
        seed,
        buildStrength: 0,
        scene: { role, index: 0 },
      }) as unknown as FrameState;
    const rate = (role: string, dynamic: boolean): number => {
      let strobes = 0;
      for (let seed = 0; seed < 200; seed += 1) {
        const current = frame(seed, role);
        if (motifBordure(dynamic ? current : { ...current, dynamic: false }, view) === "strobe") {
          strobes += 1;
        }
      }
      return strobes / 200;
    };
    const dropRate = rate("drop", true);
    expect(dropRate).toBeGreaterThan(0.03);
    expect(dropRate).toBeLessThan(0.15);
    expect(rate("refrain", true)).toBeGreaterThan(0.01);
    expect(rate("couplet", true)).toBeGreaterThan(0.01);
    // Le standard ne strobe pas sur ces blocs : le concert en ajoute vraiment.
    expect(rate("drop", false)).toBe(0);
    expect(rate("couplet", false)).toBe(0);
  });
});

describe("flashs concert planifiés par cue (#272)", () => {
  function frame(overrides: Partial<FrameState>): FrameState {
    return {
      t: 10,
      width: 100,
      height: 100,
      dpr: 1,
      energy: 0.9,
      beat: 1,
      beatIndex: 4,
      beatInBar: 0,
      barIndex: 0,
      beatPhase: 0,
      beatAge: 0,
      dropAge: Infinity,
      drop: 0,
      reduced: false,
      dynamic: true,
      seed: 7,
      palette: { name: "test", hue: 190, accent: 40, spread: 40, saturation: 1, lightness: 0.6 },
      scene: { index: 0, role: "couplet", start: 0, end: 120 },
      ...overrides,
    } as unknown as FrameState;
  }

  function cue(white: boolean, motif: "kick" | "silence"): ScoreCue {
    return {
      index: 0,
      start: 0,
      end: 120,
      section: null,
      group: null,
      role: "couplet",
      mood: "pulse",
      reason: "cycle",
      intent: { energy: 0.9, contrast: 0.6, focus: "salle", color: "track" },
      colors: [{ start: 0, end: 120, role: "dominante" }],
      gestures: [],
      looks: [],
      safety: { flash: 1, strobe: 0.5, white, motion: true },
      rhythm: { theme: "couplet", motifs: [motif], startBar: 0 },
      rests: [],
      sceneIndex: 0,
    };
  }

  test("le motif du cue décide de la série et le blanc suit safety.white", () => {
    const settings = { intensity: 1, flashes: 0.9, reduced: false, hard: "dynamic" } as RenderSettings;
    const actif = frame({ cue: cue(true, "kick") });
    const silencieux = frame({ cue: cue(true, "silence") });
    const blancInterdit = frame({ cue: cue(false, "kick") });

    expect(concertFlashBurst(silencieux, settings).alpha).toBe(0);
    expect(concertFlashBurst(actif, settings).alpha).toBeGreaterThan(0);
    let vus = 0;
    for (let bar = 0; bar < 12; bar += 1) {
      const burst = concertFlashBurst(
        frame({ cue: cue(false, "kick"), barIndex: bar }),
        settings,
      );
      if (burst.alpha <= 0) continue;
      vus += 1;
      expect(burst.hue).not.toBeNull();
    }
    expect(vus).toBeGreaterThan(0);
    expect(concertFlashBurst(blancInterdit, settings).hue).not.toBeNull();
  });
});
