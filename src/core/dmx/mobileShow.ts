/**
 * Chorégraphie de mouvement des têtes mobiles sur les points de visée du show.
 *
 * Contrairement aux figures historiques, confinées dans le disque de la zone à
 * hauteur fixe, cette chorégraphie circule en 3D entre les points dérivés de la
 * salle et de l'écran. Chaque figure est une fonction pure du temps
 * musical et de la graine : même frame, même cible, aucun état conservé.
 */

import type { FrameState } from "../families/types";
import { angularDeltaDeg, type Point3 } from "./aim";
import type { LightArc } from "./arc";
import type { CueMovementLayer } from "./compiler";
import { hash01 } from "./hash";
import type { MovementKind } from "./movements";
import { allAimPoints } from "./points";
import { spatialTargetPoint } from "./primitives";
import { aimReach, solveAimPose } from "./reach";
import type { AimPoint, AimPointKind, Fixture, Patch } from "./types";
import { TUNING } from "./tuning";
import { zoneCenterPoint } from "./zone";

/** Figure jouée par une tête mobile sur la bibliothèque de points. */
export type MobileFigure = "traversee" | "vague" | "croisement" | "orbite" | "saut";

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
  /** Couche de mouvement compilée du cue : cibles, phase, poids, équipe. */
  layer?: CueMovementLayer | null;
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
  return solveMobilePose(input.fixture, target);
}

/** Point 3D visé par une tête mobile, avant conversion en pan/tilt. */
export function mobileAimTarget(input: MobileAimInput): Point3 {
  const { frame } = input;
  const accent = input.fixture.role === "accent";
  const beats = frame.beatIndex + clamp01(frame.beatPhase);
  const phraseBeats = phraseBeatsOf(frame);
  const phrase = phraseIndexOf(frame, beats, phraseBeats);
  const figure = mobileFigure(input.figure, frame, accent);
  const pool = reachablePoints(input);
  let target = figureAim(input, pool, figure, beats, phrase, false);

  const mix = input.figureMix === undefined ? 1 : clamp01(input.figureMix);
  if (
    input.previousFigure !== undefined &&
    input.previousFigure !== input.figure &&
    mix < 1
  ) {
    const previous = figureAim(
      input,
      pool,
      mobileFigure(input.previousFigure, frame, accent),
      beats,
      phrase,
      false,
    );
    target = lerpPoint(previous, target, smootherstep(mix));
  }

  const chorus =
    frame.chorus !== undefined && Number.isFinite(frame.chorus) ? clamp01(frame.chorus) : 0;
  const alreadyScreen = prefersScreen(input);
  if (
    patchHasScreen(input) &&
    chorus > 0.01 &&
    !alreadyScreen &&
    figure !== "saut"
  ) {
    const screen = figureAim(input, pool, figure, beats, phrase, true);
    const blend = chorus * TUNING.chorusShowBlend;
    const anchor = anchorPoint(input);
    const motionScale = 1 - (1 - TUNING.chorusMotionScale) * blend;
    const kept = lerpPoint(anchor, target, motionScale);
    target = lerpPoint(kept, screen, blend);
  }

  if (input.deviceCount === 2 && !accent && figure !== "saut") {
    const lead = duoLeadWeight(input.deviceIndex, beats);
    const responder = duoResponderTarget(input, pool, phrase);
    target = lerpPoint(responder, target, lead);
  }
  if (
    patchHasScreen(input) &&
    figure !== "saut" &&
    (prefersScreen(input) || chorus >= 0.999)
  ) {
    target = clampToScreen(target, input.patch);
  }
  target = applyLayer(target, input);
  target = shapeTarget(target, input, figure);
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

/** Longueur de phrase lue dans la grille musicale réelle quand elle existe. */
function phraseBeatsOf(frame: FrameState): number {
  const value = frame.phraseBeats;
  if (value !== undefined && Number.isFinite(value) && value > 0) return value;
  return Math.max(1, TUNING.movementPhraseBeats);
}

/** Rang de phrase lu dans la grille musicale réelle quand elle existe. */
function phraseIndexOf(frame: FrameState, beats: number, phraseBeats: number): number {
  const value = frame.phraseIndex;
  if (value !== undefined && Number.isFinite(value)) return Math.max(0, Math.floor(value));
  return Math.max(0, Math.floor(beats / phraseBeats));
}

/**
 * Durée d'un cycle de la figure, lue dans la couche compilée si elle existe.
 *
 * La phase compilée est bornée à [0, 1] : on en extrait seulement le décalage
 * spatial de l'appareil, puis on reconstruit un cycle continu depuis les temps
 * musicaux et la période étirée. Un cycle étiré ralentit donc sans jamais
 * sauter de 1/étirement à zéro.
 */
function cycleFor(input: MobileAimInput, figure: MobileFigure, beats: number): number {
  const layer = activeLayer(input);
  if (layer !== null && Number.isFinite(layer.phase)) {
    const stretch = Math.max(1, finiteOr(layer.cycleStretch, 1));
    const layerBeats =
      layer.cycleBeats !== undefined &&
      Number.isFinite(layer.cycleBeats) &&
      layer.cycleBeats > 0
        ? layer.cycleBeats
        : cycleBeatsFor(input.frame, figure);
    const baseWrapped = wrap01(beats / layerBeats);
    const offset = wrap01(layer.phase - baseWrapped);
    return beats / (layerBeats * stretch) + offset;
  }
  return beats / cycleBeatsFor(input.frame, figure);
}

/** Couche de mouvement réellement applicable : un accent garde ses sauts. */
function activeLayer(input: MobileAimInput): CueMovementLayer | null {
  const layer = input.layer ?? null;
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
function applyLayer(target: Point3, input: MobileAimInput): Point3 {
  const layer = activeLayer(input);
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
  const leaderScale = layer.leader ? 1 : 0.7;
  const mix = clamp01(0.55 * weight * leaderScale);
  return lerpPoint(scaled, layerPoint, mix);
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
  if (arc === null || input.fixture.role === "accent") return point;
  const { patch } = input;
  const motion = Number.isFinite(arc.motion) ? clamp01(arc.motion) : 1;
  const toFloor = arc.focus === "sol";
  const toScreen = arc.focus === "ecran" && patchHasScreen(input);
  let motionScale = TUNING.arcMotionFloor + (1 - TUNING.arcMotionFloor) * motion;
  if (toFloor) motionScale *= TUNING.arcFocusSolMotionScale;
  if (toScreen) motionScale *= TUNING.arcFocusScreenMotionScale;
  if (figure === "saut") motionScale = 1;
  const anchor = toScreen ? screenFocusPoint(input) : zoneCenterPoint(patch.zone);
  let shaped = lerpPoint(anchor, point, motionScale);
  if (toScreen) {
    shaped = lerpPoint(shaped, screenFocusPoint(input), TUNING.arcFocusScreenBlend);
  } else if (toFloor) {
    const floorY = Math.min(patch.room.height, patch.zone.height);
    shaped = { x: shaped.x, y: floorY + (shaped.y - floorY) * 0.25, z: shaped.z };
  }
  return shaped;
}

/** Point de toile visé par une tête au focus écran, réparti sur sa largeur. */
function screenFocusPoint(input: MobileAimInput): Point3 {
  const screen = input.patch.screen;
  const count = Math.max(1, input.deviceCount);
  const lane = count === 1 ? 0 : (input.deviceIndex / (count - 1)) * 2 - 1;
  const yaw = (screen.yawDeg * Math.PI) / 180;
  const offset = (lane * screen.width * TUNING.showSpreadRatio) / 2;
  return {
    x: screen.center.x + Math.cos(yaw) * offset,
    y: screen.center.y,
    z: screen.center.z - Math.sin(yaw) * offset,
  };
}

function figureAim(
  input: MobileAimInput,
  pool: readonly ReachablePoint[],
  figure: MobileFigure,
  beats: number,
  phrase: number,
  forceScreen: boolean,
): Point3 {
  if (input.frame.scene.role === "montee" && figure !== "saut" && !forceScreen) {
    const low = pathTarget(input, pool, figure, beats, phrase, false, ["zone"]);
    const high = pathTarget(input, pool, figure, beats, phrase, false, [
      "plafond",
      "ecran",
      "mur",
    ]);
    return lerpPoint(low, high, 0.15 + 0.85 * clamp01(input.frame.build));
  }
  const point = pathTarget(input, pool, figure, beats, phrase, forceScreen);
  return forceScreen ? clampToScreen(point, input.patch) : point;
}

/**
 * Poids de meneur d'une tête dans un duo, avec passage de main progressif.
 *
 * Le duo fonctionne par cycle de 16 temps : la première tête mène six temps,
 * les deux temps suivants font passer la main à la seconde, qui mène six temps,
 * puis deux temps de passage inversent les rôles. Le changement est donc une
 * transition douce de deux temps au lieu d'un basculement brutal.
 */
export function duoLeadWeight(deviceIndex: number, beats: number): number {
  const phase = wrap16(beats);
  let first: number;
  if (phase < 6) first = 1;
  else if (phase < 8) first = 1 - smootherstep((phase - 6) / 2);
  else if (phase < 14) first = 0;
  else first = smootherstep((phase - 14) / 2);
  return deviceIndex % 2 === 0 ? first : 1 - first;
}

function duoResponderTarget(
  input: MobileAimInput,
  pool: readonly ReachablePoint[],
  phrase: number,
): Point3 {
  const { patch, frame } = input;
  const screenMode =
    patchHasScreen(input) &&
    (frame.scene.role === "refrain" || (frame.chorus ?? 0) > 0.35);
  const lane = input.deviceIndex % 2 === 0 ? -1 : 1;
  if (screenMode) {
    const yaw = (patch.screen.yawDeg * Math.PI) / 180;
    const offset = lane * patch.screen.width * TUNING.showSpreadRatio * 0.25;
    return {
      x: patch.screen.center.x + Math.cos(yaw) * offset,
      y: patch.screen.center.y,
      z: patch.screen.center.z - Math.sin(yaw) * offset,
    };
  }
  const group = pickGroup(pool, preferredKinds(input, "traversee", false));
  if (group.length >= 2) {
    const sorted = [...group].sort(
      (a, b) => a.point.position.x - b.point.position.x || compareId(a.point.id, b.point.id),
    );
    const chosen = lane < 0 ? sorted[sorted.length - 1]! : sorted[0]!;
    return { ...chosen.point.position };
  }
  const anchor = anchorPoint(input);
  const reach = patch.zone.area.radius * 0.55;
  const direction = phrase % 2 === 0 ? 1 : -1;
  return {
    x: clamp(anchor.x + lane * reach * direction, -patch.room.width / 2 + 0.1, patch.room.width / 2 - 0.1),
    y: anchor.y,
    z: anchor.z,
  };
}

function mobileFigure(kind: MovementKind, frame: FrameState, accent = false): MobileFigure {
  if (accent) return "saut";
  if (frame.scene.role === "drop" && (kind === "balayage" || kind === "vague")) return "saut";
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
      return "orbite";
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
  for (const point of allAimPoints(patch)) {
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
  figure: MobileFigure,
  beats: number,
  phrase: number,
  forceScreen: boolean,
  overrideKinds?: readonly AimPointKind[],
): Point3 {
  if (pool.length === 0) return zoneCenterPoint(input.patch.zone);
  const kinds = overrideKinds ?? preferredKinds(input, figure, forceScreen);
  const group = pickGroup(pool, kinds);
  const cycle = cycleFor(input, figure, beats);
  switch (figure) {
    case "traversee":
      return traversePoint(input, group, cycle, phrase);
    case "vague":
      return wavePoint(input, group, cycle);
    case "croisement":
      return crossPoint(input, group, cycle);
    case "orbite":
      return orbitPoint(input, group, cycle);
    case "saut":
      return snapPoint(input, pool, beats, phrase);
  }
}

function preferredKinds(input: MobileAimInput, figure: MobileFigure, forceScreen: boolean): AimPointKind[] {
  if (forceScreen) return ["ecran", "zone"];
  if (input.figure === "plafond") return ["plafond", "ecran", "mur"];
  const role = input.frame.scene.role;
  if (figure === "saut") return ["ecran", "zone", "plafond", "mur"];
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
  const base = TUNING.movementCycleBeats;
  if (figure === "saut") return 1;
  if (role === "intro" || role === "finale") return base * 2;
  if (role === "montee") return base * 2;
  if (role === "drop") return Math.max(2, base * 0.75);
  return base;
}

function traversePoint(
  input: MobileAimInput,
  group: readonly ReachablePoint[],
  cycle: number,
  phrase: number,
): Point3 {
  const rows = rowsByHeight(group);
  const rowIndex = Math.floor(hash01(input.frame.seed, phrase, 71 + input.deviceIndex) * rows.length);
  const row = rows[Math.min(rows.length - 1, rowIndex)] ?? group;
  const pair = widestPair(row);
  const wave = 0.5 - 0.5 * Math.cos(2 * Math.PI * cycle);
  const layer = activeLayer(input);
  const oddSide = layer !== null ? layer.team === 1 : input.deviceIndex % 2 === 1;
  const direction = input.deviceCount > 1 && oddSide ? 1 - wave : wave;
  const path = lerpPoint(pair.first.point.position, pair.second.point.position, direction);
  return liftLane(path, input, group);
}

function wavePoint(input: MobileAimInput, group: readonly ReachablePoint[], cycle: number): Point3 {
  const box = boundsOf(group);
  const phase = 2 * Math.PI * cycle + spreadPhase(input);
  const xNorm = Math.sin(phase);
  const yNorm = Math.sin(2 * phase + 0.4);
  const zNorm = Math.sin(phase + 1.1);
  const x = box.center.x + (box.halfX || 0.8) * xNorm;
  const minY = Math.min(box.minY, box.center.y);
  const halfY = Math.max(box.halfY, input.patch.room.height * 0.22);
  const y = clamp(minY + (box.maxY - minY) * 0.5 + halfY * yNorm, 0.2, input.patch.room.height - 0.1);
  const z = box.center.z + (box.halfZ || 0.8) * zNorm;
  return { x, y, z };
}

function crossPoint(input: MobileAimInput, group: readonly ReachablePoint[], cycle: number): Point3 {
  const pair = widestPair(group);
  const first = pair.first.point.position;
  const second = pair.second.point.position;
  const side = sideOf(input);
  const wave = 0.5 - 0.5 * Math.cos(2 * Math.PI * cycle);
  const from = side < 0 ? first : second;
  const to = side < 0 ? second : first;
  const base = lerpPoint(from, to, wave);
  const arc = Math.sin(Math.PI * wave) * input.patch.room.height * 0.18;
  return {
    x: base.x,
    y: clamp(base.y + arc, 0.2, input.patch.room.height - 0.1),
    z: base.z,
  };
}

function orbitPoint(input: MobileAimInput, group: readonly ReachablePoint[], cycle: number): Point3 {
  const box = boundsOf(group);
  const count = Math.max(1, input.deviceCount);
  const offset = count === 1 ? 0 : (input.deviceIndex / count) * Math.PI;
  const phase = 2 * Math.PI * cycle + offset;
  const halfY = Math.max(box.halfY, input.patch.room.height * 0.25);
  const centerY = clamp(
    (box.minY + box.maxY) / 2,
    halfY + 0.2,
    input.patch.room.height - halfY - 0.1,
  );
  const x = box.center.x + (box.halfX || 0.8) * Math.cos(phase);
  const y = centerY + halfY * Math.sin(phase);
  const z = box.center.z - (box.halfZ || 0.5) * Math.cos(phase) * 0.4;
  return { x, y, z };
}

function snapPoint(
  input: MobileAimInput,
  pool: readonly ReachablePoint[],
  beats: number,
  phrase: number,
): Point3 {
  const step = Math.floor(beats);
  const local = beats - step;
  const eagerness = input.frame.energy >= 0.75 ? 0 : 1;
  const sequenceLength = Math.min(pool.length, 8);
  const sequence: ReachablePoint[] = [];
  const startIndex = Math.floor(
    hash01(input.frame.seed, phrase, 911 + input.deviceIndex + eagerness * 13) * pool.length,
  );
  sequence.push(pool[startIndex % pool.length]!);
  for (let index = 1; index < sequenceLength; index += 1) {
    const current = sequence[sequence.length - 1]!;
    const candidates = pool
      .filter((entry) => entry !== current)
      .map((entry) => ({
        entry,
        distance: distance3(current.point.position, entry.point.position),
      }))
      .sort((a, b) => a.distance - b.distance || compareId(a.entry.point.id, b.entry.point.id))
      .slice(0, Math.min(4, Math.max(1, pool.length - 1)));
    const pick = Math.floor(hash01(input.frame.seed, phrase, 1301 + index) * candidates.length);
    sequence.push((candidates[pick] ?? candidates[0]!).entry);
  }
  const index = step % sequence.length;
  const current = sequence[index]!.point.position;
  const previous = sequence[(index - 1 + sequence.length) % sequence.length]!.point.position;
  const move = 0.7;
  const ease = local < move ? smootherstep(local / move) : 1;
  return lerpPoint(previous, current, ease);
}

function shapeTarget(point: Point3, input: MobileAimInput, figure: MobileFigure): Point3 {
  const { frame, patch } = input;
  const room = patch.room;
  const build = clamp01(frame.build);
  const drop = clamp01(frame.drop);
  const rest = clamp01(frame.rest ?? 0);
  const withdrawal = clamp01(frame.withdrawal ?? 0);
  const lift = build * room.height * (frame.scene.role === "montee" ? 0.04 : 0.16);
  const anchor = anchorPoint(input);
  const motionScale = 1 - (1 - TUNING.withdrawalMotionScale) * withdrawal;
  let x = anchor.x + (point.x - anchor.x) * motionScale;
  let y = anchor.y + (point.y + lift - anchor.y) * motionScale;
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
  if (
    patchHasScreen(input) &&
    (role === "refrain" || (frame.chorus ?? 0) > 0.35)
  ) {
    return {
      x: input.patch.screen.center.x,
      y: input.patch.screen.center.y,
      z: input.patch.screen.center.z,
    };
  }
  return zoneCenterPoint(input.patch.zone);
}

function liftLane(point: Point3, input: MobileAimInput, _group: readonly ReachablePoint[]): Point3 {
  if (input.deviceCount <= 1) return point;
  const lane = (input.deviceIndex / Math.max(1, input.deviceCount - 1)) * 2 - 1;
  const halfDepth = input.patch.room.depth / 2 - 0.1;
  const z = clamp(point.z + lane * 0.3, -halfDepth, halfDepth);
  return { x: point.x, y: point.y, z };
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

function rowsByHeight(group: readonly ReachablePoint[]): ReachablePoint[][] {
  const rows = new Map<string, ReachablePoint[]>();
  for (const entry of group) {
    const key = (Math.round(entry.point.position.y * 10) / 10).toFixed(1);
    const row = rows.get(key) ?? [];
    row.push(entry);
    rows.set(key, row);
  }
  return [...rows.entries()]
    .sort((a, b) => Number(a[0]) - Number(b[0]) || a[0].localeCompare(b[0]))
    .map((entry) => entry[1]!)
    .filter((row) => new Set(row.map((entry) => entry.point.id)).size >= 2);
}

interface Box {
  center: Point3;
  minY: number;
  maxY: number;
  halfX: number;
  halfY: number;
  halfZ: number;
}

function boundsOf(group: readonly ReachablePoint[]): Box {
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
    return { center: { x: 0, y: 1.5, z: 0 }, minY: 1.5, maxY: 1.5, halfX: 1, halfY: 1, halfZ: 1 };
  }
  return {
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
    minY,
    maxY,
    halfX: Math.max((maxX - minX) / 2, 0.4),
    halfY: Math.max((maxY - minY) / 2, 0),
    halfZ: Math.max((maxZ - minZ) / 2, 0),
  };
}

function sideOf(input: MobileAimInput): -1 | 1 {
  const lateral = effectiveLateral(input);
  if (lateral !== undefined && Number.isFinite(lateral) && Math.abs(lateral) > 0.1) {
    return lateral < 0 ? -1 : 1;
  }
  if (input.deviceCount > 1) return input.deviceIndex % 2 === 0 ? -1 : 1;
  return -1;
}

function spreadPhase(input: MobileAimInput): number {
  if (input.deviceCount <= 1) return 0;
  const lateral = effectiveLateral(input);
  const layer = activeLayer(input);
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
function effectiveLateral(input: MobileAimInput): number | undefined {
  const layer = activeLayer(input);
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

function distance3(a: Point3, b: Point3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function compareId(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function wrap16(value: number): number {
  return ((value % 16) + 16) % 16;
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

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}
