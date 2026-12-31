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

import { aimTarget, dmxToDegrees, dmxToDegrees16 } from "../core/dmx/aim";
import { allAimPoints } from "../core/dmx/points";
import {
  beamGeometry,
  beamIntensity,
  channelValue,
  goboPattern,
  strobeGate,
  type BeamGeometry,
  type UniverseBlend,
} from "../core/dmx/beam";
import { hslToRgbw } from "../core/dmx/color";
import {
  projectPoint,
  type SceneView,
  type ScreenPoint,
} from "../core/dmx/scene";
import { projectScreenQuad, type ScreenQuad } from "../core/dmx/screen";
import type { AimZone, Fixture, Patch, Room, ZoneCircle } from "../core/dmx/types";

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

/**
 * Opacité maximale d'un faisceau à dimmer plein.
 *
 * Le faisceau se peint en trois couches additives (nappe, corps, cœur), soit
 * environ 2,3 fois cette valeur. Au-delà de 0,4, un seul appareil atteint déjà
 * l'opacité totale et paraît blanc avant même de croiser un autre faisceau :
 * on garde donc de la marge pour que les croisements restent teintés.
 */
const BEAM_ALPHA = 0.38;
/** Part du rayon occupée par le cœur brillant du cône. */
const BEAM_CORE_RATIO = 0.38;
/** Part de l'opacité du faisceau déposée sur la paroi d'impact. */
const IMPACT_ALPHA = 0.7;
/** Côté du carré qui représente le corps d'un appareil, en pixels CSS. */
const BODY_SIZE = 6;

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

/** Options de rendu : tout ce qui ne vient pas du patch ni de l'univers. */
export interface SimulatorOptions {
  /** Appareil mis en avant et relié à son point de visée. */
  selectedId?: string | null;
  /** Affiche les points de visée du patch dans la salle. */
  showPoints?: boolean;
  /** Toile du show à plaquer sur l'écran, ou `null`. */
  screenSource?: CanvasImageSource | null;
  /** Rendu volumétrique hors écran, composé en additif sous les appareils. */
  volumeSource?: CanvasImageSource | null;
  /** Horloge du rendu, en millisecondes : elle anime le strobe matériel. */
  nowMs?: number;
  /** Trames précédente et courante, pour interpoler les axes mécaniques. */
  blend?: UniverseBlend | null;
}

/**
 * Dessine la salle, les appareils et leurs faisceaux.
 *
 * `selectedId` met un appareil en avant et trace sa ligne de visée : c'est le
 * repère qui permet de suivre ce que l'on déplace à la souris.
 * `screenSource` est la toile du show à plaquer sur l'écran ; sans elle, la
 * surface reste neutre et le simulateur continue de fonctionner.
 * `blend` interpole les axes entre deux trames DMX : sans lui, un mouvement
 * continu avance par sauts à la cadence du transport.
 */
export function drawSimulator(
  ctx: CanvasRenderingContext2D,
  patch: Patch,
  universe: Uint8Array,
  view: SimulatorView,
  width: number,
  height: number,
  options: SimulatorOptions = {},
): void {
  const screenSource = options.screenSource ?? null;
  const nowSec = (options.nowMs ?? 0) / 1000;
  const blend = options.blend ?? undefined;

  ctx.save();
  ctx.fillStyle = "#070709";
  ctx.fillRect(0, 0, width, height);

  drawRoomEdges(ctx, patch, view, width, height);
  if (patch.screenEnabled !== false) {
    drawProjectionScreen(ctx, patch, view, width, height, screenSource);
  }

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
  if (options.showPoints === true) {
    drawAimPointMarkers(ctx, patch, view, width, height);
  }

  // Le volume WebGL apporte l'épaisseur et les croisements ; le rendu 2D ne
  // garde alors que les corps, la salle et les zones. Sans lui, les faisceaux
  // sont peints ici, en polygones projetés.
  const volumeSource = options.volumeSource ?? null;
  if (volumeSource !== null) {
    ctx.globalCompositeOperation = "lighter";
    ctx.drawImage(volumeSource, 0, 0, width, height);
    ctx.globalCompositeOperation = "source-over";
  }

  // Le tri se fait sur la profondeur projetée : les appareils du fond passent
  // d'abord, ceux du premier plan se posent dessus. Sans cela, un cône additif
  // effacerait le corps d'un appareil plus proche.
  const bodies: { screen: ScreenPoint; fixture: Fixture; depth: number }[] = [];
  for (const fixture of patch.fixtures) {
    // Un appareil sans aucun canal lumineux ne peut rien émettre : on ne
    // dessine même pas son corps, pour qu'un patch incomplet reste lisible au
    // lieu de mentir. Un PAR RGBW sans master dimmer, lui, émet par sa couleur.
    if (beamIntensity(fixture, universe) === null) continue;
    const screen = projectPoint(fixture.placement.position, patch.room, view, width, height);
    if (screen !== null) bodies.push({ screen, fixture, depth: screen.depth });
  }
  bodies.sort((a, b) => b.depth - a.depth);

  if (volumeSource === null) {
    for (const { fixture } of bodies) {
      drawBeam(ctx, patch, universe, view, width, height, fixture, nowSec, blend);
    }
  } else {
    // Un gobo découpe une forme que la shader volumétrique ne sait pas
    // dessiner : ces appareils restent en 2D, avec leur motif.
    for (const { fixture } of bodies) {
      if (goboPattern(fixture, universe) === null) continue;
      drawBeam(ctx, patch, universe, view, width, height, fixture, nowSec, blend);
    }
  }

  for (const { screen } of bodies) {
    ctx.fillStyle = "#d8d8d8";
    ctx.fillRect(screen.x - BODY_SIZE / 2, screen.y - BODY_SIZE / 2, BODY_SIZE, BODY_SIZE);
  }

  if (options.selectedId !== undefined && options.selectedId !== null) {
    drawSelection(ctx, patch, view, width, height, options.selectedId);
  }
  drawOrientationLabels(ctx, patch, view, width, height);
  drawMiniMap(ctx, patch, universe, width, height, options.showPoints === true);

  ctx.restore();
}

/** Repère les murs avant (public) et arrière (fond) dans la vue 3D. */
function drawOrientationLabels(
  ctx: CanvasRenderingContext2D,
  patch: Patch,
  view: SimulatorView,
  width: number,
  height: number,
): void {
  const room = patch.room;
  const front = projectPoint({ x: 0, y: 0.22, z: room.depth / 2 - 0.05 }, room, view, width, height);
  const back = projectPoint({ x: 0, y: 0.22, z: -room.depth / 2 + 0.05 }, room, view, width, height);
  if (typeof ctx.fillText !== "function") return;
  ctx.save();
  ctx.font = "bold 12px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (front !== null) {
    ctx.fillStyle = "rgba(126, 224, 160, 0.9)";
    ctx.fillText("DEVANT · PUBLIC (+Z)", front.x, front.y + 10);
  }
  if (back !== null) {
    ctx.fillStyle = "rgba(111, 195, 255, 0.9)";
    ctx.fillText("FOND · DERRIÈRE (-Z)", back.x, back.y + 10);
  }
  ctx.restore();
}

/**
 * Mini plan de la salle vu de dessus, avec le devant en bas et le fond en haut.
 *
 * La vue perspective ne dit pas quel mur est le public : ce plan fixe le repère
 * (x vers la droite, +z vers le bas) et montre la direction de chaque tête.
 */
function drawMiniMap(
  ctx: CanvasRenderingContext2D,
  patch: Patch,
  universe: Uint8Array,
  width: number,
  height: number,
  showPoints: boolean,
): void {
  const mapWidth = 202;
  const mapHeight = 180;
  const left = width - mapWidth - 12;
  const top = height - mapHeight - 12;
  const room = patch.room;

  ctx.save();
  ctx.fillStyle = "rgba(8, 10, 14, 0.84)";
  ctx.fillRect(left, top, mapWidth, mapHeight);
  ctx.strokeStyle = "rgba(214, 232, 255, 0.35)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(left, top);
  ctx.lineTo(left + mapWidth, top);
  ctx.lineTo(left + mapWidth, top + mapHeight);
  ctx.lineTo(left, top + mapHeight);
  ctx.closePath();
  ctx.stroke();

  const canText = typeof ctx.fillText === "function";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "bold 10px sans-serif";
  ctx.fillStyle = "rgba(214, 232, 255, 0.85)";
  if (canText) ctx.fillText("PLAN · VUE DE DESSUS", left + mapWidth / 2, top + 11);

  const padX = 12;
  const roomTop = top + 34;
  const roomBottom = top + mapHeight - 34;
  const scale = Math.min(
    (mapWidth - padX * 2) / Math.max(0.1, room.width),
    (roomBottom - roomTop) / Math.max(0.1, room.depth),
  );
  const cx = left + mapWidth / 2;
  const cy = (roomTop + roomBottom) / 2;
  const mapX = (x: number): number => cx + x * scale;
  const mapY = (z: number): number => cy + z * scale;
  const halfW = room.width / 2;
  const halfD = room.depth / 2;

  ctx.fillStyle = "rgba(111, 195, 255, 0.75)";
  ctx.font = "9px sans-serif";
  if (canText) ctx.fillText("FOND · DERRIÈRE", cx, top + 23);
  ctx.fillStyle = "rgba(126, 224, 160, 0.95)";
  if (canText) ctx.fillText("PUBLIC · DEVANT", cx, top + mapHeight - 10);

  ctx.strokeStyle = "rgba(214, 232, 255, 0.55)";
  ctx.beginPath();
  ctx.moveTo(mapX(-halfW), mapY(-halfD));
  ctx.lineTo(mapX(halfW), mapY(-halfD));
  ctx.lineTo(mapX(halfW), mapY(halfD));
  ctx.lineTo(mapX(-halfW), mapY(halfD));
  ctx.closePath();
  ctx.stroke();

  if (showPoints) {
    const colors: Record<string, string> = {
      zone: "#f6c453",
      ecran: "#6fc3ff",
      mur: "#d9a3ff",
      plafond: "#ff9f6b",
      custom: "#ffffff",
    };
    for (const point of allAimPoints(patch)) {
      ctx.fillStyle = colors[point.kind] ?? "#ffffff";
      ctx.beginPath();
      ctx.arc(mapX(point.position.x), mapY(point.position.z), 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  for (const fixture of patch.fixtures) {
    const x = mapX(fixture.placement.position.x);
    const y = mapY(fixture.placement.position.z);
    const azimuth = fixtureAzimuth(fixture, universe);
    if (azimuth !== null) {
      const dirX = Math.sin(azimuth);
      const dirZ = Math.cos(azimuth);
      const fx = fixture.placement.position.x;
      const fz = fixture.placement.position.z;
      const bounds: number[] = [];
      if (dirX > 1e-6) bounds.push((halfW - fx) / dirX);
      if (dirX < -1e-6) bounds.push((-halfW - fx) / dirX);
      if (dirZ > 1e-6) bounds.push((halfD - fz) / dirZ);
      if (dirZ < -1e-6) bounds.push((-halfD - fz) / dirZ);
      const toWall = Math.min(...bounds.map((value) => Math.max(0, value)));
      const meters = Math.min(1.2, Math.max(0, toWall));
      const lengthPx = meters * scale;
      ctx.strokeStyle =
        toWall < 1.2 ? "rgba(255, 150, 110, 0.95)" : "rgba(255, 255, 255, 0.75)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + dirX * lengthPx, y + dirZ * lengthPx);
      ctx.stroke();
    }
    ctx.fillStyle = "#e8eef7";
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** Azimut pan courant d'un appareil depuis sa valeur DMX, ou `null`. */
function fixtureAzimuth(fixture: Fixture, universe: Uint8Array): number | null {
  const pan = fixture.channels.find((channel) => channel.fn === "pan");
  if (pan === undefined) return null;
  const fine = fixture.channels.find((channel) => channel.fn === "pan-fin");
  const orientation = fixture.placement.orientation;
  const coarse = universe[pan.address - 1] ?? 0;
  const deg =
    fine === undefined
      ? dmxToDegrees(
          coarse,
          orientation.panZeroDeg,
          orientation.panRangeDeg,
          fixture.placement.invert.pan,
        )
      : dmxToDegrees16(
          coarse,
          universe[fine.address - 1] ?? 0,
          orientation.panZeroDeg,
          orientation.panRangeDeg,
          fixture.placement.invert.pan,
        );
  return (deg * Math.PI) / 180;
}

/** Marque les points de visée du patch dans la salle. */
function drawAimPointMarkers(
  ctx: CanvasRenderingContext2D,
  patch: Patch,
  view: SimulatorView,
  width: number,
  height: number,
): void {
  const colors: Record<string, string> = {
    zone: "#f6c453",
    ecran: "#6fc3ff",
    mur: "#d9a3ff",
    plafond: "#ff9f6b",
    custom: "#ffffff",
  };
  for (const point of allAimPoints(patch)) {
    const projected = projectPoint(point.position, patch.room, view, width, height);
    if (projected === null) continue;
    ctx.fillStyle = colors[point.kind] ?? "#ffffff";
    ctx.beginPath();
    ctx.arc(projected.x, projected.y, point.kind === "custom" ? 4 : 2.5, 0, Math.PI * 2);
    ctx.fill();
    if (point.kind === "custom") {
      ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
      ctx.font = "11px sans-serif";
      ctx.fillText(point.name, projected.x + 6, projected.y - 4);
    }
  }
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
  const quad = projectScreenQuad(patch.screen, patch.room, view, width, height);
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
  nowSec: number,
  blend: UniverseBlend | undefined,
): void {
  const intensity = beamIntensity(fixture, universe);
  // Sans canal lumineux, l'appareil n'émet rien de représentable : le carré du
  // corps suffit, et un cône à opacité nulle ne ferait que salir la toile.
  if (intensity === null || intensity === 0) return;

  // Le shutter matériel découpe le niveau : à 40 Hz de rendu, un strobe à 14 Hz
  // n'est lisible que si l'on calcule sa phase au lieu de moyenne le canal.
  const gate = strobeGate(fixture, universe, nowSec);
  if (gate <= 0) return;

  const geometry = beamGeometry(fixture, patch, universe, blend);
  if (geometry === null) return;

  const apex = projectPoint(geometry.origin, patch.room, view, width, height);
  const impact = projectPoint(geometry.impact, patch.room, view, width, height);
  if (apex === null || impact === null) return;

  const rim = projectRim(geometry, patch.room, view, width, height);
  if (rim === null) return;

  const color = fixtureColor(fixture, universe);
  // La couleur porte déjà le niveau quand l'appareil n'a pas de master dimmer :
  // l'intensité ne doit pas la réduire une seconde fois.
  const level = intensity * gate;
  const alpha = level * BEAM_ALPHA;
  const gobo = goboPattern(fixture, universe);

  ctx.globalCompositeOperation = "lighter";

  // Trois couches additives se composent comme un vrai volume : une nappe
  // large très faible, le corps du cône, puis un cœur étroit plus brillant.
  // Un seul aplat triangulaire donnait un faisceau plat, sans épaisseur.
  fillCone(ctx, apex, rim, color, alpha * 0.45);
  fillCone(ctx, apex, rim, color, alpha);

  const core = projectCoreRim(geometry, patch.room, view, width, height);
  if (core !== null) fillCone(ctx, apex, core, color, alpha * BEAM_ALPHA * 1.4);

  const radius = impactRadius(impact, rim);
  if (gobo === null) {
    paintImpact(ctx, impact, radius, color, alpha * IMPACT_ALPHA);
  } else {
    // Un gobo découpe la lumière : le disque plein baisse et des taches
    // prennent sa place. Le motif dépend du cran, pas d'un aléa, pour que
    // deux images au même instant restent identiques.
    paintImpact(ctx, impact, radius, color, alpha * IMPACT_ALPHA * 0.22);
    paintGobo(ctx, impact, radius, color, alpha * IMPACT_ALPHA, gobo.index);
  }

  // L'état est rendu au dessin suivant : une seule toile partagée, et la
  // prochaine frame repart d'un composite normal.
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
}

/** Projette le bord du cône, ou `null` si un point passe derrière la caméra. */
function projectRim(
  geometry: BeamGeometry,
  room: Room,
  view: SimulatorView,
  width: number,
  height: number,
): ScreenPoint[] | null {
  const points: ScreenPoint[] = [];
  for (const point of geometry.rim) {
    const projected = projectPoint(point, room, view, width, height);
    if (projected === null) return null;
    points.push(projected);
  }
  return points;
}

/** Bord du cœur du faisceau : le même cône, resserré vers l'impact. */
function projectCoreRim(
  geometry: BeamGeometry,
  room: Room,
  view: SimulatorView,
  width: number,
  height: number,
): ScreenPoint[] | null {
  const points: ScreenPoint[] = [];
  for (const point of geometry.rim) {
    const narrowed = {
      x: geometry.impact.x + (point.x - geometry.impact.x) * BEAM_CORE_RATIO,
      y: geometry.impact.y + (point.y - geometry.impact.y) * BEAM_CORE_RATIO,
      z: geometry.impact.z + (point.z - geometry.impact.z) * BEAM_CORE_RATIO,
    };
    const projected = projectPoint(narrowed, room, view, width, height);
    if (projected === null) return null;
    points.push(projected);
  }
  return points;
}

/**
 * Remplit le cône avec un dégradé le long de l'axe.
 *
 * La lumière perd de l'intensité en s'éloignant de la lentille : le dégradé
 * porte cette décroissance, que l'alpha global seul ne savait pas rendre.
 */
function fillCone(
  ctx: CanvasRenderingContext2D,
  apex: ScreenPoint,
  rim: ScreenPoint[],
  color: Rgb,
  alpha: number,
): void {
  const gradient = ctx.createLinearGradient(apex.x, apex.y, centroid(rim).x, centroid(rim).y);
  gradient.addColorStop(0, rgba(color, alpha));
  gradient.addColorStop(0.55, rgba(color, alpha * 0.32));
  gradient.addColorStop(1, rgba(color, 0));

  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.moveTo(apex.x, apex.y);
  for (const point of rim) ctx.lineTo(point.x, point.y);
  ctx.closePath();
  ctx.fill();
}

/** Tache d'impact sur la paroi, en dégradé radial. */
function paintImpact(
  ctx: CanvasRenderingContext2D,
  center: ScreenPoint,
  radius: number,
  color: Rgb,
  alpha: number,
): void {
  const gradient = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, radius);
  gradient.addColorStop(0, rgba(color, alpha));
  gradient.addColorStop(0.5, rgba(color, alpha * 0.45));
  gradient.addColorStop(1, rgba(color, 0));

  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Motif de gobo : quelques taches réparties dans le disque d'impact.
 *
 * Le rendu ne connaît pas le catalogue du constructeur ; il montre seulement
 * qu'un gobo découpe le faisceau, avec un nombre et un décalage stables pour un
 * cran donné.
 */
function paintGobo(
  ctx: CanvasRenderingContext2D,
  center: ScreenPoint,
  radius: number,
  color: Rgb,
  alpha: number,
  index: number,
): void {
  const spots = 3 + (index % 4);
  const offset = (index % 7) * 0.7;
  const spotRadius = Math.max(2, radius * 0.16);
  const ring = radius * 0.55;

  // Le centre reste allumé : un gobo troué laisse passer un point plein.
  paintImpact(ctx, center, spotRadius * 1.6, color, alpha * 0.8);

  for (let spot = 0; spot < spots; spot += 1) {
    const angle = (2 * Math.PI * spot) / spots + offset;
    paintImpact(
      ctx,
      { x: center.x + Math.cos(angle) * ring, y: center.y + Math.sin(angle) * ring },
      spotRadius,
      color,
      alpha * 0.75,
    );
  }
}

/** Rayon écran du disque d'impact, déduit du bord projeté. */
function impactRadius(center: ScreenPoint, rim: ScreenPoint[]): number {
  let radius = 0;
  for (const point of rim) {
    radius = Math.max(radius, Math.hypot(point.x - center.x, point.y - center.y));
  }
  return Math.max(2, radius);
}

function centroid(points: ScreenPoint[]): ScreenPoint {
  let x = 0;
  let y = 0;
  for (const point of points) {
    x += point.x;
    y += point.y;
  }
  return { x: x / points.length, y: y / points.length };
}

/** Couleur perçue d'un faisceau, chaque composante de 0 à 255. */
interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** Couleur du faisceau : mélange RVB additif, sinon cran de roue, sinon blanc. */
function fixtureColor(fixture: Fixture, universe: Uint8Array): Rgb {
  const rouge = channelValue(universe, fixture, "rouge");
  const vert = channelValue(universe, fixture, "vert");
  const bleu = channelValue(universe, fixture, "bleu");
  const blanc = channelValue(universe, fixture, "blanc");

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

  const wheelValue = channelValue(universe, fixture, "couleur");
  const wheel = fixture.colorWheel;
  if (wheelValue !== null && wheel !== undefined && wheel.length > 0) {
    const stop = nearestStop(wheel, wheelValue);
    // Un cran sans saturation est un filtre blanc : il laisse passer toute la
    // lumière du faisceau, contrairement à un gris moyen.
    const saturation = stop.saturation ?? 1;
    const rgbw = hslToRgbw(stop.hue, saturation, saturation === 0 ? 1 : 0.5);
    // Un filtre blanc ressort dans la composante W du mélange : le faisceau
    // perçu additionne le blanc aux trois composantes colorées.
    return {
      r: clampByte(rgbw.r + rgbw.w),
      g: clampByte(rgbw.g + rgbw.w),
      b: clampByte(rgbw.b + rgbw.w),
    };
  }

  return { r: 255, g: 255, b: 255 };
}

/** Cran de roue le plus proche de la valeur lue, égalité tranchée par le slot. */
function nearestStop(
  stops: readonly { slot: number; hue: number; saturation?: number }[],
  value: number,
): { slot: number; hue: number; saturation?: number } {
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

/** Chaîne `rgba()` à partir d'une couleur et d'une opacité. */
function rgba(color: Rgb, alpha: number): string {
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${clamp(alpha, 0, 1)})`;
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
