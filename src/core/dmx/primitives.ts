/**
 * Primitives spatiales par position (issue #276).
 *
 * Une primitive ne remplace pas les figures de mouvement : elle donne à chaque
 * appareil une phase, un poids et une cible normalisée à partir de sa place
 * réelle dans la salle. Les appareils sont toujours lus dans l'ordre spatial
 * du modèle de salle, jamais dans l'ordre du patch ni par identifiant.
 *
 * Chaque primitive est une fonction pure du temps musical et de la géométrie.
 * Un patch à un seul appareil reçoit toujours la même directive neutre, pour
 * que son univers DMX ne change pas quand on passe à plusieurs appareils.
 */

import { offsetAngleDeg, tiltOffsetAngleDeg, type Point3 } from "./aim";
import { canApply, type Effect } from "./capabilities";
import type { LookName } from "./looks";
import { planSwing, type MovementLimits } from "./movements";
import type { SpatialFixture, SpatialRoom, SpatialSide } from "./spatial";
import { TUNING } from "./tuning";
import type { Fixture, Patch } from "./types";

/** Équipe d'appareil : deux équipes historiques, troisième équipe du trio. */
export type SpatialTeam = 0 | 1 | 2;

/** Primitive spatiale applicable à un groupe d'appareils. */
export type SpatialPrimitive =
  | "vague"
  | "chenillard"
  | "ping-pong"
  | "symetrie"
  | "opposition"
  | "poursuite"
  | "call-response"
  | "split"
  | "tous";

/** Ordre de déclaration des primitives, utile aux tests et outils. */
export const SPATIAL_PRIMITIVES: readonly SpatialPrimitive[] = [
  "vague",
  "chenillard",
  "ping-pong",
  "symetrie",
  "opposition",
  "poursuite",
  "call-response",
  "split",
  "tous",
];

/** Primitive associée à chaque look de phrase. */
export const SPATIAL_PRIMITIVE_BY_LOOK: Record<LookName, SpatialPrimitive> = {
  nappe: "tous",
  roue: "symetrie",
  chenillard: "chenillard",
  respiration: "tous",
  poursuite: "poursuite",
  coupe: "split",
  mono: "call-response",
};

/** Directive spatiale d'un appareil à un instant musical. */
export interface SpatialDirective {
  /** Phase normalisée du cycle pour cet appareil, 0..1. */
  phase: number;
  /** Poids lumineux relatif, 0..1. */
  weight: number;
  /** Direction ou côté visé : -1 gauche, 0 ensemble, 1 droite. */
  direction: -1 | 0 | 1;
  /** Vrai quand l'appareil mène le groupe à cet instant. */
  leader: boolean;
  /** Vrai quand l'appareil est le miroir de son partenaire latéral. */
  mirrored: boolean;
  /** Cible normalisée dans le disque utile, x vers la droite, z vers le public. */
  target: { x: number; z: number };
  /** Équipe de l'appareil : deux groupes historiques, trois au trio. */
  team: SpatialTeam;
}

/** Entrée d'évaluation d'une primitive. */
export interface SpatialPrimitiveInput {
  primitive: SpatialPrimitive;
  /** Appareils éligibles, triés spatialement. */
  devices: readonly SpatialFixture[];
  /** Identifiant de l'appareil évalué. */
  fixtureId: string;
  beatIndex: number;
  beatPhase: number;
  /** Durée d'un cycle de la primitive, en temps forts. */
  cycleBeats?: number;
  /**
   * Profil trio explicite, issu du patch complet. Faux par défaut pour les
   * appels externes : le trio n'est jamais déduit de la seule liste `devices`.
   */
  trio?: boolean;
  /** Rangs latéraux normalisés du trio, indexés par identifiant d'appareil. */
  lateralRanks?: Readonly<Record<string, number>>;
}

/** Directive neutre, partagée par tous les patches à un seul appareil. */
export function neutralDirective(cycle: number): SpatialDirective {
  return {
    phase: wrap01(cycle),
    weight: 1,
    direction: 0,
    leader: true,
    mirrored: false,
    target: { x: 0, z: 0 },
    team: 0,
  };
}

/**
 * Directives de tous les appareils d'une salle pour une primitive.
 *
 * Le tri spatial est refait ici par sécurité : une liste fournie dans le
 * désordre donne le même résultat que la liste du modèle de salle.
 */
export function spatialDirectives(
  input: Omit<SpatialPrimitiveInput, "fixtureId">,
): Map<string, SpatialDirective> {
  const devices = [...input.devices].sort(compareSpatial);
  const directives = new Map<string, SpatialDirective>();
  const cycleBeats = positiveOr(input.cycleBeats, TUNING.movementCycleBeats);
  const beats = finiteOr(input.beatIndex, 0) + clamp01(input.beatPhase);
  const cycle = wrap01(beats / cycleBeats);
  const trio = input.trio === true;
  const lateralRanks = input.lateralRanks;

  for (const device of devices) {
    directives.set(
      device.fixtureId,
      evaluatePrimitive(
        input.primitive,
        devices,
        device,
        cycle,
        trio,
        lateralRanks,
      ),
    );
  }
  return directives;
}

/** Directive d'un appareil, ou directive neutre s'il n'est pas dans le groupe. */
export function spatialDirectiveFor(
  input: SpatialPrimitiveInput,
): SpatialDirective {
  const directives = spatialDirectives(input);
  return directives.get(input.fixtureId) ?? neutralDirective(neutralCycle(input));
}

/** Appareils d'un patch qui savent réellement rendre un effet. */
export function eligibleSpatialDevices(
  room: SpatialRoom,
  fixtures: readonly Fixture[],
  effect: Effect,
): SpatialFixture[] {
  const byId = new Map(fixtures.map((fixture) => [fixture.id, fixture]));
  return room.fixtures.filter((entry) => {
    const fixture = byId.get(entry.fixtureId);
    return fixture !== undefined && canApply(fixture, effect);
  });
}

/** Raccourci : construit les appareils éligibles directement depuis le patch. */
export function spatialDevicesForEffect(
  room: SpatialRoom,
  patch: Patch,
  effect: Effect,
): SpatialFixture[] {
  return eligibleSpatialDevices(room, patch.fixtures, effect);
}

/** Cible et planification d'une primitive repliés dans les limites mécaniques. */
export interface SpatialLimitFit {
  target: { x: number; z: number };
  amplitudeScale: number;
  cycleStretch: number;
}

/**
 * Réduit une cible normalisée à ce que la mécanique de l'appareil peut tenir.
 *
 * La course et la vitesse passent par `planSwing`, le même planificateur que
 * les figures de wash : la cible est d'abord rétrécie, puis la période étirée
 * d'un multiple entier si la vitesse reste hors limite.
 */
export function fitSpatialTargetToLimits(
  target: { x: number; z: number },
  reachM: number,
  limits: MovementLimits,
  cycleBeats: number = TUNING.movementCycleBeats,
): SpatialLimitFit {
  const x = clamp(finiteOr(target.x, 0), -1, 1);
  const z = clamp(finiteOr(target.z, 0), -1, 1);
  const reach = Math.max(0, finiteOr(reachM, 0));

  if (reach <= 0) {
    return { target: { x, z }, amplitudeScale: 1, cycleStretch: 1 };
  }

  const periodSec = Math.max(
    Math.max(0, finiteOr(limits.beatPeriodSec, TUNING.movementDefaultBeatSec)) *
      Math.max(1, cycleBeats),
    TUNING.movementMinFigurePeriodSec,
  );
  const panSpan = positiveSpan(limits.panSpanDeg);
  const tiltSpan = positiveSpan(limits.tiltSpanDeg);
  // L'angle dépend de la cible par une tangente, pas linéairement : réduire la
  // cible d'un facteur k réduit l'angle de moins que k. On itère donc le plan
  // jusqu'à ce que la cible réellement atteinte tienne dans les limites.
  let scale = 1;
  let cycleStretch = 1;
  for (let pass = 0; pass < 16; pass += 1) {
    const panAngle = offsetAngleDeg(reach * Math.abs(x * scale), limits.distanceM);
    const tiltAngle = tiltOffsetAngleDeg(
      reach * Math.hypot(x, z) * scale,
      limits.distanceM,
      limits.verticalM,
    );
    const pan = planSwing(
      panAngle,
      periodSec,
      limits.panMaxSpeedDegPerSec,
      panSpan,
    );
    const tilt = planSwing(
      tiltAngle,
      periodSec,
      limits.tiltMaxSpeedDegPerSec,
      tiltSpan,
    );
    cycleStretch = Math.max(cycleStretch, pan.cycleStretch, tilt.cycleStretch);
    const reduction = Math.min(pan.amplitudeScale, tilt.amplitudeScale);
    if (reduction >= 1 - 1e-9) break;
    scale *= reduction;
    if (scale <= 1e-12) {
      scale = 0;
      break;
    }
  }
  const amplitudeScale = clamp01(scale);

  return {
    target: { x: x * amplitudeScale, z: z * amplitudeScale },
    amplitudeScale,
    cycleStretch,
  };
}

function evaluatePrimitive(
  primitive: SpatialPrimitive,
  devices: readonly SpatialFixture[],
  device: SpatialFixture,
  cycle: number,
  trio: boolean,
  lateralRanks?: Readonly<Record<string, number>>,
): SpatialDirective {
  if (devices.length <= 1) return neutralDirective(cycle);

  const count = devices.length;
  const index = devices.indexOf(device);
  const position = devicePosition(devices, index);
  const sideSign = sideSignOf(device.side);
  const floor = clamp01(TUNING.chaseFloor);
  const team = teamFor(devices, device, index, trio, lateralRanks);
  const applyTrio = trio && trioRankFor(device, lateralRanks) !== undefined;

  switch (primitive) {
    case "tous":
      return {
        phase: cycle,
        weight: 1,
        direction: 0,
        leader: true,
        mirrored: false,
        target: { x: 0, z: 0 },
        team,
      };
    case "vague":
      return vague(cycle, position, sideSign, team, floor);
    case "chenillard":
      return chenillard(cycle, index, count, position, sideSign, team, floor);
    case "ping-pong":
      return pingPong(cycle, position, count, team, floor);
    case "symetrie":
      return symetrie(cycle, device, sideSign, team, trio, lateralRanks);
    case "opposition":
      return opposition(cycle, team, sideSign, floor, applyTrio);
    case "poursuite":
      return poursuite(cycle, index, count, position, team, floor);
    case "call-response":
      return callResponse(cycle, team, sideSign, floor, applyTrio);
    case "split":
      return split(cycle, index, floor, team, applyTrio);
    default:
      return { ...neutralDirective(cycle), team };
  }
}

function vague(
  cycle: number,
  position: number,
  sideSign: -1 | 0 | 1,
  team: SpatialTeam,
  floor: number,
): SpatialDirective {
  const phase = wrap01(cycle - position * 0.5);
  const angle = 2 * Math.PI * phase;
  const weight = floor + (1 - floor) * (0.5 + 0.5 * Math.cos(angle));
  return {
    phase,
    weight,
    direction: sideSign,
    leader: false,
    mirrored: sideSign !== 0,
    target: { x: Math.sin(angle) * 0.75, z: Math.sin(2 * angle) * 0.35 },
    team,
  };
}

function chenillard(
  cycle: number,
  index: number,
  count: number,
  position: number,
  sideSign: -1 | 0 | 1,
  team: SpatialTeam,
  floor: number,
): SpatialDirective {
  const stride = Math.max(1, count);
  const phase = wrap01(cycle - index / stride);
  const wave = 0.5 + 0.5 * Math.cos(2 * Math.PI * phase);
  return {
    phase,
    weight: floor + (1 - floor) * wave,
    direction: 1,
    leader: wave >= 1 - 1e-9,
    mirrored: false,
    target: { x: (position * 2 - 1) * 0.8, z: sideSign * 0.1 },
    team,
  };
}

function pingPong(
  cycle: number,
  position: number,
  count: number,
  team: SpatialTeam,
  floor: number,
): SpatialDirective {
  const outbound = cycle < 0.5;
  const travel = outbound ? cycle * 2 : (1 - cycle) * 2;
  const width = 1 / Math.max(1, count - 1);
  const distance = Math.abs(position - travel);
  const weight = floor + (1 - floor) * clamp01(1 - distance / width);
  return {
    phase: wrap01(travel),
    weight,
    direction: outbound ? 1 : -1,
    leader: distance <= 1e-9,
    mirrored: false,
    target: { x: (travel * 2 - 1) * 0.8, z: 0 },
    team,
  };
}

function symetrie(
  cycle: number,
  device: SpatialFixture,
  sideSign: -1 | 0 | 1,
  team: SpatialTeam,
  trio: boolean,
  lateralRanks?: Readonly<Record<string, number>>,
): SpatialDirective {
  // Au trio, seuls les washes mobiles portent un rang normalisé ; un fixe
  // garde sa magnitude historique au lieu de recevoir un rang fabriqué.
  const trioRank = trio ? trioRankFor(device, lateralRanks) : undefined;
  const magnitude =
    trioRank !== undefined ? Math.abs(trioRank) : Math.abs(device.lateral);
  const phase = wrap01(cycle + magnitude * 0.25);
  const sweep = Math.sin(2 * Math.PI * phase) * 0.8;
  return {
    phase,
    weight: 0.5 + 0.5 * Math.cos(2 * Math.PI * phase),
    direction: sideSign,
    leader: false,
    mirrored: sideSign !== 0,
    target: { x: sideSign * sweep, z: Math.abs(device.depth) * 0.2 },
    team,
  };
}

function opposition(
  cycle: number,
  team: SpatialTeam,
  sideSign: -1 | 0 | 1,
  floor: number,
  trio: boolean,
): SpatialDirective {
  const phase = trio
    ? wrap01(cycle + team / 3)
    : wrap01(cycle + (team === 1 ? 0.5 : 0));
  const wave = 0.5 + 0.5 * Math.cos(2 * Math.PI * phase);
  const direction: -1 | 0 | 1 = trio
    ? team === 0
      ? 1
      : team === 2
        ? -1
        : 0
    : team === 0
      ? 1
      : -1;
  return {
    phase,
    weight: floor + (1 - floor) * wave,
    direction,
    leader: wave >= 0.5,
    mirrored: false,
    target: { x: direction * wave * 0.8, z: sideSign * 0.1 },
    team,
  };
}

function poursuite(
  cycle: number,
  index: number,
  count: number,
  position: number,
  team: SpatialTeam,
  floor: number,
): SpatialDirective {
  const active = Math.floor(cycle * count) % count;
  const leader = index === active;
  return {
    phase: cycle,
    weight: leader ? 1 : floor,
    direction: 1,
    leader,
    mirrored: false,
    target: { x: (position * 2 - 1) * 0.6, z: 0 },
    team,
  };
}

function callResponse(
  cycle: number,
  team: SpatialTeam,
  sideSign: -1 | 0 | 1,
  floor: number,
  trio: boolean,
): SpatialDirective {
  if (trio) {
    // Trois équipes se répondent tour à tour : gauche, centre, droite.
    const activeTeam = (Math.floor(wrap01(cycle) * 3 + 1e-9) % 3) as SpatialTeam;
    const local = wrap01(cycle * 3);
    const isLeader = team === activeTeam;
    const weight = isLeader ? floor + (1 - floor) * (1 - local) : floor;
    const direction: -1 | 0 | 1 = isLeader
      ? team === 0
        ? -1
        : team === 2
          ? 1
          : 0
      : 0;
    const leaderTarget = team === 0 ? -0.8 : team === 2 ? 0.8 : 0;
    return {
      phase: local,
      weight,
      direction,
      leader: isLeader,
      mirrored: false,
      target: { x: isLeader ? leaderTarget : sideSign * 0.1, z: 0 },
      team,
    };
  }
  const activeTeam: 0 | 1 = cycle < 0.5 ? 0 : 1;
  const local = wrap01(cycle * 2);
  const isLeader = team === activeTeam;
  const weight = isLeader ? floor + (1 - floor) * (1 - local) : floor;
  const direction: -1 | 0 | 1 = isLeader ? (team === 0 ? -1 : 1) : 0;
  return {
    phase: local,
    weight,
    direction,
    leader: isLeader,
    mirrored: false,
    target: { x: isLeader ? (team === 0 ? -0.8 : 0.8) : sideSign * 0.1, z: 0 },
    team,
  };
}

function split(
  cycle: number,
  index: number,
  floor: number,
  team: SpatialTeam,
  trio: boolean,
): SpatialDirective {
  if (trio) {
    const activeTeam = (Math.floor(wrap01(cycle) * 3 + 1e-9) % 3) as SpatialTeam;
    const active = team === activeTeam;
    const direction: -1 | 0 | 1 =
      activeTeam === 0 ? -1 : activeTeam === 2 ? 1 : 0;
    return {
      phase: cycle,
      weight: active ? 1 : floor,
      direction,
      leader: active,
      mirrored: false,
      target: { x: direction * 0.6, z: 0 },
      team,
    };
  }
  const historicalTeam: 0 | 1 = index % 2 === 0 ? 0 : 1;
  const activeTeam: 0 | 1 = cycle < 0.5 ? 0 : 1;
  const active = historicalTeam === activeTeam;
  return {
    phase: cycle,
    weight: active ? 1 : floor,
    direction: activeTeam === 0 ? -1 : 1,
    leader: active,
    mirrored: false,
    target: { x: activeTeam === 0 ? -0.6 : 0.6, z: 0 },
    team: historicalTeam,
  };
}

/**
 * Course mécanique utilisable, ouverte si elle est dégénérée.
 *
 * Un zéro de tilt arrondi au dixième peut placer le repos exactement sur une
 * butée et donner une course nulle. La traiter comme une contrainte nulle
 * ferait sauter l'amplitude à zéro dès que la cible quitte le centre ; on
 * l'ignore pour que l'amplitude reste continue autour de zéro.
 */
function positiveSpan(spanDeg: number): number {
  if (!Number.isFinite(spanDeg) || spanDeg <= 1e-3) return Infinity;
  return spanDeg;
}

/** Position relative 0..1 de l'appareil sur la largeur, ou rang si empilés. */
function devicePosition(devices: readonly SpatialFixture[], index: number): number {
  const laterals = devices.map((device) => device.lateral);
  const min = Math.min(...laterals);
  const max = Math.max(...laterals);
  if (max - min > 0.05) return clamp01((devices[index]!.lateral - min) / (max - min));
  if (devices.length <= 1) return 0;
  return clamp01(index / (devices.length - 1));
}

/**
 * Rang trio d'un wash mobile effectivement présent dans le profil, sinon
 * `undefined` : un appareil hors trio (fixe, scanner, autre) n'en reçoit pas.
 */
function trioRankFor(
  device: SpatialFixture,
  lateralRanks?: Readonly<Record<string, number>>,
): number | undefined {
  if (device.category !== "wash-mobile") return undefined;
  const rank = lateralRanks?.[device.fixtureId];
  return rank !== undefined && Number.isFinite(rank) ? rank : undefined;
}

/**
 * Équipes historiques à deux groupes, ou trois équipes au trio explicite.
 *
 * Trois têtes du profil trio forment trois équipes distinctes (gauche 0,
 * centre 1, droite 2) au lieu de regrouper le centre avec la gauche. Hors
 * profil trio, la répartition historique est conservée à l'identique.
 */
function teamFor(
  devices: readonly SpatialFixture[],
  device: SpatialFixture,
  index: number,
  trio: boolean,
  lateralRanks?: Readonly<Record<string, number>>,
): SpatialTeam {
  const trioRank = trio ? trioRankFor(device, lateralRanks) : undefined;
  if (trioRank !== undefined) {
    return (Math.round(trioRank) + 1) as SpatialTeam;
  }
  const hasLeft = devices.some((entry) => entry.side === "gauche");
  const hasRight = devices.some((entry) => entry.side === "droite");
  if (hasLeft && hasRight && device.side !== "centre") {
    return device.side === "droite" ? 1 : 0;
  }
  return index % 2 === 0 ? 0 : 1;
}

function sideSignOf(side: SpatialSide): -1 | 0 | 1 {
  if (side === "gauche") return -1;
  if (side === "droite") return 1;
  return 0;
}

function neutralCycle(input: Pick<SpatialPrimitiveInput, "beatIndex" | "beatPhase" | "cycleBeats">): number {
  const cycleBeats = positiveOr(input.cycleBeats, TUNING.movementCycleBeats);
  return wrap01((finiteOr(input.beatIndex, 0) + clamp01(input.beatPhase)) / cycleBeats);
}

function compareSpatial(left: SpatialFixture, right: SpatialFixture): number {
  if (left.rank !== right.rank) return left.rank - right.rank;
  if (left.fixtureId < right.fixtureId) return -1;
  if (left.fixtureId > right.fixtureId) return 1;
  return 0;
}

function wrap01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return ((value % 1) + 1) % 1;
}

function positiveOr(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return value;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

/** Point 3D d'une cible normalisée, exporté pour les tests de géométrie. */
export function spatialTargetPoint(
  center: Point3,
  target: { x: number; z: number; lift?: number },
  radiusM: number,
  ceilingHeightM?: number,
): Point3 {
  const ceiling =
    ceilingHeightM !== undefined && Number.isFinite(ceilingHeightM)
      ? Math.max(center.y, ceilingHeightM)
      : center.y;
  const lift = clamp01(target.lift ?? 0);
  return {
    x: center.x + target.x * radiusM,
    y: center.y + (ceiling - center.y) * lift,
    z: center.z + target.z * radiusM,
  };
}
