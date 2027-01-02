/**
 * Chorégraphie et calage musical des lyres (chantier 5).
 *
 * Les validations portent sur la salle réelle de Mattia : deux washes mobiles
 * aux murs latéraux (±5, 0, 0), pan 360°, tilt 180°, quatre PAR fixes, zone de
 * rayon 3 et écran (0, 2, -3,98). Les frames passent par `direct()` avec un cue
 * comme en show réel, et les vitesses sont mesurées sur les canaux fins 16 bits.
 */

import { describe, expect, test } from "bun:test";

import {
  angularDeltaDeg,
  axisMotorBounds,
  dmxToDegrees16,
  type Point3,
} from "../../src/core/dmx/aim";
import { compileCue } from "../../src/core/dmx/compiler";
import { direct } from "../../src/core/dmx/director";
import { lookByName, lookNameForRole, ROLE_LOOKBOOKS } from "../../src/core/dmx/looks";
import { ROLE_MOVEMENTS } from "../../src/core/dmx/movements";
import {
  duoLeadWeight,
  mobileAim,
  mobileAimTarget,
} from "../../src/core/dmx/mobileShow";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import { TUNING } from "../../src/core/dmx/tuning";
import type { CueMovementLayer } from "../../src/core/dmx/compiler";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import type { ShowCue } from "../../src/core/score";
import { DEFAULT_SETTINGS } from "../../src/types";

const PALETTE = {
  name: "chorégraphie",
  hue: 200,
  accent: 320,
  spread: 120,
  saturation: 0.8,
  lightness: 0.6,
};

function mobileFixture(
  id: string,
  address: number,
  position: { x: number; z: number },
  sixteenBit = false,
): Fixture {
  const fixture = instantiateTemplate(
    sixteenBit
      ? TEMPLATES.find((entry) => entry.id === "lyre-spot-13ch")!
      : TEMPLATES.find((entry) => entry.id === "wash-rgbw-9ch")!,
    address,
    id,
  );
  fixture.placement.position = { x: position.x, y: 0, z: position.z };
  fixture.placement.mount = "sol";
  fixture.placement.orientation = {
    panZeroDeg: position.x < 0 ? 90 : -90,
    tiltZeroDeg: 16.7,
    panRangeDeg: 360,
    tiltRangeDeg: 180,
  };
  return fixture;
}

function fixedPar(id: string, address: number, x: number, z: number): Fixture {
  const fixture = instantiateTemplate(
    TEMPLATES.find((entry) => entry.id === "par-rgbw-4ch")!,
    address,
    id,
  );
  fixture.placement.position = { x, y: 0, z };
  fixture.placement.mount = "sol";
  fixture.placement.orientation = {
    panZeroDeg: 0,
    tiltZeroDeg: 13.8,
    panRangeDeg: 360,
    tiltRangeDeg: 180,
  };
  fixture.role = "ambiance";
  return fixture;
}

/**
 * Gabarit 16 bits à positions et orientations réelles.
 *
 * La lyre `lyre-spot-13ch` reprend exactement les positions, zéros, courses et
 * vitesses des washes `wash-rgbw-9ch` de la salle, mais ajoute les canaux fins
 * `pan-fin` et `tilt-fin` nécessaires pour mesurer les vitesses sans la
 * quantification 8 bits. Les washes 9 canaux restent couverts par les scans
 * 8 bits du pipeline.
 */
function realisticPatch(
  mobileCount: 1 | 2 | 3 = 2,
  sixteenBit = false,
): Patch {
  const fixed = [
    fixedPar("par-1", 1, -4.5, 3.5),
    fixedPar("par-2", 11, 4.5, 3.5),
    fixedPar("par-3", 21, -4.5, -3.5),
    fixedPar("par-4", 31, 4.5, -3.5),
  ];
  const step = sixteenBit ? 13 : 12;
  const mobiles =
    mobileCount === 1
      ? [mobileFixture("wash-droite", 41, { x: 5, z: 0 }, sixteenBit)]
      : mobileCount === 2
        ? [
            mobileFixture("wash-gauche", 41, { x: -5, z: 0 }, sixteenBit),
            mobileFixture("wash-droite", 41 + step, { x: 5, z: 0 }, sixteenBit),
          ]
        : [
            mobileFixture("wash-gauche-1", 41, { x: -5, z: -1 }, sixteenBit),
            mobileFixture("wash-droite", 41 + step, { x: 5, z: 0 }, sixteenBit),
            mobileFixture("wash-gauche-2", 41 + step * 2, { x: -5, z: 1 }, sixteenBit),
          ];
  return {
    ...createEmptyPatch(),
    zone: { area: { center: { x: 0, z: 0 }, radius: 3 }, dead: null, height: 1.6 },
    screen: {
      center: { x: 0, y: 2, z: -3.98 },
      width: 4.977777777777777,
      height: 2.8,
      yawDeg: 0,
    },
    fixtures: [...fixed, ...mobiles],
  };
}

function makeCue(
  movement: ShowCue["looks"][number]["movement"],
  overrides: Partial<ShowCue> = {},
  start = 0,
  end = 20,
): ShowCue {
  const base: ShowCue = {
    index: 0,
    start,
    end,
    section: null,
    group: null,
    role: "couplet",
    mood: "pulse",
    reason: "section",
    intent: { energy: 0.7, contrast: 0.5, focus: "salle", color: "track" },
    colors: [{ start, end, role: "dominante" }],
    gestures: [{ level: "4", start, end, kind: "tenir", intensity: 0.7 }],
    looks: [
      {
        start,
        end,
        phraseIndex: 0,
        look: "coupe",
        solo: "bascule",
        movement,
      },
    ],
    safety: { flash: 1, strobe: 1, white: true, motion: true },
    rhythm: { theme: "couplet", motifs: ["kick"], startBar: 0 },
    rests: [],
    sceneIndex: 0,
  };
  return { ...base, ...overrides };
}

function frameOf(
  cue: ShowCue,
  t: number,
  overrides: Partial<FrameState> = {},
): FrameState {
  const beat = t * 2;
  const beatIndex = Math.floor(beat + 1e-9);
  const beatPhase = beat - beatIndex;
  const meter = overrides.meterBeats ?? 4;
  const phraseBeats = overrides.phraseBeats ?? meter * 4;
  const phraseIndex = overrides.phraseIndex ?? Math.floor(beatIndex / phraseBeats);
  const beatInPhrase = overrides.beatInPhrase ?? beatIndex % phraseBeats;
  return {
    t,
    width: 128,
    height: 72,
    dpr: 1,
    scene: {
      index: 0,
      start: cue.start,
      end: cue.end,
      family: "beams",
      variant: "tunnel",
      backdrop: "waves",
      palette: PALETTE,
      intensity: 0.8,
      fadeIn: 1,
      fadeOut: 1,
      mood: cue.mood,
      role: cue.role,
      reason: cue.reason,
    },
    palette: PALETTE,
    energy: 0.85,
    bass: 0.8,
    mid: 0.5,
    high: 0.5,
    beat: 0.9,
    beatPhase,
    beatIndex,
    beatGap: 0.5,
    beatGapAverage: 0.5,
    meterBeats: meter,
    barIndex: overrides.barIndex ?? Math.floor(beat / meter),
    beatInBar: overrides.beatInBar ?? (beatIndex % meter),
    phraseIndex,
    beatInPhrase,
    phraseBeats,
    hat: 0,
    hatAge: Infinity,
    snare: 0,
    snareAge: Infinity,
    build: 0,
    buildStrength: 0,
    drop: 0,
    beatAge: 0.05,
    dropAge: Infinity,
    surge: 0,
    intensity: 1,
    alpha: 1,
    reduced: false,
    quality: 1,
    seed: 3,
    frame: 0,
    cue,
    ...overrides,
  } as FrameState;
}

function angles16(univers: Uint8Array, fixture: Fixture): { pan: number; tilt: number } {
  const orientation = fixture.placement.orientation;
  const panBounds = axisMotorBounds(orientation, "pan");
  const tiltBounds = axisMotorBounds(orientation, "tilt");
  const value = (fn: string): number => {
    const slot = fixture.channels.find((channel) => channel.fn === fn);
    return slot === undefined ? 0 : (univers[slot.address - 1] ?? 0);
  };
  return {
    pan: dmxToDegrees16(
      value("pan"),
      value("pan-fin"),
      panBounds.minDeg,
      panBounds.spanDeg,
      fixture.placement.invert.pan,
    ),
    tilt: dmxToDegrees16(
      value("tilt"),
      value("tilt-fin"),
      tiltBounds.minDeg,
      tiltBounds.spanDeg,
      fixture.placement.invert.tilt,
    ),
  };
}

function layerOf(overrides: Partial<CueMovementLayer> = {}): CueMovementLayer {
  return {
    active: true,
    kind: "balayage",
    primitive: "vague",
    phase: 0.3,
    weight: 1,
    direction: 0,
    leader: true,
    mirrored: false,
    team: 0,
    target: { x: 0.2, z: 0 },
    amplitudeScale: 1,
    cycleStretch: 1,
    cycleBeats: 4,
    cycleFactor: 1,
    ...overrides,
  };
}

function distance(a: Point3, b: Point3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

describe("grille musicale réelle des lyres", () => {
  test("le duo échange sur les mesures et les phrases en 4/4 comme en 3/4", () => {
    // 4/4 : deux mesures par meneur, échanges aux temps 8 et 16.
    expect(duoLeadWeight(0, 0, { meterBeats: 4 })).toBe(1);
    expect(duoLeadWeight(0, 7.9, { meterBeats: 4 })).toBeGreaterThan(0);
    expect(duoLeadWeight(0, 8, { meterBeats: 4 })).toBe(0);
    expect(duoLeadWeight(1, 8, { meterBeats: 4 })).toBe(1);
    expect(duoLeadWeight(0, 16, { meterBeats: 4 })).toBe(1);
    // 3/4 : deux mesures valent six temps, demi-phrase d'une phrase de 12.
    expect(duoLeadWeight(0, 5.9, { meterBeats: 3 })).toBeGreaterThan(0);
    expect(duoLeadWeight(0, 6, { meterBeats: 3 })).toBe(0);
    expect(duoLeadWeight(1, 6, { meterBeats: 3 })).toBe(1);
    expect(duoLeadWeight(0, 12, { meterBeats: 3 })).toBe(1);
  });

  test("le meneur compilé du duo suit la mesure réelle en 3/4 comme en 4/4", () => {
    const patch = realisticPatch(2);
    const cue = makeCue("balayage");
    const leadersAt = (meterBeats: number, beat: number) =>
      compileCue(cue, {
        patch,
        beatIndex: beat,
        beatPhase: 0,
        beatPeriodSec: 0.5,
        meterBeats,
        time: beat * 0.5,
        seed: 3,
      })
        .devices.map((device) => `${device.fixtureId}:${device.layers.accent.leader}`)
        .sort();
    expect(leadersAt(3, 5)).toEqual(leadersAt(3, 5));
    expect(leadersAt(3, 5)).not.toEqual(leadersAt(3, 6));
    expect(leadersAt(4, 5)).toEqual(leadersAt(4, 6));
  });

  test("le saut suit les temps de la grille 3/4 et 4/4, pas une constante 16", () => {
    const patch = realisticPatch(1);
    const fixture = patch.fixtures.find((entry) => entry.category === "wash-mobile")!;
    fixture.role = "accent";
    const frame34 = frameOf(makeCue("balayage"), 6, {
      meterBeats: 3,
      phraseBeats: 12,
      phraseIndex: 1,
      beatInPhrase: 0,
      beatInBar: 0,
      barIndex: 4,
      beatIndex: 12,
      beatPhase: 0,
    });
    const frame44 = frameOf(makeCue("balayage"), 6, {
      meterBeats: 4,
      phraseBeats: 16,
      phraseIndex: 0,
      beatInPhrase: 12,
      beatInBar: 0,
      barIndex: 3,
      beatIndex: 12,
      beatPhase: 0,
    });
    const target34 = mobileAimTarget({
      patch,
      fixture,
      frame: frame34,
      figure: "balayage",
      deviceIndex: 0,
      deviceCount: 1,
    });
    const target44 = mobileAimTarget({
      patch,
      fixture,
      frame: frame44,
      figure: "balayage",
      deviceIndex: 0,
      deviceCount: 1,
    });
    expect(target34).toEqual(target44);
  });

  test("un cycle de figure en 3/4 dure une mesure et reste calé sur les mesures", () => {
    const patch = realisticPatch(1);
    const fixture = patch.fixtures.find((entry) => entry.category === "wash-mobile")!;
    const frameAt = (bar: number) =>
      frameOf(makeCue("vague"), bar * 1.5, {
        meterBeats: 3,
        phraseBeats: 12,
        phraseIndex: 0,
        beatInPhrase: bar * 3,
        beatIndex: bar * 3,
        barIndex: bar,
        beatInBar: 0,
        beatPhase: 0,
      });
    const first = mobileAimTarget({
      patch,
      fixture,
      frame: frameAt(0),
      figure: "vague",
      deviceIndex: 0,
      deviceCount: 1,
    });
    const nextBar = mobileAimTarget({
      patch,
      fixture,
      frame: frameAt(1),
      figure: "vague",
      deviceIndex: 0,
      deviceCount: 1,
    });
    // Une mesure plus tard la figure reprend presque sa position (seule
    // l'évolution lente l'écarte) ; un cycle de 4 temps aurait dérivé.
    expect(distance(first, nextBar)).toBeLessThan(1.5);
  });
});

describe("sauts calés sur le temps et drop", () => {
  test("la cible d'un saut est atteinte sur le temps, tenue, puis bouge avant le suivant", () => {
    const patch = realisticPatch(1);
    const fixture = patch.fixtures.find((entry) => entry.category === "wash-mobile")!;
    fixture.role = "accent";
    const at = (beatIndex: number, beatPhase: number) =>
      mobileAimTarget({
        patch,
        fixture,
        frame: frameOf(makeCue("balayage"), beatIndex * 0.5 + beatPhase * 0.5, {
          beatIndex,
          beatPhase,
          phraseIndex: 0,
          beatInPhrase: beatIndex,
        }),
        figure: "balayage",
        deviceIndex: 0,
        deviceCount: 1,
      });
    const held = at(4, 0.1);
    expect(at(4, 0.5)).toEqual(held);
    const moving = at(4, 0.7);
    expect(moving).not.toEqual(held);
    // À 99,9 % du temps, la tête est déjà sur la cible du temps suivant.
    expect(distance(at(4, 0.999), at(5, 0.1))).toBeLessThan(0.02);
    expect(at(5, 0.1)).not.toEqual(held);
  });

  test("le drop produit un snap bref indépendant de la figure, puis un afterglow", () => {
    const patch = realisticPatch(2);
    const mobiles = patch.fixtures.filter((entry) => entry.category === "wash-mobile");
    const dropByRole = makeCue("balayage", {
      role: "drop",
      mood: "explosif",
      reason: "section",
    });
    const dropByReason = makeCue("croisement", {
      role: "couplet",
      mood: "pulse",
      reason: "drop",
    });
    const snapA = direct({
      frame: frameOf(dropByRole, 0.05),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const snapB = direct({
      frame: frameOf(dropByReason, 0.05),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    for (const mobile of mobiles) {
      expect(angles16(snapA, mobile)).toEqual(angles16(snapB, mobile));
    }

    const afterDrop = frameOf(dropByRole, 3);
    const withoutDrop = frameOf(
      makeCue("balayage", { role: "couplet", reason: "section" }),
      3,
    );
    const dropTarget = mobileAimTarget({
      patch,
      fixture: mobiles[0]!,
      frame: afterDrop,
      figure: "balayage",
      deviceIndex: 0,
      deviceCount: 2,
      lateral: -1,
    });
    const normalTarget = mobileAimTarget({
      patch,
      fixture: mobiles[0]!,
      frame: withoutDrop,
      figure: "balayage",
      deviceIndex: 0,
      deviceCount: 2,
      lateral: -1,
    });
    // L'afterglow garde le faisceau plus haut que la même figure hors drop.
    expect(dropTarget.y).toBeGreaterThan(normalTarget.y + 0.08);
    // Les deux figures redeviennent distinctes après le snap.
    const lateOther = mobileAimTarget({
      patch,
      fixture: mobiles[0]!,
      frame: frameOf(dropByReason, 3),
      figure: "croisement",
      deviceIndex: 0,
      deviceCount: 2,
      lateral: -1,
    });
    expect(distance(dropTarget, lateOther)).toBeGreaterThan(0.1);
  });

  test("le snap de drop reste net quand le cue ou la scène démarre après t=0", () => {
    const patch = realisticPatch(2, true);
    const mobile = patch.fixtures.find((entry) => entry.category === "lyre")!;
    const angularGap = (a: { pan: number; tilt: number }, b: { pan: number; tilt: number }) =>
      Math.abs(angularDeltaDeg(a.pan, b.pan)) + Math.abs(a.tilt - b.tilt);
    const dropCue = makeCue("balayage", { role: "drop", reason: "drop" }, 12, 24);
    const coupletCue = makeCue(
      "balayage",
      { role: "couplet", reason: "section" },
      12,
      24,
    );
    const dropUnivers = direct({
      frame: frameOf(dropCue, 12.05),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const coupletUnivers = direct({
      frame: frameOf(coupletCue, 12.05),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    expect(
      angularGap(angles16(dropUnivers, mobile), angles16(coupletUnivers, mobile)),
    ).toBeGreaterThan(2);

    const cueLong = makeCue("balayage", { role: "couplet", reason: "section" }, 0, 24);
    const dropScene = frameOf(cueLong, 12.05, {
      scene: {
        ...frameOf(cueLong, 12.05).scene,
        role: "drop",
        reason: "drop",
        start: 12,
        end: 24,
      },
    });
    const calmScene = frameOf(cueLong, 12.05, {
      scene: {
        ...frameOf(cueLong, 12.05).scene,
        start: 12,
        end: 24,
      },
    });
    const dropMid = direct({ frame: dropScene, settings: DEFAULT_SETTINGS, patch });
    const calmMid = direct({ frame: calmScene, settings: DEFAULT_SETTINGS, patch });
    expect(angularGap(angles16(dropMid, mobile), angles16(calmMid, mobile))).toBeGreaterThan(1);
  });

  test("la montée accélère aussi à travers un cue compilé avec sa couche", () => {
    const patch = realisticPatch(2, true);
    const mobile = patch.fixtures.find((entry) => entry.category === "lyre")!;
    const couplet = makeCue("balayage", { role: "couplet", reason: "section" }, -20, 20);
    const montee = makeCue("balayage", { role: "montee", reason: "build" }, -20, 20);
    const poseAt = (cue: ShowCue, t: number, build: number) =>
      angles16(
        direct({
          frame: frameOf(cue, t, { build }),
          settings: DEFAULT_SETTINGS,
          patch,
        }),
        mobile,
      );
    const gap = (a: { pan: number; tilt: number }, b: { pan: number; tilt: number }) =>
      Math.abs(angularDeltaDeg(a.pan, b.pan)) + Math.abs(a.tilt - b.tilt);
    const calmCycle = gap(poseAt(couplet, 0, 0), poseAt(couplet, 1, 0));
    const risingCycle = gap(poseAt(montee, 0, 1), poseAt(montee, 1, 1));
    // Un cycle de montée dure deux temps contre quatre au couplet : après une
    // seconde il est refermé, alors que le couplet est à mi-cycle.
    expect(risingCycle).toBeLessThan(calmCycle * 0.5);

    const track = (cue: ShowCue, build: number) => {
      let previous: { pan: number; tilt: number } | null = null;
      let travel = 0;
      let tiltSum = 0;
      let count = 0;
      for (let step = 0; step <= 20; step += 1) {
        const pose = poseAt(cue, step * 0.1, build);
        if (previous !== null) travel += gap(previous, pose);
        previous = pose;
        tiltSum += pose.tilt;
        count += 1;
      }
      return { angularSpeed: travel / 2, meanTilt: tiltSum / count };
    };
    const calmTrack = track(couplet, 0);
    const risingTrack = track(montee, 1);
    expect(risingTrack.angularSpeed).toBeGreaterThan(calmTrack.angularSpeed * 0.75);
    expect(risingTrack.meanTilt).toBeGreaterThan(calmTrack.meanTilt + 4);
  });

  test("la montée accélère la figure et lève réellement les faisceaux", () => {
    const patch = realisticPatch(1);
    const fixture = patch.fixtures.find((entry) => entry.category === "wash-mobile")!;
    const couplet = makeCue("balayage", { role: "couplet", reason: "section" }, -20, 20);
    const montee = makeCue("balayage", { role: "montee", reason: "build" }, -20, 20);
    const targetAt = (cue: ShowCue, build: number, t: number) =>
      mobileAimTarget({
        patch,
        fixture,
        frame: frameOf(cue, t, { build }),
        figure: "balayage",
        deviceIndex: 0,
        deviceCount: 1,
      });
    const calm = [targetAt(couplet, 0, 0), targetAt(couplet, 0, 1)];
    const rising = [targetAt(montee, 1, 0), targetAt(montee, 1, 1)];
    // Un cycle de montée dure deux temps contre quatre au couplet : après une
    // seconde, la montée a déjà refermé son cycle.
    expect(distance(rising[0]!, rising[1]!)).toBeLessThan(
      distance(calm[0]!, calm[1]!) * 0.4,
    );
    let maxY = -Infinity;
    let minY = Infinity;
    let calmMaxY = -Infinity;
    let calmMinY = Infinity;
    for (const t of [0.25, 0.75, 1.25, 1.75]) {
      const up = targetAt(montee, 1, t);
      const flat = targetAt(couplet, 0, t);
      maxY = Math.max(maxY, up.y);
      minY = Math.min(minY, up.y);
      calmMaxY = Math.max(calmMaxY, flat.y);
      calmMinY = Math.min(calmMinY, flat.y);
    }
    expect(maxY).toBeGreaterThan(calmMaxY + 0.4);
    expect(minY).toBeGreaterThan(calmMinY + 0.2);
  });

  test("kicks et transitoires de la frame déplacent la visée sans casser la vitesse", () => {
    const patch = realisticPatch(1);
    const fixture = patch.fixtures.find((entry) => entry.category === "wash-mobile")!;
    const cue = makeCue("vague");
    const targetAt = (overrides: Partial<FrameState>) =>
      mobileAimTarget({
        patch,
        fixture,
        frame: frameOf(cue, 2, overrides),
        figure: "vague",
        deviceIndex: 0,
        deviceCount: 1,
      });
    const base = targetAt({ beatPhase: 0 });
    expect(distance(base, targetAt({ beatPhase: 0, hat: 1 }))).toBeGreaterThan(0.02);
    expect(distance(base, targetAt({ beatPhase: 0, snare: 1 }))).toBeGreaterThan(0.02);
    expect(distance(base, targetAt({ beatPhase: 0, surge: 1 }))).toBeGreaterThan(0.05);
    expect(distance(base, targetAt({ beatPhase: 0, beat: 0 }))).toBeGreaterThan(0.02);
    expect(distance(base, targetAt({ beatPhase: 0, hard: true }))).toBeGreaterThan(0.02);

    let previous: { pan: number; tilt: number } | null = null;
    let maxPan = 0;
    let maxTilt = 0;
    for (let t = 0; t <= 4; t += 0.01) {
      const hatAge = t % 0.5;
      const snareAge = t % 2;
      const hat = Math.exp(-(hatAge / 0.08));
      const snare = Math.exp(-(snareAge / 0.12));
      const pose = mobileAim({
        patch,
        fixture,
        frame: frameOf(cue, t, { hat, hatAge, snare, snareAge, surge: 0.4 }),
        figure: "vague",
        deviceIndex: 0,
        deviceCount: 1,
      });
      if (previous !== null) {
        maxPan = Math.max(
          maxPan,
          Math.abs(angularDeltaDeg(previous.pan, pose.panMotorDeg)) / 0.01,
        );
        maxTilt = Math.max(maxTilt, Math.abs(pose.tiltMotorDeg - previous.tilt) / 0.01);
      }
      previous = { pan: pose.panMotorDeg, tilt: pose.tiltMotorDeg };
    }
    expect(maxPan).toBeLessThanOrEqual(TUNING.panMaxSpeedDegPerSec);
    expect(maxTilt).toBeLessThanOrEqual(TUNING.tiltMaxSpeedDegPerSec);
  });
});

describe("duo, troupe et variété", () => {
  test("la troupe exploite équipe, meneur et miroir sur trois têtes", () => {
    const patch = realisticPatch(3);
    const mobiles = patch.fixtures.filter((entry) => entry.category === "wash-mobile");
    const frame = frameOf(makeCue("balayage"), 3);
    const targetFor = (fixture: Fixture, index: number, layer: CueMovementLayer) =>
      mobileAimTarget({
        patch,
        fixture,
        frame,
        figure: "balayage",
        deviceIndex: index,
        deviceCount: 3,
        lateral: index === 2 ? 1 : -1,
        layer,
      });
    const base = targetFor(mobiles[0]!, 0, layerOf({ team: 0 }));
    const otherTeam = targetFor(mobiles[0]!, 0, layerOf({ team: 1 }));
    const otherLeader = targetFor(mobiles[0]!, 0, layerOf({ team: 0, leader: false }));
    const mirrored = targetFor(mobiles[0]!, 0, layerOf({ team: 0, mirrored: true }));
    expect(distance(base, otherTeam)).toBeGreaterThan(0.1);
    expect(distance(base, otherLeader)).toBeGreaterThan(0.1);
    expect(distance(base, mirrored)).toBeGreaterThan(0.1);
    const sameTeam = targetFor(mobiles[2]!, 2, layerOf({ team: 0 }));
    const opposite = targetFor(mobiles[1]!, 1, layerOf({ team: 1 }));
    expect(distance(sameTeam, opposite)).toBeGreaterThan(0.5);
  });

  test("une tête du trio garde une course propre dans son couloir sur sa phrase", () => {
    const patch = realisticPatch(3);
    const mobiles = patch.fixtures.filter((entry) => entry.category === "wash-mobile");
    const cue = makeCue("balayage", {}, -20, 20);
    const positions: Point3[] = [];
    for (let step = 0; step < 16; step += 1) {
      const t = step * 0.25;
      const frame = frameOf(cue, t);
      positions.push(
        mobileAimTarget({
          patch,
          fixture: mobiles[0]!,
          frame,
          figure: "balayage" as const,
          lateral: -1 as const,
          layer: layerOf({ team: 0, leader: false }),
          deviceIndex: 0,
          deviceCount: 3,
        }),
      );
    }
    let range = 0;
    for (let i = 0; i < positions.length; i += 1) {
      for (let j = i + 1; j < positions.length; j += 1) {
        range = Math.max(range, distance(positions[i]!, positions[j]!));
      }
    }
    expect(range).toBeGreaterThan(0.1);
  });

  test("une suiveuse de troupe hors trio garde sa course avec quatre mobiles", () => {
    const patch = realisticPatch(3);
    patch.fixtures = [
      ...patch.fixtures,
      mobileFixture("wash-extra", 80, { x: 0, z: 1 }, false),
    ];
    const mobiles = patch.fixtures.filter((entry) => entry.category === "wash-mobile");
    const cue = makeCue("balayage", {}, -20, 20);
    let gap = 0;
    for (let step = 0; step < 16; step += 1) {
      const t = step * 0.25;
      const frame = frameOf(cue, t);
      const common = {
        patch,
        fixture: mobiles[0]!,
        frame,
        figure: "balayage" as const,
        lateral: -1 as const,
        layer: layerOf({ team: 0, leader: false }),
      };
      const follower = mobileAimTarget({ ...common, deviceIndex: 0, deviceCount: 4 });
      const pure = mobileAimTarget({ ...common, deviceIndex: 0, deviceCount: 1 });
      gap = Math.max(gap, distance(follower, pure));
    }
    expect(gap).toBeLessThan(0.65);
  });

  test("le duo échange sur la grille et garde un contraste meneur/répondeur", () => {
    const patch = realisticPatch(2);
    const mobiles = patch.fixtures.filter((entry) => entry.category === "wash-mobile");
    const cue = makeCue("balayage", {}, -20, 20);
    const targetAt = (deviceIndex: number, beat: number) =>
      mobileAimTarget({
        patch,
        fixture: mobiles[deviceIndex]!,
        frame: frameOf(cue, beat * 0.5, {
          beatIndex: Math.floor(beat),
          beatPhase: beat - Math.floor(beat),
          phraseIndex: 0,
          beatInPhrase: Math.floor(beat),
        }),
        figure: "balayage",
        deviceIndex,
        deviceCount: 2,
        lateral: deviceIndex === 0 ? -1 : 1,
      });
    const before = targetAt(0, 4);
    const after = targetAt(0, 8);
    expect(distance(before, after)).toBeGreaterThan(0.5);
    // En début de phrase la première tête mène et la seconde répond.
    expect(distance(targetAt(0, 0), targetAt(1, 0))).toBeGreaterThan(0.5);
    const responderStart = targetAt(1, 1);
    const responderHold = targetAt(1, 3);
    expect(distance(responderStart, responderHold)).toBeLessThan(0.3);
  });

  test("les cinq figures sont distinctes sur le pool réel et évoluent par phrase", () => {
    const patch = realisticPatch(2);
    const fixture = patch.fixtures.find((entry) => entry.category === "wash-mobile")!;
    const figures = ["balayage", "vague", "croisement", "cercle", "plafond"] as const;
    const signatures = new Set<string>();
    for (const figure of figures) {
      const samples: string[] = [];
      for (const beat of [0, 1, 2, 3, 4]) {
        const target = mobileAimTarget({
          patch,
          fixture,
          frame: frameOf(makeCue(figure), beat * 0.5),
          figure,
          deviceIndex: 0,
          deviceCount: 2,
          lateral: -1,
        });
        samples.push(`${target.x.toFixed(2)}:${target.y.toFixed(2)}:${target.z.toFixed(2)}`);
      }
      signatures.add(samples.join("|"));
    }
    expect(signatures.size).toBe(5);

    const phraseFrame = (phraseIndex: number, meterBeats: number) =>
      frameOf(makeCue("vague"), 8, {
        meterBeats,
        phraseBeats: meterBeats * 4,
        phraseIndex,
        beatInPhrase: 1,
        beatIndex: 16 + 1,
        beatPhase: 0.25,
      });
    const phrase0 = mobileAimTarget({
      patch,
      fixture,
      frame: phraseFrame(0, 4),
      figure: "vague",
      deviceIndex: 0,
      deviceCount: 2,
      lateral: -1,
    });
    const phrase1 = mobileAimTarget({
      patch,
      fixture,
      frame: phraseFrame(1, 4),
      figure: "vague",
      deviceIndex: 0,
      deviceCount: 2,
      lateral: -1,
    });
    const same = mobileAimTarget({
      patch,
      fixture,
      frame: phraseFrame(1, 4),
      figure: "vague",
      deviceIndex: 0,
      deviceCount: 2,
      lateral: -1,
    });
    expect(distance(phrase0, phrase1)).toBeGreaterThan(0.05);
    expect(same).toEqual(phrase1);
  });

  test("les lookbooks évitent l'alternance A-B-A-B et restent cohérents avec le look", () => {
    const seen = new Set<string>();
    for (let cueIndex = 0; cueIndex < 30; cueIndex += 1) {
      const sequence: string[] = [];
      for (let phraseIndex = 0; phraseIndex < 12; phraseIndex += 1) {
        const name = lookNameForRole({
          role: "couplet",
          mood: "pulse",
          seed: 11,
          cueIndex,
          phraseIndex,
        });
        sequence.push(name);
        seen.add(name);
      }
      for (let index = 2; index < sequence.length; index += 1) {
        expect(sequence[index]).not.toBe(sequence[index - 2]);
      }
    }
    expect(seen.size).toBeGreaterThan(1);
    for (const role of Object.keys(ROLE_LOOKBOOKS) as Array<keyof typeof ROLE_LOOKBOOKS>) {
      for (const name of ROLE_LOOKBOOKS[role]) {
        expect(ROLE_MOVEMENTS[role]).toContain(lookByName(name).movement);
      }
    }
  });
});

describe("vitesses 16 bits sur 32 s multi-phrases et transitions", () => {
  test("pan <= 180°/s, tilt <= 120°/s et aucune butée sur la salle réelle", () => {
    const patch = realisticPatch(2, true);
    const mobiles = patch.fixtures.filter((entry) => entry.category === "lyre");
    const figures = [
      "balayage",
      "vague",
      "croisement",
      "cercle",
      "plafond",
    ] as const;
    const roles = ["couplet", "montee", "drop", "refrain"] as const;
    const phraseSec = 8;
    const cues = roles.map((role, index) =>
      makeCue(figures[index % figures.length]!, {
        index,
        role,
        reason: role === "montee" ? "build" : role === "drop" ? "drop" : "section",
        mood: role === "montee" || role === "drop" ? "explosif" : "pulse",
      }, index * phraseSec, (index + 1) * phraseSec),
    );
    const previous = new Map<string, { pan: number; tilt: number }>();
    let maxPanSpeed = 0;
    let maxTiltSpeed = 0;
    let boundFrames = 0;
    let maxPhraseIndex = 0;
    const dt = 0.01;
    for (let t = 0; t < 32; t += dt) {
      const beat = t * 2;
      const beatIndex = Math.floor(beat + 1e-9);
      const beatPhase = beat - beatIndex;
      const phraseIndex = Math.min(3, Math.floor(beatIndex / 16));
      maxPhraseIndex = Math.max(maxPhraseIndex, phraseIndex);
      const cue = cues[phraseIndex]!;
      const progressInPhrase = (beatIndex % 16) + beatPhase;
      const frame = frameOf(cue, t, {
        phraseIndex,
        beatInPhrase: beatIndex % 16,
        barIndex: Math.floor(beatIndex / 4),
        beatInBar: beatIndex % 4,
        build: cue.role === "montee" ? progressInPhrase / 16 : 0,
        drop: cue.role === "drop" ? 0.6 : 0,
        dropAge: cue.role === "drop" ? Math.max(0, t - cue.start) : Infinity,
        scene: {
          ...frameOf(cue, t).scene,
          role: cue.role,
          reason: cue.reason,
        },
      });
      const univers = direct({ frame, settings: DEFAULT_SETTINGS, patch });
      for (const mobile of mobiles) {
        const angles = angles16(univers, mobile);
        const before = previous.get(mobile.id);
        if (before !== undefined) {
          maxPanSpeed = Math.max(
            maxPanSpeed,
            Math.abs(angularDeltaDeg(before.pan, angles.pan)) / dt,
          );
          maxTiltSpeed = Math.max(
            maxTiltSpeed,
            Math.abs(angles.tilt - before.tilt) / dt,
          );
        }
        previous.set(mobile.id, angles);
        const orientation = mobile.placement.orientation;
        const halfTilt = orientation.tiltRangeDeg / 2;
        const tiltRel = angles.tilt - orientation.tiltZeroDeg;
        if (Math.abs(Math.abs(tiltRel) - halfTilt) <= 0.5) boundFrames += 1;
      }
    }
    expect(maxPhraseIndex).toBeGreaterThanOrEqual(3);
    expect(maxPanSpeed).toBeLessThanOrEqual(TUNING.panMaxSpeedDegPerSec);
    expect(maxTiltSpeed).toBeLessThanOrEqual(TUNING.tiltMaxSpeedDegPerSec);
    expect(boundFrames).toBe(0);
  });

  test("3/4 en troupe avec transitoires, plafond et changements de rôle reste borné", () => {
    const patch = realisticPatch(3, true);
    const mobiles = patch.fixtures.filter((entry) => entry.category === "lyre");
    const figures = ["balayage", "plafond", "croisement", "cercle", "vague", "plafond"] as const;
    const roles = ["couplet", "montee", "drop", "refrain", "couplet", "montee"] as const;
    const phraseSec = 6;
    const cues = roles.map((role, index) =>
      makeCue(figures[index % figures.length]!, {
        index,
        role,
        reason: role === "montee" ? "build" : role === "drop" ? "drop" : "section",
        mood: role === "montee" || role === "drop" ? "explosif" : "pulse",
      }, index * phraseSec, (index + 1) * phraseSec),
    );
    const previous = new Map<string, { pan: number; tilt: number }>();
    let maxPanSpeed = 0;
    let maxTiltSpeed = 0;
    let boundFrames = 0;
    let maxPhraseIndex = 0;
    const dt = 0.01;
    for (let t = 0; t < 32; t += dt) {
      const beat = t * 2;
      const beatIndex = Math.floor(beat + 1e-9);
      const beatPhase = beat - beatIndex;
      const phraseIndex = Math.min(5, Math.floor(beatIndex / 12));
      maxPhraseIndex = Math.max(maxPhraseIndex, phraseIndex);
      const cue = cues[phraseIndex]!;
      const progressInPhrase = (beatIndex % 12) + beatPhase;
      const hatAge = t % 0.25;
      const snareAge = t % 1;
      const beatAge = t % 0.5;
      const frame = frameOf(cue, t, {
        meterBeats: 3,
        phraseBeats: 12,
        phraseIndex,
        beatInPhrase: beatIndex % 12,
        barIndex: Math.floor(beatIndex / 3),
        beatInBar: beatIndex % 3,
        build: cue.role === "montee" ? progressInPhrase / 12 : 0,
        drop: cue.role === "drop" ? 0.6 : 0,
        dropAge: cue.role === "drop" ? Math.max(0, t - cue.start) : Infinity,
        beat: Math.exp(-beatAge / 0.12),
        beatAge,
        hat: 0.9 * Math.exp(-hatAge / 0.07),
        hatAge,
        snare: 0.8 * Math.exp(-snareAge / 0.12),
        snareAge,
        surge: 0.35,
        dynamic: cue.role === "refrain",
        scene: {
          ...frameOf(cue, t).scene,
          role: cue.role,
          reason: cue.reason,
        },
      });
      const univers = direct({ frame, settings: DEFAULT_SETTINGS, patch });
      for (const mobile of mobiles) {
        const angles = angles16(univers, mobile);
        const before = previous.get(mobile.id);
        if (before !== undefined) {
          maxPanSpeed = Math.max(
            maxPanSpeed,
            Math.abs(angularDeltaDeg(before.pan, angles.pan)) / dt,
          );
          maxTiltSpeed = Math.max(
            maxTiltSpeed,
            Math.abs(angles.tilt - before.tilt) / dt,
          );
        }
        previous.set(mobile.id, angles);
        const orientation = mobile.placement.orientation;
        const halfTilt = orientation.tiltRangeDeg / 2;
        const tiltRel = angles.tilt - orientation.tiltZeroDeg;
        if (Math.abs(Math.abs(tiltRel) - halfTilt) <= 0.5) boundFrames += 1;
      }
    }
    expect(maxPhraseIndex).toBeGreaterThanOrEqual(5);
    expect(maxPanSpeed).toBeLessThanOrEqual(TUNING.panMaxSpeedDegPerSec);
    expect(maxTiltSpeed).toBeLessThanOrEqual(TUNING.tiltMaxSpeedDegPerSec);
    expect(boundFrames).toBe(0);
  });
});

describe("stress 16 bits : profils, tempos, transitoires et drop court", () => {
  type Profile = "standard" | "dynamic" | "hard";

  interface StressConfig {
    name: string;
    meter: number;
    beatGap: number;
    mobiles: 2 | 3;
    profile: Profile;
    surge: number;
    roles: readonly ("montee" | "couplet" | "drop" | "refrain")[];
  }

  function frameAtTempo(
    cue: ShowCue,
    t: number,
    config: StressConfig,
  ): FrameState {
    const phraseBeats = config.meter * 4;
    const beat = t / config.beatGap;
    const beatIndex = Math.floor(beat + 1e-9);
    const beatPhase = Math.max(0, beat - beatIndex);
    const phraseIndex = Math.max(0, Math.floor(beatIndex / phraseBeats));
    const beatInPhrase = beatIndex % phraseBeats;
    const progress = (beatInPhrase + beatPhase) / phraseBeats;
    const hatAge = t % Math.min(0.25, config.beatGap / 2);
    const snareAge = t % config.beatGap;
    const beatAge = t % config.beatGap;
    const hat = 0.9 * Math.exp(-hatAge / 0.09);
    const snare = 0.8 * Math.exp(-snareAge / 0.14);
    return frameOf(cue, t, {
      meterBeats: config.meter,
      phraseBeats,
      beatIndex,
      beatPhase,
      phraseIndex,
      beatInPhrase,
      barIndex: Math.floor(beatIndex / config.meter),
      beatInBar: beatIndex % config.meter,
      beatGap: config.beatGap,
      beatGapAverage: config.beatGap,
      beat: Math.exp(-beatAge / 0.12),
      beatAge,
      hat,
      hatAge,
      snare,
      snareAge,
      surge: config.surge,
      dynamic: config.profile === "dynamic",
      hard: config.profile === "hard",
      build: cue.role === "montee" ? progress : 0,
      drop: cue.role === "drop" ? 0.6 : 0,
      dropAge: cue.role === "drop" ? Math.max(0, t - cue.start) : Infinity,
    });
  }

  function stressScan(
    patch: Patch,
    duration: number,
    frameAt: (t: number) => FrameState,
  ): { maxPanSpeed: number; maxTiltSpeed: number; boundFrames: number } {
    const mobiles = patch.fixtures.filter((entry) => entry.category === "lyre");
    const previous = new Map<string, { pan: number; tilt: number }>();
    let maxPanSpeed = 0;
    let maxTiltSpeed = 0;
    let boundFrames = 0;
    const dt = 1 / 60;
    for (let t = 0; t < duration; t += dt) {
      const univers = direct({
        frame: frameAt(t),
        settings: DEFAULT_SETTINGS,
        patch,
      });
      for (const mobile of mobiles) {
        const angles = angles16(univers, mobile);
        const before = previous.get(mobile.id);
        if (before !== undefined) {
          maxPanSpeed = Math.max(
            maxPanSpeed,
            Math.abs(angularDeltaDeg(before.pan, angles.pan)) / dt,
          );
          maxTiltSpeed = Math.max(
            maxTiltSpeed,
            Math.abs(angles.tilt - before.tilt) / dt,
          );
        }
        previous.set(mobile.id, angles);
        const orientation = mobile.placement.orientation;
        const halfTilt = orientation.tiltRangeDeg / 2;
        const tiltRel = angles.tilt - orientation.tiltZeroDeg;
        if (Math.abs(Math.abs(tiltRel) - halfTilt) <= 0.5) boundFrames += 1;
      }
    }
    return { maxPanSpeed, maxTiltSpeed, boundFrames };
  }

  test("4/4 duo et 3/4 troupe tiennent 170/110 à 60 i/s sur profils et tempos stressés", () => {
    const configs: StressConfig[] = [];
    for (const [meter, mobiles, family] of [
      [4, 2, "4/4 duo"],
      [3, 3, "3/4 troupe"],
    ] as const) {
      for (const bpm of [80, 120, 150, 171]) {
        for (const profile of ["standard", "dynamic", "hard"] as const) {
          configs.push({
            name: `${family} ${bpm} BPM ${profile} surge 1`,
            meter,
            beatGap: 60 / bpm,
            mobiles,
            profile,
            surge: 1,
            roles: ["montee", "couplet", "refrain", "drop"],
          });
        }
      }
    }
    const figures = ["balayage", "vague", "croisement", "cercle", "plafond"] as const;
    for (const config of configs) {
      const patch = realisticPatch(config.mobiles, true);
      const phraseBeats = config.meter * 4;
      const phraseSec = phraseBeats * config.beatGap;
      const count = Math.ceil(12 / phraseSec) + 1;
      const cues = Array.from({ length: count }, (_, index) =>
        makeCue(
          figures[index % figures.length]!,
          {
            index,
            role: config.roles[index % config.roles.length]!,
            reason: config.roles[index % config.roles.length] === "montee" ? "build" : "section",
            mood: config.roles[index % config.roles.length] === "montee" ? "explosif" : "pulse",
          },
          index * phraseSec,
          (index + 1) * phraseSec,
        ),
      );
      const duration = 12;
      const result = stressScan(patch, duration, (t) => {
        const beat = t / config.beatGap;
        const phraseIndex = Math.min(
          cues.length - 1,
          Math.floor(Math.floor(beat + 1e-9) / phraseBeats),
        );
        const cue = cues[phraseIndex]!;
        return frameAtTempo(cue, t, config);
      });
      // Marge volontaire sous les limites moteur de 180°/s et 120°/s.
      expect(result.maxPanSpeed, config.name).toBeLessThanOrEqual(170);
      expect(result.maxTiltSpeed, config.name).toBeLessThanOrEqual(110);
      expect(result.boundFrames, config.name).toBe(0);
    }
  }, 30000);

  test("couplet+cercle et couplet+vague tiennent 170/110 sur toute la matrice", () => {
    const figures = ["cercle", "vague"] as const;
    for (const [meter, mobiles, family] of [
      [4, 2, "4/4 duo"],
      [3, 3, "3/4 troupe"],
    ] as const) {
      for (const bpm of [80, 120, 150, 171]) {
        for (const profile of ["standard", "dynamic", "hard"] as const) {
          for (const figure of figures) {
            const config: StressConfig = {
              name: `${family} ${Math.round(bpm * 10) / 10} BPM ${profile} couplet+${figure}`,
              meter,
              beatGap: 60 / bpm,
              mobiles,
              profile,
              surge: 1,
              roles: ["couplet"],
            };
            const patch = realisticPatch(config.mobiles, true);
            const cue = makeCue(
              figure,
              { index: 0, role: "couplet", reason: "section" },
              0,
              100,
            );
            const duration = 12;
            const result = stressScan(patch, duration, (t) => frameAtTempo(cue, t, config));
            expect(result.maxPanSpeed, config.name).toBeLessThanOrEqual(170);
            expect(result.maxTiltSpeed, config.name).toBeLessThanOrEqual(110);
            expect(result.boundFrames, config.name).toBe(0);
          }
        }
      }
    }
  }, 60000);

  test("un cue drop de 1,5 s et un drop en fin de cue restent sous 180/120 à 60 i/s", () => {
    for (const beatGap of [0.75, 0.5, 0.4, 60 / 171]) {
      for (const profile of ["standard", "dynamic", "hard"] as const) {
        const patch = realisticPatch(3, true);
        const config: StressConfig = {
          name: `drop court ${beatGap} ${profile}`,
          meter: 4,
          beatGap,
          mobiles: 3,
          profile,
          surge: 1,
          roles: ["drop"],
        };
        const shortCue = makeCue("balayage", {
          role: "drop",
          reason: "drop",
          mood: "explosif",
        }, 0, 1.5);
        const short = stressScan(patch, 1.5, (t) => frameAtTempo(shortCue, t, config));
        expect(short.maxPanSpeed, config.name).toBeLessThanOrEqual(
          TUNING.panMaxSpeedDegPerSec,
        );
        expect(short.maxTiltSpeed, config.name).toBeLessThanOrEqual(
          TUNING.tiltMaxSpeedDegPerSec,
        );
        expect(short.boundFrames, config.name).toBe(0);

        const calmCue = makeCue("balayage", { role: "couplet", reason: "section" }, 0, 6.5);
        const endDropCue = makeCue(
          "croisement",
          { index: 1, role: "drop", reason: "drop", mood: "explosif" },
          6.5,
          8,
        );
        const endDrop = stressScan(patch, 8, (t) =>
          frameAtTempo(t < 6.5 ? calmCue : endDropCue, t, config),
        );
        expect(endDrop.maxPanSpeed, `${config.name} fin de cue`).toBeLessThanOrEqual(
          TUNING.panMaxSpeedDegPerSec,
        );
        expect(endDrop.maxTiltSpeed, `${config.name} fin de cue`).toBeLessThanOrEqual(
          TUNING.tiltMaxSpeedDegPerSec,
        );
        expect(endDrop.boundFrames, `${config.name} fin de cue`).toBe(0);
      }
    }
  }, 30000);
});
