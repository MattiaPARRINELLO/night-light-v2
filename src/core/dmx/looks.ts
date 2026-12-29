/**
 * Looks DMX tenus.
 *
 * Le directeur savait déjà choisir une figure de mouvement et un effet
 * d'ambiance, mais chacun dérivait de son côté. Un look réunit les deux sous un
 * même nom : la salle joue une intention lisible pendant une phrase entière,
 * puis change. Le vocabulaire reste fini, pour qu'on reconnaisse un look au lieu
 * de subir une variation continue.
 *
 * Le choix est une fonction pure de la graine, de la scène et du numéro de
 * phrase. Aucun état n'est conservé entre deux images : la séquence est
 * recalculée depuis le début, ce qui garantit qu'une même frame redonne le même
 * look, même après un saut de lecture.
 */

import type { FrameState } from "../families/types";
import type { Mood, SceneRole } from "../show";
import type { AmbientPattern, SoloAmbientPattern } from "./ambient";
import { hash01 } from "./hash";
import type { MovementKind } from "./movements";
import { TUNING } from "./tuning";

/** Nom d'un look. */
export type LookName =
  | "nappe"
  | "roue"
  | "chenillard"
  | "respiration"
  | "poursuite"
  | "coupe"
  | "mono";

/**
 * Politique de couleur d'un look, pour les salles à plusieurs appareils.
 *
 * `palette` pose la teinte d'accent de l'écran sur un côté, `opposition` sur le
 * côté opposé, et `roue` reste mono-teinte. Le côté change à chaque phrase, donc
 * l'accent ne tient jamais un demi-salon en permanence. Une salle à un seul
 * appareil ignore cette politique : elle n'a qu'une teinte.
 */
export type LookColorPolicy = "palette" | "roue" | "opposition";

/**
 * Biais de contraste d'un look.
 *
 * Ces valeurs ne remplacent pas les modules existants : elles pondèrent ce
 * qu'ils produisent déjà. Un look plus sombre creuse davantage l'espace négatif,
 * un look solo éteint plus souvent les sources secondaires.
 */
export interface LookContrast {
  /** Multiplicateur du creux d'espace négatif : 1 = normal, 0 = aucun. */
  negative: number;
  /** Biais de solo : au-dessus de `TUNING.soloBiasForce`, le solo est imposé. */
  solo: number;
  /** Multiplicateur du blanc d'accent : 1 = normal, 0 = aucun. */
  accentWhite: number;
}

/** Un look complet, partagé par l'ambiance et le mouvement. */
export interface Look {
  name: LookName;
  /** Effet appliqué aux appareils d'ambiance. */
  ambient: AmbientPattern;
  /** Figure appliquée aux têtes mobiles. */
  movement: MovementKind;
  /** Où se pose la teinte d'accent, hors salle à un seul appareil. */
  color: LookColorPolicy;
  contrast: LookContrast;
}

/** Ensemble fini des looks, dans l'ordre de tirage. */
export const LOOKS: readonly Look[] = [
  {
    name: "nappe",
    ambient: "palette",
    movement: "balayage",
    color: "palette",
    contrast: { negative: 1.1, solo: 0.7, accentWhite: 0.85 },
  },
  {
    name: "roue",
    ambient: "roule",
    movement: "cercle",
    color: "roue",
    contrast: { negative: 0.85, solo: 0.5, accentWhite: 1 },
  },
  {
    name: "chenillard",
    ambient: "chenillard",
    movement: "vague",
    color: "opposition",
    contrast: { negative: 1.15, solo: 0.35, accentWhite: 1.1 },
  },
  {
    name: "respiration",
    ambient: "respiration",
    movement: "plafond",
    color: "palette",
    contrast: { negative: 1.35, solo: 1.2, accentWhite: 0.75 },
  },
  {
    name: "poursuite",
    ambient: "roule",
    movement: "vague",
    color: "roue",
    contrast: { negative: 0.9, solo: 0.45, accentWhite: 1.2 },
  },
  {
    name: "coupe",
    ambient: "palette",
    movement: "croisement",
    color: "opposition",
    contrast: { negative: 1.7, solo: 0.2, accentWhite: 1.4 },
  },
  {
    name: "mono",
    ambient: "respiration",
    movement: "balayage",
    color: "palette",
    contrast: { negative: 1.5, solo: 2.2, accentWhite: 0.6 },
  },
];

/** Noms des looks, utile aux tests et aux outils. */
export const LOOK_NAMES: readonly LookName[] = LOOKS.map((look) => look.name);

/** Nom d'un look solo, quand la salle n'a qu'un seul appareil. */
export type SoloLookName = SoloAmbientPattern;

/** Un look solo : seulement un effet temporel, sans motif multi-appareils. */
export interface SoloLook {
  name: SoloLookName;
}

/** Ensemble fini des looks solo, dans l'ordre de tirage. */
export const SOLO_LOOKS: readonly SoloLook[] = [
  { name: "pose" },
  { name: "pouls" },
  { name: "bascule" },
  { name: "derive" },
  { name: "respiration" },
  { name: "eclat" },
  { name: "onde" },
];

/** Noms des looks solo, utile aux tests et aux outils. */
export const SOLO_LOOK_NAMES: readonly SoloLookName[] = SOLO_LOOKS.map((look) => look.name);

/**
 * Lookbooks par rôle de scène (#271).
 *
 * Un cue de refrain ou de drop ne tire jamais un look de repos : la liste d'un
 * rôle ne contient que des looks qui portent son intention. Le tirage reste
 * déterministe et éviter deux looks identiques de suite dans la même liste.
 */
export const ROLE_LOOKBOOKS: Record<SceneRole, readonly LookName[]> = {
  intro: ["nappe", "respiration", "mono"],
  couplet: ["nappe", "roue", "chenillard", "poursuite"],
  montee: ["roue", "poursuite", "chenillard"],
  refrain: ["coupe", "chenillard", "poursuite", "roue"],
  drop: ["coupe", "roue", "chenillard"],
  finale: ["respiration", "mono", "nappe"],
};

/** Lookbooks solo par rôle, même logique que les looks multi-appareils. */
export const SOLO_LOOKBOOKS: Record<SceneRole, readonly SoloLookName[]> = {
  intro: ["respiration", "derive", "pose"],
  couplet: ["pose", "derive", "pouls", "onde"],
  montee: ["pouls", "derive", "eclat"],
  refrain: ["bascule", "pouls", "onde"],
  drop: ["bascule", "pouls", "eclat"],
  finale: ["respiration", "pose", "onde"],
};

/** Lookbook de repos : un couplet calme ou sombre pose la salle au lieu de la pousser. */
export const CALM_LOOKBOOK: readonly LookName[] = ["nappe", "respiration", "mono"];

/** Lookbook solo de repos, aligné sur les looks multi-appareils. */
export const CALM_SOLO_LOOKBOOK: readonly SoloLookName[] = ["respiration", "derive", "pose"];

function calmMood(mood: Mood | undefined): boolean {
  return mood === "calme" || mood === "sombre";
}

/** Lookbook multi-appareils d'un rôle, adouci pour un couplet calme ou sombre. */
export function lookbookForRole(
  role: SceneRole,
  mood?: Mood,
): readonly LookName[] {
  if (role === "couplet" && calmMood(mood)) return CALM_LOOKBOOK;
  return ROLE_LOOKBOOKS[role];
}

/** Lookbook solo d'un rôle, adouci pour un couplet calme ou sombre. */
export function soloLookbookForRole(
  role: SceneRole,
  mood?: Mood,
): readonly SoloLookName[] {
  if (role === "couplet" && calmMood(mood)) return CALM_SOLO_LOOKBOOK;
  return SOLO_LOOKBOOKS[role];
}

/** Entrée d'un tirage de look par rôle et par cue. */
export interface RoleLookInput {
  role: SceneRole;
  mood?: Mood;
  seed: number;
  /** Index du cue dans la partition : deux cues ne se répètent pas au hasard. */
  cueIndex: number;
  /** Rang de la phrase dans le cue, 0 à la première. */
  phraseIndex: number;
}

/** Nom du look multi-appareils d'une phrase de cue, choisi dans le lookbook du rôle. */
export function lookNameForRole(input: RoleLookInput): LookName {
  const book = lookbookForRole(input.role, input.mood);
  const index = sequenceIndexAt(input.seed, input.cueIndex, input.phraseIndex, book.length, 701);
  return book[index]!;
}

/** Nom du look solo d'une phrase de cue, choisi dans le lookbook solo du rôle. */
export function soloLookNameForRole(input: RoleLookInput): SoloLookName {
  const book = soloLookbookForRole(input.role, input.mood);
  const index = sequenceIndexAt(input.seed, input.cueIndex, input.phraseIndex, book.length, 709);
  return book[index]!;
}

/** Look multi-appareils correspondant à un nom, ou le premier look du vocabulaire. */
export function lookByName(name: LookName): Look {
  return LOOKS.find((look) => look.name === name) ?? LOOKS[0]!;
}

/** Look solo correspondant à un nom, ou le premier look du vocabulaire. */
export function soloLookByName(name: SoloLookName): SoloLook {
  return SOLO_LOOKS.find((look) => look.name === name) ?? SOLO_LOOKS[0]!;
}

/**
 * Étape d'un cue : un look et un mouvement tenus sur une portion de phrase.
 *
 * La partition en calcule la séquence ; le directeur relit l'étape courante
 * plutôt que de retirer un look au hachage.
 */
export interface CueLookStep {
  start: number;
  end: number;
  /** Index de phrase global du morceau, pour l'alternance des côtés. */
  phraseIndex: number;
  look: LookName;
  solo: SoloLookName;
  movement: MovementKind;
}

/** Cue minimal lisible par `lookAtCue` et `soloLookAtCue`. */
export interface CueLooks {
  start: number;
  end: number;
  looks: readonly CueLookStep[];
}

/**
 * Look, fondu et figure d'un cue à l'instant `t`.
 *
 * La première étape du cue n'a rien à fondre : elle s'installe avec le fondu
 * de scène. Les suivantes se fondent depuis l'étape précédente sur la même
 * durée de transition que le tirage par phrase.
 */
export function lookAtCue(
  cue: CueLooks,
  t: number,
  beatPeriodSec: number = TUNING.movementDefaultBeatSec,
): LookState {
  const steps = cue.looks;
  if (steps.length === 0) throw new Error("cue sans looks");
  const position = cuePosition(steps, t, beatPeriodSec);
  const currentStep = steps[position.index]!;
  const previousStep = position.index > 0 ? steps[position.index - 1]! : currentStep;
  return {
    previous: lookForStep(previousStep),
    current: lookForStep(currentStep),
    mix: position.mix,
    phraseIndex: Math.max(0, Math.floor(finiteOr(currentStep.phraseIndex, 0))),
    beatInPhrase: position.mix * TUNING.lookTransitionBeats,
    phraseBeats: TUNING.lookPhraseBeats,
  };
}

/** État solo d'un cue à l'instant `t`, avec le même fondu que le multi-appareils. */
export function soloLookAtCue(
  cue: CueLooks,
  t: number,
  beatPeriodSec: number = TUNING.movementDefaultBeatSec,
): SoloLookState {
  const steps = cue.looks;
  if (steps.length === 0) throw new Error("cue sans looks");
  const position = cuePosition(steps, t, beatPeriodSec);
  const currentStep = steps[position.index]!;
  const previousStep = position.index > 0 ? steps[position.index - 1]! : currentStep;
  return {
    previous: soloLookByName(previousStep.solo),
    current: soloLookByName(currentStep.solo),
    mix: position.mix,
    phraseIndex: Math.max(0, Math.floor(finiteOr(currentStep.phraseIndex, 0))),
    beatInPhrase: position.mix * TUNING.lookTransitionBeats,
    phraseBeats: TUNING.lookPhraseBeats,
  };
}

function lookForStep(step: CueLookStep): Look {
  const base = lookByName(step.look);
  if (base.movement === step.movement) return base;
  // La figure portée par l'étape reste explicite : une partition générée la
  // déduit du look (cohérence), mais un cue manuel ou un outil peut imposer une
  // figure différente pour chorégraphier un plan précis.
  return { ...base, movement: step.movement };
}

function cuePosition(
  steps: readonly CueLookStep[],
  t: number,
  beatPeriodSec: number,
): { index: number; mix: number } {
  const time = Number.isFinite(t) ? t : 0;
  let index = 0;
  for (let candidate = 1; candidate < steps.length; candidate += 1) {
    if (steps[candidate]!.start <= time) index = candidate;
    else break;
  }
  if (index === 0) return { index, mix: 1 };
  const beat = positiveSec(beatPeriodSec) ? beatPeriodSec : TUNING.movementDefaultBeatSec;
  const transitionSec = Math.max(1e-6, TUNING.lookTransitionBeats * beat);
  const elapsed = time - steps[index]!.start;
  return { index, mix: clamp01(elapsed / transitionSec) };
}

function positiveSec(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/** État d'un look solo à un instant donné, avec son fondu d'entrée. */
export interface SoloLookState {
  previous: SoloLook;
  current: SoloLook;
  mix: number;
  phraseIndex: number;
  beatInPhrase: number;
  phraseBeats: number;
}

/**
 * Entrée du sélecteur.
 *
 * `phraseIndex`, `beatInPhrase` et `phraseBeats` viennent de la grille musicale.
 * Quand l'analyse ne les fournit pas, le sélecteur retombe sur des phrases de
 * seize temps, pour ne jamais dépendre d'une valeur absente.
 */
export interface LookInput {
  seed: number;
  sceneIndex: number;
  beatIndex?: number;
  phraseIndex?: number;
  beatInPhrase?: number;
  phraseBeats?: number;
}

/** État d'un look à un instant donné, avec son fondu d'entrée. */
export interface LookState {
  /** Look de la phrase précédente, ou le look courant à la première phrase. */
  previous: Look;
  /** Look de la phrase courante. */
  current: Look;
  /** 0 au début de la phrase, 1 une fois le fondu terminé. */
  mix: number;
  phraseIndex: number;
  beatInPhrase: number;
  phraseBeats: number;
}

/**
 * Index du look d'une phrase.
 *
 * La séquence est reconstruite phrase par phrase depuis zéro. C'est le seul
 * moyen de garantir l'interdiction de deux looks identiques de suite sans
 * conserver d'état : comparer seulement le tirage brut de la phrase précédente
 * laisserait passer les cas où ce tirage avait déjà été décalé.
 */
export function lookIndexAt(seed: number, sceneIndex: number, phraseIndex: number): number {
  return drawIndexAt(seed, sceneIndex, phraseIndex, LOOKS.length);
}

/** Look d'une phrase, sans fondu. */
export function lookForPhrase(seed: number, sceneIndex: number, phraseIndex: number): Look {
  return LOOKS[lookIndexAt(seed, sceneIndex, phraseIndex)]!;
}

/** Index du look solo d'une phrase, avec la même règle de tirage que les looks. */
export function soloLookIndexAt(seed: number, sceneIndex: number, phraseIndex: number): number {
  return drawIndexAt(seed, sceneIndex, phraseIndex, SOLO_LOOKS.length);
}

/** Look solo d'une phrase, sans fondu. */
export function soloLookForPhrase(
  seed: number,
  sceneIndex: number,
  phraseIndex: number,
): SoloLook {
  return SOLO_LOOKS[soloLookIndexAt(seed, sceneIndex, phraseIndex)]!;
}

/**
 * Look et fondu de la frame.
 *
 * Le fondu dure `TUNING.lookTransitionBeats` temps depuis le début de la phrase,
 * et se calcule uniquement depuis `beatInPhrase`. À la première phrase, le look
 * précédent est le look courant : il n'y a rien à fondre depuis.
 */
export function lookAt(input: LookInput): LookState {
  const position = phrasePosition(input);
  const current = lookForPhrase(input.seed, input.sceneIndex, position.index);
  const previous =
    position.index > 0
      ? lookForPhrase(input.seed, input.sceneIndex, position.index - 1)
      : current;
  const mix =
    position.index > 0
      ? clamp01(position.beatInPhrase / TUNING.lookTransitionBeats)
      : 1;

  return {
    previous,
    current,
    mix,
    phraseIndex: position.index,
    beatInPhrase: position.beatInPhrase,
    phraseBeats: position.beats,
  };
}

/** Raccourci pour le directeur, qui dispose déjà d'une frame complète. */
export function lookAtFrame(frame: FrameState): LookState {
  return lookAt({
    seed: frame.seed,
    sceneIndex: frame.scene.index,
    beatIndex: frame.beatIndex,
    phraseIndex: frame.phraseIndex,
    beatInPhrase: frame.beatInPhrase,
    phraseBeats: frame.phraseBeats,
  });
}

/**
 * Look solo et fondu de la frame.
 *
 * Même grille de phrase et même fondu d'entrée que les looks multi-appareils,
 * mais tirage dans le vocabulaire solo.
 */
export function soloLookAt(input: LookInput): SoloLookState {
  const position = phrasePosition(input);
  const current = soloLookForPhrase(input.seed, input.sceneIndex, position.index);
  const previous =
    position.index > 0
      ? soloLookForPhrase(input.seed, input.sceneIndex, position.index - 1)
      : current;
  const mix =
    position.index > 0
      ? clamp01(position.beatInPhrase / TUNING.lookTransitionBeats)
      : 1;

  return {
    previous,
    current,
    mix,
    phraseIndex: position.index,
    beatInPhrase: position.beatInPhrase,
    phraseBeats: position.beats,
  };
}

/** Raccourci solo pour le directeur, qui dispose déjà d'une frame complète. */
export function soloLookAtFrame(frame: FrameState): SoloLookState {
  return soloLookAt({
    seed: frame.seed,
    sceneIndex: frame.scene.index,
    beatIndex: frame.beatIndex,
    phraseIndex: frame.phraseIndex,
    beatInPhrase: frame.beatInPhrase,
    phraseBeats: frame.phraseBeats,
  });
}

/** Interpole les biais de contraste pendant le fondu. */
export function blendContrast(
  previous: LookContrast,
  current: LookContrast,
  mix: number,
): LookContrast {
  const t = clamp01(mix);
  return {
    negative: lerp(previous.negative, current.negative, t),
    solo: lerp(previous.solo, current.solo, t),
    accentWhite: lerp(previous.accentWhite, current.accentWhite, t),
  };
}

/** Position dans la phrase, avec le repli de seize temps. */
function phrasePosition(input: LookInput): {
  index: number;
  beatInPhrase: number;
  beats: number;
} {
  const beats =
    positive(input.phraseBeats) ? input.phraseBeats! : TUNING.lookPhraseBeats;
  const beatIndex = finiteOr(input.beatIndex, 0);
  const beatInPhrase = finiteOr(input.beatInPhrase, modulo(beatIndex, beats));
  const index = Math.max(
    0,
    Math.floor(finiteOr(input.phraseIndex, Math.floor(beatIndex / beats))),
  );

  return {
    index,
    beatInPhrase: Math.min(beats, Math.max(0, beatInPhrase)),
    beats,
  };
}

/**
 * Index tiré d'une phrase dans un vocabulaire de taille donnée.
 *
 * La séquence est reconstruite depuis zéro pour interdire deux tirages
 * identiques de suite sans conserver d'état entre deux frames.
 */
function drawIndexAt(
  seed: number,
  sceneIndex: number,
  phraseIndex: number,
  count: number,
): number {
  const phrase = Math.max(0, Math.floor(finiteOr(phraseIndex, 0)));
  let previous = -1;
  let before = -1;
  for (let current = 0; current <= phrase; current += 1) {
    const raw = rawLookIndex(seed, sceneIndex, current, count);
    const index = avoidRecent(raw, previous, before, count);
    before = previous;
    previous = index;
  }

  return Math.max(0, previous);
}

/** Tirage brut d'une phrase, avant correction de répétition. */
function rawLookIndex(seed: number, sceneIndex: number, phrase: number, count: number): number {
  const raw = Math.floor(hash01(seed, sceneIndex, phrase + 601) * count);
  return ((raw % count) + count) % count;
}

/**
 * Index tiré dans un lookbook par rôle, sans deux répétitions de suite.
 *
 * La séquence est reconstruite depuis la première phrase du cue avec le même
 * salt que les autres tirages : une même entrée redonne toujours le même index.
 */
function sequenceIndexAt(
  seed: number,
  cueIndex: number,
  phraseIndex: number,
  count: number,
  salt: number,
): number {
  const phrase = Math.max(0, Math.floor(finiteOr(phraseIndex, 0)));
  let previous = -1;
  let before = -1;
  for (let current = 0; current <= phrase; current += 1) {
    const raw = rawSequenceIndex(seed, cueIndex, current, count, salt);
    const index = avoidRecent(raw, previous, before, count);
    before = previous;
    previous = index;
  }
  return Math.max(0, previous);
}

/**
 * Écarte un tirage de la répétition immédiate et, dès trois choix possibles,
 * de l'alternance A-B-A-B : deux phrases voisines ne suffisent plus à faire
 * tourner la salle en boucle courte.
 */
function avoidRecent(raw: number, previous: number, before: number, count: number): number {
  let index = raw;
  if (index === previous) index = (index + 1) % count;
  if (count >= 3 && index === before) {
    index = (index + 1) % count;
    if (index === previous) index = (index + 1) % count;
  }
  return index;
}

function rawSequenceIndex(
  seed: number,
  cueIndex: number,
  phrase: number,
  count: number,
  salt: number,
): number {
  const raw = Math.floor(hash01(seed, cueIndex, phrase + salt) * count);
  return ((raw % count) + count) % count;
}

function positive(value: number | undefined): boolean {
  return value !== undefined && Number.isFinite(value) && value > 0;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function modulo(value: number, divisor: number): number {
  const remainder = value % divisor;
  return remainder < 0 ? remainder + divisor : remainder;
}

function lerp(from: number, to: number, mix: number): number {
  return from + (to - from) * mix;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
