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
 * Les primitives de couleur et de sécurité sont aussi partagées avec les cues
 * simples du mode direct (#280).
 */

import type { Analysis, PhraseMeasures } from "../types";
import { patchSupports } from "./dmx/capabilities";
import {
  lookByName,
  lookNameForRole,
  soloLookNameForRole,
  type CueLookStep,
} from "./dmx/looks";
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
import { clamp01, hash01 } from "./series";
import { measureBoundaries, type RestWindow, type WithdrawalCue } from "./rests";
import type {
  FamilyId,
  Mood,
  Scene,
  SceneReason,
  SceneRole,
  ShowPlan,
  ShowProfile,
} from "./show";

/**
 * Version du format de partition. À incrémenter si la forme change.
 *
 * Version 6 : variations planifiées par cue (#275), en plus des motifs
 * rythmiques et repos (#272), de l'arc (#273), des couleurs (#274) et des looks
 * par cue (#271).
 */
export const SCORE_VERSION = 6;

/** Seuil d'écart brut en dessous duquel un morceau est traité comme linéaire. */
export const LINEAR_SPREAD_MAX = 0.16;
/** Part de l'écart à la moyenne que l'arc amplifie sur un morceau contrasté. */
export const CONTRAST_GAIN = 1.14;
/** Pente douce de la progression cible d'un morceau linéaire (0..1). */
export const GENTLE_PROGRESSION = 0.12;
/** Petit bonus de position dans le morceau, pour pencher le climax vers la fin. */
export const CLIMAX_POSITION_WEIGHT = 0.16;
/** Poids de la nouveauté dans la cible et dans le choix du climax. */
export const NOVELTY_TARGET_WEIGHT = 0.04;
export const NOVELTY_CLIMAX_WEIGHT = 0.03;
/** Contraste minimal visé entre un creux et l'impact qui suit. */
export const MIN_IMPACT_CONTRAST = 0.16;
/** Profondeur de modulation de la cible par un repos ou un retrait planifié. */
export const REST_TARGET_DEPTH = 0.16;
export const WITHDRAWAL_TARGET_DEPTH = 0.12;
/** Tolérance maximale d'alignement d'une transition sur la grille, en secondes. */
export const MAX_TRANSITION_GRID_TOLERANCE_SEC = 0.75;
/** Part maximale du pas de grille local utilisée comme tolérance d'alignement. */
export const TRANSITION_GRID_TOLERANCE_FRACTION = 0.25;
/** Durée plafond d'un geste de transition, en secondes. */
export const MAX_TRANSITION_DURATION_SEC = 4;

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
  /** Mode de la salle : solo, couple, duo ou troupe. */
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

/** Allure globale de l'arc : morceau contrasté ou linéaire. */
export type ScoreShape = "contraste" | "lineaire";

/** Statut d'un cue dans la hiérarchie des sommets. */
export type CuePeak = "climax" | "secondaire";

/** Nature d'une transition entre deux cues. */
export type CueTransitionKind =
  | "coupe"
  | "montee"
  | "descente"
  | "respiration"
  | "relance"
  | "continuite";

/**
 * Transition typée entre le cue précédent et le cue courant.
 *
 * Information de partition exposée dans la frame : l'écran et le DMX lisent
 * aujourd'hui l'énergie cible, les sommets et les moments, pas encore le type
 * de transition lui-même. Elle reste disponible pour les looks, les motifs et
 * les outils de mesure sans modifier le rendu courant.
 */
export interface CueTransition {
  fromCue: number;
  toCue: number;
  /**
   * Instant d'ancrage de la transition. Aligné sur un début de mesure quand la
   * grille offre un repère proche, sinon replié sur la frontière réelle du cue.
   */
  at: number;
  /** Écart, en secondes, entre la frontière réelle et l'instant aligné (0 si replié). */
  offset: number;
  kind: CueTransitionKind;
  /** Durée du geste de transition, en secondes, bornée à une mesure raisonnable. */
  duration: number;
}

/** Nature d'un moment planifié dans l'arc. */
export type DramaturgyMomentKind = "repos" | "retrait" | "relance";

/** Moment planifié (repos, retrait ou relance) rattaché à un cue. */
export interface DramaturgyMoment {
  kind: DramaturgyMomentKind;
  cueIndex: number;
  start: number;
  end: number;
  depth: number;
}

/** Arc global du morceau : cible, climax, sommets, transitions et moments. */
export interface ScoreArc {
  shape: ScoreShape;
  /** Moyenne pondérée de la courbe d'énergie cible. */
  meanEnergy: number;
  /** Amplitude de la courbe cible (max - min). */
  range: number;
  /** Indice du cue du climax principal. */
  climaxCue: number;
  climaxTime: number;
  climaxEnergy: number;
  /** Indices des sommets secondaires, triés par temps. */
  secondaryPeaks: number[];
  /** Plus petit écart cible mesuré entre un creux et l'impact qui le suit. */
  minImpactContrast: number;
  /** Part de la durée couverte par les repos planifiés. */
  restShare: number;
  /** Part de la durée couverte par les retraits planifiés. */
  withdrawalShare: number;
  transitions: CueTransition[];
  moments: DramaturgyMoment[];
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
  /** Histoire de couleur du cue : dominante, ouverture d'accent, blanc ponctuel. */
  colors: CueColorStep[];
  gestures: CueGesture[];
  /** Séquence de looks et de mouvements par phrase du cue (#271). */
  looks: CueLookStep[];
  /** Variation planifiée de la scène, ou `null` si elle n'a pas lieu (#275). */
  variation?: CueVariation | null;
  safety: CueSafety;
  /** Motifs rythmiques planifiés mesure par mesure pour ce cue (#272). */
  rhythm: CueRhythm;
  /** Fenêtres de repos planifiées qui traversent ce cue (#272). */
  rests: RestWindow[];
  /** Scène du plan projetée par ce cue (équivalence fonctionnelle). */
  sceneIndex: number;
  /** Rang du cue dans les sommets, absent hors climax ou sommet secondaire. */
  peak?: CuePeak;
  /** Transition d'entrée du cue, `null` pour le premier. Optionnel hors partition construite. */
  transition?: CueTransition | null;
  /** Moments planifiés qui touchent ce cue, sans doublon. Optionnel hors partition construite. */
  moments?: DramaturgyMomentKind[];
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
  /** Arc global du morceau (#273). */
  arc: ScoreArc;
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
  return cueColorsForRole(scene.role, start, end);
}

/**
 * Histoire de couleur d'un cue à partir de son rôle (#280), partagée entre le
 * mode programmé et les cues simples du direct.
 */
export function cueColorsForRole(role: SceneRole, start: number, end: number): CueColorStep[] {
  const span = Math.max(end - start, 0);
  if (span <= 1e-6) return [{ start: round3(start), end: round3(end), role: "dominante" }];
  const majorImpact = role === "drop";
  const opening = majorImpact || role === "refrain";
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
  return cueSafetyFor(scene.role, scene.mood, reduced, capabilities);
}

/**
 * Budget de sécurité d'un cue à partir de son rôle et de son humeur (#280),
 * partagé entre le mode programmé et les cues simples du direct.
 */
export function cueSafetyFor(
  role: SceneRole,
  mood: Mood,
  reduced: boolean,
  capabilities: ScoreCapabilities,
): CueSafety {
  if (reduced) return { flash: 0, strobe: 0, white: false, motion: false };
  const base =
    mood === "explosif"
      ? 1
      : mood === "pulse"
        ? 0.65
        : mood === "aerien"
          ? 0.45
          : mood === "calme"
            ? 0.25
            : 0.3;
  const roleFactor =
    role === "drop" ? 1 : role === "refrain" ? 0.85 : role === "montee" ? 0.7 : 1;
  const flash = round3(clamp01(base * roleFactor));
  // Les couplets gardent la présence de base historique (pouls, hats, coups
  // isolés) : un budget nul rendrait leurs motifs inopérants.
  const strobeBase =
    role === "drop" || role === "refrain"
      ? 1
      : role === "montee"
        ? 0.7
        : mood === "explosif"
          ? 0.6
          : mood === "pulse"
            ? 0.5
            : mood === "aerien"
              ? 0.35
              : 0.2;
  // Sans canal de strobe matériel, la salle peut encore hachurer son dimmer :
  // le budget reste ouvert, mais plafonné plus bas.
  const strobe = round3(clamp01(strobeBase * (capabilities.strobe ? 1 : 0.75)));
  const white =
    mood === "explosif" || role === "drop" || role === "refrain" || role === "finale";
  const motion = capabilities.movement && mood !== "calme" && mood !== "sombre";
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
    const look = lookNameForRole(choice);
    steps.push({
      start: round3(from),
      end: round3(to),
      phraseIndex: globalPhraseIndexAt(from, phraseStarts),
      look,
      solo: soloLookNameForRole(choice),
      movement: lookByName(look).movement,
    });
  }
  if (steps.length === 0) {
    const start = bounds[0] ?? 0;
    const end = bounds[bounds.length - 1] ?? start;
    const choice = { role: scene.role, mood: scene.mood, seed, cueIndex, phraseIndex: 0 };
    const look = lookNameForRole(choice);
    steps.push({
      start: round3(start),
      end: round3(end),
      phraseIndex: globalPhraseIndexAt(start, phraseStarts),
      look,
      solo: soloLookNameForRole(choice),
      movement: lookByName(look).movement,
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

/** Entrée légère de l'arc : ce que le cue projette sans dépendre du rendu. */
interface ArcInput {
  start: number;
  end: number;
  role: SceneRole;
  mood: Mood;
  intensity: number;
  family: string;
  section: CueSection | null;
  group: string | null;
}

interface ArcResult {
  energies: number[];
  arc: ScoreArc;
  peaks: Array<CuePeak | undefined>;
  transitions: CueTransition[];
  moments: DramaturgyMoment[];
  momentsByCue: DramaturgyMomentKind[][];
}

function weightedMean(values: readonly number[], weights: readonly number[]): number {
  let total = 0;
  let weight = 0;
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    const duration = weights[index];
    if (value === undefined || duration === undefined) continue;
    total += value * duration;
    weight += duration;
  }
  return weight > 0 ? total / weight : 0;
}

function noveltyFor(inputs: readonly ArcInput[], index: number): number {
  const current = inputs[index];
  const previous = inputs[index - 1];
  if (current === undefined) return 0.5;
  if (previous === undefined) return 0.55;
  let novelty = 0.35;
  if (current.section?.label !== previous.section?.label) novelty = 0.75;
  else if (current.group !== previous.group) novelty = 0.65;
  else if (current.family !== previous.family) novelty = 0.55;
  if (current.role !== previous.role) novelty += 0.15;
  if (
    current.group !== null &&
    previous.group !== null &&
    current.group !== previous.group
  ) {
    novelty += 0.1;
  }
  return clamp01(novelty);
}

function overlapDepth(
  start: number,
  end: number,
  windows: ReadonlyArray<{ start: number; end: number; depth: number }>,
): number {
  const span = Math.max(end - start, 1e-6);
  let depth = 0;
  for (const window of windows) {
    const overlap = Math.min(end, window.end) - Math.max(start, window.start);
    if (overlap <= 0) continue;
    const share = Math.min(1, overlap / span);
    depth = Math.max(depth, clamp01(window.depth * share));
  }
  return depth;
}

function cueIndexContaining(inputs: readonly ArcInput[], time: number): number {
  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index]!;
    if (time >= input.start - 1e-6 && time < input.end - 1e-6) return index;
  }
  return inputs.length - 1;
}

function scoreGrid(
  plan: ShowPlan,
  analysis: Analysis | null | undefined,
): number[] {
  // La grille du plan d'abord : elle existe même sans analyse (mode direct) et
  // garantit qu'une partition reconstruite sans analyse garde les mêmes bornes.
  const bars = (plan.barStarts ?? []).filter((time) => Number.isFinite(time)).sort((a, b) => a - b);
  if (bars.length >= 2) return bars;
  if (analysis !== undefined && analysis !== null) {
    const boundaries = measureBoundaries(analysis).filter((time) => Number.isFinite(time));
    if (boundaries.length >= 2) return boundaries;
  }
  return [];
}

function localGridStep(time: number, grid: readonly number[]): number {
  if (grid.length < 2) return MAX_TRANSITION_DURATION_SEC;
  let after = -1;
  for (let index = 0; index < grid.length; index += 1) {
    if (grid[index]! > time + 1e-6) {
      after = index;
      break;
    }
  }
  if (after <= 0) {
    const first = grid[0]!;
    const second = grid[1]!;
    return Math.max(0.001, second - first);
  }
  const previous = grid[after - 1]!;
  const next = grid[after] ?? previous;
  return Math.max(0.001, next - previous);
}

function nearestGridTime(time: number, grid: readonly number[]): { at: number; offset: number } {
  if (grid.length === 0) return { at: round3(time), offset: 0 };
  let best = grid[0] ?? 0;
  let bestDistance = Math.abs(time - best);
  for (const boundary of grid) {
    const distance = Math.abs(time - boundary);
    if (distance < bestDistance) {
      best = boundary;
      bestDistance = distance;
    }
  }
  // Ne jamais déplacer une transition de plusieurs secondes : la grille peut
  // être incomplète, vide en direct ou très espacée sur un morceau long.
  const step = localGridStep(time, grid);
  const tolerance = Math.min(
    MAX_TRANSITION_GRID_TOLERANCE_SEC,
    step * TRANSITION_GRID_TOLERANCE_FRACTION,
  );
  if (bestDistance <= tolerance + 1e-9) {
    return { at: round3(best), offset: round3(bestDistance) };
  }
  return { at: round3(time), offset: 0 };
}

function gridSpanAt(time: number, grid: readonly number[], fallback: number): number {
  const cap = Math.max(
    0.001,
    Math.min(MAX_TRANSITION_DURATION_SEC, fallback > 0 ? fallback : MAX_TRANSITION_DURATION_SEC),
  );
  if (grid.length < 2) return round3(cap);
  let span = Number.POSITIVE_INFINITY;
  for (let index = 0; index < grid.length; index += 1) {
    const boundary = grid[index]!;
    if (boundary > time + 1e-6) {
      span = boundary - time;
      break;
    }
  }
  if (!Number.isFinite(span)) span = localGridStep(time, grid);
  return round3(Math.max(0.001, Math.min(span, cap)));
}

function isCalmInput(input: ArcInput): boolean {
  return (
    input.role === "intro" ||
    input.role === "finale" ||
    input.mood === "calme" ||
    input.mood === "sombre"
  );
}

function transitionKindFor(
  from: ArcInput,
  to: ArcInput,
  fromEnergy: number,
  toEnergy: number,
  relance: boolean,
): CueTransitionKind {
  if (relance) return "relance";
  const delta = toEnergy - fromEnergy;
  if (to.role === "drop") return "coupe";
  if (delta >= 0.1 && (isCalmInput(from) || from.role === "montee")) return "montee";
  if (delta >= 0.12) return "montee";
  if (delta <= -0.1 && (isCalmInput(to) || to.role === "finale")) return "descente";
  if (delta <= -0.12) return "descente";
  if (isCalmInput(from) && isCalmInput(to)) return "respiration";
  return "continuite";
}

function buildMoments(
  inputs: readonly ArcInput[],
  plan: ShowPlan,
  grid: readonly number[],
): DramaturgyMoment[] {
  const moments: DramaturgyMoment[] = [];
  for (const rest of plan.rests ?? []) {
    const middle = (rest.start + rest.end) / 2;
    const cueIndex = cueIndexContaining(inputs, middle);
    moments.push({
      kind: "repos",
      cueIndex,
      start: round3(rest.start),
      end: round3(rest.end),
      depth: round3(clamp01(rest.depth)),
    });
  }
  for (const withdrawal of plan.withdrawals ?? []) {
    const middle = (withdrawal.start + withdrawal.end) / 2;
    const cueIndex = cueIndexContaining(inputs, middle);
    moments.push({
      kind: "retrait",
      cueIndex,
      start: round3(withdrawal.start),
      end: round3(withdrawal.end),
      depth: round3(clamp01(withdrawal.depth)),
    });
  }

  // La relance démarre au moment où la lumière revient : fin du repos ou
  // impact visé par le retrait, jamais au début du cue qui contient ce repère.
  const relanceEvents = new Map<string, DramaturgyMoment>();
  const addRelance = (anchor: number, depth: number): void => {
    if (!Number.isFinite(anchor)) return;
    const lastEnd = inputs.at(-1)?.end ?? 0;
    const start = Math.max(0, Math.min(lastEnd, anchor));
    if (start >= lastEnd - 1e-6) return;
    const cueIndex = cueIndexContaining(inputs, start);
    const input = inputs[cueIndex]!;
    if (start < input.start - 1e-6 || start >= input.end - 1e-6) return;
    const span = gridSpanAt(start, grid, input.end - start);
    const end = Math.min(input.end, start + span);
    if (end <= start + 1e-6) return;
    const key = `${cueIndex}|${round3(start)}`;
    const roundedDepth = round3(clamp01(depth));
    const existing = relanceEvents.get(key);
    if (existing === undefined || roundedDepth > existing.depth) {
      relanceEvents.set(key, {
        kind: "relance",
        cueIndex,
        start: round3(start),
        end: round3(end),
        depth: roundedDepth,
      });
    }
  };
  for (const withdrawal of plan.withdrawals ?? []) {
    addRelance(withdrawal.impact, 0.4 + 0.35 * withdrawal.depth);
  }
  for (const rest of plan.rests ?? []) {
    addRelance(rest.end, rest.depth);
  }
  moments.push(...relanceEvents.values());
  return moments.sort(
    (left, right) =>
      left.start - right.start ||
      left.cueIndex - right.cueIndex ||
      left.kind.localeCompare(right.kind),
  );
}

function computeArc(
  inputs: readonly ArcInput[],
  plan: ShowPlan,
  analysis: Analysis | null | undefined,
  duration: number,
): ArcResult {
  const safeDuration = Math.max(duration, 0.001);
  const weights = inputs.map((input) => Math.max(0, input.end - input.start));
  const raws = inputs.map((input) => clamp01(input.intensity));
  const rawMin = Math.min(...raws);
  const rawMax = Math.max(...raws);
  const shape: ScoreShape =
    rawMax - rawMin < LINEAR_SPREAD_MAX ? "lineaire" : "contraste";
  const meanRaw = weightedMean(raws, weights);
  const novelties = inputs.map((_, index) => noveltyFor(inputs, index));
  const grid = scoreGrid(plan, analysis);
  const moments = buildMoments(inputs, plan, grid);
  const relanceMoments = moments.filter((moment) => moment.kind === "relance");
  const relances = new Set(relanceMoments.map((moment) => moment.cueIndex));
  const relanceAtStart = new Set(
    relanceMoments
      .filter((moment) => {
        const input = inputs[moment.cueIndex];
        return input !== undefined && Math.abs(moment.start - input.start) <= 0.05;
      })
      .map((moment) => moment.cueIndex),
  );
  const restDepths = inputs.map((input) =>
    overlapDepth(input.start, input.end, plan.rests ?? []),
  );
  const withdrawalDepths = inputs.map((input) =>
    overlapDepth(input.start, input.end, plan.withdrawals ?? []),
  );

  const targets = inputs.map((input, index) => {
    const raw = raws[index]!;
    const novelty = novelties[index]!;
    const middle = (input.start + input.end) / 2;
    const position = clamp01(middle / safeDuration);
    let target: number;
    if (shape === "lineaire") {
      // Un morceau plat reçoit une rampe douce et une petite variation de
      // matériau, jamais un contraste inventé de toutes pièces.
      target =
        raw +
        GENTLE_PROGRESSION * (position - 0.5) +
        NOVELTY_TARGET_WEIGHT * 0.5 * (novelty - 0.5);
    } else {
      target =
        meanRaw +
        (raw - meanRaw) * CONTRAST_GAIN +
        CLIMAX_POSITION_WEIGHT * 0.35 * (position - 0.5) +
        NOVELTY_TARGET_WEIGHT * (novelty - 0.5);
      if (input.role === "drop") target = Math.max(target, 0.82);
      if (input.role === "refrain") target = Math.max(target, 0.7);
    }
    target *= 1 - REST_TARGET_DEPTH * restDepths[index]!;
    target *= 1 - WITHDRAWAL_TARGET_DEPTH * withdrawalDepths[index]!;
    if (relances.has(index)) target += 0.04;
    return round3(clamp01(target));
  });

  let minImpactContrast = Number.POSITIVE_INFINITY;
  for (let index = 1; index < inputs.length; index += 1) {
    const input = inputs[index]!;
    const previous = inputs[index - 1]!;
    const isImpact = input.role === "drop" || input.role === "refrain";
    if (!isImpact) continue;
    const previousIsImpact = previous.role === "drop" || previous.role === "refrain";
    // Deux impacts consécutifs ne forment pas un creux suivi d'un impact : on
    // n'invente pas d'écart artificiel entre deux sommets voisins.
    if (previousIsImpact) continue;
    const rawJump = raws[index]! - raws[index - 1]!;
    const preceded =
      input.role === "drop" ||
      rawJump >= 0.05 ||
      previous.mood === "calme" ||
      withdrawalDepths[index - 1]! > 0;
    if (shape === "contraste" && preceded && targets[index]! - targets[index - 1]! < MIN_IMPACT_CONTRAST) {
      targets[index] = round3(
        clamp01(Math.max(targets[index]!, targets[index - 1]! + MIN_IMPACT_CONTRAST)),
      );
      if (targets[index]! - targets[index - 1]! < MIN_IMPACT_CONTRAST) {
        targets[index - 1] = round3(
          clamp01(Math.min(targets[index - 1]!, targets[index]! - MIN_IMPACT_CONTRAST)),
        );
      }
    }
    if (preceded) {
      const gap = targets[index]! - targets[index - 1]!;
      minImpactContrast = Math.min(minImpactContrast, gap);
    }
  }
  if (!Number.isFinite(minImpactContrast)) minImpactContrast = 0;

  let climaxCue = 0;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index]!;
    const middle = (input.start + input.end) / 2;
    const position = clamp01(middle / safeDuration);
    const score =
      targets[index]! +
      CLIMAX_POSITION_WEIGHT * position +
      NOVELTY_CLIMAX_WEIGHT * novelties[index]!;
    if (score > bestScore + 1e-9) {
      bestScore = score;
      climaxCue = index;
    }
  }
  const climaxEnergy = targets[climaxCue] ?? 0;
  const meanTarget = weightedMean(targets, weights);
  const peaks: Array<CuePeak | undefined> = Array.from(
    { length: inputs.length },
    () => undefined as CuePeak | undefined,
  );
  peaks[climaxCue] = "climax";

  const localMaxima: number[] = [];
  for (let index = 0; index < inputs.length; index += 1) {
    if (index === climaxCue) continue;
    const value = targets[index]!;
    const before = targets[index - 1];
    const after = targets[index + 1];
    if (before !== undefined && value < before - 1e-6) continue;
    if (after !== undefined && value < after - 1e-6) continue;
    if (value < meanTarget + 0.06) continue;
    if (value < climaxEnergy - 0.28) continue;
    localMaxima.push(index);
  }
  localMaxima.sort(
    (left, right) => targets[right]! - targets[left]! || left - right,
  );
  let secondary = localMaxima.slice(0, 3);
  if (secondary.length === 0 && shape === "contraste" && inputs.length >= 3) {
    const fallback = inputs
      .map((_, index) => index)
      .filter((index) => index !== climaxCue)
      .sort((left, right) => targets[right]! - targets[left]! || left - right)[0];
    if (fallback !== undefined) secondary = [fallback];
  }
  secondary.sort((left, right) => left - right);
  for (const index of secondary) peaks[index] = "secondaire";

  const transitions: CueTransition[] = [];
  for (let index = 1; index < inputs.length; index += 1) {
    const from = inputs[index - 1]!;
    const to = inputs[index]!;
    const aligned = nearestGridTime(to.start, grid);
    transitions.push({
      fromCue: index - 1,
      toCue: index,
      at: aligned.at,
      offset: aligned.offset,
      kind: transitionKindFor(
        from,
        to,
        targets[index - 1]!,
        targets[index]!,
        relanceAtStart.has(index),
      ),
      duration: gridSpanAt(aligned.at, grid, to.end - to.start),
    });
  }

  const momentsByCue: DramaturgyMomentKind[][] = inputs.map(() => []);
  for (const moment of moments) {
    const tags = momentsByCue[moment.cueIndex];
    if (tags !== undefined && !tags.includes(moment.kind)) tags.push(moment.kind);
  }

  const restDuration = (plan.rests ?? []).reduce(
    (total, rest) => total + Math.max(0, rest.end - rest.start),
    0,
  );
  const withdrawalDuration = (plan.withdrawals ?? []).reduce(
    (total, withdrawal) => total + Math.max(0, withdrawal.end - withdrawal.start),
    0,
  );
  const climaxTime = round3(
    (inputs[climaxCue]!.start + inputs[climaxCue]!.end) / 2,
  );
  const arc: ScoreArc = {
    shape,
    meanEnergy: round3(clamp01(meanTarget)),
    range: round3(Math.max(...targets) - Math.min(...targets)),
    climaxCue,
    climaxTime,
    climaxEnergy: round3(clamp01(climaxEnergy)),
    secondaryPeaks: secondary,
    minImpactContrast: round3(minImpactContrast),
    restShare: round3(clamp01(restDuration / safeDuration)),
    withdrawalShare: round3(clamp01(withdrawalDuration / safeDuration)),
    transitions,
    moments,
  };
  return { energies: targets, arc, peaks, transitions, moments, momentsByCue };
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
 * calé sur les repères de phrases du plan. L'énergie des cues suit l'arc global
 * du morceau (#273) : courbe cible, climax, sommets, transitions et moments.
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
  // Looks, motifs rythmiques et variations sont des motifs : ils suivent la
  // graine de soirée quand le plan en porte une, sinon la graine du morceau.
  const motifSeed = plan.motifSeed ?? plan.seed;
  const blocked: TimeWindow[] = [
    ...allRests.map((window) => ({ start: window.start, end: window.end })),
    ...allWithdrawals.map((cue) => ({ start: cue.start, end: cue.end })),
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
  interface Draft {
    scene: Scene | null;
    start: number;
    end: number;
    section: CueSection | null;
    group: string | null;
    role: SceneRole;
    mood: Mood;
    reason: SceneReason;
    sceneIndex: number;
    family: string;
  }
  const drafts: Draft[] = [];
  let cursor = 0;
  for (let index = 0; index < plan.scenes.length; index += 1) {
    const scene = plan.scenes[index]!;
    const start = index === 0 ? 0 : cursor;
    const last = index === plan.scenes.length - 1;
    const rawEnd = last ? duration : Math.min(duration, Math.max(start, scene.end));
    const end = last ? Math.max(start, rawEnd) : rawEnd;
    if (end <= start && !last) continue;
    const section = cueSectionFor(analysis, start);
    const group = section?.group?.trim() ? section.group.trim() : null;
    drafts.push({
      scene,
      start: round3(start),
      end: round3(Math.max(end, start)),
      section,
      group,
      role: scene.role,
      mood: scene.mood,
      reason: scene.reason,
      sceneIndex: scene.index,
      family: scene.family,
    });
    cursor = end;
  }
  if (drafts.length === 0) {
    drafts.push({
      scene: null,
      start: 0,
      end: round3(duration),
      section: cueSectionFor(analysis, 0),
      group: null,
      role: "intro",
      mood: "pulse",
      reason: "ouverture",
      sceneIndex: 0,
      family: "beams",
    });
  }

  const inputs: ArcInput[] = drafts.map((draft) => ({
    start: draft.start,
    end: draft.end,
    role: draft.role,
    mood: draft.mood,
    intensity: draft.scene?.intensity ?? 0.4,
    family: draft.family,
    section: draft.section,
    group: draft.group,
  }));
  const arcResult = computeArc(inputs, plan, analysis, duration);

  const cues: ShowCue[] = drafts.map((draft, index) => {
    const targetEnergy = arcResult.energies[index] ?? 0.4;
    const peak = arcResult.peaks[index];
    const transition = arcResult.transitions[index - 1] ?? null;
    const moments = arcResult.momentsByCue[index] ?? [];
    const baseFields = {
      index,
      start: draft.start,
      end: draft.end,
      section: draft.section,
      group: draft.group,
      role: draft.role,
      mood: draft.mood,
      reason: draft.reason,
      sceneIndex: draft.sceneIndex,
      transition,
      moments,
      ...(peak !== undefined ? { peak } : {}),
    };
    if (draft.scene !== null) {
      const intent = { ...intentFor(draft.scene, plan.profile), energy: targetEnergy };
      const bounds = phraseBoundsFor(draft.start, draft.end, starts);
      const theme = rhythmThemeFor(draft.scene);
      const span =
        analysis !== undefined && analysis !== null
          ? cueGridBarSpan(plan, analysis, draft.start, draft.end)
          : cueBarSpan(barBoundaries, draft.start, draft.end);
      return {
        ...baseFields,
        intent,
        colors: cueColorsFor(draft.scene, draft.start, draft.end),
        gestures: gesturesFor(
          draft.scene,
          draft.start,
          draft.end,
          phraseLevel,
          starts,
          intent.energy,
        ),
        looks: cueLooksFor(draft.scene, motifSeed, index, bounds, starts),
        variation: cueVariationFor(
          draft.scene,
          index,
          draft.start,
          draft.end,
          bounds,
          starts,
          blocked,
          musicalBoundaries,
          motifSeed,
        ),
        safety: safetyFor(draft.scene, reduced, capabilities),
        rhythm: rhythmFor(theme, motifSeed, draft.scene.index, span.startBar, span.bars),
        rests: restsForCue(allRests, draft.start, draft.end),
      };
    }
    const fallbackEnd = draft.end;
    const fallbackChoice = {
      role: "intro" as const,
      mood: "pulse" as const,
      seed: motifSeed,
      cueIndex: 0,
      phraseIndex: 0,
    };
    const fallbackSafety = reduced
      ? { flash: 0, strobe: 0, white: false, motion: false }
      : {
          flash: 0.3,
          strobe: capabilities.strobe ? 0.2 : 0,
          white: false,
          motion: capabilities.movement,
        };
    return {
      ...baseFields,
      intent: {
        energy: targetEnergy,
        contrast: 0.4,
        focus: "sol",
        color: "track",
      },
      colors: [{ start: 0, end: fallbackEnd, role: "dominante" }],
      gestures: [
        {
          level: phraseLevel,
          start: draft.start,
          end: draft.end,
          kind: "tenir",
          intensity: round3(clamp01(targetEnergy * 0.8)),
        },
      ],
      looks: [
        {
          start: 0,
          end: fallbackEnd,
          phraseIndex: 0,
          look: lookNameForRole(fallbackChoice),
          solo: soloLookNameForRole(fallbackChoice),
          movement: lookByName(lookNameForRole(fallbackChoice)).movement,
        },
      ],
      variation: null,
      safety: fallbackSafety,
      rhythm: rhythmFor("repos", motifSeed, 0, 0, 1),
      rests: restsForCue(allRests, draft.start, draft.end),
    };
  });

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
    arc: arcResult.arc,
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
