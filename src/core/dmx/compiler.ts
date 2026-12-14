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
  lookbookForRole,
  soloLookbookForRole,
  type CueLookStep,
  type LookName,
  type SoloLookName,
} from "./looks";
import type { MovementKind, MovementLimits } from "./movements";
import {
  fitSpatialTargetToLimits,
  neutralDirective,
  spatialDirectives,
  type SpatialPrimitive,
} from "./primitives";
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
  team: 0 | 1;
  /** Cible normalisée déjà repliée dans la mécanique de l'appareil. */
  target: { x: number; z: number };
  amplitudeScale: number;
  cycleStretch: number;
  cycleBeats: number;
}

/** Couche d'accent d'impact : flash de dimmer et blanc ponctuel. */
export interface CueAccentLayer {
  active: boolean;
  white: boolean;
  /** Niveau d'éclat plafonné par le budget de flash du cue, 0..1. */
  level: number;
  color: "white" | "accent" | "theme";
  leader: boolean;
  side: -1 | 0 | 1;
}

/** Couche de strobe : canal matériel si présent, sinon hachage du dimmer. */
export interface CueStrobeLayer {
  active: boolean;
  /** Intensité plafonnée par le budget de strobe du cue, 0..1. */
  intensity: number;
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
    strobe: boolean;
    hardwareStrobe: boolean;
  };
  /** Budget effectivement accordé à cet appareil après capacités et mode réduit. */
  safety: CueSafety;
  layers: CueDeviceLayers;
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
  respiration: 4,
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

/** Variante imposée par le nombre d'appareils du patch. */
export function cueVariantFor(patch: Patch): CueVariant {
  const count = patch.fixtures.length;
  if (count <= 1) return "mono";
  if (count === 2) return "duo";
  return "troupe";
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
  if (
    energy <= 0.2 ||
    (cue.role === "couplet" && calm && energy < 0.35) ||
    (!cue.safety.flash && !cue.safety.strobe && !cue.safety.motion)
  ) {
    wanted.add("repos");
  }
  if (
    cue.intent.color === "track" ||
    cue.intent.color === "contrast" ||
    energy < 0.5 ||
    !wanted.has("theme")
  ) {
    wanted.add("theme");
  }
  if (wanted.size === 0) wanted.add("theme");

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
  const variant = cueVariantFor(patch);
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
  const lookStep = currentLookStep(cue.looks ?? [], time, cue.start);
  const look = resolveLook(cue, lookStep, options.seed ?? 0, cue.index ?? 0);
  const soloLook =
    variant === "mono" ? resolveSoloLook(cue, lookStep, options.seed ?? 0, cue.index ?? 0) : null;
  const motion = INTENTION_MOTION[primary];

  const ordered = spatial.fixtures.filter((entry) => fixtureById.has(entry.fixtureId));
  const colorDevices = ordered.filter((entry) => canApply(fixtureById.get(entry.fixtureId)!, "couleur"));
  const motionDevices = ordered.filter((entry) =>
    canApply(fixtureById.get(entry.fixtureId)!, "mouvement"),
  );
  const emitDevices = ordered.filter((entry) => canEmit(fixtureById.get(entry.fixtureId)!));

  const washIds = new Set(
    distributionFor(washDevicesFor(colorDevices, fixtureById, variant), variant),
  );
  const accentIds = new Set(
    distributionFor(
      accentDevicesFor(colorDevices, fixtureById, variant, beatIndex),
      variant,
    ),
  );
  const strobeIds = new Set(
    distributionFor(
      strobeDevicesFor(emitDevices, fixtureById, variant, beatIndex),
      variant,
    ),
  );

  const cycleBeats = TUNING.movementCycleBeats * motion.cycleFactor;
  const movementWanted =
    motionDevices.length > 0 && safety.motion && !flags.repos && intentions.length > 0;
  const movementDirectives = movementWanted
    ? spatialDirectives({
        primitive: motion.primitive,
        devices: motionDevices,
        beatIndex,
        beatPhase,
        cycleBeats,
      })
    : new Map();

  const washPrimitive = lookPrimitive(look);
  const washDirectives =
    washIds.size > 0
      ? spatialDirectives({
          primitive: washPrimitive,
          devices: colorDevices,
          beatIndex,
          beatPhase,
          cycleBeats: TUNING.ambientPatternBeats,
        })
      : new Map();

  const peakPursuit = flags.poursuivre && energy >= 0.75;
  const impactRequested = flags.frapper || flags.blanc || peakPursuit;
  const accentRequested = impactRequested;
  const accentBudget = safety.flash;
  const strobeRequested = impactRequested;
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

  const accentSide = accentSideFor(cue, variant, beatIndex, lookStep);
  const leaderSide = leaderSideFor(variant, beatIndex, accentSide);
  const devices: CueDevicePlan[] = [];
  const coverage: CueLayerCoverage = { wash: [], movement: [], accent: [], strobe: [] };

  for (const entry of ordered) {
    const fixture = fixtureById.get(entry.fixtureId)!;
    const role: FixtureRole = fixture.role ?? "ambiance";
    const caps = {
      color: canApply(fixture, "couleur"),
      movement: canApply(fixture, "mouvement"),
      strobe: canEmit(fixture),
      hardwareStrobe: canApply(fixture, "strobe"),
    };
    const deviceSafety: CueSafety = {
      flash: caps.color ? safety.flash : 0,
      strobe: caps.strobe ? safety.strobe : 0,
      white: caps.color && safety.white,
      motion: caps.movement && safety.motion,
    };

    const washDirective = washDirectives.get(fixture.id) ?? neutralDirective(0);
    const washActive = washIds.has(fixture.id) && caps.color;
    const washColor = washColorFor(variant, cue.intent.color, flags, safety, entry, accentSide);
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
      pattern: variant === "mono" ? (soloLook ?? "pose") : lookAmbient(look),
      solo: variant === "mono",
      weight: clamp01(washDirective.weight),
      phase: washDirective.phase,
      side: washDirective.direction,
    };

    const directive = movementDirectives.get(fixture.id) ?? neutralDirective(0);
    const movementActive = movementWanted && caps.movement && safety.motion;
    const limits = movementLimitsFor(fixture, patch, beatPeriodSec);
    const fit = movementActive
      ? fitSpatialTargetToLimits(
          directive.target,
          TUNING.movementReach * patch.zone.area.radius * reachScale,
          limits,
          cycleBeats,
        )
      : { target: { x: 0, z: 0 }, amplitudeScale: 0, cycleStretch: 1 };
    const movement: CueMovementLayer = {
      active: movementActive,
      kind: motion.kind,
      primitive: motion.primitive,
      phase: directive.phase,
      weight: movementActive ? clamp01(directive.weight) : 0,
      direction: directive.direction,
      leader: movementActive && directive.leader,
      mirrored: variant === "duo" ? entry.side !== "centre" || directive.mirrored : directive.mirrored,
      team: directive.team,
      target: fit.target,
      amplitudeScale: fit.amplitudeScale,
      cycleStretch: fit.cycleStretch,
      cycleBeats,
    };

    const accentAssigned = accentIds.has(fixture.id);
    const accentActive = accentRequested && accentAssigned && caps.color && accentBudget > 0;
    const accentLeader = accentActive && (variant !== "duo" || sideSign(entry.side) === leaderSide);
    const accentLevel = accentActive
      ? clamp01(accentBudget * (0.55 + 0.45 * energy) * (accentLeader ? 1 : 0.55))
      : 0;
    const accentWhite =
      accentActive &&
      safety.white &&
      (flags.blanc || (flags.frapper && safety.white && cue.intent.focus === "ecran"));
    const accentColor: CueAccentLayer["color"] = accentWhite
      ? "white"
      : cue.intent.color === "track"
        ? "theme"
        : "accent";
    const accent: CueAccentLayer = {
      active: accentActive,
      white: accentWhite,
      level: accentLevel,
      color: accentColor,
      leader: accentLeader,
      side: accentSideForDevice(accentSide, entry, variant),
    };

    const strobeAssigned = strobeIds.has(fixture.id);
    const strobeActive = strobeRequested && strobeAssigned && caps.strobe && safety.strobe > 0;
    const strobeLeader =
      strobeActive && (variant !== "duo" || sideSign(entry.side) === leaderSide);
    const strobeIntensity = strobeActive
      ? clamp01(
          safety.strobe *
            (flags.frapper ? 1 : 0.75) *
            (strobeLeader ? 1 : 0.55),
        )
      : 0;
    const strobe: CueStrobeLayer = {
      active: strobeActive,
      intensity: strobeIntensity,
      frequencyHz: clamp(
        strobeActive
          ? Math.min(
              TUNING.strobeMaxHz,
              (flags.blanc ? TUNING.dropStrobeHz * 0.85 : TUNING.dropStrobeHz) *
                (strobeLeader ? 1 : 0.75),
            )
          : 0,
        0,
        TUNING.strobeMaxHz,
      ),
      hardware: caps.hardwareStrobe,
      leader: strobeLeader,
      side: accentSideForDevice(accentSide, entry, variant),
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
      solo: variant === "mono",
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
    if (step.start <= time + 1e-6) selected = step;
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
): SpatialFixture[] {
  if (colorDevices.length === 0) return [];
  if (variant === "mono") return [...colorDevices];
  if (variant === "duo") return [...colorDevices];
  const accents = colorDevices.filter(
    (entry) => (fixtureById.get(entry.fixtureId)?.role ?? "ambiance") === "accent",
  );
  if (accents.length > 0) return accents;
  return sideSubset(colorDevices, beatIndex);
}

function strobeDevicesFor(
  emitDevices: readonly SpatialFixture[],
  fixtureById: ReadonlyMap<string, Fixture>,
  variant: CueVariant,
  beatIndex: number,
): SpatialFixture[] {
  if (emitDevices.length === 0) return [];
  if (variant === "mono") return [...emitDevices];
  if (variant === "duo") return [...emitDevices];
  const hardware = emitDevices.filter((entry) =>
    canApply(fixtureById.get(entry.fixtureId)!, "strobe"),
  );
  const pool = hardware.length > 0 ? hardware : [...emitDevices];
  return sideSubset(pool, beatIndex);
}

/** Répartit un sous-ensemble sur un côté, en alternant toutes les quatre pulsations. */
function sideSubset(
  devices: readonly SpatialFixture[],
  beatIndex: number,
): SpatialFixture[] {
  const hasLeft = devices.some((entry) => entry.side === "gauche");
  const hasRight = devices.some((entry) => entry.side === "droite");
  if (!hasLeft || !hasRight) return [...devices];
  const chosen: SpatialSide = Math.floor(beatIndex / 4) % 2 === 0 ? "gauche" : "droite";
  const side = devices.filter((entry) => entry.side === chosen);
  return side.length > 0 ? side : [...devices];
}

function distributionFor(
  devices: readonly SpatialFixture[],
  variant: CueVariant,
): string[] {
  if (variant === "mono") return devices.length > 0 ? [devices[0]!.fixtureId] : [];
  return devices.map((entry) => entry.fixtureId);
}

function washColorFor(
  variant: CueVariant,
  policy: ColorPolicy,
  flags: Record<CueIntention, boolean>,
  safety: CueSafety,
  entry: SpatialFixture,
  accentSide: -1 | 0 | 1,
): CueWashLayer["color"] {
  if ((flags.blanc || policy === "white") && safety.white) return "white";
  if (variant === "mono") return "theme";
  if (flags.frapper || policy === "accent") {
    if (accentSide === 0 || entry.side === "centre") return "theme";
    const sideSign = entry.side === "gauche" ? -1 : 1;
    return sideSign === accentSide ? "accent" : "theme";
  }
  return "theme";
}

function accentSideFor(
  cue: CueCompileSource,
  variant: CueVariant,
  beatIndex: number,
  step: CueLookStep | null,
): -1 | 0 | 1 {
  if (variant === "mono") return 0;
  if (cue.intent.color === "track" && !step) return 0;
  const flip = Math.floor((step?.phraseIndex ?? Math.floor(beatIndex / TUNING.lookPhraseBeats)) / 2) % 2 === 0;
  const base = cue.intent.color === "contrast" ? -1 : 1;
  return (flip ? base : -base) as -1 | 1;
}

function leaderSideFor(
  variant: CueVariant,
  beatIndex: number,
  accentSide: -1 | 0 | 1,
): -1 | 0 | 1 {
  if (variant === "mono") return 0;
  if (variant === "duo") return Math.floor(beatIndex / 8) % 2 === 0 ? -1 : 1;
  return accentSide;
}

function accentSideForDevice(
  accentSide: -1 | 0 | 1,
  entry: SpatialFixture,
  variant: CueVariant,
): -1 | 0 | 1 {
  if (variant === "mono") return 0;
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

function movementLimitsFor(
  fixture: Fixture,
  patch: Patch,
  beatPeriodSec: number,
): MovementLimits {
  const center = zoneCenterPoint(patch.zone);
  const position = fixture.placement.position;
  const { panZeroDeg, panRangeDeg, tiltZeroDeg, tiltRangeDeg } = fixture.placement.orientation;
  const centerAngles = aimAngles(position, center);
  return {
    distanceM: Math.hypot(center.x - position.x, center.z - position.z),
    verticalM: center.y - position.y,
    panSpanDeg: usableSpanDeg(centerAngles.panDeg, panZeroDeg, panRangeDeg),
    tiltSpanDeg: usableSpanDeg(centerAngles.tiltDeg, tiltZeroDeg, tiltRangeDeg),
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
