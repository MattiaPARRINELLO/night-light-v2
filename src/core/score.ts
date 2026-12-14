/**
 * Partition de show : socle de cues et d'intentions (issue #270).
 *
 * La partition est une couche pure et connue en avance, lisible par l'écran et
 * le DMX. Un cue couvre un intervalle du morceau et porte son rôle, son
 * intention (énergie cible, contraste, focus, politique de couleur), ses gestes
 * de phrase et un budget de sécurité.
 *
 * Dans un premier temps, chaque scène du plan est projetée en un cue aux mêmes
 * bornes : l'écran et le DMX gardent exactement le comportement actuel, tout en
 * recevant le cue courant dans la frame. Tout est déterministe et sans état.
 */

import type { Analysis, PhraseMeasures } from "../types";
import { patchSupports } from "./dmx/capabilities";
import {
  lookNameForRole,
  soloLookNameForRole,
  type CueLookStep,
} from "./dmx/looks";
import { movementForRole } from "./dmx/movements";
import {
  planRhythm,
  rhythmThemeFor,
  type CueRhythm,
  type RhythmTheme,
} from "./dmx/patterns";
import { rigProfile, type RigMode } from "./dmx/rig";
import type { Patch } from "./dmx/types";
import {
  GRID_CONFIDENCE_THRESHOLD,
  gridPhraseConfidence,
  gridPhraseStarts,
  gridPositionAt,
  usableGrid,
} from "./grid";
import type { RestWindow, WithdrawalCue } from "./rests";
import { clamp01 } from "./series";
import type {
  Mood,
  Scene,
  SceneReason,
  SceneRole,
  ShowPlan,
  ShowProfile,
} from "./show";

/** Version du format de partition. À incrémenter si la forme change. */
export const SCORE_VERSION = 4;

/** Politique de couleur historique d'un cue. */
export type ColorPolicy = "track" | "accent" | "contrast" | "white";

/**
 * Rôle de couleur joué par un cue à un instant donné (#274).
 *
 * La dominante tient le morceau. L'accent ne sert qu'à l'ouverture d'un cue
 * fort (impact, refrain), et le blanc n'est qu'une ponctuation brève sur un
 * impact majeur : le cue revient toujours à sa dominante.
 */
export type CueColorRole = "dominante" | "accent" | "blanc";

/** Portion d'un cue qui joue un rôle de couleur. */
export interface CueColorStep {
  start: number;
  end: number;
  role: CueColorRole;
}

/** Alias historique de la politique de couleur. */
export type CueColorPolicy = ColorPolicy;

/** Où la lumière doit regarder pendant le cue. */
export type CueFocus = "sol" | "ecran" | "salle";

/** Nature d'un geste de phrase. */
export type PhraseGestureKind =
  | "tenir"
  | "varier"
  | "monter"
  | "frapper"
  | "respirer"
  | "retomber";

/** Intention d'un cue : ce que la lumière doit produire sur l'intervalle. */
export interface CueIntent {
  /** Énergie cible, 0..1. */
  energy: number;
  /** Contraste visuel visé, 0..1. */
  contrast: number;
  /** Où poser le regard. */
  focus: CueFocus;
  /** Quelle couleur conduire. */
  color: ColorPolicy;
}

/** Geste tenu sur une phrase (ou sur la portion de phrase dans le cue). */
export interface CueGesture {
  /** Niveau de phrase sur lequel le geste est calé. */
  level: PhraseMeasures;
  /** Début du geste, en secondes, dans les bornes du cue. */
  start: number;
  /** Fin du geste, en secondes, dans les bornes du cue. */
  end: number;
  kind: PhraseGestureKind;
  /** Force du geste, 0..1. */
  intensity: number;
}

/** Budget de sécurité du cue : plafonds et autorisations. */
export interface CueSafety {
  /** Plafond de flash, 0..1 (0 en mode réduit). */
  flash: number;
  /** Plafond de strobe, 0..1 (0 en mode réduit). */
  strobe: number;
  /** Blanc plein autorisé. */
  white: boolean;
  /** Mouvements amples autorisés. */
  motion: boolean;
}

/** Résumé des capacités de la salle, dérivé du patch quand il est fourni. */
export interface ScoreCapabilities {
  /** Vrai quand un patch réel a été fourni (sinon capacités d'écran seul). */
  fromPatch: boolean;
  /** Nombre d'appareils du patch. */
  fixtures: number;
  /** Mode de la salle : solo, duo ou troupe. */
  rig: RigMode;
  /** Nombre de têtes mobiles. */
  mobileCount: number;
  color: boolean;
  movement: boolean;
  strobe: boolean;
  gobo: boolean;
  zoom: boolean;
}

/** Référence à la section musicale qui porte le cue. */
export interface CueSection {
  label: string;
  kind?: string;
  group?: string;
}

/** Un cue de la partition. */
export interface ShowCue {
  index: number;
  start: number;
  end: number;
  /** Section musicale locale, ou `null` sans découpage. */
  section: CueSection | null;
  /** Groupe de matériau musical, ou `null`. */
  group: string | null;
  role: SceneRole;
  mood: Mood;
  reason: SceneReason;
  intent: CueIntent;
  /** Histoire de couleur du cue : dominante, ouverture d'accent, blanc ponctuel. */
  colors: CueColorStep[];
  gestures: CueGesture[];
  /** Séquence de looks et de mouvements par phrase du cue (#271). */
  looks: CueLookStep[];
  safety: CueSafety;
  /** Motifs rythmiques planifiés mesure par mesure pour ce cue (#272). */
  rhythm: CueRhythm;
  /** Fenêtres de repos planifiées qui traversent ce cue (#272). */
  rests: RestWindow[];
  /** Scène du plan projetée par ce cue (équivalence fonctionnelle). */
  sceneIndex: number;
}

/** Alias du cue tel qu'exposé dans `FrameState`. */
export type ScoreCue = ShowCue;

/** Partition complète d'un morceau ou d'un plan direct. */
export interface ShowScore {
  version: typeof SCORE_VERSION;
  duration: number;
  profile: ShowProfile;
  seed: number;
  /** Niveau de phrase retenu pour les gestes. */
  phraseLevel: PhraseMeasures;
  cues: ShowCue[];
  /** Fenêtres de repos planifiées, reprises du plan (#272). */
  rests: RestWindow[];
  /** Retraits planifiés avant les grands moments (#272). */
  withdrawals: WithdrawalCue[];
  capabilities: ScoreCapabilities;
}

/** Options de construction de la partition. */
export interface ShowScoreOptions {
  /** Mode réduit du plan, qui durcit le budget de sécurité. */
  reduced?: boolean;
  /** Patch DMX réel, pour lire les capacités de la salle. */
  patch?: Patch | null;
  /** Capacités imposées (tests, outils), prioritaires sur le patch. */
  capabilities?: ScoreCapabilities;
}

const FULL_CAPABILITIES: ScoreCapabilities = {
  fromPatch: false,
  fixtures: 0,
  rig: "troupe",
  mobileCount: 0,
  color: true,
  movement: true,
  strobe: true,
  gobo: true,
  zoom: true,
};

/** Capacités d'une salle lue dans un patch, ou capacités d'écran par défaut. */
export function scoreCapabilities(patch?: Patch | null): ScoreCapabilities {
  if (patch === undefined || patch === null) return { ...FULL_CAPABILITIES };
  const rig = rigProfile(patch);
  return {
    fromPatch: true,
    fixtures: patch.fixtures.length,
    rig: rig.mode,
    mobileCount: rig.mobileCount,
    color: patchSupports(patch.fixtures, "couleur"),
    movement: rig.mobileCount > 0,
    strobe: patchSupports(patch.fixtures, "strobe"),
    gobo: patchSupports(patch.fixtures, "gobo"),
    zoom: patchSupports(patch.fixtures, "zoom"),
  };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Durée maximale de l'ouverture d'accent d'un cue, en secondes. */
const ACCENT_OPEN_SEC = 2;
/** Part maximale du cue occupée par l'ouverture d'accent, 0..1. */
const ACCENT_OPEN_SHARE = 0.25;
/** Part maximale du cue occupée par l'ensemble des rôles hors dominante, 0..1. */
const OPENINGS_MAX_SHARE = 0.5;
/** Durée maximale du blanc d'impact, en secondes : une ponctuation, pas un climat. */
const WHITE_PUNCT_SEC = 0.4;
/** Part maximale du cue occupée par le blanc d'impact, 0..1. */
const WHITE_PUNCT_SHARE = 0.12;

/**
 * Histoire de couleur d'un cue (#274).
 *
 * Toute scène commence et finit par sa dominante. Un drop majeur ouvre sur un
 * blanc bref puis un accent, un refrain ouvre sur un accent ; le reste du cue
 * revient à la dominante. Le blanc et l'accent ne dépassent jamais la moitié
 * du cue, pour qu'aucun rôle temporaire ne devienne un climat permanent.
 */
function cueColorsFor(scene: Scene, start: number, end: number): CueColorStep[] {
  const span = Math.max(end - start, 0);
  if (span <= 1e-6) return [{ start: round3(start), end: round3(end), role: "dominante" }];
  const majorImpact = scene.role === "drop";
  const opening = majorImpact || scene.role === "refrain";
  if (!opening) return [{ start: round3(start), end: round3(end), role: "dominante" }];

  const steps: CueColorStep[] = [];
  const budgetEnd = start + span * OPENINGS_MAX_SHARE;
  let cursor = start;
  if (majorImpact) {
    const whiteEnd = Math.min(
      cursor + span * WHITE_PUNCT_SHARE,
      cursor + WHITE_PUNCT_SEC,
      budgetEnd,
    );
    if (whiteEnd - cursor > 1e-6) {
      steps.push({ start: round3(cursor), end: round3(whiteEnd), role: "blanc" });
      cursor = whiteEnd;
    }
  }
  const accentEnd = Math.min(cursor + span * ACCENT_OPEN_SHARE, cursor + ACCENT_OPEN_SEC, budgetEnd);
  if (accentEnd - cursor > 1e-6) {
    steps.push({ start: round3(cursor), end: round3(accentEnd), role: "accent" });
    cursor = accentEnd;
  }
  if (cursor < end - 1e-6) {
    steps.push({ start: round3(cursor), end: round3(end), role: "dominante" });
  }
  if (steps.length === 0) return [{ start: round3(start), end: round3(end), role: "dominante" }];
  // Des bornes arrondies identiques (cue très court) ne doivent pas produire
  // d'étape vide : la dernière étape garde la fin réelle du cue.
  const lastStep = steps[steps.length - 1]!;
  lastStep.end = round3(end);
  if (steps.length === 1) lastStep.start = round3(start);
  return steps.filter((step) => step.end > step.start);
}

function colorPolicyFor(scene: Scene): ColorPolicy {
  const hue = scene.drop?.hue;
  if (hue === "blanc") return "white";
  if (hue === "contraste" || hue === "bicolore") return "contrast";
  if (scene.role === "drop" || scene.role === "refrain") return "accent";
  return "track";
}

function focusFor(scene: Scene): CueFocus {
  if (scene.role === "drop" || scene.role === "refrain") return "ecran";
  if (scene.role === "intro" || scene.role === "finale") return "sol";
  if (scene.mood === "calme" || scene.mood === "sombre") return "sol";
  return "salle";
}

function contrastFor(scene: Scene, profile: ShowProfile): number {
  const base =
    scene.mood === "explosif"
      ? 0.85
      : scene.mood === "pulse"
        ? 0.6
        : scene.mood === "aerien"
          ? 0.4
          : scene.mood === "calme"
            ? 0.22
            : 0.35;
  const roleBoost =
    scene.role === "drop"
      ? 0.15
      : scene.role === "refrain"
        ? 0.1
        : scene.role === "montee"
          ? 0.05
          : 0;
  const profileBoost = profile === "hard" ? 0.08 : profile === "dynamic" ? 0.05 : 0;
  return round3(clamp01(base + roleBoost + profileBoost));
}

function safetyFor(
  scene: Scene,
  reduced: boolean,
  capabilities: ScoreCapabilities,
): CueSafety {
  if (reduced) return { flash: 0, strobe: 0, white: false, motion: false };
  const base =
    scene.mood === "explosif"
      ? 1
      : scene.mood === "pulse"
        ? 0.65
        : scene.mood === "aerien"
          ? 0.45
          : scene.mood === "calme"
            ? 0.25
            : 0.3;
  const roleFactor =
    scene.role === "drop" ? 1 : scene.role === "refrain" ? 0.85 : scene.role === "montee" ? 0.7 : 1;
  const flash = round3(clamp01(base * roleFactor));
  // Les couplets gardent la présence de base historique (pouls, hats, coups
  // isolés) : un budget nul rendrait leurs motifs inopérants.
  const strobeBase =
    scene.role === "drop" || scene.role === "refrain"
      ? 1
      : scene.role === "montee"
        ? 0.7
        : scene.mood === "explosif"
          ? 0.6
          : scene.mood === "pulse"
            ? 0.5
            : scene.mood === "aerien"
              ? 0.35
              : 0.2;
  // Sans canal de strobe matériel, la salle peut encore hachurer son dimmer :
  // le budget reste ouvert, mais plafonné plus bas.
  const strobe = round3(clamp01(strobeBase * (capabilities.strobe ? 1 : 0.75)));
  const white =
    scene.mood === "explosif" ||
    scene.role === "drop" ||
    scene.role === "refrain" ||
    scene.role === "finale";
  const motion =
    capabilities.movement && scene.mood !== "calme" && scene.mood !== "sombre";
  return { flash, strobe, white, motion };
}

function intentFor(scene: Scene, profile: ShowProfile): CueIntent {
  return {
    energy: clamp01(scene.intensity),
    contrast: contrastFor(scene, profile),
    focus: focusFor(scene),
    color: colorPolicyFor(scene),
  };
}

/** Niveau de phrase de la grille : le plus haut niveau confiant, sinon 4 mesures. */
export function scorePhraseLevel(analysis: Analysis | null | undefined): PhraseMeasures {
  if (analysis === undefined || analysis === null) return "4";
  if (usableGrid(analysis) === null) return "4";
  for (const level of ["16", "8", "4"] as const) {
    const starts = gridPhraseStarts(analysis, level);
    if (starts.length === 0) continue;
    if (gridPhraseConfidence(analysis, level) >= GRID_CONFIDENCE_THRESHOLD) return level;
  }
  return "4";
}

/** Débuts de phrases du niveau demandé, avec le repli sur les repères du plan. */
function phraseStartsFor(
  plan: ShowPlan,
  analysis: Analysis | null | undefined,
  level: PhraseMeasures,
): number[] {
  if (analysis !== undefined && analysis !== null) {
    const fromGrid = gridPhraseStarts(analysis, level);
    if (fromGrid.length > 0) return fromGrid;
  }
  const bars = plan.barStarts;
  if (bars.length === 0) return [];
  const step = level === "16" ? 4 : level === "8" ? 2 : 1;
  return bars.filter((_, index) => index % step === 0);
}

function gestureKindFor(scene: Scene, first: boolean, ratio: number): PhraseGestureKind {
  if (scene.reason === "build" || scene.reason === "drop" || scene.role === "drop") {
    return first ? "frapper" : "tenir";
  }
  if (scene.role === "montee") return "monter";
  if (scene.role === "finale") return "retomber";
  if (scene.mood === "calme" || scene.mood === "sombre") return "respirer";
  if (scene.role === "refrain") return "varier";
  if (scene.variant !== scene.family && ratio >= 0.25 && ratio <= 0.9) return "varier";
  return "tenir";
}

/** Bornes des portions de phrase d'un cue, coupées aux débuts de phrases intérieurs. */
function phraseBoundsFor(
  start: number,
  end: number,
  phraseStarts: readonly number[],
): number[] {
  const cuts = phraseStarts.filter((time) => time > start + 1e-6 && time < end - 1e-6);
  return [start, ...cuts, end];
}

/** Rang global de la phrase active à `time`, pour l'alternance des côtés. */
function globalPhraseIndexAt(time: number, phraseStarts: readonly number[]): number {
  let index = -1;
  for (let candidate = 0; candidate < phraseStarts.length; candidate += 1) {
    if (phraseStarts[candidate]! <= time + 1e-6) index = candidate;
    else break;
  }
  return Math.max(0, index);
}

/**
 * Séquence de looks et de mouvements d'un cue, une entrée par portion de phrase.
 *
 * Le lookbook et les figures viennent du rôle et de l'humeur du cue, pas d'un
 * tirage global : un refrain ne peut pas recevoir un look de repos.
 */
function cueLooksFor(
  scene: Scene,
  seed: number,
  cueIndex: number,
  bounds: readonly number[],
  phraseStarts: readonly number[],
): CueLookStep[] {
  const steps: CueLookStep[] = [];
  for (let index = 0; index < bounds.length - 1; index += 1) {
    const from = bounds[index]!;
    const to = bounds[index + 1]!;
    if (to <= from) continue;
    const choice = {
      role: scene.role,
      mood: scene.mood,
      seed,
      cueIndex,
      phraseIndex: index,
    };
    steps.push({
      start: round3(from),
      end: round3(to),
      phraseIndex: globalPhraseIndexAt(from, phraseStarts),
      look: lookNameForRole(choice),
      solo: soloLookNameForRole(choice),
      movement: movementForRole(choice),
    });
  }
  if (steps.length === 0) {
    const start = bounds[0] ?? 0;
    const end = bounds[bounds.length - 1] ?? start;
    const choice = { role: scene.role, mood: scene.mood, seed, cueIndex, phraseIndex: 0 };
    steps.push({
      start: round3(start),
      end: round3(end),
      phraseIndex: globalPhraseIndexAt(start, phraseStarts),
      look: lookNameForRole(choice),
      solo: soloLookNameForRole(choice),
      movement: movementForRole(choice),
    });
  }
  return steps;
}

function gesturesFor(
  scene: Scene,
  start: number,
  end: number,
  level: PhraseMeasures,
  phraseStarts: readonly number[],
  energy: number,
): CueGesture[] {
  // On découpe le cue aux débuts de phrases strictement intérieurs : les gestes
  // couvrent ainsi exactement le cue, sans trou ni débordement.
  const bounds = phraseBoundsFor(start, end, phraseStarts);
  const gestures: CueGesture[] = [];
  const span = Math.max(end - start, 1e-6);
  for (let index = 0; index < bounds.length - 1; index += 1) {
    const from = bounds[index]!;
    const to = bounds[index + 1]!;
    if (to <= from) continue;
    const middle = (from + to) / 2;
    const ratio = (middle - start) / span;
    const kind = gestureKindFor(scene, index === 0, ratio);
    const factor = kind === "respirer" ? 0.6 : kind === "frapper" || kind === "monter" ? 1 : 0.8;
    gestures.push({
      level,
      start: round3(from),
      end: round3(to),
      kind,
      intensity: round3(clamp01(energy * factor)),
    });
  }
  if (gestures.length === 0) {
    gestures.push({
      level,
      start: round3(start),
      end: round3(end),
      kind: gestureKindFor(scene, true, 0.5),
      intensity: round3(clamp01(energy * 0.8)),
    });
  }
  return gestures;
}

/** Débuts de mesure du morceau, ou grille régulière de repli sans analyse. */
function scoreBarBoundaries(plan: ShowPlan, analysis: Analysis | null | undefined): number[] {
  const duration = Math.max(plan.duration, 0.001);
  let step = duration;
  const bars = plan.barStarts;
  if (bars.length >= 2) {
    const delta = (bars[1] ?? 0) - (bars[0] ?? 0);
    // `barStarts` du plan marque un début de phrase de quatre mesures.
    if (delta > 0.001) step = delta / 4;
  } else if (analysis?.beatPeriod !== undefined && analysis.beatPeriod > 0) {
    const meter = analysis.meter === 3 ? 3 : 4;
    step = analysis.beatPeriod * meter;
  }
  const clamped = Math.max(0.1, Math.min(step, duration));
  const boundaries: number[] = [];
  for (let time = 0; time < duration - 1e-4 && boundaries.length < 4096; time += clamped) {
    boundaries.push(Number(time.toFixed(6)));
  }
  if (boundaries.length === 0 || boundaries[0]! > 1e-3) boundaries.unshift(0);
  const last = boundaries[boundaries.length - 1] ?? 0;
  if (duration > last + 1e-4) boundaries.push(duration);
  return boundaries;
}

/** Mesures couvertes par un cue sur la grille réelle du rendu. */
function cueGridBarSpan(
  plan: ShowPlan,
  analysis: Analysis,
  start: number,
  end: number,
): { startBar: number; bars: number } {
  const startBar = gridPositionAt(plan.barStarts, analysis, start).barIndex;
  const lastBar = gridPositionAt(
    plan.barStarts,
    analysis,
    Math.max(start, end - 1e-4),
  ).barIndex;
  return { startBar, bars: Math.max(1, lastBar - startBar + 1) };
}

/** Mesures couvertes par un cue : première mesure et nombre de mesures. */
function cueBarSpan(
  boundaries: readonly number[],
  start: number,
  end: number,
): { startBar: number; bars: number } {
  if (boundaries.length < 2) return { startBar: 0, bars: 1 };
  let index = 0;
  while (index < boundaries.length - 2 && (boundaries[index + 1] ?? 0) <= start + 1e-6) {
    index += 1;
  }
  let bars = 0;
  for (let cursor = index; cursor < boundaries.length - 1; cursor += 1) {
    if ((boundaries[cursor] ?? 0) >= end - 1e-6) break;
    bars += 1;
  }
  return { startBar: index, bars: Math.max(1, bars) };
}

/** Motifs planifiés d'un cue selon son thème. */
function rhythmFor(
  theme: RhythmTheme,
  seed: number,
  sceneIndex: number,
  startBar: number,
  bars: number,
): CueRhythm {
  return {
    theme,
    motifs: planRhythm(theme, seed, sceneIndex, bars),
    startBar,
  };
}

function roundRest(window: RestWindow): RestWindow {
  return { ...window, start: round3(window.start), end: round3(window.end) };
}

function restsForCue(
  rests: readonly RestWindow[],
  start: number,
  end: number,
): RestWindow[] {
  return rests
    .filter((window) => window.start < end - 1e-6 && window.end > start + 1e-6)
    .map((window) => ({ ...window }));
}

/**
 * Projette un plan en partition : un cue par scène, aux mêmes bornes.
 *
 * Les bornes sont recalées pour que les cues couvrent tout le morceau sans trou
 * ni chevauchement, même sur un plan construit à la main. L'analyse sert à
 * caler les gestes sur les phrases ; absente, chaque cue porte un geste unique
 * calé sur les repères de phrases du plan.
 */
export function buildShowScore(
  plan: ShowPlan,
  analysis?: Analysis | null,
  options: ShowScoreOptions = {},
): ShowScore {
  const reduced = options.reduced === true;
  const capabilities =
    options.capabilities ?? scoreCapabilities(options.patch ?? null);
  const phraseLevel = scorePhraseLevel(analysis);
  const starts = phraseStartsFor(plan, analysis, phraseLevel);
  const hasGrid = analysis !== undefined && analysis !== null;
  const barBoundaries = hasGrid ? [] : scoreBarBoundaries(plan, analysis);
  const allRests = (plan.rests ?? []).map(roundRest);
  const allWithdrawals = [...(plan.withdrawals ?? [])];
  const duration = Math.max(plan.duration, 0.001);
  const scenes = plan.scenes;
  const cues: ShowCue[] = [];
  let cursor = 0;
  for (let index = 0; index < scenes.length; index += 1) {
    const scene = scenes[index]!;
    const start = index === 0 ? 0 : cursor;
    const last = index === scenes.length - 1;
    const rawEnd = last ? duration : Math.min(duration, Math.max(start, scene.end));
    const end = last ? Math.max(start, rawEnd) : rawEnd;
    if (end <= start && !last) continue;
    const cueStart = round3(start);
    const cueEnd = round3(Math.max(end, start));
    const intent = intentFor(scene, plan.profile);
    const section = cueSectionFor(analysis, start);
    const group = section?.group?.trim() ? section.group.trim() : null;
    const bounds = phraseBoundsFor(cueStart, cueEnd, starts);
    const theme = rhythmThemeFor(scene);
    const span =
      analysis !== undefined && analysis !== null
        ? cueGridBarSpan(plan, analysis, start, end)
        : cueBarSpan(barBoundaries, start, end);
    cues.push({
      index: cues.length,
      start: cueStart,
      end: cueEnd,
      section,
      group,
      role: scene.role,
      mood: scene.mood,
      reason: scene.reason,
      intent,
      colors: cueColorsFor(scene, cueStart, cueEnd),
      gestures: gesturesFor(scene, cueStart, cueEnd, phraseLevel, starts, intent.energy),
      looks: cueLooksFor(scene, plan.seed, cues.length, bounds, starts),
      safety: safetyFor(scene, reduced, capabilities),
      rhythm: rhythmFor(theme, plan.seed, scene.index, span.startBar, span.bars),
      rests: restsForCue(allRests, start, end),
      sceneIndex: scene.index,
    });
    cursor = end;
  }
  if (cues.length === 0) {
    const fallbackEnd = round3(duration);
    const fallbackChoice = {
      role: "intro" as const,
      mood: "pulse" as const,
      seed: plan.seed,
      cueIndex: 0,
      phraseIndex: 0,
    };
    cues.push({
      index: 0,
      start: 0,
      end: fallbackEnd,
      section: cueSectionFor(analysis, 0),
      group: null,
      role: "intro",
      mood: "pulse",
      reason: "ouverture",
      intent: {
        energy: 0.4,
        contrast: 0.4,
        focus: "sol",
        color: "track",
      },
      colors: [{ start: 0, end: fallbackEnd, role: "dominante" }],
      gestures: [
        {
          level: phraseLevel,
          start: 0,
          end: fallbackEnd,
          kind: "tenir",
          intensity: 0.32,
        },
      ],
      looks: [
        {
          start: 0,
          end: fallbackEnd,
          phraseIndex: 0,
          look: lookNameForRole(fallbackChoice),
          solo: soloLookNameForRole(fallbackChoice),
          movement: movementForRole(fallbackChoice),
        },
      ],
      safety: reduced
        ? { flash: 0, strobe: 0, white: false, motion: false }
        : {
            flash: 0.3,
            strobe: capabilities.strobe ? 0.2 : 0,
            white: false,
            motion: capabilities.movement,
          },
      rhythm: rhythmFor("repos", plan.seed, 0, 0, 1),
      rests: restsForCue(allRests, 0, fallbackEnd),
      sceneIndex: 0,
    });
  }
  return {
    version: SCORE_VERSION,
    duration,
    profile: plan.profile,
    seed: plan.seed,
    phraseLevel,
    cues,
    rests: allRests,
    withdrawals: allWithdrawals,
    capabilities,
  };
}

/** Section musicale locale contenant `start`, ou `null` (section globale ignorée). */
function cueSectionFor(
  analysis: Analysis | null | undefined,
  start: number,
): CueSection | null {
  if (analysis === undefined || analysis === null) return null;
  const epsilon = 1e-6;
  const section = analysis.sections.find(
    (candidate) => start + epsilon >= candidate.start && start + epsilon < candidate.end,
  );
  if (section === undefined) return null;
  const span = section.end - section.start;
  const global = span >= analysis.duration * 0.95 && section.start <= analysis.duration * 0.05;
  if (global) return null;
  const out: CueSection = { label: section.label };
  if (section.kind !== undefined) out.kind = section.kind;
  const group = section.group?.trim();
  if (group !== undefined && group !== "") out.group = group;
  return out;
}

/** Cue actif à l'instant `t` (le dernier commencé avant `t`). */
export function cueAt(score: ShowScore, t: number): ShowCue {
  const cues = score.cues;
  if (cues.length === 0) throw new Error("partition vide");
  if (!Number.isFinite(t) || t <= 0) return cues[0]!;
  const last = cues.length - 1;
  if (t >= (cues[last]?.end ?? score.duration)) return cues[last]!;
  let low = 0;
  let high = last;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    const cue = cues[mid];
    if (cue !== undefined && cue.start <= t) low = mid;
    else high = mid - 1;
  }
  return cues[low] ?? cues[0]!;
}

/** Geste actif à l'instant `t` dans un cue, ou `null` si `t` est hors du cue. */
export function gestureAt(cue: ShowCue, t: number): CueGesture | null {
  if (t < cue.start || t >= cue.end) return null;
  for (const gesture of cue.gestures) {
    if (t >= gesture.start && t < gesture.end) return gesture;
  }
  const last = cue.gestures[cue.gestures.length - 1];
  return last !== undefined && t >= last.start ? last : null;
}

/**
 * Rôle de couleur actif à l'instant `t` dans un cue (#274).
 *
 * Sans étape (cue construit à la main ou ancien), le rôle est la dominante.
 */
export function cueColorAt(cue: Pick<ShowCue, "colors">, t: number): CueColorRole {
  const steps = cue.colors;
  if (steps === undefined || steps.length === 0) return "dominante";
  let active = steps[0]!;
  for (const step of steps) {
    if (step.start <= t) active = step;
    else break;
  }
  return active.role;
}
