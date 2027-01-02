/**
 * Placement des appareils dans la salle : valeurs par défaut, bornage,
 * accrochage et visée.
 *
 * Ce module ne touche ni au DOM ni au transport. Il traduit une intention
 * (« poser cette lyre au pont », « viser le centre ») en coordonnées et en
 * angles exploitables par le patch. Toutes les fonctions sont pures : mêmes
 * entrées, mêmes sorties, aucun état conservé entre deux appels.
 *
 * Repère : `x` vers la droite, `y` vers le haut, `z` vers le public, origine au
 * sol au centre de la salle, tout en mètres (voir #141).
 */

import { aimAngles, aimTarget, type Point3 } from "./aim";
import type { FixtureCategory, FixtureMount, FixturePlacement, Room } from "./types";

/** Pas de la grille d'accrochage, en mètres. Assez fin pour une petite salle. */
export const GRID_STEP_M = 0.5;
/** Tolérance d'accrochage aux parois, au sol et au pont, en mètres. */
export const SNAP_TOLERANCE_M = 0.25;

/** Amplitude mécanique par défaut du pan, en degrés, quand rien n'est connu. */
export const DEFAULT_PAN_RANGE_DEG = 360;
export const DEFAULT_TILT_RANGE_DEG = 180;

export interface SnapOptions {
  /** Pas de la grille. Zéro ou négatif désactive l'arrondi horizontal. */
  gridStepM?: number;
  /** Hauteur du pont à laquelle accrocher. Absente : aucun accrochage pont. */
  trussHeightM?: number;
  /** Tolérance d'accrochage. */
  toleranceM?: number;
}

/**
 * Hauteur de pont par défaut d'une salle.
 *
 * Un demi-mètre sous le plafond laisse passer les appareils et leurs câbles
 * sans coller l'accroche au plafond lui-même.
 */
export function defaultTrussHeight(room: Pick<Room, "height">): number {
  const height = finiteOr(room.height, 4);
  return Math.max(0, height - 0.5);
}

/**
 * Placement de départ d'un appareil, selon sa catégorie.
 *
 * Les appareils fixes commencent au sol côté public, les mobiles au pont à
 * l'arrière, un strobe sur le mur du fond. L'orientation vise déjà le centre de
 * la salle : à la création, l'appareil éclaire quelque chose au lieu de partir
 * droit dans le sol. L'utilisateur peut ensuite tout déplacer.
 */
export function defaultPlacement(
  category: FixtureCategory,
  room: Room,
  trussHeightM: number = defaultTrussHeight(room),
): FixturePlacement {
  const position = initialPosition(category, room, trussHeightM);
  const orientation = orientationTowards(
    position,
    aimTarget(room),
    DEFAULT_PAN_RANGE_DEG,
    DEFAULT_TILT_RANGE_DEG,
  );

  return {
    position,
    mount: defaultMount(category),
    orientation,
    invert: { pan: false, tilt: false },
  };
}

function defaultMount(category: FixtureCategory): FixtureMount {
  if (category === "lyre" || category === "wash-mobile" || category === "scanner") return "pont";
  if (category === "strobe") return "mur";
  return "sol";
}

function initialPosition(
  category: FixtureCategory,
  room: Room,
  trussHeightM: number,
): Point3 {
  const width = finiteOr(room.width, 10);
  const depth = finiteOr(room.depth, 8);
  const height = finiteOr(room.height, 4);

  switch (category) {
    case "lyre":
    case "wash-mobile":
    case "scanner":
      return {
        x: 0,
        y: clamp(trussHeightM, 0, height),
        z: -depth / 4,
      };
    case "strobe":
      return { x: 0, y: height / 2, z: -depth / 2 };
    case "barre":
      return { x: 0, y: 0, z: -depth / 4 };
    case "wash-fixe":
      return { x: -width / 4, y: 0, z: depth / 4 };
  }
}

/**
 * Ramène une position dans les murs et sous le plafond.
 *
 * La marge optionnelle garde la cible à distance des parois, du sol et du
 * plafond : une cible posée sur une arête disparaîtrait derrière le mur une
 * fois le faisceau incliné. Elle est bornée par la moitié de la pièce pour
 * qu'une marge plus grande que la salle ne rende jamais les bornes croisées.
 */
export function clampToRoom(position: Point3, room: Room, marginM = 0): Point3 {
  const margin = Math.max(0, finiteOr(marginM, 0));
  const halfWidth = Math.max(0, finiteOr(room.width, 10) / 2 - margin);
  const halfDepth = Math.max(0, finiteOr(room.depth, 8) / 2 - margin);
  const height = Math.max(0, finiteOr(room.height, 4));
  const floor = Math.min(margin, height);
  const ceiling = Math.max(floor, height - margin);

  return {
    x: clamp(finiteOr(position.x, 0), -halfWidth, halfWidth),
    y: clamp(finiteOr(position.y, 0), floor, ceiling),
    z: clamp(finiteOr(position.z, 0), -halfDepth, halfDepth),
  };
}

/**
 * Position accrochée à la grille et aux surfaces utiles.
 *
 * L'ordre compte : on borne d'abord dans la salle, puis on accroche aux parois
 * et au pont avant d'arrondir à la grille. Sans cet ordre, un appareil posé
 * contre un mur pourrait être ramené à un demi-mètre du mur par l'arrondi.
 */
export function snapPosition(
  position: Point3,
  room: Room,
  options: SnapOptions = {},
): Point3 {
  const clamped = clampToRoom(position, room);
  const grid = nonNegativeOr(options.gridStepM, GRID_STEP_M);
  const tolerance = Math.max(0, finiteOr(options.toleranceM, SNAP_TOLERANCE_M));
  const halfWidth = Math.max(0, finiteOr(room.width, 10) / 2);
  const halfDepth = Math.max(0, finiteOr(room.depth, 8) / 2);
  const height = Math.max(0, finiteOr(room.height, 4));
  const truss = options.trussHeightM;

  return {
    x: snapAxis(clamped.x, [-halfWidth, halfWidth], grid, tolerance),
    y: snapVertical(clamped.y, height, truss, grid, tolerance),
    z: snapAxis(clamped.z, [-halfDepth, halfDepth], grid, tolerance),
  };
}

function snapAxis(value: number, walls: readonly number[], grid: number, tolerance: number): number {
  for (const wall of walls) {
    if (Math.abs(value - wall) <= tolerance) return cleanZero(wall);
  }
  return cleanZero(roundToGrid(value, grid));
}

function snapVertical(
  value: number,
  height: number,
  truss: number | undefined,
  grid: number,
  tolerance: number,
): number {
  const surfaces = [0, height];
  if (truss !== undefined) surfaces.push(clamp(truss, 0, height));
  for (const surface of surfaces) {
    if (Math.abs(value - surface) <= tolerance) return cleanZero(surface);
  }
  return cleanZero(roundToGrid(value, grid));
}

/**
 * Orientation qui regarde `target` depuis `position`.
 *
 * Le zéro est placé sur la cible : le pan y trouve son origine, et le tilt y
 * est le milieu de sa plage signée (`±tiltRangeDeg/2`). Un appareil neuf vise
 * donc le centre de la salle au milieu de sa course de tilt, et peut monter
 * comme descendre sans buter sur la ligne de visée. Les amplitudes sont
 * conservées, avec les valeurs par défaut quand elles sont absentes ou
 * invalides.
 */
export function orientationTowards(
  position: Point3,
  target: Point3,
  panRangeDeg: number = DEFAULT_PAN_RANGE_DEG,
  tiltRangeDeg: number = DEFAULT_TILT_RANGE_DEG,
): FixturePlacement["orientation"] {
  const aim = aimAngles(position, target);

  return {
    panZeroDeg: roundAngle(aim.panDeg),
    tiltZeroDeg: roundAngle(aim.tiltDeg),
    panRangeDeg: positiveOr(panRangeDeg, DEFAULT_PAN_RANGE_DEG),
    tiltRangeDeg: positiveOr(tiltRangeDeg, DEFAULT_TILT_RANGE_DEG),
  };
}

/**
 * Nouvelle position après un déplacement horizontal, accrochée.
 *
 * Utilisé par le glisser dans le simulateur : seule la hauteur de l'appareil
 * est conservée, le plan de déplacement reste celui sur lequel il est posé.
 */
export function moveOnPlane(
  position: Point3,
  target: Point3,
  room: Room,
  options: SnapOptions = {},
): Point3 {
  return snapPosition({ x: target.x, y: position.y, z: target.z }, room, options);
}

function roundToGrid(value: number, grid: number): number {
  if (!(grid > 0)) return value;
  return Math.round(value / grid) * grid;
}

function roundAngle(degrees: number): number {
  const rounded = Math.round(degrees * 10) / 10;
  return cleanZero(rounded);
}

/** Évite `-0` : la valeur s'afficherait et se comparerait bizarrement. */
function cleanZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function positiveOr(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return value;
}

function nonNegativeOr(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) return fallback;
  return value;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
