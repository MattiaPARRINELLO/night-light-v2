/**
 * Tests des primitives spatiales (issue #276).
 *
 * Chaque primitive est vérifiée sur des patches de 1, 2, 4 et 6 appareils :
 * un appareil seul reste neutre, plusieurs appareils suivent leur position
 * réelle, et les capacités comme les limites mécaniques sont respectées.
 */

import { describe, expect, test } from "bun:test";

import { offsetAngleDeg } from "../../src/core/dmx/aim";
import { LOOKS } from "../../src/core/dmx/looks";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import {
  SPATIAL_PRIMITIVES,
  SPATIAL_PRIMITIVE_BY_LOOK,
  eligibleSpatialDevices,
  fitSpatialTargetToLimits,
  neutralDirective,
  spatialDevicesForEffect,
  spatialDirectiveFor,
  spatialDirectives,
  type SpatialPrimitive,
} from "../../src/core/dmx/primitives";
import { spatialRoom } from "../../src/core/dmx/spatial";
import { TUNING } from "../../src/core/dmx/tuning";
import type { Fixture, FixtureCategory, Patch, Room } from "../../src/core/dmx/types";

const ROOM: Room = { width: 10, depth: 8, height: 4, trussHeight: 3.5 };
const WIDTHS: Record<number, number[]> = {
  1: [0],
  2: [-3, 3],
  4: [-4, -1.3, 1.3, 4],
  6: [-4.2, -2.5, -0.8, 0.8, 2.5, 4.2],
};

function fixture(
  id: string,
  category: FixtureCategory,
  position: { x: number; y: number; z: number },
  address = 1,
): Fixture {
  const channels =
    category === "strobe"
      ? [
          { address, fn: "dimmer" as const },
          { address: address + 1, fn: "strobe" as const },
        ]
      : category === "wash-fixe"
        ? [
            { address, fn: "rouge" as const },
            { address: address + 1, fn: "vert" as const },
            { address: address + 2, fn: "bleu" as const },
            { address: address + 3, fn: "dimmer" as const },
          ]
        : [
            { address, fn: "pan" as const },
            { address: address + 1, fn: "tilt" as const },
            { address: address + 2, fn: "dimmer" as const },
            { address: address + 3, fn: "rouge" as const },
            { address: address + 4, fn: "vert" as const },
            { address: address + 5, fn: "bleu" as const },
          ];
  return {
    id,
    name: id,
    category,
    channels,
    placement: {
      position,
      mount: category === "lyre" ? "pont" : "sol",
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 540, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

function patchOf(count: 1 | 2 | 4 | 6): Patch {
  const fixtures = WIDTHS[count]!.map((x, index) =>
    fixture(`lyre-${index}`, "lyre", { x, y: 3.5, z: -2 }, 1 + index * 8),
  );
  return { ...createEmptyPatch(), room: { ...ROOM }, fixtures };
}

function directivesFor(
  primitive: SpatialPrimitive,
  count: 1 | 2 | 4 | 6,
  beatIndex: number,
  beatPhase = 0,
  cycleBeats = 4,
) {
  const patch = patchOf(count);
  const room = spatialRoom(patch);
  return {
    room,
    directives: spatialDirectives({
      primitive,
      devices: room.fixtures,
      beatIndex,
      beatPhase,
      cycleBeats,
    }),
  };
}

describe("primitives spatiales : settling commun", () => {
  test("une seule instance de chaque primitive est déclarée", () => {
    expect(new Set(SPATIAL_PRIMITIVES).size).toBe(SPATIAL_PRIMITIVES.length);
    expect(SPATIAL_PRIMITIVES.length).toBe(9);
  });

  test("chaque look a une primitive déclarée", () => {
    for (const look of LOOKS) {
      expect(SPATIAL_PRIMITIVES).toContain(SPATIAL_PRIMITIVE_BY_LOOK[look.name]);
    }
  });

  test("un seul appareil reçoit la même directive neutre pour toutes les primitives", () => {
    const expected = neutralDirective(0.25);
    for (const primitive of SPATIAL_PRIMITIVES) {
      const { directives } = directivesFor(primitive, 1, 1, 0);
      const directive = directives.get("lyre-0");

      expect(directive).toEqual(expected);
      expect(directive?.weight).toBe(1);
      expect(directive?.target).toEqual({ x: 0, z: 0 });
      expect(directive?.direction).toBe(0);
    }
  });

  test("un appareil inconnu retombe sur la directive neutre", () => {
    const patch = patchOf(2);
    const room = spatialRoom(patch);

    const directive = spatialDirectiveFor({
      primitive: "chenillard",
      devices: room.fixtures,
      fixtureId: "absent",
      beatIndex: 3,
      beatPhase: 0,
    });

    expect(directive).toEqual(neutralDirective(3 / TUNING.movementCycleBeats));
  });

  test("chaque primitive est déterministe et bornée sur 1, 2, 4 et 6 appareils", () => {
    for (const count of [1, 2, 4, 6] as const) {
      for (const primitive of SPATIAL_PRIMITIVES) {
        const first = directivesFor(primitive, count, 7, 0.4);
        const second = directivesFor(primitive, count, 7, 0.4);
        expect([...second.directives]).toEqual([...first.directives]);
        expect(second.directives.size).toBe(count);

        for (const directive of first.directives.values()) {
          expect(Number.isFinite(directive.phase)).toBe(true);
          expect(directive.phase).toBeGreaterThanOrEqual(0);
          expect(directive.phase).toBeLessThanOrEqual(1);
          expect(directive.weight).toBeGreaterThanOrEqual(0);
          expect(directive.weight).toBeLessThanOrEqual(1);
          expect(directive.target.x).toBeGreaterThanOrEqual(-1);
          expect(directive.target.x).toBeLessThanOrEqual(1);
          expect(directive.target.z).toBeGreaterThanOrEqual(-1);
          expect(directive.target.z).toBeLessThanOrEqual(1);
          expect([0, 1]).toContain(directive.team);
          expect([-1, 0, 1]).toContain(directive.direction);
        }
      }
    }
  });

  test("le résultat ne dépend pas de l'ordre des appareils fournis", () => {
    const patch = patchOf(4);
    const room = spatialRoom(patch);
    const shuffled = [...room.fixtures].reverse();

    for (const primitive of SPATIAL_PRIMITIVES) {
      const ordered = spatialDirectives({
        primitive,
        devices: room.fixtures,
        beatIndex: 5,
        beatPhase: 0.3,
      });
      const reversed = spatialDirectives({
        primitive,
        devices: shuffled,
        beatIndex: 5,
        beatPhase: 0.3,
      });
      expect([...reversed]).toEqual([...ordered]);
    }
  });
});

describe("vague traversante", () => {
  test("la phase traverse la salle de gauche à droite", () => {
    for (const count of [2, 4, 6] as const) {
      const { directives } = directivesFor("vague", count, 7, 0.2, 8);
      const phases = [...directives.values()].map((entry) => entry.phase);
      for (let index = 1; index < phases.length; index += 1) {
        expect(phases[index]!).toBeLessThan(phases[index - 1]!);
      }
    }
  });

  test("les appareils ne visent pas tous le même point", () => {
    const { directives } = directivesFor("vague", 4, 2, 0.25);
    const targets = [...directives.values()].map((entry) => `${entry.target.x.toFixed(3)}:${entry.target.z.toFixed(3)}`);

    expect(new Set(targets).size).toBeGreaterThan(1);
  });
});

describe("chenillard", () => {
  test("la crête avance d'un appareil par fraction de cycle, de gauche à droite", () => {
    for (const count of [2, 4, 6] as const) {
      for (let rank = 0; rank < count; rank += 1) {
        const { directives } = directivesFor("chenillard", count, rank, 0, count);
        const entries = [...directives.entries()];
        const brightest = entries.reduce((best, entry) =>
          entry[1].weight > best[1].weight ? entry : best,
        );

        expect(brightest[0]).toBe(`lyre-${rank}`);
        expect(brightest[1].weight).toBeCloseTo(1, 6);
      }
    }
  });

  test("le plancher garde les appareils hors crête visibles", () => {
    const { directives } = directivesFor("chenillard", 4, 0, 0, 4);
    for (const directive of directives.values()) {
      expect(directive.weight).toBeGreaterThanOrEqual(TUNING.chaseFloor - 1e-9);
    }
  });
});

describe("ping-pong gauche-droite", () => {
  test("la cible part à gauche, arrive à droite et revient", () => {
    const at = (beatIndex: number) => {
      const directive = directivesFor("ping-pong", 4, beatIndex, 0, 4).directives.get("lyre-0")!;
      return directive;
    };
    const early = at(0.4);
    const beforeMiddle = at(1.6);
    const middle = at(2);
    const afterMiddle = at(2.4);
    const late = at(3.6);

    expect(early.target.x).toBeLessThan(beforeMiddle.target.x);
    expect(beforeMiddle.target.x).toBeLessThan(middle.target.x);
    expect(afterMiddle.direction).toBe(-1);
    expect(afterMiddle.target.x).toBeGreaterThan(late.target.x);
  });

  test("la direction s'inverse à mi-cycle", () => {
    const firstHalf = directivesFor("ping-pong", 4, 1, 0, 4).directives.get("lyre-0")!;
    const secondHalf = directivesFor("ping-pong", 4, 3, 0, 4).directives.get("lyre-0")!;

    expect(firstHalf.direction).toBe(1);
    expect(secondHalf.direction).toBe(-1);
  });
});

describe("symétrie", () => {
  test("les paires gauche-droite se répondent en miroir avec le même poids", () => {
    const { room, directives } = directivesFor("symetrie", 4, 1, 0.1);
    const pairs: [string, string][] = [
      [room.fixtures[0]!.fixtureId, room.fixtures[3]!.fixtureId],
      [room.fixtures[1]!.fixtureId, room.fixtures[2]!.fixtureId],
    ];

    for (const [leftId, rightId] of pairs) {
      const left = directives.get(leftId)!;
      const right = directives.get(rightId)!;
      expect(left.mirrored).toBe(true);
      expect(right.mirrored).toBe(true);
      expect(left.weight).toBeCloseTo(right.weight, 9);
      expect(left.target.x).toBeCloseTo(-right.target.x, 9);
      expect(left.phase).toBeCloseTo(right.phase, 9);
    }
  });
});

describe("opposition", () => {
  test("les deux côtés sont en opposition de phase", () => {
    const { room, directives } = directivesFor("opposition", 2, 1, 0);
    const leftId = room.sides.gauche[0]!;
    const rightId = room.sides.droite[0]!;
    const left = directives.get(leftId)!;
    const right = directives.get(rightId)!;

    expect(left.direction).toBe(1);
    expect(right.direction).toBe(-1);
    expect(left.phase - right.phase).toBeCloseTo(-0.5, 9);
    expect(left.weight + right.weight).toBeCloseTo(1 + TUNING.chaseFloor, 9);
    expect(left.team).toBe(0);
    expect(right.team).toBe(1);
  });

  test("quand un côté monte, l'autre descend", () => {
    const { directives } = directivesFor("opposition", 4, 0, 0);
    const leftAtPeak = directives.get("lyre-0")!;
    const rightAtPeak = directives.get("lyre-3")!;
    const later = directivesFor("opposition", 4, 2, 0).directives;

    expect(leftAtPeak.weight).toBeGreaterThan(rightAtPeak.weight);
    expect(later.get("lyre-0")!.weight).toBeLessThan(later.get("lyre-3")!.weight);
  });
});

describe("poursuite", () => {
  test("un seul meneur à la fois, qui progresse dans l'ordre spatial", () => {
    for (const count of [2, 4, 6] as const) {
      for (let rank = 0; rank < count; rank += 1) {
        const { directives } = directivesFor("poursuite", count, rank, 0.5, count);
        const leaders = [...directives.entries()].filter(([, entry]) => entry.leader);

        expect(leaders).toHaveLength(1);
        const leader = leaders[0];
        expect(leader).toBeDefined();
        expect(leader?.[0]).toBe(`lyre-${rank}`);
        expect(leader?.[1].weight).toBe(1);
      }
    }
  });
});

describe("call-response", () => {
  test("le côté gauche appelle, le côté droit répond", () => {
    for (const count of [2, 4, 6] as const) {
      const call = directivesFor("call-response", count, 0, 0.1, 4).directives;
      const response = directivesFor("call-response", count, 2, 0.1, 4).directives;

      for (const [id, directive] of call) {
        const isLeft = spatialRoom(patchOf(count)).fixtures.find((entry) => entry.fixtureId === id)?.side === "gauche";
        expect(directive.leader).toBe(isLeft);
        expect(directive.team).toBe(isLeft ? 0 : 1);
      }
      for (const [id, directive] of response) {
        const isLeft = spatialRoom(patchOf(count)).fixtures.find((entry) => entry.fixtureId === id)?.side === "gauche";
        expect(directive.leader).toBe(!isLeft);
      }
    }
  });
});

describe("split", () => {
  test("deux équipes alternées, complémentaires en poids", () => {
    for (const count of [2, 4, 6] as const) {
      const first = directivesFor("split", count, 0, 0.1, 4).directives;
      const second = directivesFor("split", count, 2, 0.1, 4).directives;

      for (const [id, directive] of first) {
        const other = second.get(id)!;
        expect(directive.team).toBe(other.team);
        expect(directive.weight).toBe(directive.team === 0 ? 1 : TUNING.chaseFloor);
        expect(other.weight).toBe(directive.team === 1 ? 1 : TUNING.chaseFloor);
        expect(directive.leader).toBe(directive.weight === 1);
      }
    }
  });
});

describe("tous-groupes", () => {
  test("tous les appareils partagent la même phase et le même poids plein", () => {
    const { directives } = directivesFor("tous", 6, 3, 0.25);
    for (const directive of directives.values()) {
      expect(directive.weight).toBe(1);
      expect(directive.leader).toBe(true);
      expect(directive.direction).toBe(0);
      expect(directive.target).toEqual({ x: 0, z: 0 });
      expect(directive.phase).toBeCloseTo((3.25 / 4) % 1, 9);
    }
  });
});

describe("capacités", () => {
  test("les appareils sans l'effet sont écartés du groupe spatial", () => {
    const patch = {
      ...createEmptyPatch(),
      room: { ...ROOM },
      fixtures: [
        fixture("strobe", "strobe", { x: 0, y: 2, z: -4 }, 1),
        fixture("par", "wash-fixe", { x: -4, y: 0, z: 2 }, 10),
        fixture("lyre", "lyre", { x: 4, y: 3.5, z: -2 }, 20),
      ],
    };
    const room = spatialRoom(patch);

    expect(spatialDevicesForEffect(room, patch, "mouvement").map((entry) => entry.fixtureId)).toEqual([
      "lyre",
    ]);
    expect(spatialDevicesForEffect(room, patch, "couleur").map((entry) => entry.fixtureId)).toEqual([
      "par",
      "lyre",
    ]);
    expect(eligibleSpatialDevices(room, patch.fixtures, "strobe").map((entry) => entry.fixtureId)).toEqual([
      "strobe",
    ]);
  });
});

describe("limites mécaniques", () => {
  test("une course ou une vitesse trop courte réduit la cible", () => {
    const limits = {
      distanceM: 2,
      verticalM: 1.5,
      panSpanDeg: 360,
      tiltSpanDeg: 180,
      panMaxSpeedDegPerSec: 20,
      tiltMaxSpeedDegPerSec: 20,
      beatPeriodSec: 0.5,
    };
    const fit = fitSpatialTargetToLimits({ x: 1, z: 0 }, 2.5, limits, 4);

    expect(fit.amplitudeScale).toBeGreaterThan(0);
    expect(fit.amplitudeScale).toBeLessThan(1);
    expect(Number.isInteger(fit.cycleStretch)).toBe(true);
    expect(fit.cycleStretch).toBeGreaterThanOrEqual(1);
    expect(Math.abs(fit.target.x)).toBeLessThan(1);

    const periodSec = 0.5 * 4 * fit.cycleStretch;
    const peak = (offsetAngleDeg(2.5 * Math.abs(fit.target.x), 2) * 2 * Math.PI) / Math.max(periodSec, TUNING.movementMinFigurePeriodSec);
    expect(peak).toBeLessThanOrEqual(20 + 1e-6);
  });

  test("des limites larges laissent la cible intacte", () => {
    const limits = {
      distanceM: 5,
      verticalM: 1.5,
      panSpanDeg: 360,
      tiltSpanDeg: 180,
      panMaxSpeedDegPerSec: 600,
      tiltMaxSpeedDegPerSec: 600,
      beatPeriodSec: 0.5,
    };
    const fit = fitSpatialTargetToLimits({ x: 0.5, z: -0.25 }, 1, limits, 4);

    expect(fit.amplitudeScale).toBe(1);
    expect(fit.cycleStretch).toBe(1);
    expect(fit.target.x).toBeCloseTo(0.5, 9);
    expect(fit.target.z).toBeCloseTo(-0.25, 9);
  });

  test("une cible nulle ou une portée nulle restent neutres", () => {
    const limits = {
      distanceM: 2,
      verticalM: 1,
      panSpanDeg: 90,
      tiltSpanDeg: 90,
      panMaxSpeedDegPerSec: 1,
      tiltMaxSpeedDegPerSec: 1,
      beatPeriodSec: 0.5,
    };

    expect(fitSpatialTargetToLimits({ x: 0, z: 0 }, 2, limits)).toEqual({
      target: { x: 0, z: 0 },
      amplitudeScale: 1,
      cycleStretch: 1,
    });
    expect(fitSpatialTargetToLimits({ x: 1, z: 0 }, 0, limits)).toEqual({
      target: { x: 1, z: 0 },
      amplitudeScale: 1,
      cycleStretch: 1,
    });
  });

  test("une course de tilt dégénérée ne fait pas sauter l'amplitude autour de zéro", () => {
    const limits = {
      distanceM: 5,
      verticalM: 1.5,
      panSpanDeg: 360,
      tiltSpanDeg: 0,
      panMaxSpeedDegPerSec: 600,
      tiltMaxSpeedDegPerSec: 600,
      beatPeriodSec: 0.5,
    };
    const center = fitSpatialTargetToLimits({ x: 0, z: 0 }, 2, limits, 4);
    const tiny = fitSpatialTargetToLimits({ x: 1e-4, z: 0 }, 2, limits, 4);
    const full = fitSpatialTargetToLimits({ x: 0.5, z: -0.25 }, 2, limits, 4);
    expect(center.amplitudeScale).toBe(1);
    expect(tiny.amplitudeScale).toBeCloseTo(1, 6);
    expect(full.amplitudeScale).toBeCloseTo(1, 6);
  });

  test("chaque primitive peut être pliée aux limites sans sortir de la cible", () => {
    const limits = {
      distanceM: 2,
      verticalM: 1.5,
      panSpanDeg: 120,
      tiltSpanDeg: 90,
      panMaxSpeedDegPerSec: 30,
      tiltMaxSpeedDegPerSec: 30,
      beatPeriodSec: 0.5,
    };
    const { directives } = directivesFor("vague", 6, 4, 0.25);
    for (const directive of directives.values()) {
      const fit = fitSpatialTargetToLimits(directive.target, 2, limits);
      expect(Math.abs(fit.target.x)).toBeLessThanOrEqual(Math.abs(directive.target.x) + 1e-9);
      expect(Math.abs(fit.target.z)).toBeLessThanOrEqual(Math.abs(directive.target.z) + 1e-9);
    }
  });
});
