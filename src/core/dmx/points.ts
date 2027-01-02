/**
 * Bibliothèque de points de visée du spectacle.
 *
 * Les points automatiques sont dérivés de la géométrie du patch (salle, zone,
 * écran) : ils suivent donc les réglages sans que l'utilisateur ait à les
 * ressaisir. Les points personnalisés vivent dans le patch et s'ajoutent à la
 * bibliothèque. Tout est une fonction pure de la géométrie : même patch, mêmes
 * points, même chorégraphie.
 */

import type { Point3 } from "./aim";
import { TUNING } from "./tuning";
import type { AimPoint, AimPointKind, Fixture, Patch, ProjectionScreen, Room } from "./types";
import { pushOutOfDead } from "./zone";

/** Patch réduit à ce dont la bibliothèque de points a besoin. */
export type PointGeometry = Pick<Patch, "room" | "zone" | "screen" | "screenEnabled">;

/** Point automatique, avec ses métadonnées de construction. */
function point(
  id: string,
  name: string,
  position: Point3,
  kind: AimPointKind,
): AimPoint {
  return { id, name, position, kind };
}

/**
 * Points remarquables déduits de la salle, de la zone et de l'écran.
 *
 * L'ordre est fixe pour que les tirages par graine restent stables d'une
 * version à l'autre : zone, écran, murs, plafond.
 */
export function autoAimPoints(geometry: PointGeometry): AimPoint[] {
  const { room, zone, screen } = geometry;
  const points: AimPoint[] = [];
  const push = (entry: AimPoint): void => {
    if (points.some((existing) => existing.id === entry.id)) return;
    points.push(entry);
  };

  for (const entry of zonePoints(zone, room)) push(entry);
  if (geometry.screenEnabled !== false) {
    for (const entry of screenPoints(screen)) push(entry);
  }
  for (const entry of wallPoints(room)) push(entry);
  for (const entry of ceilingPoints(room, zone.height)) push(entry);
  return points;
}

/** Points automatiques puis points personnalisés du patch. */
export function allAimPoints(patch: PointGeometry & Pick<Patch, "points">): AimPoint[] {
  const auto = autoAimPoints(patch);
  const custom = patch.points.filter(
    (entry) => !auto.some((existing) => existing.id === entry.id),
  );
  return [...auto, ...custom];
}

/** Point par identifiant, ou `null` s'il n'existe pas dans la bibliothèque. */
export function aimPointById(
  patch: PointGeometry & Pick<Patch, "points">,
  id: string,
): AimPoint | null {
  return allAimPoints(patch).find((entry) => entry.id === id) ?? null;
}

/**
 * Points autorisés pour un appareil.
 *
 * Un scanner à miroir se cale et se pilote uniquement sur la zone au sol :
 * les points écran, murs et plafond lui sont retirés. Les autres têtes gardent
 * toute la bibliothèque.
 */
export function aimPointsForFixture(
  patch: PointGeometry & Pick<Patch, "points">,
  fixture: Pick<Fixture, "category">,
): AimPoint[] {
  const points = allAimPoints(patch);
  if (fixture.category !== "scanner") return points;
  const floor = points.filter((entry) => entry.kind === "zone");
  return floor.length > 0 ? floor : points;
}

function zonePoints(zone: PointGeometry["zone"], room: Room): AimPoint[] {
  const { center, radius } = zone.area;
  const safe = (x: number, z: number): Point3 => {
    const pushed = pushOutOfDead({ x, z }, zone);
    return {
      x: clamp(pushed.x, -room.width / 2 + 0.1, room.width / 2 - 0.1),
      y: zone.height,
      z: clamp(pushed.z, -room.depth / 2 + 0.1, room.depth / 2 - 0.1),
    };
  };
  const reach = radius * 0.85;
  return [
    point("auto-zone-centre", "Zone centre", safe(center.x, center.z), "zone"),
    point("auto-zone-gauche", "Zone gauche", safe(center.x - reach, center.z), "zone"),
    point("auto-zone-droite", "Zone droite", safe(center.x + reach, center.z), "zone"),
    point("auto-zone-avant", "Zone avant", safe(center.x, center.z + reach), "zone"),
    point("auto-zone-arriere", "Zone arrière", safe(center.x, center.z - reach), "zone"),
  ];
}

function screenPoints(screen: ProjectionScreen): AimPoint[] {
  const yaw = (screen.yawDeg * Math.PI) / 180;
  const right = { x: Math.cos(yaw), z: -Math.sin(yaw) };
  const horizontal = (screen.width / 2) * TUNING.showSpreadRatio;
  const vertical = (screen.height / 2) * TUNING.showSpreadRatio;
  const rows: Array<{ suffix: string; label: string; v: number }> = [
    { suffix: "haut", label: "Écran haut", v: 1 },
    { suffix: "milieu", label: "Écran milieu", v: 0 },
    { suffix: "bas", label: "Écran bas", v: -1 },
  ];
  const columns: Array<{ suffix: string; label: string; u: number }> = [
    { suffix: "gauche", label: "gauche", u: -1 },
    { suffix: "centre", label: "centre", u: 0 },
    { suffix: "droite", label: "droite", u: 1 },
  ];
  const result: AimPoint[] = [];
  for (const row of rows) {
    for (const column of columns) {
      const id =
        column.u === 0 && row.v === 0
          ? "auto-ecran-centre"
          : `auto-ecran-${row.suffix}-${column.suffix}`;
      const name =
        column.u === 0 && row.v === 0
          ? "Écran centre"
          : `${row.label} ${column.label}`;
      result.push(
        point(
          id,
          name,
          {
            x: screen.center.x + right.x * column.u * horizontal,
            y: screen.center.y + row.v * vertical,
            z: screen.center.z + right.z * column.u * horizontal,
          },
          "ecran",
        ),
      );
    }
  }
  return result;
}

function wallPoints(room: Room): AimPoint[] {
  const x = Math.max(0, room.width / 2 - 0.15);
  const y = clamp(room.height * 0.55, 0.2, room.height);
  // Les murs latéraux sont balayés en profondeur : de face, tous les points
  // d'un même mur resteraient alignés sur un seul azimut et le pan ne
  // bougerait pas depuis une tête posée sur un mur latéral.
  const z = room.depth * 0.28;
  return [
    point("auto-mur-gauche", "Mur gauche", { x: -x, y, z: 0 }, "mur"),
    point("auto-mur-gauche-avant", "Mur gauche avant", { x: -x, y, z }, "mur"),
    point("auto-mur-gauche-arriere", "Mur gauche arrière", { x: -x, y, z: -z }, "mur"),
    point("auto-mur-droit", "Mur droit", { x, y, z: 0 }, "mur"),
    point("auto-mur-droit-avant", "Mur droit avant", { x, y, z }, "mur"),
    point("auto-mur-droit-arriere", "Mur droit arrière", { x, y, z: -z }, "mur"),
  ];
}

function ceilingPoints(room: Room, zoneHeight: number): AimPoint[] {
  const y = clamp(
    Math.min(room.height - 0.15, Math.max(room.trussHeight, zoneHeight + 0.5)),
    0.2,
    room.height,
  );
  const x = room.width * 0.28;
  const z = room.depth * 0.28;
  return [
    point("auto-plafond-gauche", "Plafond gauche", { x: -x, y, z: 0 }, "plafond"),
    point("auto-plafond-centre", "Plafond centre", { x: 0, y, z: 0 }, "plafond"),
    point("auto-plafond-droite", "Plafond droite", { x, y, z: 0 }, "plafond"),
    point("auto-plafond-avant", "Plafond avant", { x: 0, y, z }, "plafond"),
    point("auto-plafond-arriere", "Plafond arrière", { x: 0, y, z: -z }, "plafond"),
  ];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
