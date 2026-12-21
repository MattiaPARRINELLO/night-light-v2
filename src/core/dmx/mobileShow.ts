/**
 * Chorégraphie de mouvement des têtes mobiles sur les points de visée du show.
 *
 * Contrairement aux figures historiques, confinées dans le disque de la zone à
 * hauteur fixe, cette chorégraphie circule en 3D entre les points dérivés de la
 * salle, de l'écran et du public. Chaque figure est une fonction pure du temps
 * musical et de la graine : même frame, même cible, aucun état conservé.
 */

import type { FrameState } from "../families/types";
import { angularDeltaDeg, type Point3 } from "./aim";
import { hash01 } from "./hash";
import type { MovementKind } from "./movements";
import { allAimPoints } from "./points";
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
}

/** Pose moteur résolue d'une tête mobile, en coordonnées absolues du moteur. */
export interface MobilePose {
  /** Point 3D réellement visé (avant rampe de portée). */
  target: Point3;
  /** Coordonnée pan dans `[panZeroDeg, panZeroDeg + panRangeDeg]`. */
  panMotorDeg: number;
  /** Coordonnée tilt dans `[tiltZeroDeg, tiltZeroDeg + tiltRangeDeg]`. */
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
  const phraseBeats = Math.max(1, TUNING.movementPhraseBeats);
  const phrase = Math.max(0, Math.floor(beats / phraseBeats));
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
    target = lerpPoint(target, screen, chorus);
  }

  if (input.deviceCount === 2 && !accent && figure !== "saut") {
    const lead = duoLeadWeight(input.deviceIndex, beats);
    const responder = duoResponderTarget(input, pool, phrase);
    target = lerpPoint(responder, target, lead);
  }
  return shapeTarget(target, input, figure);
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
    const low = pathTarget(input, pool, figure, beats, phrase, false, ["zone", "public"]);
    const high = pathTarget(input, pool, figure, beats, phrase, false, [
      "plafond",
      "ecran",
      "mur",
    ]);
    return lerpPoint(low, high, 0.15 + 0.85 * clamp01(input.frame.build));
  }
  return pathTarget(input, pool, figure, beats, phrase, forceScreen);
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
  const cycleBeats = cycleBeatsFor(input.frame, figure);
  const cycle = beats / cycleBeats;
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
  if (forceScreen) return ["ecran", "public", "zone"];
  if (input.figure === "plafond") return ["plafond", "ecran", "mur"];
  const role = input.frame.scene.role;
  if (figure === "saut") return ["ecran", "zone", "public", "plafond", "mur"];
  if (role === "refrain") return ["ecran", "public", "zone"];
  if (role === "drop") return ["public", "zone", "ecran"];
  if (role === "montee") return ["plafond", "ecran", "mur", "zone"];
  if (role === "finale") return ["public", "mur", "plafond", "ecran", "zone"];
  if (role === "intro") return ["zone", "mur", "public", "ecran"];
  if (figure === "orbite") return ["zone", "public", "mur", "plafond", "ecran"];
  return ["zone", "public", "mur", "ecran", "plafond"];
}

function pickGroup(pool: readonly ReachablePoint[], kinds: readonly AimPointKind[]): ReachablePoint[] {
  for (const kind of kinds) {
    const candidates = pool.filter((entry) => entry.point.kind === kind);
    if (candidates.length >= 2) return candidates;
  }
  return [...pool];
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
  const direction = input.deviceCount > 1 && input.deviceIndex % 2 === 1 ? 1 - wave : wave;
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
  const rest = clamp01(Math.max(frame.rest ?? 0, frame.withdrawal ?? 0));
  const lift = build * room.height * (frame.scene.role === "montee" ? 0.04 : 0.16);
  const anchor = anchorPoint(input);
  let x = point.x;
  let y = clamp(point.y + lift, 0.15, room.height - 0.1);
  let z = point.z;
  if (drop > 0 && figure !== "saut") {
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
  if (input.lateral !== undefined && Number.isFinite(input.lateral) && Math.abs(input.lateral) > 0.1) {
    return input.lateral < 0 ? -1 : 1;
  }
  if (input.deviceCount > 1) return input.deviceIndex % 2 === 0 ? -1 : 1;
  return -1;
}

function spreadPhase(input: MobileAimInput): number {
  if (input.deviceCount <= 1) return 0;
  if (input.lateral !== undefined && Number.isFinite(input.lateral)) return input.lateral * 0.7;
  return (input.deviceIndex / input.deviceCount) * Math.PI * 2;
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
