/**
 * Géométrie d'un faisceau DMX, sans toile ni DOM.
 *
 * Le simulateur doit montrer ce que le câble envoie : une ouverture réelle
 * pilotée par le zoom, un axe 16 bits quand l'appareil expose un canal fin, un
 * strobe matériel qui clignote à sa fréquence, et un faisceau qui s'arrête sur
 * la première paroi de la salle au lieu de la traverser.
 *
 * Toutes les fonctions sont pures : le rendu ne fait que projeter les points
 * calculés ici, et les tests peuvent vérifier la géométrie sans navigateur.
 * Repère de l'epic #141 : `x` vers la droite, `y` vers le haut, `z` vers le
 * public, origine au sol au centre de la salle, tout en mètres.
 */

import {
  aimAngles,
  angularDeltaDeg,
  axisMotorBounds,
  dmxToDegrees,
  dmxToDegrees16,
} from "./aim";
import { scannerGoboPattern } from "./scanner";
import { strobeDmxFrequencyHz } from "./strobe";
import type { ChannelFunction, Fixture, Patch, Room } from "./types";
import { TUNING } from "./tuning";
import { zoneCenterPoint } from "./zone";

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Deux trames successives à mélanger.
 *
 * Le transport DMX émet à 40 Hz et l'écran peut rafraîchir à 60 Hz : sans
 * interpolation, le faisceau avance par sauts et le mouvement paraît saccadé.
 * `mix` va de 0 (trame précédente) à 1 (trame courante) et ne s'applique qu'aux
 * axes mécaniques : une couleur ou un strobe ne se mélangent pas.
 */
export interface UniverseBlend {
  previous: Uint8Array;
  mix: number;
}

/** Faisceau prêt à projeter : axe, ouverture et disque d'impact dans la salle. */
export interface BeamGeometry {
  /** Position de la lentille. */
  origin: Point3;
  /** Axe du faisceau, unitaire. */
  direction: Point3;
  /** Demi-ouverture du cône, en radians. */
  halfAngleRad: number;
  /** Longueur parcourue jusqu'à la paroi, en mètres. */
  length: number;
  /** Point d'impact sur la paroi. */
  impact: Point3;
  /** Points du bord du cône au niveau de l'impact. */
  rim: Point3[];
}

/** Points du bord du cône : assez pour un disque lisse, assez peu pour rester fluide. */
export const BEAM_RIM_SAMPLES = 16;

/**
 * Bornes d'ouverture représentables.
 *
 * Un cône de moins de 6° tient en quelques pixels et ne se lit plus ; au-delà de
 * 55° l'appareil devient un projecteur d'ambiance et non plus un faisceau. Ces
 * bornes encadrent les optiques réelles sans prétendre les modéliser.
 */
export const MIN_OPENING_DEG = 6;
export const MAX_OPENING_DEG = 55;

/** Ouverture par défaut quand l'appareil n'a pas de canal zoom. */
const CATEGORY_OPENING_DEG: Record<Fixture["category"], number> = {
  "wash-fixe": 40,
  "wash-mobile": 35,
  lyre: 18,
  scanner: 15,
  strobe: 45,
  barre: 50,
};

/** Au-delà, un faisceau traverse la salle et perd toute lisibilité. */
export const MAX_BEAM_LENGTH_M = 12;

/** En deçà, l'intersection est confondue avec l'origine : on l'ignore. */
const MIN_DISTANCE_M = 1e-3;

/**
 * Valeur brute d'un canal, ou `null` si l'appareil n'en a pas.
 *
 * La valeur est lue telle qu'écrite dans l'univers : la mise à l'échelle
 * `min`/`max` et l'inversion de slot sont déjà appliquées par le directeur.
 */
export function channelValue(
  universe: Uint8Array,
  fixture: Fixture,
  fn: ChannelFunction,
): number | null {
  const slot = fixture.channels.find((channel) => channel.fn === fn);
  if (slot === undefined) return null;
  return universe[slot.address - 1] ?? 0;
}

/**
 * Intensité d'émission d'un appareil, de 0 à 1, ou `null` s'il n'émet rien.
 *
 * Un master dimmer porte l'intensité quand il existe : le directeur réduit
 * déjà la couleur par ce même dimmer, donc le rendu multiplie les deux comme
 * le ferait le matériel. Un appareil sans dimmer, comme un PAR RGBW quatre
 * canaux, tient toute son intensité de ses composantes de couleur : celles-ci
 * sont le niveau final, et l'intensité vaut 1 dès qu'une composante est
 * allumée. La multiplier par la valeur du canal compterait le niveau deux fois.
 */
export function beamIntensity(fixture: Fixture, universe: Uint8Array): number | null {
  const dimmer = channelValue(universe, fixture, "dimmer");
  if (dimmer !== null) return dimmer / 255;

  let found = false;
  let lit = false;
  for (const fn of ["rouge", "vert", "bleu", "blanc"] as const) {
    const value = channelValue(universe, fixture, fn);
    if (value === null) continue;
    found = true;
    if (value > 0) lit = true;
  }
  if (!found) return null;
  return lit ? 1 : 0;
}

/**
 * Ouverture du faisceau, en degrés.
 *
 * Le canal `zoom` va du plus serré au plus large. Sans lui, la catégorie donne
 * une ouverture plausible : une lyre reste un spot, un PAR inonde la salle.
 */
export function openingAngleDeg(fixture: Fixture, universe: Uint8Array): number {
  const fallback = CATEGORY_OPENING_DEG[fixture.category];
  const zoom = channelValue(universe, fixture, "zoom");
  if (zoom === null) return fallback;

  const ratio = clamp(zoom / 255, 0, 1);
  return MIN_OPENING_DEG + ratio * (MAX_OPENING_DEG - MIN_OPENING_DEG);
}

/**
 * Angle d'un axe mécanique, en degrés.
 *
 * Un canal fin existe sur les appareils qui exposent un couple 16 bits : les
 * deux octets forment une seule valeur et doivent être relus ensemble, sinon le
 * faisceau avance par sauts de 1,4° sur les murs.
 */
function axisDegrees(
  universe: Uint8Array,
  fixture: Fixture,
  axis: "pan" | "tilt",
): number | null {
  const coarse = channelValue(universe, fixture, axis);
  if (coarse === null) return null;

  const { orientation, invert } = fixture.placement;
  const bounds = axisMotorBounds(orientation, axis);
  const fine = channelValue(universe, fixture, axis === "pan" ? "pan-fin" : "tilt-fin");
  const inverted = axis === "pan" ? invert.pan : invert.tilt;
  if (fine !== null) {
    return dmxToDegrees16(coarse, fine, bounds.minDeg, bounds.spanDeg, inverted);
  }

  return dmxToDegrees(coarse, bounds.minDeg, bounds.spanDeg, inverted);
}

/**
 * Angle de l'axe, interpolé entre deux trames quand un mélange est fourni.
 *
 * Sur une course finie, on interpole la coordonnée moteur réelle : sur une
 * lyre 540°, passer de 359° à 0° fait bien parcourir 359° au moteur, pas 1°.
 * Seule une course d'exactement un tour est périodique, et prend alors le
 * plus court chemin à travers la couture du zéro.
 */
function blendedAxisDegrees(
  universe: Uint8Array,
  blend: UniverseBlend | undefined,
  fixture: Fixture,
  axis: "pan" | "tilt",
): number | null {
  const current = axisDegrees(universe, fixture, axis);
  if (current === null || blend === undefined || blend.mix >= 1) return current;

  const previous = axisDegrees(blend.previous, fixture, axis);
  if (previous === null) return current;

  const { orientation } = fixture.placement;
  const rangeDeg = axis === "pan" ? orientation.panRangeDeg : orientation.tiltRangeDeg;
  const mix = clamp(blend.mix, 0, 1);
  if (Math.abs(rangeDeg - 360) <= 1e-6) {
    return previous + angularDeltaDeg(previous, current) * mix;
  }
  return previous + (current - previous) * mix;
}


/**
 * Direction du faisceau, lue dans l'univers et non dans le patch.
 *
 * Un appareil fixe, sans pan ni tilt, vise le centre de la zone utile pour
 * rester visible au lieu d'être projeté droit dans le sol.
 */
export function beamDirection(
  fixture: Fixture,
  patch: Patch,
  universe: Uint8Array,
  blend?: UniverseBlend,
): Point3 {
  const panDeg = blendedAxisDegrees(universe, blend, fixture, "pan");
  const tiltDeg = blendedAxisDegrees(universe, blend, fixture, "tilt");

  if (panDeg === null && tiltDeg === null) {
    const defaultAim = aimAngles(fixture.placement.position, zoneCenterPoint(patch.zone));
    return directionFromAngles(defaultAim.panDeg, defaultAim.tiltDeg);
  }

  const fallback = aimAngles(fixture.placement.position, zoneCenterPoint(patch.zone));
  return directionFromAngles(panDeg ?? fallback.panDeg, tiltDeg ?? fallback.tiltDeg);
}

/** Pan 0° vers +z, positif vers +x ; tilt 0° horizontal, positif vers le haut. */
function directionFromAngles(panDeg: number, tiltDeg: number): Point3 {
  const pan = degreesToRadians(panDeg);
  const tilt = degreesToRadians(tiltDeg);
  const horizontal = Math.cos(tilt);
  return {
    x: horizontal * Math.sin(pan),
    y: Math.sin(tilt),
    z: horizontal * Math.cos(pan),
  };
}

/**
 * Faisceau complet : origine, axe, ouverture et impact sur la première paroi.
 *
 * `null` quand la salle ou l'axe est dégénéré : mieux vaut ne rien dessiner que
 * peindre un cône à l'infini.
 */
export function beamGeometry(
  fixture: Fixture,
  patch: Patch,
  universe: Uint8Array,
  blend?: UniverseBlend,
): BeamGeometry | null {
  const origin = fixture.placement.position;
  const direction = beamDirection(fixture, patch, universe, blend);
  const length = distanceToRoom(origin, direction, patch.room, MAX_BEAM_LENGTH_M);
  if (length === null || length < MIN_DISTANCE_M) return null;

  const halfAngleRad = degreesToRadians(openingAngleDeg(fixture, universe)) / 2;
  const impact = {
    x: origin.x + direction.x * length,
    y: origin.y + direction.y * length,
    z: origin.z + direction.z * length,
  };
  const radius = Math.tan(halfAngleRad) * length;

  return {
    origin,
    direction,
    halfAngleRad,
    length,
    impact,
    rim: rimPoints(impact, direction, radius),
  };
}

/**
 * Distance jusqu'à la première paroi rencontrée, ou `null` hors salle.
 *
 * Les six plans sont testés, pas seulement le sol : un faisceau rasant doit
 * s'arrêter sur le mur qu'il touche, et un faisceau vers le haut sur le
 * plafond. L'origine est supposée dans la salle, ce que la validation du patch
 * garantit.
 */
function distanceToRoom(
  origin: Point3,
  direction: Point3,
  room: Room,
  limit: number,
): number | null {
  const halfWidth = room.width / 2;
  const halfDepth = room.depth / 2;
  let nearest = limit;

  const consider = (distance: number): void => {
    // Une distance nulle signifie que la tête est posée sur la paroi et vise
    // vers l'extérieur : le faisceau est bloqué immédiatement, il ne doit pas
    // traverser la salle ni être prolongé jusqu'à la longueur maximale.
    if (distance >= 0 && distance < nearest) nearest = distance;
  };

  if (direction.x > 1e-9) consider((halfWidth - origin.x) / direction.x);
  if (direction.x < -1e-9) consider((-halfWidth - origin.x) / direction.x);
  if (direction.y > 1e-9) consider((room.height - origin.y) / direction.y);
  if (direction.y < -1e-9) consider((0 - origin.y) / direction.y);
  if (direction.z > 1e-9) consider((halfDepth - origin.z) / direction.z);
  if (direction.z < -1e-9) consider((-halfDepth - origin.z) / direction.z);

  if (!(nearest > MIN_DISTANCE_M)) return null;
  return nearest;
}

/**
 * Bord du cône, perpendiculaire à l'axe.
 *
 * Un axe vertical n'a pas de repère privilégié : on prend alors `x` comme
 * première tangente, sinon le produit vectoriel serait nul et le disque
 * disparaîtrait.
 */
function rimPoints(center: Point3, direction: Point3, radius: number): Point3[] {
  const reference = Math.abs(direction.y) > 0.99 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const tangent = normalize(cross(direction, reference));
  const bitangent = cross(direction, tangent);

  const points: Point3[] = [];
  for (let index = 0; index < BEAM_RIM_SAMPLES; index += 1) {
    const angle = (2 * Math.PI * index) / BEAM_RIM_SAMPLES;
    const cos = Math.cos(angle) * radius;
    const sin = Math.sin(angle) * radius;
    points.push({
      x: center.x + tangent.x * cos + bitangent.x * sin,
      y: center.y + tangent.y * cos + bitangent.y * sin,
      z: center.z + tangent.z * cos + bitangent.z * sin,
    });
  }
  return points;
}

/**
 * Fréquence d'un strobe matériel, lue par la table mesurée du canal strobe.
 *
 * Le simulateur montre ainsi la vitesse réelle : palier allumé fixe sous DMX 8,
 * puis interpolation par morceaux jusqu'à 19,70 Hz à 255.
 */
export function strobeFrequencyHz(fixture: Fixture, universe: Uint8Array): number {
  const value = channelValue(universe, fixture, "strobe");
  if (value === null || value === 0) return 0;
  return strobeDmxFrequencyHz(value);
}

/**
 * Facteur d'ouverture du shutter d'un strobe matériel simulé, entre 0 et 1.
 *
 * Un appareil sans canal strobe, ou dont le canal vaut zéro, laisse passer son
 * dimmer sans clignotement. Avec un canal actif, le shutter s'ouvre sur une
 * fraction fixe de chaque période : c'est cette fraction qui rend un flash
 * perceptible au lieu d'un scintillement moyen. C'est le canal strobe matériel
 * de l'univers qui est simulé ici, pas le hachage logiciel de `strobe.ts` :
 * un appareil sans canal matériel a son canal à zéro et ne passe pas par ici.
 */
export function strobeGate(fixture: Fixture, universe: Uint8Array, timeSec: number): number {
  const frequency = strobeFrequencyHz(fixture, universe);
  if (!(frequency > 0)) return 1;

  const phase = ((timeSec * frequency) % 1 + 1) % 1;
  return phase < TUNING.strobeDutyCycle ? 1 : 0;
}

/** Motif de gobo actif, ou `null` quand la roue est ouverte. */
export interface GoboPattern {
  /** Indice stable du motif, pour un rendu déterministe. */
  index: number;
}

/**
 * Motif de gobo lu dans l'univers.
 *
 * Les appareils réels réservent les premières valeurs à la roue ouverte : en
 * dessous de `GOBO_OPEN_MAX` le faisceau reste plein. Au-delà, le motif est
 * choisi par tranches régulières, sans prétendre connaître le catalogue du
 * constructeur.
 */
export function goboPattern(fixture: Fixture, universe: Uint8Array): GoboPattern | null {
  const value = channelValue(universe, fixture, "gobo");
  if (value === null) return null;
  if (fixture.category === "scanner") {
    const index = scannerGoboPattern(value);
    return index === null ? null : { index };
  }
  if (value <= GOBO_OPEN_MAX) return null;
  return { index: Math.floor((value - GOBO_OPEN_MAX - 1) / GOBO_SLOT_WIDTH) };
}

/** Valeurs basses du canal gobo qui laissent la roue ouverte. */
const GOBO_OPEN_MAX = 24;
/** Largeur d'un cran de roue dans l'échelle DMX. */
const GOBO_SLOT_WIDTH = 32;

function degreesToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function cross(a: Point3, b: Point3): Point3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalize(vector: Point3): Point3 {
  const length = Math.hypot(vector.x, vector.y, vector.z);
  if (length === 0) return { x: 1, y: 0, z: 0 };
  return { x: vector.x / length, y: vector.y / length, z: vector.z / length };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
