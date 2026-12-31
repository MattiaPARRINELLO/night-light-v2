/**
 * Strobe DMX : événements courts, variés et lisibles.
 *
 * Le strobe n'est pas une variation de dimmer de plus : c'est une couche qui
 * décide, à certains moments seulement, que la salle claque. Six sources se
 * disputent la frame : un drop, une montée qui monte, un temps de refrain, un
 * temps explosif, un temps fort isolé et un hat. La plus forte gagne.
 *
 * Le style et la durée d'un drop changent avec la graine du morceau et l'index
 * de scène : deux drops ne claquent pas pareil. Un garde-fou de cadence impose
 * des fenêtres de repos pour que la salle ne strobe jamais en continu. Le tout
 * reste une fonction pure de la frame, sans aléa système ni état accumulé.
 */

import type { FrameState } from "../families/types";
import type { RenderSettings } from "../../types";
import { dropProfileFor, singleDropWhiteSpike, type DropProfile } from "./drop";
import { envelopeAt } from "./envelope";
import { hash01 } from "./hash";
import {
  cueRestDepth,
  cueStrobeCap,
  cueWhiteAllowed,
  rhythmHitAt,
  type RhythmHit,
} from "./patterns";
import type { RigMode } from "./rig";
import type { FixtureCategory } from "./types";
import { TUNING } from "./tuning";

/** Couleur d'un strobe : blanc pur ou teinte du morceau. */
export type StrobeColor = "blanc" | "couleur";

/** Forme du strobe. */
export type StrobeStyle = "blanc" | "couleur" | "cotes" | "coupe";

export interface StrobeState {
  /** Vrai quand la frame est dans un événement de strobe. */
  active: boolean;
  /** Intensité du strobe, 0..1. */
  intensity: number;
  /**
   * Fréquence demandée du strobe, en hertz.
   *
   * Un appareil à canal strobe matériel l'émet telle quelle par la table
   * calibrée ; un appareil sans canal matériel la projette sur la table 40 Hz
   * de `SOFTWARE_STROBE_SPEEDS` pour calculer son `gate`.
   */
  frequencyHz: number;
  style: StrobeStyle;
  color: StrobeColor;
  /** Côté visé par un strobe latéral, 0 pour toute la salle. */
  side: -1 | 0 | 1;
  /** Ouverture du shutter pour un appareil sans canal strobe, 0 ou 1. */
  gate: number;
  /** Phase de coupure : la salle doit rester noire malgré l'événement. */
  blackout: boolean;
}

const INACTIVE: StrobeState = {
  active: false,
  intensity: 0,
  frequencyHz: 0,
  style: "blanc",
  color: "blanc",
  side: 0,
  gate: 0,
  blackout: false,
};

/** Strobe applicable à la frame, ou inactif. */
export function strobeFor(
  frame: FrameState,
  settings: RenderSettings,
  mode: RigMode = "troupe",
): StrobeState {
  if (settings.reduced) return INACTIVE;
  const budget = clamp01(settings.flashes / 1.5);
  if (budget <= 0) return INACTIVE;
  // Le budget de sécurité du cue (#272) éteint le strobe quand la partition
  // l'interdit, et plafonne son intensité dans les autres cas.
  const cap = cueStrobeCap(frame);
  if (cap <= 0) return INACTIVE;
  const rhythm = rhythmHitAt(frame);

  // Le budget calme le strobe sans l'éteindre tant qu'il reste des flashs : sans
  // ce plancher, un curseur à 30 % rendait les drops totalement muets.
  const force = TUNING.strobeBudgetFloor + (1 - TUNING.strobeBudgetFloor) * budget;
  const profile = dropProfileFor(frame);
  const drop = dropStrobe(frame, force, profile);
  const groove = dropGrooveStrobe(frame, force, profile, rhythm, mode);
  const candidates: StrobeState[] = [];
  if (drop !== null) candidates.push(drop);
  if (groove !== null) candidates.push(groove);
  // Pendant un vrai drop mono, le groove tient la scène : les sources
  // ordinaires ne viennent pas semer des blancs ou des coups hors grille dans
  // les creux du groove. Hors impact réel, elles continuent de vivre.
  const dropOwnsScene =
    (frame.scene.role === "drop" || frame.scene.reason === "drop") &&
    Number.isFinite(frame.dropAge) &&
    frame.dropAge >= 0;
  if (!dropOwnsScene) {
    const build = buildStrobe(frame, force, rhythm);
    if (build !== null) candidates.push(build);
    const chorus = chorusStrobe(frame, force, rhythm);
    if (chorus !== null) candidates.push(chorus);
    const explosive = explosiveStrobe(frame, force, rhythm);
    if (explosive !== null) candidates.push(explosive);
    const pulse = pulseStrobe(frame, force, rhythm);
    if (pulse !== null) candidates.push(pulse);
    const hats = hatStrobe(frame, force, rhythm);
    if (hats !== null) candidates.push(hats);
  }

  if (candidates.length === 0) return INACTIVE;
  candidates.sort((left, right) => right.intensity - left.intensity);
  let best = candidates[0]!;

  // Dans un drop, les sources ordinaires gardent leur puissance mais prennent
  // la teinte : le blanc reste réservé à l'impact et aux rares pointes du
  // groove de drop, au lieu de laver toute la section.
  const inDrop = frame.scene.role === "drop" || frame.scene.reason === "drop";
  if (inDrop && best !== drop && best !== groove && best.style === "blanc") {
    best = { ...best, style: "couleur", color: "couleur" };
  }
  // Un cue qui interdit le blanc plein garde le rythme mais passe sur la teinte.
  if (!cueWhiteAllowed(frame) && best.style === "blanc") {
    best = { ...best, style: "couleur", color: "couleur" };
  }
  if (cap < 1) {
    const intensity = best.intensity * cap;
    best = { ...best, intensity, active: intensity > 0.02 };
  }

  // Une fenêtre de repos planifiée ou le garde-fou périodique de cadence coupe
  // les sources continues, jamais un drop ni son groove : le grand moment ne
  // doit pas tomber dans un trou de cadence. Les repos musicaux de la partition
  // seuls ne suffisent pas sur un long refrain dense, le garde-fou reste actif.
  const plannedCalm = Math.max(
    clamp01(frame.rest ?? 0),
    clamp01(frame.withdrawal ?? 0),
    cueRestDepth(frame),
  );
  const restWindow =
    plannedCalm >= TUNING.strobePlannedRestCut ||
    strobeRestWindow(frame.t, frame.seed, frame.scene.index);
  if (drop === null && groove === null && restWindow) {
    return INACTIVE;
  }

  // Avec une seule tête, un strobe « côtés » n'a aucun sens : elle claque
  // toujours, au centre, et sur la teinte plutôt qu'en blanc pour réserver le
  // blanc aux pointes d'impact.
  if (mode === "solo" && best.style === "cotes") {
    return { ...best, style: "couleur", color: "couleur", side: 0 };
  }
  return best;
}

/** Point de calibration mesuré au matériel : valeur DMX vers fréquence réelle. */
export interface StrobeCalibrationPoint {
  dmx: number;
  hz: number;
}

/**
 * Courbe du canal strobe du wash, mesurée à partir des vidéos ralenties x8.
 *
 * Le palier DMX 0 à 7 laisse l'appareil allumé fixe, le strobe démarre à 8
 * vers 2,29 Hz et sature à 255 vers 19,70 Hz. La courbe n'est ni linéaire ni
 * exponentielle simple : on interpole par morceaux entre les points mesurés.
 */
export const STROBE_CALIBRATION: readonly StrobeCalibrationPoint[] = [
  { dmx: 8, hz: 2.2933 },
  { dmx: 16, hz: 2.4238 },
  { dmx: 32, hz: 2.5863 },
  { dmx: 64, hz: 2.9820 },
  { dmx: 96, hz: 3.5174 },
  { dmx: 128, hz: 4.3003 },
  { dmx: 160, hz: 5.5602 },
  { dmx: 192, hz: 7.7998 },
  { dmx: 224, hz: 13.1095 },
  { dmx: 255, hz: 19.7046 },
];

/**
 * Courbe du canal strobe de la lyre, mesurée le 2026-12-30 à partir des
 * vidéos ralenties x8 (capture 240 i/s, lecture 30 i/s).
 *
 * Comme le wash, 0 à 9 restent allumés fixes et le strobe démarre à 10, mais
 * la plage est bien plus basse : environ 0,97 Hz à 10 puis 13,88 Hz à 255.
 */
export const LYRE_STROBE_CALIBRATION: readonly StrobeCalibrationPoint[] = [
  { dmx: 10, hz: 0.9654 },
  { dmx: 16, hz: 0.9884 },
  { dmx: 32, hz: 1.0538 },
  { dmx: 64, hz: 1.2185 },
  { dmx: 96, hz: 1.4431 },
  { dmx: 128, hz: 1.7666 },
  { dmx: 160, hz: 2.2800 },
  { dmx: 192, hz: 3.2199 },
  { dmx: 224, hz: 5.4595 },
  { dmx: 255, hz: 13.8815 },
];

/**
 * Courbe du canal strobe du scanner Dymano.
 *
 * Le manuel annonce une cadence de 0 à 13 Hz, éteinte sous DMX 8 puis continue
 * jusqu'à 255. Faute de mesure vidéo, la table interpole linéairement entre le
 * début de plage (8, environ 1 Hz) et le maximum (255, 13 Hz) : elle borne au
 * moins le canal à la plage réelle de l'appareil et se recalibre avec l'outil
 * `/strobe` si besoin.
 */
export const SCANNER_STROBE_CALIBRATION: readonly StrobeCalibrationPoint[] = [
  { dmx: 8, hz: 1.0 },
  { dmx: 255, hz: 13.0 },
];

/** Courbe applicable à un appareil selon sa catégorie. */
export function strobeCalibrationFor(
  category: FixtureCategory | undefined,
): readonly StrobeCalibrationPoint[] {
  if (category === "lyre") return LYRE_STROBE_CALIBRATION;
  if (category === "scanner") return SCANNER_STROBE_CALIBRATION;
  return STROBE_CALIBRATION;
}

/** Fréquence réellement émise pour une valeur DMX du canal strobe. */
export function strobeDmxFrequencyHz(
  dmxValue: number,
  calibration: readonly StrobeCalibrationPoint[] = STROBE_CALIBRATION,
): number {
  const first = calibration[0]!;
  const last = calibration[calibration.length - 1]!;
  if (!Number.isFinite(dmxValue) || dmxValue < first.dmx) return 0;
  if (dmxValue >= last.dmx) return last.hz;
  for (let index = 1; index < calibration.length; index += 1) {
    const lower = calibration[index - 1]!;
    const upper = calibration[index]!;
    if (dmxValue <= upper.dmx) {
      const ratio = (dmxValue - lower.dmx) / (upper.dmx - lower.dmx);
      return lower.hz + (upper.hz - lower.hz) * ratio;
    }
  }
  return last.hz;
}

/** Valeur DMX du canal strobe pour une fréquence demandée, par table mesurée. */
export function strobeChannelDmx(
  frequencyHz: number,
  calibration: readonly StrobeCalibrationPoint[] = STROBE_CALIBRATION,
): number {
  const first = calibration[0]!;
  const last = calibration[calibration.length - 1]!;
  if (!Number.isFinite(frequencyHz) || frequencyHz <= 0) return 0;
  if (frequencyHz <= first.hz) return first.dmx;
  if (frequencyHz >= last.hz) return last.dmx;
  for (let index = 1; index < calibration.length; index += 1) {
    const lower = calibration[index - 1]!;
    const upper = calibration[index]!;
    if (frequencyHz <= upper.hz) {
      const ratio = (frequencyHz - lower.hz) / (upper.hz - lower.hz);
      return Math.round(lower.dmx + (upper.dmx - lower.dmx) * ratio);
    }
  }
  return last.dmx;
}

/**
 * Durée d'un temps en secondes, robuste à un tempo absent ou à une moyenne nulle.
 *
 * La moyenne écarte les temps aberrants mais peut valoir 0 tant que le tempo
 * n'est pas établi : on retombe alors sur le dernier écart valide, puis sur la
 * valeur de repli de tuning.
 */
function beatSecOf(frame: FrameState): number {
  for (const candidate of [frame.beatGapAverage, frame.beatGap]) {
    if (candidate !== undefined && Number.isFinite(candidate) && candidate > 0) {
      return candidate;
    }
  }
  return TUNING.strobeDefaultBeatSec;
}

/**
 * Bloc de tenue du strobe : une fréquence reste fixe pendant au moins cinq
 * secondes, calée sur les phrases musicales (une phrase fait huit secondes à
 * 120 BPM). Si une phrase est plus courte que la tenue, plusieurs phrases
 * consécutives partagent la même valeur.
 */
export function strobeHoldBlock(frame: FrameState): number {
  const phraseBeats =
    frame.phraseBeats !== undefined && frame.phraseBeats > 0 ? frame.phraseBeats : 16;
  const phraseSec = phraseBeats * beatSecOf(frame);
  const phrasesPerHold = Math.max(
    1,
    Math.ceil(TUNING.strobeHoldSec / Math.max(phraseSec, 0.001)),
  );
  const rawPhrase =
    frame.phraseIndex !== undefined && Number.isFinite(frame.phraseIndex)
      ? Math.max(0, Math.floor(frame.phraseIndex))
      : Math.floor(Math.max(0, frame.beatIndex) / phraseBeats);
  return Math.floor(rawPhrase / phrasesPerHold);
}

/**
 * Fréquence tenue du strobe : tirée une fois par bloc, jamais d'une frame à
 * l'autre. Le hachage ne lit ni la scène ni le temps : un changement de scène
 * au milieu d'un bloc garde la même fréquence jusqu'à la fin de la tenue.
 */
export function heldStrobeFrequency(frame: FrameState): number {
  const block = strobeHoldBlock(frame);
  const draw = hash01(frame.seed, block + 977);
  const frequency = TUNING.strobeHoldMinHz + draw * TUNING.strobeHoldSpanHz;
  return clamp(frequency, TUNING.strobeMinHz, TUNING.strobeMaxDmxHz);
}

/** Motif d'un strobe logiciel sur la grille entière des trames DMX. */
export interface SoftwareStrobeSpeed {
  /** Durée d'un cycle en trames, diviseur entier de la cadence DMX. */
  framesPerCycle: number;
  /** Nombre de trames ouvertes en début de cycle, fixé par la table. */
  openFrames: number;
  /** Fréquence résultante, en hertz. */
  frequencyHz: number;
}

/**
 * Table explicite des vitesses du strobe logiciel sur la grille 40 Hz.
 *
 * Le rapport cyclique est fixé par la table (trames ouvertes / trames par
 * cycle) au lieu d'un flottant global : chaque vitesse garde ainsi un motif
 * net et distinct, sans aliasing entre deux trames.
 */
export const SOFTWARE_STROBE_SPEEDS: readonly SoftwareStrobeSpeed[] = [
  { framesPerCycle: 5, openFrames: 2, frequencyHz: TUNING.dmxRefreshHz / 5 },
  { framesPerCycle: 4, openFrames: 2, frequencyHz: TUNING.dmxRefreshHz / 4 },
  { framesPerCycle: 3, openFrames: 2, frequencyHz: TUNING.dmxRefreshHz / 3 },
];

/**
 * Vitesse de table la plus proche d'une fréquence demandée.
 *
 * Le choix est déterministe : à égalité entre deux vitesses, la plus lente
 * l'emporte. Renvoie `null` pour une fréquence non finie ou nulle.
 */
export function softwareStrobeSpeed(frequencyHz: number): SoftwareStrobeSpeed | null {
  if (!Number.isFinite(frequencyHz) || frequencyHz <= 0) return null;
  let best: SoftwareStrobeSpeed | null = null;
  let bestDistance = Infinity;
  for (const speed of SOFTWARE_STROBE_SPEEDS) {
    const distance = Math.abs(frequencyHz - speed.frequencyHz);
    if (distance < bestDistance) {
      best = speed;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Fréquence réellement représentable par le transport DMX.
 *
 * Le strobe logiciel est échantillonné à la cadence du transport (40 Hz). Une
 * fréquence quelconque tombe entre deux trames et bat irrégulièrement, ce qui
 * s'entend comme un aliasing : la salle claque par paquets au lieu de suivre le
 * tempo. On projette donc la demande sur la table explicite des vitesses, dont
 * chaque cycle dure un nombre entier de trames.
 */
export function quantizeSoftwareFrequency(frequencyHz: number): number {
  const speed = softwareStrobeSpeed(frequencyHz);
  return speed === null ? 0 : speed.frequencyHz;
}

/**
 * Fenêtre de repos du garde-fou de cadence, à un instant donné.
 *
 * Chaque période courte contient un trou tiré de la graine : le strobe respire
 * au lieu de rester allumé pendant toute une montée. La fonction ne lit que
 * `t`, la graine et la scène, sans mémoire entre deux appels.
 */
export function strobeRestWindow(t: number, seed: number, sceneIndex: number): boolean {
  if (!Number.isFinite(t)) return false;

  const period = TUNING.strobeRestPeriodSec;
  const block = Math.floor(t / period);
  const span = Math.max(0, period - TUNING.strobeRestSec);
  const offset = hash01(seed, sceneIndex, block + 307) * span;
  const local = t - block * period;
  return local >= offset && local < offset + TUNING.strobeRestSec;
}

/** Strobe de drop : le grand moment, celui qui doit surprendre. */
function dropStrobe(
  frame: FrameState,
  force: number,
  profile: DropProfile,
): StrobeState | null {
  if (!Number.isFinite(frame.dropAge)) return null;

  // L'heure du drop, le rang et la force entrent dans le sel : deux drops de la
  // même scène ne prennent ni le même style ni la même fréquence.
  const dropTime = Math.round(frame.t - frame.dropAge);
  const variant = hash01(
    frame.seed,
    frame.scene.index,
    dropTime * 31 + 17 + profile.rank * 101,
  );
  const rawDuration =
    (TUNING.dropStrobeMinSec + variant * TUNING.dropStrobeSecSpan) *
    (0.75 + 0.25 * profile.strength);
  // Fin d'éclat calée sur le temps fort suivant : le groove reprend sur une
  // frontière de temps au lieu de laisser un trou entre deux salves.
  const beatSec = beatSecOf(frame);
  const duration = Math.ceil(rawDuration / beatSec - 1e-6) * beatSec;
  if (frame.dropAge > duration) return null;

  const drop = clamp01(frame.drop);
  // Le drop doit vraiment exister : un impact très ancien ou nul ne déclenche
  // pas un strobe de politesse.
  if (drop <= 0.04 && frame.dropAge > 0.2) return null;

  const fade = envelopeAt(frame.dropAge, { attackSec: 0, decaySec: duration });
  const intensity =
    clamp01(
      (0.35 + 0.65 * drop) *
        (0.5 + 0.5 * fade) *
        (0.75 + 0.25 * profile.strength),
    ) * force;
  return stateOf(frame, profile.strobeStyle, intensity);
}

/**
 * Groove de drop : le strobe continue par salves pendant toute la scène.
 *
 * L'éclat initial de `dropStrobe` ne dure qu'une à deux secondes. Un drop de
 * plusieurs mesures retombait ensuite dans les sources ordinaires. Ici, chaque
 * mesure de drop choisit une figure (contretemps, seconde moitié, tous les
 * temps) et le groove tient jusqu'à la sortie de la scène.
 */
function dropGrooveStrobe(
  frame: FrameState,
  force: number,
  profile: DropProfile,
  rhythm: RhythmHit | null,
  mode: RigMode = "troupe",
): StrobeState | null {
  const inDrop = frame.scene.role === "drop" || frame.scene.reason === "drop";
  if (!inDrop) return null;
  // Le groove prend le relais dès la fin de l'éclat blanc, sans attendre la
  // durée minimale de l'éclat initial : sinon un trou noir s'ouvre entre les
  // deux et le strobe semble hésiter avant de repartir.
  const grooveStart = profile.blackoutSec + profile.whiteSec;
  if (!Number.isFinite(frame.dropAge) || frame.dropAge < grooveStart) return null;

  const beats = frame.meterBeats === 3 ? 3 : 4;
  const rawBeat =
    frame.beatInBar !== undefined && Number.isFinite(frame.beatInBar)
      ? frame.beatInBar
      : frame.beatIndex % beats;
  const beatInBar = ((Math.floor(rawBeat) % beats) + beats) % beats;
  const barIndex =
    frame.barIndex !== undefined && Number.isFinite(frame.barIndex)
      ? Math.max(0, Math.floor(frame.barIndex))
      : Math.max(0, Math.floor(frame.beatIndex / beats));
  const rankSalt = profile.rank * 131;
  const localBar = dropGrooveLocalBar(frame, beats);
  // Une respiration planifiée coupe une mesure entière, jamais un demi-temps,
  // et seulement après les premières mesures du drop. La première mesure reste
  // sans coupure pour ne pas ralentir l'impact.
  if (dropGrooveResting(frame, profile, localBar)) return null;
  // La première mesure garde la continuité du motif (silence seulement s'il
  // est entièrement silencieux) ; ensuite le motif planifié décide des pas
  // actifs. Sans partition, la figure de mesure reste une plage continue de
  // fin de mesure, jamais découpée en temps isolés.
  let active: boolean;
  if (rhythm !== null) {
    active = localBar === 0 ? rhythm.motif !== "silence" : rhythm.active;
  } else {
    const roll = hash01(frame.seed, frame.scene.index, barIndex + 701 + rankSalt);
    const bias = (profile.strength - 0.5) * 0.18;
    const figure = roll < 0.45 - bias ? 0 : roll < 0.8 - bias * 0.5 ? 1 : 2;
    active =
      figure === 2
        ? true
        : figure === 0
          ? beatInBar === 1 || beatInBar === beats - 1
          : beatInBar >= beats - 2;
  }
  if (!active) return null;

  const energy = clamp01(frame.energy);
  const strengthFloor = TUNING.dropGrooveStrengthFloor;
  const strengthScale = strengthFloor + (1 - strengthFloor) * profile.strength;
  const level = clamp01(
    TUNING.dropGrooveLevel *
      (0.72 + 0.28 * energy) *
      (0.8 + 0.2 * clamp01(frame.beat)) *
      strengthScale,
  );
  const whiteChance =
    TUNING.dropGrooveWhiteShare * (0.35 + 0.65 * profile.strength);
  // Le blanc d'un groove reste une pointe brève : au plus le dernier temps d'une
  // mesure choisie, jamais toute la mesure en blanc.
  const whiteRare =
    beatInBar === beats - 1 &&
    hash01(frame.seed, frame.scene.index, barIndex + 811 + rankSalt) < whiteChance;
  // Pointe blanche du drop mono : en seconde moitié, le dernier temps de
  // mesure claque en blanc (voir singleDropWhiteSpike dans drop.ts). Garde
  // solo stricte : en duo ou troupe, le groove garde sa part rare historique
  // et le blanc reste réservé à l'impact et aux pointes tirées par la graine.
  const whiteSpike = mode === "solo" && singleDropWhiteSpike(frame, profile);
  const white = whiteRare || whiteSpike;
  const style: StrobeStyle = white
    ? "blanc"
    : profile.strobeStyle === "coupe"
      ? "couleur"
      : profile.strobeStyle;
  return stateOf(frame, style, level * force);
}

/** Mesure locale du drop, alignée sur les frontières de mesure entières. */
function dropGrooveLocalBar(frame: FrameState, beats: number): number {
  if (!Number.isFinite(frame.dropAge)) return 0;
  const beatSec = beatSecOf(frame);
  return Math.max(0, Math.floor(frame.dropAge / Math.max(beatSec * beats, 0.001)));
}

/**
 * Décalage de la mesure de repos dans un bloc, tiré par la graine.
 *
 * Un même décalage ne se répète jamais d'un bloc au suivant : sans ce garde,
 * une graine qui tombe deux fois de suite sur la même position produirait un
 * repos à intervalle fixe, donc un cycle prévisible.
 */
function dropGrooveRestDraw(
  frame: FrameState,
  profile: DropProfile,
  period: number,
  block: number,
): number {
  let previous = -1;
  let draw = 0;
  for (let index = 0; index <= block; index += 1) {
    const salt = index * 97 + profile.rank * 131 + 953;
    draw = Math.floor(hash01(frame.seed, frame.scene.index, salt) * period);
    if (period > 1 && draw === previous) {
      const alt = Math.floor(hash01(frame.seed, frame.scene.index, salt + 17) * (period - 1));
      draw = alt >= previous ? alt + 1 : alt;
    }
    previous = draw;
  }
  return draw;
}

/**
 * Vrai si la mesure locale du drop est la mesure de repos tirée par la graine.
 *
 * Chaque bloc de `dropGrooveRestPeriodBars` mesures après les premières
 * mesures contient exactement une mesure de repos, alignée sur la frontière de
 * mesure. La fonction reste pure de la frame et de la graine.
 */
function dropGrooveResting(frame: FrameState, profile: DropProfile, localBar: number): boolean {
  const startBar = Math.max(0, Math.floor(TUNING.dropGrooveRestStartBars));
  if (localBar < startBar) return false;
  const period = Math.max(1, Math.floor(TUNING.dropGrooveRestPeriodBars));
  const offset = localBar - startBar;
  const block = Math.floor(offset / period);
  const position = offset - block * period;
  const draw = dropGrooveRestDraw(frame, profile, period, block);
  return position === draw;
}

/** Strobe de montée : il frappe par vagues, à vitesse tenue par la phrase. */
function buildStrobe(
  frame: FrameState,
  force: number,
  rhythm: RhythmHit | null,
): StrobeState | null {
  const build = clamp01(frame.build);
  const surge = clamp01(frame.surge);
  const start = Math.max(0, TUNING.buildStrobeStart - surge * TUNING.buildSurgeRelief);
  if (build < start) return null;
  if (
    frame.scene.role !== "montee" &&
    frame.scene.reason !== "build" &&
    build < 0.65 &&
    surge < 0.5
  ) {
    return null;
  }

  const progress = (build - start) / Math.max(1 - start, 0.001);
  // Le strobe de montée frappe par vagues : le motif planifié du cue décide des
  // temps, avec la même progression clairsemée puis dense sans partition.
  if (rhythm !== null ? !rhythm.active : !buildBurstActive(frame, progress)) {
    return null;
  }

  const intensity =
    clamp01(
      (TUNING.buildStrobeFloor + (1 - TUNING.buildStrobeFloor) * progress) * TUNING.buildStrobeGain,
    ) * force;
  // Le blanc, signature du strobe, reste majoritaire sur les montées.
  const style: StrobeStyle =
    hash01(frame.seed, frame.scene.index, 37) < 0.72 ? "blanc" : "couleur";
  return stateOf(frame, style, intensity);
}

/**
 * Fenêtre d'éclat d'une montée, découpée sur les temps de la mesure.
 *
 * La fonction ne lit que la position dans la mesure et l'avancement : aucune
 * mémoire entre deux images, et un même temps donne toujours le même éclat.
 */
function buildBurstActive(frame: FrameState, progress: number): boolean {
  const beats = frame.meterBeats === 3 ? 3 : 4;
  const raw =
    frame.beatInBar !== undefined && Number.isFinite(frame.beatInBar)
      ? frame.beatInBar
      : frame.beatIndex % beats;
  const beatInBar = ((Math.floor(raw) % beats) + beats) % beats;
  if (progress < TUNING.buildStrobeSparseShare) return beatInBar === beats - 1;
  if (progress < TUNING.buildStrobeDenseShare) return beatInBar >= Math.floor(beats / 2);
  return true;
}

/** Strobe de refrain : quelques temps claquent, pas tous, sinon c'est un métronome. */
function chorusStrobe(
  frame: FrameState,
  force: number,
  rhythm: RhythmHit | null,
): StrobeState | null {
  const chorus = clamp01(frame.chorus ?? 0);
  if (chorus < 0.3 || frame.beat < 0.6) return null;

  const chance = hash01(frame.seed, frame.scene.index, Math.floor(frame.beatIndex / 2));
  if (rhythm !== null) {
    if (!rhythm.active) return null;
  } else if (chance > TUNING.chorusStrobeChance) {
    return null;
  }

  const intensity = clamp01((0.3 + 0.55 * chorus) * frame.beat) * force;
  const style: StrobeStyle = chance < 0.22 ? "blanc" : "couleur";
  return stateOf(frame, style, intensity);
}

/** Strobe explosif : un coup de temps en temps dans les passages chauds. */
function explosiveStrobe(
  frame: FrameState,
  force: number,
  rhythm: RhythmHit | null,
): StrobeState | null {
  const chaud =
    frame.scene.mood === "explosif" ||
    frame.scene.role === "drop" ||
    frame.scene.role === "refrain";
  if (!chaud || frame.beat < 0.7) return null;

  const slot = Math.floor(frame.beatIndex / 4);
  const chance = hash01(frame.seed, frame.scene.index, slot + 73);
  if (rhythm !== null) {
    if (!rhythm.active) return null;
  } else if (chance > TUNING.explosiveStrobeChance) {
    return null;
  }

  const intensity = clamp01(frame.beat * 0.55 + frame.energy * 0.2) * force;
  const style: StrobeStyle = chance < 0.12 ? "cotes" : "blanc";
  return stateOf(frame, style, intensity);
}

/**
 * Pouls de strobe sur un temps fort isolé.
 *
 * C'est la présence de base : un morceau ordinaire doit claquer de temps en
 * temps, pas seulement pendant un drop. La fenêtre d'âge évite de relancer un
 * pouls sur une frame où le temps fort est déjà loin.
 */
function pulseStrobe(
  frame: FrameState,
  force: number,
  rhythm: RhythmHit | null,
): StrobeState | null {
  if (!Number.isFinite(frame.beatAge) || frame.beatAge > TUNING.beatPulseWindowSec) return null;
  if (clamp01(frame.beat) < 0.5) return null;
  if (
    frame.scene.mood === "calme" ||
    frame.scene.role === "intro" ||
    frame.scene.role === "finale"
  ) {
    return null;
  }

  const chance = hash01(frame.seed, frame.scene.index, frame.beatIndex + 401);
  if (rhythm !== null) {
    if (!rhythm.active) return null;
  } else if (chance > TUNING.beatPulseChance) {
    return null;
  }

  const intensity = clamp01(clamp01(frame.beat) * TUNING.beatPulseGain) * force;
  const style: StrobeStyle = chance < TUNING.beatPulseChance * 0.5 ? "couleur" : "blanc";
  return stateOf(frame, style, intensity);
}

/**
 * Strobe de hats : un éclat sec quand les aigus frappent.
 *
 * Les hats ne font pas un drop, mais ils donnent le grain du morceau. Quand la
 * frame fournit l'enveloppe du transitoire, elle est prioritaire sur l'ancien
 * seuil de bande : une attaque réelle est plus précise qu'un niveau moyen. Le
 * seuil garde les hats rares, et la graine décide lesquels claquent pour ne pas
 * transformer la charleston en métronome.
 */
function hatStrobe(
  frame: FrameState,
  force: number,
  rhythm: RhythmHit | null,
): StrobeState | null {
  const hat = frame.hat;
  const hasEnvelope = hat !== undefined && Number.isFinite(hat);
  const level = hasEnvelope ? clamp01(hat) : clamp01(frame.high);
  const threshold = hasEnvelope ? TUNING.hatStrobeEnvelope : TUNING.hatStrobeHigh;
  if (level < threshold) return null;
  const hatAge = frame.hatAge;
  if (
    hasEnvelope &&
    hatAge !== undefined &&
    (!Number.isFinite(hatAge) || hatAge > TUNING.hatStrobeWindowSec)
  ) {
    return null;
  }

  const slot = frame.beatIndex * 2 + (clamp01(frame.beatPhase) >= 0.5 ? 1 : 0);
  const chance = hash01(frame.seed, frame.scene.index, slot + 211);
  if (rhythm !== null) {
    if (!rhythm.active) return null;
  } else if (chance > TUNING.hatStrobeChance) {
    return null;
  }

  const strength = (level - threshold) / Math.max(1 - threshold, 0.001);
  const intensity = clamp01(TUNING.hatStrobeGain * strength + 0.15 * level) * force;
  const style: StrobeStyle = chance < TUNING.hatStrobeChance * 0.4 ? "couleur" : "blanc";
  return stateOf(frame, style, intensity);
}

/**
 * État d'un strobe. La vitesse ne dépend plus de la source qui gagne : une
 * même valeur tenue par bloc s'applique à toutes les salves, pour ne jamais
 * voir la fréquence bouger d'une frame à l'autre.
 */
function stateOf(frame: FrameState, style: StrobeStyle, intensity: number): StrobeState {
  const frequency = heldStrobeFrequency(frame);
  const blackout = style === "coupe" && frame.dropAge < 0.18;
  const side: -1 | 0 | 1 = style === "cotes" ? strobeSide(frame) : 0;
  return {
    active: intensity > 0.02,
    intensity,
    frequencyHz: frequency,
    style,
    color: style === "blanc" || style === "coupe" ? "blanc" : "couleur",
    side,
    gate: blackout ? 0 : strobeGate(frame.t, frequency),
    blackout,
  };
}

/**
 * Côté d'un strobe latéral, calé sur la mesure plutôt que sur l'horloge.
 *
 * Le côté reste tenu pendant une ou plusieurs mesures complètes, à n'importe
 * quel tempo, et ne bascule que sur une frontière de mesure (donc de temps).
 */
function strobeSide(frame: FrameState): -1 | 1 {
  const beats = frame.meterBeats === 3 ? 3 : 4;
  const rawBeat = Number.isFinite(frame.beatIndex) ? Math.max(0, frame.beatIndex) : 0;
  const barIndex =
    frame.barIndex !== undefined && Number.isFinite(frame.barIndex)
      ? Math.max(0, Math.floor(frame.barIndex))
      : Math.max(0, Math.floor(rawBeat / beats));
  const bars = Math.max(1, Math.floor(TUNING.strobeSideSwitchBars));
  return Math.floor(barIndex / bars) % 2 === 0 ? -1 : 1;
}

/**
 * Shutter ouvert ou fermé à l'instant `t`, sur la grille du transport DMX.
 *
 * L'instant est arrondi au tick DMX de 25 ms le plus proche avant de calculer
 * la phase : la lueur ne dépend plus des quelques millisecondes de gigue entre
 * deux images du navigateur, ni d'une évaluation à 20 Hz qui tomberait entre
 * deux instants de la grille. Sous 40 Hz, le motif reste ainsi un sous-multiple
 * stable de la grille entière au lieu de sauter d'un état à l'autre.
 */
export function strobeGate(t: number, frequencyHz: number): number {
  const speed = softwareStrobeSpeed(frequencyHz);
  if (!Number.isFinite(t) || speed === null) return 0;
  // L'index entier de trame (arrondi au tick DMX le plus proche pour absorber la
  // gigue) évite le modulo flottant : deux instants de la même trame donnent
  // toujours le même shutter, sans dérive d'arrondi.
  const frameIndex = Math.round(t * TUNING.dmxRefreshHz);
  const phase =
    ((frameIndex % speed.framesPerCycle) + speed.framesPerCycle) % speed.framesPerCycle;
  return phase < speed.openFrames ? 1 : 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
