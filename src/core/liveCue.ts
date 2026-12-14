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
import {
  planRhythm,
  rhythmThemeFor,
  type CueRhythm,
  type RhythmTheme,
} from "./dmx/patterns";
import type { Patch } from "./dmx/types";
import type { LiveMusic } from "./liveDirector";
import type { RestWindow } from "./rests";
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

/**
 * Seuils locaux de lecture de l'état live.
 *
 * Ils restent volontairement hauts pour éviter les faux gestes : un impact doit
 * porter une force réelle, une montée doit être installée, et un pouls doit
 * s'appuyer sur plusieurs pulses récents. Chaque valeur est un point de réglage
 * à l'écoute, documenté dans `docs/live-cues.md`.
 */
export const LIVE_CUE_THRESHOLDS = {
  /** Enveloppe d'impact minimale pour ouvrir le cue impact. */
  impactMinDrop: 0.2,
  /** Force d'impact minimale : un simple temps fort ne blanchit pas la salle. */
  impactMinStrength: 0.2,
  /** Âge maximal d'un impact encore lisible, en secondes. */
  impactMaxAgeSec: 2.5,
  /** Énergie de montée minimale pour passer en cue montée. */
  buildMin: 0.18,
  /** Fenêtre de reprise après un breakdown, en secondes. */
  breakdownResumeMaxAgeSec: 1.2,
  /** Pulses récents par seconde pour tenir le pouls. */
  pulseRateMin: 0.6,
  /** Enveloppe de temps fort minimale pour le pouls sans pulses récents. */
  beatMin: 0.22,
  /** Niveau normalisé sous lequel la salle respire. */
  lowLevel: 0.24,
  /** Énergie de rendu sous laquelle la salle respire. */
  lowEnergy: 0.22,
} as const;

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
  const thresholds = LIVE_CUE_THRESHOLDS;
  const freshImpact =
    music.drop >= thresholds.impactMinDrop &&
    music.impactStrength >= thresholds.impactMinStrength &&
    music.dropAge <= thresholds.impactMaxAgeSec;
  if (freshImpact) return "impact";
  const afterBreakdown =
    Number.isFinite(music.afterBreakdownAge) &&
    music.afterBreakdownAge >= 0 &&
    music.afterBreakdownAge <= thresholds.breakdownResumeMaxAgeSec;
  if (afterBreakdown) return "fin-breakdown";
  if (music.build >= thresholds.buildMin) return "montee";
  if (music.breakdown) return "respiration";
  if (music.level <= thresholds.lowLevel || music.energy <= thresholds.lowEnergy) {
    return "respiration";
  }
  if (music.pulseRate >= thresholds.pulseRateMin || music.beat >= thresholds.beatMin) {
    return "pouls";
  }
  return "respiration";
}

/**
 * Motif du cue direct : un thème partagé avec la partition et une seule mesure,
 * car un cue live dure moins de deux secondes et n'a pas de grille complète.
 */
function rhythmForLive(
  theme: RhythmTheme,
  seed: number,
  sceneIndex: number,
): CueRhythm {
  return {
    theme,
    motifs: planRhythm(theme, seed, sceneIndex, 1),
    startBar: 0,
  };
}

/**
 * Repos du cue direct : aucun repos planifié issu de l'analyse. Le creux du
 * direct est déjà porté par le cue respiration (thème `repos`, flash réduit,
 * strobe plafonné bas) ; garder `rests` vide évite d'inventer une fenêtre calée
 * sur une mesure absente.
 */
function restsForLive(): RestWindow[] {
  return [];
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
  const sceneIndex = Math.max(0, Math.floor(input.sceneIndex ?? 0));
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
  const theme = rhythmThemeFor({
    role: profile.role,
    mood: profile.mood,
    reason: profile.reason,
  });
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
    // Pas de variation ni de transition planifiées dans un cue de quelques
    // secondes : le direct garde son propre rythme de scène.
    variation: null,
    safety: cueSafetyFor(
      profile.role,
      profile.mood,
      input.reduced === true,
      capabilities,
    ),
    rhythm: rhythmForLive(theme, input.seed, sceneIndex),
    rests: restsForLive(),
    sceneIndex,
    transition: null,
    moments: [],
  };
}
