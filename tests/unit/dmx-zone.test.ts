/**
 * Tests de la zone visée et des mouvements de wash.
 *
 * Le ciblage est une fonction pure de la musique : ces tests le prennent au mot.
 * Ils vérifient les bornes, la contenance dans la zone utile, l'évitement de la
 * zone morte, la continuité entre deux temps et le déterminisme sur 200 cas.
 * Aucun cas ne dépend de l'horloge ni du hasard du système.
 */

import { describe, expect, test } from "bun:test";

import type { AimZone, Room, ZoneCircle } from "../../src/core/dmx/types";
import {
  MOVEMENT_KINDS,
  movementFor,
  movementPoint,
  type MovementInput,
} from "../../src/core/dmx/movements";
import {
  circleContains,
  defaultZone,
  zoneCenterPoint,
} from "../../src/core/dmx/zone";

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

function distance(circle: ZoneCircle, x: number, z: number): number {
  return Math.hypot(x - circle.center.x, z - circle.center.z);
}

function input(overrides: Partial<MovementInput> = {}): MovementInput {
  return {
    deviceIndex: 0,
    deviceCount: 1,
    beatIndex: 0,
    beatPhase: 0,
    energy: 0.8,
    build: 0,
    drop: 0,
    ...overrides,
  };
}

describe("defaultZone", () => {
  test("suit la règle de l'issue : un tiers du petit côté, 1,5 m de haut", () => {
    const zone = defaultZone({ width: 10, depth: 8, height: 4, trussHeight: 3.5 });

    expect(zone.area.center).toEqual({ x: 0, z: 0 });
    expect(zone.area.radius).toBeCloseTo(2.4, 6);
    expect(zone.dead).toBeNull();
    expect(zone.height).toBeCloseTo(1.5, 6);
  });

  test("ne vise pas au-dessus du plafond d'une salle basse", () => {
    const zone = defaultZone({ width: 6, depth: 4, height: 1.2, trussHeight: 0.7 });

    expect(zone.height).toBeCloseTo(1.2, 6);
  });

  test("la valeur par défaut tient dans la salle", () => {
    const room: Room = { width: 3, depth: 3, height: 2, trussHeight: 1.5 };
    const zone = defaultZone(room);

    expect(zone.area.radius + Math.abs(zone.area.center.x)).toBeLessThanOrEqual(room.width / 2);
    expect(zone.area.radius + Math.abs(zone.area.center.z)).toBeLessThanOrEqual(room.depth / 2);
  });
});

describe("zoneCenterPoint", () => {
  test("vise le centre de la zone utile à la hauteur réglée", () => {
    const zone: AimZone = {
      area: { center: { x: 1.5, z: -2 }, radius: 3 },
      dead: { center: { x: 0, z: 0 }, radius: 1 },
      height: 2.2,
    };

    expect(zoneCenterPoint(zone)).toEqual({ x: 1.5, y: 2.2, z: -2 });
  });
});

describe("movementFor", () => {
  test("change de figure à chaque phrase", () => {
    const figures = new Set(MOVEMENT_KINDS);
    const first = movementFor(0);

    expect(figures.has(first)).toBe(true);
    expect(movementFor(16)).not.toBe(first);
    expect(movementFor(32)).not.toBe(movementFor(16));
  });

  test("parcourt les figures sans ordre cyclique", () => {
    const seen = new Set<string>();
    for (let beatIndex = 0; beatIndex < 256; beatIndex += 16) {
      seen.add(movementFor(beatIndex, 7, 2));
    }

    expect(seen.size).toBeGreaterThanOrEqual(3);
  });

  test("deux graines ne défilent pas les mêmes figures", () => {
    const sequence = (seed: number): string =>
      [0, 16, 32, 48, 64].map((beat) => movementFor(beat, seed, 0)).join("·");

    expect(sequence(1)).not.toBe(sequence(2));
  });

  test("reste dans les figures déclarées, même pour un index négatif", () => {
    for (let beatIndex = -48; beatIndex < 96; beatIndex += 1) {
      expect(MOVEMENT_KINDS.includes(movementFor(beatIndex))).toBe(true);
    }
  });
});

describe("movementPoint", () => {
  test("reste dans la zone utile, à la hauteur réglée, pour chaque figure", () => {
    const zone: AimZone = {
      area: { center: { x: 1, z: -1 }, radius: 3 },
      dead: null,
      height: 1.8,
    };

    for (let beatIndex = 0; beatIndex < 64; beatIndex += 1) {
      const point = movementPoint(zone, input({ beatIndex, beatPhase: 0.3 }));

      expect(point.y).toBeCloseTo(1.8, 6);
      expect(distance(zone.area, point.x, point.z)).toBeLessThanOrEqual(zone.area.radius + 1e-9);
    }
  });

  test("ne tombe jamais dans la zone morte, sur 200 cas", () => {
    const random = rngFrom(182);

    for (let index = 0; index < 200; index += 1) {
      const radius = 1 + random() * 4;
      const area: ZoneCircle = {
        center: { x: (random() - 0.5) * 2, z: (random() - 0.5) * 2 },
        radius,
      };
      // La zone morte reste dans la zone utile : c'est un meuble de la salle,
      // pas un disque qui la déborderait.
      const dead: ZoneCircle = {
        center: {
          x: area.center.x + (random() - 0.5) * radius,
          z: area.center.z + (random() - 0.5) * radius,
        },
        radius: radius * (0.1 + random() * 0.3),
      };
      const zone: AimZone = { area, dead, height: 1.5 };
      const beatIndex = Math.floor(random() * 512);
      const beatPhase = random();
      const deviceIndex = Math.floor(random() * 8);

      const point = movementPoint(
        zone,
        input({ deviceIndex, deviceCount: 8, beatIndex, beatPhase }),
      );

      expect(distance(area, point.x, point.z)).toBeLessThanOrEqual(area.radius + 1e-9);
      expect(circleContains(dead, point.x, point.z)).toBe(false);
    }
  });

  test("repousse un point tombé dans la zone morte vers son bord", () => {
    const zone: AimZone = {
      area: { center: { x: 0, z: 0 }, radius: 3 },
      dead: { center: { x: 0, z: 0 }, radius: 1 },
      height: 1.5,
    };

    for (let beatIndex = 0; beatIndex < 64; beatIndex += 1) {
      const point = movementPoint(zone, input({ beatIndex }));
      const dead = zone.dead as ZoneCircle;

      expect(distance(dead, point.x, point.z)).toBeGreaterThanOrEqual(dead.radius);
    }
  });

  test("évite une zone morte qui touche le bord de la zone utile", () => {
    const zone: AimZone = {
      area: { center: { x: 0, z: 0 }, radius: 2 },
      dead: { center: { x: 1.5, z: 0 }, radius: 1.2 },
      height: 1.5,
    };

    for (let beatIndex = 0; beatIndex < 64; beatIndex += 1) {
      const point = movementPoint(zone, input({ beatIndex, beatPhase: 0.5 }));

      expect(distance(zone.area, point.x, point.z)).toBeLessThanOrEqual(zone.area.radius + 1e-9);
      expect(circleContains(zone.dead as ZoneCircle, point.x, point.z)).toBe(false);
    }
  });

  test("deux appareils ne visent pas le même point au même instant", () => {
    const zone = defaultZone({ width: 10, depth: 8, height: 4, trussHeight: 3.5 });

    const first = movementPoint(zone, input({ deviceIndex: 0, deviceCount: 2, beatIndex: 12 }));
    const second = movementPoint(zone, input({ deviceIndex: 1, deviceCount: 2, beatIndex: 12 }));

    expect(first).not.toEqual(second);
  });

  test("deux appels avec les mêmes entrées donnent le même point", () => {
    const zone = defaultZone({ width: 10, depth: 8, height: 4, trussHeight: 3.5 });
    const move = input({ deviceIndex: 2, deviceCount: 4, beatIndex: 7, beatPhase: 0.6 });

    expect(movementPoint(zone, move)).toEqual(movementPoint(zone, move));
  });

  test("la phase de temps fait avancer le point sans saut à la jonction", () => {
    const zone = defaultZone({ width: 10, depth: 8, height: 4, trussHeight: 3.5 });

    expect(movementPoint(zone, input({ beatIndex: 3, beatPhase: 1 }))).toEqual(
      movementPoint(zone, input({ beatIndex: 4, beatPhase: 0 })),
    );
  });

  test("borne une phase aberrante au lieu de sortir de la zone", () => {
    const zone = defaultZone({ width: 10, depth: 8, height: 4, trussHeight: 3.5 });

    for (const beatPhase of [-3, 42]) {
      const point = movementPoint(zone, input({ beatIndex: 10, beatPhase }));
      expect(distance(zone.area, point.x, point.z)).toBeLessThanOrEqual(zone.area.radius + 1e-9);
    }
  });

  test("l'impact resserre la figure sous les faisceaux", () => {
    const zone = defaultZone({ width: 10, depth: 8, height: 4, trussHeight: 3.5 });
    const beatIndex = 5;

    const open = movementPoint(zone, input({ beatIndex, deviceIndex: 0, deviceCount: 1 }));
    const impact = movementPoint(
      zone,
      input({ beatIndex, deviceIndex: 0, deviceCount: 1, drop: 1 }),
    );

    expect(distance(zone.area, impact.x, impact.z)).toBeLessThan(
      distance(zone.area, open.x, open.z),
    );
  });
});
