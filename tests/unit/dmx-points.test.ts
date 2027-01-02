import { describe, expect, test } from "bun:test";

import {
  aimPointById,
  aimPointsForFixture,
  allAimPoints,
  autoAimPoints,
} from "../../src/core/dmx/points";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { screenCorners } from "../../src/core/dmx/screen";

describe("points de visée automatiques", () => {
  test("génère les points de la zone, de l'écran, des murs et du plafond", () => {
    const patch = createEmptyPatch();
    const points = autoAimPoints(patch);
    const kinds = new Set(points.map((point) => point.kind));

    expect(kinds).toEqual(new Set(["zone", "ecran", "mur", "plafond"]));
    expect(points).toHaveLength(25);
    expect(points.filter((point) => point.kind === "mur")).toHaveLength(6);
    expect(points.filter((point) => point.kind === "plafond")).toHaveLength(5);
    expect(points.every((point) => point.id.startsWith("auto-"))).toBe(true);
    expect(new Set(points.map((point) => point.id)).size).toBe(points.length);
  });

  test("les points de la zone restent à la hauteur visée et hors de la zone morte", () => {
    const patch = createEmptyPatch();
    patch.zone.dead = { center: { x: 0, z: 0 }, radius: 1 };
    const points = autoAimPoints(patch).filter((point) => point.kind === "zone");

    for (const point of points) {
      expect(point.position.y).toBeCloseTo(patch.zone.height, 6);
      expect(Math.hypot(point.position.x, point.position.z)).toBeGreaterThanOrEqual(1);
    }
  });

  test("les points de l'écran suivent son orientation", () => {
    const patch = createEmptyPatch();
    patch.screen = { center: { x: 0, y: 2, z: -2.5 }, width: 3, height: 2, yawDeg: 90 };
    const screen = autoAimPoints(patch).filter((point) => point.kind === "ecran");
    const corners = screenCorners(patch.screen);

    expect(screen.length).toBe(9);
    for (const point of screen) {
      expect(Math.abs(point.position.x - patch.screen.center.x)).toBeLessThanOrEqual(1e-6);
      expect(point.position.y).toBeLessThanOrEqual(corners.topLeft.y + 1e-6);
      expect(point.position.y).toBeGreaterThanOrEqual(corners.bottomLeft.y - 1e-6);
    }
    expect(Math.max(...screen.map((point) => Math.abs(point.position.z - patch.screen.center.z)))).toBeGreaterThan(
      0.5,
    );
  });

  test("ajoute les points personnalisés sans écraser les automatiques", () => {
    const patch = createEmptyPatch();
    patch.points = [
      {
        id: "fauteuil",
        name: "Fauteuil",
        position: { x: 1, y: 0.8, z: 2 },
        kind: "custom",
      },
      {
        id: "auto-zone-centre",
        name: "Doublon interdit",
        position: { x: 0, y: 1, z: 0 },
        kind: "custom",
      },
    ];

    const points = allAimPoints(patch);
    expect(points.filter((point) => point.id === "auto-zone-centre")).toHaveLength(1);
    expect(aimPointById(patch, "fauteuil")?.position).toEqual({ x: 1, y: 0.8, z: 2 });
    expect(aimPointById(patch, "inconnu")).toBeNull();
  });

  test("deux appels identiques donnent exactement les mêmes points", () => {
    const patch = createEmptyPatch();
    expect(autoAimPoints(patch)).toEqual(autoAimPoints(patch));
  });
});


describe("points de visée sans écran", () => {
  test("omet tous les points de l'écran quand il n'y en a pas", () => {
    const patch = createEmptyPatch();
    patch.screenEnabled = false;
    const points = autoAimPoints(patch);

    expect(points.some((point) => point.kind === "ecran")).toBe(false);
    expect(points.some((point) => point.id.startsWith("auto-ecran"))).toBe(false);
    expect(points.some((point) => point.kind === "zone")).toBe(true);
    expect(points.some((point) => point.kind === "plafond")).toBe(true);
    expect(points.some((point) => point.id.includes("public"))).toBe(false);
  });

  test("un scanner ne garde que les points de la zone au sol", () => {
    const patch = createEmptyPatch();
    const points = aimPointsForFixture(patch, { category: "scanner" });

    expect(points.length).toBeGreaterThan(0);
    expect(points.every((point) => point.kind === "zone")).toBe(true);
    expect(aimPointsForFixture(patch, { category: "lyre" })).toHaveLength(
      allAimPoints(patch).length,
    );
  });
});
