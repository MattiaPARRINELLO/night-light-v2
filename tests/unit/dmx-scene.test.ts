/**
 * Tests de la caméra et du placement à la souris (#150).
 *
 * Le simulateur ne doit pas avoir sa propre géométrie : projeter un point puis
 * le retrouver sous le curseur est la propriété qui garantit qu'un appareil ne
 * glisse pas quand on le déplace.
 */

import { describe, expect, test } from "bun:test";

import { createEmptyPatch } from "../../src/core/dmx/patch";
import {
  cameraFor,
  hitFixture,
  intersectHorizontalPlane,
  projectPoint,
  screenRay,
  screenToPlane,
} from "../../src/core/dmx/scene";
import type { Fixture, Patch } from "../../src/core/dmx/types";

const VIEW = { yawDeg: 30, pitchDeg: 20, distance: 15 };
const WIDTH = 800;
const HEIGHT = 450;

function fixture(id: string, x: number, y: number, z: number): Fixture {
  return {
    id,
    name: id,
    category: "wash-fixe",
    channels: [{ address: 1, fn: "dimmer" }],
    placement: {
      position: { x, y, z },
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 180, tiltRangeDeg: 90 },
      invert: { pan: false, tilt: false },
    },
  };
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

describe("projection et rayon", () => {
  test("le centre de la salle tombe au centre de la toile", () => {
    const patch = createEmptyPatch();
    const projected = projectPoint(
      { x: 0, y: patch.room.height / 2, z: 0 },
      patch.room,
      VIEW,
      WIDTH,
      HEIGHT,
    );

    expect(projected?.x).toBeCloseTo(WIDTH / 2, 6);
    expect(projected?.y).toBeCloseTo(HEIGHT / 2, 6);
  });

  test("le rayon du centre de la toile vise le centre de la salle", () => {
    const patch = createEmptyPatch();
    const camera = cameraFor(patch.room, VIEW);
    const ray = screenRay({ x: WIDTH / 2, y: HEIGHT / 2 }, patch.room, VIEW, WIDTH, HEIGHT);

    expect(ray).not.toBeNull();
    if (ray === null) return;
    expect(ray.origin).toEqual(camera.eye);
    expect(ray.direction.x).toBeCloseTo(camera.forward.x, 6);
    expect(ray.direction.y).toBeCloseTo(camera.forward.y, 6);
    expect(ray.direction.z).toBeCloseTo(camera.forward.z, 6);
  });

  test("projeter puis reprendre sous le curseur redonne le point au sol", () => {
    const patch = createEmptyPatch();
    const point = { x: 1, y: 0, z: 1 };
    const projected = projectPoint(point, patch.room, VIEW, WIDTH, HEIGHT);

    expect(projected).not.toBeNull();
    if (projected === null) return;

    const back = screenToPlane(projected, patch.room, VIEW, WIDTH, HEIGHT, 0);
    expect(back).not.toBeNull();
    if (back === null) return;
    expect(back.x).toBeCloseTo(point.x, 6);
    expect(back.y).toBeCloseTo(0, 6);
    expect(back.z).toBeCloseTo(point.z, 6);
  });

  test("un rayon horizontal ne touche aucun plan horizontal", () => {
    expect(
      intersectHorizontalPlane(
        { origin: { x: 0, y: 2, z: 0 }, direction: { x: 1, y: 0, z: 0 } },
        0,
      ),
    ).toBeNull();
  });

  test("une toile dégénérée ne produit pas de rayon", () => {
    const patch = createEmptyPatch();

    expect(screenRay({ x: 0, y: 0 }, patch.room, VIEW, 0, HEIGHT)).toBeNull();
    expect(screenToPlane({ x: 0, y: 0 }, patch.room, VIEW, WIDTH, 0, 0)).toBeNull();
  });
});

describe("hitFixture", () => {
  test("retrouve l'appareil sous le curseur", () => {
    const patch = patchWith(fixture("gauche", -2, 0, 1));
    const projected = projectPoint({ x: -2, y: 0, z: 1 }, patch.room, VIEW, WIDTH, HEIGHT);
    if (projected === null) throw new Error("projection attendue");

    expect(hitFixture(projected, patch, VIEW, WIDTH, HEIGHT)?.id).toBe("gauche");
  });

  test("ignore un clic loin de tout appareil", () => {
    const patch = patchWith(fixture("gauche", -2, 0, 1));

    expect(hitFixture({ x: 0, y: 0 }, patch, VIEW, WIDTH, HEIGHT)).toBeNull();
  });

  test("choisit le candidat le plus proche du curseur", () => {
    const patch = patchWith(fixture("loin", -2, 0, -1), fixture("proche", -2, 0, -1.2));
    const projected = projectPoint({ x: -2, y: 0, z: -1 }, patch.room, VIEW, WIDTH, HEIGHT);
    if (projected === null) throw new Error("projection attendue");

    const hit = hitFixture(projected, patch, VIEW, WIDTH, HEIGHT, 1000);
    expect(hit?.id).toBe("loin");
  });

  test("un rayon de clic plus grand attrape un appareil éloigné", () => {
    const patch = patchWith(fixture("gauche", -2, 0, 1));
    const projected = projectPoint({ x: -2, y: 0, z: 1 }, patch.room, VIEW, WIDTH, HEIGHT);
    if (projected === null) throw new Error("projection attendue");

    expect(hitFixture(projected, patch, VIEW, WIDTH, HEIGHT, 0)?.id).toBe("gauche");
    expect(hitFixture({ x: projected.x + 40, y: projected.y }, patch, VIEW, WIDTH, HEIGHT, 2)).toBeNull();
  });
});
