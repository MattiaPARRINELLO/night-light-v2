/**
 * Tests du modèle de salle spatial (issue #276).
 *
 * Les groupes fonctionnels et le rang gauche vers droite doivent se déduire de
 * la géométrie du patch, jamais de l'ordre d'insertion ni des identifiants.
 */

import { describe, expect, test } from "bun:test";

import { createEmptyPatch } from "../../src/core/dmx/patch";
import {
  sideOf,
  sortFixturesSpatially,
  spatialRoom,
} from "../../src/core/dmx/spatial";
import type { Fixture, FixtureCategory, Patch, Room } from "../../src/core/dmx/types";

const ROOM: Room = { width: 10, depth: 8, height: 4, trussHeight: 3.5 };

function fixture(
  id: string,
  category: FixtureCategory,
  position: { x: number; y: number; z: number },
  options: { mount?: Fixture["placement"]["mount"]; role?: Fixture["role"] } = {},
): Fixture {
  const result: Fixture = {
    id,
    name: id,
    category,
    channels: [{ address: 1, fn: "dimmer" }],
    placement: {
      position,
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 540, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
  if (options.mount !== undefined) result.placement.mount = options.mount;
  if (options.role !== undefined) result.role = options.role;
  return result;
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), room: { ...ROOM }, fixtures };
}

describe("modèle spatial de la salle", () => {
  test("un seul appareil garde le rang zéro et un côté cohérent", () => {
    const room = spatialRoom(patchWith(fixture("seule", "wash-mobile", { x: -3, y: 3.5, z: -2 })));

    expect(room.fixtures).toHaveLength(1);
    expect(room.fixtures[0]?.rank).toBe(0);
    expect(room.fixtures[0]?.side).toBe("gauche");
    expect(room.fixtures[0]?.lateral).toBeCloseTo(-0.6, 6);
    expect(room.sides.gauche).toEqual(["seule"]);
  });

  test("le tri spatial est gauche vers droite et indifférent à l'ordre du patch", () => {
    const fixtures = [
      fixture("z", "lyre", { x: 3, y: 3.5, z: -2 }, { mount: "pont" }),
      fixture("a", "lyre", { x: -3, y: 3.5, z: -2 }, { mount: "pont" }),
      fixture("m", "lyre", { x: 0, y: 3.5, z: -2 }, { mount: "pont" }),
    ];
    const direct = spatialRoom(patchWith(...fixtures));
    const reversed = spatialRoom(patchWith(...[...fixtures].reverse()));

    expect(direct.fixtures.map((entry) => entry.fixtureId)).toEqual(["a", "m", "z"]);
    expect(reversed.fixtures.map((entry) => entry.fixtureId)).toEqual(["a", "m", "z"]);
    expect(reversed.groups).toEqual(direct.groups);
    expect(reversed.sides).toEqual(direct.sides);
  });

  test("le tri spatial ne modifie pas le tableau reçu", () => {
    const fixtures = [
      fixture("droite", "lyre", { x: 3, y: 3.5, z: -2 }),
      fixture("gauche", "lyre", { x: -3, y: 3.5, z: -2 }),
    ];
    const before = fixtures.map((entry) => entry.id);

    const sorted = sortFixturesSpatially(fixtures, ROOM);

    expect(sorted.map((entry) => entry.id)).toEqual(["gauche", "droite"]);
    expect(fixtures.map((entry) => entry.id)).toEqual(before);
  });

  test("à positions égales, les départages restent stables", () => {
    const fixtures = [
      fixture("b", "lyre", { x: 0, y: 3.5, z: -2 }),
      fixture("a", "lyre", { x: 0, y: 3.5, z: -2 }),
      fixture("avant", "lyre", { x: 0, y: 3.5, z: 2 }),
    ];
    const first = spatialRoom(patchWith(...fixtures));
    const second = spatialRoom(patchWith(...[...fixtures].reverse()));

    expect(first.fixtures.map((entry) => entry.fixtureId)).toEqual(["a", "b", "avant"]);
    expect(second.fixtures.map((entry) => entry.fixtureId)).toEqual(["a", "b", "avant"]);
  });

  test("quatre appareils produisent deux côtés cohérents quelles que soient leurs positions", () => {
    const positions = [
      { x: -4, y: 3.5, z: -2 },
      { x: -1.3, y: 3.5, z: 1.5 },
      { x: 1.3, y: 3.5, z: -1.5 },
      { x: 4, y: 3.5, z: 2 },
    ];
    const fixtures = positions.map((position, index) =>
      fixture(`f${3 - index}`, "lyre", position, { mount: "pont" }),
    );
    const rooms = [
      spatialRoom(patchWith(...fixtures)),
      spatialRoom(patchWith(...[...fixtures].reverse())),
      spatialRoom(patchWith(fixtures[2]!, fixtures[0]!, fixtures[3]!, fixtures[1]!)),
    ];

    for (const room of rooms) {
      expect(room.fixtures.map((entry) => entry.fixtureId)).toEqual(["f3", "f2", "f1", "f0"]);
      expect(room.sides.gauche).toHaveLength(2);
      expect(room.sides.droite).toHaveLength(2);
      expect(room.groups.pont).toHaveLength(4);
      expect(room.fixtures.map((entry) => entry.rank)).toEqual([0, 1, 2, 3]);
    }
  });

  test("six appareils du patch cible forment les groupes sol, fond et côtés", () => {
    const fixtures = [
      fixture("par-av-g", "wash-fixe", { x: -5, y: 0, z: 3.5 }),
      fixture("par-av-d", "wash-fixe", { x: 5, y: 0, z: 3.5 }),
      fixture("par-ar-g", "wash-fixe", { x: -5, y: 0, z: -3.5 }, { role: "accent" }),
      fixture("par-ar-d", "wash-fixe", { x: 5, y: 0, z: -3.5 }, { role: "accent" }),
      fixture("wash-g", "wash-mobile", { x: -5, y: 0, z: 0 }),
      fixture("wash-d", "wash-mobile", { x: 5, y: 0, z: 0 }),
    ];
    const room = spatialRoom(patchWith(...fixtures));
    const shuffled = spatialRoom(patchWith(fixtures[4]!, fixtures[1]!, fixtures[3]!, fixtures[0]!, fixtures[5]!, fixtures[2]!));

    expect(room.groups.sol).toHaveLength(6);
    expect(room.groups.fond).toEqual(["par-ar-g", "par-ar-d"]);
    expect(room.groups.cotes.gauche).toEqual(["par-ar-g", "wash-g", "par-av-g"]);
    expect(room.groups.cotes.droite).toEqual(["par-ar-d", "wash-d", "par-av-d"]);
    expect(room.groups.pont).toEqual([]);
    expect(shuffled.groups).toEqual(room.groups);
    expect(shuffled.fixtures.map((entry) => entry.fixtureId)).toEqual(
      room.fixtures.map((entry) => entry.fixtureId),
    );
  });

  test("le pont et le sol se lisent sur l'accroche et la hauteur", () => {
    const room = spatialRoom(
      patchWith(
        fixture("pont", "lyre", { x: 0, y: 3.5, z: -2 }),
        fixture("pont-explicite", "wash-mobile", { x: -2, y: 2, z: 0 }, { mount: "pont" }),
        fixture("sol", "wash-fixe", { x: 2, y: 0, z: 2 }, { mount: "sol" }),
        fixture("mur", "strobe", { x: 0, y: 2, z: -4 }, { mount: "mur" }),
      ),
    );
    const byId = new Map(room.fixtures.map((entry) => [entry.fixtureId, entry]));

    expect(byId.get("pont")?.roles).toContain("pont");
    expect(byId.get("pont-explicite")?.roles).toContain("pont");
    expect(byId.get("sol")?.roles).toContain("sol");
    expect(byId.get("mur")?.roles).toContain("fond");
    expect(byId.get("mur")?.roles).not.toContain("sol");
  });

  test("le côté reprend la marge des kicks", () => {
    expect(sideOf(-3)).toBe("gauche");
    expect(sideOf(3)).toBe("droite");
    expect(sideOf(0)).toBe("centre");
    expect(sideOf(Number.NaN)).toBe("centre");
  });
});
