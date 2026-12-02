/**
 * Tests de la zone visée (issue #182).
 *
 * Le ciblage est une fonction pure de la musique : ces tests le prennent au mot.
 * Ils vérifient les bornes, la contenance dans la zone utile, l'évitement de la
 * zone morte et le déterminisme sur 200 cas tirés d'une graine fixe. Aucun cas
 * ne dépend de l'horloge ni du hasard du système.
 */

import { describe, expect, test } from "bun:test";

import type { AimZone, Room, ZoneCircle } from "../../src/core/dmx/types";
import { TUNING } from "../../src/core/dmx/tuning";
import {
  circleContains,
  defaultZone,
  zoneAimPoint,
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

describe("zoneAimPoint", () => {
  test("reste dans la zone utile, à la hauteur réglée", () => {
    const zone: AimZone = {
      area: { center: { x: 1, z: -1 }, radius: 3 },
      dead: null,
      height: 1.8,
    };

    for (let beatIndex = 0; beatIndex < 32; beatIndex += 1) {
      const point = zoneAimPoint(zone, 0, beatIndex, 0.3);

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

      const point = zoneAimPoint(zone, deviceIndex, beatIndex, beatPhase);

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
      const point = zoneAimPoint(zone, 0, beatIndex, 0);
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
      const point = zoneAimPoint(zone, 0, beatIndex, 0.5);

      expect(distance(zone.area, point.x, point.z)).toBeLessThanOrEqual(zone.area.radius + 1e-9);
      expect(circleContains(zone.dead as ZoneCircle, point.x, point.z)).toBe(false);
    }
  });

  test("deux appareils ne visent pas le même point au même instant", () => {
    const zone = defaultZone({ width: 10, depth: 8, height: 4, trussHeight: 3.5 });

    const first = zoneAimPoint(zone, 0, 12, 0.4);
    const second = zoneAimPoint(zone, 1, 12, 0.4);

    expect(first).not.toEqual(second);
  });

  test("deux appels avec les mêmes entrées donnent le même point", () => {
    const zone = defaultZone({ width: 10, depth: 8, height: 4, trussHeight: 3.5 });

    expect(zoneAimPoint(zone, 2, 7, 0.6)).toEqual(zoneAimPoint(zone, 2, 7, 0.6));
  });

  test("la phase de temps fait avancer le point sans saut à la jonction", () => {
    const zone = defaultZone({ width: 10, depth: 8, height: 4, trussHeight: 3.5 });

    expect(zoneAimPoint(zone, 0, 4, 1)).toEqual(zoneAimPoint(zone, 0, 5, 0));
  });

  test("borne une phase aberrante au lieu de sortir de la zone", () => {
    const zone = defaultZone({ width: 10, depth: 8, height: 4, trussHeight: 3.5 });

    for (const beatPhase of [-3, 42]) {
      const point = zoneAimPoint(zone, 0, 10, beatPhase);
      expect(distance(zone.area, point.x, point.z)).toBeLessThanOrEqual(zone.area.radius + 1e-9);
    }
  });

  test("le trajet consomme tous les réglages de zone de tuning", () => {
    // Les rayons du parcours restent dans les bornes déclarées : c'est le seul
    // endroit où les constantes de tuning sont visibles depuis un test.
    const zone = defaultZone({ width: 10, depth: 8, height: 4, trussHeight: 3.5 });
    const radius = zone.area.radius;
    let min = Infinity;
    let max = -Infinity;

    for (let beatIndex = 0; beatIndex < 256; beatIndex += 1) {
      const point = zoneAimPoint(zone, 0, beatIndex, 0);
      const travelled = distance(zone.area, point.x, point.z);
      min = Math.min(min, travelled);
      max = Math.max(max, travelled);
    }

    expect(min).toBeGreaterThanOrEqual(radius * TUNING.zoneRadiusMin - 1e-9);
    expect(max).toBeLessThanOrEqual(radius * TUNING.zoneRadiusMax + 1e-9);
  });
});
