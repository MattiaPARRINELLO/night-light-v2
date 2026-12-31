/**
 * Chorégraphie de la roue de gobos des scanners à miroir (Dymano Scan LED).
 *
 * Le manuel range la roue en bandes de 8 valeurs DMX : ouvert sous 8, sept
 * gobos fixes de 8 à 63, les mêmes gobos en shake de 64 à 119 (la vitesse
 * augmente dans chaque bande), ouvert de 120 à 127, puis rotation avant et
 * arrière. Le directeur choisit une bande selon la section musicale ; ce
 * module garde la lecture et l'écriture pures pour être testable sans
 * matériel.
 */

import type { FrameState } from "../families/types";
import { hash01 } from "./hash";
import { TUNING } from "./tuning";

const GOBO_FIXED_START = 8;
const GOBO_SHAKE_START = 64;
const GOBO_OPEN_START = 120;
const GOBO_ROTATE_FORWARD_START = 128;
const GOBO_ROTATE_BACKWARD_START = 192;
const GOBO_STEP = 8;
const GOBO_COUNT = 7;
const GOBO_SHIFT_RIGHT = 3;

/** Motif de gobo lu dans une valeur DMX de la roue, ou `null` si ouverte. */
export function scannerGoboPattern(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  const dmx = clampByte(value);
  if (dmx < GOBO_FIXED_START) return null;
  if (dmx < GOBO_SHAKE_START) return Math.floor((dmx - GOBO_FIXED_START) / GOBO_STEP);
  if (dmx < GOBO_OPEN_START) return Math.floor((dmx - GOBO_SHAKE_START) / GOBO_STEP);
  if (dmx < GOBO_ROTATE_FORWARD_START) return null;
  // Rotation : la position angulaire instantanée de la roue n'est pas connue
  // de l'univers, un motif stable suffit à lire la découpe.
  return 0;
}

export interface ScannerGoboOptions {
  /** Force la roue ouverte (veilleuse, geste de transition). */
  open?: boolean;
  /** Côté de la salle : -1 gauche, 0 centre, 1 droite. */
  side?: -1 | 0 | 1;
}

/**
 * Valeur DMX du canal gobo d'un scanner pour la frame courante.
 *
 * La roue reste ouverte dans le calme, en mode réduit et en veilleuse. En
 * régime normal elle tient un gobo fixe par phrase, complémentaire entre la
 * gauche et la droite ; une montée fait tourner la roue dans un sens puis dans
 * l'autre, et un impact la secoue.
 */
export function scannerGoboDmx(frame: FrameState, options: ScannerGoboOptions = {}): number {
  if (options.open === true || frame.reduced === true) return GOBO_FIXED_START - GOBO_STEP;
  const energy = clamp01(frame.energy);
  if (energy < TUNING.scannerGoboMinEnergy) return 0;

  const side = options.side ?? 0;
  const index = scannerGoboIndex(frame, side);
  const drop = clamp01(frame.drop);
  if (drop >= TUNING.scannerGoboDropShakeStart) {
    const speed = Math.min(
      GOBO_STEP - 1,
      Math.floor(clamp01(Math.max(drop, energy * 0.5)) * GOBO_STEP),
    );
    return GOBO_SHAKE_START + index * GOBO_STEP + speed;
  }

  const build = clamp01(frame.build);
  if (build >= TUNING.scannerGoboBuildStart) {
    const span = TUNING.scannerGoboRotationSteps;
    const speed = Math.min(span - 1, Math.floor(build * span));
    return side === 1
      ? GOBO_ROTATE_BACKWARD_START + speed
      : GOBO_ROTATE_FORWARD_START + speed;
  }

  // Milieu de la bande du gobo : une valeur stable tant que la phrase dure.
  return GOBO_FIXED_START + index * GOBO_STEP + GOBO_STEP / 2;
}

function scannerGoboIndex(frame: FrameState, side: -1 | 0 | 1): number {
  const rawPhrase =
    frame.phraseIndex !== undefined && Number.isFinite(frame.phraseIndex)
      ? frame.phraseIndex
      : (Number.isFinite(frame.beatIndex) ? frame.beatIndex : 0) / TUNING.lookPhraseBeats;
  const phrase = Math.max(0, Math.floor(rawPhrase));
  const base = Math.floor(hash01(frame.seed, phrase, 0x5ca4) * GOBO_COUNT) % GOBO_COUNT;
  const shift = side === 1 ? GOBO_SHIFT_RIGHT : 0;
  return (base + shift) % GOBO_COUNT;
}

function clampByte(value: number): number {
  return Math.min(255, Math.max(0, Math.round(value)));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
