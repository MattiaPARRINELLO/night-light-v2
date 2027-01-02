/**
 * Chorégraphie de mouvement des têtes mobiles sur les points de visée du show.
 *
 * Contrairement aux figures historiques, confinées dans le disque de la zone à
 * hauteur fixe, cette chorégraphie circule en 3D entre les points dérivés de la
 * salle et de l'écran. Chaque figure est une fonction pure du temps
 * musical et de la graine : même frame, même cible, aucun état conservé.
 */

import type { FrameState } from "../families/types";
import { angularDeltaDeg, axisMotorBounds, type Point3 } from "./aim";
import type { LightArc } from "./arc";
import type { CueMovementLayer } from "./compiler";
import { hash01 } from "./hash";
import type { MovementKind } from "./movements";
import { aimPointsForFixture } from "./points";
import {
  fitPointToReach,
  fitSnapSequenceToKinematics,
  planMobileTrajectory,
  stableBoundaryAnchor,
} from "./mobilePlan";
import { clampToRoom } from "./placement";
import { spatialTargetPoint } from "./primitives";
import { aimReach, solveAimPose } from "./reach";
import { lateralRankFor, rigProfile, trioProfileFor } from "./rig";
import { clampToScreenQuad, screenQuadPoint } from "./screen";
import type { AimPoint, AimPointKind, AimZone, Fixture, Patch, Room } from "./types";
import { TUNING } from "./tuning";
import { pushOutOfDead, zoneCenterPoint } from "./zone";

/** Marge intérieure de la salle pour les cibles composées du trio, en mètres. */
const TRIO_ROOM_MARGIN_M = 0.1;

/** Figure jouée par une tête mobile sur la bibliothèque de points. */
export type MobileFigure = "traversee" | "vague" | "croisement" | "orbite" | "plafond" | "saut";

/** Point de la bibliothèque atteignable par une tête donnée. */
interface ReachablePoint {
  point: AimPoint;
  panRelDeg: number;
  tiltRelDeg: number;
}

/** Entrée d'évaluation d'une tête mobile. */
export interface MobileAimInput {
  patch: Patch;
  fixture: Fixture;
  frame: FrameState;
  /** Figure demandée par le cue ou le look courant. */
  figure: MovementKind;
  /** Figure de la phrase précédente, pendant un fondu de look. */
  previousFigure?: MovementKind;
  /** Avancement du fondu de look, 0 = figure précédente, 1 = figure courante. */
  figureMix?: number;
  /** Rang de la tête parmi les mobiles, 0..deviceCount-1. */
  deviceIndex: number;
  deviceCount: number;
  /** Position latérale réelle dans la salle, -1 à gauche, 1 à droite. */
  lateral?: number;
  /** Profil trio explicite issu du patch complet (faux par défaut). */
  trio?: boolean;
  /** Rang latéral normalisé du trio pour cette tête, -1 à gauche, +1 à droite. */
  trioRank?: number;
  /** Couche de mouvement compilée du cue : cibles, phase, poids, équipe. */
  layer?: CueMovementLayer | null;
  /** Couche de la figure précédente pendant un fondu de look. */
  previousLayer?: CueMovementLayer | null;
  /** Arc dramatique de la frame : focus et amplitude de mouvement. */
  arc?: LightArc | null;
}

/** Pose moteur résolue d'une tête mobile, en coordonnées absolues du moteur. */
export interface MobilePose {
  /** Point 3D réellement visé (avant rampe de portée). */
  target: Point3;
  /** Coordonnée pan dans `[panZeroDeg, panZeroDeg + panRangeDeg]`. */
  panMotorDeg: number;
  /** Coordonnée tilt dans `[tiltZeroDeg - tiltRangeDeg/2, tiltZeroDeg + tiltRangeDeg/2]`. */
  tiltMotorDeg: number;
}

/** Grille musicale réelle lue dans la frame, avec repli mesure 4 et phrase 16. */
interface MusicalGrid {
  meter: number;
  phraseBeats: number;
  phraseIndex: number;
  beatInPhrase: number;
  barIndex: number;
  beatInBar: number;
  /** Temps musicaux absolus sur la grille, fraction de temps comprise. */
  beats: number;
  beatPhase: number;
  barPhase: number;
  phrasePhase: number;
}

/**
 * Résout la grille musicale de la frame.
 *
 * Les champs de grille de la frame sont prioritaires : ils portent la mesure
 * réelle (3 ou 4 temps) et la phrase (4 mesures), y compris quand le morceau ou
 * la cue ne commence pas sur un temps zéro. Sans grille, on retombe sur la
 * mesure à 4 temps et la phrase à 16 temps.
 */
function musicalGrid(frame: FrameState): MusicalGrid {
  const meter =
    frame.meterBeats !== undefined &&
    Number.isFinite(frame.meterBeats) &&
    frame.meterBeats >= 1
      ? Math.max(1, Math.round(frame.meterBeats))
      : 4;
  const phraseBeats =
    frame.phraseBeats !== undefined &&
    Number.isFinite(frame.phraseBeats) &&
    frame.phraseBeats > 0
      ? frame.phraseBeats
      : meter * 4;
  const rawBeats = frame.beatIndex + clamp01(frame.beatPhase);
  const beatPhase = clamp01(frame.beatPhase);
  const basePhraseIndex =
    frame.phraseIndex !== undefined && Number.isFinite(frame.phraseIndex)
      ? Math.max(0, Math.floor(frame.phraseIndex))
      : Math.max(0, Math.floor(rawBeats / phraseBeats));
  const rawBeatInPhrase =
    frame.beatInPhrase !== undefined && Number.isFinite(frame.beatInPhrase)
      ? frame.beatInPhrase
      : modulo(frame.beatIndex, phraseBeats);
  const extraPhrases = Math.floor(rawBeatInPhrase / phraseBeats);
  const phraseIndex = basePhraseIndex + Math.max(0, extraPhrases);
  const beatInPhrase = modulo(rawBeatInPhrase, phraseBeats);
  const beats = phraseIndex * phraseBeats + beatInPhrase + beatPhase;
  const barIndex =
    frame.barIndex !== undefined && Number.isFinite(frame.barIndex)
      ? Math.max(0, Math.floor(frame.barIndex))
      : Math.max(0, Math.floor(beats / meter));
  const beatInBar =
    frame.beatInBar !== undefined && Number.isFinite(frame.beatInBar)
      ? modulo(frame.beatInBar, meter)
      : modulo(beats, meter);
  return {
    meter,
    phraseBeats,
    phraseIndex,
    beatInPhrase,
    barIndex,
    beatInBar,
    beats,
    beatPhase,
    barPhase: modulo(beatInBar + beatPhase, meter) / meter,
    phrasePhase: modulo(beatInPhrase + beatPhase, phraseBeats) / phraseBeats,
  };
}

/**
 * Résout la pose moteur d'une tête vers un point 3D.
 *
 * Le pan est ramené dans la course sans repasser par un angle modulo 360 qui
 * provoquerait un saut DMX au zéro : on calcule une coordonnée relative
 * continue et on l'additionne au zéro mécanique. Un point hors course est borné
 * en douceur au lieu d'être envoyé tel quel en butée.
 */
export function solveMobilePose(fixture: Fixture, point: Point3): MobilePose {
  return { target: point, ...solveAimPose(fixture, point) };
}

/** Cible 3D et pose moteur d'une tête pour la frame courante. */
export function mobileAim(input: MobileAimInput): MobilePose {
  const target = mobileAimTarget(input);
  const base = solveMobilePose(input.fixture, target);
  const grid = musicalGrid(input.frame);
  let sweep = angularSweepForInput(input, grid);
  if (isTrioInput(input) && input.patch.zone.dead !== null) {
    sweep = limitTrioSweepToDead(input.fixture, base, sweep, input.patch.zone);
  }
  return applyAngularSweep(base, input.fixture, sweep);
}

/** Demi-amplitudes pan et tilt du balayage angulaire, en degrés. */
interface AngularOffset {
  panDeg: number;
  tiltDeg: number;
}

/**
 * Balayage angulaire ample d'une figure, en degrés moteur ajoutés à la pose.
 *
 * La période est de deux mesures pour que de grands débattements restent
 * crédibles sans dépasser la vitesse maximale : l'amplitude est plafonnée par
 * la vitesse du moteur sur la durée réelle du cycle. L'intensité suit la
 * section musicale (calme discret, montée et drop larges) et s'annule aux
 * frontières de cue, pendant les retraits et pendant le snap de drop.
 */
function angularSweepForInput(input: MobileAimInput, grid: MusicalGrid): AngularOffset {
  const current = angularSweep(input, input.figure, grid);
  const mix = input.figureMix === undefined ? 1 : clamp01(input.figureMix);
  if (
    input.previousFigure === undefined ||
    input.previousFigure === input.figure ||
    mix >= 1
  ) {
    return current;
  }
  const previous = angularSweep(input, input.previousFigure, grid);
  return {
    panDeg: lerp(previous.panDeg, current.panDeg, mix),
    tiltDeg: lerp(previous.tiltDeg, current.tiltDeg, mix),
  };
}

function angularSweep(
  input: MobileAimInput,
  kind: MovementKind,
  grid: MusicalGrid,
): AngularOffset {
  const figure = mobileFigure(kind, input.frame, input.fixture.role === "accent");
  if (figure === "saut") return { panDeg: 0, tiltDeg: 0 };
  // Hors trio, une zone morte est une consigne de sécurité : on garde la
  // figure repliée d'origine, qui ne quitte jamais la zone utile. Au trio, le
  // balayage reste actif et n'est réduit que si son arc entre dans le disque.
  if (input.patch.zone.dead !== null && !isTrioInput(input)) {
    return { panDeg: 0, tiltDeg: 0 };
  }
  const frame = input.frame;
  const beatSec = beatPeriodSecOf(frame);
  const cycleBeats = Math.max(1, grid.meter * angularCycleBars(frame));
  const periodSec = Math.max(0.25, cycleBeats * beatSec);
  const angularRate = (2 * Math.PI) / periodSec;
  const panCap = (TUNING.panMaxSpeedDegPerSec * TUNING.mobileAngularSpeedSafety) / angularRate;
  const tiltCap =
    (TUNING.tiltMaxSpeedDegPerSec * TUNING.mobileAngularSpeedSafety) / angularRate;
  let intensity = angularIntensity(input);
  if (input.deviceCount === 2 && input.fixture.role !== "accent") {
    // En duo, le balayage suit la main : le meneur balaie, le répondant tient
    // sa cible jusqu'à son tour.
    intensity *= clamp01(
      duoLeadWeight(input.deviceIndex, grid.beats, { meterBeats: grid.meter }),
    );
  } else if (isTrioInput(input) && input.fixture.role !== "accent") {
    // Au trio, la main tourne sur les trois rangs : seule la tête de service
    // balaie, les deux autres tiennent leur cible jusqu'à leur passage.
    intensity *= clamp01(
      rotationLeadWeight(trioSlotOf(input), 3, grid.beats, { meterBeats: grid.meter }),
    );
  }
  if (intensity <= 1e-6) return { panDeg: 0, tiltDeg: 0 };
  const panAmp = Math.min(TUNING.mobileAngularPanAmplitudeDeg, panCap) * intensity;
  const tiltAmp = Math.min(TUNING.mobileAngularTiltAmplitudeDeg, tiltCap) * intensity;

  let phase = (2 * Math.PI * grid.beats) / cycleBeats;
  if (isTrioInput(input)) {
    // Trois phases symétriques : -2/3 tour, centre, +2/3 tour.
    phase += trioPhaseOffset(trioRankOf(input));
  } else {
    const side = physicalSide(input);
    if (side > 0) phase += Math.PI * 0.5;
    if (input.deviceCount >= 3) {
      phase += (input.deviceIndex / input.deviceCount) * Math.PI * 2;
    }
  }
  const wave = Math.sin(phase);
  return {
    panDeg: wave * panAmp,
    tiltDeg: wave * tiltAmp * TUNING.mobileAngularTiltShare,
  };
}

/** Durée du cycle angulaire en mesures : la montée accélère le balayage. */
function angularCycleBars(frame: FrameState): number {
  if (isDropContext(frame)) return 2;
  if (frame.scene.role === "montee") return 1;
  return TUNING.mobileAngularCycleBars;
}

/** Intensité du balayage angulaire selon la section et les enveloppes. */
function angularIntensity(input: MobileAimInput): number {
  const frame = input.frame;
  const build = clamp01(frame.build);
  const rest = clamp01(frame.rest ?? 0);
  const withdrawal = clamp01(frame.withdrawal ?? 0);
  const role = frame.scene.role;
  if (isDropContext(frame)) {
    // Pendant un drop, le balayage ne dépend ni de la figure, ni de l'arc, ni
    // du profil : le snap et son afterglow restent identiques d'une partition
    // à l'autre tant que le drop est actif.
    const dropIntensity = (1 - 0.5 * rest) * (1 - 0.35 * withdrawal);
    return clamp01(dropIntensity * boundaryEnvelope(frame));
  }
  let intensity: number;
  if (role === "intro") intensity = 0.45;
  else if (role === "couplet") intensity = 0.6;
  else if (role === "refrain") intensity = 0.88;
  else if (role === "montee") intensity = 0.55 + 0.45 * build;
  else if (role === "finale") intensity = 0.82;
  else intensity = 0.66;
  const arc = input.arc ?? null;
  if (arc !== null && input.fixture.role !== "accent") {
    const motion = Number.isFinite(arc.motion) ? clamp01(arc.motion) : 1;
    intensity *= TUNING.arcMotionFloor + (1 - TUNING.arcMotionFloor) * motion;
  }
  intensity *= 1 - 0.5 * rest;
  intensity *= 1 - 0.35 * withdrawal;
  // Le show sur toile garde ses faisceaux dans le plan de l'écran : le
  // balayage ample s'efface quand le refrain ou un retrait y ramène la tête.
  if (input.fixture.role !== "accent" && patchHasScreen(input)) {
    const screenWeight = prefersScreen(input)
      ? 1
      : Math.max(clamp01(frame.chorus ?? 0), withdrawal);
    intensity *= 1 - screenWeight;
  }
  intensity *= boundaryEnvelope(frame);
  return clamp01(intensity);
}

/**
 * Profil trio : même prédicat canonique que le patch complet. Le drapeau
 * explicite fourni par le directeur évite de relire la salle à chaque appel.
 */
function isTrioInput(input: MobileAimInput): boolean {
  if (input.deviceCount !== 3) return false;
  if (input.trio === false) return false;
  // Le drapeau explicite ne peut qu'activer un trio déjà valide : le patch
  // complet reste la source de vérité (trois washes mobiles, scanners comptés).
  return trioProfileFor(input.patch) !== null;
}

/**
 * Décalage angulaire d'un rang du trio, en radians.
 *
 * Trois rangs -1, 0, +1 reçoivent trois phases régulièrement espacées à 120°,
 * symétriques autour de la phase du centre. L'écart minimal sur le cercle vaut
 * 2π/3, toujours au-dessus du seuil de collision π/3.
 */
export function trioPhaseOffset(rank: number): number {
  return clamp(rank, -1, 1) * ((2 * Math.PI) / 3);
}

/** Rang 0..2 (gauche, centre, droite) de la tête dans la rotation trio. */
function trioSlotOf(input: MobileAimInput): number {
  return Math.round(clamp(trioRankOf(input), -1, 1)) + 1;
}

/** Rang latéral du trio : rang du profil, puis repli déterministe sur l'ordre. */
function trioRankOf(input: MobileAimInput): number {
  if (
    input.trioRank !== undefined &&
    Number.isFinite(input.trioRank)
  ) {
    return input.trioRank;
  }
  if (isTrioInput(input)) {
    const rank = rigProfile(input.patch).lateralRanks?.[input.fixture.id];
    if (rank !== undefined && Number.isFinite(rank)) return rank;
  }
  return lateralRankFor(input.deviceIndex, 3);
}

/** Côté physique de l'appareil, indépendant de la couche et de ses équipes. */
function physicalSide(input: MobileAimInput): -1 | 0 | 1 {
  if (isTrioInput(input)) {
    const rank = trioRankOf(input);
    if (rank < -1e-9) return -1;
    if (rank > 1e-9) return 1;
    return 0;
  }
  const lateral = input.lateral;
  if (lateral !== undefined && Number.isFinite(lateral) && Math.abs(lateral) > 0.1) {
    return lateral < 0 ? -1 : 1;
  }
  if (input.deviceCount > 1) return input.deviceIndex % 2 === 0 ? -1 : 1;
  return -1;
}

/** Applique le balayage à la pose de base, borné dans la course avec marge. */
function applyAngularSweep(
  base: MobilePose,
  fixture: Fixture,
  sweep: AngularOffset,
): MobilePose {
  if (Math.abs(sweep.panDeg) < 1e-9 && Math.abs(sweep.tiltDeg) < 1e-9) return base;
  const orientation = fixture.placement.orientation;
  const panBounds = axisMotorBounds(orientation, "pan");
  const tiltBounds = axisMotorBounds(orientation, "tilt");
  const margin = TUNING.mobileAngularMarginDeg;
  const marginPan = Math.min(margin, Math.max(0, panBounds.spanDeg / 2 - 0.5));
  const marginTilt = Math.min(margin, Math.max(0, tiltBounds.spanDeg / 2 - 0.5));
  const rawPan = base.panMotorDeg + sweep.panDeg;
  let panMotorDeg: number;
  if (panBounds.spanDeg >= 360) {
    // Une course d'au moins un tour est un cercle : le balayage est replié
    // dans la plage près de la position de base, sans butée ni couture.
    const wrapped = panBounds.minDeg + modulo(rawPan - panBounds.minDeg, 360);
    if (panBounds.spanDeg <= 360 + 1e-6) {
      panMotorDeg = wrapped;
    } else {
      let best = wrapped;
      for (
        let candidate = wrapped + 360;
        candidate <= panBounds.maxDeg + 1e-9;
        candidate += 360
      ) {
        if (Math.abs(candidate - rawPan) < Math.abs(best - rawPan)) best = candidate;
      }
      panMotorDeg = clamp(best, panBounds.minDeg, panBounds.maxDeg);
    }
  } else {
    panMotorDeg = clamp(rawPan, panBounds.minDeg + marginPan, panBounds.maxDeg - marginPan);
  }
  return {
    ...base,
    panMotorDeg,
    tiltMotorDeg: clamp(
      base.tiltMotorDeg + sweep.tiltDeg,
      tiltBounds.minDeg + marginTilt,
      tiltBounds.maxDeg - marginTilt,
    ),
  };
}

/**
 * Réduit le balayage angulaire d'un trio pour que son arc reste hors du disque
 * mort.
 *
 * Le point balayé est suivi sur le rayon de la cible de base, à facteur
 * d'amplitude croissant. Dès que l'arc entre dans le disque élargi de la marge
 * de sécurité, l'amplitude est ramenée par dichotomie au dernier facteur sûr,
 * puis adoucie : la cible retombe en douceur vers la pose non balayée au lieu
 * de sauter d'un côté du disque à l'autre. Un disque décalé loin de l'arc ne
 * change donc rien au balayage.
 */
function limitTrioSweepToDead(
  fixture: Fixture,
  base: MobilePose,
  sweep: AngularOffset,
  zone: AimZone,
): AngularOffset {
  const dead = zone.dead;
  if (
    dead === null ||
    (Math.abs(sweep.panDeg) < 1e-9 && Math.abs(sweep.tiltDeg) < 1e-9)
  ) {
    return sweep;
  }
  const origin = fixture.placement.position;
  const distance = Math.max(
    0.4,
    Math.hypot(
      base.target.x - origin.x,
      base.target.y - origin.y,
      base.target.z - origin.z,
    ),
  );
  const safeRadius = dead.radius + TUNING.zoneDeadMarginM;
  const pointAt = (factor: number): { x: number; z: number } => {
    const pose = applyAngularSweep(base, fixture, {
      panDeg: sweep.panDeg * factor,
      tiltDeg: sweep.tiltDeg * factor,
    });
    const pan = (pose.panMotorDeg * Math.PI) / 180;
    const tilt = (pose.tiltMotorDeg * Math.PI) / 180;
    const horizontal = Math.cos(tilt) * distance;
    return {
      x: origin.x + Math.sin(pan) * horizontal,
      z: origin.z + Math.cos(pan) * horizontal,
    };
  };
  // Une cible déjà repoussée au bord exact du disque élargi peut osciller de
  // quelques ulps autour de ce rayon : la tolérance évite de la déclarer
  // dangereuse par erreur et de couper le balayage sur un arc tangent.
  const safe = (point: { x: number; z: number }): boolean =>
    Math.hypot(point.x - dead.center.x, point.z - dead.center.z) >= safeRadius - 1e-6;
  if (!safe(pointAt(0))) return { panDeg: 0, tiltDeg: 0 };
  const samples = 24;
  let previous = 0;
  for (let index = 1; index <= samples; index += 1) {
    const factor = index / samples;
    if (safe(pointAt(factor))) {
      previous = factor;
      continue;
    }
    let low = previous;
    let high = factor;
    for (let iteration = 0; iteration < 20; iteration += 1) {
      const mid = (low + high) / 2;
      if (safe(pointAt(mid))) low = mid;
      else high = mid;
    }
    const scale = smootherstep(clamp01(low));
    if (scale <= 1e-9) return { panDeg: 0, tiltDeg: 0 };
    return { panDeg: sweep.panDeg * scale, tiltDeg: sweep.tiltDeg * scale };
  }
  return sweep;
}

/** Plan cinématique d'une figure pour la tête évaluée. */
interface FigurePlan {
  amplitudeScale: number;
  cycleStretch: number;
  anchor: Point3;
}

/** Point 3D visé par une tête mobile, avant conversion en pan/tilt. */
export function mobileAimTarget(input: MobileAimInput): Point3 {
  const { frame } = input;
  const grid = musicalGrid(frame);
  const pool = reachablePoints(input);
  const current = figureTargetFor(input, pool, input.figure, grid, input.layer ?? null);
  let normal = current.normal;
  let snap = current.snap;

  const mix = input.figureMix === undefined ? 1 : clamp01(input.figureMix);
  if (
    input.previousFigure !== undefined &&
    input.previousFigure !== input.figure &&
    mix < 1
  ) {
    const previousLayer =
      input.previousLayer === undefined ? (input.layer ?? null) : input.previousLayer;
    const previous = figureTargetFor(
      input,
      pool,
      input.previousFigure,
      grid,
      previousLayer,
    );
    const eased = smootherstep(mix);
    normal = lerpPoint(previous.normal, normal, eased);
    snap = lerpPoint(previous.snap, snap, eased);
  }
  const bias = monteeBuildBias(input);
  normal = { x: normal.x + bias.x, y: normal.y, z: normal.z + bias.z };
  snap = { x: snap.x + bias.x, y: snap.y, z: snap.z + bias.z };
  const fade = boundaryEnvelope(frame);
  let boundaryAnchor: Point3 | null = null;
  if (fade < 1 - 1e-9) {
    boundaryAnchor = stableBoundaryAnchor(
      input.fixture,
      zoneCenterPoint(input.patch.zone),
      TUNING.mobilePointMarginDeg,
    );
    // Le fondu de frontière n'efface que la figure normale : le snap de drop
    // reste net même quand le cue démarre après un autre cue ou une scène.
    normal = lerpPoint(boundaryAnchor, normal, fade);
  }
  let snapTarget = snap;
  if (boundaryAnchor !== null) {
    const attack = dropSnapAttackWeight(input);
    snapTarget = lerpPoint(boundaryAnchor, snapTarget, attack);
  }
  const rawTarget =
    current.snapWeight > 0
      ? lerpPoint(normal, snapTarget, smootherstep(clamp01(current.snapWeight)))
      : normal;
  // Un scanner reste sur le plan de la zone au sol : même une figure de
  // plafond ou une hélice ne doit pas lever son faisceau vers les murs.
  const scannerTarget =
    input.fixture.category === "scanner"
      ? { ...rawTarget, y: input.patch.zone.height }
      : rawTarget;
  const target = isTrioInput(input)
    ? constrainTrioTarget(scannerTarget, input.patch)
    : scannerTarget;
  const fitted = fitPointToReach(
    input.fixture,
    target,
    anchorPoint(input),
    TUNING.mobilePointMarginDeg,
  );
  // Le repli de portée peut rapprocher la cible de l'ancre : on remet la
  // cible finale du trio hors de la zone morte et dans la salle.
  return isTrioInput(input) ? constrainTrioTarget(fitted, input.patch) : fitted;
}

/**
 * Contraint une cible composée du trio : dans la salle avec marge, puis hors
 * du disque mort élargi, puis de nouveau dans la salle.
 *
 * La zone morte est testée après le bornage de salle pour que le bord d'un mur
 * ne renvoie jamais la cible dans le disque ; les points d'écran, de mur et de
 * plafond restent libres, seule la salle les borne.
 */
function constrainTrioTarget(point: Point3, patch: Patch): Point3 {
  const bounded = clampToRoom(point, patch.room, TRIO_ROOM_MARGIN_M);
  const pushed = pushOutOfDead({ x: bounded.x, z: bounded.z }, patch.zone);
  return clampToRoom(
    { x: pushed.x, y: bounded.y, z: pushed.z },
    patch.room,
    TRIO_ROOM_MARGIN_M,
  );
}

/** Décalage de montée, appliqué après le repli du plan de vitesse. */
function monteeBuildBias(input: MobileAimInput): { x: number; z: number } {
  if (input.frame.scene.role !== "montee") return { x: 0, z: 0 };
  const build = clamp01(input.frame.build);
  const side = sideOf(input, null);
  return { x: 0, z: side * build * input.patch.room.depth * TUNING.mobileBuildPanShare };
}

/**
 * Fondu déterministe aux frontières de cue ou de scène.
 *
 * La cible converge vers une ancre commune de la zone au début et à la fin
 * d'un cue : un changement de cue, de rôle, de morceau ou de séquence ne peut
 * donc pas produire de saut angulaire à la frontière. La chanson commence sans
 * fondu d'entrée pour ne pas figer son ouverture.
 */
function boundaryEnvelope(frame: FrameState): number {
  const time = frame.t;
  if (!Number.isFinite(time)) return 1;
  const baseFadeSec = TUNING.mobileBoundaryFadeBeats * beatPeriodSecOf(frame);
  const cue = frame.cue;
  if (cue === undefined) {
    // Sans partition, la scène de la frame porte encore ses propres bornes :
    // les frontières de scène restent donc adoucies de la même façon.
    const start = frame.scene.start;
    const end = frame.scene.end;
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      !(end > start) ||
      time > end + 1e-9
    ) {
      return 1;
    }
    const fadeSec = Math.max(
      TUNING.mobileBoundaryMinFadeSec,
      Math.min(
        baseFadeSec,
        Math.max(1e-6, end - start) * TUNING.mobileBoundaryFadeMaxShare,
      ),
    );
    let factor = start > 1e-6 ? Math.min(1, (time - start) / fadeSec) : 1;
    factor = Math.min(factor, (end - time) / fadeSec);
    return smootherstep(clamp01(factor));
  }
  const start = cue.start;
  const end = cue.end;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    !(end > start) ||
    time > end + 1e-9
  ) {
    return 1;
  }
  // Un cue ou une scène court ne doit pas être entièrement mangé par un fondu
  // de quatre temps : le fondu est plafonné à un quart de sa durée.
  const cueFadeSec = Math.max(
    TUNING.mobileBoundaryMinFadeSec,
    Math.min(
      baseFadeSec,
      Math.max(1e-6, end - start) * TUNING.mobileBoundaryFadeMaxShare,
    ),
  );
  // Un cue qui démarre après le début du morceau ou après un autre cue reçoit
  // son fondu d'entrée depuis l'ancre commune. Le tout premier instant du
  // morceau (t = 0) garde une ouverture nette, notamment pour laisser claquer
  // le snap d'un drop qui commence au premier temps.
  let factor = start > 1e-6 ? Math.min(1, (time - start) / cueFadeSec) : 1;
  factor = Math.min(factor, (end - time) / cueFadeSec);

  const sceneStart = frame.scene.start;
  const sceneEnd = frame.scene.end;
  const sceneDuration =
    Number.isFinite(sceneStart) && Number.isFinite(sceneEnd) && sceneEnd > sceneStart
      ? sceneEnd - sceneStart
      : NaN;
  const sceneFadeSec = Number.isFinite(sceneDuration)
    ? Math.max(
        TUNING.mobileBoundaryMinFadeSec,
        Math.min(
          baseFadeSec,
          Math.max(1e-6, sceneDuration) * TUNING.mobileBoundaryFadeMaxShare,
        ),
      )
    : cueFadeSec;
  if (
    Number.isFinite(sceneStart) &&
    sceneStart > start + 1e-6 &&
    sceneStart < end - 1e-6 &&
    time >= sceneStart - 1e-9
  ) {
    factor = Math.min(factor, (time - sceneStart) / sceneFadeSec);
  }
  // Ferme aussi la scène précédente : sans ce fondu de sortie, le passage à
  // une scène suivante sauterait de la figure courante vers l'ancre d'entrée.
  if (
    Number.isFinite(sceneEnd) &&
    sceneEnd < end - 1e-6 &&
    sceneEnd > start + 1e-6
  ) {
    factor = Math.min(factor, (sceneEnd - time) / sceneFadeSec);
  }
  return smootherstep(clamp01(factor));
}

/**
 * Cible complète d'une figure pour une couche donnée.
 *
 * Chaque figure est menée jusqu'à sa modulation de couche, sa forme de scène et
 * son arc : le fondu entre deux looks mélange donc deux cibles complètes, et
 * reste continu au passage d'une couche compilée à la suivante.
 */
interface FigureTargets {
  normal: Point3;
  snap: Point3;
  snapWeight: number;
}

function figureTargetFor(
  input: MobileAimInput,
  pool: readonly ReachablePoint[],
  kind: MovementKind,
  grid: MusicalGrid,
  layer: CueMovementLayer | null,
): FigureTargets {
  const { frame } = input;
  const accent = input.fixture.role === "accent";
  const baseFigure = mobileFigure(kind, frame, accent);
  const snapWeight = dropSnapWeight(input);
  const plans = new Map<string, FigurePlan>();
  const normal = composeFigureTarget(input, pool, kind, baseFigure, grid, layer, plans);
  if (snapWeight <= 0) {
    return { normal, snap: normal, snapWeight };
  }
  // Le snap de drop est prioritaire sur la figure tirée, puis la figure
  // normale revient progressivement pendant l'afterglow : la transition ne
  // saute pas d'une pose à l'autre. Le mélange final avec la figure normale
  // est fait après le fondu de frontière pour ne pas effacer ce snap.
  const snap = composeFigureTarget(input, pool, kind, "saut", grid, layer, plans);
  return { normal, snap, snapWeight };
}

function composeFigureTarget(
  input: MobileAimInput,
  pool: readonly ReachablePoint[],
  kind: MovementKind,
  figure: MobileFigure,
  grid: MusicalGrid,
  layer: CueMovementLayer | null,
  plans: Map<string, FigurePlan>,
): Point3 {
  const key = `${kind}|${figure}`;
  let plan = plans.get(key);
  if (plan === undefined) {
    plan =
      figure === "saut"
        ? { anchor: anchorPoint(input), amplitudeScale: 1, cycleStretch: 1 }
        : planFigure(input, pool, kind, figure, grid, layer);
    plans.set(key, plan);
  }
  const raw = composeTarget(
    input,
    pool,
    kind,
    figure,
    grid,
    layer,
    undefined,
    plan.cycleStretch,
  );
  return scaleToPlan(raw, plan);
}

/**
 * Cible complète non encore repliée par le plan cinématique.
 *
 * Elle enchaîne figure, chant, duo, troupe, toile, couche compilée, forme de
 * scène et arc. Le plan échantillonne cette composition entière pour que la
 * couche, la forme et l'arc ne s'ajoutent pas après coup à une vitesse déjà
 * plafonnée.
 */
function composeTarget(
  input: MobileAimInput,
  pool: readonly ReachablePoint[],
  kind: MovementKind,
  figure: MobileFigure,
  grid: MusicalGrid,
  layer: CueMovementLayer | null,
  cycleOverride?: number,
  extraStretch = 1,
): Point3 {
  const { frame } = input;
  const accent = input.fixture.role === "accent";
  let target = figureAimRaw(
    input,
    pool,
    kind,
    figure,
    grid,
    false,
    cycleOverride,
    layer,
    extraStretch,
  );

  const chorus =
    frame.chorus !== undefined && Number.isFinite(frame.chorus) ? clamp01(frame.chorus) : 0;
  const alreadyScreen = prefersScreen(input);
  if (
    patchHasScreen(input) &&
    chorus > 0.01 &&
    !alreadyScreen &&
    figure !== "saut"
  ) {
    const screen = figureAimRaw(
      input,
      pool,
      kind,
      figure,
      grid,
      true,
      cycleOverride,
      layer,
      extraStretch,
    );
    const blend = chorus * TUNING.chorusShowBlend;
    const anchor = anchorPoint(input);
    const motionScale = 1 - (1 - TUNING.chorusMotionScale) * blend;
    const kept = lerpPoint(anchor, target, motionScale);
    target = lerpPoint(kept, screen, blend);
  }

  if (input.deviceCount === 2 && !accent && figure !== "saut") {
    const callResponse = duoLeadWeight(input.deviceIndex, grid.beats, {
      meterBeats: grid.meter,
    });
    const active = activeLayer(input, layer);
    const lead =
      active === null
        ? callResponse
        : clamp01(callResponse + (active.leader ? 0.06 : -0.06) * leaderPulse(active));
    const responder = duoResponderTarget(input, pool, grid, kind, figure, layer);
    target = lerpPoint(responder, target, lead);
  }
  if (input.deviceCount >= 3 && !accent && figure !== "saut") {
    target = troupeTarget(input, pool, kind, figure, target, layer, grid);
  }
  if (
    patchHasScreen(input) &&
    figure !== "saut" &&
    (prefersScreen(input) || chorus >= 0.999)
  ) {
    target = isTrioInput(input)
      ? clampToScreenQuad(target, input.patch.screen)
      : clampToScreen(target, input.patch);
  }
  if (figure !== "saut") target = applyLayer(target, input, layer);
  target = shapeTarget(target, input, figure, grid);
  return applyArc(target, input, figure);
}

/** Ramène un point visé sur le plan de la toile, dans ses bords. */
function clampToScreen(point: Point3, patch: Patch): Point3 {
  const screen = patch.screen;
  const yaw = (screen.yawDeg * Math.PI) / 180;
  const right = { x: Math.cos(yaw), z: -Math.sin(yaw) };
  const dx = point.x - screen.center.x;
  const dz = point.z - screen.center.z;
  const lateral = dx * right.x + dz * right.z;
  const halfWidth = Math.max(0, screen.width / 2);
  const clamped = clamp(lateral, -halfWidth, halfWidth);
  return {
    x: screen.center.x + right.x * clamped,
    y: screen.center.y,
    z: screen.center.z + right.z * clamped,
  };
}

/**
 * Durée d'un cycle de la figure, lue dans la couche compilée si elle existe.
 *
 * Le cycle de base est aligné sur la mesure réelle (3 ou 4 temps) ; la couche
 * ne fournit qu'un facteur entier (repos, respiration) et son décalage de phase.
 * Un cycle étiré ralentit donc sans jamais sauter de 1/étirement à zéro.
 */
function cycleFor(
  input: MobileAimInput,
  figure: MobileFigure,
  grid: MusicalGrid,
  extraStretch = 1,
  layerOverride?: CueMovementLayer | null,
): number {
  const layer = activeLayer(input, layerOverride);
  const plannedStretch = Math.max(1, finiteOr(extraStretch, 1));
  const factor = layer !== null ? Math.max(1, finiteOr(layer.cycleFactor, 1)) : 1;
  const currentCycle = cycleBeatsFor(input.frame, figure) * factor;
  if (layer !== null && Number.isFinite(layer.phase)) {
    const stretch = Math.max(1, finiteOr(layer.cycleStretch, 1)) * plannedStretch;
    // Le décalage de phase de la couche est mesuré sur son propre cycle
    // compilé ; on le ramène en décalage constant par rapport au cycle de rôle
    // courant pour que la demi-mesure de montée ne soit pas annulée.
    const layerCycle =
      layer.cycleBeats !== undefined &&
      Number.isFinite(layer.cycleBeats) &&
      layer.cycleBeats > 0
        ? layer.cycleBeats
        : currentCycle;
    const baseWrapped = wrap01(grid.beats / layerCycle);
    const offset = wrap01(layer.phase - baseWrapped);
    return grid.beats / (currentCycle * stretch) + offset;
  }
  return grid.beats / (currentCycle * plannedStretch);
}

/** Couche de mouvement réellement applicable : un accent garde ses sauts. */
function activeLayer(
  input: MobileAimInput,
  layerOverride?: CueMovementLayer | null,
): CueMovementLayer | null {
  const layer = layerOverride === undefined ? (input.layer ?? null) : layerOverride;
  if (layer === null || layer.active === false) return null;
  if (input.fixture.role === "accent") return null;
  return layer;
}

/**
 * Modulations de la couche compilée : amplitude, cible, poids, meneur.
 *
 * Le parcours de la bibliothèque de points reste la base ; la couche le replie
 * à son amplitude planifiée puis le mélange à sa cible normalisée. Le meneur
 * suit davantage la cible du groupe que son répondant.
 */
function applyLayer(
  target: Point3,
  input: MobileAimInput,
  layerOverride?: CueMovementLayer | null,
): Point3 {
  const layer = activeLayer(input, layerOverride);
  if (layer === null) return target;
  const anchor = anchorPoint(input);
  const fitted = Number.isFinite(layer.amplitudeScale)
    ? clamp01(layer.amplitudeScale)
    : 1;
  // Une amplitude nulle laisse la figure de base se figer sur l'ancre : un
  // petit plancher la maintient en mouvement, sans déformer les autres valeurs.
  const amplitude = fitted === 0 ? TUNING.mobileLayerAmplitudeFloor : fitted;
  const scaled = lerpPoint(anchor, target, amplitude);
  const layerPoint = spatialTargetPoint(
    zoneCenterPoint(input.patch.zone),
    layer.target,
    input.patch.zone.area.radius,
    input.patch.room.height,
  );
  const weight = Number.isFinite(layer.weight) ? clamp01(layer.weight) : 1;
  // Le meneur pèse un peu plus que le répondant sans bascule binaire : la
  // primitive change de meneur en cours de figure, et un écart trop grand
  // ferait sauter la cible à cet instant.
  const leaderScale = smoothLeaderScale(layer);
  const mix = clamp01(TUNING.mobileLayerMix * weight * leaderScale);
  return lerpPoint(scaled, layerPoint, mix);
}

/**
 * Facteur de meneur lissé.
 *
 * Le drapeau `leader` d'une primitive bascule par paliers (opposition, split) :
 * l'appliquer directement ferait sauter la cible au moment de la bascule. On
 * pondère l'écart par une fenêtre nulle aux quarts de cycle, là où les
 * primitives échangent leur meneur, pour que la main passe sans saut.
 */
function smoothLeaderScale(layer: CueMovementLayer): number {
  const pulse = leaderPulse(layer);
  return layer.leader ? 1 : 1 - 0.1 * pulse;
}

function leaderPulse(layer: CueMovementLayer): number {
  // Le poids d'une primitive part du plancher chaseFloor : on le renormale pour
  // que la bascule de meneur, qui arrive au milieu de course, annule l'écart.
  const weight = Number.isFinite(layer.weight) ? clamp01(layer.weight) : 1;
  const floor = clamp01(TUNING.chaseFloor);
  if (floor >= 1 - 1e-9) return Math.abs(2 * weight - 1);
  const normalized = clamp01((weight - floor) / (1 - floor));
  return Math.abs(2 * normalized - 1);
}

/**
 * Arc dramatique : le focus décide où regarder, le mouvement dose l'écart.
 *
 * Le focus sol ramène les faisceaux vers le sol de la zone et resserre le
 * parcours ; le focus écran ancre une part du geste sur la toile ; le focus
 * salle garde le parcours complet dans la zone.
 */
function applyArc(point: Point3, input: MobileAimInput, figure: MobileFigure): Point3 {
  const arc = input.arc ?? null;
  if (arc === null || input.fixture.role === "accent" || figure === "saut") return point;
  const { patch } = input;
  const motion = Number.isFinite(arc.motion) ? clamp01(arc.motion) : 1;
  const toFloor = arc.focus === "sol";
  const toScreen = arcScreenWeight(input, arc);
  const baseMotion = TUNING.arcMotionFloor + (1 - TUNING.arcMotionFloor) * motion;
  let salleMotion = baseMotion;
  if (toFloor) salleMotion *= TUNING.arcFocusSolMotionScale;
  const screenMotion = salleMotion * TUNING.arcFocusScreenMotionScale;
  const motionScale = lerp(salleMotion, screenMotion, toScreen);
  const zoneAnchor = zoneCenterPoint(patch.zone);
  const screenAnchor = screenFocusPoint(input);
  const anchor = lerpPoint(zoneAnchor, screenAnchor, toScreen);
  let shaped = lerpPoint(anchor, point, motionScale);
  if (toScreen > 1e-9) {
    shaped = lerpPoint(shaped, screenAnchor, TUNING.arcFocusScreenBlend * toScreen);
  } else if (toFloor) {
    const floorY = Math.min(patch.room.height, patch.zone.height);
    shaped = { x: shaped.x, y: floorY + (shaped.y - floorY) * 0.25, z: shaped.z };
  }
  return shaped;
}

/**
 * Poids continu du focus écran.
 *
 * L'arc bascule d'un focus salle à écran par un seuil : en montée, ce seuil
 * ferait sauter la cible des lyres. On étale donc le focus écran sur une plage
 * de build, tout en gardant le même poids 1 pour les autres rôles.
 */
function arcScreenWeight(input: MobileAimInput, arc: LightArc): number {
  if (!patchHasScreen(input) || prefersScreen(input)) return 0;
  if (input.frame.scene.role === "montee") {
    // L'arc vise l'écran en fin de montée, mais les lyres gardent leur geste de
    // salle qui porte l'accélération du cycle demi-mesure.
    return 0;
  }
  return arc.focus === "ecran" ? 1 : 0;
}

/** Point de toile visé par une tête au focus écran, réparti sur sa largeur. */
function screenFocusPoint(input: MobileAimInput): Point3 {
  const screen = input.patch.screen;
  const count = Math.max(1, input.deviceCount);
  if (isTrioInput(input)) {
    // Trois couloirs gauche, centre, droite lus sur le quadrilatère réel : la
    // marge du helper garantit qu'ils restent dans l'écran même tourné,
    // décalé ou réduit.
    const lane = clamp(trioRankOf(input), -1, 1);
    return screenQuadPoint(screen, lane * TUNING.showSpreadRatio, 0);
  }
  const lane = count === 1 ? 0 : (input.deviceIndex / (count - 1)) * 2 - 1;
  const yaw = (screen.yawDeg * Math.PI) / 180;
  const offset = (lane * screen.width * TUNING.showSpreadRatio) / 2;
  return {
    x: screen.center.x + Math.cos(yaw) * offset,
    y: screen.center.y,
    z: screen.center.z - Math.sin(yaw) * offset,
  };
}

/** Planifie une figure sur un cycle complet, à conditions de frame constantes. */
function planFigure(
  input: MobileAimInput,
  pool: readonly ReachablePoint[],
  kind: MovementKind,
  figure: MobileFigure,
  grid: MusicalGrid,
  layer: CueMovementLayer | null,
): FigurePlan {
  const anchor = anchorPoint(input);
  const samples: Point3[] = [];
  const count = Math.max(8, Math.round(TUNING.mobilePlanSamples));
  for (let index = 0; index < count; index += 1) {
    samples.push(
      composeTarget(
        input,
        pool,
        kind,
        figure,
        grid,
        layer,
        index / count,
        1,
      ),
    );
  }
  const trajectory = planMobileTrajectory(
    input.fixture,
    anchor,
    samples,
    figurePeriodSec(input, figure, layer),
    TUNING.mobilePointMarginDeg,
  );
  return {
    anchor: trajectory.anchor,
    amplitudeScale: trajectory.amplitudeScale,
    cycleStretch: trajectory.cycleStretch,
  };
}

function figurePeriodSec(
  input: MobileAimInput,
  figure: MobileFigure,
  layerOverride?: CueMovementLayer | null,
): number {
  const beatSec = beatPeriodSecOf(input.frame);
  const layer = activeLayer(input, layerOverride);
  const factor = layer !== null ? Math.max(1, finiteOr(layer.cycleFactor, 1)) : 1;
  const currentCycle = cycleBeatsFor(input.frame, figure) * factor;
  if (layer !== null && Number.isFinite(layer.phase)) {
    const stretch = Math.max(1, finiteOr(layer.cycleStretch, 1));
    return Math.max(TUNING.movementMinFigurePeriodSec, currentCycle * stretch * beatSec);
  }
  return Math.max(TUNING.movementMinFigurePeriodSec, currentCycle * beatSec);
}

function figureAimRaw(
  input: MobileAimInput,
  pool: readonly ReachablePoint[],
  kind: MovementKind,
  figure: MobileFigure,
  grid: MusicalGrid,
  forceScreen: boolean,
  cycleOverride?: number,
  layer?: CueMovementLayer | null,
  extraStretch = 1,
): Point3 {
  if (input.frame.scene.role === "montee" && figure !== "saut" && !forceScreen) {
    const low = pathTarget(
      input,
      pool,
      kind,
      figure,
      grid,
      false,
      ["zone"],
      cycleOverride,
      layer,
      extraStretch,
    );
    const high = pathTarget(
      input,
      pool,
      kind,
      figure,
      grid,
      false,
      ["plafond", "ecran", "mur"],
      cycleOverride,
      layer,
      extraStretch,
    );
    return lerpPoint(low, high, 0.05 + 0.95 * clamp01(input.frame.build));
  }
  const point = pathTarget(
    input,
    pool,
    kind,
    figure,
    grid,
    forceScreen,
    undefined,
    cycleOverride,
    layer,
    extraStretch,
  );
  if (!forceScreen) return point;
  return isTrioInput(input)
    ? clampToScreenQuad(point, input.patch.screen)
    : clampToScreen(point, input.patch);
}

function scaleToPlan(point: Point3, plan: FigurePlan | undefined): Point3 {
  if (plan === undefined) return point;
  const scale = clamp01(plan.amplitudeScale);
  if (scale >= 1 - 1e-9) return point;
  return {
    x: plan.anchor.x + (point.x - plan.anchor.x) * scale,
    y: plan.anchor.y + (point.y - plan.anchor.y) * scale,
    z: plan.anchor.z + (point.z - plan.anchor.z) * scale,
  };
}

/** Grille minimale d'un duo : la mesure suffit à caler les échanges. */
export interface DuoLeadGrid {
  meterBeats?: number;
}

/**
 * Poids de meneur périodique d'un créneau parmi `slotCount`, avec passage de
 * main progressif.
 *
 * Chaque meneur tient deux mesures (8 temps en 4/4, 6 en 3/4) puis la main
 * passe en fondu sur le dernier quart de la durée tenue, pour arriver sur la
 * frontière de mesure suivante. Les échanges tombent donc sur la grille réelle,
 * jamais sur un cycle fixe de 16 temps. Le poids des créneaux voisins est
 * complémentaire pendant la transition et la somme des poids vaut toujours 1.
 */
export function rotationLeadWeight(
  slotIndex: number,
  slotCount: number,
  beats: number,
  grid?: DuoLeadGrid,
): number {
  const count = Math.max(1, Math.round(slotCount));
  if (count <= 1) return 1;
  const slot = modulo(Math.round(slotIndex), count);
  const meter =
    grid?.meterBeats !== undefined &&
    Number.isFinite(grid.meterBeats) &&
    grid.meterBeats >= 1
      ? Math.max(1, Math.round(grid.meterBeats))
      : 4;
  const unit = 2 * meter;
  const span = count * unit;
  const transition = Math.min(meter, Math.max(1, unit * 0.25));
  if (count === 2) {
    // Le duo garde ses opérations d'origine au bit près : la formule générique
    // ci-dessous dérive d'un ulp sur les fractions non entières.
    const phase = modulo(beats, span);
    let first: number;
    if (phase < unit - transition) first = 1;
    else if (phase < unit) {
      first = 1 - smootherstep((phase - (unit - transition)) / transition);
    } else if (phase < span - transition) first = 0;
    else first = smootherstep((phase - (span - transition)) / transition);
    return slot === 0 ? first : 1 - first;
  }
  const phase = modulo(beats, span);
  const local = modulo(phase - slot * unit, span);
  if (local < unit - transition) return 1;
  if (local < unit) {
    return 1 - smootherstep((local - (unit - transition)) / transition);
  }
  if (local < span - transition) return 0;
  return smootherstep((local - (span - transition)) / transition);
}

/**
 * Poids de meneur d'une tête dans un duo, avec passage de main progressif.
 *
 * À deux têtes, le duo garde exactement sa cadence historique : deux mesures
 * par meneur, échange en fondu sur la fin de la durée tenue.
 */
export function duoLeadWeight(
  deviceIndex: number,
  beats: number,
  grid?: DuoLeadGrid,
): number {
  return rotationLeadWeight(deviceIndex, 2, beats, grid);
}

function duoResponderTarget(
  input: MobileAimInput,
  pool: readonly ReachablePoint[],
  grid: MusicalGrid,
  kind: MovementKind,
  figure: MobileFigure,
  layerOverride?: CueMovementLayer | null,
): Point3 {
  const { patch, frame } = input;
  const screenMode =
    patchHasScreen(input) &&
    (frame.scene.role === "refrain" || (frame.chorus ?? 0) > 0.35);
  const side = sideOf(input, layerOverride);
  if (screenMode) {
    const yaw = (patch.screen.yawDeg * Math.PI) / 180;
    const offset = side * patch.screen.width * TUNING.showSpreadRatio * 0.25;
    return {
      x: patch.screen.center.x + Math.cos(yaw) * offset,
      y: patch.screen.center.y,
      z: patch.screen.center.z - Math.sin(yaw) * offset,
    };
  }
  const group = pickGroup(pool, preferredKinds(input, kind, figure, false));
  if (group.length >= 2) {
    const sorted = [...group].sort(
      (a, b) => a.point.position.x - b.point.position.x || compareId(a.point.id, b.point.id),
    );
    const first = sorted[0]!.point.position;
    const last = sorted[sorted.length - 1]!.point.position;
    const primary = side < 0 ? last : first;
    const secondary = side < 0 ? first : last;
    // Le répondeur tient une phrase puis échange sur le dernier quart de la
    // phrase suivante : le mouvement reste lent et calé sur la phrase.
    return alternateBetween(primary, secondary, grid.phraseIndex, grid.phrasePhase);
  }
  const anchor = anchorPoint(input);
  const reach = patch.zone.area.radius * 0.45;
  return {
    x: clamp(
      anchor.x + side * reach,
      -patch.room.width / 2 + 0.1,
      patch.room.width / 2 - 0.1,
    ),
    y: anchor.y,
    z: anchor.z,
  };
}

/**
 * Cible tenue sur un créneau, glissée vers la suivante sur le dernier quart.
 *
 * Le glissement se termine exactement à la frontière du créneau : au passage
 * de créneau, la cible de départ est déjà celle d'arrivée, sans saut.
 */
function alternateBetween(
  first: Point3,
  second: Point3,
  slotIndex: number,
  slotPhase: number,
  holdShare = 0.75,
): Point3 {
  const even = Math.abs(slotIndex % 2) === 0;
  const from = even ? first : second;
  const to = even ? second : first;
  const local = clamp01(slotPhase);
  if (local <= holdShare) return { ...from };
  const travel = smootherstep((local - holdShare) / (1 - holdShare));
  return lerpPoint(from, to, travel);
}

/**
 * Troupe : les équipes se partagent deux pôles complémentaires, le meneur
 * garde la figure complète et ses partenaires se replient vers leur pôle.
 */
function troupeTarget(
  input: MobileAimInput,
  pool: readonly ReachablePoint[],
  kind: MovementKind,
  figure: MobileFigure,
  target: Point3,
  layerOverride: CueMovementLayer | null | undefined,
  grid: MusicalGrid,
): Point3 {
  const layer = activeLayer(input, layerOverride);
  const group = pickGroup(pool, preferredKinds(input, kind, figure, false));
  if (group.length < 2) return target;
  const sorted = [...group].sort(
    (a, b) => a.point.position.x - b.point.position.x || compareId(a.point.id, b.point.id),
  );
  if (isTrioInput(input)) {
    return trioTroupeTarget(input, sorted, target, layer, grid);
  }
  const physical = sideOf(input, layerOverride);
  const teamSide =
    isTrioInput(input) && layer !== null
      ? (layer.team - 1) * (layer.mirrored ? -1 : 1)
      : layer === null
        ? physical
        : layer.team === 1
          ? (layer.mirrored ? -1 : 1)
          : (layer.mirrored ? 1 : -1);
  if (teamSide === 0) {
    // L'arche centrale garde la figure complète au lieu de se replier sur une aile.
    return target;
  }
  const pole = teamSide < 0 ? sorted[sorted.length - 1]!.point.position : sorted[0]!.point.position;
  const leader = layer === null ? input.deviceIndex === 0 : layer.leader;
  // Le repli vers le pôle reste une teinte de troupe, pas un frein : à 0,38
  // les suiveuses perdaient presque la moitié de leur course et la salle
  // paraissait immobile comparée au duo.
  const followerPull = 0.24;
  const pull =
    layer !== null && leader
      ? followerPull - (followerPull - 0.06) * leaderPulse(layer)
      : followerPull;
  return lerpPoint(target, pole, pull);
}

/** Trois pôles de troupe : aile gauche, centre réel, aile droite. */
interface TrioPoles {
  left: Point3;
  center: Point3;
  right: Point3;
}

/**
 * Pôles de troupe du trio, lus sur le groupe trié spatialement.
 *
 * Les ailes sont les extrêmes en x ; le centre est le point du groupe le plus
 * proche du milieu des ailes, jamais confondu avec une aile tant que le groupe
 * offre au moins trois points. Un groupe dégénéré à deux points reçoit le
 * milieu géométrique des deux ailes comme pôle central.
 */
function trioPoles(sorted: readonly ReachablePoint[]): TrioPoles {
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const left = first.point.position;
  const right = last.point.position;
  const midX = (left.x + right.x) / 2;
  const midY = (left.y + right.y) / 2;
  if (sorted.length < 3) {
    return {
      left,
      center: { x: midX, y: midY, z: (left.z + right.z) / 2 },
      right,
    };
  }
  let bestEntry: ReachablePoint | null = null;
  let bestScore = Infinity;
  for (const entry of sorted) {
    if (entry === first || entry === last) continue;
    const position = entry.point.position;
    const score =
      Math.abs(position.x - midX) +
      Math.abs(position.y - midY) * 0.01 +
      Math.abs(position.z) * 0.001;
    if (
      score < bestScore - 1e-9 ||
      (Math.abs(score - bestScore) <= 1e-9 &&
        bestEntry !== null &&
        compareId(entry.point.id, bestEntry.point.id) < 0)
    ) {
      bestEntry = entry;
      bestScore = score;
    }
  }
  const center = bestEntry?.point.position ?? { x: midX, y: midY, z: 0 };
  return { left, center, right };
}

/**
 * Rang effectif de troupe au trio : le rang du profil, ou l'équipe compilée
 * quand une couche existe, miroir compris. Jamais `lateral` seul ni
 * `deviceIndex % 2`, qui confondent ailes et centre.
 */
function troupeTrioRank(input: MobileAimInput, layer: CueMovementLayer | null): -1 | 0 | 1 {
  let rank: number;
  if (layer !== null && Number.isFinite(layer.team)) {
    rank = clamp(Math.round(layer.team) - 1, -1, 1);
    if (layer.mirrored) rank = -rank;
  } else {
    rank = clamp(trioRankOf(input), -1, 1);
  }
  if (rank < -0.5) return -1;
  if (rank > 0.5) return 1;
  return 0;
}

/**
 * Cible de troupe du trio : chaque rang occupe son propre pôle et le meneur
 * tourne entre les trois têtes sur la grille musicale, au lieu de rester la
 * première tête du patch.
 */
function trioTroupeTarget(
  input: MobileAimInput,
  sorted: readonly ReachablePoint[],
  target: Point3,
  layer: CueMovementLayer | null,
  grid: MusicalGrid,
): Point3 {
  const rank = troupeTrioRank(input, layer);
  const poles = trioPoles(sorted);
  const slot = rank + 1;
  const rotation = rotationLeadWeight(slot, 3, grid.beats, {
    meterBeats: grid.meter,
  });
  // La couche compilée nuance le rôle sans reprendre la main : une tête
  // marquée suiveuse reste plus près de son pôle, mais la rotation des rangs
  // décide toujours qui mène à un instant donné. Le facteur passe par
  // `leaderPulse`, nul aux bascules de primitive, pour rester continu quand
  // `layer.leader` change de valeur en cours de figure.
  const layerFactor =
    layer === null
      ? 1
      : layer.leader
        ? lerp(0.25, 1, leaderPulse(layer))
        : 0.25;
  const lead = clamp01(rotation * layerFactor);
  const followerPull = 0.24;
  const leaderPull = 0.06;
  const pull = lerp(followerPull, leaderPull, lead);
  const pole = rank < 0 ? poles.left : rank > 0 ? poles.right : poles.center;
  return lerpPoint(target, pole, pull);
}

function mobileFigure(kind: MovementKind, _frame: FrameState, accent = false): MobileFigure {
  if (accent) return "saut";
  switch (kind) {
    case "balayage":
      return "traversee";
    case "vague":
      return "vague";
    case "croisement":
      return "croisement";
    case "cercle":
      return "orbite";
    case "plafond":
      return "plafond";
  }
}

function prefersScreen(input: MobileAimInput): boolean {
  return patchHasScreen(input) && input.frame.scene.role === "refrain";
}

function patchHasScreen(input: MobileAimInput): boolean {
  return input.patch.screenEnabled !== false;
}

function reachablePoints(input: MobileAimInput): ReachablePoint[] {
  const { patch, fixture } = input;
  const result: ReachablePoint[] = [];
  for (const point of aimPointsForFixture(patch, fixture)) {
    const reach = aimReach(fixture, point, TUNING.mobilePointMarginDeg);
    if (reach.distanceM < 0.4 || !reach.reachable) continue;
    result.push({
      point,
      panRelDeg: reach.panRelDeg,
      tiltRelDeg: reach.tiltRelDeg,
    });
  }
  return result;
}

function pathTarget(
  input: MobileAimInput,
  pool: readonly ReachablePoint[],
  kind: MovementKind,
  figure: MobileFigure,
  grid: MusicalGrid,
  forceScreen: boolean,
  overrideKinds?: readonly AimPointKind[],
  cycleOverride?: number,
  layer?: CueMovementLayer | null,
  extraStretch = 1,
): Point3 {
  if (pool.length === 0) return zoneCenterPoint(input.patch.zone);
  const kinds = overrideKinds ?? preferredKinds(input, kind, figure, forceScreen);
  const group = pickGroup(pool, kinds);
  const cycle =
    cycleOverride !== undefined
      ? cycleOverride
      : cycleFor(input, figure, grid, extraStretch, layer);
  switch (figure) {
    case "traversee":
      return traversePoint(input, group, cycle, grid, layer);
    case "vague":
      return wavePoint(input, group, cycle, grid, layer);
    case "croisement":
      return crossPoint(input, group, cycle, grid, layer);
    case "orbite":
      return orbitPoint(input, group, cycle, grid, layer);
    case "plafond":
      return ceilingPoint(input, group, cycle, grid, layer);
    case "saut":
      return snapPoint(input, pool, grid);
  }
}

function preferredKinds(
  input: MobileAimInput,
  kind: MovementKind,
  figure: MobileFigure,
  forceScreen: boolean,
): AimPointKind[] {
  if (forceScreen) return ["ecran", "zone"];
  if (figure === "saut") return ["ecran", "zone", "plafond", "mur"];
  if (figure === "plafond" || kind === "plafond") return ["plafond", "ecran", "mur"];
  const role = input.frame.scene.role;
  if (role === "refrain") return ["ecran", "zone"];
  if (role === "drop") return ["zone", "ecran"];
  if (role === "montee") return ["plafond", "ecran", "mur", "zone"];
  if (role === "finale") return ["mur", "plafond", "ecran", "zone"];
  if (role === "intro") return ["zone", "mur", "ecran"];
  if (figure === "orbite") return ["zone", "mur", "plafond", "ecran"];
  return ["zone", "mur", "ecran", "plafond"];
}

function pickGroup(pool: readonly ReachablePoint[], kinds: readonly AimPointKind[]): ReachablePoint[] {
  let single: ReachablePoint[] | null = null;
  for (const kind of kinds) {
    const candidates = pool.filter((entry) => entry.point.kind === kind);
    if (candidates.length >= 2) return candidates;
    if (candidates.length === 1 && single === null) single = candidates;
  }
  return single ?? [...pool];
}

function cycleBeatsFor(frame: FrameState, figure: MobileFigure): number {
  const role = frame.scene.role;
  const meter =
    frame.meterBeats !== undefined &&
    Number.isFinite(frame.meterBeats) &&
    frame.meterBeats >= 1
      ? Math.max(1, Math.round(frame.meterBeats))
      : 4;
  if (figure === "saut") return 1;
  if (role === "intro" || role === "finale") return meter * 2;
  if (role === "montee") return Math.max(1, meter / 2);
  return meter;
}

interface FigureEvolution {
  amplitude: number;
  drift: number;
}

/**
 * Évolution lente d'une figure, continue sur deux phrases.
 *
 * La phase avance avec les temps musicaux réels : deux phrases voisines ne
 * rejouent pas la même amplitude ni la même phase, sans jamais sauter à la
 * frontière de phrase.
 */
function figureEvolution(input: MobileAimInput, grid: MusicalGrid): FigureEvolution {
  const key = stableDeviceKey(input);
  const seedPhase =
    hash01(key, 2203, Math.max(0, Math.floor(input.frame.scene.index ?? 0))) * Math.PI * 2;
  const angle =
    (2 * Math.PI * grid.beats) / (Math.max(1, grid.phraseBeats) * 2) + seedPhase;
  return {
    amplitude: 1 + TUNING.mobileFigureEvolution * Math.sin(angle),
    drift: TUNING.mobileFigureDriftRad * Math.sin(angle * 0.5 + 1.1),
  };
}

function traversePoint(
  input: MobileAimInput,
  group: readonly ReachablePoint[],
  cycle: number,
  grid: MusicalGrid,
  layerOverride?: CueMovementLayer | null,
): Point3 {
  const evolution = figureEvolution(input, grid);
  const rows = rowsByHeight(group, isTrioInput(input));
  let pair: { first: ReachablePoint; second: ReachablePoint };
  if (isTrioInput(input)) {
    const rank = clamp(trioRankOf(input), -1, 1);
    if (rows.length >= 3) {
      // Chaque rang occupe sa propre ligne de hauteur : l'aile gauche prend la
      // ligne basse, le centre la médiane, l'aile droite la ligne haute.
      const rowIndex = clamp(
        Math.round(((rank + 1) / 2) * (rows.length - 1)),
        0,
        rows.length - 1,
      );
      pair = widestPair(rows[rowIndex] ?? group);
    } else {
      // Une seule ligne (zone, murs, plafond) : chaque rang reçoit son propre
      // couloir, choisi par proximité au tiers latéral qui lui revient.
      pair = trioLanePair(group, rank);
    }
  } else {
    const rowIndex = Math.floor(
      hash01(stableDeviceKey(input), 71, input.deviceIndex) * rows.length,
    );
    const row = rows[Math.min(rows.length - 1, rowIndex)] ?? group;
    pair = widestPair(row);
  }
  const wave = 0.5 - 0.5 * Math.cos(2 * Math.PI * (cycle + evolution.drift));
  const layer = activeLayer(input, layerOverride);
  let raw: number;
  if (isTrioInput(input)) {
    const side = sideOf(input, layerOverride);
    if (side < 0) raw = wave;
    else if (side > 0) raw = 1 - wave;
    else raw = 0.5 + 0.5 * Math.sin(2 * Math.PI * (cycle + evolution.drift));
  } else {
    const oddSide =
      layer !== null ? layer.team === 1 : sideOf(input, layer) > 0;
    raw = input.deviceCount > 1 && oddSide ? 1 - wave : wave;
  }
  const direction = clamp01(0.5 + (raw - 0.5) * evolution.amplitude);
  const path = lerpPoint(pair.first.point.position, pair.second.point.position, direction);
  return liftLane(path, input, group, layerOverride);
}

function wavePoint(
  input: MobileAimInput,
  group: readonly ReachablePoint[],
  cycle: number,
  grid: MusicalGrid,
  layerOverride?: CueMovementLayer | null,
): Point3 {
  const evolution = figureEvolution(input, grid);
  const trio = isTrioInput(input);
  const box = trio ? boundsOf(group, input.patch.room) : boundsOf(group);
  const phase = 2 * Math.PI * (cycle + evolution.drift) + spreadPhase(input, layerOverride);
  const xNorm = Math.sin(phase) * evolution.amplitude;
  const yNorm = Math.sin(2 * phase + 0.4) * evolution.amplitude;
  const zNorm = Math.sin(phase + 1.1) * evolution.amplitude;
  const fallbackX = trio ? boundedFallback(input.patch.room.width, 0.8) : 0.8;
  const fallbackZ = trio ? boundedFallback(input.patch.room.depth, 0.8) : 0.8;
  const x = box.center.x + (box.halfX || fallbackX) * xNorm;
  const minY = Math.min(box.minY, box.center.y);
  const halfY = Math.max(box.halfY, input.patch.room.height * 0.22);
  const yMin = trio ? TRIO_ROOM_MARGIN_M : 0.2;
  const yMax = trio ? Math.max(yMin, input.patch.room.height - TRIO_ROOM_MARGIN_M) : input.patch.room.height - 0.1;
  const y = clamp(minY + (box.maxY - minY) * 0.5 + halfY * yNorm, yMin, yMax);
  const z = box.center.z + (box.halfZ || fallbackZ) * zNorm;
  return { x, y, z };
}

function crossPoint(
  input: MobileAimInput,
  group: readonly ReachablePoint[],
  cycle: number,
  grid: MusicalGrid,
  layerOverride?: CueMovementLayer | null,
): Point3 {
  const evolution = figureEvolution(input, grid);
  if (isTrioInput(input)) {
    const rank = clamp(trioRankOf(input), -1, 1);
    const pair = trioLanePair(group, rank);
    // Trois phases effectives dans le sens de parcours du couloir, symétriques
    // autour du centre : {-π/3, 0, +π/3}. On ne retourne pas le sens du
    // couloir de l'aile droite, sinon le parcours inverse la phase.
    const raw = 0.5 - 0.5 * Math.cos(2 * Math.PI * (cycle + evolution.drift + rank / 6));
    const wave = clamp01(0.5 + (raw - 0.5) * evolution.amplitude);
    const arc =
      Math.sin(Math.PI * wave) * input.patch.room.height * 0.18 * evolution.amplitude;
    const base = lerpPoint(
      pair.first.point.position,
      pair.second.point.position,
      wave,
    );
    return {
      x: base.x,
      y: clamp(base.y + arc, 0.2, input.patch.room.height - 0.1),
      z: base.z,
    };
  }
  const pair = widestPair(group);
  const first = pair.first.point.position;
  const second = pair.second.point.position;
  const side = sideOf(input, layerOverride);
  const raw = 0.5 - 0.5 * Math.cos(2 * Math.PI * (cycle + evolution.drift));
  const wave = clamp01(0.5 + (raw - 0.5) * evolution.amplitude);
  const arc =
    Math.sin(Math.PI * wave) * input.patch.room.height * 0.18 * evolution.amplitude;
  const from = side < 0 ? first : second;
  const to = side < 0 ? second : first;
  const base = lerpPoint(from, to, wave);
  return {
    x: base.x,
    y: clamp(base.y + arc, 0.2, input.patch.room.height - 0.1),
    z: base.z,
  };
}

function orbitPoint(
  input: MobileAimInput,
  group: readonly ReachablePoint[],
  cycle: number,
  grid: MusicalGrid,
  layerOverride?: CueMovementLayer | null,
): Point3 {
  const evolution = figureEvolution(input, grid);
  const trio = isTrioInput(input);
  const room = input.patch.room;
  const box = trio ? boundsOf(group, room) : boundsOf(group);
  const offset = input.deviceCount <= 1 ? 0 : sideOf(input, layerOverride) * Math.PI * 0.5;
  const phase = 2 * Math.PI * (cycle + evolution.drift) + offset;
  const rawHalfY = Math.max(box.halfY, room.height * 0.25);
  const halfY = trio
    ? Math.min(rawHalfY, Math.max(0.05, room.height / 2 - TRIO_ROOM_MARGIN_M))
    : rawHalfY;
  const centerY = trio
    ? boundedCenterY(
        (box.minY + box.maxY) / 2,
        halfY + 0.2,
        room.height - halfY - TRIO_ROOM_MARGIN_M,
        room.height,
      )
    : clamp((box.minY + box.maxY) / 2, halfY + 0.2, room.height - halfY - 0.1);
  const fallbackX = trio ? boundedFallback(room.width, 0.8) : 0.8;
  const fallbackZ = trio ? boundedFallback(room.depth, 0.5) : 0.5;
  const x = box.center.x + (box.halfX || fallbackX) * Math.cos(phase) * evolution.amplitude;
  const rawY = centerY + halfY * Math.sin(phase) * evolution.amplitude;
  const y = trio
    ? clamp(
        rawY,
        TRIO_ROOM_MARGIN_M,
        Math.max(TRIO_ROOM_MARGIN_M, room.height - TRIO_ROOM_MARGIN_M),
      )
    : rawY;
  const z = box.center.z - (box.halfZ || fallbackZ) * Math.cos(phase) * 0.7 * evolution.amplitude;
  return { x, y, z };
}

function ceilingPoint(
  input: MobileAimInput,
  group: readonly ReachablePoint[],
  cycle: number,
  grid: MusicalGrid,
  layerOverride?: CueMovementLayer | null,
): Point3 {
  const evolution = figureEvolution(input, grid);
  const trio = isTrioInput(input);
  const room = input.patch.room;
  const box = trio ? boundsOf(group, room) : boundsOf(group);
  const phase = 2 * Math.PI * (cycle + evolution.drift) + spreadPhase(input, layerOverride);
  const fallbackX = trio ? boundedFallback(room.width, 0.8) : 0.8;
  const fallbackZ = trio ? boundedFallback(room.depth, 0.8) : 0.8;
  const x = box.center.x + (box.halfX || fallbackX) * Math.sin(phase) * evolution.amplitude;
  const z =
    box.center.z + (box.halfZ || fallbackZ) * Math.sin(2 * phase + 0.6) * 0.55 * evolution.amplitude;
  const top = Math.max(box.maxY, room.height * 0.7);
  const yMin = trio ? TRIO_ROOM_MARGIN_M : 0.2;
  const yMax = trio ? Math.max(yMin, room.height - TRIO_ROOM_MARGIN_M) : room.height - 0.1;
  const y = clamp(
    top - 0.25 + 0.3 * Math.sin(phase + 0.8) * evolution.amplitude,
    yMin,
    yMax,
  );
  return { x, y, z };
}

function snapPoint(
  input: MobileAimInput,
  pool: readonly ReachablePoint[],
  grid: MusicalGrid,
): Point3 {
  const step = Math.floor(grid.beats + 1e-9);
  const local = grid.beats - step;
  const sequence = snapSequence(input, pool);
  const tour =
    sequence.length <= 2
      ? sequence
      : [...sequence, ...sequence.slice(1, -1).reverse()];
  const moveBeats = clamp(TUNING.mobileSnapMoveBeats, 0.1, 1);
  const moveSec = moveBeats * beatPeriodSecOf(input.frame);
  const anchor = stableBoundaryAnchor(
    input.fixture,
    zoneCenterPoint(input.patch.zone),
    TUNING.mobilePointMarginDeg,
  );
  const planned = fitSnapSequenceToKinematics(
    input.fixture,
    anchor,
    tour.map((entry) => entry.point.position),
    moveSec,
    TUNING.mobilePointMarginDeg,
  );
  if (planned.length === 0) return zoneCenterPoint(input.patch.zone);
  const index = modulo(step, planned.length);
  const current = planned[index]!;
  const next = planned[(index + 1) % planned.length]!;
  // La cible s'installe sur le temps puis tient : le déplacement occupe la fin
  // du temps courant et arrive exactement sur le temps suivant, au lieu
  // d'arriver en retard à 70 % du temps.
  const start = 1 - moveBeats;
  const ease = local <= start ? 0 : smootherstep((local - start) / moveBeats);
  return lerpPoint(current, next, ease);
}

function snapSequence(
  input: MobileAimInput,
  pool: readonly ReachablePoint[],
): ReachablePoint[] {
  // La séquence ne dépend ni de la phrase, ni de l'énergie, ni du cue, ni de
  // la graine : ces grandeurs peuvent changer en cours de trajectoire sans
  // remplacer les points de saut déjà parcourus. Les points sont étalés sur le
  // pool trié puis reliés dans l'ordre, et le tour revient par le même chemin :
  // pas d'amas local ni de bouclage qui traverse la salle.
  const stableKey = stableDeviceKey(input);
  const sorted = [...pool].sort(
    (a, b) =>
      a.point.position.x - b.point.position.x ||
      a.point.position.z - b.point.position.z ||
      a.point.position.y - b.point.position.y ||
      compareId(a.point.id, b.point.id),
  );
  if (isTrioInput(input)) return trioSnapSequence(sorted, input);
  const length = Math.min(sorted.length, 6);
  if (length <= 1) return sorted;
  const stride = sorted.length / length;
  const maxStart = Math.max(0, Math.floor(sorted.length - (length - 1) * stride));
  const start = Math.floor(hash01(stableKey, 911, input.deviceIndex) * (maxStart + 1));
  const sequence: ReachablePoint[] = [];
  for (let index = 0; index < length; index += 1) {
    const position = Math.min(sorted.length - 1, Math.floor(start + index * stride));
    const entry = sorted[position]!;
    if (sequence[sequence.length - 1] !== entry) sequence.push(entry);
  }
  if (hash01(stableKey, 977, input.deviceIndex) > 0.5) sequence.reverse();
  return sequence;
}

/**
 * Séquence de saut propre à un rang du trio.
 *
 * Le pool trié est partagé en trois tiers contigus : chaque tête saute dans
 * son propre tiers, sans jamais viser le point d'une autre tête quand les
 * pools sont identiques. Le départ est donc distinct par rang, et le sens
 * alterne d'un rang au suivant (le centre inverse le parcours). La séquence
 * ne dépend ni de la phrase, ni du cue, ni de l'énergie : le saut reste stable
 * pendant tout le drop et d'un appel à l'autre.
 */
function trioSnapSequence(
  sorted: readonly ReachablePoint[],
  input: MobileAimInput,
): ReachablePoint[] {
  const rankIndex = Math.round(clamp(trioRankOf(input), -1, 1)) + 1;
  return trioSnapOrder(sorted, rankIndex);
}

/**
 * Ordre de saut d'un rang du trio sur un pool trié.
 *
 * Exporté pour les tests : avec au moins trois points, chaque rang reçoit un
 * tiers disjoint. Avec seulement deux points, les rangs 1 et 2 parcourent la
 * paire à l'envers pour se distinguer du rang 0 ; avec un seul point, tous les
 * rangs partagent forcément ce point.
 */
export function trioSnapOrder<T>(sorted: readonly T[], rankIndex: number): T[] {
  const slot = modulo(Math.round(rankIndex), 3);
  const total = sorted.length;
  if (total <= 1) return sorted.slice();
  if (total < 3) {
    const fallback = sorted.slice(0, Math.min(total, 6));
    return slot === 0 ? fallback : fallback.reverse();
  }
  const start = Math.floor((slot * total) / 3);
  const end = Math.max(start + 1, Math.floor(((slot + 1) * total) / 3));
  const slice = sorted.slice(start, Math.min(total, end));
  const sequence = pickEvenly(slice, Math.min(6, slice.length));
  if (slot % 2 === 1) sequence.reverse();
  return sequence;
}

/** Sous-échantillonne régulièrement une liste, bornes comprises. */
function pickEvenly<T>(items: readonly T[], count: number): T[] {
  if (count <= 0 || items.length === 0) return [];
  if (items.length <= count) return [...items];
  if (count === 1) return [items[Math.floor(items.length / 2)]!];
  const result: T[] = [];
  for (let index = 0; index < count; index += 1) {
    const position = Math.round((index * (items.length - 1)) / (count - 1));
    result.push(items[position]!);
  }
  return result;
}

/** Clé stable d'un appareil dans la salle, indépendante du morceau et du cue. */
function stableDeviceKey(input: MobileAimInput): number {
  if (isTrioInput(input)) {
    // Les deux ailes partagent la même évolution lente pour rester symétriques
    // autour du centre ; le rang seul distingue le pivot central.
    const rank = Math.round(Math.abs(clamp(trioRankOf(input), -1, 1)) * 100);
    return rank + 17;
  }
  const lateral =
    input.lateral !== undefined && Number.isFinite(input.lateral)
      ? Math.round(input.lateral * 100)
      : 0;
  return input.deviceIndex * 131 + lateral + 17;
}

/** Durée d'un temps, bornée pour qu'une mesure aberrante ne fige pas la figure. */
function beatPeriodSecOf(frame: FrameState): number {
  const gap = frame.beatGapAverage ?? frame.beatGap ?? TUNING.movementDefaultBeatSec;
  if (!Number.isFinite(gap)) return TUNING.movementDefaultBeatSec;
  return clamp(gap, TUNING.movementMinBeatSec, TUNING.movementMaxBeatSec);
}

/** Vrai si la frame appartient à un drop, par son rôle ou sa raison (scène ou cue). */
function isDropContext(frame: FrameState): boolean {
  const sceneDrop = frame.scene.role === "drop" || frame.scene.reason === "drop";
  const cue = frame.cue;
  const cueDrop =
    cue !== undefined &&
    (cue.role === "drop" || cue.reason === "drop");
  return sceneDrop || cueDrop;
}

/** Instant de départ du drop courant, ou `null` s'il n'est pas encore daté. */
function dropOnsetSec(frame: FrameState): number | null {
  let onset: number | null = null;
  const add = (value: number | undefined): void => {
    if (value === undefined || !Number.isFinite(value) || value > frame.t + 1e-6) return;
    onset = onset === null ? value : Math.max(onset, value);
  };
  if (frame.scene.role === "drop" || frame.scene.reason === "drop") add(frame.scene.start);
  const cue = frame.cue;
  if (cue !== undefined && (cue.role === "drop" || cue.reason === "drop")) add(cue.start);
  return onset;
}

function dropElapsedBeats(input: MobileAimInput): number | null {
  const frame = input.frame;
  if (!isDropContext(frame)) return null;
  const onset = dropOnsetSec(frame);
  if (onset === null) return null;
  const beatSec = beatPeriodSecOf(frame);
  return (frame.t - onset) / beatSec;
}

/** Poids du snap bref en tête de drop, 1 pendant le snap puis 0 après retour. */
function dropSnapWeight(input: MobileAimInput): number {
  const elapsed = dropElapsedBeats(input);
  if (elapsed === null || elapsed < -1e-6) return 0;
  if (elapsed <= TUNING.mobileDropSnapBeats) return 1;
  const release = Math.max(1e-6, TUNING.mobileDropSnapReleaseBeats);
  if (elapsed >= TUNING.mobileDropSnapBeats + release) return 0;
  return 1 - smootherstep((elapsed - TUNING.mobileDropSnapBeats) / release);
}

/** Afterglow qui prolonge le drop après son snap initial, de 1 à 0. */
/**
 * Attaque rapide du snap de drop quand une frontière est active.
 *
 * Le fondu de frontière normal dure plusieurs temps et effacerait le snap. On
 * laisse donc le snap naître de l'ancre de frontière en quelques dixièmes de
 * seconde, avec un rayon borné, pour rester sous les vitesses du moteur tout en
 * rendant le claquement lisible dès le début du cue.
 */
function dropSnapAttackWeight(input: MobileAimInput): number {
  const elapsed = dropElapsedBeats(input);
  if (elapsed === null) return 1;
  const beatSec = beatPeriodSecOf(input.frame);
  const attackBeats = TUNING.mobileDropSnapAttackSec / Math.max(1e-3, beatSec);
  return smootherstep(clamp01(elapsed / Math.max(1e-3, attackBeats)));
}

function dropAfterglow(input: MobileAimInput): number {
  const elapsed = dropElapsedBeats(input);
  if (elapsed === null) return 0;
  if (elapsed <= TUNING.mobileDropSnapBeats) return 0;
  const remaining =
    1 - (elapsed - TUNING.mobileDropSnapBeats) / Math.max(1e-6, TUNING.mobileDropAfterglowBeats);
  return smootherstep(clamp01(remaining));
}

/**
 * Enveloppe d'un transitoire : réagit dès l'attaque mais monte en douceur sur
 * quelques dizaines de millisecondes. Une attaque brute de 0 à 1 ferait sauter
 * la tête d'un cran incompatible avec la vitesse maximale du moteur.
 */
function transientGate(age: number | undefined): number {
  if (age === undefined || !Number.isFinite(age)) return 1;
  const ramp = Math.max(1e-3, TUNING.mobileTransientRampSec);
  return TUNING.mobileTransientFloor +
    (1 - TUNING.mobileTransientFloor) * clamp01(age / ramp);
}

function shapeTarget(
  point: Point3,
  input: MobileAimInput,
  figure: MobileFigure,
  grid: MusicalGrid,
): Point3 {
  const { frame, patch } = input;
  const room = patch.room;
  const build = clamp01(frame.build);
  const drop = clamp01(frame.drop);
  const rest = clamp01(frame.rest ?? 0);
  const withdrawal = clamp01(frame.withdrawal ?? 0);
  const afterglow = figure === "saut" ? 0 : dropAfterglow(input);
  const snapPose = figure === "saut";
  const surge = clamp01(frame.surge ?? 0);
  const onScreen =
    prefersScreen(input) ||
    (frame.chorus !== undefined && frame.chorus >= 0.999 && patchHasScreen(input));
  const accentPose = snapPose || onScreen;
  const hat = accentPose
    ? 0
    : clamp01(frame.hat ?? 0) * transientGate(frame.hatAge);
  const snare = accentPose
    ? 0
    : clamp01(frame.snare ?? 0) * transientGate(frame.snareAge);
  const profile =
    1 +
    (frame.hard === true ? 0.12 : 0) +
    (frame.dynamic === true ? 0.08 : 0);
  const beatPulse = 0.5 + 0.5 * Math.cos(2 * Math.PI * grid.beatPhase);
  const beat =
    clamp01(frame.beat) *
    (Number.isFinite(frame.beatAge) ? transientGate(frame.beatAge) : 1);
  const beatGain = accentPose ? 0 : beatPulse * (0.45 + 0.55 * beat);
  const lift =
    build * room.height * (frame.scene.role === "montee" ? TUNING.mobileBuildLiftShare : 0.16) +
    afterglow * room.height * TUNING.mobileDropAfterglowLiftShare +
    beatGain * room.height * TUNING.mobileBeatAccentShare +
    snare * TUNING.mobileSnareAccentM * 0.5;
  const anchor = anchorPoint(input);
  const motionScale =
    (1 - (1 - TUNING.withdrawalMotionScale) * withdrawal) *
    profile *
    (1 + TUNING.mobileSurgeSwell * surge) *
    (1 + TUNING.mobileDropAfterglowSwell * afterglow);
  const side = sideOf(input, null);
  const snareShift = side * snare * TUNING.mobileSnareAccentM;
  const impactWindow = TUNING.mobileDropImpactWindowSec;
  const impact =
    Number.isFinite(frame.dropAge) &&
    frame.dropAge >= 0 &&
    frame.dropAge <= impactWindow
      ? (1 - frame.dropAge / impactWindow) *
        drop *
        transientGate(frame.dropAge)
      : 0;
  let x =
    anchor.x +
    (point.x - anchor.x) * motionScale +
    snareShift +
    side * impact * 0.08;
  let y =
    anchor.y +
    (point.y + lift - anchor.y) * motionScale +
    hat * TUNING.mobileHatAccentM +
    impact * room.height * 0.06;
  let z = anchor.z + (point.z - anchor.z) * motionScale;
  if (drop > 0 && figure !== "saut") {
    const horizontal = Math.hypot(
      point.x - input.fixture.placement.position.x,
      point.z - input.fixture.placement.position.z,
    );
    const dive = Math.min(
      room.height,
      horizontal * Math.tan((TUNING.tiltDropDeg * Math.PI) / 180),
    );
    y = Math.max(0.15, y - drop * dive);
    const pulled = lerpPoint({ x, y, z }, anchor, drop * 0.45);
    x = pulled.x;
    y = pulled.y;
    z = pulled.z;
  }
  if (rest > 0) {
    const pulled = lerpPoint({ x, y, z }, anchor, rest * 0.5);
    x = pulled.x;
    y = pulled.y;
    z = pulled.z;
  }
  if (withdrawal > 0 && patchHasScreen(input)) {
    const screen = input.patch.screen.center;
    const pulled = lerpPoint({ x, y, z }, screen, withdrawal * 0.8);
    x = pulled.x;
    y = pulled.y;
    z = pulled.z;
  }
  return { x, y, z };
}

function anchorPoint(input: MobileAimInput): Point3 {
  const frame = input.frame;
  const role = frame.scene.role;
  const withdrawal =
    frame.withdrawal !== undefined && Number.isFinite(frame.withdrawal)
      ? clamp01(frame.withdrawal)
      : 0;
  if (
    patchHasScreen(input) &&
    (role === "refrain" || (frame.chorus ?? 0) > 0.35 || withdrawal > 0.05)
  ) {
    return {
      x: input.patch.screen.center.x,
      y: input.patch.screen.center.y,
      z: input.patch.screen.center.z,
    };
  }
  return zoneCenterPoint(input.patch.zone);
}

/**
 * Couloir de profondeur distinct par rang : le trio déplie ses trois rangs en
 * trois couloirs au lieu de les superposer sur la même ligne.
 */
function liftLane(
  point: Point3,
  input: MobileAimInput,
  _group: readonly ReachablePoint[],
  layerOverride?: CueMovementLayer | null,
): Point3 {
  if (input.deviceCount <= 1) return point;
  const lateral = isTrioInput(input)
    ? clamp(
        effectiveLateral(input, layerOverride) ?? trioRankOf(input),
        -1,
        1,
      )
    : input.lateral !== undefined && Number.isFinite(input.lateral)
      ? clamp(input.lateral, -1, 1)
      : (input.deviceIndex / Math.max(1, input.deviceCount - 1)) * 2 - 1;
  const halfDepth = input.patch.room.depth / 2 - 0.1;
  const z = clamp(point.z + lateral * 0.3, -halfDepth, halfDepth);
  return { x: point.x, y: point.y, z };
}

/**
 * Couloir de traversée propre à un rang du trio.
 *
 * Parmi toutes les paires du groupe, on retient celle dont le milieu latéral
 * est le plus proche du tiers de salle du rang, en privilégiant les paires
 * larges. Le choix ne dépend que de la géométrie du groupe et du rang : les
 * ailes gauche et droite reçoivent des couloirs miroir, le centre un couloir
 * réellement central, jamais la paire d'une aile.
 */
function trioLanePair(
  group: readonly ReachablePoint[],
  rank: number,
): { first: ReachablePoint; second: ReachablePoint } {
  if (group.length === 1) return { first: group[0]!, second: group[0]! };
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const entry of group) {
    const position = entry.point.position;
    if (position.x < minX) minX = position.x;
    if (position.x > maxX) maxX = position.x;
    if (position.z < minZ) minZ = position.z;
    if (position.z > maxZ) maxZ = position.z;
  }
  const useZ = maxX - minX < 0.25;
  const span = useZ ? maxZ - minZ : maxX - minX;
  const middle = useZ ? (minZ + maxZ) / 2 : (minX + maxX) / 2;
  const target = middle + clamp(rank, -1, 1) * span * 0.35;
  let best: { first: ReachablePoint; second: ReachablePoint; score: number; key: string } | null =
    null;
  for (let i = 0; i < group.length; i += 1) {
    for (let j = i + 1; j < group.length; j += 1) {
      const first = group[i]!;
      const second = group[j]!;
      const a = first.point.position;
      const b = second.point.position;
      const midpoint = useZ ? (a.z + b.z) / 2 : (a.x + b.x) / 2;
      const separation = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      const score = separation - 4 * Math.abs(midpoint - target);
      const key =
        compareId(first.point.id, second.point.id) <= 0
          ? `${first.point.id}|${second.point.id}`
          : `${second.point.id}|${first.point.id}`;
      if (
        best === null ||
        score > best.score + 1e-9 ||
        (Math.abs(score - best.score) <= 1e-9 && key < best.key)
      ) {
        best = { first, second, score, key };
      }
    }
  }
  if (best === null) return { first: group[0]!, second: group[0]! };
  return { first: best.first, second: best.second };
}

/**
 * Paire de points la plus étalée en pan depuis la position de la tête.
 *
 * Un appareil sur un mur latéral balaie la profondeur de la salle, pas la
 * largeur : choisir les extrêmes en x de la salle donnerait deux cibles sur la
 * même ligne de visée et un pan immobile. On maximise donc l'écart angulaire
 * réel vu par la tête.
 */
function widestPair(group: readonly ReachablePoint[]): {
  first: ReachablePoint;
  second: ReachablePoint;
} {
  if (group.length === 1) return { first: group[0]!, second: group[0]! };
  let best = { first: group[0]!, second: group[0]!, spread: -1 };
  for (let i = 0; i < group.length; i += 1) {
    for (let j = i + 1; j < group.length; j += 1) {
      const first = group[i]!;
      const second = group[j]!;
      const spread =
        Math.abs(angularDeltaDeg(first.panRelDeg, second.panRelDeg)) +
        0.35 * Math.abs(first.tiltRelDeg - second.tiltRelDeg);
      if (spread > best.spread) best = { first, second, spread };
    }
  }
  return best.spread >= 0 ? { first: best.first, second: best.second } : { first: group[0]!, second: group[0]! };
}

function rowsByHeight(group: readonly ReachablePoint[], sorted = false): ReachablePoint[][] {
  const rows = new Map<string, ReachablePoint[]>();
  for (const entry of group) {
    const key = (Math.round(entry.point.position.y * 10) / 10).toFixed(1);
    const row = rows.get(key) ?? [];
    row.push(entry);
    rows.set(key, row);
  }
  const ordered = [...rows.entries()]
    .sort((a, b) => Number(a[0]) - Number(b[0]) || a[0].localeCompare(b[0]))
    .map((entry) => entry[1]!)
    .filter((row) => new Set(row.map((entry) => entry.point.id)).size >= 2);
  if (!sorted) return ordered;
  return ordered.map((row) =>
    [...row].sort(
      (a, b) =>
        a.point.position.x - b.point.position.x ||
        a.point.position.z - b.point.position.z ||
        a.point.position.y - b.point.position.y ||
        compareId(a.point.id, b.point.id),
    ),
  );
}

interface Box {
  center: Point3;
  minY: number;
  maxY: number;
  halfX: number;
  halfY: number;
  halfZ: number;
}

function boundsOf(group: readonly ReachablePoint[], room?: Room): Box {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const entry of group) {
    const { x, y, z } = entry.point.position;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) {
    if (room === undefined) {
      return {
        center: { x: 0, y: 1.5, z: 0 },
        minY: 1.5,
        maxY: 1.5,
        halfX: 1,
        halfY: 1,
        halfZ: 1,
      };
    }
    const halfX = boundedFallback(room.width, 1);
    const halfY = boundedFallback(room.height, 1);
    const halfZ = boundedFallback(room.depth, 1);
    const centerY = boundedCenterY(
      room.height / 2,
      0,
      room.height,
      room.height,
      TRIO_ROOM_MARGIN_M,
    );
    return {
      center: { x: 0, y: centerY, z: 0 },
      minY: centerY,
      maxY: centerY,
      halfX,
      halfY,
      halfZ,
    };
  }
  const minHalfX =
    room === undefined
      ? 0.4
      : Math.min(0.4, boundedFallback(room.width, 0.4, TRIO_ROOM_MARGIN_M));
  return {
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
    minY,
    maxY,
    halfX: Math.max((maxX - minX) / 2, minHalfX),
    halfY: Math.max((maxY - minY) / 2, 0),
    halfZ: Math.max((maxZ - minZ) / 2, 0),
  };
}

/** Repli de demi-dimension borné par la géométrie réelle de la salle. */
function boundedFallback(roomDimension: number, fallback: number, margin = TRIO_ROOM_MARGIN_M): number {
  if (!Number.isFinite(roomDimension)) return fallback;
  const available = roomDimension / 2 - margin;
  if (available <= 0) return 0;
  return Math.min(fallback, available);
}

/** Centre vertical borné avec des bornes cohérentes même dans une salle basse. */
function boundedCenterY(
  value: number,
  low: number,
  high: number,
  roomHeight: number,
  margin = TRIO_ROOM_MARGIN_M,
): number {
  const floor = Math.min(low, roomHeight / 2);
  const ceiling = Math.max(floor, Math.min(high, roomHeight - margin));
  return clamp(value, floor, ceiling);
}

function sideOf(
  input: MobileAimInput,
  layerOverride?: CueMovementLayer | null,
): -1 | 0 | 1 {
  if (isTrioInput(input)) {
    const rank = effectiveLateral(input, layerOverride) ?? 0;
    if (rank < -1e-9) return -1;
    if (rank > 1e-9) return 1;
    return 0;
  }
  const lateral = effectiveLateral(input, layerOverride);
  if (lateral !== undefined && Number.isFinite(lateral) && Math.abs(lateral) > 0.1) {
    return lateral < 0 ? -1 : 1;
  }
  if (input.deviceCount > 1) return input.deviceIndex % 2 === 0 ? -1 : 1;
  return -1;
}

/** Phase de dispersion des figures, exposée pour les tests de symétrie trio. */
export function spreadPhase(
  input: MobileAimInput,
  layerOverride?: CueMovementLayer | null,
): number {
  if (input.deviceCount <= 1) return 0;
  if (isTrioInput(input)) {
    // Trois phases distinctes et symétriques à 120° : -2π/3, 0, +2π/3.
    const rank = effectiveLateral(input, layerOverride) ?? trioRankOf(input);
    return trioPhaseOffset(rank);
  }
  const lateral = effectiveLateral(input, layerOverride);
  const layer = activeLayer(input, layerOverride);
  const teamShift = layer === null ? 0 : layer.team === 1 ? Math.PI * 0.25 : -Math.PI * 0.25;
  if (lateral !== undefined && Number.isFinite(lateral)) {
    return lateral * 0.7 + teamShift;
  }
  return (input.deviceIndex / input.deviceCount) * Math.PI * 2 + teamShift;
}

/**
 * Côté effectif de l'appareil : le miroir de la couche et son équipe ne
 * changent pas la salle, seulement le côté par lequel la figure est jouée.
 */
function effectiveLateral(
  input: MobileAimInput,
  layerOverride?: CueMovementLayer | null,
): number | undefined {
  const layer = activeLayer(input, layerOverride);
  if (isTrioInput(input)) {
    // Rang normalisé -1, 0, +1 : le centre n'hérite jamais du côté gauche.
    const rank = trioRankOf(input);
    if (layer === null) return rank;
    return layer.mirrored ? -rank : rank;
  }
  if (layer === null) return input.lateral;
  const side = input.lateral;
  if (side !== undefined && Number.isFinite(side)) {
    return layer.mirrored ? -side : side;
  }
  return layer.team === 1 ? 1 : -1;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function lerpPoint(a: Point3, b: Point3, t: number): Point3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

function compareId(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function modulo(value: number, divisor: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(divisor) || divisor === 0) return 0;
  const remainder = value % divisor;
  return remainder < 0 ? remainder + divisor : remainder;
}

function wrap01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return ((value % 1) + 1) % 1;
}

function smootherstep(value: number): number {
  const x = clamp01(value);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function lerp(from: number, to: number, mix: number): number {
  return from + (to - from) * mix;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}
