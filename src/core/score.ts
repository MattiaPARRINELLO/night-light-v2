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
import { rigProfile, type RigMode } from "./dmx/rig";
import type { Patch } from "./dmx/types";
import {
  GRID_CONFIDENCE_THRESHOLD,
  gridPhraseConfidence,
  gridPhraseStarts,
  usableGrid,
} from "./grid";
import { measureBoundaries } from "./rests";
import { clamp01, hash01 } from "./series";
import type {
  FamilyId,
  Mood,
  Scene,
  SceneReason,
  SceneRole,
  ShowPlan,
  ShowProfile,
} from "./show";

/** Version du format de partition. À incrémenter si la forme change. */
export const SCORE_VERSION = 3;

/** Politique de couleur d'un cue. */
export type ColorPolicy = "track" | "accent" | "contrast" | "white";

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

/**
 * Cue de variation d'une scène : une seconde famille surgit brièvement dans
 * une fenêtre calée sur une phrase et hors des repos et retraits.
 */
export interface CueVariation {
  /** Famille choisie dans le pool thématique de la scène. */
  family: FamilyId;
  /** Début de la fenêtre, sur une frontière de phrase, de mesure ou de cue. */
  start: number;
  /** Fin de la fenêtre, sur une frontière de phrase, de mesure ou de cue. */
  end: number;
  /** Rang global de la phrase musicale qui porte la variation. */
  phraseIndex: number;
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
  gestures: CueGesture[];
  /** Séquence de looks et de mouvements par phrase du cue (#271). */
  looks: CueLookStep[];
  /** Variation planifiée de la scène, ou `null` si elle n'a pas lieu (#275). */
  variation: CueVariation | null;
  safety: CueSafety;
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
  const strobeBase =
    scene.role === "drop" || scene.role === "refrain"
      ? 1
      : scene.role === "montee"
        ? 0.7
        : scene.mood === "explosif"
          ? 0.6
          : 0;
  // Sans canal de strobe matériel, la salle peut encore hachurer son dimmer :
  // le budget reste ouvert, mais plafonné plus bas.
  const strobe = round3(clamp01(strobeBase * (capabilities.strobe ? 1 : 0.75)));
  const white = scene.mood === "explosif" || scene.role === "drop" || scene.role === "refrain";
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

/** En deçà de cette durée, une scène ne porte pas de variation (#275). */
export const MIN_VARIATION_SPAN = 8;

/**
 * Durée minimale d'une fenêtre de variation après retrait des repos et
 * retraits. En deçà, la seconde figure n'aurait pas le temps de se lire.
 */
export const MIN_VARIATION_WINDOW = 1.5;

/** Intervalle de temps fermé à gauche et ouvert à droite. */
interface TimeWindow {
  start: number;
  end: number;
}

/**
 * Retire des fenêtres bloquées d'un intervalle, sans jamais couper au hasard :
 * les bornes restantes sont celles de l'intervalle ou des fenêtres bloquées,
 * donc des débuts de phrase ou de mesure.
 */
function subtractWindows(
  start: number,
  end: number,
  blocked: readonly TimeWindow[],
): TimeWindow[] {
  let spans: TimeWindow[] = [{ start, end }];
  for (const block of blocked) {
    if (block.end <= start || block.start >= end) continue;
    const next: TimeWindow[] = [];
    for (const span of spans) {
      if (block.end <= span.start || block.start >= span.end) {
        next.push(span);
        continue;
      }
      if (block.start > span.start) next.push({ start: span.start, end: block.start });
      if (block.end < span.end) next.push({ start: block.end, end: span.end });
    }
    spans = next;
  }
  return spans.filter((span) => span.end > span.start);
}

/** Première frontière musicale à `time` ou après, dans une liste triée. */
function firstBoundaryAtOrAfter(
  boundaries: readonly number[],
  time: number,
): number | null {
  let low = 0;
  let high = boundaries.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const value = boundaries[mid]!;
    if (value < time - 1e-6) low = mid + 1;
    else high = mid;
  }
  return boundaries[low] ?? null;
}

/** Dernière frontière musicale à `time` ou avant, dans une liste triée. */
function lastBoundaryAtOrBefore(
  boundaries: readonly number[],
  time: number,
): number | null {
  let low = 0;
  let high = boundaries.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const value = boundaries[mid]!;
    if (value <= time + 1e-6) low = mid + 1;
    else high = mid;
  }
  return low > 0 ? boundaries[low - 1]! : null;
}

/**
 * Variation planifiée d'un cue : une seule fenêtre par scène, choisie parmi les
 * portions de phrase libres de tout repos et retrait, puis resserrée sur des
 * frontières de phrase ou de mesure. Le tirage de la portion dépend de la
 * graine et du rang du cue, donc varie d'une phrase à l'autre sans sortir du
 * déterminisme.
 */
function cueVariationFor(
  scene: Scene,
  cueIndex: number,
  cueStart: number,
  cueEnd: number,
  bounds: readonly number[],
  phraseStarts: readonly number[],
  blocked: readonly TimeWindow[],
  musicalBoundaries: readonly number[],
  seed: number,
): CueVariation | null {
  if (scene.variant === scene.family) return null;
  if (cueEnd - cueStart < MIN_VARIATION_SPAN) return null;
  const candidates: Array<TimeWindow & { phraseIndex: number }> = [];
  for (let index = 0; index < bounds.length - 1; index += 1) {
    const from = bounds[index]!;
    const to = bounds[index + 1]!;
    if (to <= from) continue;
    for (const free of subtractWindows(from, to, blocked)) {
      const firstStart = firstBoundaryAtOrAfter(musicalBoundaries, free.start);
      const firstEnd = lastBoundaryAtOrBefore(musicalBoundaries, free.end);
      if (
        firstStart === null ||
        firstEnd === null ||
        firstEnd - firstStart < MIN_VARIATION_WINDOW - 1e-6
      ) {
        continue;
      }
      // Laisse au moins une mesure libre à chaque bord quand la place le
      // permet : deux variations voisines ne se collent pas, et la variation
      // reste un geste intérieur au cue.
      let start = firstStart;
      let end = firstEnd;
      let firstIndex = musicalBoundaries.indexOf(firstStart);
      let lastIndex = musicalBoundaries.indexOf(firstEnd);
      if (firstIndex >= 0 && lastIndex - firstIndex >= 2) {
        const innerStart = musicalBoundaries[firstIndex + 1]!;
        if (end - innerStart >= MIN_VARIATION_WINDOW - 1e-6) {
          start = innerStart;
          firstIndex += 1;
        }
      }
      if (firstIndex >= 0 && lastIndex - firstIndex >= 2) {
        const innerEnd = musicalBoundaries[lastIndex - 1]!;
        if (innerEnd - start >= MIN_VARIATION_WINDOW - 1e-6) {
          end = innerEnd;
          lastIndex -= 1;
        }
      }
      candidates.push({
        start,
        end,
        phraseIndex: globalPhraseIndexAt(start, phraseStarts),
      });
    }
  }
  if (candidates.length === 0) return null;
  const pick = Math.floor(hash01(seed * 101 + cueIndex * 13 + 7) * candidates.length);
  const chosen = candidates[Math.min(Math.max(pick, 0), candidates.length - 1)]!;
  return {
    family: scene.variant,
    start: round3(chosen.start),
    end: round3(chosen.end),
    phraseIndex: chosen.phraseIndex,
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
  const duration = Math.max(plan.duration, 0.001);
  const scenes = plan.scenes;
  const blocked: TimeWindow[] = [
    ...(plan.rests ?? []).map((window) => ({ start: window.start, end: window.end })),
    ...(plan.withdrawals ?? []).map((cue) => ({ start: cue.start, end: cue.end })),
  ];
  // Frontières autorisées pour une variation : débuts de phrase, repères du
  // plan et débuts de mesure. On y ajoute les bornes du morceau.
  const musicalSet = new Set<number>([0, round3(duration)]);
  for (const time of starts) musicalSet.add(round3(time));
  for (const time of plan.barStarts ?? []) musicalSet.add(round3(time));
  if (analysis !== undefined && analysis !== null) {
    for (const time of measureBoundaries(analysis)) musicalSet.add(round3(time));
  }
  const musicalBoundaries = [...musicalSet]
    .filter((time) => time >= 0 && time <= round3(duration) + 1e-6)
    .sort((left, right) => left - right);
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
      gestures: gesturesFor(scene, cueStart, cueEnd, phraseLevel, starts, intent.energy),
      looks: cueLooksFor(scene, plan.seed, cues.length, bounds, starts),
      variation: cueVariationFor(
        scene,
        cues.length,
        cueStart,
        cueEnd,
        bounds,
        starts,
        blocked,
        musicalBoundaries,
        plan.seed,
      ),
      safety: safetyFor(scene, reduced, capabilities),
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
      variation: null,
      safety: reduced
        ? { flash: 0, strobe: 0, white: false, motion: false }
        : {
            flash: 0.3,
            strobe: capabilities.strobe ? 0.2 : 0,
            white: false,
            motion: capabilities.movement,
          },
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
