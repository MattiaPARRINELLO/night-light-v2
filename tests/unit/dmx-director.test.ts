/**
 * Tests du directeur DMX (issue #146).
 *
 * Le directeur est pur : chaque test construit une frame et un patch minimal,
 * puis lit l'univers attendu sans matériel. Les cas figés sont ceux des
 * critères d'acceptation, plus les règles d'écriture (adresses, bornes,
 * immuabilité).
 */

import { describe, expect, test } from "bun:test";

import { hslToRgbw, perceptualDimmer } from "../../src/core/dmx/color";
import {
  degreesToDmx16,
  axisMotorBounds,
  dmxToDegrees,
  dmxToDegrees16,
} from "../../src/core/dmx/aim";
import { ambientFloor } from "../../src/core/dmx/ambient";
import { lightArc } from "../../src/core/dmx/arc";
import { direct, type DirectorInput } from "../../src/core/dmx/director";
import { lookForPhrase, soloLookForPhrase, type CueLookStep } from "../../src/core/dmx/looks";
import { strobeFor } from "../../src/core/dmx/strobe";
import type { ShowCue } from "../../src/core/score";
import { buildLiveCue } from "../../src/core/liveCue";
import { EMPTY_LIVE_MUSIC } from "../../src/core/liveDirector";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { AimZone, ChannelSlot, Fixture, FixtureCategory, Patch } from "../../src/core/dmx/types";
import { TUNING } from "../../src/core/dmx/tuning";
import type { FrameState } from "../../src/core/families/types";
import type { ScoreCue } from "../../src/core/score";
import type { Palette } from "../../src/core/show";
import { DEFAULT_SETTINGS, type RenderSettings } from "../../src/types";

function palette(overrides: Partial<Palette> = {}): Palette {
  return { name: "test", hue: 200, accent: 20, spread: 40, saturation: 0.8, lightness: 0.6, ...overrides };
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

function placement(
  position: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 },
): Fixture["placement"] {
  return {
    position,
    orientation: { panZeroDeg: 0, tiltZeroDeg: 90, panRangeDeg: 180, tiltRangeDeg: 180 },
    invert: { pan: false, tilt: false },
  };
}

function fixture(
  id: string,
  category: FixtureCategory,
  channels: ChannelSlot[],
  options: { colorWheel?: Fixture["colorWheel"]; placement?: Fixture["placement"] } = {},
): Fixture {
  const result: Fixture = { id, name: id, category, channels, placement: placement() };
  if (options.colorWheel !== undefined) result.colorWheel = options.colorWheel;
  if (options.placement !== undefined) result.placement = options.placement;
  return result;
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

function run(overrides: Partial<DirectorInput> = {}): Uint8Array {
  return direct({
    frame: frame(),
    settings: settings(),
    patch: createEmptyPatch(),
    ...overrides,
  });
}

/** Vrai si le faisceau traverse le prisme utile sans passer dans la zone morte. */
function rayTouchesUsefulZone(
  universe: Uint8Array,
  placement: Fixture["placement"],
  zone: AimZone,
  ceilingHeight: number,
): boolean {
  const { panZeroDeg, panRangeDeg, tiltRangeDeg } = placement.orientation;
  const tiltBounds = axisMotorBounds(placement.orientation, "tilt");
  const panDeg = panZeroDeg + ((universe[0] ?? 0) / 255) * panRangeDeg;
  const tiltDeg = tiltBounds.minDeg + ((universe[1] ?? 0) / 255) * tiltRangeDeg;
  const pan = (panDeg * Math.PI) / 180;
  const tilt = (tiltDeg * Math.PI) / 180;
  const direction = {
    x: Math.cos(tilt) * Math.sin(pan),
    y: Math.sin(tilt),
    z: Math.cos(tilt) * Math.cos(pan),
  };
  const from = placement.position;
  for (let distance = 0; distance <= 20; distance += 0.02) {
    const y = from.y + direction.y * distance;
    if (y < zone.height - 0.05 || y > ceilingHeight + 0.05) continue;
    const x = from.x + direction.x * distance;
    const z = from.z + direction.z * distance;
    const areaDistance = Math.hypot(x - zone.area.center.x, z - zone.area.center.z);
    if (areaDistance > zone.area.radius + 0.15) continue;
    const deadDistance =
      zone.dead === null
        ? Infinity
        : Math.hypot(x - zone.dead.center.x, z - zone.dead.center.z);
    if (deadDistance < (zone.dead?.radius ?? 0) - 0.01) continue;
    return true;
  }
  return false;
}

/** Dimmer attendu, recalculé depuis la formule de la spécification. */
function expectedDimmer01(f: FrameState, singleFixture = true): number {
  const base = Math.min(1, Math.max(0, f.intensity / TUNING.intensityScale));
  const energy = Math.min(1, Math.max(0, f.energy));
  const chorus = Math.min(1, Math.max(0, f.chorus ?? 0));
  const floor =
    ambientFloor(lightArc(f).excitement) * (singleFixture ? TUNING.singleFloorScale : 1);
  const raw = Math.min(
    1,
    base * (floor + TUNING.dimmerGain * energy) + TUNING.chorusBoost * chorus,
  );
  if (!singleFixture) return perceptualDimmer(raw);
  // Miroir du chemin mono : compression des bas niveaux avant le gamma et
  // plancher de présence qui suit l'excitation de l'arc.
  const presenceFloor =
    TUNING.singlePresenceFloorCalm +
    (TUNING.singlePresenceFloorFull - TUNING.singlePresenceFloorCalm) *
      lightArc(f).excitement;
  const compressed = Math.pow(raw, TUNING.singlePresenceCompression);
  return perceptualDimmer(Math.max(compressed, presenceFloor));
}

function expectedDimmer(f: FrameState): number {
  return Math.round(255 * expectedDimmer01(f));
}

/** Wash RGBW à quatre canaux à partir de `start`. */
function rgbwWash(id: string, start: number): Fixture {
  return fixture(id, "wash-fixe", [
    { address: start, fn: "rouge" },
    { address: start + 1, fn: "vert" },
    { address: start + 2, fn: "bleu" },
    { address: start + 3, fn: "blanc" },
    { address: start + 4, fn: "dimmer" },
  ]);
}

/** Teinte lue sur les canaux RVB d'un univers, en degrés. */
function hueOf(univers: Uint8Array, offset: number): number {
  const r = univers[offset] ?? 0;
  const g = univers[offset + 1] ?? 0;
  const b = univers[offset + 2] ?? 0;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return -1;
  const d = max - min;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

describe("direct : sécurité et override", () => {
  test("le blackout coupe les dimmers sans toucher aux moteurs", () => {
    const wash = rgbwWash("w", 1);
    const mobile = fixture("m", "wash-mobile", [
      { address: 20, fn: "pan" },
      { address: 21, fn: "tilt" },
      { address: 22, fn: "dimmer" },
    ]);
    const patch = patchWith(wash, mobile);
    const normal = run({ patch, settings: settings({ blackout: false }) });
    const univers = run({ patch, settings: settings({ blackout: true }) });

    // Dimmers éteints, couleur conservée sur le wash qui a un dimmer dédié.
    expect(univers[4]).toBe(0);
    expect(univers[21]).toBe(0);
    // Les moteurs gardent exactement la position de la chorégraphie normale.
    expect(univers[19]).toBe(normal[19]);
    expect(univers[20]).toBe(normal[20]);
  });

  test("le blackout prime sur un override", () => {
    const override = new Uint8Array(512).fill(200);
    const fixture = rgbwWash("w", 1);
    const blackout = run({
      patch: patchWith(fixture),
      settings: settings({ blackout: true }),
    });
    const univers = run({
      patch: patchWith(fixture),
      settings: settings({ blackout: true }),
      override,
    });

    // L'override est ignoré : le résultat reste celui du blackout normal.
    expect(univers).toEqual(blackout);
    expect(univers[4]).toBe(0);
  });

  test("un override est recopié octet pour octet", () => {
    const override = new Uint8Array(512);
    for (let address = 0; address < override.length; address += 1) {
      override[address] = (address * 7) % 256;
    }

    const univers = run({ override });

    expect([...univers]).toEqual([...override]);
  });

  test("un override de mauvaise taille est refusé", () => {
    expect(() => run({ override: new Uint8Array(10) })).toThrow();
  });
});

describe("direct : couleur et dimmer", () => {
  test("un appareil au centre garde la teinte de l'écran", () => {
    // Phrase 0, graine 2 : le look nappe joue la palette de la scène.
    const f = frame({ beatIndex: 3, seed: 2, palette: palette({ hue: 0, accent: 120, saturation: 1 }) });
    const univers = run({
      frame: f,
      patch: patchWith(rgbwWash("a", 1), rgbwWash("b", 11)),
    });

    const dimmer01 = expectedDimmer01(f, false);
    const primary = hslToRgbw(0, 1, TUNING.baseLightness + TUNING.lightnessGain * (f.intensity / TUNING.intensityScale));

    for (const offset of [0, 10]) {
      expect(univers[offset]).toBe(Math.round(primary.r * dimmer01));
      expect(univers[offset + 1]).toBe(Math.round(primary.g * dimmer01));
      expect(univers[offset + 2]).toBe(Math.round(primary.b * dimmer01));
      expect(univers[offset + 3]).toBe(Math.round(primary.w * dimmer01));
    }
  });

  test("une hausse d'énergie ne fait jamais baisser le dimmer", () => {
    const patch = patchWith(rgbwWash("a", 1));
    const low = run({ patch, frame: frame({ energy: 0.2 }) });
    const high = run({ patch, frame: frame({ energy: 0.9 }) });

    expect(high[4]).toBeGreaterThanOrEqual(low[4] ?? 0);
  });

  test("le refrain remonte le dimmer sans changer de couleur", () => {
    const patch = patchWith(rgbwWash("a", 1));
    const sans = run({ patch, frame: frame({ chorus: 0 }) });
    const avec = run({ patch, frame: frame({ chorus: 1 }) });

    expect(avec[4]).toBeGreaterThan(sans[4] ?? 0);
  });

  test("l'accent se pose sur un côté, pas sur les deux", () => {
    const f = frame({
      beatIndex: 3,
      seed: 2,
      palette: palette({ hue: 0, accent: 120, saturation: 1 }),
    });
    const left = rgbwWash("gauche", 1);
    const right = rgbwWash("droite", 11);
    left.placement = { ...left.placement, position: { x: -3, y: 3, z: -4 } };
    right.placement = { ...right.placement, position: { x: 3, y: 3, z: -4 } };

    const univers = run({ frame: f, patch: patchWith(left, right) });
    const dimmer01 = expectedDimmer01(f, false);
    const lightness = TUNING.baseLightness + TUNING.lightnessGain * (f.intensity / TUNING.intensityScale);
    const primary = hslToRgbw(0, 1, lightness);
    const accent = hslToRgbw(120, 1, lightness);

    // Phrase 0, look nappe : la teinte de l'écran d'un côté, son accent de
    // l'autre. Une salle à deux appareils a le droit à deux teintes.
    expect(univers[0]).toBe(Math.round(primary.r * dimmer01));
    expect(univers[10]).toBe(Math.round(accent.r * dimmer01));
  });

  test("l'accent change de côté d'une phrase à l'autre", () => {
    const base = {
      beatIndex: 48,
      beatInPhrase: 4,
      phraseBeats: 16,
      seed: 2,
      palette: palette({ hue: 0, accent: 120, saturation: 1 }),
    };
    const left = rgbwWash("gauche", 1);
    const right = rgbwWash("droite", 11);
    left.placement = { ...left.placement, position: { x: -3, y: 3, z: -4 } };
    right.placement = { ...right.placement, position: { x: 3, y: 3, z: -4 } };
    const patch = patchWith(left, right);

    // Phrase 0, look nappe : l'accent est à droite.
    const pair = run({ frame: frame({ ...base, phraseIndex: 0 }), patch });
    expect(hueOf(pair, 0)).toBeCloseTo(0, 0);
    expect(hueOf(pair, 10)).toBeCloseTo(120, 0);

    // Phrase 3, look mono : le côté s'inverse, l'accent n'est pas figé.
    const impair = run({ frame: frame({ ...base, phraseIndex: 3 }), patch });
    expect(hueOf(impair, 0)).toBeCloseTo(120, 0);
    expect(hueOf(impair, 10)).toBeCloseTo(0, 0);
  });

  test("une salle à un seul appareil reste mono-teinte", () => {
    const f = frame({
      beatIndex: 48,
      beatInPhrase: 4,
      phraseBeats: 16,
      phraseIndex: 3,
      seed: 2,
      palette: palette({ hue: 0, accent: 120, saturation: 1 }),
    });
    const seule = rgbwWash("seule", 1);
    seule.placement = { ...seule.placement, position: { x: -3, y: 3, z: -4 } };

    // Même sur une phrase qui poserait l'accent à gauche, un appareil seul
    // garde la teinte de l'écran : une deuxième couleur n'aurait rien à quoi
    // répondre.
    expect(hueOf(run({ frame: f, patch: patchWith(seule) }), 0)).toBeCloseTo(0, 0);
  });

  test("une lampe seule garde la teinte principale hors de son look bascule", () => {
    // Graine 1, phrase 0 : le look multi-appareils oppose deux couleurs, mais
    // la lampe seule joue son propre vocabulaire et garde la teinte principale.
    // C'est le look solo bascule qui emprunte l'accent à la palette.
    const f = frame({
      beatIndex: 3,
      seed: 1,
      palette: palette({ hue: 0, accent: 120, saturation: 1 }),
    });
    const seule = rgbwWash("seule", 1);
    seule.placement = { ...seule.placement, position: { x: -3, y: 3, z: -4 } };

    expect(hueOf(run({ frame: f, patch: patchWith(seule) }), 0)).toBeCloseTo(0, 0);
  });

  test("la teinte du mur l'emporte sur la palette de la scène", () => {
    const f = frame({
      beatIndex: 3,
      seed: 2,
      palette: palette({ hue: 0, accent: 120, saturation: 1 }),
    });
    const univers = run({
      frame: f,
      patch: patchWith(rgbwWash("a", 1)),
      screenHue: 240,
    });

    // La palette dit rouge, le mur affiche du bleu : la salle suit le mur.
    expect(hueOf(univers, 0)).toBeCloseTo(240, 0);
  });

  test("un appareil sans canal de couleur écrit quand même son dimmer", () => {
    // Graine dont le look solo de la phrase 1 est `pose` : échelle de dimmer 1,
    // celle que recalcule `expectedDimmer`.
    const seed = Array.from({ length: 64 }, (_, value) => value).find(
      (value) => soloLookForPhrase(value, 0, 1).name === "pose",
    );
    expect(seed).toBeDefined();
    const stable = frame({ beatIndex: 24, seed: seed! });
    const univers = run({
      frame: stable,
      patch: patchWith(
        fixture("strobe", "strobe", [
          { address: 1, fn: "dimmer" },
          { address: 2, fn: "strobe" },
        ]),
      ),
    });

    expect(univers[0]).toBe(expectedDimmer(stable));
    expect(univers[1]).toBe(0);
  });

  test("une roue de couleurs reçoit un cran, jamais une valeur interpolée", () => {
    const wheel = [
      { slot: 0, hue: 0 },
      { slot: 10, hue: 120 },
      { slot: 20, hue: 240 },
    ];
    const univers = run({
      frame: frame({ beatIndex: 3, seed: 2, palette: palette({ hue: 118, saturation: 1 }) }),
      patch: patchWith(
        fixture("lyre", "lyre", [
          { address: 1, fn: "couleur" },
          { address: 2, fn: "dimmer" },
        ], { colorWheel: wheel }),
      ),
    });

    expect(univers[0]).toBe(10);
  });

  test("une lyre utilise sa roue plutôt que son segment blanc", () => {
    const univers = run({
      frame: frame({ beatIndex: 3, seed: 2, palette: palette({ hue: 200, saturation: 1 }) }),
      patch: patchWith(
        fixture("lyre", "lyre", [
          { address: 1, fn: "couleur" },
          { address: 2, fn: "blanc" },
          { address: 3, fn: "dimmer" },
        ], {
          colorWheel: [
            { slot: 0, hue: 0 },
            { slot: 20, hue: 200 },
          ],
        }),
      ),
    });

    expect(univers[0]).toBe(20);
    expect(univers[1]).toBe(0);
  });
});

describe("direct : mouvement", () => {
  /** Placement symétrique : pan 0 au centre, course complète, tilt vers le haut. */
  function aimedPlacement(): Fixture["placement"] {
    return {
      position: { x: 0, y: 3, z: -4 },
      orientation: { panZeroDeg: -180, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    };
  }

  test("une lyre reçoit un pan et un tilt, un wash fixe non", () => {
    const f = frame({ beatIndex: 4 });
    const univers = run({
      frame: f,
      patch: patchWith(
        fixture("lyre", "lyre", [
          { address: 1, fn: "pan" },
          { address: 2, fn: "tilt" },
          { address: 3, fn: "dimmer" },
        ], { placement: aimedPlacement() }),
        fixture("wash", "wash-fixe", [
          { address: 11, fn: "pan" },
          { address: 12, fn: "tilt" },
          { address: 13, fn: "dimmer" },
        ]),
      ),
    });

    expect(univers[0]).toBeGreaterThan(0);
    expect(univers[1]).toBeGreaterThan(0);
    expect(univers[10]).toBe(0);
    expect(univers[11]).toBe(0);
  });

  test("la montée lève le tilt, l'impact l'abaisse", () => {
    const lyre = fixture("lyre", "lyre", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
    ], { placement: aimedPlacement() });

    const neutre = run({ patch: patchWith(lyre), frame: frame({ build: 0, drop: 0 }) });
    const montee = run({ patch: patchWith(lyre), frame: frame({ build: 1, drop: 0 }) });
    const impact = run({ patch: patchWith(lyre), frame: frame({ build: 0, drop: 1 }) });

    expect(montee[1]).toBeGreaterThan(neutre[1] ?? 0);
    expect(impact[1]).toBeLessThan(neutre[1] ?? 0);
  });

  test("le point visé avance en continu entre deux temps", () => {
    const lyre = fixture("lyre", "lyre", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
    ], { placement: aimedPlacement() });
    const panAt = (beatIndex: number, beatPhase: number): number =>
      run({ patch: patchWith(lyre), frame: frame({ beatIndex, beatPhase }) })[0] ?? 0;

    // À mi-temps, la cible a déjà tourné dans la zone : le faisceau ne doit pas
    // attendre le prochain beat sur place.
    const debut = panAt(0, 0);
    const milieu = panAt(0, 0.5);
    const suivant = panAt(1, 0);

    expect(milieu).not.toBe(debut);
    expect(milieu).not.toBe(suivant);

    // La fraction de temps finit à 1 quand le compteur passe au beat suivant :
    // la position ne doit pas reculer à cette jonction.
    expect(panAt(1, 1)).toBe(panAt(2, 0));
  });

  test("un axe 16 bits écrit un couple gros/fin cohérent", () => {
    const sixteen = fixture("lyre16", "lyre", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "pan-fin" },
      { address: 3, fn: "tilt" },
      { address: 4, fn: "tilt-fin" },
    ], { placement: aimedPlacement() });
    const eight = fixture("lyre8", "lyre", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
    ], { placement: aimedPlacement() });

    const f = frame({ beatIndex: 5, beatPhase: 0.3 });
    const high = run({ patch: patchWith(sixteen), frame: f });
    const low = run({ patch: patchWith(eight), frame: f });

    // Les deux appareils visent le même point : l'angle reconstruit en 16 bits
    // doit tomber dans le pas du canal gros du même axe en 8 bits.
    const pan16 = dmxToDegrees16(high[0] ?? 0, high[1] ?? 0, -180, 360, false);
    const pan8 = dmxToDegrees(low[0] ?? 0, -180, 360, false);
    expect(Math.abs(pan16 - pan8)).toBeLessThanOrEqual(360 / 255 / 2 + 1e-6);

    const tilt16 = dmxToDegrees16(high[2] ?? 0, high[3] ?? 0, -90, 180, false);
    const tilt8 = dmxToDegrees(low[1] ?? 0, -90, 180, false);
    expect(Math.abs(tilt16 - tilt8)).toBeLessThanOrEqual(180 / 255 / 2 + 1e-6);

    // Le couple se réencode à l'identique : les deux octets vont ensemble.
    expect(degreesToDmx16(pan16, -180, 360, false)).toEqual({
      coarse: high[0] ?? 0,
      fine: high[1] ?? 0,
    });
  });

  test("le canal fin porte une vraie précision, pas un zéro figé", () => {
    const sixteen = fixture("lyre16", "lyre", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "pan-fin" },
      { address: 3, fn: "tilt" },
      { address: 4, fn: "tilt-fin" },
    ], { placement: aimedPlacement() });

    const fines = [0, 0.2, 0.4, 0.7].map((beatPhase) => {
      const univers = run({ patch: patchWith(sixteen), frame: frame({ beatIndex: 5, beatPhase }) });
      return univers[1] ?? 0;
    });

    expect(fines.some((fine) => fine !== 0 && fine !== 255)).toBe(true);
  });

  test("un accent mobile se replace dans le noir, un accent fixe garde sa cible", () => {
    const mobile = fixture("mobile", "wash-mobile", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
      { address: 3, fn: "dimmer" },
    ], { placement: aimedPlacement() });
    mobile.role = "accent";
    const fixed = fixture("fixed", "wash-fixe", [
      { address: 11, fn: "pan" },
      { address: 12, fn: "tilt" },
      { address: 13, fn: "dimmer" },
    ], { placement: aimedPlacement() });
    fixed.role = "accent";
    const patch = patchWith(mobile, fixed);

    const early = run({ patch, frame: frame({ beatIndex: 0 }) });
    const late = run({ patch, frame: frame({ beatIndex: 1 }) });

    // L'accent mobile se déplace pendant qu'il est éteint ; l'accent fixe, non.
    expect(early[0]).not.toBe(late[0]);
    expect(early[10]).toBe(late[10]);
    expect(early[11]).toBe(late[11]);
  });

  test("le point visé reste dans la zone utile et hors de la zone morte", () => {
    const patch = createEmptyPatch();
    patch.zone = {
      area: { center: { x: 0.5, z: -0.5 }, radius: 2.5 },
      dead: { center: { x: 0.5, z: -0.5 }, radius: 0.8 },
      height: 1.5,
    };
    patch.fixtures.push(
      fixture("lyre", "lyre", [
        { address: 1, fn: "pan" },
        { address: 2, fn: "tilt" },
      ], { placement: aimedPlacement() }),
    );

    for (let beatIndex = 0; beatIndex < 64; beatIndex += 1) {
      for (const beatPhase of [0, 0.25, 0.5, 0.75]) {
        const univers = run({ patch, frame: frame({ beatIndex, beatPhase }) });
        expect(
          rayTouchesUsefulZone(univers, aimedPlacement(), patch.zone, patch.room.height),
        ).toBe(true);
      }
    }
  });
});

describe("direct : refrain et écran du show", () => {
  /** Lyre sur le devant de la salle, orientée pour couvrir le mur du fond. */
  function frontLyre(): Fixture {
    return fixture("lyre", "lyre", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
    ], {
      placement: {
        position: { x: 0, y: 3, z: 4 },
        orientation: { panZeroDeg: -180, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
        invert: { pan: false, tilt: false },
      },
    });
  }

  /** Point d'impact du faisceau sur le plan vertical z = planeZ. */
  function hitOnWall(
    universe: Uint8Array,
    placement: Fixture["placement"],
    planeZ: number,
  ): { x: number; y: number } | null {
    const panDeg =
      placement.orientation.panZeroDeg +
      ((universe[0] ?? 0) / 255) * placement.orientation.panRangeDeg;
    const tiltDeg =
      axisMotorBounds(placement.orientation, "tilt").minDeg +
      ((universe[1] ?? 0) / 255) * placement.orientation.tiltRangeDeg;
    const pan = (panDeg * Math.PI) / 180;
    const tilt = (tiltDeg * Math.PI) / 180;
    const direction = {
      x: Math.cos(tilt) * Math.sin(pan),
      y: Math.sin(tilt),
      z: Math.cos(tilt) * Math.cos(pan),
    };
    if (Math.abs(direction.z) < 1e-6) return null;
    const from = placement.position;
    const ratio = (planeZ - from.z) / direction.z;
    if (ratio <= 0) return null;
    return {
      x: from.x + direction.x * ratio,
      y: from.y + direction.y * ratio,
    };
  }

  test("un refrain chanté fait monter la tête vers le show", () => {
    const lyre = frontLyre();
    const patch = patchWith(lyre);
    const screen = patch.screen;

    const sansChant = run({ patch, frame: frame({ chorus: 0 }) });
    const avecChant = run({ patch, frame: frame({ chorus: 1 }) });
    const autrePhase = run({ patch, frame: frame({ chorus: 1, beatIndex: 4 }) });

    // Au refrain, le faisceau tombe sur l'écran, et la tête continue de bouger
    // dans son plan au lieu de se figer sur le mur.
    const hit = hitOnWall(avecChant, lyre.placement, screen.center.z);
    expect(hit).not.toBeNull();
    expect(Math.abs((hit?.x ?? Infinity) - screen.center.x)).toBeLessThanOrEqual(
      screen.width / 2 + 0.01,
    );
    expect(Math.abs((hit?.y ?? Infinity) - screen.center.y)).toBeLessThanOrEqual(
      screen.height / 2 + 0.01,
    );
    expect(avecChant[0]).not.toBe(sansChant[0]);
    expect(autrePhase[0] !== avecChant[0] || autrePhase[1] !== avecChant[1]).toBe(true);
  });

  test("un retrait avant impact replace la tête vers l'écran pendant le noir", () => {
    const lyre = frontLyre();
    const patch = patchWith(lyre);
    const sansRetrait = run({ patch, frame: frame({ withdrawal: 0 }) });
    const retrait = run({ patch, frame: frame({ withdrawal: 1 }) });
    const hit = hitOnWall(retrait, lyre.placement, patch.screen.center.z);

    expect(retrait[0]).not.toBe(sansRetrait[0]);
    expect(hit).not.toBeNull();
    expect(Math.abs((hit?.x ?? Infinity) - patch.screen.center.x)).toBeLessThanOrEqual(
      patch.screen.width / 2 + 0.01,
    );
    expect(Math.abs((hit?.y ?? Infinity) - patch.screen.center.y)).toBeLessThanOrEqual(
      patch.screen.height / 2 + 0.01,
    );
  });

  test("le mélange suit le poids des paroles au lieu de sauter", () => {
    const patch = patchWith(frontLyre());
    const mi = run({ patch, frame: frame({ chorus: 0.5 }) });
    const plein = run({ patch, frame: frame({ chorus: 1 }) });
    const rien = run({ patch, frame: frame({ chorus: 0 }) });

    // À mi-refrain, la cible est entre la piste et l'écran : le couple pan/tilt
    // n'est ni celui du balayage, ni celui du show plein.
    expect([mi[0], mi[1]]).not.toEqual([plein[0], plein[1]]);
    expect([mi[0], mi[1]]).not.toEqual([rien[0], rien[1]]);
  });

  test("répartit les têtes sur la largeur orientée de l'écran", () => {
    function lyreAt(id: string, address: number): Fixture {
      return fixture(id, "lyre", [
        { address, fn: "pan" },
        { address: address + 1, fn: "tilt" },
      ], {
        placement: {
          position: { x: 0, y: 3, z: 4 },
          orientation: { panZeroDeg: -180, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
          invert: { pan: false, tilt: false },
        },
      });
    }

    const first = lyreAt("a", 1);
    const second = lyreAt("b", 3);
    const patch = patchWith(first, second);
    patch.screen = { center: { x: 0, y: 2, z: -2.5 }, width: 2, height: 1.125, yawDeg: 90 };

    const univers = run({ patch, frame: frame({ chorus: 1 }) });
    // Écran tourné à 90° : sa largeur part dans l'axe z, pas dans x. Les têtes
    // gardent donc le même pan et se répartissent par leur tilt, tout en
    // continuant leur figure à l'intérieur de la largeur de l'écran.
    const decode = (index: number): { pan: number; tilt: number } => {
      const lyre = index === 0 ? first : second;
      const panDeg =
        lyre.placement.orientation.panZeroDeg +
        ((univers[index * 2] ?? 0) / 255) * lyre.placement.orientation.panRangeDeg;
      const tiltDeg =
        axisMotorBounds(lyre.placement.orientation, "tilt").minDeg +
        ((univers[index * 2 + 1] ?? 0) / 255) * lyre.placement.orientation.tiltRangeDeg;
      return { pan: panDeg, tilt: tiltDeg };
    };
    const left = decode(0);
    const right = decode(1);
    expect(Math.abs(left.pan - right.pan)).toBeLessThanOrEqual(1);
    // Avec la plage de tilt signée, l'écart mesuré entre les deux têtes vaut
    // 1,41° : c'est l'angle que sous-tend la demi-largeur de l'écran depuis
    // 6,5 m, pas une régression de la répartition. Le seuil garde une marge
    // sous cette valeur sans masquer un figement à zéro.
    expect(Math.abs(left.tilt - right.tilt)).toBeGreaterThan(1.2);

    [left, right].forEach(({ pan, tilt }) => {
      const panRad = (pan * Math.PI) / 180;
      const tiltRad = (tilt * Math.PI) / 180;
      const dy = Math.sin(tiltRad);
      expect(Math.abs(dy)).toBeGreaterThan(1e-6);
      const ratio = (2 - 3) / dy;
      const z = 4 + Math.cos(tiltRad) * Math.cos(panRad) * ratio;
      expect(z).toBeGreaterThanOrEqual(-3.5);
      expect(z).toBeLessThanOrEqual(-1.5);
    });
  });
  test("une seule tête mobile reçoit aussi le kick du côté opposé", () => {
    const solo = fixture("solo", "wash-mobile", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
      { address: 3, fn: "rouge" },
      { address: 4, fn: "vert" },
      { address: 5, fn: "bleu" },
      { address: 6, fn: "dimmer" },
    ], { placement: { ...placement({ x: -3, y: 3, z: -3 }) } });
    const patch = patchWith(solo);

    const normal = run({ patch, frame: frame({ beatIndex: 21, beatGap: 0.8, beatAge: 0 }) });
    const double = run({
      patch,
      frame: frame({
        beatIndex: 21,
        beatGap: 0.2,
        beatGapAverage: 0.5,
        beatAge: 0,
        beat: 1,
        bass: 0.8,
      }),
    });

    expect(double[5]).toBeGreaterThan(normal[5] ?? 0);
  });
});

describe("direct : effets d'ambiance", () => {
  function staticWash(id: string, address: number, x: number): Fixture {
    return fixture(id, "wash-fixe", [
      { address, fn: "rouge" },
      { address: address + 1, fn: "vert" },
      { address: address + 2, fn: "bleu" },
      { address: address + 4, fn: "dimmer" },
    ], { placement: { ...placement({ x, y: 3, z: -4 }) } });
  }

  test("le chenillard n'allume pas deux appareils en même temps", () => {
    const left = staticWash("gauche", 1, -3);
    const right = staticWash("droite", 20, 3);
    // Période de chenillard : le motif arrive au rang 3 des effets.
    const univers = run({
      patch: patchWith(left, right),
      frame: frame({ beatIndex: 10, beatPhase: 0.25, energy: 0.8, seed: 1 }),
    });

    expect(univers[4]).not.toBe(univers[23]);
  });

  test("une seule tête hors du centre pulse sur le temps, pas à contretemps", () => {
    // Appareil placé à gauche de la salle : sans correction, la crête du
    // chenillard tomberait entre deux temps.
    const patch = patchWith(staticWash("seule", 1, -3));
    // Seul dans la salle, l'appareil joue le vocabulaire solo : on cherche une
    // graine dont le look solo est `pouls`, qui pulse sur le temps.
    const seed = Array.from({ length: 64 }, (_, value) => value).find(
      (value) => soloLookForPhrase(value, 0, 0).name === "pouls",
    );
    expect(seed).toBeDefined();

    const niveau = (beatPhase: number): number => {
      const univers = run({
        patch,
        frame: frame({ beatIndex: 0, beatPhase, seed: seed!, beatAge: Infinity }),
      });
      return univers[4] ?? 0;
    };

    expect(niveau(0)).toBeGreaterThan(niveau(0.5));
  });

  test("une seule tête fixe garde la teinte de l'écran au fil du temps", () => {
    const patch = patchWith(staticWash("seule", 1, 0));
    const early = run({ patch, frame: frame({ t: 10, beatIndex: 2, seed: 4 }) });
    const later = run({ patch, frame: frame({ t: 20, beatIndex: 2, seed: 4 }) });

    // Le niveau peut respirer, la teinte reste celle de l'écran.
    const hueOf = (univers: Uint8Array): number => {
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
    };

    expect(hueOf(early)).toBeCloseTo(hueOf(later), 0);
  });

  test("un moment calme ne garde qu'une source allumée", () => {
    const patch = patchWith(
      staticWash("a", 1, -3),
      staticWash("b", 11, -1),
      staticWash("c", 21, 1),
      staticWash("d", 31, 3),
    );
    const calme = frame({
      energy: 0.8,
      intensity: 1,
      beatIndex: 20,
      beatPhase: 0.25,
      scene: {
        ...frame().scene,
        role: "intro",
        mood: "calme",
        reason: "ouverture",
      },
    });
    const univers = run({ patch, frame: calme });
    const dimmers = [4, 14, 24, 34].map((index) => univers[index] ?? 0);
    const allumes = dimmers.filter((value) => value > 20);

    expect(allumes.length).toBe(1);
    expect(Math.max(...dimmers)).toBeGreaterThan(40);
  });

  test("une seule tête mobile suffit à varier couleur et mouvement", () => {
    const mobile = fixture("wash", "wash-mobile", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
      { address: 3, fn: "rouge" },
      { address: 4, fn: "vert" },
      { address: 5, fn: "bleu" },
      { address: 6, fn: "dimmer" },
    ], {
      placement: {
        position: { x: -3, y: 0, z: 0 },
        orientation: { panZeroDeg: 0, tiltZeroDeg: 90, panRangeDeg: 180, tiltRangeDeg: 180 },
        invert: { pan: false, tilt: false },
      },
    });
    const patch = patchWith(mobile);

    // Graine 4, phrase 0 : le look roue fait tourner couleur et figure.
    const first = run({ patch, frame: frame({ t: 4, beatIndex: 2, seed: 4 }) });
    const second = run({ patch, frame: frame({ t: 12, beatIndex: 3, seed: 4 }) });

    expect([first[0], first[1], first[3], first[4], first[5]]).not.toEqual([
      second[0],
      second[1],
      second[3],
      second[4],
      second[5],
    ]);
  });
});

describe("direct : duo de têtes mobiles", () => {
  function sideWash(id: string, address: number, x: number): Fixture {
    return fixture(id, "wash-mobile", [
      { address, fn: "pan" },
      { address: address + 1, fn: "tilt" },
      { address: address + 2, fn: "dimmer" },
    ], {
      placement: {
        position: { x, y: 0, z: 0 },
        orientation: { panZeroDeg: -180, tiltZeroDeg: 90, panRangeDeg: 360, tiltRangeDeg: 180 },
        invert: { pan: false, tilt: false },
      },
    });
  }

  test("les deux têtes d'un duo suivent la figure du cue sans se confondre", () => {
    const first = sideWash("a", 1, -5);
    const second = sideWash("b", 4, 5);
    const patch = patchWith(first, second);
    const cue: ShowCue = {
      index: 0,
      start: 0,
      end: 20,
      section: null,
      group: null,
      role: "couplet",
      mood: "pulse",
      reason: "section",
      intent: { energy: 0.7, contrast: 0.5, focus: "salle", color: "track" },
      colors: [{ start: 0, end: 20, role: "dominante" }],
      gestures: [{ level: "4", start: 0, end: 20, kind: "tenir", intensity: 0.7 }],
      looks: [
        {
          start: 0,
          end: 20,
          phraseIndex: 0,
          look: "coupe",
          solo: "pose",
          movement: "balayage",
        },
      ],
      safety: { flash: 1, strobe: 1, white: true, motion: true },
      rhythm: { theme: "couplet", motifs: ["kick"], startBar: 0 },
      rests: [],
      sceneIndex: 0,
    };
    const firstWindowStart = run({ patch, frame: frame({ beatIndex: 0, cue }) });
    const firstWindowLater = run({ patch, frame: frame({ beatIndex: 2, cue }) });
    const secondWindowStart = run({ patch, frame: frame({ beatIndex: 8, cue }) });
    const secondWindowLater = run({ patch, frame: frame({ beatIndex: 10, cue }) });

    // Première moitié : la première tête mène et balaie, la seconde tient sa
    // réponse. Seconde moitié : les rôles s'échangent et c'est la seconde qui
    // balaie pendant que la première tient.
    const firstLeaderPanDelta = Math.abs((firstWindowLater[0] ?? 0) - (firstWindowStart[0] ?? 0));
    const firstResponderPanDelta = Math.abs(
      (firstWindowLater[3] ?? 0) - (firstWindowStart[3] ?? 0),
    );
    const secondLeaderPanDelta = Math.abs(
      (secondWindowLater[3] ?? 0) - (secondWindowStart[3] ?? 0),
    );
    const secondResponderPanDelta = Math.abs(
      (secondWindowLater[0] ?? 0) - (secondWindowStart[0] ?? 0),
    );
    expect(firstLeaderPanDelta).toBeGreaterThan(8);
    expect(firstResponderPanDelta).toBeLessThanOrEqual(2);
    expect(secondLeaderPanDelta).toBeGreaterThan(8);
    expect(secondResponderPanDelta).toBeLessThanOrEqual(2);
    expect([firstWindowStart[0], firstWindowStart[1]]).not.toEqual([
      firstWindowStart[3],
      firstWindowStart[4],
    ]);
  });
});

describe("direct : kicks doublés", () => {
  function washAt(id: string, address: number, x: number, role?: "accent"): Fixture {
    const result = fixture(id, "wash-fixe", [
      { address, fn: "rouge" },
      { address: address + 1, fn: "vert" },
      { address: address + 2, fn: "bleu" },
      { address: address + 3, fn: "blanc" },
      { address: address + 4, fn: "dimmer" },
      { address: address + 5, fn: "strobe" },
    ], { placement: { ...placement({ x, y: 3, z: -4 }) } });
    if (role !== undefined) result.role = role;
    return result;
  }

  function doubledFrame(beatIndex: number): FrameState {
    return frame({
      beatIndex,
      beat: 1,
      bass: 0.8,
      beatAge: 0,
      beatGap: 0.25,
      beatGapAverage: 0.5,
    });
  }

  test("le côté frappé s'allume, puis l'autre au kick suivant", () => {
    const left = washAt("gauche", 1, -3);
    const right = washAt("droite", 20, 3);
    const patch = patchWith(left, right);

    // beatIndex pair : côté gauche. Les deux appels sont espacés d'un temps.
    const gauche = run({ patch, frame: doubledFrame(20) });
    const droite = run({ patch, frame: doubledFrame(21) });

    expect(gauche[4]).toBeGreaterThan(gauche[23] ?? 0);
    expect(droite[23]).toBeGreaterThan(droite[4] ?? 0);
  });

  test("un appareil d'accent du côté frappé part en blanc", () => {
    const left = washAt("gauche", 1, -3, "accent");
    const right = washAt("droite", 20, 3, "accent");
    const patch = patchWith(left, right);

    const univers = run({ patch, frame: doubledFrame(20) });

    expect(univers[4]).toBeGreaterThan(200);
    expect(univers[23]).toBeLessThan(40);
    // Le côté frappé est blanc, pas coloré.
    expect(univers[0]).toBe(0);
    expect(univers[1]).toBe(0);
    expect(univers[2]).toBe(0);
    expect(univers[3]).toBe(255);
  });

  test("les accents de l'écran se répondent en ping-pong sur les temps", () => {
    const left = washAt("gauche", 1, -3, "accent");
    const right = washAt("droite", 20, 3, "accent");
    const patch = patchWith(left, right);
    const beat = (beatIndex: number) =>
      frame({ beatIndex, beat: 1, bass: 0, beatAge: Infinity, drop: 0, beatGap: 0 });

    const pair = run({ patch, frame: beat(20) });
    const impair = run({ patch, frame: beat(21) });

    expect(pair[4]).toBeGreaterThan(pair[23] ?? 0);
    expect(impair[23]).toBeGreaterThan(impair[4] ?? 0);
  });
});

describe("direct : strobe de drop", () => {
  function strobeWash(): Fixture {
    return fixture("a", "wash-fixe", [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "vert" },
      { address: 3, fn: "bleu" },
      { address: 4, fn: "blanc" },
      { address: 5, fn: "dimmer" },
    ]);
  }

  function dropFrame(t: number): FrameState {
    const base = frame({ t, seed: 1, drop: 1, dropAge: 0, intensity: 1.2, energy: 0.8 });
    return {
      ...base,
      scene: { ...base.scene, role: "drop", reason: "drop", mood: "explosif" },
    };
  }

  test("un appareil sans canal strobe est haché au dimmer", () => {
    const patch = patchWith(strobeWash());
    // Phase d'accent : le noir et le blanc du drop sont passés, le strobe bat.
    const age = TUNING.dropBlackoutSec + TUNING.dropWhiteSec + 0.05;
    let ouvert: Uint8Array | null = null;
    let ferme: Uint8Array | null = null;
    // L'âge avance avec le temps pour garder le même style de drop.
    for (let trame = 0; trame < TUNING.dmxRefreshHz; trame += 1) {
      const t = trame / TUNING.dmxRefreshHz;
      const f = { ...dropFrame(t), dropAge: age + t };
      const state = strobeFor(f, settings({ flashes: 1.5 }));
      if (!state.active || state.blackout) continue;
      const univers = run({ patch, frame: f, settings: settings({ flashes: 1.5 }) });
      if (state.gate === 1 && (univers[4] ?? 0) > 0) ouvert = univers;
      if (state.gate === 0 && (univers[4] ?? 0) === 0) ferme = univers;
      if (ouvert !== null && ferme !== null) break;
    }

    expect(ouvert).not.toBeNull();
    expect(ferme).not.toBeNull();
  });

  test("le blanc de drop allume les trois composantes sans canal blanc", () => {
    const rgb = fixture("rgb", "wash-fixe", [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "vert" },
      { address: 3, fn: "bleu" },
      { address: 4, fn: "dimmer" },
    ]);
    const univers = run({
      patch: patchWith(rgb),
      frame: { ...dropFrame(0), dropAge: TUNING.dropBlackoutSec + 0.05 },
      settings: settings({ flashes: 1.5 }),
    });

    expect(univers[0]).toBeGreaterThan(0);
    expect(univers[1]).toBeGreaterThan(0);
    expect(univers[2]).toBeGreaterThan(0);
  });

  test("un appareil à canal strobe garde son dimmer et reçoit la fréquence", () => {
    const lyre = fixture("lyre", "lyre", [
      { address: 1, fn: "dimmer" },
      { address: 2, fn: "strobe" },
    ]);
    const univers = run({
      patch: patchWith(lyre),
      frame: {
        ...dropFrame(0),
        dropAge: TUNING.dropBlackoutSec + TUNING.dropWhiteSec + 0.05,
      },
      settings: settings({ flashes: 1.5 }),
    });

    expect(univers[0]).toBeGreaterThan(0);
    expect(univers[1]).toBeGreaterThan(0);
  });
});

describe("direct : règles d'écriture", () => {  test("deux appels identiques donnent les mêmes octets", () => {
    const input = {
      frame: frame(),
      settings: settings(),
      patch: patchWith(rgbwWash("b", 1), rgbwWash("a", 11)),
    };

    expect([...direct(input)]).toEqual([...direct(input)]);
  });

  test("l'ordre du patch ne change pas l'univers", () => {
    const a = rgbwWash("a", 1);
    const b = rgbwWash("b", 11);

    expect([...direct({ frame: frame(), settings: settings(), patch: patchWith(a, b) })]).toEqual([
      ...direct({ frame: frame(), settings: settings(), patch: patchWith(b, a) }),
    ]);
  });

  test("deux canaux d'appareils différents sur une même adresse lèvent une erreur", () => {
    const patch = patchWith(
      fixture("a", "wash-fixe", [{ address: 1, fn: "dimmer" }]),
      fixture("b", "wash-fixe", [{ address: 1, fn: "dimmer" }]),
    );

    expect(() => run({ patch })).toThrow();
  });

  test("une adresse hors de 1..512 lève une erreur", () => {
    const patch = patchWith(fixture("a", "wash-fixe", [{ address: 513, fn: "dimmer" }]));

    expect(() => run({ patch })).toThrow();
  });

  test("les entrées ne sont pas modifiées", () => {
    const f = frame();
    const patch = patchWith(rgbwWash("b", 1), rgbwWash("a", 11));
    const beforeFrame = structuredClone(f);
    const beforePatch = structuredClone(patch);

    direct({ frame: f, settings: settings(), patch });

    expect(f).toEqual(beforeFrame);
    expect(patch).toEqual(beforePatch);
  });

  test("min, max et inversion sont appliqués à chaque canal", () => {
    const zero = frame({ intensity: 0, energy: 0 });
    const univers = run({
      patch: patchWith(
        fixture("a", "wash-fixe", [
          { address: 1, fn: "dimmer", min: 100, max: 200 },
          { address: 2, fn: "blanc", invert: true },
        ]),
      ),
      frame: zero,
    });

    expect(univers[0]).toBeGreaterThanOrEqual(100);
    expect(univers[0]).toBeLessThanOrEqual(200);
    // Appareil seul : le plancher de présence garde un niveau non nul même à
    // énergie nulle, et le canal blanc inversé vaut son complémentaire.
    expect(univers[1]).toBe(255 - Math.round(255 * expectedDimmer01(zero)));
  });

  test("toutes les valeurs écrites restent dans 0..255", () => {
    const univers = run({
      patch: patchWith(
        rgbwWash("a", 1),
        fixture("b", "wash-fixe", [{ address: 20, fn: "dimmer", min: 0, max: 300 }]),
      ),
    });

    for (const value of univers) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(255);
    }
  });
});

/**
 * Propriétés de l'issue #153 : les huit règles du directeur, sur 200 cas tirés
 * d'un générateur déterministe.
 *
 * Le générateur ne lit ni `Math.random` ni l'horloge. Un échec pointe donc
 * toujours le même cas, et la même graine reproduit la même salle.
 */
const CAS = 200;

/** Générateur pseudo-aléatoire déterministe (mulberry32), graine explicite. */
function rngFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface GeneratedCase {
  frame: FrameState;
  patch: Patch;
  settings: RenderSettings;
}

/** Patch valide varié : un strobe, puis zéro à deux autres gabarits. */
function generatedPatch(random: () => number): Patch {
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const fixtures: Fixture[] = [];
  let address = 1 + Math.floor(random() * 5);

  // Le strobe est toujours présent : les propriétés 4 et 5 portent sur un
  // canal qui doit exister, sinon elles passeraient à vide.
  const strobeTemplate = TEMPLATES.find((template) => template.id === "strobe-2ch");
  if (strobeTemplate === undefined) throw new Error("gabarit strobe absent");
  fixtures.push(instantiateTemplate(strobeTemplate, address, "strobe-0"));
  address += strobeTemplate.channels.length + Math.floor(random() * 4);

  const extra = Math.floor(random() * 3);
  for (let index = 0; index < extra; index += 1) {
    const template = pick(TEMPLATES);
    if (address + template.channels.length - 1 > 512) break;
    fixtures.push(instantiateTemplate(template, address, `appareil-${index + 1}`));
    address += template.channels.length + Math.floor(random() * 4);
  }

  return patchWith(...fixtures);
}

function generatedFrame(random: () => number): FrameState {
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const age = (): number => pick([Infinity, 0, 0.02, 0.08, 0.2, 0.45, 1]);

  return frame({
    palette: palette({
      hue: random() * 360,
      accent: random() * 360,
      saturation: random(),
      lightness: random(),
      spread: random() * 90,
    }),
    intensity: random() * 2,
    energy: random(),
    chorus: random() < 0.5 ? undefined : random(),
    build: random(),
    drop: random(),
    beatIndex: Math.floor(random() * 4096),
    beatAge: age(),
    dropAge: age(),
    surge: random(),
  });
}

function generatedSettings(random: () => number): RenderSettings {
  const flashes = [0, 0.3, 0.9, 1.5][Math.floor(random() * 4)]!;
  return settings({
    flashes,
    reduced: random() < 0.2,
    blackout: random() < 0.1,
  });
}

const CASES: GeneratedCase[] = Array.from({ length: CAS }, (_, index) => {
  const random = rngFrom(index * 7919 + 17);
  return {
    frame: generatedFrame(random),
    patch: generatedPatch(random),
    settings: generatedSettings(random),
  };
});

/** Indices d'univers des canaux de strobe d'un patch. */
function strobeBytes(patch: Patch): number[] {
  const bytes: number[] = [];
  for (const fixture of patch.fixtures) {
    for (const channel of fixture.channels) {
      if (channel.fn === "strobe") bytes.push(channel.address - 1);
    }
  }
  return bytes;
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    const swap = copy[index]!;
    copy[index] = copy[other]!;
    copy[other] = swap;
  }
  return copy;
}

describe("direct : propriétés sur 200 cas générés", () => {
  test("P1 · renvoie toujours exactement 512 octets", () => {
    for (const { frame: f, patch, settings: s } of CASES) {
      expect(direct({ frame: f, patch, settings: s }).length).toBe(512);
    }
  });

  test("P2 · tous les octets sont des entiers dans 0..255", () => {
    for (const { frame: f, patch, settings: s } of CASES) {
      for (const value of direct({ frame: f, patch, settings: s })) {
        expect(Number.isInteger(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(255);
      }
    }
  });

  test("P3 · blackout éteint les dimmers et garde les moteurs", () => {
    for (const { frame: f, patch, settings: s } of CASES) {
      const univers = direct({ frame: f, patch, settings: { ...s, blackout: true } });
      const normal = direct({ frame: f, patch, settings: { ...s, blackout: false } });

      expect(univers.length).toBe(512);
      for (const fixture of patch.fixtures) {
        const hasDimmer = fixture.channels.some((channel) => channel.fn === "dimmer");
        for (const channel of fixture.channels) {
          const index = channel.address - 1;
          if (channel.fn === "dimmer" || channel.fn === "strobe") {
            expect(univers[index]).toBe(0);
          } else if (!hasDimmer && ["rouge", "vert", "bleu", "blanc"].includes(channel.fn)) {
            expect(univers[index]).toBe(0);
          } else if (["pan", "tilt", "pan-fin", "tilt-fin"].includes(channel.fn)) {
            expect(univers[index]).toBe(normal[index]);
          }
        }
      }
    }
  });

  test("P4 · reduced implique strobe = 0 sur tous les canaux", () => {
    for (const { frame: f, patch, settings: s } of CASES) {
      const univers = direct({ frame: f, patch, settings: { ...s, reduced: true } });

      for (const index of strobeBytes(patch)) expect(univers[index]).toBe(0);
    }
  });

  test("P5 · flashes = 0 implique strobe = 0 sur tous les canaux", () => {
    for (const { frame: f, patch, settings: s } of CASES) {
      const univers = direct({ frame: f, patch, settings: { ...s, flashes: 0 } });

      for (const index of strobeBytes(patch)) expect(univers[index]).toBe(0);
    }
  });

  test("P6 · deux appels avec les mêmes entrées sont identiques", () => {
    for (const { frame: f, patch, settings: s } of CASES) {
      const first = direct({ frame: f, patch, settings: s });
      const second = direct({ frame: f, patch, settings: s });

      expect([...first]).toEqual([...second]);
    }
  });

  test("P7 · direct ne modifie ni frame, ni patch, ni settings", () => {
    for (const { frame: f, patch, settings: s } of CASES) {
      const beforeFrame = structuredClone(f);
      const beforePatch = structuredClone(patch);
      const beforeSettings = structuredClone(s);

      direct({ frame: f, patch, settings: s });

      expect(f).toEqual(beforeFrame);
      expect(patch).toEqual(beforePatch);
      expect(s).toEqual(beforeSettings);
    }
  });

  test("P8 · le résultat ne dépend pas de l'ordre d'itération des appareils", () => {
    CASES.forEach(({ frame: f, patch, settings: s }, index) => {
      const random = rngFrom(index + 4242);
      const reversed = { ...patch, fixtures: [...patch.fixtures].reverse() };
      const mixed = { ...patch, fixtures: shuffled(patch.fixtures, random) };

      const référence = direct({ frame: f, patch, settings: s });
      expect([...direct({ frame: f, patch: reversed, settings: s })]).toEqual([...référence]);
      expect([...direct({ frame: f, patch: mixed, settings: s })]).toEqual([...référence]);
    });
  });

  test("le générateur produit bien des strobes et des appareils mobiles", () => {
    // Sans cette garde, P4 et P5 passeraient sur des univers sans canal strobe.
    expect(CASES.some(({ patch }) => strobeBytes(patch).length > 0)).toBe(true);
    expect(
      CASES.some(({ patch }) =>
        patch.fixtures.some((fixture) =>
          fixture.channels.some((channel) => channel.fn === "pan"),
        ),
      ),
    ).toBe(true);
  });
});

describe("repos et retraits planifiés dans le directeur", () => {
  function singleDimmer(): Patch {
    return patchWith(fixture("par", "wash-fixe", [{ address: 1, fn: "dimmer" }]));
  }

  test("un repos ou un retrait baisse le dimmer, l'impact le retrouve", () => {
    const patch = singleDimmer();
    const base = run({ patch, frame: frame() })[0] ?? 0;
    const repos = run({ patch, frame: frame({ rest: 0.9 }) })[0] ?? 0;
    const retrait = run({ patch, frame: frame({ withdrawal: 0.9 }) })[0] ?? 0;
    const impact = run({ patch, frame: frame({ rest: 0, withdrawal: 0 }) })[0] ?? 0;

    expect(repos).toBeLessThan(base);
    expect(retrait).toBeLessThan(base);
    expect(impact).toBe(base);
  });

  test("le mode réduit et le blackout gardent leur priorité", () => {
    const patch = singleDimmer();
    const reduced = run({
      patch,
      settings: settings({ reduced: true }),
      frame: frame({ rest: 1, withdrawal: 1 }),
    });
    const reducedPlain = run({
      patch,
      settings: settings({ reduced: true }),
      frame: frame(),
    });
    expect(reduced[0]).toBe(reducedPlain[0]);

    const blackout = run({
      patch,
      settings: settings({ blackout: true }),
      frame: frame({ rest: 1, withdrawal: 1 }),
    });
    const blackoutPlain = run({
      patch,
      settings: settings({ blackout: true }),
      frame: frame(),
    });
    expect(blackout[0]).toBe(blackoutPlain[0]);
    expect(blackout[0]).toBe(0);
  });
});

describe("sortie de fin de morceau", () => {
  test("la salle s'éteint avec la sortie de la projection", () => {
    const ambient = rgbwWash("ambiance", 1);
    const accent = rgbwWash("accent", 11);
    accent.role = "accent";
    const patch = patchWith(ambient, accent);
    const light = (f: FrameState): Uint8Array =>
      direct({
        frame: f,
        patch,
        settings: settings({ flashes: 1.5 }),
      });
    const full = light(frame({ outro: 1, energy: 0.8, intensity: 1.2, drop: 0.6 }));
    const half = light(frame({ outro: 0.5, energy: 0.8, intensity: 1.2, drop: 0.6 }));
    const dark = light(frame({ outro: 0, energy: 0.8, intensity: 1.2, drop: 0.6 }));

    const dimmerIndex = (fixture: Fixture): number =>
      (fixture.channels.find((channel) => channel.fn === "dimmer")?.address ?? 1) - 1;
    expect(half[dimmerIndex(ambient)]).toBeGreaterThan(0);
    expect(half[dimmerIndex(ambient)]!).toBeLessThan(full[dimmerIndex(ambient)]!);
    expect(dark[dimmerIndex(ambient)]).toBe(0);
    expect(dark[dimmerIndex(accent)]).toBe(0);
    for (const fixture of patch.fixtures) {
      for (const channel of fixture.channels) {
        expect(dark[channel.address - 1], `${fixture.id}/${channel.fn}`).toBe(0);
      }
    }
  });

  test("la veilleuse tient la salle à faible niveau sans rallumer le strobe", () => {
    const template = TEMPLATES.find((item) => item.id === "strobe-2ch");
    if (template === undefined) throw new Error("gabarit strobe absent");
    const strobe = instantiateTemplate(template, 11, "strobe");
    const ambient = rgbwWash("ambiance", 1);
    const patch = patchWith(strobe, ambient);
    const eteint = direct({
      frame: frame({ outro: 0, veilleuse: 0 }),
      patch,
      settings: settings({ flashes: 1.5 }),
    });
    const veille = direct({
      frame: frame({ outro: 0, veilleuse: 0.12, drop: 1, dropAge: 0, beat: 1 }),
      patch,
      settings: settings({ flashes: 1.5 }),
    });
    const dimmerIndex = (ambient.channels.find((channel) => channel.fn === "dimmer")?.address ?? 5) - 1;
    const strobeIndex = (strobe.channels.find((channel) => channel.fn === "strobe")?.address ?? 2) - 1;
    expect(eteint[dimmerIndex]).toBe(0);
    expect(veille[dimmerIndex]).toBeGreaterThan(0);
    expect(veille[dimmerIndex]).toBeLessThan(255);
    expect(veille[strobeIndex]).toBe(0);
  });

  test("la veilleuse parque les têtes mobiles au centre au lieu de les faire viser", () => {
    const lyre = fixture("lyre", "lyre", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
    ], {
      placement: {
        position: { x: 0, y: 3, z: -4 },
        orientation: { panZeroDeg: -180, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
        invert: { pan: false, tilt: false },
      },
    });
    const patch = patchWith(lyre);
    const activeA = direct({ patch, settings: settings(), frame: frame({ beatIndex: 0, beatPhase: 0 }) });
    const activeB = direct({ patch, settings: settings(), frame: frame({ beatIndex: 2, beatPhase: 0.5 }) });
    const standbyA = direct({
      patch,
      settings: settings(),
      frame: frame({ beatIndex: 0, beatPhase: 0, outro: 0, veilleuse: 0.12 }),
    });
    const standbyB = direct({
      patch,
      settings: settings(),
      frame: frame({ beatIndex: 2, beatPhase: 0.5, outro: 0, veilleuse: 0.12 }),
    });
    expect([activeA[0], activeA[1]]).not.toEqual([activeB[0], activeB[1]]);
    expect([standbyA[0], standbyA[1]]).toEqual([standbyB[0], standbyB[1]]);
  });

  test("la veilleuse coupe le strobe logiciel d'un appareil sans canal strobe", () => {
    const wash = rgbwWash("ambiance", 1);
    const patch = patchWith(wash);
    const scene = {
      ...frame().scene,
      role: "drop",
      reason: "drop",
      mood: "explosif",
    } as FrameState["scene"];
    const echantillon = (t: number): FrameState =>
      frame({
        t,
        outro: 0,
        veilleuse: 0.12,
        drop: 1,
        dropAge: 0.05,
        beat: 1,
        bass: 1,
        energy: 1,
        beatPhase: 0,
        scene,
      });
    const reglages = settings({ flashes: 1.5 });
    // Précondition : sans veilleuse, ce morceau déclenche bien un strobe.
    expect(strobeFor(echantillon(0.02), reglages).active).toBe(true);
    const dimmerIndex = (wash.channels.find((channel) => channel.fn === "dimmer")?.address ?? 5) - 1;
    // Sur plusieurs instants dont certains tombent porte fermée, le niveau reste
    // celui, fixe, de la veilleuse : aucun hachage de strobe logiciel.
    for (const t of [0.02, 0.04, 0.06, 0.08, 0.1]) {
      const univers = direct({ frame: echantillon(t), patch, settings: reglages });
      expect(univers[dimmerIndex]).toBe(Math.round(255 * 0.12));
    }
  });

  test("le strobe s'arrête dès le début de la descente", () => {
    const template = TEMPLATES.find((item) => item.id === "strobe-2ch");
    if (template === undefined) throw new Error("gabarit strobe absent");
    const strobe = instantiateTemplate(template, 1, "strobe");
    const ambient = rgbwWash("ambiance", 11);
    const patch = patchWith(strobe, ambient);
    const f = frame({ outro: 0.5, drop: 1, dropAge: 0, beat: 1 });
    const univers = direct({ frame: f, patch, settings: settings({ flashes: 1.5 }) });
    const strobeIndex = (strobe.channels.find((channel) => channel.fn === "strobe")?.address ?? 2) - 1;
    expect(univers[strobeIndex]).toBe(0);
    const dimmerIndex = (ambient.channels.find((channel) => channel.fn === "dimmer")?.address ?? 15) - 1;
    expect(univers[dimmerIndex]).toBeGreaterThan(0);
  });
});

describe("direct : plafonds de la partition (#272)", () => {
  function flatCue(flash: number): ScoreCue {
    return {
      index: 0,
      start: 0,
      end: 20,
      section: null,
      group: null,
      role: "couplet",
      mood: "pulse",
      reason: "cycle",
      intent: { energy: 0.8, contrast: 0.5, focus: "salle", color: "track" },
      colors: [{ start: 0, end: 20, role: "dominante" }],
      gestures: [],
      looks: [],
      safety: { flash, strobe: 1, white: true, motion: true },
      rhythm: { theme: "couplet", motifs: ["silence"], startBar: 0 },
      rests: [],
      sceneIndex: 0,
    };
  }

  test("le plafond de flash du cue calme les accents de la salle", () => {
    const fixture = rgbwWash("w", 1);
    const base = frame({
      beat: 1,
      bass: 0.8,
      beatAge: 0,
      dropAge: Infinity,
      beatGap: Infinity,
    });
    const full = run({
      patch: patchWith(fixture),
      frame: { ...base, cue: flatCue(1) },
      settings: settings({ flashes: 1.5 }),
    });
    const calm = run({
      patch: patchWith(fixture),
      frame: { ...base, cue: flatCue(0.25) },
      settings: settings({ flashes: 1.5 }),
    });
    expect(full[4]).toBeGreaterThan(calm[4] ?? 0);
    expect(calm[4]).toBeGreaterThanOrEqual(0);
  });

  test("un cue sans strobe garde le canal strobe éteint", () => {
    const stroboscope = fixture("s", "strobe", [{ address: 1, fn: "strobe" }]);
    const base = frame({
      beat: 1,
      beatAge: 0,
      beatInBar: 0,
      barIndex: 0,
      beatPhase: 0,
      chorus: 1,
      dropAge: Infinity,
      beatGap: Infinity,
    });
    const full = run({
      patch: patchWith(stroboscope),
      frame: {
        ...base,
        cue: { ...flatCue(1), rhythm: { theme: "refrain", motifs: ["kick"], startBar: 0 } },
      },
      settings: settings({ flashes: 1.5 }),
    });
    const blocked = run({
      patch: patchWith(stroboscope),
      frame: {
        ...base,
        cue: {
          ...flatCue(1),
          safety: { flash: 1, strobe: 0, white: false, motion: false },
          rhythm: { theme: "refrain", motifs: ["kick"], startBar: 0 },
        },
      },
      settings: settings({ flashes: 1.5 }),
    });
    expect(full[0]).toBeGreaterThan(0);
    expect(blocked[0]).toBe(0);
  });
});

describe("direct : look lu dans le cue de la partition", () => {
  function cueOf(steps: CueLookStep[], role: ShowCue["role"] = "refrain"): ShowCue {
    return {
      index: 0,
      start: steps[0]?.start ?? 0,
      end: steps[steps.length - 1]?.end ?? 20,
      section: null,
      group: null,
      role,
      mood: "explosif",
      reason: "ouverture",
      intent: { energy: 0.8, contrast: 0.7, focus: "ecran", color: "accent" },
      colors: [{ start: 0, end: 20, role: "accent" }],
      gestures: [],
      looks: steps,
      variation: null,
      safety: { flash: 1, strobe: 1, white: true, motion: true },
      rhythm: { theme: "refrain", motifs: ["kick"], startBar: 0 },
      rests: [],
      sceneIndex: 0,
    };
  }

  function cueStep(overrides: Partial<CueLookStep> = {}): CueLookStep {
    return {
      start: 0,
      end: 20,
      phraseIndex: 0,
      look: "coupe",
      solo: "pose",
      movement: "balayage",
      ...overrides,
    };
  }

  function washes(): [Fixture, Fixture] {
    const left = rgbwWash("gauche", 1);
    const right = rgbwWash("droite", 11);
    left.placement = { ...left.placement, position: { x: -3, y: 3, z: -4 } };
    right.placement = { ...right.placement, position: { x: 3, y: 3, z: -4 } };
    return [left, right];
  }

  test("l'accent de côté n'est posé que pendant l'ouverture d'accent du cue", () => {
    const patch = patchWith(...washes());
    const base = {
      beatIndex: 3,
      seed: 2,
      palette: palette({ hue: 0, accent: 120, saturation: 1 }),
    };
    const steps = [cueStep({ look: "nappe" })];
    const dominant = cueOf(steps);
    dominant.colors = [{ start: 0, end: 20, role: "dominante" }];
    const opening = cueOf(steps);
    opening.colors = [
      { start: 0, end: 2, role: "accent" },
      { start: 2, end: 20, role: "dominante" },
    ];

    const pendant = run({ frame: frame({ ...base, t: 1, cue: opening }), patch });
    const apres = run({ frame: frame({ ...base, t: 10, cue: opening }), patch });
    const jamais = run({ frame: frame({ ...base, t: 10, cue: dominant }), patch });

    expect(hueOf(pendant, 10)).toBeCloseTo(120, 0);
    expect(hueOf(apres, 10)).toBeCloseTo(0, 0);
    expect(hueOf(jamais, 10)).toBeCloseTo(0, 0);
  });

  test("le cue remplace le tirage par graine pour le look d'ambiance", () => {
    const patch = patchWith(...washes());
    const cue = cueOf([cueStep({ look: "coupe" })]);
    const premier = run({ frame: frame({ seed: 1, cue }), patch });
    const second = run({ frame: frame({ seed: 2, cue }), patch });

    expect([...second]).toEqual([...premier]);
    expect([...premier].some((value) => value !== 0)).toBe(true);
  });

  test("deux looks du cue donnent deux univers différents", () => {
    const patch = patchWith(...washes());
    const coupe = run({ frame: frame({ cue: cueOf([cueStep({ look: "coupe" })]) }), patch });
    const respiration = run({
      frame: frame({ cue: cueOf([cueStep({ look: "respiration" })]) }),
      patch,
    });

    expect([...coupe]).not.toEqual([...respiration]);
  });

  test("la figure lue dans le cue pilote le mouvement des têtes", () => {
    const aimedPlacement: Fixture["placement"] = {
      position: { x: 0, y: 3, z: -4 },
      orientation: { panZeroDeg: -180, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    };
    const lyre = fixture("lyre", "lyre", [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
    ], { placement: aimedPlacement });
    const patch = patchWith(lyre);
    const balayage = run({
      frame: frame({ beatIndex: 4, cue: cueOf([cueStep({ look: "nappe", movement: "balayage" })]) }),
      patch,
    });
    const cercle = run({
      frame: frame({ beatIndex: 4, cue: cueOf([cueStep({ look: "nappe", movement: "cercle" })]) }),
      patch,
    });

    expect([balayage[0], balayage[1]]).not.toEqual([cercle[0], cercle[1]]);
  });

  test("une lampe seule lit son look solo dans le cue", () => {
    const seule = rgbwWash("seule", 1);
    seule.placement = { ...seule.placement, position: { x: -3, y: 3, z: -4 } };
    const patch = patchWith(seule);
    const base = frame({
      beatIndex: 4,
      beatPhase: 0,
      palette: palette({ hue: 0, accent: 120, saturation: 1 }),
    });
    const pose = run({ patch, frame: { ...base, cue: cueOf([cueStep({ solo: "pose" })]) } });
    const bascule = run({
      patch,
      frame: { ...base, cue: cueOf([cueStep({ solo: "bascule" })]) },
    });

    expect(hueOf(pose, 0)).toBeCloseTo(0, 0);
    expect(hueOf(bascule, 0)).toBeCloseTo(120, 0);
  });

  test("sans cue, le tirage par phrase reste le comportement par défaut", () => {
    const patch = patchWith(...washes());
    const first = run({ frame: frame({ seed: 5, beatIndex: 3 }), patch });
    const second = run({ frame: frame({ seed: 5, beatIndex: 3 }), patch });

    expect([...second]).toEqual([...first]);
    expect(lookForPhrase(4, 0, 0).name).toBe("roue");
    expect(lookForPhrase(5, 0, 0).name).toBe("chenillard");
  });

  test("un cue simple du direct pilote la salle comme un cue de partition", () => {
    const patch = patchWith(...washes());
    const base = {
      beatIndex: 4,
      seed: 2,
      palette: palette({ hue: 0, accent: 120, saturation: 1 }),
    };
    const impact = buildLiveCue({
      music: {
        ...EMPTY_LIVE_MUSIC,
        level: 0.6,
        energy: 0.7,
        drop: 0.8,
        dropAge: 0.05,
        impactStrength: 0.8,
        beatIndex: 4,
      },
      t: 10,
      seed: 2,
    });
    const respiration = buildLiveCue({
      music: {
        ...EMPTY_LIVE_MUSIC,
        level: 0.1,
        energy: 0.1,
        breakdown: true,
        beatIndex: 4,
      },
      t: 10,
      seed: 2,
    });
    const withImpact = run({
      patch,
      frame: frame({ ...base, t: 10, live: true, cue: impact }),
    });
    const again = run({
      patch,
      frame: frame({ ...base, t: 10, live: true, cue: impact }),
    });
    const calm = run({
      patch,
      frame: frame({ ...base, t: 10, live: true, cue: respiration }),
    });
    expect([...again]).toEqual([...withImpact]);
    expect([...calm]).not.toEqual([...withImpact]);
  });
});

describe("canaux réservés", () => {
  test("le show n'écrit jamais sur un canal réservé", () => {
    const template = TEMPLATES.find((item) => item.id === "wash-rgbw-9ch");
    if (template === undefined) throw new Error("gabarit wash mobile absent");
    const wash = instantiateTemplate(template, 1, "wash");
    wash.channels.push(
      { address: 10, fn: "reserve" },
      { address: 11, fn: "reserve" },
    );
    const patch = patchWith(wash);
    const frames = [
      frame(),
      frame({ drop: 1, dropAge: 0.02, beat: 1, energy: 1 }),
      frame({ veilleuse: 0.2, outro: 0.5, beat: 1 }),
      frame({ build: 0.8, buildStrength: 0.8 }),
    ];

    let lit = false;
    for (const instant of frames) {
      const univers = direct({
        frame: instant,
        patch,
        settings: settings({ flashes: 1.5 }),
      });
      expect(univers[9]).toBe(0);
      expect(univers[10]).toBe(0);
      if (univers.some((value) => value > 0)) lit = true;
    }
    expect(lit).toBe(true);
  });
});
