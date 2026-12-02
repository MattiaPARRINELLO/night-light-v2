/**
 * Écran de projection dans la salle (issue #161).
 *
 * L'écran fait partie du patch : sa place, sa taille et son orientation sont
 * réglées une fois pour la salle, puis relues par le simulateur. Ce module ne
 * dessine rien : il ne calcule que la géométrie, sans toile ni DOM.
 *
 * Repère de l'epic #141 : `x` vers la droite, `y` vers le haut, `z` vers le
 * public, origine au sol au centre de la salle, tout en mètres.
 */

import { projectPoint, type SceneView, type ScreenPoint } from "./scene";
import type { ProjectionScreen, Room } from "./types";

/** Marge entre l'écran et le mur du fond : les deux arêtes ne se confondent pas. */
const SCREEN_WALL_MARGIN_M = 0.02;
/** Largeur de l'écran par rapport à la salle, avant de le faire tenir en hauteur. */
const SCREEN_WIDTH_RATIO = 0.6;
/** Part maximale de la hauteur de salle occupée par l'écran. */
const SCREEN_MAX_HEIGHT_RATIO = 0.7;
/** Format de projection : un écran 16/9, comme une toile de cinéma. */
const SCREEN_ASPECT_RATIO = 16 / 9;

/** Salle réduite à ce dont l'écran par défaut a besoin. */
type ScreenRoom = Pick<Room, "width" | "depth" | "height">;

/** Quatre coins de l'écran dans la salle, dans l'ordre du tour. */
export interface ScreenCorners {
  topLeft: { x: number; y: number; z: number };
  topRight: { x: number; y: number; z: number };
  bottomRight: { x: number; y: number; z: number };
  bottomLeft: { x: number; y: number; z: number };
}

/** Les quatre coins de l'écran projetés sur la toile, ou `null` si l'un est derrière. */
export type ScreenQuad = Record<keyof ScreenCorners, ScreenPoint>;

/**
 * Écran par défaut : centré sur le mur du fond, à mi-hauteur.
 *
 * Sa largeur suit celle de la salle sans dépasser ce que la hauteur permet à
 * un 16/9 : une salle basse reçoit un écran plus petit plutôt qu'une toile qui
 * traverse le plafond.
 */
export function defaultScreen(room: ScreenRoom): ProjectionScreen {
  const maxHeight = room.height * SCREEN_MAX_HEIGHT_RATIO;
  const width = Math.min(room.width * SCREEN_WIDTH_RATIO, maxHeight * SCREEN_ASPECT_RATIO);

  return {
    center: { x: 0, y: room.height / 2, z: -room.depth / 2 + SCREEN_WALL_MARGIN_M },
    width,
    height: width / SCREEN_ASPECT_RATIO,
    yawDeg: 0,
  };
}

/**
 * Coins de l'écran dans la salle, en appliquant son orientation.
 *
 * `yawDeg = 0` regarde vers `+z` : la normale vaut `(sin(yaw), 0, cos(yaw))`,
 * comme le pan d'un appareil. À cette orientation, `right` vaut `(1, 0, 0)`,
 * donc le coin haut gauche est bien à gauche pour un spectateur placé devant.
 */
export function screenCorners(screen: ProjectionScreen): ScreenCorners {
  const yaw = (screen.yawDeg * Math.PI) / 180;
  const right = { x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) };
  const halfWidth = screen.width / 2;
  const halfHeight = screen.height / 2;

  const corner = (side: number, vertical: number): { x: number; y: number; z: number } => ({
    x: screen.center.x + right.x * side * halfWidth,
    y: screen.center.y + vertical * halfHeight,
    z: screen.center.z + right.z * side * halfWidth,
  });

  return {
    topLeft: corner(-1, 1),
    topRight: corner(1, 1),
    bottomRight: corner(1, -1),
    bottomLeft: corner(-1, -1),
  };
}

/**
 * Projette les coins de l'écran sur la toile.
 *
 * Un seul coin derrière la caméra invalide tout le quadrilatère : mieux vaut ne
 * rien peindre qu'une image dont la perspective part à l'infini.
 */
export function projectScreenQuad(
  screen: ProjectionScreen,
  room: Room,
  view: SceneView,
  width: number,
  height: number,
): ScreenQuad | null {
  const corners = screenCorners(screen);
  const topLeft = projectPoint(corners.topLeft, room, view, width, height);
  const topRight = projectPoint(corners.topRight, room, view, width, height);
  const bottomRight = projectPoint(corners.bottomRight, room, view, width, height);
  const bottomLeft = projectPoint(corners.bottomLeft, room, view, width, height);
  if (topLeft === null || topRight === null || bottomRight === null || bottomLeft === null) {
    return null;
  }

  return {
    topLeft: { x: topLeft.x, y: topLeft.y },
    topRight: { x: topRight.x, y: topRight.y },
    bottomRight: { x: bottomRight.x, y: bottomRight.y },
    bottomLeft: { x: bottomLeft.x, y: bottomLeft.y },
  };
}

/**
 * L'écran tient-il entièrement dans la salle ?
 *
 * Chaque coin est testé séparément : une rotation peut faire dépasser un côté
 * même quand largeur et hauteur sont inférieures à celles de la salle.
 */
export function screenFitsRoom(screen: ProjectionScreen, room: Room): boolean {
  const corners = screenCorners(screen);
  return Object.values(corners).every(
    (corner) =>
      corner.x >= -room.width / 2 &&
      corner.x <= room.width / 2 &&
      corner.y >= 0 &&
      corner.y <= room.height &&
      corner.z >= -room.depth / 2 &&
      corner.z <= room.depth / 2,
  );
}
