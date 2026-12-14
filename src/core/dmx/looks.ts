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
    movement: "croisement",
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
];

/** Noms des looks solo, utile aux tests et aux outils. */
export const SOLO_LOOK_NAMES: readonly SoloLookName[] = SOLO_LOOKS.map((look) => look.name);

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
  let index = rawLookIndex(seed, sceneIndex, 0, count);

  for (let current = 1; current <= phrase; current += 1) {
    const raw = rawLookIndex(seed, sceneIndex, current, count);
    index = raw === index ? (raw + 1) % count : raw;
  }

  return index;
}

/** Tirage brut d'une phrase, avant correction de répétition. */
function rawLookIndex(seed: number, sceneIndex: number, phrase: number, count: number): number {
  const raw = Math.floor(hash01(seed, sceneIndex, phrase + 601) * count);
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
