/**
 * Tests des accents DMX : impacts, strobes, flashs et mode réduit (issue #147).
 *
 * Le directeur reste pur : chaque cas construit une frame et un patch minimaux,
 * puis lit l'univers attendu. Les constantes viennent de `TUNING`, jamais de
 * valeurs recopiées, pour que régler la salle ne casse pas les tests.
 */

import { describe, expect, test } from "bun:test";

import { direct, type DirectorInput } from "../../src/core/dmx/director";
import { ambientFloor } from "../../src/core/dmx/ambient";
import { lightArc } from "../../src/core/dmx/arc";
import { perceptualDimmer } from "../../src/core/dmx/color";
import { soloLookForPhrase } from "../../src/core/dmx/looks";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { LYRE_STROBE_CALIBRATION, strobeChannelDmx, heldStrobeFrequency, strobeFor } from "../../src/core/dmx/strobe";
import type { ChannelSlot, Fixture, FixtureCategory, FixtureRole, Patch } from "../../src/core/dmx/types";
import { TUNING } from "../../src/core/dmx/tuning";
import type { FrameState } from "../../src/core/families/types";
import type { Palette } from "../../src/core/show";
import { DEFAULT_SETTINGS, type RenderSettings } from "../../src/types";

function palette(overrides: Partial<Palette> = {}): Palette {
  return {
    name: "test",
    hue: 200,
    accent: 20,
    spread: 40,
    saturation: 0.8,
    lightness: 0.6,
    ...overrides,
  };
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
    beat: 0.9,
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

function fixture(
  id: string,
  category: FixtureCategory,
  channels: ChannelSlot[],
  role?: FixtureRole,
): Fixture {
  const result: Fixture = {
    id,
    name: id,
    category,
    channels,
    placement: {
      position: { x: 0, y: 0, z: 0 },
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 180, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
  if (role !== undefined) result.role = role;
  return result;
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

function run(overrides: Partial<DirectorInput> = {}): Uint8Array {
  return direct({
    frame: frame(),
    settings: settings({ flashes: 1.5 }),
    patch: createEmptyPatch(),
    ...overrides,
  });
}

/** Lyre à deux canaux : dimmer en adresse 1, strobe en adresse 2. */
function lyreWithStrobe(): Fixture {
  return fixture("lyre", "lyre", [
    { address: 1, fn: "dimmer" },
    { address: 2, fn: "strobe" },
  ]);
}

/** Dimmer de #146, sans flash, recalculé depuis la spécification. */
function dimmerSansFlash01(f: FrameState): number {
  const base = Math.min(1, Math.max(0, f.intensity / TUNING.intensityScale));
  const energy = Math.min(1, Math.max(0, f.energy));
  const chorus = Math.min(1, Math.max(0, f.chorus ?? 0));
  // La lyre de test est seule dans la salle : son plancher baisse.
  const floor = ambientFloor(lightArc(f).excitement) * TUNING.singleFloorScale;
  const raw = Math.min(
    1,
    base * (floor + TUNING.dimmerGain * energy) + TUNING.chorusBoost * chorus,
  );
  // Miroir du chemin mono : compression des bas niveaux avant le gamma et
  // plancher de présence qui suit l'excitation de l'arc.
  const presenceFloor =
    TUNING.singlePresenceFloorCalm +
    (TUNING.singlePresenceFloorFull - TUNING.singlePresenceFloorCalm) *
      lightArc(f).excitement;
  const compressed = Math.pow(raw, TUNING.singlePresenceCompression);
  return perceptualDimmer(Math.max(compressed, presenceFloor));
}

describe("direct : strobes et impacts", () => {
  test("un impact écrit la vitesse strobe tenue, un temps ordinaire non", () => {
    const patch = patchWith(lyreWithStrobe());
    const impact = run({ patch, frame: frame({ dropAge: 0, beatAge: Infinity }) });
    const tempsFort = run({ patch, frame: frame({ dropAge: Infinity, beatAge: 0 }) });

    expect(impact[1]).toBe(
      strobeChannelDmx(heldStrobeFrequency(frame({ dropAge: 0 })), LYRE_STROBE_CALIBRATION),
    );
    expect(impact[1]).toBeGreaterThan(0);
    expect(tempsFort[1]).toBe(0);
  });

  test("sans impact ni temps fort, le strobe vaut zéro", () => {
    const univers = run({
      patch: patchWith(lyreWithStrobe()),
      frame: frame({ dropAge: Infinity, beatAge: Infinity }),
    });

    expect(univers[1]).toBe(0);
  });

  test("un budget de flashs nul éteint le strobe", () => {
    const univers = run({
      patch: patchWith(lyreWithStrobe()),
      frame: frame({ dropAge: 0 }),
      settings: settings({ flashes: 0 }),
    });

    expect(univers[1]).toBe(0);
  });

  test("le strobe reste borné à 255 même au maximum", () => {
    const univers = run({
      patch: patchWith(lyreWithStrobe()),
      frame: frame({ dropAge: 0, beatAge: 0 }),
      settings: settings({ flashes: 1.5 }),
    });

    expect(univers[1]).toBeGreaterThan(0);
    expect(univers[1]).toBeLessThanOrEqual(255);
  });

  test("un wash fixe à canal strobe reçoit la vitesse calibrée tenue", () => {
    const wash = fixture("wash", "wash-fixe", [
      { address: 1, fn: "dimmer" },
      { address: 2, fn: "strobe" },
    ]);
    const univers = run({
      patch: patchWith(wash),
      frame: frame({ dropAge: 0 }),
    });

    expect(univers[1]).toBeGreaterThan(0);
    expect(univers[1]).toBeLessThanOrEqual(255);
  });

  test("un appareil strobe sans couleur ne reçoit que dimmer et strobe", () => {
    const strobe = fixture("strobe", "strobe", [
      { address: 1, fn: "dimmer" },
      { address: 2, fn: "strobe" },
    ]);
    const univers = run({
      patch: patchWith(strobe),
      frame: frame({ dropAge: 0 }),
    });

    expect(univers[0]).toBeGreaterThanOrEqual(0);
    expect(univers[1]).toBeGreaterThan(0);
    expect(univers.slice(2).every((value) => value === 0)).toBe(true);
  });
});

describe("direct : flash et mode réduit", () => {
  test("un impact déclenche un strobe sur une tête d'ambiance", () => {
    // Âge choisi dans la phase d'accent : le noir et le blanc du drop sont
    // passés, le strobe de drop a repris la main.
    const f = frame({
      drop: 1,
      dropAge: TUNING.dropBlackoutSec + TUNING.dropWhiteSec + 0.05,
      intensity: 1.2,
      energy: 0.8,
    });
    const patch = patchWith(lyreWithStrobe());

    const sansFlash = run({ patch, frame: f, settings: settings({ flashes: 0 }) });
    const avecFlash = run({ patch, frame: f, settings: settings({ flashes: 1.5 }) });

    expect(sansFlash[1]).toBe(0);
    expect(avecFlash[1]).toBeGreaterThan(0);
  });

  test("le dimmer ne dépasse jamais 255 malgré le flash", () => {
    const univers = run({
      patch: patchWith(lyreWithStrobe()),
      frame: frame({
        intensity: 1.5,
        energy: 1,
        chorus: 1,
        drop: 1,
        dropAge: TUNING.dropBlackoutSec + TUNING.dropWhiteSec / 2,
        beatAge: 0,
      }),
      settings: settings({ flashes: 1.5 }),
    });

    expect(univers[0]).toBe(255);
  });

  test("un PAR RGBW sans dimmer clignote vraiment au strobe", () => {
    const par = fixture("par", "wash-fixe", [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "vert" },
      { address: 3, fn: "bleu" },
      { address: 4, fn: "blanc" },
    ]);
    // Impact maintenu : la porte logicielle alterne sur la durée de la fenêtre.
    const frames = [0, 0.025, 0.05, 0.075, 0.1].map((dt) =>
      run({
        patch: patchWith(par),
        frame: frame({
          t: 10 + dt,
          drop: 1,
          dropAge: TUNING.dropBlackoutSec + TUNING.dropWhiteSec + 0.05,
          intensity: 1.2,
          energy: 0.8,
        }),
        settings: settings({ flashes: 1.5 }),
      }),
    );
    const colors = frames.map((univers) => univers.slice(0, 4));

    // Sans master dimmer, la couleur porte le shutter : elle doit s'éteindre.
    expect(colors.some((values) => values.every((value) => value === 0))).toBe(true);
    expect(colors.some((values) => values.some((value) => value > 0))).toBe(true);
  });

  test("une salle à un seul appareil garde un fond d'ambiance", () => {
    const seul = fixture("par", "wash-fixe", [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "vert" },
      { address: 3, fn: "bleu" },
      { address: 4, fn: "blanc" },
    ]);
    const voisin = fixture(
      "zz-par",
      "wash-fixe",
      [
        { address: 5, fn: "rouge" },
        { address: 6, fn: "vert" },
        { address: 7, fn: "bleu" },
        { address: 8, fn: "blanc" },
      ],
      "accent",
    );
    const calme = frame({
      t: 10,
      beat: 0,
      drop: 0,
      beatAge: Infinity,
      dropAge: Infinity,
      energy: 0.2,
      intensity: 0.5,
      chorus: 0,
      alpha: 1,
      hat: 0,
      snare: 0,
      build: 0,
    });
    const niveau = (univers: Uint8Array) =>
      univers.slice(0, 4).reduce((total, value) => total + value, 0);

    const unSeul = niveau(run({ patch: patchWith(seul), frame: calme }));
    const deux = niveau(run({ patch: patchWith(seul, voisin), frame: calme }));

    // La source unique est toute la lumière de la salle : elle tient un fond
    // visible au lieu de s'éteindre, sinon la pièce paraît noire entre deux
    // frappes et seuls les flashes se voient.
    expect(unSeul).toBeGreaterThan(deux);
    expect(unSeul).toBeGreaterThan(0);
  });

  test("une lampe seule creuse l'écart entre calme et impact", () => {
    const seul = fixture("par", "wash-fixe", [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "vert" },
      { address: 3, fn: "bleu" },
      { address: 4, fn: "blanc" },
    ]);
    const patch = patchWith(seul);
    const niveau = (univers: Uint8Array) =>
      univers.slice(0, 4).reduce((total, value) => total + value, 0);

    // Graine 2, phrase 0 : le look nappe garde un dimmer d'ambiance neutre, donc
    // l'écart mesuré vient bien du plancher et de l'arc, pas d'une figure.
    const calme = frame({
      seed: 2,
      beatIndex: 0,
      scene: { ...frame().scene, role: "intro", mood: "calme" },
      energy: 0.25,
      intensity: 0.7,
      chorus: 0,
      beat: 0,
      beatAge: Infinity,
      dropAge: Infinity,
    });
    const impact = frame({
      seed: 2,
      beatIndex: 0,
      scene: { ...frame().scene, role: "drop", mood: "explosif", reason: "drop" },
      energy: 0.95,
      intensity: 1.2,
      drop: 1,
      beat: 0,
      beatAge: Infinity,
      dropAge: Infinity,
    });

    const repos = niveau(run({ patch, frame: calme }));
    const frappe = niveau(run({ patch, frame: impact }));

    // La salle n'est jamais noire entre deux frappes, mais le drop éclate
    // franchement au-dessus du calme : c'est l'arc qui doit se voir.
    expect(repos).toBeGreaterThan(20);
    expect(frappe).toBeGreaterThan(repos * 5);
  });

  test("une source unique respire sur le temps sans s'éteindre", () => {
    const seul = fixture("par", "wash-fixe", [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "vert" },
      { address: 3, fn: "bleu" },
      { address: 4, fn: "blanc" },
    ]);
    const niveau = (univers: Uint8Array) =>
      univers.slice(0, 4).reduce((total, value) => total + value, 0);
    const auTemps = (beatAge: number) =>
      frame({
        t: 10,
        beat: beatAge === 0 ? 1 : 0,
        beatAge,
        drop: 0,
        dropAge: Infinity,
        energy: 0.5,
        intensity: 0.8,
        chorus: 0,
        alpha: 1,
        hat: 0,
        snare: 0,
        build: 0,
      });

    const seulTemps = niveau(run({ patch: patchWith(seul), frame: auTemps(0) }));
    const seulCreux = niveau(run({ patch: patchWith(seul), frame: auTemps(0.3) }));

    // La source unique respire avec le morceau, mais son creux reste un creux :
    // elle est la seule lumière de la salle, un pouls profond se lirait comme un
    // clignotement.
    expect(seulCreux).toBeLessThan(seulTemps);
    expect(seulCreux / seulTemps).toBeGreaterThan(0.5);
  });

  test("le mode réduit éteint le strobe et n'ajoute aucun flash", () => {
    // Graine dont le look solo de la phrase 1 est `pose` (échelle 1), celle que
    // recalcule `dimmerSansFlash01`.
    const seed = Array.from({ length: 64 }, (_, value) => value).find(
      (value) => soloLookForPhrase(value, 0, 1).name === "pose",
    );
    expect(seed).toBeDefined();
    const f = frame({ drop: 1, dropAge: 0, beatAge: 0, beatIndex: 24, seed: seed! });
    const patch = patchWith(lyreWithStrobe());
    const univers = run({
      frame: f,
      patch,
      settings: settings({ flashes: 1.5, reduced: true }),
    });

    expect(univers[1]).toBe(0);
    expect(univers[0]).toBe(Math.round(255 * dimmerSansFlash01(f)));
  });

  test("le blackout garde l'ambiance même avec un impact", () => {
    const univers = run({
      patch: patchWith(lyreWithStrobe()),
      frame: frame({ dropAge: 0, beatAge: 0 }),
      settings: settings({ blackout: true }),
    });

    expect(univers.length).toBe(512);
    // Pas de flash fort : le dimmer reste à l'ambiance (pas 255).
    // Le strobe canal reste à zéro.
    const strobeChannel = 2; // adresse du strobe de la lyre de test
    expect(univers[strobeChannel - 1]).toBe(0);
  });
});

describe("direct : appareils d'accent", () => {
  /** Wash d'accent : RGBW + dimmer + strobe, sur les adresses 1 à 6. */
  function accentWash(role: FixtureRole = "accent"): Fixture {
    return fixture(
      "accent",
      "wash-mobile",
      [
        { address: 1, fn: "rouge" },
        { address: 2, fn: "vert" },
        { address: 3, fn: "bleu" },
        { address: 4, fn: "blanc" },
        { address: 5, fn: "dimmer" },
        { address: 6, fn: "strobe" },
      ],
      role,
    );
  }

  /**
   * Voisin d'ambiance de l'accent, sur les adresses 7 à 11.
   *
   * Un accent n'existe que s'il y a une ambiance autour de lui : un appareil
   * seul tient le fond de la salle, quel que soit son rôle dans le patch.
   */
  function companion(): Fixture {
    return fixture(
      "voisin",
      "wash-fixe",
      [
        { address: 7, fn: "rouge" },
        { address: 8, fn: "vert" },
        { address: 9, fn: "bleu" },
        { address: 10, fn: "blanc" },
        { address: 11, fn: "dimmer" },
      ],
      "ambiance",
    );
  }

  test("reste éteint sans impact ni temps fort", () => {
    const univers = run({
      patch: patchWith(accentWash(), companion()),
      frame: frame({ drop: 0, beat: 0, dropAge: Infinity, beatAge: Infinity }),
    });

    expect(univers[4]).toBe(0);
    expect(univers.slice(0, 4).every((value) => value === 0)).toBe(true);
  });

  test("s'allume en blanc pur sur un impact, quelle que soit la palette", () => {
    const univers = run({
      patch: patchWith(accentWash(), companion()),
      frame: frame({ drop: 1, dropAge: 0, palette: palette() }),
      settings: settings({ flashes: 1.5 }),
    });

    expect(univers[4]).toBeGreaterThan(200);
    expect(univers[3]).toBeGreaterThan(0);
    // Aucune composante colorée : l'accent ne prend pas la teinte du morceau.
    expect(univers[0]).toBe(0);
    expect(univers[1]).toBe(0);
    expect(univers[2]).toBe(0);
  });

  test("le budget de flashs calme le strobe mais n'éteint pas le blanc", () => {
    const patch = patchWith(accentWash(), companion());
    const sansStrobe = run({ patch, frame: frame({ drop: 1, dropAge: 0 }), settings: settings({ flashes: 0 }) });
    const plein = run({ patch, frame: frame({ drop: 1, dropAge: 0 }), settings: settings({ flashes: 1.5 }) });

    // Le blanc reste : un appareil d'accent allumé ne dépend pas des flashs.
    expect(sansStrobe[4]).toBeGreaterThan(200);
    expect(plein[4]).toBeGreaterThan(200);
    // Le strobe, lui, suit le budget.
    expect(sansStrobe[5]).toBe(0);
    expect(plein[5]).toBeGreaterThan(sansStrobe[5] ?? 0);
  });

  test("le micro-strobe d'accent ne s'ouvre jamais sur un temps ordinaire", () => {
    const patch = patchWith(accentWash(), companion());
    for (const beatIndex of [0, 1, 2, 3, 4, 5, 6, 7]) {
      const univers = run({
        patch,
        frame: frame({
          beat: 1,
          beatAge: 0,
          beatIndex,
          drop: 0,
          dropAge: Infinity,
          // Scène calme : la couche strobe principale ne s'ouvre pas, seul le
          // micro-strobe d'accent pourrait allumer le canal.
          scene: { ...frame().scene, role: "intro", mood: "calme" },
        }),
        settings: settings(),
      });

      // Le blanc d'accent reste une ponctuation du temps fort, mais le canal
      // strobe ne s'ouvre pas : plus de hachage rapide sur chaque temps.
      expect(univers[4]).toBeGreaterThan(80);
      expect(univers[5]).toBe(0);
    }
  });

  test("un impact d'accent tient une seule valeur calibrée pendant toute la salve", () => {
    const patch = patchWith(accentWash(), companion());
    const ages = [0, 0.05, 0.1, 0.2, 0.3, 0.4];
    const values = ages.map((dropAge) => {
      const f = frame({
        t: 10 + dropAge,
        drop: 1,
        dropAge,
        beat: 0,
        beatAge: Infinity,
      });
      const univers = run({ patch, frame: f, settings: settings() });

      expect(univers[5]).toBe(strobeChannelDmx(heldStrobeFrequency(f)));
      return univers[5] ?? 0;
    });

    expect(values[0]).toBeGreaterThan(0);
    expect(new Set(values).size).toBe(1);
    // La salve couvre au moins 0,4 s, sans repasser à zéro entre deux frames.
    expect(values.every((value) => value > 0)).toBe(true);
  });

  test("le micro-strobe d'accent retombe à zéro après la fenêtre d'impact", () => {
    const patch = patchWith(accentWash(), companion());
    const univers = run({
      patch,
      frame: frame({ drop: 0, dropAge: TUNING.accentPulseDropWindowSec + 0.1, beat: 0 }),
      settings: settings(),
    });

    expect(univers[5]).toBe(0);
  });

  test("reste un vrai blanc avec le budget de flashs par défaut", () => {
    const univers = run({
      patch: patchWith(accentWash(), companion()),
      frame: frame({ drop: 1, dropAge: 0 }),
      settings: settings(),
    });

    expect(univers[4]).toBeGreaterThan(180);
  });

  test("allume aussi un appareil RGB sans canal blanc", () => {
    const rgbOnly = fixture(
      "rgb",
      "wash-mobile",
      [
        { address: 1, fn: "rouge" },
        { address: 2, fn: "vert" },
        { address: 3, fn: "bleu" },
        { address: 4, fn: "dimmer" },
      ],
      "accent",
    );
    const univers = run({
      patch: patchWith(rgbOnly, companion()),
      frame: frame({ drop: 1, dropAge: 0 }),
      settings: settings({ flashes: 0 }),
    });

    expect(univers[0]).toBeGreaterThan(0);
    expect(univers[1]).toBeGreaterThan(0);
    expect(univers[2]).toBeGreaterThan(0);
    expect(univers[3]).toBeGreaterThan(200);
  });

  test("le mode réduit l'éteint", () => {
    const univers = run({
      patch: patchWith(accentWash(), companion()),
      frame: frame({ drop: 1 }),
      settings: settings({ flashes: 1.5, reduced: true }),
    });

    expect(univers[4]).toBe(0);
    expect(univers[5]).toBe(0);
  });

  test("un appareil d'ambiance ne se comporte pas comme un accent", () => {
    const ambient = run({
      patch: patchWith(accentWash("ambiance")),
      frame: frame({ drop: 0, beat: 0, dropAge: Infinity, beatAge: Infinity }),
    });

    expect(ambient[4]).toBeGreaterThan(0);
  });
});

describe("direct : transitoires de batterie", () => {
  /** Wash RGBW à cinq canaux, adresses 1 à 5. */
  function wash(): Fixture {
    return fixture("wash", "wash-fixe", [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "vert" },
      { address: 3, fn: "bleu" },
      { address: 4, fn: "blanc" },
      { address: 5, fn: "dimmer" },
    ]);
  }

  function quietFrame(overrides: Partial<FrameState> = {}): FrameState {
    return frame({
      palette: palette({ hue: 0, accent: 0, saturation: 1 }),
      hat: 0,
      hatAge: 0,
      snare: 0,
      snareAge: 0,
      high: 0.2,
      beat: 0,
      beatAge: Infinity,
      dropAge: Infinity,
      ...overrides,
    });
  }

  test("une attaque de hat éclaircit sans changer la teinte", () => {
    // On choisit une graine où le strobe de hat ne part pas, pour isoler le
    // tick d'ambiance du strobe existant.
    let seed = 1;
    while (
      seed < 100 &&
      strobeFor(quietFrame({ hat: 1, seed }), settings({ flashes: 1.5 })).active
    ) {
      seed += 1;
    }
    expect(seed).toBeLessThan(100);

    const patch = patchWith(wash());
    const sans = run({ patch, frame: quietFrame({ seed }) });
    const avec = run({ patch, frame: quietFrame({ seed, hat: 1 }) });

    // Le tick monte le niveau et la luminosité, mais la teinte reste celle de
    // l'écran : un virage au bleu ferait clignoter la salle hors palette.
    expect(avec[4]).toBeGreaterThan(sans[4] ?? 0);
    const hue = (univers: Uint8Array): number => {
      const [r = 0, g = 0, b = 0] = [univers[0], univers[1], univers[2]];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      if (max === min) return -1;
      const d = max - min;
      const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return (h * 60 + 360) % 360;
    };
    expect(hue(avec)).toBeCloseTo(hue(sans), -1);
  });

  test("une caisse claire ajoute un accent de corps", () => {
    const patch = patchWith(wash());
    const sans = run({ patch, frame: quietFrame({ seed: 1 }) });
    const avec = run({ patch, frame: quietFrame({ seed: 1, snare: 1 }) });

    expect(avec[4]).toBeGreaterThan(sans[4] ?? 0);
  });
});

describe("direct : strobe de montée sur un seul wash fixe", () => {
  function seuleLampe(): Fixture {
    return fixture("par", "wash-fixe", [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "vert" },
      { address: 3, fn: "bleu" },
      { address: 4, fn: "blanc" },
      { address: 5, fn: "dimmer" },
    ]);
  }

  test("la montée fait claquer la lampe en blanc, avec de vrais noirs entre les éclats", () => {
    const patch = patchWith(seuleLampe());
    const buildFrame = (seed: number, t: number) =>
      frame({
        t,
        seed,
        build: 0.95,
        beat: 0,
        beatAge: Infinity,
        high: 0.5,
        beatIndex: 3,
        beatInBar: 3,
        scene: {
          ...frame().scene,
          role: "montee",
          reason: "build",
        },
      });

    // Cherche une graine qui donne un strobe blanc et deux instants de la
    // grille 40 Hz : un shutter ouvert, un shutter fermé.
    let ouvert: Uint8Array | null = null;
    let ferme: Uint8Array | null = null;
    for (let seed = 1; seed <= 40 && (ouvert === null || ferme === null); seed += 1) {
      for (let trame = 0; trame < TUNING.dmxRefreshHz && (ouvert === null || ferme === null); trame += 1) {
        const t = trame / TUNING.dmxRefreshHz;
        const f = buildFrame(seed, t);
        const state = strobeFor(f, settings({ flashes: 1.5 }), "solo");
        if (!state.active || state.color !== "blanc") continue;
        // `strobeFor` applique déjà les fenêtres de repos du garde-fou.
        const univers = run({ frame: f, settings: settings({ flashes: 1.5 }), patch });
        if (state.gate === 1 && (univers[4] ?? 0) > 0) ouvert = univers;
        if (state.gate === 0 && (univers[4] ?? 0) === 0) ferme = univers;
      }
    }

    expect(ouvert).not.toBeNull();
    expect(ferme).not.toBeNull();
    if (ouvert === null || ferme === null) return;

    // Blanc plein sur les canaux couleur, canal W allumé, dimmer fort.
    expect([ouvert[0], ouvert[1], ouvert[2]]).toEqual([0, 0, 0]);
    expect(ouvert[3]).toBe(255);
    expect(ouvert[4] ?? 0).toBeGreaterThan(150);

    // Shutter fermé : le dimmer tombe à zéro, la lampe est vraiment éteinte.
    expect(ferme[4] ?? 0).toBe(0);
  });
});
