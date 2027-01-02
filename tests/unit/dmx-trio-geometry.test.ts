/**
 * Géométrie du trio (issue #384, piste 3).
 *
 * Couvre la zone morte des cibles composées, le bornage à la salle des salles
 * réelle et réduite en montée, drop et finale, le balayage angulaire qui
 * subsiste quand le disque mort est hors de son arc, la continuité angulaire et
 * les couloirs d'écran lus sur le quadrilatère réel. Hors trio, les références
 * historiques restent figées.
 */

import { describe, expect, test } from "bun:test";

import { angularDeltaDeg } from "../../src/core/dmx/aim";
import { mobileAim, mobileAimTarget, solveMobilePose } from "../../src/core/dmx/mobileShow";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import {
  clampToScreenQuad,
  screenCorners,
  screenQuadPoint,
} from "../../src/core/dmx/screen";
import { spatialRoom } from "../../src/core/dmx/spatial";
import { TUNING } from "../../src/core/dmx/tuning";
import type { AimZone, Fixture, Patch, ProjectionScreen, Room } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";

function mobile(
  id: string,
  x: number,
  base = 1,
  roomHeight = 4,
  category: "wash-mobile" | "lyre" | "scanner" = "wash-mobile",
): Fixture {
  return {
    id,
    name: id,
    category,
    channels: [
      { address: base, fn: "pan" },
      { address: base + 1, fn: "tilt" },
      { address: base + 2, fn: "dimmer" },
      { address: base + 3, fn: "rouge" },
      { address: base + 4, fn: "vert" },
      { address: base + 5, fn: "bleu" },
    ],
    placement: {
      position: { x, y: Math.min(3, roomHeight - 0.3), z: 0 },
      mount: "pont",
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

const REAL_ROOM: Room = { width: 10, depth: 8, height: 4, trussHeight: 3.5 };

function trioPatch(
  room: Room = REAL_ROOM,
  zone?: Partial<AimZone>,
  screen?: Partial<ProjectionScreen>,
  screenEnabled = true,
): Patch {
  const base = createEmptyPatch();
  const spread = room.width * 0.4;
  const fixtures = [-spread, 0, spread].map((x, index) =>
    mobile(`wash-${index}`, x, 1 + index * 8, room.height),
  );
  return {
    ...base,
    room,
    fixtures,
    screenEnabled,
    zone: { ...base.zone, ...zone },
    screen: { ...base.screen, ...screen },
  };
}

function frameAt(
  beatIndex: number,
  beatPhase = 0,
  role: FrameState["scene"]["role"] = "couplet",
  overrides: Partial<FrameState> = {},
): FrameState {
  const phraseIndex = Math.floor(beatIndex / 16);
  const isDrop = role === "drop";
  return {
    t: (beatIndex + beatPhase) * 0.5,
    width: 128,
    height: 72,
    dpr: 1,
    scene: {
      index: 0,
      start: 0,
      end: 40,
      family: "beams",
      variant: "tunnel",
      backdrop: "waves",
      palette: ["#ff0000", "#00ff00"],
      intensity: 0.8,
      fadeIn: 1,
      fadeOut: 1,
      mood: "pulse",
      role,
      reason: isDrop ? "drop" : "section",
    },
    palette: ["#ff0000", "#00ff00"],
    energy: 0.7,
    bass: 0.6,
    mid: 0.5,
    high: 0.5,
    beat: 0.8,
    beatPhase,
    beatIndex,
    beatGap: 0.5,
    beatGapAverage: 0.5,
    meterBeats: 4,
    barIndex: Math.floor(beatIndex / 4),
    beatInBar: beatIndex % 4,
    phraseIndex,
    beatInPhrase: beatIndex - phraseIndex * 16,
    phraseBeats: 16,
    hat: 0,
    hatAge: Infinity,
    snare: 0,
    snareAge: Infinity,
    build: role === "montee" ? 0.85 : 0,
    buildStrength: role === "montee" ? 0.85 : 0,
    drop: isDrop ? 1 : 0,
    beatAge: 0.05,
    dropAge: isDrop ? 0.05 : Infinity,
    surge: isDrop ? 0.6 : 0,
    intensity: 1,
    alpha: 1,
    reduced: false,
    quality: 1,
    seed: 3,
    frame: 0,
    ...overrides,
  } as unknown as FrameState;
}

function targetsFor(
  patch: Patch,
  frame: FrameState,
  figure: "vague" | "balayage" | "croisement" | "cercle" | "plafond",
) {
  const room = spatialRoom(patch);
  return room.fixtures.map((entry, index) =>
    mobileAimTarget({
      patch,
      fixture: patch.fixtures.find((fixture) => fixture.id === entry.fixtureId)!,
      frame,
      figure,
      deviceIndex: index,
      deviceCount: room.fixtures.length,
      lateral: entry.lateral,
    }),
  );
}

function containError(target: { x: number; y: number; z: number }, room: Room, margin: number): number {
  const bounds: Array<[number, number]> = [
    [target.x, room.width / 2 - margin],
    [-target.x, room.width / 2 - margin],
    [target.z, room.depth / 2 - margin],
    [-target.z, room.depth / 2 - margin],
    [target.y, room.height - margin],
    [-target.y, -margin],
  ];
  return Math.max(...bounds.map(([value, limit]) => value - limit));
}

describe("cibles composées du trio : salle et zone morte", () => {
  const cases: Array<{ name: string; room: Room; deadRadius: number }> = [
    {
      name: "salle réelle 10x8x4",
      room: { width: 10, depth: 8, height: 4, trussHeight: 3.5 },
      deadRadius: 1.1,
    },
    {
      name: "petite salle 4x3x2.5",
      room: { width: 4, depth: 3, height: 2.5, trussHeight: 2 },
      deadRadius: 0.35,
    },
  ];
  for (const sample of cases) {
    test(`${sample.name} : vague, orbite et traversée restent dans la salle et hors du disque mort`, () => {
      const dead = { center: { x: 0, z: 0 }, radius: sample.deadRadius };
      const patch = trioPatch(sample.room, { dead }, undefined, true);
      const safeRadius = dead.radius + TUNING.zoneDeadMarginM;
      for (const role of ["montee", "drop", "finale"] as const) {
        for (const figure of ["vague", "cercle", "balayage"] as const) {
          for (let step = 0; step <= 32; step += 1) {
            const beats = step * 0.5;
            const beatIndex = Math.floor(beats);
            const frame = frameAt(beatIndex, beats - beatIndex, role);
            for (const target of targetsFor(patch, frame, figure)) {
              expect(containError(target, sample.room, 0.1)).toBeLessThanOrEqual(1e-6);
              expect(
                Math.hypot(target.x - dead.center.x, target.z - dead.center.z),
              ).toBeGreaterThanOrEqual(safeRadius - 1e-6);
            }
          }
        }
      }
    });
  }
});

describe("zone morte et balayage angulaire du trio", () => {
  function fixtureAt(patch: Patch, rankIndex: number): Fixture {
    const room = spatialRoom(patch);
    return patch.fixtures.find((fixture) => fixture.id === room.fixtures[rankIndex]!.fixtureId)!;
  }

  test("un disque mort décalé laisse subsister le balayage tant que l'arc est dehors", () => {
    const base = trioPatch(REAL_ROOM, undefined, undefined, false);
    const farDead = trioPatch(
      REAL_ROOM,
      { dead: { center: { x: 3.8, z: 3.4 }, radius: 0.4 } },
      undefined,
      false,
    );
    for (let rankIndex = 0; rankIndex < 3; rankIndex += 1) {
      const beats = rankIndex * 8 + 2;
      const frame = frameAt(Math.floor(beats), beats - Math.floor(beats));
      const fixtureBase = fixtureAt(base, rankIndex);
      const fixtureDead = fixtureAt(farDead, rankIndex);
      const poseBase = mobileAim({
        patch: base,
        fixture: fixtureBase,
        frame,
        figure: "balayage",
        deviceIndex: rankIndex,
        deviceCount: 3,
      });
      const poseDead = mobileAim({
        patch: farDead,
        fixture: fixtureDead,
        frame,
        figure: "balayage",
        deviceIndex: rankIndex,
        deviceCount: 3,
      });
      const unswept = solveMobilePose(fixtureBase, poseBase.target);
      expect(Math.abs(angularDeltaDeg(unswept.panMotorDeg, poseBase.panMotorDeg))).toBeGreaterThan(
        0.05,
      );
      expect(angularDeltaDeg(poseBase.panMotorDeg, poseDead.panMotorDeg)).toBeCloseTo(0, 9);
      expect(angularDeltaDeg(poseBase.tiltMotorDeg, poseDead.tiltMotorDeg)).toBeCloseTo(0, 9);
    }
  });

  test("un disque mort central réduit le balayage sans saut angulaire", () => {
    const patch = trioPatch(
      REAL_ROOM,
      { dead: { center: { x: 0, z: 0 }, radius: 0.9 } },
      undefined,
      false,
    );
    const previous = new Map<number, { pan: number; tilt: number }>();
    let maxPanDelta = 0;
    let maxTiltDelta = 0;
    for (let step = 0; step <= 800; step += 1) {
      const beats = step * 0.02;
      const beatIndex = Math.floor(beats);
      const frame = frameAt(beatIndex, beats - beatIndex);
      for (let rankIndex = 0; rankIndex < 3; rankIndex += 1) {
        const fixture = fixtureAt(patch, rankIndex);
        const pose = mobileAim({
          patch,
          fixture,
          frame,
          figure: "balayage",
          deviceIndex: rankIndex,
          deviceCount: 3,
        });
        const before = previous.get(rankIndex);
        if (before !== undefined) {
          maxPanDelta = Math.max(
            maxPanDelta,
            Math.abs(angularDeltaDeg(before.pan, pose.panMotorDeg)),
          );
          maxTiltDelta = Math.max(maxTiltDelta, Math.abs(pose.tiltMotorDeg - before.tilt));
        }
        previous.set(rankIndex, { pan: pose.panMotorDeg, tilt: pose.tiltMotorDeg });
      }
    }
    // Un pas de 0,02 temps (0,01 s) reste largement sous un saut de figure.
    expect(maxPanDelta).toBeLessThan(2.5);
    expect(maxTiltDelta).toBeLessThan(2.5);
  });
});

describe("couloirs d'écran du trio sur le quadrilatère réel", () => {
  function localCoordinates(
    point: { x: number; y: number; z: number },
    screen: ProjectionScreen,
  ): { lateral: number; vertical: number } {
    const corners = screenCorners(screen);
    const center = {
      x:
        (corners.topLeft.x + corners.topRight.x + corners.bottomRight.x + corners.bottomLeft.x) /
        4,
      y:
        (corners.topLeft.y + corners.topRight.y + corners.bottomRight.y + corners.bottomLeft.y) /
        4,
      z:
        (corners.topLeft.z + corners.topRight.z + corners.bottomRight.z + corners.bottomLeft.z) /
        4,
    };
    const right = {
      x: (corners.topRight.x - corners.topLeft.x) / 2,
      y: (corners.topRight.y - corners.topLeft.y) / 2,
      z: (corners.topRight.z - corners.topLeft.z) / 2,
    };
    const up = {
      x: (corners.topLeft.x - corners.bottomLeft.x) / 2,
      y: (corners.topLeft.y - corners.bottomLeft.y) / 2,
      z: (corners.topLeft.z - corners.bottomLeft.z) / 2,
    };
    const rel = {
      x: point.x - center.x,
      y: point.y - center.y,
      z: point.z - center.z,
    };
    const widthSquared = right.x * right.x + right.y * right.y + right.z * right.z;
    const heightSquared = up.x * up.x + up.y * up.y + up.z * up.z;
    return {
      lateral: (rel.x * right.x + rel.y * right.y + rel.z * right.z) / widthSquared,
      vertical: (rel.x * up.x + rel.y * up.y + rel.z * up.z) / heightSquared,
    };
  }

  const screens: Array<{ name: string; screen: Partial<ProjectionScreen> }> = [
    {
      name: "tourné et décalé",
      screen: {
        center: { x: 0.7, y: 1.9, z: -2.4 },
        width: 2.4,
        height: 1.5,
        yawDeg: 32,
      },
    },
    {
      name: "réduit et tourné dans l'autre sens",
      screen: {
        center: { x: -0.4, y: 1.7, z: -2.6 },
        width: 1.3,
        height: 0.9,
        yawDeg: -27,
      },
    },
  ];

  for (const entry of screens) {
    test(`couloirs gauche, centre et droite dans l'écran ${entry.name}`, () => {
      const patch = trioPatch(REAL_ROOM, undefined, entry.screen, true);
      const screen = patch.screen;
      const lanes = [-1, 0, 1].map((rank) =>
        screenQuadPoint(screen, rank * TUNING.showSpreadRatio, 0),
      );
      for (const point of lanes) {
        const local = localCoordinates(point, screen);
        expect(Math.abs(local.lateral)).toBeLessThanOrEqual(1 - 0.1);
        expect(Math.abs(local.vertical)).toBeLessThanOrEqual(1 - 0.1);
      }
      expect(lanes[0]!.x === lanes[1]!.x && lanes[0]!.z === lanes[1]!.z).toBe(false);
      expect(lanes[2]!.x === lanes[1]!.x && lanes[2]!.z === lanes[1]!.z).toBe(false);
      // Un point lointain est ramené dans le quadrilatère réel avec marge.
      const clamped = clampToScreenQuad(
        { x: 8, y: 9, z: 7 },
        screen,
      );
      const local = localCoordinates(clamped, screen);
      expect(Math.abs(local.lateral)).toBeLessThanOrEqual(1 - 0.01);
      expect(Math.abs(local.vertical)).toBeLessThanOrEqual(1 - 0.01);
    });

    test(`cibles de refrain du trio bornées dans l'écran ${entry.name}`, () => {
      const patch = trioPatch(REAL_ROOM, undefined, entry.screen, true);
      for (const figure of ["vague", "cercle", "balayage"] as const) {
        for (const beat of [0, 2, 4, 7, 11]) {
          for (const target of targetsFor(patch, frameAt(beat, 0.3, "refrain"), figure)) {
            const local = localCoordinates(target, patch.screen);
            expect(Math.abs(local.lateral)).toBeLessThanOrEqual(1);
            expect(Math.abs(local.vertical)).toBeLessThanOrEqual(1);
          }
        }
      }
    });
  }
});

describe("hors trio : identité historique", () => {
  test("un patch à quatre têtes garde ses cibles d'écran et de zone morte", () => {
    const room: Room = { width: 10, depth: 8, height: 4, trussHeight: 3.5 };
    const base = createEmptyPatch();
    const fixtures = [-4, -1.3, 1.3, 4].map((x, index) =>
      mobile(`m-${index}`, x, 1 + index * 8),
    );
    const patch: Patch = {
      ...base,
      room,
      fixtures,
      zone: { ...base.zone, dead: { center: { x: 0.6, z: -0.4 }, radius: 0.8 } },
      screen: { ...base.screen, yawDeg: 15 },
      screenEnabled: true,
    };
    const frame = frameAt(6, 0.4, "refrain");
    const target = mobileAimTarget({
      patch,
      fixture: fixtures[0]!,
      frame,
      figure: "vague",
      deviceIndex: 0,
      deviceCount: 4,
      lateral: -1,
    });
    // Référence figée avant la piste 3 : hors trio, aucun bornage ni
    // décalage d'écran nouveau ne s'applique.
    expect(target.x).toBeCloseTo(1.2656354078029448, 9);
    expect(target.y).toBeCloseTo(2, 9);
    expect(target.z).toBeCloseTo(-4.3191259854330335, 9);
  });
});
