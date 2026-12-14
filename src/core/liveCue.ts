/**
 * Cues simples du mode direct (issue #280).
 *
 * Le direct n'a pas de partition connue en avance, mais il ne doit pas garder
 * une grammaire étrangère au mode programmé. Ce module projette l'état musical
 * du direct en un cue court, lisible par les mêmes consommateurs que la
 * partition : l'écran y lit la couleur et le rôle blanc, le DMX le look et le
 * mouvement. Le vocabulaire est volontairement réduit à cinq gestes prouvés :
 * pouls, montée, impact, respiration et fin de breakdown.
 *
 * Tout est une fonction pure de l'état musical et du temps : même état, même
 * cue. Aucune analyse complète n'est requise, et le repli sur un silence reste
 * une respiration calme.
 */

import { lookNameForRole, soloLookNameForRole } from "./dmx/looks";
import { movementForRole } from "./dmx/movements";
import type { Patch } from "./dmx/types";
import type { LiveMusic } from "./liveDirector";
import {
  cueColorsForRole,
  cueSafetyFor,
  scoreCapabilities,
  type CueFocus,
  type ColorPolicy,
  type PhraseGestureKind,
  type ScoreCapabilities,
  type ShowCue,
} from "./score";
import { clamp01 } from "./series";
import type { Mood, SceneReason, SceneRole } from "./show";

/** Sous-ensemble de cues applicable au direct. */
export type LiveCueKind = "pouls" | "montee" | "impact" | "respiration" | "fin-breakdown";

/** Les cinq cues du direct, dans leur ordre de lecture. */
export const LIVE_CUE_KINDS: readonly LiveCueKind[] = [
  "pouls",
  "montee",
  "impact",
  "respiration",
  "fin-breakdown",
];

/**
 * Primitives de phrase partagées avec le mode programmé.
 *
 * Le direct réutilise les gestes de la partition au lieu d'inventer ses propres
 * verbes : pouls tient, une montée monte, un impact frappe, un creux respire,
 * et la sortie de breakdown varie pour marquer le retour du mouvement.
 */
export const LIVE_CUE_GESTURES: Record<LiveCueKind, PhraseGestureKind> = {
  pouls: "tenir",
  montee: "monter",
  impact: "frapper",
  respiration: "respirer",
  "fin-breakdown": "varier",
};

interface LiveCueProfile {
  role: SceneRole;
  mood: Mood;
  reason: SceneReason;
  /** Durée maximale du cue, en secondes : le direct reste bref. */
  durationSec: number;
  focus: CueFocus;
  color: ColorPolicy;
}

const LIVE_CUE_PROFILES: Record<LiveCueKind, LiveCueProfile> = {
  pouls: {
    role: "refrain",
    mood: "pulse",
    reason: "beat",
    durationSec: 0.5,
    focus: "salle",
    color: "accent",
  },
  montee: {
    role: "montee",
    mood: "pulse",
    reason: "build",
    durationSec: 1.2,
    focus: "salle",
    color: "track",
  },
  impact: {
    role: "drop",
    mood: "explosif",
    reason: "drop",
    durationSec: 1.1,
    focus: "ecran",
    color: "accent",
  },
  respiration: {
    role: "couplet",
    mood: "calme",
    reason: "cycle",
    durationSec: 2,
    focus: "sol",
    color: "track",
  },
  "fin-breakdown": {
    role: "montee",
    mood: "pulse",
    reason: "cycle",
    durationSec: 1.4,
    focus: "salle",
    color: "track",
  },
};

/** Seuils de lecture de l'état live, assez hauts pour éviter les faux gestes. */
const IMPACT_MIN_DROP = 0.2;
const IMPACT_MIN_STRENGTH = 0.2;
const IMPACT_MAX_AGE = 2.5;
const BUILD_MIN = 0.18;
const BREAKDOWN_RESUME_MAX_AGE = 1.2;
const PULSE_RATE_MIN = 0.6;
const BEAT_MIN = 0.22;
const LOW_LEVEL = 0.24;
const LOW_ENERGY = 0.22;

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function clampSpan(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** Contraste visé par humeur, aligné sur la partition programmée. */
function contrastForMood(mood: Mood): number {
  if (mood === "explosif") return 0.85;
  if (mood === "pulse") return 0.6;
  if (mood === "aerien") return 0.4;
  if (mood === "calme") return 0.22;
  return 0.35;
}

/**
 * Choisit le cue simple qui raconte l'instant musical du direct.
 *
 * L'impact prime sur tout : c'est le seul moment qui blanchit la salle. La
 * reprise après un creux passe ensuite, puis la montée, la respiration, et le
 * pouls des pulses récents. Sans preuve de rythme, la salle respire.
 */
export function liveCueKindFor(music: LiveMusic): LiveCueKind {
  const freshImpact =
    music.drop >= IMPACT_MIN_DROP &&
    music.impactStrength >= IMPACT_MIN_STRENGTH &&
    music.dropAge <= IMPACT_MAX_AGE;
  if (freshImpact) return "impact";
  const afterBreakdown =
    Number.isFinite(music.afterBreakdownAge) &&
    music.afterBreakdownAge >= 0 &&
    music.afterBreakdownAge <= BREAKDOWN_RESUME_MAX_AGE;
  if (afterBreakdown) return "fin-breakdown";
  if (music.build >= BUILD_MIN) return "montee";
  if (music.breakdown) return "respiration";
  if (music.level <= LOW_LEVEL || music.energy <= LOW_ENERGY) return "respiration";
  if (music.pulseRate >= PULSE_RATE_MIN || music.beat >= BEAT_MIN) return "pouls";
  return "respiration";
}

/** Intensité du geste, dérivée de la force réelle de l'évènement live. */
function gestureIntensity(kind: LiveCueKind, music: LiveMusic): number {
  if (kind === "impact") return clamp01(0.5 + 0.5 * music.impactStrength);
  if (kind === "montee") return clamp01(0.35 + 0.65 * music.build);
  if (kind === "fin-breakdown") {
    return clamp01(0.4 + 0.4 * music.level + 0.2 * music.surge);
  }
  if (kind === "pouls") return clamp01(0.3 + 0.5 * music.level + 0.2 * music.beat);
  return clamp01(0.25 + 0.35 * music.level);
}

/** Énergie cible du cue, dans l'échelle de la partition. */
function energyFor(kind: LiveCueKind, music: LiveMusic): number {
  if (kind === "impact") return clamp01(0.55 + 0.45 * music.impactStrength);
  if (kind === "montee") return clamp01(0.4 + 0.6 * music.build);
  if (kind === "fin-breakdown") return clamp01(0.4 + 0.5 * music.level + 0.1 * music.surge);
  if (kind === "pouls") return clamp01(0.35 + 0.5 * music.level + 0.15 * music.beat);
  return clamp01(0.2 + 0.3 * music.level);
}

/** Entrée de construction d'un cue simple du direct. */
export interface LiveCueInput {
  music: LiveMusic;
  t: number;
  seed: number;
  reduced?: boolean;
  capabilities?: ScoreCapabilities;
  patch?: Patch | null;
  sceneIndex?: number;
}

/**
 * Construit le cue simple actif du direct.
 *
 * La fenêtre est alignée sur l'évènement quand il existe (impact, pouls, fin de
 * breakdown) pour que les enveloppes de couleur vieillissent naturellement avec
 * le temps ; sinon elle part de l'instant courant et reste courte.
 */
export function buildLiveCue(input: LiveCueInput): ShowCue {
  const { music } = input;
  const time = Number.isFinite(input.t) ? input.t : 0;
  const kind = liveCueKindFor(music);
  const profile = LIVE_CUE_PROFILES[kind];
  const capabilities = input.capabilities ?? scoreCapabilities(input.patch ?? null);
  const duration =
    kind === "pouls"
      ? clampSpan(music.beatInterval > 0 ? music.beatInterval : 0.5, 0.4, 1.1)
      : profile.durationSec;
  let elapsed = 0;
  if (kind === "impact" && Number.isFinite(music.dropAge)) {
    elapsed = Math.max(0, music.dropAge);
  } else if (kind === "fin-breakdown" && Number.isFinite(music.afterBreakdownAge)) {
    elapsed = Math.max(0, music.afterBreakdownAge);
  } else if (kind === "pouls" && Number.isFinite(music.beatAge)) {
    elapsed = Math.max(0, music.beatAge);
  }
  elapsed = Math.min(elapsed, duration * 0.95);
  const start = round3(time - elapsed);
  const end = round3(start + duration);
  const cueIndex = LIVE_CUE_KINDS.indexOf(kind);
  const lookInput = {
    role: profile.role,
    mood: profile.mood,
    seed: input.seed,
    cueIndex,
    phraseIndex: 0,
  };
  const gesture = LIVE_CUE_GESTURES[kind];
  const intensity = round3(gestureIntensity(kind, music));
  const energy = round3(energyFor(kind, music));
  return {
    index: cueIndex,
    start,
    end,
    section: null,
    group: null,
    role: profile.role,
    mood: profile.mood,
    reason: profile.reason,
    intent: {
      energy,
      contrast: contrastForMood(profile.mood),
      focus: profile.focus,
      color: profile.color,
    },
    colors: cueColorsForRole(profile.role, start, end),
    gestures: [
      {
        level: "4",
        start,
        end,
        kind: gesture,
        intensity,
      },
    ],
    looks: [
      {
        start,
        end,
        phraseIndex: 0,
        look: lookNameForRole(lookInput),
        solo: soloLookNameForRole(lookInput),
        movement: movementForRole(lookInput),
      },
    ],
    safety: cueSafetyFor(
      profile.role,
      profile.mood,
      input.reduced === true,
      capabilities,
    ),
    sceneIndex: Math.max(0, Math.floor(input.sceneIndex ?? 0)),
  };
}
