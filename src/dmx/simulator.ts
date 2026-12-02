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
import type { ChannelSlot, Fixture, Patch, Room } from "../core/dmx/types";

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

export interface SimulatorView {
  /** Rotation autour de la scène, en degrés. */
  yawDeg: number;
  /** Inclinaison, en degrés. */
  pitchDeg: number;
  /** Distance de la caméra au centre de la salle, en mètres. */
  distance: number;
}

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

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface Camera {
  eye: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
}

/**
 * Projette un point 3D de la salle vers les coordonnées de la toile.
 *
 * Renvoie `null` derrière la caméra : sans ce garde-fou, un point proche du plan
 * focal partirait à l'infini et dessinerait un faisceau aberrant.
 */
export function projectPoint(
  point: Vec3,
  patch: Patch,
  view: SimulatorView,
  width: number,
  height: number,
): { x: number; y: number; depth: number } | null {
  const camera = cameraFor(patch.room, view);
  const relative = subtract(point, camera.eye);

  const depth = dot(relative, camera.forward);
  if (depth <= 0.1) return null;

  // La focale est exprimée en fraction de la demi-hauteur : un champ vertical
  // de 45° garde des pixels carrés quel que soit le rapport de la toile.
  const focal = 1 / Math.tan(degreesToRadians(45) / 2);
  const scale = (height / 2) * focal;

  return {
    x: width / 2 + (dot(relative, camera.right) / depth) * scale,
    y: height / 2 - (dot(relative, camera.up) / depth) * scale,
    depth,
  };
}

/** Dessine la salle, les appareils et leurs faisceaux. */
export function drawSimulator(
  ctx: CanvasRenderingContext2D,
  patch: Patch,
  universe: Uint8Array,
  view: SimulatorView,
  width: number,
  height: number,
): void {
  ctx.save();
  ctx.fillStyle = "#070709";
  ctx.fillRect(0, 0, width, height);

  drawRoomEdges(ctx, patch, view, width, height);

  // Les corps passent avant les faisceaux : sinon un cône additif posé sur un
  // appareil voisin effacerait son carré et l'on perdrait sa position.
  const bodies: { screen: { x: number; y: number }; fixture: Fixture }[] = [];
  for (const fixture of patch.fixtures) {
    // Un appareil sans dimmer ne peut rien émettre : on ne dessine même pas son
    // corps, pour qu'un patch incomplet reste lisible au lieu de mentir.
    if (findChannel(fixture, "dimmer") === undefined) continue;
    const screen = projectPoint(fixture.placement.position, patch, view, width, height);
    if (screen !== null) bodies.push({ screen, fixture });
  }

  for (const { screen } of bodies) {
    ctx.fillStyle = "#d8d8d8";
    ctx.fillRect(screen.x - BODY_SIZE / 2, screen.y - BODY_SIZE / 2, BODY_SIZE, BODY_SIZE);
  }

  for (const { fixture } of bodies) {
    drawBeam(ctx, patch, universe, view, width, height, fixture);
  }

  ctx.restore();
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
    const a = projectPoint(from, patch, view, width, height);
    const b = projectPoint(to, patch, view, width, height);
    if (a === null || b === null) continue;

    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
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
  const direction = beamDirection(fixture, patch.room, universe);
  const length = Math.min(MAX_BEAM_LENGTH, patch.room.depth);
  const end = {
    x: start.x + direction.x * length,
    y: start.y + direction.y * length,
    z: start.z + direction.z * length,
  };

  const apex = projectPoint(start, patch, view, width, height);
  const tip = projectPoint(end, patch, view, width, height);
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
 * inversion. Un appareil fixe, sans pan ni tilt, vise le centre de la salle pour
 * rester visible au lieu d'être projeté droit dans le sol.
 */
function beamDirection(fixture: Fixture, room: Room, universe: Uint8Array): Vec3 {
  const { orientation, invert } = fixture.placement;
  const defaultAim = aimAngles(fixture.placement.position, aimTarget(room));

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

/** Caméra orbitale : le centre de la salle est toujours au centre de la toile. */
function cameraFor(room: Room, view: SimulatorView): Camera {
  const target = { x: 0, y: room.height / 2, z: 0 };
  const yaw = degreesToRadians(view.yawDeg);
  const pitch = degreesToRadians(clamp(view.pitchDeg, -89, 89));
  const distance = Math.max(0.1, view.distance);

  const offset = {
    x: Math.sin(yaw) * Math.cos(pitch),
    y: Math.sin(pitch),
    z: Math.cos(yaw) * Math.cos(pitch),
  };
  const eye = {
    x: target.x + offset.x * distance,
    y: target.y + offset.y * distance,
    z: target.z + offset.z * distance,
  };

  const forward = normalize({
    x: target.x - eye.x,
    y: target.y - eye.y,
    z: target.z - eye.z,
  });
  // `right` se déduit du monde et non de l'écran : une caméra ne roule pas,
  // l'horizon reste horizontal quel que soit le yaw.
  const right = normalize(cross(forward, { x: 0, y: 1, z: 0 }));
  const up = cross(right, forward);

  return { eye, right, up, forward };
}

function subtract(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalize(vector: Vec3): Vec3 {
  const length = Math.hypot(vector.x, vector.y, vector.z);
  if (length === 0) return { x: 0, y: 0, z: 1 };
  return { x: vector.x / length, y: vector.y / length, z: vector.z / length };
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
