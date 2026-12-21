/**
 * Mouvements de wash chorégraphiés.
 *
 * La spirale d'avant bougeait, mais sans forme lisible : chaque appareil
 * décalait sa phase d'un tiers de tour et le résultat ressemblait à un tirage
 * au sort. Ici chaque mouvement est une figure nommée, partagée par la salle,
 * et les appareils se répartissent dans la figure au lieu de s'écarter.
 *
 * Tout est une fonction pure du temps musical (`beatIndex`, `beatPhase`) et de
 * l'énergie. Aucun aléa, aucune horloge : deux frames identiques visent le même
 * point, ce qui garde le rendu testable et reproductible.
 */

import type { Mood, SceneRole } from "../show";
import type { Point3 } from "./aim";
import { aimAngles, offsetAngleDeg, tiltOffsetAngleDeg } from "./aim";
import { hash01 } from "./hash";
import { TUNING } from "./tuning";
import type { AimZone, ProjectionScreen } from "./types";
import { clampToArea, pushOutOfDead, zonePoint } from "./zone";

/** Figure jouée par les washes pendant une phrase. */
export type MovementKind = "balayage" | "vague" | "croisement" | "cercle" | "plafond";

/** Ordre de passage des figures : une phrase chacune, puis on recommence. */
export const MOVEMENT_KINDS: readonly MovementKind[] = [
  "balayage",
  "vague",
  "croisement",
  "cercle",
  "plafond",
];

/**
 * Figures par rôle de scène (#271).
 *
 * Chaque rôle garde un vocabulaire cohérent avec son geste : calme et large à
 * l'intro et à la finale, traversant en montée, ample au refrain et au drop.
 */
export const ROLE_MOVEMENTS: Record<SceneRole, readonly MovementKind[]> = {
  intro: ["balayage", "plafond", "croisement"],
  couplet: ["balayage", "vague", "plafond", "cercle"],
  montee: ["vague", "plafond", "cercle"],
  refrain: ["vague", "plafond", "cercle", "croisement"],
  drop: ["croisement", "vague", "plafond"],
  finale: ["croisement", "balayage", "plafond"],
};

/** Figures de repos pour un couplet calme ou sombre. */
export const CALM_MOVEMENTS: readonly MovementKind[] = ["balayage", "croisement"];

/** Entrée d'une figure choisie par rôle et par cue. */
export interface RoleMovementInput {
  role: SceneRole;
  mood?: Mood;
  seed: number;
  cueIndex: number;
  /** Rang de la phrase dans le cue. */
  phraseIndex: number;
}

/** Figure d'une phrase de cue, tirée dans le vocabulaire du rôle sans répétition de suite. */
export function movementForRole(input: RoleMovementInput): MovementKind {
  const calm =
    input.role === "couplet" && (input.mood === "calme" || input.mood === "sombre");
  const book = calm ? CALM_MOVEMENTS : ROLE_MOVEMENTS[input.role];
  const phrase = Math.max(0, Math.floor(Number.isFinite(input.phraseIndex) ? input.phraseIndex : 0));
  let index = rawRoleIndex(input.seed, input.cueIndex, 0, book.length);
  for (let current = 1; current <= phrase; current += 1) {
    const raw = rawRoleIndex(input.seed, input.cueIndex, current, book.length);
    index = raw === index ? (raw + 1) % book.length : raw;
  }
  return book[index]!;
}

function rawRoleIndex(seed: number, cueIndex: number, phrase: number, count: number): number {
  const raw = Math.floor(hash01(seed, cueIndex, phrase + 811) * count);
  return ((raw % count) + count) % count;
}

export interface MovementInput {
  /** Rang de l'appareil dans la salle, 0..deviceCount-1. */
  deviceIndex: number;
  /** Nombre d'appareils mobiles de la salle. */
  deviceCount: number;
  /**
   * Position latérale réelle de l'appareil, -1 à gauche, 0 au centre, 1 à
   * droite. Absente, le rang spatial sert de repli.
   */
  lateral?: number;
  beatIndex: number;
  beatPhase: number;
  energy: number;
  build: number;
  drop: number;
  /** Graine du morceau, pour varier l'ordre des figures. */
  seed?: number;
  /** Index de scène, pour qu'une nouvelle scène change de figure. */
  sceneIndex?: number;
  /** Échelle du parcours, 0..1 environ, pour calmer une scène douce. */
  reachScale?: number;
  /** Réduction planifiée du parcours, 0..1. Voir `planMovement`. */
  amplitudeScale?: number;
  /** Multiple entier de la période musicale, pour ralentir la figure. */
  cycleStretch?: number;
  /** Hauteur du plafond, pour que la figure `plafond` monte vraiment au plafond. */
  ceilingHeightM?: number;
  /**
   * Figure imposée par le look courant. Absente, la figure est tirée de la
   * graine, de la scène et de la phrase comme avant.
   */
  figure?: MovementKind;
}

/** Contraintes mécaniques d'un appareil, pour planifier sa figure. */
export interface MovementLimits {
  /** Distance horizontale entre l'appareil et le centre de la zone, en mètres. */
  distanceM: number;
  /** Écart vertical entre l'appareil et la zone, en mètres. */
  verticalM: number;
  /** Course mécanique utilisable autour du point de repos, en degrés. */
  panSpanDeg: number;
  /** Idem pour le tilt. */
  tiltSpanDeg: number;
  /** Écart angulaire entre la zone et le plafond, pour la figure plafond. */
  ceilingTiltDeg?: number;
  panMaxSpeedDegPerSec: number;
  tiltMaxSpeedDegPerSec: number;
  /** Durée d'un temps fort, en secondes. */
  beatPeriodSec: number;
}

/** Résultat d'une planification cinématique. */
export interface MovementPlan {
  /** Facteur d'amplitude à appliquer au parcours, 0..1. */
  amplitudeScale: number;
  /** Multiple entier de la période musicale, 1 = pas de ralentissement. */
  cycleStretch: number;
}

/**
 * Figure de la phrase courante.
 *
 * L'ordre n'est plus un cycle fixe : la graine et la scène le mélangent, et
 * deux phrases voisines ne peuvent pas tomber sur la même figure. La salle
 * varie donc d'un morceau à l'autre sans jamais tirer au hasard.
 */
export function movementFor(beatIndex: number, seed = 0, sceneIndex = 0): MovementKind {
  const phrase = Math.floor((beatIndex + TUNING.movementPhraseBeats) / TUNING.movementPhraseBeats);
  const previous = figureIndex(phrase - 1, seed, sceneIndex);
  let index = figureIndex(phrase, seed, sceneIndex);
  if (index === previous) index = (index + 1) % MOVEMENT_KINDS.length;
  return MOVEMENT_KINDS[index]!;
}

function figureIndex(phrase: number, seed: number, sceneIndex: number): number {
  const raw = Math.floor(hash01(seed, sceneIndex, phrase) * MOVEMENT_KINDS.length);
  return ((raw % MOVEMENT_KINDS.length) + MOVEMENT_KINDS.length) % MOVEMENT_KINDS.length;
}

/**
 * Point visé au sol par un appareil mobile.
 *
 * La figure donne des coordonnées normalisées dans le disque utile. Elles sont
 * resserrées à l'impact et élargies pendant une montée, puis bornées et
 * repoussées hors de la zone morte avant de remonter à la hauteur visée.
 */
export function movementPoint(zone: AimZone, input: MovementInput): Point3 {
  const beats = input.beatIndex + clampPhase(input.beatPhase);
  const figure =
    input.figure ?? movementFor(input.beatIndex, input.seed ?? 0, input.sceneIndex ?? 0);
  const offset = pattern(figure, input, beats);

  // L'impact resserre la figure sous les faisceaux, la montée l'ouvre : le
  // corps suit la musique au lieu de tourner à vide. La planification réduit
  // ensuite le parcours à ce que la mécanique peut tenir.
  const reach =
    figureReachM(zone, input) * clamp(input.amplitudeScale ?? 1, 0, 1);

  const candidate = {
    x: zone.area.center.x + offset.x * reach,
    z: zone.area.center.z + offset.z * reach,
  };
  const safe = pushOutOfDead(clampToArea(candidate, zone.area), zone);
  const point = zonePoint(zone, safe.x, safe.z);
  const ceiling = finiteOr(input.ceilingHeightM, zone.height);
  if (figure !== "plafond" || ceiling <= zone.height) return point;
  const lift = clamp01(input.amplitudeScale ?? 1);
  return { ...point, y: point.y + (ceiling - point.y) * lift };
}

/**
 * Rayon du parcours demandé par la scène, avant planification.
 *
 * Extrait pour que `planMovement` et `movementPoint` lisent exactement la même
 * géométrie : une planification sur un rayon différent laisserait la figure
 * déborder de ce qu'elle a mesuré.
 */
function figureReachM(zone: AimZone, input: MovementInput): number {
  const tighten = 1 - TUNING.movementDropTighten * clamp01(input.drop);
  const swell = 1 + TUNING.movementBuildSwell * clamp01(input.build);
  return (
    TUNING.movementReach *
    tighten *
    swell *
    clamp(input.reachScale ?? 1, 0.1, 1.5) *
    zone.area.radius
  );
}

/**
 * Plie la figure à ce que la mécanique peut tenir.
 *
 * Une sinusoïde d'amplitude A et de période T demande une vitesse de pointe
 * `A * 2π / T`. Quand elle dépasse la vitesse du moteur, on réduit d'abord
 * l'amplitude (la figure reste calée sur le temps). Si elle deviendrait
 * illisible, on étire ensuite la période d'un multiple entier de la période
 * musicale : la figure atterrit toujours sur un temps, simplement tous les deux
 * ou trois temps. Une figure n'est jamais laissée en butée.
 */
export function planMovement(
  zone: AimZone,
  input: MovementInput,
  limits: MovementLimits,
): MovementPlan {
  const reach = figureReachM(zone, input);
  const periodSec = Math.max(
    limits.beatPeriodSec * TUNING.movementCycleBeats,
    TUNING.movementMinFigurePeriodSec,
  );
  const figure =
    input.figure ?? movementFor(input.beatIndex, input.seed ?? 0, input.sceneIndex ?? 0);
  const peakFactor = figurePeakFactor(figure);

  const pan = planSwing(
    offsetAngleDeg(reach, limits.distanceM),
    periodSec,
    limits.panMaxSpeedDegPerSec,
    limits.panSpanDeg,
    peakFactor,
  );
  const horizontalTilt = tiltOffsetAngleDeg(reach, limits.distanceM, limits.verticalM);
  const ceilingTilt =
    figure === "plafond" && limits.ceilingTiltDeg !== undefined && Number.isFinite(limits.ceilingTiltDeg)
      ? Math.max(0, limits.ceilingTiltDeg)
      : 0;
  const tilt = planSwing(
    Math.hypot(horizontalTilt, ceilingTilt),
    periodSec,
    limits.tiltMaxSpeedDegPerSec,
    limits.tiltSpanDeg,
    peakFactor,
  );

  return {
    amplitudeScale: Math.min(pan.amplitudeScale, tilt.amplitudeScale),
    cycleStretch: Math.max(pan.cycleStretch, tilt.cycleStretch),
  };
}

/**
 * Planification d'un axe seul, exportée pour être testable sans salle.
 *
 * `amplitudeDeg` est la demi-amplitude angulaire demandée, `spanDeg` la course
 * utilisable autour du repos. Le facteur de pointe vaut 1 pour une sinusoïde
 * simple et davantage pour une figure à harmonique.
 */
export function planSwing(
  amplitudeDeg: number,
  periodSec: number,
  maxSpeedDegPerSec: number,
  spanDeg = Infinity,
  peakFactor = 1,
): MovementPlan {
  const requested = Math.max(0, amplitudeDeg);
  if (requested <= 1e-6) return { amplitudeScale: 1, cycleStretch: 1 };
  if (!(maxSpeedDegPerSec > 0) || !(periodSec > 0)) {
    return { amplitudeScale: 0, cycleStretch: 1 };
  }

  // La course mécanique borne la demi-amplitude : au-delà, le faisceau reste
  // collé en butée au lieu de dessiner la figure.
  const spanScale = Number.isFinite(spanDeg)
    ? Math.max(0, Math.min(1, spanDeg / 2 / requested))
    : 1;
  const floor = TUNING.movementMinAmplitudeRatio;

  let stretch = 1;
  let speedScale = swingSpeedScale(requested, periodSec, maxSpeedDegPerSec, stretch, peakFactor);

  // Trop rapide au point de devenir illisible : on étire la période au multiple
  // entier suivant. L'étirement ne peut pas dépasser la borne de sécurité.
  if (speedScale < 1 && spanScale > floor) {
    const target = Math.min(1, floor / spanScale);
    if (speedScale < target) {
      const needed =
        (requested * target * 2 * Math.PI) / (maxSpeedDegPerSec * periodSec * peakFactor);
      stretch = Math.min(
        TUNING.movementMaxCycleStretch,
        Math.max(1, Math.ceil(needed)),
      );
      speedScale = swingSpeedScale(
        requested,
        periodSec,
        maxSpeedDegPerSec,
        stretch,
        peakFactor,
      );
    }
  }

  return {
    amplitudeScale: clamp(spanScale * speedScale, 0, 1),
    cycleStretch: stretch,
  };
}

/** Part de l'amplitude que la vitesse autorise sur une période donnée. */
function swingSpeedScale(
  amplitudeDeg: number,
  periodSec: number,
  maxSpeedDegPerSec: number,
  stretch: number,
  peakFactor: number,
): number {
  const allowed =
    (maxSpeedDegPerSec * periodSec * stretch) / (2 * Math.PI * peakFactor);
  return amplitudeDeg <= allowed ? 1 : allowed / amplitudeDeg;
}

/** Vitesse de pointe relative d'une figure, 1 pour une sinusoïde simple. */
function figurePeakFactor(kind: MovementKind): number {
  // La vague trace un second harmonique en profondeur : sa pointe va presque
  // deux fois plus vite que le balayage pour la même amplitude.
  return kind === "vague" ? TUNING.movementPeakFactorWave : 1;
}

/** Coordonnées normalisées dans [-1, 1] : x vers la droite, z vers le public. */
function pattern(
  kind: MovementKind,
  input: MovementInput,
  beats: number,
): { x: number; z: number } {
  const stretch = Math.max(1, input.cycleStretch ?? 1);
  const cycle = beats / (TUNING.movementCycleBeats * stretch);
  switch (kind) {
    case "balayage":
      return sweep(input, cycle);
    case "vague":
      return wave(input, cycle);
    case "croisement":
      return cross(input, cycle);
    case "cercle":
      return circle(input, cycle);
    case "plafond":
      return ceilingSweep(input, cycle);
  }
}

/**
 * Balayage : toute la salle part du même côté, chacun sur sa ligne de profondeur.
 *
 * C'est la figure la plus lisible de loin : les faisceaux dessinent un éventail
 * qui va et vient, au lieu de tourner sur place.
 */
function sweep(input: MovementInput, cycle: number): { x: number; z: number } {
  const phase = 2 * Math.PI * cycle;
  return {
    x: Math.sin(phase) * (0.55 + 0.45 * clamp01(input.energy)),
    z: lane(input) * TUNING.movementFanRatio + Math.cos(phase) * 0.15,
  };
}

/**
 * Vague : les appareils suivent la même figure, décalés dans le temps.
 *
 * Le retard crée une ondulation qui traverse la scène de gauche à droite, au
 * lieu d'un mouvement solidaire.
 */
function wave(input: MovementInput, cycle: number): { x: number; z: number } {
  const spread = spatialSpreadIndex(input);
  const delay = spread * (TUNING.movementWaveDelayBeats / TUNING.movementCycleBeats);
  const phase = 2 * Math.PI * (cycle - delay);
  return {
    x: Math.sin(phase) * 0.75,
    z: Math.sin(2 * phase) * 0.35,
  };
}

/**
 * Croisement : les appareils arrivent de deux bords opposés et se croisent au
 * centre sur le temps fort, puis rouvrent.
 *
 * Les appareils de gauche visent à droite, ceux de droite visent à gauche :
 * l'éventail se referme puis s'ouvre en pulse.
 */
function cross(input: MovementInput, cycle: number): { x: number; z: number } {
  const side = lane(input) >= 0 ? 1 : -1;
  const pulse = 0.5 + 0.5 * Math.cos(2 * Math.PI * cycle);
  return {
    x: side * (1 - 0.8 * pulse),
    z: lane(input) * TUNING.movementFanRatio * 0.8,
  };
}

/** Cercle : la salle tourne autour du centre, appareils répartis sur l'anneau. */
function circle(input: MovementInput, cycle: number): { x: number; z: number } {
  const count = Math.max(1, input.deviceCount);
  const phase = 2 * Math.PI * (cycle + input.deviceIndex / count);
  return {
    x: Math.cos(phase),
    z: Math.sin(phase) * 0.85,
  };
}

/** Plafond : ellipse lente au-dessus de la zone, pour laver le plafond de la salle. */
function ceilingSweep(input: MovementInput, cycle: number): { x: number; z: number } {
  const count = Math.max(1, input.deviceCount);
  const phase = 2 * Math.PI * (cycle + input.deviceIndex / count);
  return {
    x: Math.cos(phase) * 0.75,
    z: Math.sin(phase) * 0.55,
  };
}

/** Position normalisée de l'appareil dans l'éventail, de -1 à 1. */
function lane(input: MovementInput): number {
  const count = Math.max(1, input.deviceCount);
  if (count === 1) return 0;
  if (input.lateral !== undefined && Number.isFinite(input.lateral)) {
    return clamp(input.lateral, -1, 1);
  }
  return (input.deviceIndex / (count - 1)) * 2 - 1;
}

/**
 * Rang étalé pour la vague : la position réelle remplace le rang quand elle
 * est connue, sans jamais changer le cas à un seul appareil.
 */
function spatialSpreadIndex(input: MovementInput): number {
  const count = Math.max(1, input.deviceCount);
  if (count === 1) return 0;
  if (input.lateral !== undefined && Number.isFinite(input.lateral)) {
    return ((clamp(input.lateral, -1, 1) + 1) / 2) * (count - 1);
  }
  return input.deviceIndex;
}

/** Paramètres du balayage angulaire de la tête mobile du couple. */
export interface PairMovementInput {
  /** Position réelle de la tête mobile. */
  position: Point3;
  /** Zéro mécanique du pan de l'appareil, en degrés. */
  panZeroDeg: number;
  /** Course mécanique du pan, en degrés. */
  panRangeDeg: number;
  /** Écran de la salle, dont les bords élargis bornent la visée. */
  screen: ProjectionScreen;
  beatIndex: number;
  beatPhase: number;
}

/**
 * Cible angulaire bornée de la tête mobile du couple fixe + mobile.
 *
 * Les bords élargis de l'écran donnent deux repères pan relatifs au zéro du
 * moteur. S'ils restent tous deux dans la plage intérieure sans traverser le
 * zéro ni le repli de tour, le balayage sinus les parcourt ; sinon on retombe
 * sur une plage intérieure centrée sur la direction de l'écran. Une fonction
 * pure des temps musicaux : même frame, même point, aucun état.
 */
export function pairMovementPoint(input: PairMovementInput): Point3 | null {
  const { position, panZeroDeg, panRangeDeg, screen } = input;
  const leads = Number.isFinite(input.beatIndex) ? input.beatIndex : 0;
  const beats = leads + clampPhase(input.beatPhase);
  const cycle = Math.max(1, TUNING.pairMoveCycleBeats);
  const wave = Math.sin((2 * Math.PI * beats) / cycle);
  const bounds = pairPanBounds(position, panZeroDeg, panRangeDeg, screen);
  if (bounds === null) return null;
  const relativeDeg = bounds.centerDeg + bounds.halfSpanDeg * wave;
  const panRad = ((panZeroDeg + relativeDeg) * Math.PI) / 180;
  const distance = Math.max(
    1,
    Math.hypot(screen.center.x - position.x, screen.center.z - position.z),
  );
  return {
    x: position.x + Math.sin(panRad) * distance,
    y: screen.center.y,
    z: position.z + Math.cos(panRad) * distance,
  };
}

/** Centre et demi-écart du pan relatif balayé, toujours hors zéro et repli. */
function pairPanBounds(
  position: Point3,
  panZeroDeg: number,
  panRangeDeg: number,
  screen: ProjectionScreen,
): { centerDeg: number; halfSpanDeg: number } | null {
  const yaw = (screen.yawDeg * Math.PI) / 180;
  const right = { x: Math.cos(yaw), z: -Math.sin(yaw) };
  const halfWidth = (screen.width / 2) * TUNING.pairMoveScreenSpread;
  const edgeRelative = (side: number): number => {
    const point = {
      x: screen.center.x + right.x * side * halfWidth,
      y: screen.center.y,
      z: screen.center.z + right.z * side * halfWidth,
    };
    return wrapPositiveDeg(aimAngles(position, point).panDeg - panZeroDeg, 360);
  };
  const left = edgeRelative(-1);
  const rightEdge = edgeRelative(1);
  const floor = TUNING.pairMovePanFloorDeg;
  const ceil = TUNING.pairMovePanCeilDeg;
  // Une course de 540° garde exactement son balayage historique. Une course
  // plus courte est bornée à sa plage mécanique, avec la même marge de 20°
  // avant la butée que celle laissée avant le repli de tour.
  const margin = 360 - ceil;
  const inside = (angle: number): boolean => {
    if (angle < floor || angle > ceil) return false;
    if (panRangeDeg >= 360) return true;
    if (angle > panRangeDeg) return false;
    const absolute = panZeroDeg + angle;
    return absolute >= 0 && absolute < 360;
  };
  const span = Math.abs(rightEdge - left);
  const maxHalf = TUNING.pairMoveMaxHalfSpanDeg;
  if (inside(left) && inside(rightEdge) && span <= 2 * maxHalf) {
    return {
      centerDeg: (left + rightEdge) / 2,
      halfSpanDeg: spacingHalf(span, maxHalf),
    };
  }
  const center = aimAngles(position, {
    x: screen.center.x,
    y: screen.center.y,
    z: screen.center.z,
  });
  const centerRelative = wrapPositiveDeg(center.panDeg - panZeroDeg, 360);
  const halfSpan = TUNING.pairMovePanHalfSpanDeg;
  const lowAngle = panRangeDeg >= 360 ? floor + halfSpan : Math.max(floor, -panZeroDeg) + halfSpan;
  const highAngle =
    panRangeDeg >= 360
      ? ceil - halfSpan
      : Math.min(panRangeDeg, ceil, 360 - panZeroDeg) - margin - halfSpan;
  if (!Number.isFinite(lowAngle) || !Number.isFinite(highAngle) || lowAngle > highAngle) {
    return null;
  }
  const anchor = Math.min(highAngle, Math.max(lowAngle, centerRelative));
  return { centerDeg: anchor, halfSpanDeg: halfSpan };
}

function spacingHalf(span: number, maxHalf: number): number {
  return Math.max(0, Math.min(maxHalf, span / 2));
}

function wrapPositiveDeg(deg: number, period: number): number {
  return (((deg % period) + period) % period);
}

function clampPhase(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}
