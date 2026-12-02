/**
 * Simulateur visuel des faisceaux DMX (issue #151).
 *
 * Sans matériel, il faut pouvoir vérifier qu'un patch bouge comme prévu. Le
 * simulateur relit le patch et le dernier univers envoyé, puis projette la
 * salle et les faisceaux dans une vue perspective. Il ne dépend ni du serveur
 * ni du spectacle : un univers vide donne une salle noire, jamais une erreur.
 *
 * Le repère est celui de l'epic #141 : `x` vers la droite, `y` vers le haut,
 * `z` vers le public, origine au sol au centre de la salle, tout en mètres.
 */

import { aimAngles, aimTarget } from "../core/dmx/aim";
import { hslToRgbw } from "../core/dmx/color";
import {
  projectPoint,
  type SceneView,
  type ScreenPoint,
  type Vec3,
} from "../core/dmx/scene";
import type { AimZone, ChannelSlot, Fixture, Patch, Room, ZoneCircle } from "../core/dmx/types";
import { zoneCenterPoint } from "../core/dmx/zone";

// La projection vient du cœur pur : le simulateur ne fait que dessiner. Le
// type est ré-exporté pour que les appelants n'aient qu'un seul import.
export type SimulatorView = SceneView;
export { projectPoint };

/** Taille CSS de la toile, indépendante de la densité de l'écran. */
export const SIMULATOR_WIDTH = 800;
export const SIMULATOR_HEIGHT = 450;

/**
 * Réglages de la vue, regroupés pour que le montage ne choisisse aucun nombre.
 *
 * 30° de yaw et 20° de pitch donnent une vue de trois quarts : on lit la
 * profondeur de la salle sans masquer les appareils du fond. 15 m cadrent la
 * salle par défaut (10 × 8 × 4) avec de la marge, même en 16/9.
 */
const VIEW_DEFAULTS = {
  yawDeg: 30,
  pitchDeg: 20,
  distance: 15,
} as const;

/** Inclinaison maximale : au-delà, la caméra se retourne et la salle devient illisible. */
export const PITCH_LIMIT_DEG = 85;
/** Distance minimale : plus près, la caméra entre dans la salle. */
export const MIN_DISTANCE_M = 4;
/** Distance maximale : plus loin, la salle tient dans un coin de la toile. */
export const MAX_DISTANCE_M = 80;

/** Un glissement de 300 px fait un demi-tour : vif, sans être nerveux. */
const ORBIT_DEG_PER_PX = 0.3;
/** Un cran de molette (100 px) change la distance d'environ 16 %. */
const ZOOM_PER_PX = 0.0015;

/** Au-delà, un faisceau traverse la salle et perd toute lisibilité. */
const MAX_BEAM_LENGTH = 12;
/** Demi-largeur du cône à son extrémité, en fraction de la petite dimension. */
const BEAM_SPREAD = 0.05;
/** Opacité maximale d'un faisceau à dimmer plein. */
const BEAM_ALPHA = 0.6;
/** Côté du carré qui représente le corps d'un appareil, en pixels CSS. */
const BODY_SIZE = 6;

/** Marge entre l'écran et le mur du fond : les deux arêtes ne se confondent pas. */
const SCREEN_WALL_MARGIN_M = 0.02;
/** Largeur de l'écran par rapport à la salle, avant de le faire tenir en hauteur. */
const SCREEN_WIDTH_RATIO = 0.6;
/** Part maximale de la hauteur de salle occupée par l'écran. */
const SCREEN_MAX_HEIGHT_RATIO = 0.7;
/** Format de projection : un écran 16/9, comme une toile de cinéma. */
const SCREEN_ASPECT_RATIO = 16 / 9;
/** Surface neutre quand aucun show n'est chargé : l'écran reste lisible. */
const SCREEN_SURFACE = "#101218";
const SCREEN_STROKE = "rgba(214, 232, 255, 0.28)";

/** Distance au centre d'une zone, en pixels, qui rend son marqueur attrapable. */
export const ZONE_HANDLE_RADIUS_PX = 16;
/** Segments d'un cercle au sol : assez pour rester rond, assez peu pour rester fluide. */
const ZONE_CIRCLE_SEGMENTS = 48;
/** Marqueur du centre d'une zone, en pixels CSS. */
const ZONE_MARKER_SIZE = 5;
/** Style du disque utile : clair, pour se lire sur le sol sombre. */
const AREA_STROKE = "rgba(214, 232, 255, 0.7)";
const AREA_FILL = "rgba(150, 190, 255, 0.08)";
/** Style du disque mort : rouge, pour ne jamais le confondre avec la zone utile. */
const DEAD_STROKE = "rgba(255, 82, 99, 0.8)";
const DEAD_FILL = "rgba(255, 60, 80, 0.12)";

/** Zone dont on déplace le centre à la souris. */
export type ZoneHandleKind = "area" | "dead";

export function createSimulatorView(): SimulatorView {
  return { ...VIEW_DEFAULTS };
}

/**
 * Orbite de la caméra autour de la salle, à partir d'un glissement en pixels.
 *
 * La scène suit le curseur : glisser vers la droite la fait tourner vers la
 * droite, glisser vers le bas la fait basculer vers le dessus. Le `yaw` est
 * donc décrémenté quand `dx` croît, tandis que le `pitch` croît avec `dy`,
 * comme dans les visionneuses 3D usuelles.
 *
 * Renvoie une nouvelle vue : l'appelant ne partage aucun état mutable avec
 * cette fonction, ce qui la rend testable sans toile ni navigateur.
 */
export function orbitView(view: SimulatorView, dxPx: number, dyPx: number): SimulatorView {
  return {
    yawDeg: wrapDegrees(view.yawDeg - dxPx * ORBIT_DEG_PER_PX),
    pitchDeg: clamp(view.pitchDeg + dyPx * ORBIT_DEG_PER_PX, -PITCH_LIMIT_DEG, PITCH_LIMIT_DEG),
    distance: view.distance,
  };
}

/**
 * Zoom de la caméra à partir d'un déplacement de molette en pixels.
 *
 * La molette avant (`deltaY` négatif) rapproche. Le facteur est exponentiel
 * pour que chaque cran change la distance dans la même proportion : près de la
 * salle on avance de quelques dizaines de centimètres, loin on avance de
 * plusieurs mètres, sans que le geste devienne incontrôlable.
 */
export function zoomView(view: SimulatorView, deltaY: number): SimulatorView {
  return {
    yawDeg: view.yawDeg,
    pitchDeg: view.pitchDeg,
    distance: clamp(
      view.distance * Math.exp(deltaY * ZOOM_PER_PX),
      MIN_DISTANCE_M,
      MAX_DISTANCE_M,
    ),
  };
}

/**
 * Vue par défaut, pour revenir à un cadrage connu après avoir tourné.
 *
 * Le paramètre n'est pas lu : il garde une signature uniforme avec `orbitView`
 * et `zoomView`, et rappelle que l'appelant remplace la vue courante par la
 * valeur renvoyée plutôt que de la modifier en place.
 */
export function resetView(_view: SimulatorView): SimulatorView {
  return createSimulatorView();
}

/**
 * Zone dont le centre est sous le curseur, ou `null`.
 *
 * Le marqueur se prend dans un rayon en pixels plutôt qu'en mètres : à cette
 * distance de la caméra, un rayon métrique serait soit minuscule soit énorme.
 * Deux zones dont les centres se superposent donnent la plus proche, et la zone
 * utile l'emporte à égalité : c'est elle qu'on déplace le plus souvent.
 */
export function zoneHandleAt(
  screenX: number,
  screenY: number,
  patch: Patch,
  view: SimulatorView,
  width: number,
  height: number,
): ZoneHandleKind | null {
  const centerOf = (circle: ZoneCircle): { x: number; y: number } | null => {
    const projected = projectPoint(
      { x: circle.center.x, y: 0, z: circle.center.z },
      patch.room,
      view,
      width,
      height,
    );
    return projected === null ? null : { x: projected.x, y: projected.y };
  };

  let best: { kind: ZoneHandleKind; distance: number } | null = null;
  const candidates: { kind: ZoneHandleKind; circle: ZoneCircle | null }[] = [
    { kind: "area", circle: patch.zone.area },
    { kind: "dead", circle: patch.zone.dead },
  ];

  for (const { kind, circle } of candidates) {
    if (circle === null) continue;
    const screen = centerOf(circle);
    if (screen === null) continue;
    const distance = Math.hypot(screen.x - screenX, screen.y - screenY);
    if (distance > ZONE_HANDLE_RADIUS_PX) continue;
    if (best === null || distance < best.distance) best = { kind, distance };
  }

  return best === null ? null : best.kind;
}

/**
 * Déplacement au sol correspondant à un glissement en pixels.
 *
 * Le sol se projette en perspective : un même geste ne couvre pas la même
 * distance partout. On mesure donc la projection de deux mètres au centre de la
 * zone, puis on inverse cette base locale pour retrouver le déplacement monde.
 * Renvoie `null` quand la base est dégénérée, par exemple vue rasante.
 */
export function groundDragDelta(
  center: { x: number; z: number },
  dxPx: number,
  dyPx: number,
  patch: Patch,
  view: SimulatorView,
  width: number,
  height: number,
): { x: number; z: number } | null {
  const origin = projectPoint({ x: center.x, y: 0, z: center.z }, patch.room, view, width, height);
  const alongX = projectPoint({ x: center.x + 1, y: 0, z: center.z }, patch.room, view, width, height);
  const alongZ = projectPoint({ x: center.x, y: 0, z: center.z + 1 }, patch.room, view, width, height);
  if (origin === null || alongX === null || alongZ === null) return null;

  const ax = alongX.x - origin.x;
  const ay = alongX.y - origin.y;
  const bx = alongZ.x - origin.x;
  const by = alongZ.y - origin.y;
  const determinant = ax * by - bx * ay;
  if (Math.abs(determinant) < 1e-6) return null;

  return {
    x: (dxPx * by - bx * dyPx) / determinant,
    z: (ax * dyPx - dxPx * ay) / determinant,
  };
}

/**
 * Nouvelle zone dont le centre choisi a bougé, sans sortir de la salle.
 *
 * Le rayon ne change pas : un disque qui déborderait de la salle serait refusé
 * par la validation, et la zone cesserait d'être enregistrée en cours de geste.
 * Le centre est donc borné pour que le disque reste entier.
 */
export function moveZoneCenter(
  zone: AimZone,
  kind: ZoneHandleKind,
  dx: number,
  dz: number,
  room: Room,
): AimZone {
  if (kind === "dead") {
    if (zone.dead === null) return zone;
    return { ...zone, dead: movedCircle(zone.dead, dx, dz, room) };
  }
  return { ...zone, area: movedCircle(zone.area, dx, dz, room) };
}

function movedCircle(circle: ZoneCircle, dx: number, dz: number, room: Room): ZoneCircle {
  // Une zone plus large que la salle ne peut pas tenir : la borne tombe alors
  // sur zéro plutôt que sur une valeur négative.
  const maxX = Math.max(0, room.width / 2 - circle.radius);
  const maxZ = Math.max(0, room.depth / 2 - circle.radius);
  return {
    center: {
      x: clamp(circle.center.x + dx, -maxX, maxX),
      z: clamp(circle.center.z + dz, -maxZ, maxZ),
    },
    radius: circle.radius,
  };
}

/**
 * Écran de projection dans la salle (issue #161).
 *
 * Il n'appartient pas au patch : sa place se déduit de la salle pour rester
 * juste quand les dimensions changent. Le centre et l'orientation suffisent à
 * le placer, sa largeur et sa hauteur sont exprimées en mètres.
 */
export interface ProjectionScreen {
  center: Vec3;
  width: number;
  height: number;
  /** Rotation autour de la verticale. 0 : l'écran regarde le public (+z). */
  yawDeg: number;
}

/** Quatre coins de l'écran dans la salle, dans l'ordre du tour. */
export interface ScreenCorners {
  topLeft: Vec3;
  topRight: Vec3;
  bottomRight: Vec3;
  bottomLeft: Vec3;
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
export function projectionScreen(room: Room): ProjectionScreen {
  const maxHeight = room.height * SCREEN_MAX_HEIGHT_RATIO;
  const width = Math.min(room.width * SCREEN_WIDTH_RATIO, maxHeight * SCREEN_ASPECT_RATIO);
  const height = width / SCREEN_ASPECT_RATIO;

  return {
    center: { x: 0, y: room.height / 2, z: -room.depth / 2 + SCREEN_WALL_MARGIN_M },
    width,
    height,
    yawDeg: 0,
  };
}

/** Coins de l'écran dans la salle, en appliquant son orientation. */
export function screenCorners(screen: ProjectionScreen): ScreenCorners {
  const yaw = degreesToRadians(screen.yawDeg);
  // `right` parcourt la largeur, `up` la hauteur. À 0°, l'écran regarde +z et
  // sa gauche est bien -x pour la caméra placée devant lui.
  const right = { x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) };
  const halfWidth = screen.width / 2;
  const halfHeight = screen.height / 2;

  const corner = (side: number, vertical: number): Vec3 => ({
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
 * Dessine la salle, les appareils et leurs faisceaux.
 *
 * `selectedId` met un appareil en avant et trace sa ligne de visée : c'est le
 * repère qui permet de suivre ce que l'on déplace à la souris.
 * `screenSource` est la toile du show à plaquer sur l'écran ; sans elle, la
 * surface reste neutre et le simulateur continue de fonctionner.
 */
export function drawSimulator(
  ctx: CanvasRenderingContext2D,
  patch: Patch,
  universe: Uint8Array,
  view: SimulatorView,
  width: number,
  height: number,
  selectedId: string | null = null,
  screenSource: CanvasImageSource | null = null,
): void {
  ctx.save();
  ctx.fillStyle = "#070709";
  ctx.fillRect(0, 0, width, height);

  drawRoomEdges(ctx, patch, view, width, height);
  drawProjectionScreen(ctx, patch, view, width, height, screenSource);

  // Les zones passent avant les appareils et les faisceaux : elles indiquent le
  // sol, pas une lumière, et ne doivent jamais masquer un faisceau.
  drawZoneCircle(ctx, patch, view, width, height, patch.zone.area, AREA_STROKE, AREA_FILL);
  if (patch.zone.dead !== null) {
    drawZoneCircle(ctx, patch, view, width, height, patch.zone.dead, DEAD_STROKE, DEAD_FILL);
  }
  drawZoneMarker(ctx, patch, view, width, height, patch.zone.area.center, AREA_STROKE);
  if (patch.zone.dead !== null) {
    drawZoneMarker(ctx, patch, view, width, height, patch.zone.dead.center, DEAD_STROKE);
  }

  // Les corps passent avant les faisceaux : sinon un cône additif posé sur un
  // appareil voisin effacerait son carré et l'on perdrait sa position.
  const bodies: { screen: { x: number; y: number }; fixture: Fixture }[] = [];
  for (const fixture of patch.fixtures) {
    // Un appareil sans dimmer ne peut rien émettre : on ne dessine même pas son
    // corps, pour qu'un patch incomplet reste lisible au lieu de mentir.
    if (findChannel(fixture, "dimmer") === undefined) continue;
    const screen = projectPoint(fixture.placement.position, patch.room, view, width, height);
    if (screen !== null) bodies.push({ screen, fixture });
  }

  for (const { screen } of bodies) {
    ctx.fillStyle = "#d8d8d8";
    ctx.fillRect(screen.x - BODY_SIZE / 2, screen.y - BODY_SIZE / 2, BODY_SIZE, BODY_SIZE);
  }

  for (const { fixture } of bodies) {
    drawBeam(ctx, patch, universe, view, width, height, fixture);
  }

  if (selectedId !== null) drawSelection(ctx, patch, view, width, height, selectedId);

  ctx.restore();
}

/** Encadre l'appareil sélectionné et trace sa visée vers le centre. */
function drawSelection(
  ctx: CanvasRenderingContext2D,
  patch: Patch,
  view: SimulatorView,
  width: number,
  height: number,
  selectedId: string,
): void {
  const fixture = patch.fixtures.find((entry) => entry.id === selectedId);
  if (fixture === undefined) return;

  const body = projectPoint(fixture.placement.position, patch.room, view, width, height);
  if (body !== null) {
    // Un carré plus large, puis le corps redessiné par-dessus : le repère reste
    // lisible sans dépendre d'un cercle ni d'un trait pointillé.
    const size = BODY_SIZE + 8;
    ctx.fillStyle = "#6fc3ff";
    ctx.fillRect(body.x - size / 2, body.y - size / 2, size, size);
    ctx.fillStyle = "#d8d8d8";
    ctx.fillRect(body.x - BODY_SIZE / 2, body.y - BODY_SIZE / 2, BODY_SIZE, BODY_SIZE);
  }

  const target = projectPoint(aimTarget(patch.room), patch.room, view, width, height);
  if (body === null || target === null) return;

  ctx.strokeStyle = "rgba(111, 195, 255, 0.55)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(body.x, body.y);
  ctx.lineTo(target.x, target.y);
  ctx.stroke();
}

function drawRoomEdges(
  ctx: CanvasRenderingContext2D,
  patch: Patch,
  view: SimulatorView,
  width: number,
  height: number,
): void {
  // Les douze arêtes se déduisent de deux rectangles, sol et plafond, reliés
  // par quatre montants : aucune diagonale, la salle reste un pavé lisible.
  const room = patch.room;
  const halfWidth = room.width / 2;
  const halfDepth = room.depth / 2;
  const frontLeftLow = { x: -halfWidth, y: 0, z: halfDepth };
  const frontRightLow = { x: halfWidth, y: 0, z: halfDepth };
  const backRightLow = { x: halfWidth, y: 0, z: -halfDepth };
  const backLeftLow = { x: -halfWidth, y: 0, z: -halfDepth };
  const corners = [
    frontLeftLow,
    frontRightLow,
    backRightLow,
    backLeftLow,
    { x: frontLeftLow.x, y: room.height, z: frontLeftLow.z },
    { x: frontRightLow.x, y: room.height, z: frontRightLow.z },
    { x: backRightLow.x, y: room.height, z: backRightLow.z },
    { x: backLeftLow.x, y: room.height, z: backLeftLow.z },
  ];
  const edges: [number, number][] = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 4],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
  ];

  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  ctx.lineWidth = 1;
  for (const [start, end] of edges) {
    const from = corners[start];
    const to = corners[end];
    if (from === undefined || to === undefined) continue;
    const a = projectPoint(from, patch.room, view, width, height);
    const b = projectPoint(to, patch.room, view, width, height);
    if (a === null || b === null) continue;

    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
}

/**
 * Peint l'écran : surface neutre, puis image du show quand elle existe.
 *
 * Le contour passe après l'image pour que les bords de la toile restent nets
 * même quand le show est très sombre.
 */
function drawProjectionScreen(
  ctx: CanvasRenderingContext2D,
  patch: Patch,
  view: SimulatorView,
  width: number,
  height: number,
  source: CanvasImageSource | null,
): void {
  const quad = projectScreenQuad(
    projectionScreen(patch.room),
    patch.room,
    view,
    width,
    height,
  );
  if (quad === null) return;

  traceQuadPath(ctx, quad);
  ctx.fillStyle = SCREEN_SURFACE;
  ctx.fill();

  if (source !== null) drawQuadImage(ctx, source, quad);

  traceQuadPath(ctx, quad);
  ctx.strokeStyle = SCREEN_STROKE;
  ctx.lineWidth = 1;
  ctx.stroke();
}

function traceQuadPath(ctx: CanvasRenderingContext2D, quad: ScreenQuad): void {
  ctx.beginPath();
  ctx.moveTo(quad.topLeft.x, quad.topLeft.y);
  ctx.lineTo(quad.topRight.x, quad.topRight.y);
  ctx.lineTo(quad.bottomRight.x, quad.bottomRight.y);
  ctx.lineTo(quad.bottomLeft.x, quad.bottomLeft.y);
  ctx.closePath();
}

/**
 * Plaque l'image du show sur le quadrilatère projeté.
 *
 * Canvas 2D ne sait pas déformer une image en perspective : on découpe donc
 * l'écran en deux triangles et, pour chacun, on pose la transformation affine
 * qui envoie le triangle source sur le triangle projeté. Aucune capture
 * système, aucun WebGL : la toile du show est lue directement dans l'iframe.
 */
function drawQuadImage(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  quad: ScreenQuad,
): void {
  const size = imageSize(source);
  if (size.width <= 0 || size.height <= 0) return;

  drawTriangle(
    ctx,
    source,
    quad.topLeft,
    quad.topRight,
    quad.bottomLeft,
    { x: 0, y: 0 },
    { x: size.width, y: 0 },
    { x: 0, y: size.height },
  );
  drawTriangle(
    ctx,
    source,
    quad.topRight,
    quad.bottomRight,
    quad.bottomLeft,
    { x: size.width, y: 0 },
    { x: size.width, y: size.height },
    { x: 0, y: size.height },
  );
}

function drawTriangle(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  dest0: ScreenPoint,
  dest1: ScreenPoint,
  dest2: ScreenPoint,
  src0: ScreenPoint,
  src1: ScreenPoint,
  src2: ScreenPoint,
): void {
  const denominator =
    src0.x * (src1.y - src2.y) + src1.x * (src2.y - src0.y) + src2.x * (src0.y - src1.y);
  if (Math.abs(denominator) < 1e-9) return;

  const a = (dest0.x * (src1.y - src2.y) + dest1.x * (src2.y - src0.y) + dest2.x * (src0.y - src1.y)) / denominator;
  const c = (dest0.x * (src2.x - src1.x) + dest1.x * (src0.x - src2.x) + dest2.x * (src1.x - src0.x)) / denominator;
  const e =
    (dest0.x * (src1.x * src2.y - src2.x * src1.y) +
      dest1.x * (src2.x * src0.y - src0.x * src2.y) +
      dest2.x * (src0.x * src1.y - src1.x * src0.y)) /
    denominator;
  const b = (dest0.y * (src1.y - src2.y) + dest1.y * (src2.y - src0.y) + dest2.y * (src0.y - src1.y)) / denominator;
  const d = (dest0.y * (src2.x - src1.x) + dest1.y * (src0.x - src2.x) + dest2.y * (src1.x - src0.x)) / denominator;
  const f =
    (dest0.y * (src1.x * src2.y - src2.x * src1.y) +
      dest1.y * (src2.x * src0.y - src0.x * src2.y) +
      dest2.y * (src0.x * src1.y - src1.x * src0.y)) /
    denominator;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(dest0.x, dest0.y);
  ctx.lineTo(dest1.x, dest1.y);
  ctx.lineTo(dest2.x, dest2.y);
  ctx.closePath();
  ctx.clip();
  // La transformation se compose avec celle de la toile : le dessin reste en
  // coordonnées CSS, même sur un écran Retina.
  ctx.transform(a, b, c, d, e, f);
  ctx.drawImage(source, 0, 0);
  ctx.restore();
}

function imageSize(source: CanvasImageSource): { width: number; height: number } {
  const candidate = source as {
    width?: number;
    height?: number;
    videoWidth?: number;
    videoHeight?: number;
    naturalWidth?: number;
    naturalHeight?: number;
  };
  return {
    width: candidate.videoWidth ?? candidate.naturalWidth ?? candidate.width ?? 0,
    height: candidate.videoHeight ?? candidate.naturalHeight ?? candidate.height ?? 0,
  };
}

function drawZoneCircle(
  ctx: CanvasRenderingContext2D,
  patch: Patch,
  view: SimulatorView,
  width: number,
  height: number,
  circle: ZoneCircle,
  stroke: string,
  fill: string,
): void {
  const points: { x: number; y: number }[] = [];
  for (let index = 0; index < ZONE_CIRCLE_SEGMENTS; index += 1) {
    const angle = (2 * Math.PI * index) / ZONE_CIRCLE_SEGMENTS;
    const projected = projectPoint(
      {
        x: circle.center.x + circle.radius * Math.cos(angle),
        y: 0,
        z: circle.center.z + circle.radius * Math.sin(angle),
      },
      patch.room,
      view,
      width,
      height,
    );
    if (projected === null) return;
    points.push({ x: projected.x, y: projected.y });
  }

  ctx.beginPath();
  points.forEach((point, index) => {
    if (index === 0) ctx.moveTo(point.x, point.y);
    else ctx.lineTo(point.x, point.y);
  });
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/** Petit losange au centre d'une zone : le point qu'on attrape à la souris. */
function drawZoneMarker(
  ctx: CanvasRenderingContext2D,
  patch: Patch,
  view: SimulatorView,
  width: number,
  height: number,
  center: { x: number; z: number },
  color: string,
): void {
  const projected = projectPoint({ x: center.x, y: 0, z: center.z }, patch.room, view, width, height);
  if (projected === null) return;

  const half = ZONE_MARKER_SIZE;
  ctx.beginPath();
  ctx.moveTo(projected.x, projected.y - half);
  ctx.lineTo(projected.x + half, projected.y);
  ctx.lineTo(projected.x, projected.y + half);
  ctx.lineTo(projected.x - half, projected.y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function drawBeam(
  ctx: CanvasRenderingContext2D,
  patch: Patch,
  universe: Uint8Array,
  view: SimulatorView,
  width: number,
  height: number,
  fixture: Fixture,
): void {
  const dimmer = channelValue(universe, findChannel(fixture, "dimmer"));
  // Sans dimmer, l'appareil n'émet rien de représentable : le carré du corps
  // suffit, et un cône à opacité nulle ne ferait que salir la toile.
  if (dimmer === null || dimmer === 0) return;

  const start = fixture.placement.position;
  const direction = beamDirection(fixture, patch.zone, universe);
  const length = Math.min(MAX_BEAM_LENGTH, patch.room.depth);
  const end = {
    x: start.x + direction.x * length,
    y: start.y + direction.y * length,
    z: start.z + direction.z * length,
  };

  const apex = projectPoint(start, patch.room, view, width, height);
  const tip = projectPoint(end, patch.room, view, width, height);
  if (apex === null || tip === null) return;

  // La largeur du cône est calculée à l'écran : une projection du rayon réel
  // obligerait à simuler l'optique, hors du périmètre de l'issue.
  const deltaX = tip.x - apex.x;
  const deltaY = tip.y - apex.y;
  const screenLength = Math.hypot(deltaX, deltaY);
  if (screenLength < 1) return;

  const normalX = -deltaY / screenLength;
  const normalY = deltaX / screenLength;
  const spread = Math.min(width, height) * BEAM_SPREAD;
  const color = fixtureColor(fixture, universe);

  ctx.globalCompositeOperation = "lighter";
  ctx.globalAlpha = (dimmer / 255) * BEAM_ALPHA;
  ctx.fillStyle = `rgb(${color.r}, ${color.g}, ${color.b})`;
  ctx.beginPath();
  ctx.moveTo(apex.x, apex.y);
  ctx.lineTo(tip.x + normalX * spread, tip.y + normalY * spread);
  ctx.lineTo(tip.x - normalX * spread, tip.y - normalY * spread);
  ctx.closePath();
  ctx.fill();

  // L'état est rendu au dessin suivant : une seule toile partagée, et la
  // prochaine frame repart d'un composite normal.
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
}

/**
 * Direction du faisceau, lue dans l'univers et non dans le patch.
 *
 * `degreesToDmx` est inversé canal par canal : zéro mécanique, amplitude, puis
 * inversion. Un appareil fixe, sans pan ni tilt, vise le centre de la zone
 * utile pour rester visible au lieu d'être projeté droit dans le sol.
 */
function beamDirection(fixture: Fixture, zone: AimZone, universe: Uint8Array): Vec3 {
  const { orientation, invert } = fixture.placement;
  const defaultAim = aimAngles(fixture.placement.position, zoneCenterPoint(zone));

  const panValue = channelValue(universe, findChannel(fixture, "pan"));
  const tiltValue = channelValue(universe, findChannel(fixture, "tilt"));

  const panDeg =
    panValue === null
      ? defaultAim.panDeg
      : angleFromDmx(panValue, orientation.panZeroDeg, orientation.panRangeDeg, invert.pan);
  const tiltDeg =
    tiltValue === null
      ? defaultAim.tiltDeg
      : angleFromDmx(tiltValue, orientation.tiltZeroDeg, orientation.tiltRangeDeg, invert.tilt);

  // Pan 0° vers +z, positif vers +x ; tilt 0° horizontal, positif vers le haut.
  const pan = degreesToRadians(panDeg);
  const tilt = degreesToRadians(tiltDeg);
  const horizontal = Math.cos(tilt);

  return {
    x: horizontal * Math.sin(pan),
    y: Math.sin(tilt),
    z: horizontal * Math.cos(pan),
  };
}

function angleFromDmx(value: number, zeroDeg: number, rangeDeg: number, invert: boolean): number {
  const ratio = invert ? 1 - value / 255 : value / 255;
  return zeroDeg + ratio * rangeDeg;
}

/** Couleur du faisceau : mélange RVB additif, sinon cran de roue, sinon blanc. */
function fixtureColor(fixture: Fixture, universe: Uint8Array): { r: number; g: number; b: number } {
  const rouge = channelValue(universe, findChannel(fixture, "rouge"));
  const vert = channelValue(universe, findChannel(fixture, "vert"));
  const bleu = channelValue(universe, findChannel(fixture, "bleu"));
  const blanc = channelValue(universe, findChannel(fixture, "blanc"));

  if (rouge !== null || vert !== null || bleu !== null || blanc !== null) {
    // Le directeur retire la part blanche des composantes RVB : on la remet
    // pour retrouver la couleur perçue par le public, sinon tout paraît trop vif.
    const white = blanc ?? 0;
    return {
      r: clampByte((rouge ?? 0) + white),
      g: clampByte((vert ?? 0) + white),
      b: clampByte((bleu ?? 0) + white),
    };
  }

  const wheelValue = channelValue(universe, findChannel(fixture, "couleur"));
  const wheel = fixture.colorWheel;
  if (wheelValue !== null && wheel !== undefined && wheel.length > 0) {
    const stop = nearestStop(wheel, wheelValue);
    const rgbw = hslToRgbw(stop.hue, 1, 0.5);
    return { r: rgbw.r, g: rgbw.g, b: rgbw.b };
  }

  return { r: 255, g: 255, b: 255 };
}

/** Cran de roue le plus proche de la valeur lue, égalité tranchée par le slot. */
function nearestStop(
  stops: readonly { slot: number; hue: number }[],
  value: number,
): { slot: number; hue: number } {
  let best = stops[0];
  if (best === undefined) return { slot: 0, hue: 0 };

  for (const stop of stops) {
    const distance = Math.abs(stop.slot - value);
    const bestDistance = Math.abs(best.slot - value);
    if (distance < bestDistance || (distance === bestDistance && stop.slot < best.slot)) {
      best = stop;
    }
  }
  return best;
}

function findChannel(fixture: Fixture, fn: ChannelSlot["fn"]): ChannelSlot | undefined {
  return fixture.channels.find((channel) => channel.fn === fn);
}

/** Valeur brute d'un canal, ou `null` si l'appareil n'en a pas. */
function channelValue(universe: Uint8Array, slot: ChannelSlot | undefined): number | null {
  if (slot === undefined) return null;
  return universe[slot.address - 1] ?? 0;
}

function degreesToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Ramène un angle dans `[-180, 180]`.
 *
 * Sans cela, un long glissement accumulerait des milliers de degrés : la
 * projection resterait juste, mais la valeur affichée et comparée en test
 * deviendrait inutilement grande.
 */
function wrapDegrees(degrees: number): number {
  const turn = 360;
  return ((((degrees + 180) % turn) + turn) % turn) - 180;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampByte(value: number): number {
  return clamp(Math.round(value), 0, 255);
}
