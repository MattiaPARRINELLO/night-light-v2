/**
 * Compilateur d'intentions de cue vers un plan par appareil (issue #277).
 *
 * Un cue porte une intention commune (ouvrir, fermer, frapper, balayer,
 * poursuivre, blanc, respirer, repos, thème, fin). Le compilateur la décline
 * selon la taille de la salle sans changer sa sémantique :
 *
 * - un appareil : variante mono, la plus riche, toutes les couches capables
 *   sont superposées sur la même lampe avec un look solo ;
 * - deux appareils : duo en symétrie, un côté mène et l'autre répond ;
 * - quatre ou six appareils : troupe, les couches sont réparties par zones et
 *   par rôles (wash de fond, mouvements, accents d'impact, strobes).
 *
 * Chaque couche est une fonction pure du temps musical et de la géométrie.
 * Les capacités de l'appareil, ses limites mécaniques et le budget de sécurité
 * du cue sont appliqués avant de renvoyer le plan : un appareil ne reçoit
 * jamais une couche qu'il ne sait pas rendre.
 */

import type { Mood, SceneReason, SceneRole } from "../show";
import type {
  ColorPolicy,
  CueColorRole,
  CueColorStep,
  CueFocus,
  CueGesture,
  CueIntent,
  CueSafety,
  PhraseGestureKind,
} from "../score";
import { aimAngles, usableSpanDeg } from "./aim";
import type { AmbientPattern, SoloAmbientPattern } from "./ambient";
import { canApply } from "./capabilities";
import { hash01 } from "./hash";
import {
  trioRankSide,
  trioRoleAtRank,
  trioRoleWeight,
  type TrioRole,
} from "./kick";
import {
  lookbookForRole,
  soloLookbookForRole,
  type CueLookStep,
  type LookName,
  type SoloLookName,
} from "./looks";
import { movementPoint, type MovementKind, type MovementLimits } from "./movements";
import {
  fitSpatialTargetToLimits,
  neutralDirective,
  spatialDirectives,
  type SpatialDirective,
  type SpatialPrimitive,
  type SpatialTeam,
} from "./primitives";
import { rigProfile, type RigProfile } from "./rig";
import { spatialRoom, type SpatialFixture, type SpatialRole, type SpatialSide } from "./spatial";
import { TUNING } from "./tuning";
import type { Fixture, FixtureRole, Patch } from "./types";
import { zoneCenterPoint } from "./zone";

/** Intention qu'un cue peut demander à la salle. */
export type CueIntention =
  | "ouvrir"
  | "fermer"
  | "frapper"
  | "balayer"
  | "poursuivre"
  | "blanc"
  | "respirer"
  | "repos"
  | "theme"
  | "fin";

/** Ordre stable de toutes les intentions, utile aux tests et outils. */
export const CUE_INTENTIONS: readonly CueIntention[] = [
  "ouvrir",
  "fermer",
  "frapper",
  "balayer",
  "poursuivre",
  "blanc",
  "respirer",
  "repos",
  "theme",
  "fin",
];

/** Variante d'un plan de cue selon le nombre d'appareils. */
export type CueVariant = "mono" | "duo" | "troupe";

/** Version du format de plan compilé. */
export const COMPILED_PLAN_VERSION = 1;

/** Cue minimal lisible par le compilateur, sans dépendre de la partition complète. */
export interface CueCompileSource {
  index?: number;
  start: number;
  end: number;
  role: SceneRole;
  mood: Mood;
  reason: SceneReason;
  intent: CueIntent;
  gestures: readonly Pick<CueGesture, "kind" | "intensity" | "start" | "end">[];
  looks?: readonly CueLookStep[];
  /** Histoire de couleur du cue (#274), lue à l'instant compilé quand elle existe. */
  colors?: readonly CueColorStep[];
  safety: CueSafety;
}

/** Couche de wash de fond d'un appareil. */
export interface CueWashLayer {
  active: boolean;
  /** Niveau de base, 0..1, avant la courbe du directeur. */
  level: number;
  color: "theme" | "accent" | "white";
  pattern: AmbientPattern | SoloAmbientPattern;
  /** Vrai pour la variante mono : vocabulaire temporel solo. */
  solo: boolean;
  /** Poids spatial de l'appareil dans la primitive, 0..1. */
  weight: number;
  phase: number;
  side: -1 | 0 | 1;
}

/** Couche de mouvement d'un appareil mobile. */
export interface CueMovementLayer {
  active: boolean;
  kind: MovementKind;
  primitive: SpatialPrimitive;
  phase: number;
  weight: number;
  direction: -1 | 0 | 1;
  leader: boolean;
  mirrored: boolean;
  team: SpatialTeam;
  /** Cible normalisée déjà repliée dans la mécanique de l'appareil. */
  target: { x: number; z: number; lift?: number };
  amplitudeScale: number;
  cycleStretch: number;
  cycleBeats: number;
  /** Multiple de la durée d'une mesure appliqué au cycle, 1 par défaut. */
  cycleFactor?: number;
}

/** Couche d'accent d'impact : flash de dimmer et blanc ponctuel. */
export interface CueAccentLayer {
  active: boolean;
  white: boolean;
  /** Niveau d'éclat plafonné par le budget de flash du cue, 0..1. */
  level: number;
  /** Expression normalisée, 0..1, sans le plafond du cue. */
  weight: number;
  color: "white" | "accent" | "theme";
  leader: boolean;
  side: -1 | 0 | 1;
}

/** Couche de strobe : canal matériel si présent, sinon hachage du dimmer. */
export interface CueStrobeLayer {
  active: boolean;
  /** Intensité plafonnée par le budget de strobe du cue, 0..1. */
  intensity: number;
  /** Expression normalisée, 0..1, sans le plafond du cue. */
  weight: number;
  /** Fréquence indicative du plan, pour le débogage : le canal réel suit le tirage tenu de la frame. */
  frequencyHz: number;
  hardware: boolean;
  leader: boolean;
  side: -1 | 0 | 1;
}

/** Couches superposées d'un appareil. */
export interface CueDeviceLayers {
  wash: CueWashLayer;
  movement: CueMovementLayer;
  accent: CueAccentLayer;
  strobe: CueStrobeLayer;
}

/** Plan compilé pour un appareil. */
export interface CueDevicePlan {
  fixtureId: string;
  variant: CueVariant;
  role: FixtureRole;
  spatialRoles: readonly SpatialRole[];
  side: SpatialSide;
  rank: number;
  capabilities: {
    color: boolean;
    movement: boolean;
    /** Vrai si l'appareil peut émettre un strobe, matériel ou par hachage du dimmer. */
    emits: boolean;
    hardwareStrobe: boolean;
  };
  /** Budget effectivement accordé à cet appareil après capacités et mode réduit. */
  safety: CueSafety;
  layers: CueDeviceLayers;
  /** Couche de mouvement de l'étape précédente pendant un fondu de look. */
  previousMovement: CueMovementLayer | null;
  /** Vrai pour la variante mono. */
  solo: boolean;
  /** Look multi-appareils retenu. */
  look: LookName;
  /** Look solo retenu quand la salle a un seul appareil, sinon `null`. */
  soloLook: SoloLookName | null;
}

/** Couverture d'une couche : identifiants d'appareils qui la portent. */
export interface CueLayerCoverage {
  wash: string[];
  movement: string[];
  accent: string[];
  strobe: string[];
}

/** Plan compilé complet d'un cue pour un patch et un instant musical. */
export interface CompiledCuePlan {
  version: typeof COMPILED_PLAN_VERSION;
  cueIndex: number;
  variant: CueVariant;
  intentions: readonly CueIntention[];
  primary: CueIntention;
  /** Budget du cue après application du mode réduit. */
  safety: CueSafety;
  /** Appareils portant chaque couche. */
  coverage: CueLayerCoverage;
  devices: CueDevicePlan[];
}

/** Options de compilation d'un cue. */
export interface CompileCueOptions {
  patch: Patch;
  /** Temps musical pour les phases spatiales et le choix de l'étape de look. */
  beatIndex?: number;
  beatPhase?: number;
  beatPeriodSec?: number;
  /** Nombre de temps par mesure (3 ou 4) pour aligner les cycles sur la mesure. */
  meterBeats?: number;
  /** Instant dans le cue pour choisir l'étape de look courante. */
  time?: number;
  /** Graine du morceau, pour les replis qui n'ont pas de partition. */
  seed?: number;
  /** Mode réduit : annule flash, strobe, blanc et mouvement. */
  reduced?: boolean;
  /** Budget imposé (tests, outils), prioritaire sur celui du cue. */
  safety?: CueSafety;
  /** Intentions explicites, prioritaires sur la lecture du cue. */
  intentions?: readonly CueIntention[];
}

/** Options de compilation directe d'une liste d'intentions. */
export interface CompileIntentionsOptions extends Omit<CompileCueOptions, "intentions"> {
  cue?: CueCompileSource;
  role?: SceneRole;
  mood?: Mood;
  energy?: number;
  color?: ColorPolicy;
  focus?: CueFocus;
  looks?: readonly CueLookStep[];
}

const FULL_SAFETY: CueSafety = { flash: 1, strobe: 1, white: true, motion: true };
const REDUCED_SAFETY: CueSafety = { flash: 0, strobe: 0, white: false, motion: false };

/** Ordre sémantique qui départage plusieurs intentions dans un même cue. */
const SEMANTIC_ORDER: readonly CueIntention[] = [
  "repos",
  "fin",
  "fermer",
  "frapper",
  "blanc",
  "ouvrir",
  "poursuivre",
  "balayer",
  "respirer",
  "theme",
];

/** Richesse d'un look solo, pour choisir le plus expressif en variante mono. */
const SOLO_RICHNESS: Record<SoloLookName, number> = {
  pose: 1,
  pouls: 2,
  derive: 3,
  onde: 3,
  respiration: 4,
  eclat: 4,
  bascule: 5,
};

/** Figure et primitive associées à chaque intention. */
const INTENTION_MOTION: Record<
  CueIntention,
  { kind: MovementKind; primitive: SpatialPrimitive; cycleFactor: number }
> = {
  ouvrir: { kind: "balayage", primitive: "vague", cycleFactor: 1 },
  fermer: { kind: "croisement", primitive: "symetrie", cycleFactor: 1 },
  frapper: { kind: "croisement", primitive: "opposition", cycleFactor: 1 },
  balayer: { kind: "balayage", primitive: "vague", cycleFactor: 1 },
  poursuivre: { kind: "vague", primitive: "poursuite", cycleFactor: 1 },
  blanc: { kind: "croisement", primitive: "tous", cycleFactor: 1 },
  respirer: { kind: "cercle", primitive: "vague", cycleFactor: 2 },
  repos: { kind: "balayage", primitive: "tous", cycleFactor: 2 },
  theme: { kind: "vague", primitive: "symetrie", cycleFactor: 1 },
  fin: { kind: "croisement", primitive: "symetrie", cycleFactor: 2 },
};

/**
 * Variante imposée par la salle, lue sur le même profil que le directeur.
 *
 * Dès qu'une tête mobile est installée, le mode de la salle (solo, duo, troupe)
 * décide de la variante, comme pour les moteurs, les kicks et les strobes. Une
 * salle sans tête mobile garde la distribution historique selon son nombre
 * d'appareils fixes.
 */
export function cueVariantFor(
  patch: Patch,
  rig: RigProfile = rigProfile(patch),
): CueVariant {
  if (rig.mobileCount === 0) {
    if (patch.fixtures.length <= 1) return "mono";
    return patch.fixtures.length === 2 ? "duo" : "troupe";
  }
  if (rig.mode === "solo") return "mono";
  if (rig.mode === "couple") return "duo";
  return rig.mode;
}

/** Intentions déduites d'un cue, dans l'ordre stable du vocabulaire. */
export function intentionsFromCue(cue: CueCompileSource): CueIntention[] {
  const kinds = new Set<PhraseGestureKind>(cue.gestures.map((gesture) => gesture.kind));
  const energy = clamp01(cue.intent.energy);
  const calm = cue.mood === "calme" || cue.mood === "sombre";
  const wanted = new Set<CueIntention>();

  if (cue.role === "intro" || cue.reason === "ouverture") wanted.add("ouvrir");
  if (cue.role === "finale" || cue.reason === "finale") {
    wanted.add("fermer");
    wanted.add("fin");
  }
  if (kinds.has("retomber")) wanted.add("fermer");
  if (cue.role === "drop" || cue.reason === "drop" || kinds.has("frapper")) wanted.add("frapper");
  if (
    cue.role === "montee" ||
    cue.role === "couplet" ||
    cue.reason === "build" ||
    kinds.has("monter")
  ) {
    wanted.add("balayer");
  }
  if (cue.role === "refrain" || kinds.has("varier")) wanted.add("poursuivre");
  // Le blanc n'est demandé que si la politique le nomme, ou pour un impact
  // d'écran très énergique en drop ou refrain : un couplet ne blanchit jamais.
  if (
    cue.intent.color === "white" ||
    (cue.safety.white &&
      cue.intent.focus === "ecran" &&
      energy >= 0.85 &&
      (cue.role === "drop" || cue.role === "refrain"))
  ) {
    wanted.add("blanc");
  }
  if (kinds.has("respirer") || calm || cue.mood === "aerien") wanted.add("respirer");
  // Repos : énergie très basse, couplet calme ou budget de sécurité éteint.
  if (
    energy <= 0.2 ||
    (cue.role === "couplet" && calm && energy < 0.35) ||
    (!cue.safety.flash && !cue.safety.strobe && !cue.safety.motion)
  ) {
    wanted.add("repos");
  }
  // La dominante thématique reste toujours présente : les autres intentions
  // la ponctuent sans jamais la remplacer complètement.
  wanted.add("theme");
  return CUE_INTENTIONS.filter((intention) => wanted.has(intention));
}

/** Intention dominante d'un jeu d'intentions, selon l'ordre sémantique. */
export function primaryIntention(intentions: readonly CueIntention[]): CueIntention {
  for (const candidate of SEMANTIC_ORDER) {
    if (intentions.includes(candidate)) return candidate;
  }
  return intentions[0] ?? "theme";
}

/** Compile le cue courant vers un plan par appareil. */
export function compileCue(
  cue: CueCompileSource,
  options: CompileCueOptions,
): CompiledCuePlan {
  const intentions = normalizeIntentions(options.intentions ?? intentionsFromCue(cue));
  return compileResolved(cue, intentions, options);
}

/** Alias explicite de `compileCue`, pour les appelants qui parlent de plan. */
export function compileCuePlan(
  cue: CueCompileSource,
  options: CompileCueOptions,
): CompiledCuePlan {
  return compileCue(cue, options);
}

/** Compile une liste explicite d'intentions, avec un cue optionnel pour le budget. */
export function compileIntentions(
  intentions: readonly CueIntention[],
  options: CompileIntentionsOptions,
): CompiledCuePlan {
  const normalized = normalizeIntentions(intentions);
  const cue = options.cue ?? syntheticCue(normalized, options);
  return compileResolved(cue, normalized, {
    ...options,
    intentions: normalized,
  });
}

function compileResolved(
  cue: CueCompileSource,
  intentions: readonly CueIntention[],
  options: CompileCueOptions,
): CompiledCuePlan {
  const patch = options.patch;
  const rig = rigProfile(patch);
  const variant = cueVariantFor(patch, rig);
  const trio = rig.trio === true;
  const lateralRanks = rig.lateralRanks;
  // Le vocabulaire solo ne s'applique qu'à une salle d'un seul appareil : une
  // tête mobile entourée de PAR fixes garde les motifs multi-appareils.
  const soloRoom = variant === "mono" && patch.fixtures.length <= 1;
  // Une tête mobile seule dans une salle de plusieurs appareils garde le
  // vocabulaire mono pour son mouvement, mais les autres couches se répartissent
  // comme sur plusieurs appareils : les PAR fixes ne doivent pas s'éteindre.
  const groupVariant: CueVariant =
    variant === "mono" && patch.fixtures.length > 1 ? "duo" : variant;
  const spatial = spatialRoom(patch);
  const fixtureById = new Map(patch.fixtures.map((fixture) => [fixture.id, fixture]));
  const beatIndex = finiteOr(options.beatIndex, 0);
  const beatPhase = clamp01(finiteOr(options.beatPhase, 0));
  const beatPeriodSec = positiveOr(options.beatPeriodSec, TUNING.movementDefaultBeatSec);
  const reduced = options.reduced === true;
  const safety = effectiveSafety(options.safety ?? cue.safety, reduced);
  const primary = primaryIntention(intentions);
  const flags = intentionFlags(intentions);
  const energy = clamp01(cue.intent.energy);
  const time = finiteOr(options.time, cue.start);
  const looks = cue.looks ?? [];
  const lookStep = currentLookStep(looks, time, cue.start);
  const lookIndex = lookStep === null ? -1 : looks.indexOf(lookStep);
  const previousLookStep = lookIndex > 0 ? looks[lookIndex - 1]! : null;
  const look = resolveLook(cue, lookStep, options.seed ?? 0, cue.index ?? 0);
  const soloLook =
    soloRoom ? resolveSoloLook(cue, lookStep, options.seed ?? 0, cue.index ?? 0) : null;
  const colorRole = currentColorRole(cue.colors, time);
  const motion = INTENTION_MOTION[primary];
  const movementKind = lookStep?.movement ?? motion.kind;
  const movementPrimitive = lookStep?.movement
    ? PRIMITIVE_BY_MOVEMENT[lookStep.movement]
    : motion.primitive;

  const ordered = spatial.fixtures.filter((entry) => fixtureById.has(entry.fixtureId));
  const colorDevices = ordered.filter((entry) => canApply(fixtureById.get(entry.fixtureId)!, "couleur"));
  const motionDevices = ordered.filter((entry) =>
    canApply(fixtureById.get(entry.fixtureId)!, "mouvement"),
  );
  const emitDevices = ordered.filter((entry) => canEmit(fixtureById.get(entry.fixtureId)!));

  const washIds = new Set(
    distributionFor(washDevicesFor(colorDevices, fixtureById, groupVariant), groupVariant),
  );
  const accentIds = new Set(
    distributionFor(
      accentDevicesFor(
        colorDevices,
        fixtureById,
        groupVariant,
        beatIndex,
        trio,
        lateralRanks,
      ),
      groupVariant,
    ),
  );
  const strobeIds = new Set(
    distributionFor(
      strobeDevicesFor(
        emitDevices,
        fixtureById,
        groupVariant,
        beatIndex,
        trio,
        lateralRanks,
      ),
      groupVariant,
    ),
  );

  const meterBeats =
    options.meterBeats !== undefined &&
    Number.isFinite(options.meterBeats) &&
    options.meterBeats >= 1
      ? Math.round(options.meterBeats)
      : 4;
  const cycleBeats = meterBeats * motion.cycleFactor;
  // Le repos éteint la lumière, pas les moteurs : une tête continue sa figure
  // dans le noir et se replace ainsi avant le moment suivant. Seule une
  // sécurité de mouvement coupée l'immobilise.
  const movementWanted = motionDevices.length > 0 && safety.motion && intentions.length > 0;
  const movementDirectives = movementWanted
    ? spatialDirectives({
        primitive: movementPrimitive,
        devices: motionDevices,
        beatIndex,
        beatPhase,
        cycleBeats,
        trio,
        lateralRanks,
      })
    : new Map();
  const transitionActive =
    lookStep !== null &&
    previousLookStep !== null &&
    time - lookStep.start < TUNING.lookTransitionBeats * beatPeriodSec;
  const previousMovementWanted =
    movementWanted &&
    transitionActive &&
    previousLookStep !== null &&
    previousLookStep.movement !== movementKind;
  const previousMovementDirectives = previousMovementWanted
    ? spatialDirectives({
        primitive: PRIMITIVE_BY_MOVEMENT[previousLookStep!.movement],
        devices: motionDevices,
        beatIndex,
        beatPhase,
        cycleBeats,
        trio,
        lateralRanks,
      })
    : new Map();

  const washPrimitive = lookPrimitive(look);
  const washDevices = colorDevices.filter((entry) => washIds.has(entry.fixtureId));
  const washDirectives =
    washDevices.length > 0
      ? spatialDirectives({
          primitive: washPrimitive,
          devices: washDevices,
          beatIndex,
          beatPhase,
          cycleBeats: TUNING.ambientPatternBeats,
          trio,
          lateralRanks,
        })
      : new Map();

  const reachScale =
    primary === "repos"
      ? 0.35
      : primary === "respirer"
        ? 0.55
        : primary === "fin"
          ? 0.6
          : primary === "fermer"
            ? 0.75
            : 0.75 + 0.25 * energy;

  const accentSide = accentSideFor(
    cue,
    groupVariant,
    beatIndex,
    lookStep,
    colorRole,
    1,
    trio,
  );
  const leaderSide = leaderSideFor(groupVariant, beatIndex, meterBeats, accentSide);
  const devices: CueDevicePlan[] = [];
  const coverage: CueLayerCoverage = { wash: [], movement: [], accent: [], strobe: [] };

  for (const entry of ordered) {
    const fixture = fixtureById.get(entry.fixtureId)!;
    const role: FixtureRole = fixture.role ?? "ambiance";
    const caps = {
      color: canApply(fixture, "couleur"),
      movement: canApply(fixture, "mouvement"),
      emits: canEmit(fixture),
      hardwareStrobe: canApply(fixture, "strobe"),
    };
    const deviceSafety: CueSafety = {
      flash: caps.color ? safety.flash : 0,
      strobe: caps.emits ? safety.strobe : 0,
      white: caps.color && safety.white,
      motion: caps.movement && safety.motion,
    };

    const washDirective = washDirectives.get(fixture.id) ?? neutralDirective(0);
    const washActive = washIds.has(fixture.id) && caps.color;
    const washColor = washColorFor(
      groupVariant,
      cue.intent.color,
      flags,
      safety,
      entry,
      accentSide,
      colorRole,
      trio,
      lateralRanks,
    );
    const washLevel = washActive
      ? clamp01(
          (0.35 + 0.65 * energy) *
            (flags.repos ? 0.35 : flags.fin ? 0.5 : flags.fermer ? 0.7 : 1),
        )
      : 0;
    const wash: CueWashLayer = {
      active: washActive,
      level: washLevel,
      color: washColor,
      pattern: soloRoom ? (soloLook ?? "pose") : lookAmbient(look),
      solo: soloRoom,
      weight: clamp01(washDirective.weight),
      phase: washDirective.phase,
      side: washDirective.direction,
    };

    const directive = movementDirectives.get(fixture.id) ?? neutralDirective(0);
    const movementActive = movementWanted && caps.movement && safety.motion;
    const limits = movementLimitsFor(fixture, patch, beatPeriodSec);
    const normalizedTarget = movementActive
      ? variant === "mono"
        ? monoMovementTarget(
            patch,
            entry,
            motionDevices.length,
            movementKind,
            beatIndex,
            beatPhase,
            energy,
            reachScale,
            options.seed ?? 0,
            cue,
          )
        : directive.target
      : { x: 0, z: 0 };
    const fitted = movementActive
      ? fitSpatialTargetToLimits(
          normalizedTarget,
          TUNING.movementReach * patch.zone.area.radius * reachScale,
          limits,
          cycleBeats,
        )
      : { target: { x: 0, z: 0 }, amplitudeScale: 0, cycleStretch: 1 };
    const movementTarget =
      movementActive && movementKind === "plafond" && fitted.amplitudeScale > 0
        ? { ...fitted.target, lift: fitted.amplitudeScale }
        : fitted.target;
    const movement: CueMovementLayer = {
      active: movementActive,
      kind: movementKind,
      primitive: movementPrimitive,
      phase: directive.phase,
      weight: movementActive ? clamp01(directive.weight) : 0,
      direction: directive.direction,
      leader: movementActive && directive.leader,
      // En duo, la symétrie vient de la primitive spatiale (équipes et côtés) :
      // on ne force pas `mirrored` sur chaque appareil latéral.
      mirrored: directive.mirrored,
      team: directive.team,
      target: movementTarget,
      amplitudeScale: fitted.amplitudeScale,
      cycleStretch: fitted.cycleStretch,
      cycleBeats,
      cycleFactor: motion.cycleFactor,
    };
    const previousMovement = previousMovementWanted
      ? buildPreviousMovementLayer({
          fixture,
          patch,
          entry,
          deviceCount: motionDevices.length,
          kind: previousLookStep!.movement,
          primitive: PRIMITIVE_BY_MOVEMENT[previousLookStep!.movement],
          directive: previousMovementDirectives.get(fixture.id) ?? neutralDirective(0),
          active: movementActive,
          variant,
          limits,
          reachScale,
          beatIndex,
          beatPhase,
          energy,
          seed: options.seed ?? 0,
          cue,
          cycleBeats,
        })
      : null;

    const accentAssigned = accentIds.has(fixture.id);
    const accentActive =
      accentAssigned && caps.color && safety.flash > 0 && !flags.repos;
    const trioRole: TrioRole | null =
      trio && entry.category === "wash-mobile" && lateralRanks !== undefined
        ? lateralRanks[fixture.id] !== undefined &&
          Number.isFinite(lateralRanks[fixture.id])
          ? trioRoleAtRank(lateralRanks[fixture.id]!, beatIndex)
          : null
        : null;
    const accentLeader =
      accentActive &&
      (trioRole !== null
        ? trioRole === "meneur"
        : groupVariant !== "duo" || sideSign(entry.side) === leaderSide);
    // Un impact nommé pèse 1, un accent de fond 0,65 ; le reste suit l'énergie.
    const accentExpression = clamp01(
      (flags.frapper || flags.blanc ? 1 : 0.65) * (0.55 + 0.45 * energy),
    );
    const accentFactor =
      trioRole !== null
        ? trioRoleWeight(trioRole)
        : accentLeader
          ? 1
          : 0.55;
    const accentWeight = accentActive
      ? clamp01(accentExpression * accentFactor)
      : 0;
    const accentLevel = accentActive ? clamp01(safety.flash * accentWeight) : 0;
    const whiteRoleAllowed = colorRole === null || colorRole === "blanc";
    // Le blanc d'accent suit le rôle de couleur courant quand il existe. Sans
    // histoire de couleur, il reste réservé au blanc nommé ou à une frappe
    // d'écran à partir de 80 % d'énergie.
    const accentWhite =
      accentActive &&
      safety.white &&
      whiteRoleAllowed &&
      (flags.blanc ||
        (flags.frapper && cue.intent.focus === "ecran" && energy >= 0.8));
    const accentColor: CueAccentLayer["color"] = accentWhite
      ? "white"
      : colorRole === "dominante"
        ? "theme"
        : cue.intent.color === "track" || cue.intent.color === "contrast"
          ? "theme"
          : "accent";
    const accent: CueAccentLayer = {
      active: accentActive,
      white: accentWhite,
      level: accentLevel,
      weight: accentWeight,
      color: accentColor,
      leader: accentLeader,
      side: accentSideForDevice(
        accentSide,
        entry,
        groupVariant,
        trio,
        lateralRanks,
      ),
    };

    const strobeAssigned = strobeIds.has(fixture.id);
    const strobeActive =
      strobeAssigned && caps.emits && safety.strobe > 0 && !flags.repos;
    const strobeLeader =
      strobeActive &&
      (trioRole !== null
        ? trioRole === "meneur"
        : groupVariant !== "duo" || sideSign(entry.side) === leaderSide);
    // Le meneur claque à pleine expression, son répondant garde 55 %.
    const strobeFactor =
      trioRole !== null
        ? trioRoleWeight(trioRole)
        : strobeLeader
          ? 1
          : 0.55;
    const strobeExpression = clamp01(
      (flags.frapper || flags.blanc ? 1 : 0.65) * strobeFactor,
    );
    const strobeWeight = strobeActive ? strobeExpression : 0;
    const strobeIntensity = strobeActive ? clamp01(safety.strobe * strobeWeight) : 0;
    const strobe: CueStrobeLayer = {
      active: strobeActive,
      intensity: strobeIntensity,
      weight: strobeWeight,
      frequencyHz: clamp(
        strobeActive
          ? Math.min(
              TUNING.strobeMaxHz,
              (flags.blanc ? TUNING.dropStrobeHz * 0.85 : TUNING.dropStrobeHz) *
                (trioRole !== null
                  ? Math.max(0.5, strobeFactor)
                  : strobeLeader
                    ? 1
                    : 0.75),
            )
          : 0,
        0,
        TUNING.strobeMaxHz,
      ),
      hardware: caps.hardwareStrobe,
      leader: strobeLeader,
      side: accentSideForDevice(
        accentSide,
        entry,
        groupVariant,
        trio,
        lateralRanks,
      ),
    };

    devices.push({
      fixtureId: fixture.id,
      variant,
      role,
      spatialRoles: entry.roles,
      side: entry.side,
      rank: entry.rank,
      capabilities: caps,
      safety: deviceSafety,
      layers: { wash, movement, accent, strobe },
      previousMovement,
      solo: soloRoom,
      look: look.name,
      soloLook,
    });
    if (wash.active) coverage.wash.push(fixture.id);
    if (movement.active) coverage.movement.push(fixture.id);
    if (accent.active) coverage.accent.push(fixture.id);
    if (strobe.active) coverage.strobe.push(fixture.id);
  }

  return {
    version: COMPILED_PLAN_VERSION,
    cueIndex: cue.index ?? 0,
    variant,
    intentions,
    primary,
    safety,
    coverage,
    devices,
  };
}

/** Primitive spatiale associée à une figure de mouvement de cue. */
const PRIMITIVE_BY_MOVEMENT: Record<MovementKind, SpatialPrimitive> = {
  balayage: "vague",
  vague: "vague",
  croisement: "symetrie",
  cercle: "opposition",
  plafond: "vague",
};

/** Rôle de couleur actif à `time`, ou `null` sans histoire de couleur. */
function currentColorRole(
  colors: readonly CueColorStep[] | undefined,
  time: number,
): CueColorRole | null {
  if (colors === undefined || colors.length === 0) return null;
  let active = colors[0]!;
  for (const step of colors) {
    if (step.start <= time) active = step;
    else break;
  }
  return active.role;
}

/**
 * Cible normalisée d'un appareil seul pour une figure de mouvement.
 *
 * La variante mono n'a pas de primitive multi à distribuer : elle joue la
 * figure directement via `movementPoint`, puis convertit le point dans le
 * disque utile pour rester compatible avec les autres couches.
 */
function monoMovementTarget(
  patch: Patch,
  entry: SpatialFixture,
  deviceCount: number,
  kind: MovementKind,
  beatIndex: number,
  beatPhase: number,
  energy: number,
  reachScale: number,
  seed: number,
  cue: CueCompileSource,
): { x: number; z: number } {
  const zone = patch.zone;
  const point = movementPoint(zone, {
    deviceIndex: entry.rank,
    deviceCount: Math.max(1, deviceCount),
    lateral: entry.lateral,
    beatIndex,
    beatPhase,
    energy,
    build: 0,
    drop: 0,
    seed,
    sceneIndex: cue.index ?? 0,
    reachScale,
    ceilingHeightM: patch.room.height,
    figure: kind,
  });
  const radius = Math.max(0.01, zone.area.radius);
  return {
    x: clamp((point.x - zone.area.center.x) / radius, -1, 1),
    z: clamp((point.z - zone.area.center.z) / radius, -1, 1),
  };
}

function normalizeIntentions(intentions: readonly CueIntention[]): CueIntention[] {
  const set = new Set(intentions);
  if (set.size === 0) set.add("theme");
  return CUE_INTENTIONS.filter((intention) => set.has(intention));
}

function intentionFlags(intentions: readonly CueIntention[]): Record<CueIntention, boolean> {
  const flags = {} as Record<CueIntention, boolean>;
  for (const intention of CUE_INTENTIONS) flags[intention] = intentions.includes(intention);
  return flags;
}

function effectiveSafety(safety: CueSafety, reduced: boolean): CueSafety {
  if (reduced) return { ...REDUCED_SAFETY };
  return {
    flash: clamp01(safety.flash),
    strobe: clamp01(safety.strobe),
    white: safety.white === true,
    motion: safety.motion === true,
  };
}

function syntheticCue(
  intentions: readonly CueIntention[],
  options: CompileIntentionsOptions,
): CueCompileSource {
  const primary = primaryIntention(intentions);
  return {
    index: 0,
    start: 0,
    end: 1,
    role: options.role ?? roleForPrimary(primary),
    mood: options.mood ?? (primary === "repos" || primary === "respirer" ? "calme" : "pulse"),
    reason: primary === "ouvrir" ? "ouverture" : primary === "fin" ? "finale" : "section",
    intent: {
      energy: clamp01(options.energy ?? (primary === "repos" ? 0.15 : 0.6)),
      contrast: primary === "frapper" || primary === "blanc" ? 0.8 : 0.4,
      focus: options.focus ?? (primary === "frapper" || primary === "blanc" ? "ecran" : "salle"),
      color: options.color ?? (primary === "blanc" ? "white" : "track"),
    },
    gestures: [],
    looks: options.looks ?? [],
    safety: options.safety ?? { ...FULL_SAFETY },
  };
}

function roleForPrimary(primary: CueIntention): SceneRole {
  if (primary === "ouvrir") return "intro";
  if (primary === "fin" || primary === "fermer") return "finale";
  if (primary === "frapper" || primary === "blanc") return "drop";
  if (primary === "poursuivre") return "refrain";
  if (primary === "respirer" || primary === "repos") return "couplet";
  return "couplet";
}

function resolveLook(
  cue: CueCompileSource,
  step: CueLookStep | null,
  seed: number,
  cueIndex: number,
): { name: LookName; ambient: AmbientPattern } {
  if (step !== null) return step.look ? lookData(step.look) : lookData("nappe");
  const book = lookbookForRole(cue.role, cue.mood);
  const index = Math.floor(hash01(seed, cueIndex, 701) * book.length) % book.length;
  return lookData(book[Math.max(0, index)]!);
}

/** Table locale des looks multi : évite de dépendre du détail de `lookByName`. */
function lookData(name: LookName): { name: LookName; ambient: AmbientPattern } {
  const ambients: Record<LookName, AmbientPattern> = {
    nappe: "palette",
    roue: "roule",
    chenillard: "chenillard",
    respiration: "respiration",
    poursuite: "roule",
    coupe: "palette",
    mono: "respiration",
  };
  return { name, ambient: ambients[name] };
}

function resolveSoloLook(
  cue: CueCompileSource,
  step: CueLookStep | null,
  seed: number,
  cueIndex: number,
): SoloLookName {
  if (step !== null) return step.solo;
  const book = [...soloLookbookForRole(cue.role, cue.mood)];
  book.sort((left, right) => SOLO_RICHNESS[right] - SOLO_RICHNESS[left]);
  const top = book.filter((name) => SOLO_RICHNESS[name] === SOLO_RICHNESS[book[0]!]);
  const index = Math.floor(hash01(seed, cueIndex, 709) * top.length) % top.length;
  return top[Math.max(0, index)]!;
}

function lookAmbient(look: { name: LookName; ambient: AmbientPattern }): AmbientPattern {
  return look.ambient;
}

function lookPrimitive(look: { name: LookName }): SpatialPrimitive {
  const byLook: Record<LookName, SpatialPrimitive> = {
    nappe: "tous",
    roue: "symetrie",
    chenillard: "chenillard",
    respiration: "tous",
    poursuite: "poursuite",
    coupe: "split",
    mono: "call-response",
  };
  return byLook[look.name];
}

function currentLookStep(
  looks: readonly CueLookStep[],
  time: number,
  cueStart: number,
): CueLookStep | null {
  if (looks.length === 0) return null;
  let selected = looks[0]!;
  for (const step of looks) {
    if (step.start <= time) selected = step;
    else break;
  }
  if (time < cueStart) return looks[0]!;
  return selected;
}

function washDevicesFor(
  colorDevices: readonly SpatialFixture[],
  fixtureById: ReadonlyMap<string, Fixture>,
  variant: CueVariant,
): SpatialFixture[] {
  if (variant !== "troupe") return [...colorDevices];
  const ambient = colorDevices.filter(
    (entry) => (fixtureById.get(entry.fixtureId)?.role ?? "ambiance") !== "accent",
  );
  return ambient.length > 0 ? ambient : [...colorDevices];
}

function accentDevicesFor(
  colorDevices: readonly SpatialFixture[],
  fixtureById: ReadonlyMap<string, Fixture>,
  variant: CueVariant,
  beatIndex: number,
  trio = false,
  lateralRanks?: Readonly<Record<string, number>>,
): SpatialFixture[] {
  if (colorDevices.length === 0) return [];
  if (variant === "mono") return [...colorDevices];
  if (variant === "duo") return [...colorDevices];
  const accents = colorDevices.filter(
    (entry) => (fixtureById.get(entry.fixtureId)?.role ?? "ambiance") === "accent",
  );
  if (trio) {
    const mobiles = colorDevices.filter(
      (entry) =>
        entry.category === "wash-mobile" &&
        lateralRanks?.[entry.fixtureId] !== undefined &&
        Number.isFinite(lateralRanks[entry.fixtureId]),
    );
    if (accents.length > 0 && mobiles.length === 3) {
      // Les washes fixes d'accent restent prioritaires ; un wash mobile prend
      // le relais selon son rôle pour que les lyres ne s'éteignent pas toutes.
      const relay = mobiles.filter(
        (entry) => trioRoleAtRank(lateralRanks![entry.fixtureId]!, beatIndex) === "relais",
      );
      return [...accents, ...relay];
    }
  }
  if (accents.length > 0) return accents;
  return sideSubset(colorDevices, beatIndex, trio, lateralRanks);
}

function strobeDevicesFor(
  emitDevices: readonly SpatialFixture[],
  fixtureById: ReadonlyMap<string, Fixture>,
  variant: CueVariant,
  beatIndex: number,
  trio = false,
  lateralRanks?: Readonly<Record<string, number>>,
): SpatialFixture[] {
  if (emitDevices.length === 0) return [];
  if (variant === "mono") return [...emitDevices];
  if (variant === "duo") return [...emitDevices];
  const hardware = emitDevices.filter((entry) =>
    canApply(fixtureById.get(entry.fixtureId)!, "strobe"),
  );
  const pool = hardware.length > 0 ? hardware : [...emitDevices];
  if (trio) {
    const fixedAccents = pool.filter(
      (entry) => (fixtureById.get(entry.fixtureId)?.role ?? "ambiance") === "accent",
    );
    const mobiles = pool.filter(
      (entry) =>
        entry.category === "wash-mobile" &&
        lateralRanks?.[entry.fixtureId] !== undefined &&
        Number.isFinite(lateralRanks[entry.fixtureId]),
    );
    if (fixedAccents.length > 0 && mobiles.length === 3) {
      const relay = mobiles.filter(
        (entry) => trioRoleAtRank(lateralRanks![entry.fixtureId]!, beatIndex) === "relais",
      );
      return [...fixedAccents, ...relay];
    }
  }
  return sideSubset(pool, beatIndex, trio, lateralRanks);
}

/**
 * Répartit un sous-ensemble sur un côté, en alternant toutes les quatre
 * pulsations. Au trio, les trois paires gauche+centre, centre+droite et
 * droite+gauche tournent pour que les trois têtes prennent la même part.
 */
function sideSubset(
  devices: readonly SpatialFixture[],
  beatIndex: number,
  trio = false,
  lateralRanks?: Readonly<Record<string, number>>,
): SpatialFixture[] {
  const sideOfEntry = (entry: SpatialFixture): SpatialSide => {
    if (!trio || entry.category !== "wash-mobile") return entry.side;
    const rank = lateralRanks?.[entry.fixtureId];
    if (rank === undefined || !Number.isFinite(rank)) return entry.side;
    if (rank < -0.1) return "gauche";
    if (rank > 0.1) return "droite";
    return "centre";
  };
  const hasLeft = devices.some((entry) => sideOfEntry(entry) === "gauche");
  const hasRight = devices.some((entry) => sideOfEntry(entry) === "droite");
  if (!hasLeft || !hasRight) return [...devices];
  const step = Math.floor(beatIndex / 4);
  if (trio && lateralRanks !== undefined) {
    const mobiles = devices.filter((entry) => entry.category === "wash-mobile");
    const mobileRanks = mobiles.map((entry) => lateralRanks[entry.fixtureId]);
    if (
      mobiles.length === 3 &&
      mobileRanks.every((rank) => rank !== undefined && Number.isFinite(rank))
    ) {
      // Le relais tourne tour à tour sur l'aile droite, l'aile gauche puis le
      // centre : chaque tête porte les trois rôles sur un cycle de trois pas.
      // Seules les lyres portent l'accent coordonné : les washes fixes de fond
      // gardent leur nappe et ne claquent pas au blanc avec elles.
      const selected = new Set<string>();
      mobiles.forEach((entry, index) => {
        const rank = mobileRanks[index]!;
        if (trioRoleAtRank(rank, beatIndex) !== "relais") {
          selected.add(entry.fixtureId);
        }
      });
      const pair = mobiles.filter((entry) => selected.has(entry.fixtureId));
      return pair.length > 0 ? pair : [...mobiles];
    }
  }
  const chosen: SpatialSide = step % 2 === 0 ? "gauche" : "droite";
  // Les appareils centraux (têtes sur le pont, par exemple) ne sont jamais
  // écartés : ils n'ont pas de côté opposé et doivent continuer à frapper avec
  // la moitié choisie au lieu de rester muets pendant les accents.
  const side = devices.filter((entry) => {
    const sideEntry = sideOfEntry(entry);
    return sideEntry === chosen || sideEntry === "centre";
  });
  return side.length > 0 ? side : [...devices];
}

function distributionFor(
  devices: readonly SpatialFixture[],
  _variant: CueVariant,
): string[] {
  return devices.map((entry) => entry.fixtureId);
}

function washColorFor(
  variant: CueVariant,
  policy: ColorPolicy,
  flags: Record<CueIntention, boolean>,
  safety: CueSafety,
  entry: SpatialFixture,
  accentSide: -1 | 0 | 1,
  colorRole: CueColorRole | null,
  trio = false,
  lateralRanks?: Readonly<Record<string, number>>,
): CueWashLayer["color"] {
  const side = ((): SpatialSide => {
    if (!trio || entry.category !== "wash-mobile") return entry.side;
    const rank = lateralRanks?.[entry.fixtureId];
    if (rank === undefined || !Number.isFinite(rank)) return entry.side;
    if (rank < -0.1) return "gauche";
    if (rank > 0.1) return "droite";
    return "centre";
  })();
  const trioDeviceSide = (): -1 | 0 | 1 => {
    if (trio && entry.category === "wash-mobile" && lateralRanks !== undefined) {
      const rank = lateralRanks[entry.fixtureId];
      if (rank !== undefined && Number.isFinite(rank)) return trioRankSide(rank);
    }
    return sideSign(entry.side);
  };
  if (colorRole !== null) {
    if (colorRole === "blanc") {
      if (!safety.white) return "theme";
      // Au trio, le blanc n'est jamais une nappe permanente : seul le plan
      // d'accent coordonné porte l'éclat, le wash garde la teinte ou l'accent.
      if (trio) return trioDeviceSide() === accentSide ? "accent" : "theme";
      return "white";
    }
    if (colorRole === "dominante") return "theme";
    if (variant === "mono") return "theme";
    if (trio) return trioDeviceSide() === accentSide ? "accent" : "theme";
    if (accentSide === 0 || side === "centre") return "theme";
    const sideSign = side === "gauche" ? -1 : 1;
    return sideSign === accentSide ? "accent" : "theme";
  }
  if ((flags.blanc || policy === "white") && safety.white) {
    // Même règle hors histoire de couleur : pas de blanc permanent sur le
    // centre ou les côtés au trio, l'impact passe par la couche d'accent.
    if (trio) return trioDeviceSide() === accentSide ? "accent" : "theme";
    return "white";
  }
  if (variant === "mono") return "theme";
  if (flags.frapper || policy === "accent") {
    if (trio) return trioDeviceSide() === accentSide ? "accent" : "theme";
    if (accentSide === 0 || side === "centre") return "theme";
    const sideSign = side === "gauche" ? -1 : 1;
    return sideSign === accentSide ? "accent" : "theme";
  }
  return "theme";
}

function accentSideFor(
  cue: CueCompileSource,
  variant: CueVariant,
  beatIndex: number,
  step: CueLookStep | null,
  colorRole: CueColorRole | null,
  lookMix: number,
  trio = false,
): -1 | 0 | 1 {
  if (variant === "mono") return 0;
  // Sans histoire de couleur et sur une politique dominante, aucun accent de
  // côté n'est posé : la salle reste mono-teinte.
  const policy = colorRole === null ? (step ? "accent" : cue.intent.color) : colorRole;
  if (policy === "track" && !step) return 0;
  // L'accent change de côté à chaque demi-phrase de look : deux phrases de
  // suite ne tiennent pas le même demi-salon.
  const phrase = step?.phraseIndex ?? Math.floor(beatIndex / TUNING.lookPhraseBeats);
  const turn = Math.floor(phrase / 2);
  if (trio) {
    // Au trio, l'accent tourne sur trois côtés (gauche, centre, droite) au
    // lieu de basculer entre deux moitiés de salle.
    const sides = [-1, 0, 1] as const;
    const start = policy === "contrast" ? 0 : 2;
    const direction = policy === "contrast" ? 1 : -1;
    const index = (((start + turn * direction) % 3) + 3) % 3;
    return sides[index]!;
  }
  const flip = turn % 2 === 0;
  const base = policy === "contrast" ? -1 : 1;
  const side = (flip ? base : -base) as -1 | 1;
  // Au premier instant d'un cue, `lookMix` vaut 1 : le côté est déjà stable.
  return lookMix >= 0 ? side : 0;
}

function leaderSideFor(
  variant: CueVariant,
  beatIndex: number,
  meterBeats: number,
  accentSide: -1 | 0 | 1,
): -1 | 0 | 1 {
  if (variant === "mono") return 0;
  if (variant === "duo") {
    const unit = Math.max(1, meterBeats) * 2;
    return Math.floor(beatIndex / unit) % 2 === 0 ? -1 : 1;
  }
  return accentSide;
}

function accentSideForDevice(
  accentSide: -1 | 0 | 1,
  entry: SpatialFixture,
  variant: CueVariant,
  trio = false,
  lateralRanks?: Readonly<Record<string, number>>,
): -1 | 0 | 1 {
  if (variant === "mono") return 0;
  if (trio) {
    if (entry.category === "wash-mobile") {
      const rank = lateralRanks?.[entry.fixtureId];
      if (rank !== undefined && Number.isFinite(rank)) {
        if (rank < -0.1) return -1;
        if (rank > 0.1) return 1;
        return accentSide;
      }
    }
    if (entry.side === "centre") return accentSide;
    return entry.side === "gauche" ? -1 : 1;
  }
  if (entry.side === "centre") return accentSide;
  return entry.side === "gauche" ? -1 : 1;
}

function sideSign(side: SpatialSide): -1 | 0 | 1 {
  if (side === "gauche") return -1;
  if (side === "droite") return 1;
  return 0;
}

function canEmit(fixture: Fixture): boolean {
  if (canApply(fixture, "strobe")) return true;
  if (fixture.channels.some((channel) => channel.fn === "dimmer")) return true;
  return canApply(fixture, "couleur");
}

interface PreviousMovementInput {
  fixture: Fixture;
  patch: Patch;
  entry: SpatialFixture;
  deviceCount: number;
  kind: MovementKind;
  primitive: SpatialPrimitive;
  directive: SpatialDirective;
  active: boolean;
  variant: CueVariant;
  limits: MovementLimits;
  reachScale: number;
  beatIndex: number;
  beatPhase: number;
  energy: number;
  seed: number;
  cue: CueCompileSource;
  cycleBeats: number;
}

/** Couche de mouvement de l'étape précédente, pour un fondu de look continu. */
function buildPreviousMovementLayer(input: PreviousMovementInput): CueMovementLayer {
  const { patch, entry, directive, active } = input;
  const normalizedTarget = active
    ? input.variant === "mono"
      ? monoMovementTarget(
          patch,
          entry,
          input.deviceCount,
          input.kind,
          input.beatIndex,
          input.beatPhase,
          input.energy,
          input.reachScale,
          input.seed,
          input.cue,
        )
      : directive.target
    : { x: 0, z: 0 };
  const fitted = active
    ? fitSpatialTargetToLimits(
        normalizedTarget,
        TUNING.movementReach * patch.zone.area.radius * input.reachScale,
        input.limits,
        input.cycleBeats,
      )
    : { target: { x: 0, z: 0 }, amplitudeScale: 0, cycleStretch: 1 };
  const target =
    active && input.kind === "plafond" && fitted.amplitudeScale > 0
      ? { ...fitted.target, lift: fitted.amplitudeScale }
      : fitted.target;
  return {
    active,
    kind: input.kind,
    primitive: input.primitive,
    phase: directive.phase,
    weight: active ? clamp01(directive.weight) : 0,
    direction: directive.direction,
    leader: active && directive.leader,
    mirrored: directive.mirrored,
    team: directive.team,
    target,
    amplitudeScale: fitted.amplitudeScale,
    cycleStretch: fitted.cycleStretch,
    cycleBeats: input.cycleBeats,
    cycleFactor: 1,
  };
}

function movementLimitsFor(
  fixture: Fixture,
  patch: Patch,
  beatPeriodSec: number,
): MovementLimits {
  const center = zoneCenterPoint(patch.zone);
  const position = fixture.placement.position;
  const { panZeroDeg, panRangeDeg, tiltZeroDeg, tiltRangeDeg } = fixture.placement.orientation;
  const centerAngles = aimAngles(position, center);
  const ceilingAngles = aimAngles(position, {
    x: center.x,
    y: patch.room.height,
    z: center.z,
  });
  return {
    distanceM: Math.hypot(center.x - position.x, center.z - position.z),
    verticalM: center.y - position.y,
    panSpanDeg: usableSpanDeg(centerAngles.panDeg, panZeroDeg, panRangeDeg),
    tiltSpanDeg: usableSpanDeg(centerAngles.tiltDeg, tiltZeroDeg, tiltRangeDeg, true),
    ceilingTiltDeg: Math.abs(ceilingAngles.tiltDeg - centerAngles.tiltDeg),
    panMaxSpeedDegPerSec: TUNING.panMaxSpeedDegPerSec,
    tiltMaxSpeedDegPerSec: TUNING.tiltMaxSpeedDegPerSec,
    beatPeriodSec,
  };
}

/** Plan compilé d'un appareil, ou `null` s'il n'appartient pas au patch. */
export function devicePlanAt(
  plan: CompiledCuePlan,
  fixtureId: string,
): CueDevicePlan | null {
  return plan.devices.find((device) => device.fixtureId === fixtureId) ?? null;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function positiveOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}
