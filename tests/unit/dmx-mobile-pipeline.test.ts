/**
 * Pipeline unifié de mouvement des lyres.
 *
 * En show réel, chaque frame porte un cue et passe par `mobileAim`. Ces tests
 * vérifient que la couche compilée et l'arc dramatique pilotent vraiment les
 * moteurs, sur une salle réaliste à deux washes mobiles aux murs et quatre PAR
 * fixes, ainsi que sur des salles à 1, 2 et 3 têtes mobiles.
 */

import { describe, expect, test } from "bun:test";

import { angularDeltaDeg, axisMotorBounds, dmxToDegrees, dmxToDegrees16 } from "../../src/core/dmx/aim";
import { compileCue, cueVariantFor } from "../../src/core/dmx/compiler";
import { direct } from "../../src/core/dmx/director";
import { mobileAim, solveMobilePose } from "../../src/core/dmx/mobileShow";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { allAimPoints } from "../../src/core/dmx/points";
import { aimReach } from "../../src/core/dmx/reach";
import { rigProfile } from "../../src/core/dmx/rig";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import { TUNING } from "../../src/core/dmx/tuning";
import type { AimPointKind, Fixture, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import type { ShowCue } from "../../src/core/score";
import type { Palette } from "../../src/core/show";
import { DEFAULT_SETTINGS } from "../../src/types";

function palette(overrides: Partial<Palette> = {}): Palette {
  return {
    name: "pipeline",
    hue: 200,
    accent: 320,
    spread: 120,
    saturation: 0.8,
    lightness: 0.6,
    ...overrides,
  };
}

function mobileFixture(
  id: string,
  address: number,
  position: { x: number; z: number },
  role?: Fixture["role"],
): Fixture {
  const fixture = instantiateTemplate(
    TEMPLATES.find((entry) => entry.id === "wash-rgbw-9ch")!,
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
  if (role !== undefined) fixture.role = role;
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

/** Salle réelle : quatre PAR aux coins et un à trois washes mobiles. */
function realisticPatch(mobileCount: 1 | 2 | 3, accentSecond = false): Patch {
  const fixed = [
    fixedPar("par-1", 1, -4.5, 3.5),
    fixedPar("par-2", 11, 4.5, 3.5),
    fixedPar("par-3", 21, -4.5, -3.5),
    fixedPar("par-4", 31, 4.5, -3.5),
  ];
  // La tête commune est identique dans les trois salles : seul le voisinage
  // de la salle change, ce qui permet de comparer solo, duo et troupe.
  const common = mobileFixture("wash-droite", 51, { x: 5, z: 0 });
  const mobiles =
    mobileCount === 1
      ? [common]
      : mobileCount === 2
        ? [mobileFixture("wash-gauche", 41, { x: -5, z: 0 }), common]
        : [
            mobileFixture("wash-gauche-1", 41, { x: -5, z: -1 }),
            common,
            mobileFixture("wash-gauche-2", 61, { x: -5, z: 1 }),
          ];
  if (accentSecond && mobiles.length > 1) mobiles[1]!.role = "accent";
  const patch: Patch = {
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
  return patch;
}

/** Même salle avec deux lyres 16 bits pour mesurer la vitesse sans quantification 8 bits. */
function realisticPatch16(): Patch {
  const base = realisticPatch(2);
  const fixed = base.fixtures.filter((fixture) => fixture.category === "wash-fixe");
  const lyres = (["lyre-gauche", "lyre-droite"] as const).map((id, index) => {
    const fixture = instantiateTemplate(
      TEMPLATES.find((entry) => entry.id === "lyre-spot-13ch")!,
      41 + index * 13,
      id,
    );
    const x = index === 0 ? -5 : 5;
    fixture.placement.position = { x, y: 0, z: 0 };
    fixture.placement.mount = "sol";
    fixture.placement.orientation = {
      panZeroDeg: x < 0 ? 90 : -90,
      tiltZeroDeg: 16.7,
      panRangeDeg: 360,
      tiltRangeDeg: 180,
    };
    return fixture;
  });
  return { ...base, fixtures: [...fixed, ...lyres] };
}

function cue(overrides: Partial<ShowCue> = {}): ShowCue {
  const base: ShowCue = {
    index: 0,
    start: 0,
    end: 20,
    section: null,
    group: null,
    role: "drop",
    mood: "explosif",
    reason: "drop",
    intent: { energy: 0.9, contrast: 0.8, focus: "ecran", color: "accent" },
    colors: [{ start: 0, end: 20, role: "accent" }],
    gestures: [{ level: "4", start: 0, end: 20, kind: "frapper", intensity: 0.9 }],
    looks: [
      {
        start: 0,
        end: 20,
        phraseIndex: 0,
        look: "coupe",
        solo: "bascule",
        movement: "balayage",
      },
    ],
    safety: { flash: 1, strobe: 1, white: true, motion: true },
    rhythm: { theme: "drop", motifs: ["kick"], startBar: 0 },
    rests: [],
    sceneIndex: 0,
  };
  return { ...base, ...overrides };
}

function cueWithMovement(movement: ShowCue["looks"][number]["movement"]): ShowCue {
  const source = cue();
  source.looks = [{ ...source.looks[0]!, movement }];
  return source;
}

/** Cue de couplet : la figure reste une figure, sans basculer en sauts de drop. */
function melodyCue(movement: ShowCue["looks"][number]["movement"]): ShowCue {
  const source = cue({
    role: "couplet",
    mood: "pulse",
    reason: "section",
    intent: { energy: 0.7, contrast: 0.5, focus: "salle", color: "track" },
    gestures: [{ level: "4", start: 0, end: 20, kind: "tenir", intensity: 0.7 }],
    rhythm: { theme: "couplet", motifs: ["kick"], startBar: 0 },
  });
  source.looks = [{ ...source.looks[0]!, movement }];
  return source;
}

function frameOf(source: ShowCue, beatIndex = 2, overrides: Partial<FrameState> = {}): FrameState {
  const beatPhase = overrides.beatPhase ?? 0.25;
  return {
    t: source.start + beatIndex * 0.5 + beatPhase * 0.5,
    width: 128,
    height: 72,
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
      mood: source.mood,
      role: source.role,
      reason: source.reason,
    },
    palette: palette(),
    energy: 0.85,
    bass: 0.8,
    mid: 0.5,
    high: 0.5,
    beat: 0.9,
    beatPhase,
    beatIndex,
    beatGap: 0.5,
    beatGapAverage: 0.5,
    meterBeats: 4,
    barIndex: Math.floor(beatIndex / 4),
    beatInBar: beatIndex % 4,
    phraseIndex: 0,
    beatInPhrase: beatIndex,
    phraseBeats: 16,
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
    cue: source,
    ...overrides,
  };
}

function channel(univers: Uint8Array, fixture: Fixture, fn: string): number {
  const slot = fixture.channels.find((entry) => entry.fn === fn);
  return slot === undefined ? 0 : (univers[slot.address - 1] ?? 0);
}

function anglesOf(
  univers: Uint8Array,
  fixture: Fixture,
): { pan: number; tilt: number } {
  const orientation = fixture.placement.orientation;
  const panBounds = axisMotorBounds(orientation, "pan");
  const tiltBounds = axisMotorBounds(orientation, "tilt");
  return {
    pan: dmxToDegrees(
      channel(univers, fixture, "pan"),
      panBounds.minDeg,
      panBounds.spanDeg,
      fixture.placement.invert.pan,
    ),
    tilt: dmxToDegrees(
      channel(univers, fixture, "tilt"),
      tiltBounds.minDeg,
      tiltBounds.spanDeg,
      fixture.placement.invert.tilt,
    ),
  };
}

function anglesOf16(
  univers: Uint8Array,
  fixture: Fixture,
): { pan: number; tilt: number } {
  const orientation = fixture.placement.orientation;
  const panBounds = axisMotorBounds(orientation, "pan");
  const tiltBounds = axisMotorBounds(orientation, "tilt");
  return {
    pan: dmxToDegrees16(
      channel(univers, fixture, "pan"),
      channel(univers, fixture, "pan-fin"),
      panBounds.minDeg,
      panBounds.spanDeg,
      fixture.placement.invert.pan,
    ),
    tilt: dmxToDegrees16(
      channel(univers, fixture, "tilt"),
      channel(univers, fixture, "tilt-fin"),
      tiltBounds.minDeg,
      tiltBounds.spanDeg,
      fixture.placement.invert.tilt,
    ),
  };
}

/** Amplitude pan (enroulée) et tilt d'une fixture sur une suite de trames. */
function amplitudeOf(
  fixture: Fixture,
  frames: readonly Uint8Array[],
): { pan: number; tilt: number; minTilt: number; maxTilt: number } {
  const series = frames.map((univers) => anglesOf(univers, fixture));
  const basePan = series[0]!.pan;
  const panRel = series.map((entry) => basePan + angularDeltaDeg(basePan, entry.pan));
  const tilts = series.map((entry) => entry.tilt);
  return {
    pan: Math.max(...panRel) - Math.min(...panRel),
    tilt: Math.max(...tilts) - Math.min(...tilts),
    minTilt: Math.min(...tilts),
    maxTilt: Math.max(...tilts),
  };
}

function mobilesOf(patch: Patch): Fixture[] {
  return patch.fixtures.filter(
    (fixture) => fixture.category === "lyre" || fixture.category === "wash-mobile",
  );
}

function signatureForFixture(
  patch: Patch,
  source: ShowCue,
  fixtureId: string,
  beatIndexes: readonly number[] = [0, 1, 2, 3, 4, 5],
): string {
  const fixture = mobilesOf(patch).find((entry) => entry.id === fixtureId)!;
  return beatIndexes
    .map((beatIndex) => {
      const univers = direct({
        frame: frameOf(source, beatIndex),
        settings: DEFAULT_SETTINGS,
        patch,
      });
      const angles = anglesOf(univers, fixture);
      return `${angles.pan.toFixed(2)}:${angles.tilt.toFixed(2)}`;
    })
    .join("/");
}

function layerMutation(
  mutate: (
    layer: ReturnType<typeof compileCue>["devices"][number]["layers"]["movement"],
  ) => void,
  source: ShowCue = melodyCue("vague"),
): boolean {
  const patch = realisticPatch(2);
  const mobiles = mobilesOf(patch);
  for (let beatIndex = 0; beatIndex < 8; beatIndex += 1) {
    const current = frameOf(source, beatIndex);
    const plan = compileCue(source, {
      patch,
      beatIndex: current.beatIndex,
      beatPhase: current.beatPhase,
      beatPeriodSec: 0.5,
      time: current.t,
      seed: current.seed,
    });
    const base = direct({
      frame: current,
      settings: DEFAULT_SETTINGS,
      patch,
      cuePlan: plan,
    });
    const mutatedPlan = structuredClone(plan);
    for (const device of mutatedPlan.devices) {
      if (!mobiles.some((fixture) => fixture.id === device.fixtureId)) continue;
      mutate(device.layers.movement);
    }
    const moved = direct({
      frame: current,
      settings: DEFAULT_SETTINGS,
      patch,
      cuePlan: mutatedPlan,
    });
    for (const fixture of mobiles) {
      const before = anglesOf(base, fixture);
      const after = anglesOf(moved, fixture);
      if (before.pan !== after.pan || before.tilt !== after.tilt) return true;
    }
  }
  return false;
}

describe("pipeline unifié : le cue pilote les moteurs des lyres", () => {
  test("la salle réaliste est en duo côté compilateur comme côté profil", () => {
    const patch = realisticPatch(2);
    expect(rigProfile(patch).mode).toBe("duo");
    expect(cueVariantFor(patch)).toBe("duo");
    expect(realisticPatch(1).fixtures.length).toBe(5);
    expect(cueVariantFor(realisticPatch(1))).toBe("troupe");
    expect(cueVariantFor(realisticPatch(3))).toBe("troupe");
  });

  test("changer la figure du cue modifie réellement pan et tilt des washes mobiles", () => {
    const patch = realisticPatch(2);
    const mobiles = mobilesOf(patch);
    const balayage = melodyCue("balayage");
    const cercle = melodyCue("cercle");
    const frameA = frameOf(balayage, 3);
    const frameB = frameOf(cercle, 3);
    expect(frameA.t).toBe(frameB.t);
    const baseA = direct({ frame: frameA, settings: DEFAULT_SETTINGS, patch });
    const baseB = direct({ frame: frameB, settings: DEFAULT_SETTINGS, patch });
    const differences = mobiles.filter((fixture) => {
      const a = anglesOf(baseA, fixture);
      const b = anglesOf(baseB, fixture);
      return a.pan !== b.pan || a.tilt !== b.tilt;
    });
    expect(differences.length).toBeGreaterThanOrEqual(1);

    // Les fixations éclairent toujours la salle sans recevoir de moteur.
    const fixed = patch.fixtures.filter((fixture) => fixture.category === "wash-fixe");
    for (const fixture of fixed) {
      expect(channel(baseA, fixture, "pan")).toBe(0);
      expect(channel(baseA, fixture, "tilt")).toBe(0);
    }
  });

  test("changer le rôle du cue modifie les angles des lyres", () => {
    const patch = realisticPatch(2);
    const drop = cue();
    const couplet = cue({
      role: "couplet",
      mood: "calme",
      reason: "section",
      intent: { energy: 0.35, contrast: 0.3, focus: "sol", color: "track" },
      gestures: [{ level: "4", start: 0, end: 20, kind: "respirer", intensity: 0.35 }],
      looks: [
        {
          start: 0,
          end: 20,
          phraseIndex: 0,
          look: "respiration",
          solo: "respiration",
          movement: "cercle",
        },
      ],
      rhythm: { theme: "couplet", motifs: ["silence"], startBar: 0 },
    });
    const base = direct({
      frame: frameOf(drop, 3),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const calme = direct({
      frame: frameOf(couplet, 3),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    expect(
      mobilesOf(patch).some((fixture) => {
        const a = anglesOf(base, fixture);
        const b = anglesOf(calme, fixture);
        return a.pan !== b.pan || a.tilt !== b.tilt;
      }),
    ).toBe(true);
  });

  test("chaque champ utile de la couche mouvement compilée agit sur les moteurs", () => {
    expect(layerMutation((layer) => {
      layer.target = { ...layer.target, x: layer.target.x + 0.4, z: layer.target.z - 0.3 };
    })).toBe(true);
    expect(layerMutation((layer) => {
      layer.phase = (layer.phase + 0.25) % 1;
    })).toBe(true);
    expect(layerMutation((layer) => {
      layer.amplitudeScale = 0.4;
    })).toBe(true);
    expect(layerMutation((layer) => {
      layer.cycleStretch = 3;
    })).toBe(true);
    expect(layerMutation((layer) => {
      layer.weight = layer.weight > 0.5 ? 0.1 : 1;
    })).toBe(true);
    expect(layerMutation((layer) => {
      layer.leader = !layer.leader;
    })).toBe(true);
    expect(layerMutation((layer) => {
      layer.team = layer.team === 0 ? 1 : 0;
    })).toBe(true);
    expect(layerMutation((layer) => {
      layer.mirrored = !layer.mirrored;
    })).toBe(true);
  });

  test("l'arc dramatique change le focus et l'amplitude des moteurs", () => {
    const patch = realisticPatch(2);
    const fixture = mobilesOf(patch)[0]!;
    const source = melodyCue("balayage");
    const frame = frameOf(source, 3);
    const poseWith = (arc: { excitement: number; motion: number; focus: "sol" | "ecran" | "salle" }) =>
      mobileAim({
        patch,
        fixture,
        frame,
        figure: "balayage",
        deviceIndex: 0,
        deviceCount: 2,
        lateral: -1,
        arc,
      });
    const sol = poseWith({ excitement: 0.5, motion: 0.8, focus: "sol" });
    const salle = poseWith({ excitement: 0.5, motion: 0.8, focus: "salle" });
    const ecran = poseWith({ excitement: 0.5, motion: 0.8, focus: "ecran" });
    const faible = poseWith({ excitement: 0.5, motion: 0.1, focus: "salle" });
    const fort = poseWith({ excitement: 0.5, motion: 1, focus: "salle" });

    const differs = (a: typeof sol, b: typeof sol): boolean =>
      a.panMotorDeg !== b.panMotorDeg || a.tiltMotorDeg !== b.tiltMotorDeg;
    expect(differs(sol, salle)).toBe(true);
    expect(differs(ecran, salle)).toBe(true);
    expect(differs(sol, ecran)).toBe(true);
    expect(differs(faible, fort)).toBe(true);
    // Les angles moteur restent dans la course de la tête.
    const center = solveMobilePose(fixture, { x: 0, y: 1.5, z: 0 });
    expect(Number.isFinite(center.panMotorDeg)).toBe(true);
    for (const pose of [sol, salle, ecran, faible, fort]) {
      expect(pose.panMotorDeg).toBeGreaterThanOrEqual(fixture.placement.orientation.panZeroDeg);
      expect(pose.panMotorDeg).toBeLessThanOrEqual(
        fixture.placement.orientation.panZeroDeg + fixture.placement.orientation.panRangeDeg,
      );
    }
  });

  test("solo, duo et troupe produisent des comportements distincts", () => {
    const source = melodyCue("balayage");
    const soloPatch = realisticPatch(1);
    const duoPatch = realisticPatch(2);
    const troupePatch = realisticPatch(3);

    // Même tête, même position et même adresse : seul le mode de salle change.
    const solo = signatureForFixture(soloPatch, source, "wash-droite");
    const duo = signatureForFixture(duoPatch, source, "wash-droite");
    const troupe = signatureForFixture(troupePatch, source, "wash-droite");
    expect(new Set([solo, duo, troupe]).size).toBe(3);

    const frame = frameOf(source, 2);
    const duoUnivers = direct({ frame, settings: DEFAULT_SETTINGS, patch: duoPatch });
    const duoMobiles = mobilesOf(duoPatch);
    const duoAngles = duoMobiles.map((fixture) => anglesOf(duoUnivers, fixture));
    expect(duoAngles[0]).not.toEqual(duoAngles[1]);

    const troupeUnivers = direct({ frame, settings: DEFAULT_SETTINGS, patch: troupePatch });
    const troupeAngles = mobilesOf(troupePatch).map((fixture) =>
      anglesOf(troupeUnivers, fixture),
    );
    expect(new Set(troupeAngles.map((entry) => `${entry.pan.toFixed(2)}:${entry.tilt.toFixed(2)}`)).size)
      .toBeGreaterThanOrEqual(2);
  });

  function maxFrameDeltas(
    patch: Patch,
    source: ShowCue,
    options: { startBeat: number; endBeat: number; step: number; cycleStretch?: number },
  ): { pan: number; tilt: number; frames: number } {
    const mobiles = mobilesOf(patch);
    let previous: Array<{ pan: number; tilt: number }> | null = null;
    let maxPan = 0;
    let maxTilt = 0;
    let frames = 0;
    for (let beat = options.startBeat; beat <= options.endBeat + 1e-9; beat += options.step) {
      const beatIndex = Math.floor(beat);
      const beatPhase = beat - beatIndex;
      const current = frameOf(source, beatIndex, { beatPhase });
      let plan: ReturnType<typeof compileCue> | null = null;
      if (options.cycleStretch !== undefined) {
        plan = compileCue(source, {
          patch,
          beatIndex: current.beatIndex,
          beatPhase: current.beatPhase,
          beatPeriodSec: 0.5,
          time: current.t,
          seed: current.seed,
        });
        for (const device of plan.devices) {
          if (!mobiles.some((fixture) => fixture.id === device.fixtureId)) continue;
          device.layers.movement.cycleStretch = options.cycleStretch;
        }
      }
      const univers = direct({
        frame: current,
        settings: DEFAULT_SETTINGS,
        patch,
        cuePlan: plan,
      });
      const angles = mobiles.map((fixture) => anglesOf(univers, fixture));
      if (previous !== null) {
        angles.forEach((entry, index) => {
          maxPan = Math.max(
            maxPan,
            Math.abs(angularDeltaDeg(previous![index]!.pan, entry.pan)),
          );
          maxTilt = Math.max(maxTilt, Math.abs(entry.tilt - previous![index]!.tilt));
        });
        frames += 1;
      }
      previous = angles;
    }
    return { pan: maxPan, tilt: maxTilt, frames };
  }

  test("l'amplitude compilée reste continue sur la timeline réaliste", () => {
    const patch = realisticPatch(2);
    const deltas = maxFrameDeltas(patch, melodyCue("balayage"), {
      startBeat: 0,
      endBeat: 8,
      step: 0.02,
    });
    expect(deltas.frames).toBeGreaterThan(300);
    // Un pas DMX pan vaut 360 / 255 = 1,41 deg sur la salle réelle : la cible
    // ne saute plus entre deux frames quand la primitive traverse le centre.
    expect(deltas.pan).toBeLessThanOrEqual(3);
    expect(deltas.tilt).toBeLessThanOrEqual(3);
  });

  test("un cycle étiré ralentit sans saut de phase au repli", () => {
    const patch = realisticPatch(2);
    const deltas = maxFrameDeltas(patch, melodyCue("balayage"), {
      startBeat: 0,
      endBeat: 16,
      step: 0.05,
      cycleStretch: 3,
    });
    expect(deltas.frames).toBeGreaterThan(300);
    expect(deltas.pan).toBeLessThanOrEqual(3);
    expect(deltas.tilt).toBeLessThanOrEqual(3);
  });

  test("un mobile d'accent garde ses sauts sans casser le mouvement des autres", () => {
    const source = melodyCue("balayage");
    const duoPatch = realisticPatch(2);
    const accentPatch = realisticPatch(2, true);
    const accentFrameA = frameOf(source, 4, { beatPhase: 0.1 });
    const accentFrameB = frameOf(source, 4, { beatPhase: 0.4 });
    const accentUniversA = direct({
      frame: accentFrameA,
      settings: DEFAULT_SETTINGS,
      patch: accentPatch,
    });
    const accentUniversB = direct({
      frame: accentFrameB,
      settings: DEFAULT_SETTINGS,
      patch: accentPatch,
    });
    const [ambient, accent] = mobilesOf(accentPatch);
    expect(anglesOf(accentUniversA, accent!)).toEqual(anglesOf(accentUniversB, accent!));
    expect(anglesOf(accentUniversA, ambient!)).not.toEqual(anglesOf(accentUniversB, ambient!));

    const duoUnivers = direct({
      frame: accentFrameA,
      settings: DEFAULT_SETTINGS,
      patch: duoPatch,
    });
    const [left, right] = mobilesOf(duoPatch);
    expect(anglesOf(duoUnivers, left!)).not.toEqual(anglesOf(duoUnivers, right!));
  });

  test("le mouvement unifié reste une fonction pure de la frame", () => {
    const patch = realisticPatch(2);
    const frame = frameOf(cueWithMovement("balayage"), 5);
    const first = direct({ frame, settings: DEFAULT_SETTINGS, patch });
    const second = direct({ frame, settings: DEFAULT_SETTINGS, patch });
    expect([...first]).toEqual([...second]);
  });
});



describe("continuité du pan sur la course réelle 360 et le cas optionnel 540", () => {
  test("le balayage reste continu sur la salle 360 et sur un matériel 540", () => {
    const patch = realisticPatch(2);
    const wash360 = instantiateTemplate(
      TEMPLATES.find((entry) => entry.id === "wash-rgbw-11ch")!,
      61,
      "wash-360",
    );
    wash360.placement.position = { x: 5, y: 0, z: 0 };
    wash360.placement.mount = "sol";
    wash360.placement.orientation = {
      panZeroDeg: -90,
      tiltZeroDeg: 16.7,
      panRangeDeg: 360,
      tiltRangeDeg: 180,
    };
    // Cas optionnel explicite : matériel à course de 540°.
    const wash540 = instantiateTemplate(
      TEMPLATES.find((entry) => entry.id === "wash-rgbw-9ch")!,
      81,
      "wash-540",
    );
    wash540.placement.position = { x: 5, y: 0, z: 0 };
    wash540.placement.mount = "sol";
    wash540.placement.orientation = {
      panZeroDeg: -90,
      tiltZeroDeg: 16.7,
      panRangeDeg: 540,
      tiltRangeDeg: 180,
    };
    patch.fixtures.push(wash360, wash540);
    patch.points.push(
      { id: "test-avant", name: "Avant", position: { x: 0, y: 2.5, z: 3 }, kind: "zone" },
      { id: "test-arriere", name: "Arriere", position: { x: 0, y: 2.5, z: -3 }, kind: "zone" },
    );

    const source = melodyCue("balayage");
    const mobiles = mobilesOf(patch);
    const previous = new Map<string, number>();
    const courses360 = new Map<string, { min: number; max: number; maxStep: number }>();
    let maxRaw540 = 0;
    let min540 = Infinity;
    let max540 = -Infinity;

    for (let beat = 0; beat <= 8 + 1e-9; beat += 0.02) {
      const beatIndex = Math.floor(beat);
      const beatPhase = beat - beatIndex;
      const current = frameOf(source, beatIndex, { beatPhase });
      const univers = direct({ frame: current, settings: DEFAULT_SETTINGS, patch });

      for (const fixture of mobiles) {
        const pan = anglesOf(univers, fixture).pan;
        const zero = fixture.placement.orientation.panZeroDeg;
        const range = fixture.placement.orientation.panRangeDeg;
        const before = previous.get(fixture.id);
        const relative = pan - zero;
        if (Math.abs(range - 540) < 1e-6) {
          if (before !== undefined) {
            maxRaw540 = Math.max(maxRaw540, Math.abs(pan - before));
          }
          min540 = Math.min(min540, relative);
          max540 = Math.max(max540, relative);
        } else if (Math.abs(range - 360) < 1e-6) {
          const stats = courses360.get(fixture.id) ?? {
            min: Infinity,
            max: -Infinity,
            maxStep: 0,
          };
          if (before !== undefined) {
            stats.maxStep = Math.max(
              stats.maxStep,
              Math.abs(angularDeltaDeg(before, pan)),
            );
          }
          stats.min = Math.min(stats.min, relative);
          stats.max = Math.max(stats.max, relative);
          courses360.set(fixture.id, stats);
        }
        previous.set(fixture.id, pan);
      }
    }

    // La salle réelle est en 360° : chaque tête traverse le zéro et garde un
    // pas borné à un cran DMX (1,41°).
    expect(courses360.size).toBe(3);
    for (const stats of courses360.values()) {
      expect(stats.maxStep).toBeLessThanOrEqual(1.5);
      expect(stats.min).toBeLessThan(20);
      expect(stats.max).toBeGreaterThan(340);
    }
    // Robustesse : le cas optionnel 540° reste continu sur toute sa course.
    expect(min540).toBeLessThan(350);
    expect(max540).toBeGreaterThan(370);
    expect(maxRaw540).toBeLessThanOrEqual(3.1);
  });
});

describe("planification cinématique des figures sur la salle réelle", () => {
  const DT = 0.01;

  interface ScanResult {
    maxPanSpeed: number;
    maxTiltSpeed: number;
    panAmplitude: number;
    tiltAmplitude: number;
    boundFrames: number;
    maxPhraseIndex: number;
  }

  function scan(
    patch: Patch,
    source: ShowCue,
    durationSec: number,
    readAngles: (univers: Uint8Array, fixture: Fixture) => { pan: number; tilt: number } = anglesOf,
  ): ScanResult {
    const mobiles = mobilesOf(patch);
    const previous = new Map<string, { pan: number; tilt: number }>();
    const basePan = new Map<string, number>();
    const panSeries = new Map<string, number[]>();
    const tiltSeries = new Map<string, number[]>();
    const result: ScanResult = {
      maxPanSpeed: 0,
      maxTiltSpeed: 0,
      panAmplitude: 0,
      tiltAmplitude: 0,
      boundFrames: 0,
      maxPhraseIndex: 0,
    };
    for (let t = 0; t <= durationSec + 1e-9; t += DT) {
      const beat = t * 2;
      const beatIndex = Math.floor(beat + 1e-9);
      const beatPhase = beat - beatIndex;
      const phraseIndex = Math.floor(beatIndex / 16);
      result.maxPhraseIndex = Math.max(result.maxPhraseIndex, phraseIndex);
      const univers = direct({
        frame: frameOf(source, beatIndex, {
          beatPhase,
          phraseIndex,
          beatInPhrase: beatIndex % 16,
        }),
        settings: DEFAULT_SETTINGS,
        patch,
      });
      for (const fixture of mobiles) {
        const angles = readAngles(univers, fixture);
        const before = previous.get(fixture.id);
        if (before !== undefined) {
          result.maxPanSpeed = Math.max(
            result.maxPanSpeed,
            Math.abs(angularDeltaDeg(before.pan, angles.pan)) / DT,
          );
          result.maxTiltSpeed = Math.max(
            result.maxTiltSpeed,
            Math.abs(angles.tilt - before.tilt) / DT,
          );
        }
        previous.set(fixture.id, angles);
        const zero = basePan.get(fixture.id) ?? angles.pan;
        basePan.set(fixture.id, zero);
        const panRel = zero + angularDeltaDeg(zero, angles.pan);
        const pans = panSeries.get(fixture.id) ?? [];
        const tilts = tiltSeries.get(fixture.id) ?? [];
        pans.push(panRel);
        tilts.push(angles.tilt);
        panSeries.set(fixture.id, pans);
        tiltSeries.set(fixture.id, tilts);
        const orientation = fixture.placement.orientation;
        const halfTilt = orientation.tiltRangeDeg / 2;
        const tiltRel = angles.tilt - orientation.tiltZeroDeg;
        if (
          Math.abs(tiltRel) >= halfTilt - 1 ||
          Math.abs(tiltRel + halfTilt) <= 1 ||
          Math.abs(tiltRel - halfTilt) <= 1
        ) {
          result.boundFrames += 1;
        }
      }
    }
    for (const fixture of mobiles) {
      const pans = panSeries.get(fixture.id) ?? [];
      const tilts = tiltSeries.get(fixture.id) ?? [];
      result.panAmplitude = Math.max(
        result.panAmplitude,
        Math.max(...pans) - Math.min(...pans),
      );
      result.tiltAmplitude = Math.max(
        result.tiltAmplitude,
        Math.max(...tilts) - Math.min(...tilts),
      );
    }
    return result;
  }

  // Sur le wash 9 canaux réel, pan et tilt n'ont qu'un gros canal 8 bits : le
  // seuil par trame est plafonné par la quantification (360/255 et 180/255 par
  // pas). Ce scan détecte surtout les sauts de cible ; la mesure fine de vitesse
  // se fait sur les canaux fins 16 bits dans le test suivant.
  test("chaque figure garde son amplitude et reste sous les vitesses moteur sur plusieurs phrases", () => {
    const patch = realisticPatch(2);
    const sources: Array<[string, ShowCue]> = [
      ["balayage", melodyCue("balayage")],
      ["vague", melodyCue("vague")],
      ["croisement", melodyCue("croisement")],
      ["cercle", melodyCue("cercle")],
      ["plafond", melodyCue("plafond")],
      ["saut", cue()],
    ];
    for (const [name, source] of sources) {
      source.end = 32;
      source.looks = source.looks.map((step) => ({ ...step, end: 32 }));
      const result = scan(patch, source, 32);
      expect(result.maxPhraseIndex, name).toBeGreaterThanOrEqual(2);
      expect(result.maxPanSpeed, name).toBeLessThanOrEqual(TUNING.panMaxSpeedDegPerSec);
      expect(result.maxTiltSpeed, name).toBeLessThanOrEqual(TUNING.tiltMaxSpeedDegPerSec);
      expect(result.panAmplitude, name).toBeGreaterThan(10);
      expect(result.tiltAmplitude, name).toBeGreaterThan(3.5);
      expect(result.boundFrames, name).toBe(0);
    }
  }, 20000);

  function mixedDropSource(): ShowCue {
    const source = cue();
    source.end = 32;
    source.looks = (
      ["balayage", "croisement", "vague", "plafond", "cercle", "balayage"] as const
    ).map((movement, index) => ({
      start: index * 5.3,
      end: index === 5 ? 32 : (index + 1) * 5.3,
      phraseIndex: index,
      look: "coupe",
      solo: "bascule",
      movement,
    }));
    return source;
  }

  test("les transitions de figure, sauts compris, restent continues sur plusieurs phrases", () => {
    const patch = realisticPatch(2);
    const result = scan(patch, mixedDropSource(), 32);
    expect(result.maxPhraseIndex).toBeGreaterThanOrEqual(2);
    expect(result.maxPanSpeed).toBeLessThanOrEqual(TUNING.panMaxSpeedDegPerSec);
    expect(result.maxTiltSpeed).toBeLessThanOrEqual(TUNING.tiltMaxSpeedDegPerSec);
    expect(result.boundFrames).toBe(0);
  });

  test("la vitesse réelle mesurée sur les canaux fins 16 bits tient les limites", () => {
    const patch = realisticPatch16();
    const result = scan(patch, mixedDropSource(), 32, anglesOf16);
    expect(result.maxPhraseIndex).toBeGreaterThanOrEqual(2);
    expect(result.maxPanSpeed).toBeGreaterThan(1);
    expect(result.maxPanSpeed).toBeLessThanOrEqual(TUNING.panMaxSpeedDegPerSec);
    expect(result.maxTiltSpeed).toBeLessThanOrEqual(TUNING.tiltMaxSpeedDegPerSec);
    expect(result.boundFrames).toBe(0);
  });

  function scanBoundaries(
    patch: Patch,
    frameAt: (t: number) => FrameState,
    readAngles: (univers: Uint8Array, fixture: Fixture) => { pan: number; tilt: number },
  ): { maxPanSpeed: number; maxTiltSpeed: number; boundFrames: number } {
    const mobiles = mobilesOf(patch);
    const previous = new Map<string, { pan: number; tilt: number }>();
    let maxPanSpeed = 0;
    let maxTiltSpeed = 0;
    let boundFrames = 0;
    for (let t = 0; t <= 32 + 1e-9; t += DT) {
      const univers = direct({ frame: frameAt(t), settings: DEFAULT_SETTINGS, patch });
      for (const fixture of mobiles) {
        const angles = readAngles(univers, fixture);
        const before = previous.get(fixture.id);
        if (before !== undefined) {
          maxPanSpeed = Math.max(
            maxPanSpeed,
            Math.abs(angularDeltaDeg(before.pan, angles.pan)) / DT,
          );
          maxTiltSpeed = Math.max(
            maxTiltSpeed,
            Math.abs(angles.tilt - before.tilt) / DT,
          );
        }
        previous.set(fixture.id, angles);
        const orientation = fixture.placement.orientation;
        const halfTilt = orientation.tiltRangeDeg / 2;
        const tiltRel = angles.tilt - orientation.tiltZeroDeg;
        if (Math.abs(Math.abs(tiltRel) - halfTilt) <= 1) boundFrames += 1;
      }
    }
    return { maxPanSpeed, maxTiltSpeed, boundFrames };
  }

  function boundaryFrame(
    source: ShowCue,
    t: number,
    extra: Partial<FrameState> = {},
  ): FrameState {
    const beat = t * 2;
    const beatIndex = Math.floor(beat + 1e-9);
    const beatPhase = beat - beatIndex;
    const phraseIndex = Math.floor(beatIndex / 16);
    return frameOf(source, beatIndex, {
      beatPhase,
      phraseIndex,
      beatInPhrase: beatIndex % 16,
      t,
      ...extra,
    });
  }

  test("les frontières d'énergie, de cue, de rôle et de graine restent bornées en 16 bits", () => {
    const patch = realisticPatch16();
    const dropCue = cue({
      start: 0,
      end: 32,
      looks: [{ ...cue().looks[0]!, start: 0, end: 32, movement: "balayage" }],
    });
    const dropFirst = {
      ...dropCue,
      end: 16,
      looks: [{ ...dropCue.looks[0]!, start: 0, end: 16 }],
    };
    const cueNext = {
      ...dropCue,
      index: 1,
      start: 16,
      end: 32,
      looks: [{ ...dropCue.looks[0]!, start: 16, end: 32 }],
    };
    const refrainNext = {
      ...cueNext,
      role: "refrain" as const,
      mood: "pulse" as const,
      reason: "section" as const,
      sceneIndex: 1,
    };
    const scenarios: Array<[string, (t: number) => FrameState]> = [
      [
        "rampe d'énergie autour de 0,75",
        (t) => boundaryFrame(dropCue, t, { energy: 0.74 + 0.02 * (t / 32) }),
      ],
      [
        "changement de graine",
        (t) => boundaryFrame(dropCue, t, { seed: t < 16 ? 3 : 4 }),
      ],
      [
        "changement de cue",
        (t) => boundaryFrame(t < 16 ? dropFirst : cueNext, t),
      ],
      [
        "changement de rôle et de scène",
        (t) => {
          if (t < 16) return boundaryFrame(dropFirst, t);
          const current = boundaryFrame(refrainNext, t);
          return {
            ...current,
            scene: { ...current.scene, start: 16, end: 32 },
          };
        },
      ],
    ];
    for (const [name, frameAt] of scenarios) {
      const result = scanBoundaries(patch, frameAt, anglesOf16);
      expect(result.maxPanSpeed, name).toBeLessThanOrEqual(TUNING.panMaxSpeedDegPerSec);
      expect(result.maxTiltSpeed, name).toBeLessThanOrEqual(TUNING.tiltMaxSpeedDegPerSec);
      expect(result.boundFrames, name).toBe(0);
    }
  }, 20000);

  test("le balayage angulaire des lyres traverse vraiment la salle", () => {
    const patch = realisticPatch16();
    const mobiles = mobilesOf(patch);
    const source = melodyCue("balayage");
    const frames: Uint8Array[] = [];
    for (let beat = 0; beat < 32; beat += 0.05) {
      const beatIndex = Math.floor(beat);
      frames.push(
        direct({
          frame: frameOf(source, beatIndex, { beatPhase: beat - beatIndex }),
          settings: DEFAULT_SETTINGS,
          patch,
        }),
      );
    }
    for (const fixture of mobiles) {
      const amplitude = amplitudeOf(fixture, frames);
      expect(amplitude.pan).toBeGreaterThan(55);
      expect(amplitude.tilt).toBeGreaterThan(18);
    }
  }, 20000);

  test("la sortie reste déterministe sur le patch réel", () => {
    const patch = realisticPatch(2);
    const source = melodyCue("vague");
    const frame = frameOf(source, 3, { beatPhase: 0.25 });
    const first = direct({ frame, settings: DEFAULT_SETTINGS, patch });
    const second = direct({ frame, settings: DEFAULT_SETTINGS, patch });
    expect([...first]).toEqual([...second]);
  });
});

describe("couverture réelle de la salle par les lyres", () => {
  test("chaque lyre atteint tous les points : zone, écran, murs et plafond", () => {
    const patch = realisticPatch(2);
    const points = allAimPoints(patch);
    const required = [
      "auto-zone-centre",
      "auto-ecran-haut-centre",
      "auto-ecran-centre",
      "auto-ecran-bas-centre",
      "auto-mur-gauche",
      "auto-mur-droit",
      "auto-plafond-centre",
    ];
    const kinds: AimPointKind[] = ["zone", "ecran", "mur", "plafond"];

    expect(points.length).toBe(25);
    for (const fixture of mobilesOf(patch)) {
      const reachable = points.filter((point) => {
        const reach = aimReach(fixture, point, TUNING.mobilePointMarginDeg);
        return reach.reachable && reach.distanceM >= 0.4;
      });
      const ids = new Set(reachable.map((point) => point.id));
      expect(reachable.length).toBe(points.length);
      for (const id of required) expect(ids.has(id)).toBe(true);
      for (const kind of kinds) {
        expect(reachable.some((point) => point.kind === kind)).toBe(true);
      }
    }
  });

  test("les figures gardent une amplitude pan et tilt réelle sur le patch de la salle", () => {
    const patch = realisticPatch(2);
    const mobiles = mobilesOf(patch);
    const figures = ["balayage", "vague", "croisement", "cercle", "plafond"] as const;
    let globalMinTilt = Infinity;
    let globalMaxTilt = -Infinity;

    for (const figure of figures) {
      const source = melodyCue(figure);
      const frames: Uint8Array[] = [];
      for (let beat = 0; beat < 16; beat += 0.25) {
        const beatIndex = Math.floor(beat);
        frames.push(
          direct({
            frame: frameOf(source, beatIndex, { beatPhase: beat - beatIndex }),
            settings: DEFAULT_SETTINGS,
            patch,
          }),
        );
      }
      for (const fixture of mobiles) {
        const amplitude = amplitudeOf(fixture, frames);
        expect(amplitude.pan).toBeGreaterThan(10);
        expect(amplitude.tilt).toBeGreaterThan(5);
        globalMinTilt = Math.min(globalMinTilt, amplitude.minTilt);
        globalMaxTilt = Math.max(globalMaxTilt, amplitude.maxTilt);
      }
    }
    // Le tilt n'est plus collé en haut : il descend sous la ligne de visée et
    // monte jusqu'au plafond.
    expect(globalMinTilt).toBeLessThan(14);
    expect(globalMaxTilt).toBeGreaterThan(35);
    expect(globalMaxTilt - globalMinTilt).toBeGreaterThan(25);
  });

  test("la montée lève et déplace réellement les lyres avec un cue", () => {
    const patch = realisticPatch(2);
    const source = melodyCue("balayage");
    source.role = "montee";
    source.reason = "build";
    for (const fixture of mobilesOf(patch)) {
      let maxTiltLift = -Infinity;
      let maxPanShift = 0;
      for (let beat = 0; beat < 8; beat += 0.5) {
        const beatIndex = Math.floor(beat);
        const beatPhase = beat - beatIndex;
        const low = direct({
          frame: frameOf(source, beatIndex, { beatPhase, build: 0, buildStrength: 0 }),
          settings: DEFAULT_SETTINGS,
          patch,
        });
        const high = direct({
          frame: frameOf(source, beatIndex, { beatPhase, build: 1, buildStrength: 1 }),
          settings: DEFAULT_SETTINGS,
          patch,
        });
        const before = anglesOf(low, fixture);
        const after = anglesOf(high, fixture);
        maxTiltLift = Math.max(maxTiltLift, after.tilt - before.tilt);
        maxPanShift = Math.max(
          maxPanShift,
          Math.abs(angularDeltaDeg(before.pan, after.pan)),
        );
      }
      expect(maxTiltLift).toBeGreaterThan(6);
      expect(maxPanShift).toBeGreaterThan(10);
    }
  });
});
