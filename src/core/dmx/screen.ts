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

/** Marge intérieure du quadrilatère de l'écran, en fraction de demi-dimension. */
export const SCREEN_QUAD_MARGIN_SHARE = 0.05;

interface ScreenFrame {
  center: { x: number; y: number; z: number };
  halfWidth: { x: number; y: number; z: number };
  halfHeight: { x: number; y: number; z: number };
}

/** Repère réel du quadrilatère de l'écran, déduit de ses quatre coins. */
function screenFrame(screen: ProjectionScreen): ScreenFrame {
  const corners = screenCorners(screen);
  const center = {
    x:
      (corners.topLeft.x + corners.topRight.x + corners.bottomRight.x + corners.bottomLeft.x) / 4,
    y:
      (corners.topLeft.y + corners.topRight.y + corners.bottomRight.y + corners.bottomLeft.y) / 4,
    z:
      (corners.topLeft.z + corners.topRight.z + corners.bottomRight.z + corners.bottomLeft.z) / 4,
  };
  return {
    center,
    halfWidth: {
      x: (corners.topRight.x - corners.topLeft.x) / 2,
      y: (corners.topRight.y - corners.topLeft.y) / 2,
      z: (corners.topRight.z - corners.topLeft.z) / 2,
    },
    halfHeight: {
      x: (corners.topLeft.x - corners.bottomLeft.x) / 2,
      y: (corners.topLeft.y - corners.bottomLeft.y) / 2,
      z: (corners.topLeft.z - corners.bottomLeft.z) / 2,
    },
  };
}

/**
 * Point du quadrilatère réel de l'écran.
 *
 * `lateral` et `vertical` sont normalisés entre -1 et +1 (bords du
 * quadrilatère) ; `margin` réduit la plage utile de chaque côté. Les coins
 * `topLeft` et `topRight` portent l'orientation, le décalage et la taille
 * réels de l'écran.
 */
export function screenQuadPoint(
  screen: ProjectionScreen,
  lateral: number,
  vertical = 0,
  margin: number = SCREEN_QUAD_MARGIN_SHARE,
): { x: number; y: number; z: number } {
  const frame = screenFrame(screen);
  const usable = Math.max(0, 1 - Math.min(0.5, Math.max(0, finiteOr(margin, 0))));
  const u = clamp(finiteOr(lateral, 0), -usable, usable);
  const v = clamp(finiteOr(vertical, 0), -usable, usable);
  return {
    x: frame.center.x + frame.halfWidth.x * u + frame.halfHeight.x * v,
    y: frame.center.y + frame.halfWidth.y * u + frame.halfHeight.y * v,
    z: frame.center.z + frame.halfWidth.z * u + frame.halfHeight.z * v,
  };
}

/**
 * Projette un point sur le quadrilatère réel de l'écran, borné à l'intérieur
 * avec la marge demandée sur les quatre côtés.
 */
export function clampToScreenQuad(
  point: { x: number; y: number; z: number },
  screen: ProjectionScreen,
  margin: number = SCREEN_QUAD_MARGIN_SHARE,
): { x: number; y: number; z: number } {
  const frame = screenFrame(screen);
  const rel = {
    x: finiteOr(point.x, 0) - frame.center.x,
    y: finiteOr(point.y, 0) - frame.center.y,
    z: finiteOr(point.z, 0) - frame.center.z,
  };
  const widthSquared =
    frame.halfWidth.x * frame.halfWidth.x +
    frame.halfWidth.y * frame.halfWidth.y +
    frame.halfWidth.z * frame.halfWidth.z;
  const heightSquared =
    frame.halfHeight.x * frame.halfHeight.x +
    frame.halfHeight.y * frame.halfHeight.y +
    frame.halfHeight.z * frame.halfHeight.z;
  const lateral =
    widthSquared > 1e-12
      ? (rel.x * frame.halfWidth.x +
          rel.y * frame.halfWidth.y +
          rel.z * frame.halfWidth.z) /
        widthSquared
      : 0;
  const vertical =
    heightSquared > 1e-12
      ? (rel.x * frame.halfHeight.x +
          rel.y * frame.halfHeight.y +
          rel.z * frame.halfHeight.z) /
        heightSquared
      : 0;
  return screenQuadPoint(screen, lateral, vertical, margin);
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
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
