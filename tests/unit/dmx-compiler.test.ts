/**
 * Tests du compilateur d'intentions de cue (issue #277).
 *
 * Un même cue doit se décliner en mono, duo et troupe sans changer sa
 * sémantique. Les tests vérifient la variante choisie, la richesse de la
 * variante mono, la répartition des couches par zones et rôles en troupe, la
 * symétrie en duo, ainsi que les capacités, les vitesses mécaniques et les
 * budgets de sécurité.
 */

import { describe, expect, test } from "bun:test";

import { aimAngles, axisMotorBounds, degreesToDmx, dmxToDegrees } from "../../src/core/dmx/aim";
import { canApply } from "../../src/core/dmx/capabilities";
import {
  COMPILED_PLAN_VERSION,
  CUE_INTENTIONS,
  compileCue,
  compileIntentions,
  cueVariantFor,
  devicePlanAt,
  intentionsFromCue,
  primaryIntention,
  type CompiledCuePlan,
  type CueCompileSource,
} from "../../src/core/dmx/compiler";
import { direct } from "../../src/core/dmx/director";
import {
  computeDmxMetrics,
  type DmxFixtureReading,
  type DmxSample,
  type DmxSide,
} from "../../src/core/dmx/metrics";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { rigProfile } from "../../src/core/dmx/rig";
import { spatialRoom } from "../../src/core/dmx/spatial";
import {
  LYRE_STROBE_CALIBRATION,
  heldStrobeFrequency,
  strobeChannelDmx,
} from "../../src/core/dmx/strobe";
import { zoneCenterPoint } from "../../src/core/dmx/zone";
import { TUNING } from "../../src/core/dmx/tuning";
import type { Fixture, Patch, Room } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import type { Palette } from "../../src/core/show";
import type { ShowCue } from "../../src/core/score";
import {
  SIMULATOR_HEIGHT,
  SIMULATOR_WIDTH,
  createSimulatorView,
  drawSimulator,
} from "../../src/dmx/simulator";
import { DEFAULT_SETTINGS } from "../../src/types";

const ROOM: Room = { width: 10, depth: 8, height: 4, trussHeight: 3.5 };
const WIDTHS: Record<number, number[]> = {
  1: [0],
  2: [-3, 3],
  4: [-4, -1.3, 1.3, 4],
  6: [-4.2, -2.5, -0.8, 0.8, 2.5, 4.2],
};

function lyre(id: string, x: number, base: number, role?: Fixture["role"]): Fixture {
  return {
    id,
    name: id,
    category: "lyre",
    ...(role === undefined ? {} : { role }),
    channels: [
      { address: base, fn: "pan" },
      { address: base + 1, fn: "tilt" },
      { address: base + 2, fn: "dimmer" },
      { address: base + 3, fn: "rouge" },
      { address: base + 4, fn: "vert" },
      { address: base + 5, fn: "bleu" },
      { address: base + 6, fn: "strobe" },
    ],
    placement: {
      position: { x, y: 3.5, z: -2 },
      mount: "pont",
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

function fixedWash(id: string, x: number, base: number, role?: Fixture["role"]): Fixture {
  return {
    id,
    name: id,
    category: "wash-fixe",
    ...(role === undefined ? {} : { role }),
    channels: [
      { address: base, fn: "rouge" },
      { address: base + 1, fn: "vert" },
      { address: base + 2, fn: "bleu" },
      { address: base + 3, fn: "blanc" },
      { address: base + 4, fn: "dimmer" },
    ],
    placement: {
      position: { x, y: 0, z: -3.5 },
      mount: "sol",
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

function patchOf(count: 1 | 2 | 4 | 6): Patch {
  const fixtures = WIDTHS[count]!.map((x, index) => lyre(`lyre-${index}`, x, 1 + index * 16));
  return { ...createEmptyPatch(), room: { ...ROOM }, fixtures };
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
    gestures: [
      { level: "4", start: 0, end: 10, kind: "frapper", intensity: 0.9 },
      { level: "4", start: 10, end: 20, kind: "tenir", intensity: 0.7 },
    ],
    looks: [
      {
        start: 0,
        end: 20,
        phraseIndex: 0,
        look: "coupe",
        solo: "bascule",
        movement: "croisement",
      },
    ],
    safety: { flash: 1, strobe: 1, white: true, motion: true },
    rhythm: { theme: "drop", motifs: ["kick"], startBar: 0 },
    rests: [],
    sceneIndex: 0,
  };
  return { ...base, ...overrides };
}

function compile(
  source: CueCompileSource,
  patch: Patch,
  extra: Parameters<typeof compileCue>[1] extends infer T
    ? T extends { patch: Patch }
      ? Partial<T>
      : never
    : never = {},
) {
  return compileCue(source, {
    patch,
    beatIndex: 0,
    beatPhase: 0,
    beatPeriodSec: 0.5,
    seed: 1,
    ...extra,
  });
}

describe("compilateur d'intentions : variantes et sémantique", () => {
  test("la variante suit le nombre d'appareils", () => {
    expect(cueVariantFor(createEmptyPatch())).toBe("mono");
    expect(cueVariantFor(patchOf(1))).toBe("mono");
    expect(cueVariantFor(patchOf(2))).toBe("duo");
    expect(cueVariantFor(patchOf(4))).toBe("troupe");
    expect(cueVariantFor(patchOf(6))).toBe("troupe");
  });

  test("la variante suit le même profil de salle que le directeur", () => {
    const fixed = [
      fixedWash("par-1", -4, 1),
      fixedWash("par-2", 4, 11),
      fixedWash("par-3", -4, 21),
      fixedWash("par-4", 4, 31),
    ];
    const build = (mobileCount: number): Patch => ({
      ...createEmptyPatch(),
      room: { ...ROOM },
      fixtures: [
        ...fixed,
        ...Array.from({ length: mobileCount }, (_, index) =>
          lyre(`mobile-${index}`, index % 2 === 0 ? -3 : 3, 40 + index * 10),
        ),
      ],
    });
    for (const [mobileCount, mode, variant] of [
      [1, "troupe", "troupe"],
      [2, "duo", "duo"],
      [3, "troupe", "troupe"],
    ] as const) {
      const patch = build(mobileCount);
      expect(rigProfile(patch).mode).toBe(mode);
      expect(cueVariantFor(patch)).toBe(variant);
    }
    expect(cueVariantFor({ ...createEmptyPatch(), fixtures: fixed })).toBe("troupe");
  });

  test("les dix intentions sont reconnues et l'ordre reste stable", () => {
    expect(CUE_INTENTIONS).toHaveLength(10);
    expect(new Set(CUE_INTENTIONS).size).toBe(10);
    const opening = intentionsFromCue(
      cue({
        role: "intro",
        mood: "aerien",
        reason: "ouverture",
        intent: { energy: 0.3, contrast: 0.2, focus: "sol", color: "track" },
        gestures: [{ level: "4", start: 0, end: 20, kind: "respirer", intensity: 0.3 }],
      }),
    );
    expect(opening).toContain("ouvrir");
    expect(opening).toContain("respirer");
    expect(opening).toContain("theme");

    const impact = intentionsFromCue(cue());
    expect(impact).toContain("frapper");
    expect(impact).toContain("blanc");

    const finale = intentionsFromCue(
      cue({
        role: "finale",
        mood: "calme",
        reason: "finale",
        intent: { energy: 0.15, contrast: 0.2, focus: "sol", color: "track" },
        gestures: [{ level: "4", start: 0, end: 20, kind: "retomber", intensity: 0.15 }],
      }),
    );
    expect(finale).toContain("fermer");
    expect(finale).toContain("fin");
    expect(finale).toContain("repos");
    expect(intentionsFromCue(cue())).toEqual(impact);
  });

  test("un même cue garde ses intentions et son intention dominante sur 1, 2, 4 et 6 appareils", () => {
    const source = cue();
    const reference = compile(source, patchOf(1));
    expect(reference.intentions).toEqual(["frapper", "blanc", "theme"]);
    expect(reference.primary).toBe("frapper");
    for (const count of [2, 4, 6] as const) {
      const plan = compile(source, patchOf(count));
      expect(plan.intentions).toEqual(reference.intentions);
      expect(plan.primary).toBe(reference.primary);
    }
  });

  test("compileIntentions accepte une intention explicite sans cue", () => {
    const patch = patchOf(4);
    for (const intention of CUE_INTENTIONS) {
      const plan = compileIntentions([intention], { patch });
      expect(plan.intentions).toEqual([intention]);
      expect(plan.primary).toBe(intention);
      expect(plan.version).toBe(COMPILED_PLAN_VERSION);
      expect(plan.devices).toHaveLength(4);
    }
  });

  test("primaryIntention départage selon l'ordre sémantique", () => {
    expect(primaryIntention(["balayer", "repos", "theme"])).toBe("repos");
    expect(primaryIntention(["blanc", "frapper"])).toBe("frapper");
    expect(primaryIntention([])).toBe("theme");
  });
});

describe("compilateur d'intentions : variante mono la plus riche", () => {
  test("un appareil seul reçoit toutes les couches capables superposées", () => {
    const patch = patchOf(1);
    const plan = compile(cue(), patch);
    expect(plan.variant).toBe("mono");
    expect(plan.devices).toHaveLength(1);
    const device = plan.devices[0]!;
    expect(device.solo).toBe(true);
    expect(device.soloLook).toBe("bascule");
    expect(device.layers.wash.active).toBe(true);
    expect(device.layers.movement.active).toBe(true);
    expect(device.layers.accent.active).toBe(true);
    expect(device.layers.strobe.active).toBe(true);
    expect(device.layers.wash.solo).toBe(true);
    expect(device.layers.wash.pattern).toBe("bascule");
    for (const layer of ["wash", "movement", "accent", "strobe"] as const) {
      expect(plan.coverage[layer]).toEqual([patch.fixtures[0]!.id]);
    }
  });

  test("sans étape de look dans le cue, la variante mono choisit le look solo le plus riche du rôle", () => {
    const patch = patchOf(1);
    const drop = compile(cue({ looks: [] }), patch, { seed: 3 });
    expect(drop.devices[0]!.soloLook).toBe("bascule");
    const intro = compile(
      cue({
        role: "intro",
        mood: "aerien",
        reason: "ouverture",
        looks: [],
        intent: { energy: 0.4, contrast: 0.2, focus: "sol", color: "track" },
        gestures: [],
      }),
      patch,
      { seed: 3 },
    );
    expect(intro.devices[0]!.soloLook).toBe("respiration");
  });

  test("une lampe fixe ne reçoit pas de mouvement", () => {
    const fixture = fixedWash("fixe", 0, 1);
    const patch: Patch = { ...createEmptyPatch(), room: { ...ROOM }, fixtures: [fixture] };
    const plan = compile(cue(), patch);
    const device = plan.devices[0]!;
    expect(device.layers.movement.active).toBe(false);
    expect(device.layers.movement.amplitudeScale).toBe(0);
    expect(device.layers.wash.active).toBe(true);
    expect(device.layers.accent.active).toBe(true);
    expect(device.capabilities.movement).toBe(false);
  });
});

describe("compilateur d'intentions : duo, symétrie et troupe", () => {
  test("en duo, les deux côtés portent les couches et le meneur alterne", () => {
    const patch = patchOf(2);
    const left = compile(cue(), patch, { beatIndex: 0 });
    const right = compile(cue(), patch, { beatIndex: 8 });
    expect(left.variant).toBe("duo");
    expect(left.coverage.wash).toHaveLength(2);
    expect(left.coverage.movement).toHaveLength(2);
    expect(left.coverage.accent).toHaveLength(2);
    expect(left.coverage.strobe).toHaveLength(2);
    for (const plan of [left, right]) {
      const sides = new Set(plan.devices.map((device) => device.side));
      expect(sides.has("gauche")).toBe(true);
      expect(sides.has("droite")).toBe(true);
    }
    const leaderAt = (plan: typeof left): string | undefined =>
      plan.devices.find((device) => device.layers.accent.leader)?.side;
    expect(leaderAt(left)).toBe("gauche");
    expect(leaderAt(right)).toBe("droite");
    const mirrored = new Set(left.devices.map((device) => device.layers.movement.mirrored));
    expect(mirrored.has(true)).toBe(true);
  });

  test("en troupe, le wash suit les rôles et le mouvement reste sur les têtes mobiles", () => {
    const ambiant = fixedWash("amb-1", -4, 1);
    const ambiant2 = fixedWash("amb-2", 4, 11);
    const accentLeft = fixedWash("acc-g", -1, 21, "accent");
    const accentRight = fixedWash("acc-d", 1, 31, "accent");
    const patch: Patch = {
      ...createEmptyPatch(),
      room: { ...ROOM },
      fixtures: [ambiant, accentLeft, ambiant2, accentRight],
    };
    const plan = compile(cue(), patch, { beatIndex: 0 });
    expect(plan.variant).toBe("troupe");
    expect(plan.coverage.wash.sort()).toEqual(["amb-1", "amb-2"]);
    expect(plan.coverage.accent.sort()).toEqual(["acc-d", "acc-g"]);
    expect(plan.coverage.movement).toHaveLength(0);
    for (const device of plan.devices) {
      if (device.role === "accent") {
        expect(device.layers.wash.active).toBe(false);
        expect(device.layers.accent.active).toBe(true);
      }
    }
  });

  test("en troupe, les appareils centraux gardent accent et strobe avec le côté choisi", () => {
    const patch: Patch = {
      ...createEmptyPatch(),
      room: { ...ROOM },
      fixtures: [
        lyre("lyre-gauche", -4, 1),
        lyre("lyre-centre", 0, 17),
        lyre("lyre-droite", 4, 33),
      ],
    };
    const left = compile(cue(), patch, { beatIndex: 0 });
    const right = compile(cue(), patch, { beatIndex: 4 });
    expect(left.variant).toBe("troupe");
    expect(left.coverage.accent.sort()).toEqual(["lyre-centre", "lyre-gauche"]);
    expect(left.coverage.strobe.sort()).toEqual(["lyre-centre", "lyre-gauche"]);
    expect(right.coverage.accent.sort()).toEqual(["lyre-centre", "lyre-droite"]);
    expect(right.coverage.strobe.sort()).toEqual(["lyre-centre", "lyre-droite"]);
  });

  test("un cue de repos garde le mouvement actif pendant que la lumière baisse", () => {
    const patch = patchOf(1);
    const plan = compile(
      cue({
        role: "couplet",
        mood: "calme",
        reason: "section",
        intent: { energy: 0.1, contrast: 0.2, focus: "salle", color: "track" },
        looks: [
          {
            start: 0,
            end: 20,
            phraseIndex: 0,
            look: "respiration",
            solo: "respiration",
            movement: "plafond",
          },
        ],
      }),
      patch,
    );
    const movement = plan.devices[0]!.layers.movement;

    expect(plan.intentions).toContain("repos");
    expect(movement.active).toBe(true);
    expect(movement.kind).toBe("plafond");
    expect(movement.target.lift).toBeGreaterThan(0);
  });

  test("en troupe de six têtes, les accents et strobes alternent par côté", () => {
    const patch = patchOf(6);
    const left = compile(cue(), patch, { beatIndex: 0 });
    const right = compile(cue(), patch, { beatIndex: 4 });
    expect(left.variant).toBe("troupe");
    expect(left.coverage.wash).toHaveLength(6);
    expect(left.coverage.movement).toHaveLength(6);
    expect(left.coverage.accent.length).toBeGreaterThan(0);
    expect(left.coverage.accent.length).toBeLessThan(6);
    expect(left.coverage.strobe.length).toBeGreaterThan(0);
    const sideOfIds = (plan: typeof left): Set<string> =>
      new Set(
        plan.devices
          .filter((device) => device.layers.accent.active)
          .map((device) => device.side),
      );
    expect(sideOfIds(left)).toEqual(new Set(["gauche"]));
    expect(sideOfIds(right)).toEqual(new Set(["droite"]));
  });

  test("des scanners renforts gardent le duo du couple et reçoivent ses accents", () => {
    const scanner = (id: string, base: number): Fixture => ({
      ...lyre(id, 0, base),
      category: "scanner",
    });
    const patch: Patch = {
      ...createEmptyPatch(),
      room: { ...ROOM },
      fixtures: [
        lyre("wash", -3, 1),
        fixedWash("par", 3, 17),
        scanner("scan-1", 33),
        scanner("scan-2", 49),
      ],
    };
    expect(cueVariantFor(patch)).toBe("duo");
    const plan = compile(cue(), patch, { beatIndex: 0 });
    expect(plan.variant).toBe("duo");
    expect(plan.coverage.accent).toHaveLength(4);
    expect(plan.coverage.movement.sort()).toEqual(["scan-1", "scan-2", "wash"]);
  });

  test("le plan ne dépend ni de l'ordre du patch ni des identifiants seuls", () => {
    const patch = patchOf(4);
    const shuffled: Patch = {
      ...patch,
      fixtures: [patch.fixtures[2]!, patch.fixtures[0]!, patch.fixtures[3]!, patch.fixtures[1]!],
    };
    const source = cue();
    expect(compile(source, shuffled)).toEqual(compile(source, patch));
  });

  test("deux appels identiques donnent le même plan", () => {
    for (const count of [1, 2, 4, 6] as const) {
      const patch = patchOf(count);
      const source = cue({ index: 3 });
      expect(compile(source, patch, { beatIndex: 9, beatPhase: 0.4 })).toEqual(
        compile(source, patch, { beatIndex: 9, beatPhase: 0.4 }),
      );
    }
  });
});

describe("compilateur d'intentions : capacités, mécanique et sécurité", () => {
  test("une cible mécanique reste dans les bornes et le rythme peut s'étirer", () => {
    for (const count of [1, 2, 4, 6] as const) {
      const plan = compile(cue(), patchOf(count), { beatIndex: 2, beatPhase: 0.5 });
      for (const device of plan.devices) {
        const movement = device.layers.movement;
        expect(movement.amplitudeScale).toBeGreaterThanOrEqual(0);
        expect(movement.amplitudeScale).toBeLessThanOrEqual(1);
        expect(movement.cycleStretch).toBeGreaterThanOrEqual(1);
        expect(movement.cycleStretch).toBeLessThanOrEqual(TUNING.movementMaxCycleStretch);
        expect(Math.abs(movement.target.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(movement.target.z)).toBeLessThanOrEqual(1);
      }
    }
  });

  test("le mode réduit coupe flash, strobe, blanc et mouvement", () => {
    for (const count of [1, 2, 4, 6] as const) {
      const plan = compile(cue(), patchOf(count), { reduced: true });
      expect(plan.safety).toEqual({ flash: 0, strobe: 0, white: false, motion: false });
      for (const device of plan.devices) {
        expect(device.layers.movement.active).toBe(false);
        expect(device.layers.accent.active).toBe(false);
        expect(device.layers.strobe.active).toBe(false);
        expect(device.layers.wash.active).toBe(true);
        expect(device.layers.wash.color).not.toBe("white");
        expect(device.safety.motion).toBe(false);
      }
    }
  });

  test("les budgets du cue plafonnent les couches d'impact", () => {
    const source = cue({
      safety: { flash: 0.3, strobe: 0.2, white: false, motion: true },
    });
    const plan = compile(source, patchOf(6));
    expect(plan.safety).toEqual({ flash: 0.3, strobe: 0.2, white: false, motion: true });
    for (const device of plan.devices) {
      expect(device.layers.accent.level).toBeLessThanOrEqual(0.3);
      expect(device.layers.accent.white).toBe(false);
      expect(device.layers.strobe.intensity).toBeLessThanOrEqual(0.2);
      expect(device.layers.wash.color).not.toBe("white");
    }
    const noMotion = compile(
      cue({ safety: { flash: 1, strobe: 1, white: true, motion: false } }),
      patchOf(4),
    );
    expect(noMotion.coverage.movement).toHaveLength(0);
  });

  test("une intention blanc exige l'autorisation blanche", () => {
    const allowed = compileIntentions(["blanc"], {
      patch: patchOf(2),
      safety: { flash: 0.8, strobe: 0.5, white: true, motion: true },
    });
    expect(allowed.devices.every((device) => device.layers.wash.color === "white")).toBe(true);
    const refused = compileIntentions(["blanc"], {
      patch: patchOf(2),
      safety: { flash: 0.8, strobe: 0.5, white: false, motion: true },
    });
    expect(refused.devices.every((device) => device.layers.wash.color !== "white")).toBe(true);
    expect(refused.devices.every((device) => !device.layers.accent.white)).toBe(true);
  });

  test("un appareil sans couleur ni lumière ne reçoit aucune couche lumineuse", () => {
    const muet: Fixture = {
      ...lyre("muet", 0, 1),
      channels: [
        { address: 1, fn: "pan" },
        { address: 2, fn: "tilt" },
      ],
    };
    const patch: Patch = { ...createEmptyPatch(), room: { ...ROOM }, fixtures: [muet] };
    const plan = compile(cue(), patch);
    const device = plan.devices[0]!;
    expect(device.layers.wash.active).toBe(false);
    expect(device.layers.accent.active).toBe(false);
    expect(device.layers.strobe.active).toBe(false);
    expect(device.layers.movement.active).toBe(true);
    expect(device.capabilities.color).toBe(false);
    expect(device.capabilities.movement).toBe(true);
    expect(canApply(muet, "couleur")).toBe(false);
  });

  test("le strobe matériel est distingué du hachage logiciel", () => {
    const fixed = fixedWash("fixe", 0, 1);
    const mobile = lyre("mobile", 0, 20);
    const patch: Patch = { ...createEmptyPatch(), room: { ...ROOM }, fixtures: [fixed, mobile] };
    const plan = compile(cue(), patch);
    const fixedPlan = devicePlanAt(plan, "fixe");
    const mobilePlan = devicePlanAt(plan, "mobile");
    expect(fixedPlan).not.toBeNull();
    expect(mobilePlan).not.toBeNull();
    expect(fixedPlan!.layers.strobe.active).toBe(true);
    expect(fixedPlan!.layers.strobe.hardware).toBe(false);
    expect(mobilePlan!.layers.strobe.hardware).toBe(true);
    expect(devicePlanAt(plan, "absent")).toBeNull();
  });

  test("chaque appareil du plan correspond au modèle spatial du patch", () => {
    for (const count of [1, 2, 4, 6] as const) {
      const patch = patchOf(count);
      const plan = compile(cue(), patch);
      const spatial = spatialRoom(patch);
      expect(plan.devices.map((device) => device.fixtureId)).toEqual(
        spatial.fixtures.map((entry) => entry.fixtureId),
      );
      expect(plan.devices.map((device) => device.rank)).toEqual(
        spatial.fixtures.map((entry) => entry.rank),
      );
    }
  });
});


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

function frame(cueSource: ShowCue, beatIndex: number): FrameState {
  return {
    t: cueSource.start + beatIndex * 0.5,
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
      mood: "explosif",
      role: "drop",
      reason: "drop",
    },
    palette: palette(),
    energy: 0.85,
    bass: 0.8,
    mid: 0.5,
    high: 0.5,
    beat: 0.9,
    beatPhase: 0.25,
    beatIndex,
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
    seed: 1,
    frame: 0,
    cue: cueSource,
  };
}

function readingOf(patch: Patch, fixture: Fixture, universe: Uint8Array): DmxFixtureReading {
  const spatial = spatialRoom(patch).fixtures.find((entry) => entry.fixtureId === fixture.id);
  const value = (fn: Fixture["channels"][number]["fn"]): number => {
    const channel = fixture.channels.find((slot) => slot.fn === fn);
    return channel === undefined ? 0 : (universe[channel.address - 1] ?? 0);
  };
  const orientation = fixture.placement.orientation;
  return {
    fixtureId: fixture.id,
    side: (spatial?.side ?? "centre") as DmxSide,
    role: fixture.role ?? "ambiance",
    dimmer: value("dimmer") / 255,
    strobe: value("strobe") / 255,
    panDeg: dmxToDegrees(
      value("pan"),
      orientation.panZeroDeg,
      orientation.panRangeDeg,
      fixture.placement.invert.pan,
    ),
    tiltDeg: dmxToDegrees(
      value("tilt"),
      axisMotorBounds(orientation, "tilt").minDeg,
      orientation.tiltRangeDeg,
      fixture.placement.invert.tilt,
    ),
  };
}

function samplesFor(patch: Patch, cueSource: ShowCue): DmxSample[] {
  const samples: DmxSample[] = [];
  for (let beatIndex = 0; beatIndex < 32; beatIndex += 2) {
    const current = frame(cueSource, beatIndex);
    const universe = direct({ frame: current, settings: DEFAULT_SETTINGS, patch });
    samples.push({
      time: current.t,
      fixtures: patch.fixtures.map((fixture) => readingOf(patch, fixture, universe)),
    });
  }
  return samples;
}

function stubContext(): { ctx: CanvasRenderingContext2D; lighterFills: number } {
  let lighterFills = 0;
  const gradient = { addColorStop() {} };
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    save() {},
    restore() {},
    fillRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc() {},
    createLinearGradient() {
      return gradient;
    },
    createRadialGradient() {
      return gradient;
    },
    fill() {
      if (ctx.globalCompositeOperation === "lighter") lighterFills += 1;
    },
    stroke() {},
    clip() {},
    transform() {},
    drawImage() {},
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    get lighterFills() {
      return lighterFills;
    },
  };
}

describe("compilateur d'intentions : simulation et métriques sur 1, 2, 4 et 6 appareils", () => {
  test("un même cue couvre chaque appareil et latéralise sur les quatre tailles de patch", () => {
    const source = cue();
    const reference = compile(source, patchOf(1));
    expect(reference.variant).toBe("mono");
    expect(reference.coverage.wash).toHaveLength(1);
    expect(reference.coverage.movement).toHaveLength(1);
    expect(reference.coverage.accent).toHaveLength(1);
    expect(reference.coverage.strobe).toHaveLength(1);

    for (const count of [1, 2, 4, 6] as const) {
      const patch = patchOf(count);
      const plan = compile(source, patch);
      const metrics = computeDmxMetrics(samplesFor(patch, source));

      expect(plan.devices).toHaveLength(count);
      expect(plan.intentions).toEqual(reference.intentions);
      expect(metrics.fixtureCount).toBe(count);
      expect(metrics.fixtures).toHaveLength(count);
      for (const fixture of metrics.fixtures) {
        expect(fixture.dimmerMean, `${count}/${fixture.fixtureId}`).toBeGreaterThan(0.02);
        expect(Number.isFinite(fixture.angularSpeedMeanDegPerSec)).toBe(true);
      }
      expect(metrics.angularSpeedMaxDegPerSec).toBeLessThan(2000);
      if (count === 1) {
        expect(metrics.sides.centre.frames).toBeGreaterThan(0);
        expect(metrics.sides.gauche.frames).toBe(0);
        expect(metrics.sides.droite.frames).toBe(0);
      } else {
        expect(metrics.sides.gauche.frames).toBeGreaterThan(0);
        expect(metrics.sides.droite.frames).toBeGreaterThan(0);
        expect(metrics.sides.gauche.dimmerMean).toBeGreaterThan(0);
        expect(metrics.sides.droite.dimmerMean).toBeGreaterThan(0);
        expect(plan.coverage.wash).toHaveLength(count);
        expect(plan.coverage.movement).toHaveLength(count);
        expect(plan.coverage.accent.length).toBeGreaterThan(0);
        expect(plan.coverage.strobe.length).toBeGreaterThan(0);
      }
    }
  });

  test("le simulateur dessine des faisceaux sur le plan compilé pour 1, 2, 4 et 6 appareils", () => {
    const source = cue();
    for (const count of [1, 2, 4, 6] as const) {
      const patch = patchOf(count);
      const current = frame(source, 2);
      const universe = direct({ frame: current, settings: DEFAULT_SETTINGS, patch });
      const stub = stubContext();
      expect(() =>
        drawSimulator(
          stub.ctx,
          patch,
          universe,
          createSimulatorView(),
          SIMULATOR_WIDTH,
          SIMULATOR_HEIGHT,
        ),
      ).not.toThrow();
      expect(stub.lighterFills).toBeGreaterThanOrEqual(count);
    }
  });

  test("un budget de cue sans mouvement ni blanc ramène les moteurs au centre et éteint le blanc", () => {
    const patch = patchOf(4);
    const locked = cue({
      safety: { flash: 0.4, strobe: 0.2, white: false, motion: false },
    });
    const univers = direct({
      frame: frame(locked, 2),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const later = direct({
      frame: frame(locked, 8),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const center = zoneCenterPoint(patch.zone);
    for (const fixture of patch.fixtures) {
      const expected = aimAngles(fixture.placement.position, center);
      const orientation = fixture.placement.orientation;
      const pan = fixture.channels.find((slot) => slot.fn === "pan")!;
      const tilt = fixture.channels.find((slot) => slot.fn === "tilt")!;
      const expectedPan = degreesToDmx(
        expected.panDeg,
        orientation.panZeroDeg,
        orientation.panRangeDeg,
        fixture.placement.invert.pan,
      );
      const expectedTilt = degreesToDmx(
        expected.tiltDeg,
        axisMotorBounds(orientation, "tilt").minDeg,
        orientation.tiltRangeDeg,
        fixture.placement.invert.tilt,
      );
      expect(univers[pan.address - 1]).toBe(expectedPan);
      expect(univers[tilt.address - 1]).toBe(expectedTilt);
      expect(later[pan.address - 1]).toBe(expectedPan);
      expect(later[tilt.address - 1]).toBe(expectedTilt);
      for (const fn of ["blanc"] as const) {
        const channel = fixture.channels.find((slot) => slot.fn === fn);
        if (channel === undefined) continue;
        expect(univers[channel.address - 1], `${fixture.id}/${fn}`).toBe(0);
      }
    }
    const moving = cue();
    const withMotion = direct({
      frame: frame(moving, 2),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const pan = patch.fixtures[0]!.channels.find((slot) => slot.fn === "pan")!;
    expect(withMotion[pan.address - 1]).toBeGreaterThan(0);
  });
});

describe("compilateur d'intentions : le plan pilote réellement l'univers DMX", () => {
  function planFor(patch: Patch, source: ShowCue = cue()): CompiledCuePlan {
    return compile(source, patch, {
      beatIndex: 2,
      beatPhase: 0.25,
      beatPeriodSec: 0.5,
      time: source.start + 1,
      seed: 1,
    });
  }

  function universeFor(
    patch: Patch,
    source: ShowCue,
    plan: CompiledCuePlan,
    options: { beatIndex?: number } = {},
  ): Uint8Array {
    return direct({
      frame: frame(source, options.beatIndex ?? 2),
      settings: DEFAULT_SETTINGS,
      patch,
      cuePlan: plan,
    });
  }

  test("changer le wash du plan change la couleur et le niveau", () => {
    const patch: Patch = {
      ...createEmptyPatch(),
      room: { ...ROOM },
      fixtures: [fixedWash("rgbw", 0, 1)],
    };
    const source = cue({
      safety: { flash: 1, strobe: 0, white: true, motion: true },
    });
    const base = structuredClone(planFor(patch, source));
    const baseUnivers = universeFor(patch, source, base);
    const recolored = structuredClone(base);
    recolored.devices[0]!.layers.wash.color = "white";
    const recoloredUnivers = universeFor(patch, source, recolored);
    expect([...recoloredUnivers]).not.toEqual([...baseUnivers]);

    const dimmed = structuredClone(base);
    dimmed.devices[0]!.layers.wash.level = 0.05;
    const dimmedUnivers = universeFor(patch, source, dimmed);
    expect([...dimmedUnivers]).not.toEqual([...baseUnivers]);

    const patterned = structuredClone(base);
    (patterned.devices[0]!.layers.wash as { pattern: string }).pattern = "pouls";
    const patternedUnivers = universeFor(patch, source, patterned);
    expect([...patternedUnivers]).not.toEqual([...baseUnivers]);

    const off = structuredClone(base);
    off.devices[0]!.layers.wash.active = false;
    const offUnivers = universeFor(patch, source, off);
    expect([...offUnivers]).not.toEqual([...baseUnivers]);
  });

  test("changer la figure du mouvement change les canaux pan et tilt", () => {
    const patch = patchOf(4);
    const source = cue();
    const base = structuredClone(planFor(patch, source));
    const baseUnivers = universeFor(patch, source, base);
    for (const device of base.devices) {
      device.layers.movement.kind = device.layers.movement.kind === "balayage" ? "cercle" : "balayage";
    }
    const moved = universeFor(patch, source, base);
    const fixture = patch.fixtures[0]!;
    const pan = fixture.channels.find((slot) => slot.fn === "pan")!;
    const tilt = fixture.channels.find((slot) => slot.fn === "tilt")!;
    expect(moved[pan.address - 1]).not.toBe(baseUnivers[pan.address - 1]);
    expect(moved[tilt.address - 1]).not.toBe(baseUnivers[tilt.address - 1]);

    const immobile = structuredClone(planFor(patch, source));
    for (const device of immobile.devices) device.layers.movement.active = false;
    const immobileUnivers = universeFor(patch, source, immobile);
    const center = aimAngles(fixture.placement.position, zoneCenterPoint(patch.zone));
    const orientation = fixture.placement.orientation;
    expect(immobileUnivers[pan.address - 1]).toBe(
      degreesToDmx(
        center.panDeg,
        orientation.panZeroDeg,
        orientation.panRangeDeg,
        fixture.placement.invert.pan,
      ),
    );
    expect(immobileUnivers[tilt.address - 1]).toBe(
      degreesToDmx(
        center.tiltDeg,
        axisMotorBounds(orientation, "tilt").minDeg,
        orientation.tiltRangeDeg,
        fixture.placement.invert.tilt,
      ),
    );
  });

  test("changer l'accent du plan change le flash et le blanc d'impact", () => {
    const patch = patchOf(4);
    const source = cue({
      safety: { flash: 1, strobe: 0, white: true, motion: true },
    });
    const base = structuredClone(planFor(patch, source));
    const baseUnivers = universeFor(patch, source, base);
    const fixture = patch.fixtures[0]!;
    const dimmer = fixture.channels.find((slot) => slot.fn === "dimmer")!;

    const quiet = structuredClone(base);
    for (const device of quiet.devices) {
      device.layers.accent.active = false;
      device.layers.accent.level = 0;
      device.layers.accent.weight = 0;
    }
    const quietUnivers = universeFor(patch, source, quiet);
    expect([...quietUnivers]).not.toEqual([...baseUnivers]);
    expect(baseUnivers[dimmer.address - 1]).toBeGreaterThan(
      quietUnivers[dimmer.address - 1] ?? 0,
    );

    const amber = structuredClone(base);
    for (const device of amber.devices) {
      device.layers.accent.color = "theme";
    }
    const amberUnivers = universeFor(patch, source, amber);
    expect([...amberUnivers]).not.toEqual([...baseUnivers]);
  });

  test("la fréquence du plan ne pilote plus le canal strobe, seul le tirage tenu décide", () => {
    const patch = patchOf(2);
    const source = cue({
      rhythm: { theme: "drop", motifs: ["kick"], startBar: 0 },
    });
    const base = structuredClone(planFor(patch, source));
    base.devices.forEach((device) => {
      device.layers.strobe.active = true;
      device.layers.strobe.hardware = true;
      device.layers.strobe.intensity = 1;
      device.layers.strobe.weight = 1;
      device.layers.strobe.frequencyHz = 8;
    });
    const strobeFrame = (beatIndex: number): FrameState => {
      const current = frame(source, beatIndex);
      return {
        ...current,
        chorus: 1,
        beat: 1,
        beatAge: 0,
        beatInBar: 0,
        barIndex: 0,
        beatPhase: 0,
        dropAge: Infinity,
        beatGap: Infinity,
      };
    };
    const baseUnivers = direct({
      frame: strobeFrame(2),
      settings: DEFAULT_SETTINGS,
      patch,
      cuePlan: base,
    });
    const fixture = patch.fixtures[0]!;
    const strobe = fixture.channels.find((slot) => slot.fn === "strobe")!;

    const fast = structuredClone(base);
    for (const device of fast.devices) device.layers.strobe.frequencyHz = 20;
    const fastUnivers = direct({
      frame: strobeFrame(2),
      settings: DEFAULT_SETTINGS,
      patch,
      cuePlan: fast,
    });
    expect(baseUnivers[strobe.address - 1]).toBe(
      strobeChannelDmx(heldStrobeFrequency(strobeFrame(2)), LYRE_STROBE_CALIBRATION),
    );
    expect(fastUnivers[strobe.address - 1]).toBe(baseUnivers[strobe.address - 1]);

    const off = structuredClone(base);
    for (const device of off.devices) device.layers.strobe.active = false;
    const offUnivers = direct({
      frame: strobeFrame(2),
      settings: DEFAULT_SETTINGS,
      patch,
      cuePlan: off,
    });
    expect(offUnivers[strobe.address - 1]).toBe(0);
  });
});

describe("couche de mouvement précédente pendant un fondu de look", () => {
  test("le compilateur expose la figure précédente quand elle diffère", () => {
    const patch = patchOf(2);
    const source = cue({
      looks: [
        {
          start: 0,
          end: 10,
          phraseIndex: 0,
          look: "coupe",
          solo: "bascule",
          movement: "balayage",
        },
        {
          start: 10,
          end: 20,
          phraseIndex: 1,
          look: "coupe",
          solo: "bascule",
          movement: "croisement",
        },
      ],
    });
    const plan = compileCue(source, {
      patch,
      beatIndex: 20,
      beatPhase: 0,
      beatPeriodSec: 0.5,
      time: 10,
    });
    for (const device of plan.devices) {
      expect(device.layers.movement.kind).toBe("croisement");
      expect(device.previousMovement?.kind).toBe("balayage");
      expect(device.previousMovement?.active).toBe(true);
    }
    const afterFade = compileCue(source, {
      patch,
      beatIndex: 22,
      beatPhase: 0,
      beatPeriodSec: 0.5,
      time: 11,
    });
    for (const device of afterFade.devices) {
      expect(device.previousMovement).toBeNull();
    }
  });

  test("aucune couche précédente quand la figure ne change pas", () => {
    const patch = patchOf(2);
    const source = cue({
      looks: [
        {
          start: 0,
          end: 10,
          phraseIndex: 0,
          look: "coupe",
          solo: "bascule",
          movement: "vague",
        },
        {
          start: 10,
          end: 20,
          phraseIndex: 1,
          look: "coupe",
          solo: "bascule",
          movement: "vague",
        },
      ],
    });
    const plan = compileCue(source, {
      patch,
      beatIndex: 20,
      beatPhase: 0,
      beatPeriodSec: 0.5,
      time: 10,
    });
    for (const device of plan.devices) {
      expect(device.previousMovement).toBeNull();
    }
  });
});
