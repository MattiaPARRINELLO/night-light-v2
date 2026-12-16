/**
 * Tests de la chorégraphie de drop du monolight.
 *
 * Une salle à un seul appareil doit raconter un drop en trois temps lisibles :
 * noir bref, éclat blanc, puis retour sur la teinte d'accent portée par le
 * strobe. Ces tests vérifient l'ordre des phases et ce que chaque phase écrit
 * réellement sur un wash fixe seul.
 */

import { describe, expect, test } from "bun:test";

import { direct } from "../../src/core/dmx/director";
import { dropChoreography, dropProfileFor } from "../../src/core/dmx/drop";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { strobeFor } from "../../src/core/dmx/strobe";
import { TUNING } from "../../src/core/dmx/tuning";
import type { ChannelSlot, Fixture, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import type { DropSignature, Palette } from "../../src/core/show";
import { DEFAULT_SETTINGS, type RenderSettings } from "../../src/types";

function palette(): Palette {
  return { name: "test", hue: 200, accent: 20, spread: 40, saturation: 0.8, lightness: 0.6 };
}

function frame(overrides: Partial<FrameState> = {}): FrameState {
  return {
    t: 10,
    width: 100,
    height: 100,
    dpr: 1,
    scene: {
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
    },
    palette: palette(),
    energy: 0.8,
    bass: 0.8,
    mid: 0.5,
    high: 0.5,
    beat: 0,
    beatPhase: 0,
    beatIndex: 3,
    build: 0,
    buildStrength: 0,
    drop: 1,
    beatAge: Infinity,
    dropAge: 0,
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

/** Wash fixe seul : RGBW, dimmer et strobe, pour lire toutes les phases. */
function wash(): Fixture {
  const channels: ChannelSlot[] = [
    { address: 1, fn: "rouge" },
    { address: 2, fn: "vert" },
    { address: 3, fn: "bleu" },
    { address: 4, fn: "blanc" },
    { address: 5, fn: "dimmer" },
    { address: 6, fn: "strobe" },
  ];
  return {
    id: "par",
    name: "par",
    category: "wash-fixe",
    channels,
    placement: {
      position: { x: 0, y: 3, z: -4 },
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 180, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

function patch(): Patch {
  return { ...createEmptyPatch(), fixtures: [wash()] };
}

function run(dropAge: number, overrides: Partial<FrameState> = {}): Uint8Array {
  return direct({
    frame: frame({ dropAge, ...overrides }),
    settings: settings({ flashes: 1.5 }),
    patch: patch(),
  });
}

function dropSignature(overrides: Partial<DropSignature> = {}): DropSignature {
  return {
    plateau: "pont",
    lyres: "convergence",
    barres: "rideau",
    blinders: "tous",
    strobes: "simple",
    hue: "accent",
    rank: 0,
    strength: 1,
    ...overrides,
  };
}

function dropFrame(
  signature: DropSignature,
  overrides: Partial<FrameState> = {},
  sceneOverrides: Partial<FrameState["scene"]> = {},
): FrameState {
  const base = frame({ dropAge: 0, ...overrides });
  return {
    ...base,
    scene: {
      ...base.scene,
      role: "drop",
      reason: "drop",
      mood: "explosif",
      drop: signature,
      ...sceneOverrides,
    },
  };
}

function universOf(f: FrameState, renderSettings: RenderSettings = settings({ flashes: 1.5 })): Uint8Array {
  return direct({ frame: f, settings: renderSettings, patch: patch() });
}

/** Teinte lue sur les canaux RGB, ou -1 si la couleur est grise. */
function hueOf(univers: Uint8Array): number {
  const [r = 0, g = 0, b = 0] = [univers[0], univers[1], univers[2]];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return -1;
  const d = max - min;
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

const ACCENT_START = TUNING.dropBlackoutSec + TUNING.dropWhiteSec;

describe("dropChoreography : ordre des phases", () => {
  test("noir, puis blanc, puis accent, puis plus rien", () => {
    const phase = (dropAge: number) =>
      dropChoreography(frame({ dropAge }), settings({ flashes: 1.5 })).phase;

    expect(phase(0)).toBe("noir");
    expect(phase(TUNING.dropBlackoutSec - 0.001)).toBe("noir");
    expect(phase(TUNING.dropBlackoutSec + 0.001)).toBe("blanc");
    expect(phase(ACCENT_START)).toBe("accent");
    expect(phase(ACCENT_START + TUNING.dropAccentSec)).toBe("aucune");
  });

  test("deux frames identiques donnent la même chorégraphie", () => {
    const f = frame({ dropAge: ACCENT_START + 0.02 });
    expect(dropChoreography(f, settings({ flashes: 1.5 }))).toEqual(
      dropChoreography(f, settings({ flashes: 1.5 })),
    );
  });

  test("le mode réduit et un budget nul annulent la séquence", () => {
    const f = frame({ dropAge: 0 });
    for (const garde of [{ reduced: true }, { flashes: 0 }]) {
      const chor = dropChoreography(f, settings(garde));
      expect(chor.phase).toBe("aucune");
      expect(chor.white).toBe(0);
      expect(chor.hueMix).toBe(0);
      expect(chor.glow).toBe(0);
    }
  });
});

describe("direct : chorégraphie de drop sur un seul wash fixe", () => {
  test("la séquence se lit noir, blanc, puis accent", () => {
    // Noir : la lampe est vraiment éteinte, couleur et dimmer compris.
    const noir = run(TUNING.dropBlackoutSec / 2);
    expect(noir.slice(0, 5).every((value) => value === 0)).toBe(true);
    expect(noir[5]).toBe(0);

    // Blanc : blinder plein, tous les canaux ouverts pour éclairer le mur.
    const blanc = run(TUNING.dropBlackoutSec + TUNING.dropWhiteSec / 2);
    expect([blanc[0], blanc[1], blanc[2], blanc[3]]).toEqual([255, 255, 255, 255]);
    expect(blanc[4]).toBe(255);
    expect(blanc[5]).toBe(0);

    // Accent : on cherche une frame où le strobe de drop est ouvert.
    let accent: Uint8Array | null = null;
    for (let trame = 0; trame < TUNING.dmxRefreshHz; trame += 1) {
      const t = trame / TUNING.dmxRefreshHz;
      const f = frame({ t, dropAge: ACCENT_START });
      const state = strobeFor(f, settings({ flashes: 1.5 }), "solo");
      if (!state.active || state.gate !== 1) continue;
      accent = run(ACCENT_START, { t });
      break;
    }

    expect(accent).not.toBeNull();
    if (accent === null) return;
    expect(accent[4]).toBeGreaterThan(0);
    expect(hueOf(accent)).toBeCloseTo(palette().accent, 0);
  });

  test("l'éclat blanc d'impact est plein avec le budget de flashs par défaut", () => {
    const univers = direct({
      frame: frame({ dropAge: TUNING.dropBlackoutSec + TUNING.dropWhiteSec / 2 }),
      settings: { ...DEFAULT_SETTINGS },
      patch: patch(),
    });

    expect(Array.from(univers.slice(0, 5))).toEqual([255, 255, 255, 255, 255]);
  });

  test("le mode réduit ne plonge pas la salle dans le noir", () => {
    const univers = direct({
      frame: frame({ dropAge: TUNING.dropBlackoutSec / 2 }),
      settings: settings({ flashes: 1.5, reduced: true }),
      patch: patch(),
    });

    expect(univers.slice(0, 5).some((value) => value > 0)).toBe(true);
    expect(univers[5]).toBe(0);
  });

  test("un budget de flashs nul ne déclenche pas le noir du drop", () => {
    const univers = direct({
      frame: frame({ dropAge: TUNING.dropBlackoutSec / 2 }),
      settings: settings({ flashes: 0 }),
      patch: patch(),
    });

    expect(univers.slice(0, 5).some((value) => value > 0)).toBe(true);
  });

  test("ni le mode réduit ni un budget nul n'émettent le blanc d'impact", () => {
    const base = dropFrame(dropSignature());
    const profile = dropProfileFor(base);
    const age = profile.blackoutSec + profile.whiteSec / 2;
    const f = { ...base, dropAge: age };
    for (const guard of [{ reduced: true }, { flashes: 0 }]) {
      const univers = universOf(f, settings({ flashes: 1.5, ...guard }));
      const rgbw = Array.from(univers.slice(0, 5));
      expect(rgbw.every((value) => value === 255)).toBe(false);
      expect(dropChoreography(f, settings({ flashes: 1.5, ...guard })).phase).toBe("aucune");
    }
  });
});

describe("dropChoreography : gradation par la signature", () => {
  test("force et rang changent durées, couleur, afterglow et style de strobe", () => {
    const fort = dropProfileFor(
      dropFrame(dropSignature({ rank: 0, strength: 1, hue: "accent", strobes: "simple" })),
    );
    const faible = dropProfileFor(
      dropFrame(
        dropSignature({ rank: 2, strength: 0.35, hue: "contraste", strobes: "cascade" }),
      ),
    );

    expect(faible.blackoutSec).toBeLessThan(fort.blackoutSec);
    expect(faible.whiteSec).toBeLessThan(fort.whiteSec);
    expect(faible.afterglowSec).toBeLessThan(fort.afterglowSec);
    expect(faible.whiteLevel).toBeLessThan(fort.whiteLevel);
    expect(faible.color).toBe("theme");
    expect(fort.color).toBe("accent");
    expect(faible.strobeStyle).not.toBe(fort.strobeStyle);
  });

  test("deux signatures produisent des univers DMX distincts", () => {
    const fort = dropFrame(dropSignature({ rank: 0, strength: 1, hue: "accent" }), {}, {
      start: 32,
      end: 40,
    });
    const faible = dropFrame(
      dropSignature({ rank: 2, strength: 0.35, hue: "contraste" }),
      {},
      { start: 32, end: 40 },
    );
    const trace = (f: FrameState): string =>
      Array.from({ length: 80 }, (_, index) => {
        const age = index / TUNING.dmxRefreshHz;
        const univers = universOf({ ...f, t: 32 + age, dropAge: age });
        return univers.slice(0, 6).join(",");
      }).join("|");

    const traceFort = trace(fort);
    const traceFaible = trace(faible);
    expect(traceFort).not.toBe(traceFaible);
    expect(traceFort.split("|").filter((frame, index) => frame !== traceFaible.split("|")[index]).length).toBeGreaterThan(10);
  });

  test("l'afterglow décroît sur la durée réelle de la section et s'éteint à la fin", () => {
    const f = dropFrame(
      dropSignature({ hue: "contraste", strength: 1, rank: 0 }),
      {},
      { start: 30, end: 36 },
    );
    const profile = dropProfileFor(f);
    expect(profile.afterglowSec).toBeCloseTo(6 - profile.blackoutSec - profile.whiteSec, 6);
    const whiteEnd = profile.blackoutSec + profile.whiteSec;
    const at = (age: number) =>
      dropChoreography({ ...f, t: 30 + age, dropAge: age }, settings({ flashes: 1.5 }));

    const debut = at(whiteEnd + 0.1);
    const milieu = at(whiteEnd + 2);
    const fin = at(6 - 0.05);
    expect(debut.phase).toBe("accent");
    expect(fin.phase).toBe("accent");
    expect(debut.glow).toBeGreaterThan(milieu.glow);
    expect(milieu.glow).toBeGreaterThan(fin.glow);
    expect(debut.color).toBe("theme");
    expect(debut.hueMix).toBe(0);
    expect(at(6).phase).toBe("aucune");
  });

  test("accent et bicolore évoluent en teinte pendant l'afterglow", () => {
    const accent = dropFrame(
      dropSignature({ hue: "accent" }),
      { beatGap: 0.5, beatGapAverage: 0.5 },
      { start: 30, end: 36 },
    );
    const profileAccent = dropProfileFor(accent);
    const startAccent = profileAccent.blackoutSec + profileAccent.whiteSec;
    const accentDebut = dropChoreography(
      { ...accent, t: 30 + startAccent + 0.05, dropAge: startAccent + 0.05 },
      settings({ flashes: 1.5 }),
    );
    expect(accentDebut.phase).toBe("accent");
    expect(accentDebut.hueMix).toBeGreaterThan(0.8);

    const bicolore = dropFrame(
      dropSignature({ hue: "bicolore" }),
      { beatGap: 0.5, beatGapAverage: 0.5 },
      { start: 30, end: 36 },
    );
    const profileBi = dropProfileFor(bicolore);
    const startBi = profileBi.blackoutSec + profileBi.whiteSec;
    const premier = dropChoreography(
      { ...bicolore, t: 30 + startBi + 0.05, dropAge: startBi + 0.05 },
      settings({ flashes: 1.5 }),
    );
    const second = dropChoreography(
      { ...bicolore, t: 30 + startBi + 0.6, dropAge: startBi + 0.6 },
      settings({ flashes: 1.5 }),
    );
    expect(premier.phase).toBe("accent");
    expect(second.phase).toBe("accent");
    expect(premier.hueMix).toBeGreaterThan(0.5);
    expect(second.hueMix).toBe(0);
  });

  test("seconde moitié thème : excursion vers l'accent, retours, pointe blanche", () => {
    const theme = dropFrame(
      dropSignature({ hue: "contraste", strength: 1, rank: 0 }),
      { beatGap: 0.5, beatGapAverage: 0.5, meterBeats: 4 },
      { start: 30, end: 38 },
    );
    const profile = dropProfileFor(theme);
    const whiteEnd = profile.blackoutSec + profile.whiteSec;
    const seuil = whiteEnd + profile.afterglowSec * TUNING.singleDropTravelStartShare;
    const mixes: number[] = [];
    let pointeTrouvee = false;
    let pointeAvantSeuil = false;
    for (let age = whiteEnd; age < whiteEnd + profile.afterglowSec; age += 0.025) {
      const chor = dropChoreography(
        { ...theme, t: 30 + age, dropAge: age },
        settings({ flashes: 1.5 }),
      );
      if (age < seuil) {
        expect(chor.hueMix).toBe(0);
        if (chor.whiteSpike) pointeAvantSeuil = true;
      } else {
        mixes.push(chor.hueMix);
        if (chor.whiteSpike) pointeTrouvee = true;
      }
    }
    expect(Math.max(...mixes)).toBeGreaterThan(0.7);
    expect(Math.min(...mixes)).toBe(0);
    expect(pointeTrouvee).toBe(true);
    expect(pointeAvantSeuil).toBe(false);
  });

  test("la teinte choisie se lit dans l'univers DMX pendant l'afterglow", () => {
    const accent = dropFrame(
      dropSignature({ hue: "accent" }),
      {},
      { start: 30, end: 36 },
    );
    const theme = dropFrame(
      dropSignature({ hue: "contraste" }),
      {},
      { start: 30, end: 36 },
    );
    const ageOf = (f: FrameState) => {
      const profile = dropProfileFor(f);
      return profile.blackoutSec + profile.whiteSec + 0.05;
    };
    const sampleHue = (f: FrameState): number => {
      const age = ageOf(f);
      for (let i = 0; i < 16; i += 1) {
        const t = i / TUNING.dmxRefreshHz;
        const univers = universOf({ ...f, t: 30 + age + t, dropAge: age + t });
        const hue = hueOf(univers);
        if (hue >= 0) return hue;
      }
      return -1;
    };
    expect(Math.abs(sampleHue(accent) - palette().accent)).toBeLessThan(5);
    expect(Math.abs(sampleHue(theme) - palette().hue)).toBeLessThan(5);
  });
});
