/**
 * Morceau synthétique des goldens visuels.
 *
 * Les goldens ne doivent dépendre ni de l'audio, ni de librosa, ni du système :
 * une analyse écrite à la main garde les mêmes courbes sur toutes les machines.
 * Le morceau couvre quatre situations du plan (calme, montée, impact, intense)
 * et se rend en 320×180, taille qui garde les références sous quelques dizaines
 * de kilo-octets.
 *
 * Les seuils sont ici, pas dans le test, pour que la mise à jour et la
 * vérification utilisent exactement les mêmes valeurs.
 */

import type { Analysis, Point } from "../../src/types";

export const GOLDEN_WIDTH = 320;
export const GOLDEN_HEIGHT = 180;
export const GOLDEN_FPS = 10;

/** Un pixel compte comme différent au-delà de cet écart de canal (0-255). */
export const GOLDEN_CHANNEL_DELTA = 3;

/** Part maximale de pixels différents tolérée, soit 2 %. */
export const GOLDEN_MAX_MISMATCH = 0.02;

const BPM = 120;
const BEAT = 60 / BPM;
const DURATION = 40;
const SAMPLE_RATE = 10;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function bounce(time: number): number {
  return 0.5 + 0.5 * Math.sin(time * Math.PI * 2 * (BPM / 60));
}

/** Courbe échantillonnée à 10 Hz, valeurs arrondies pour rester stable. */
function curve(value: (time: number) => number): Point[] {
  const points: Point[] = [];
  for (let step = 0; step <= DURATION * SAMPLE_RATE; step += 1) {
    const time = step / SAMPLE_RATE;
    points.push([time, Number(clamp01(value(time)).toFixed(4))]);
  }
  return points;
}

function energyAt(time: number): number {
  if (time < 10) return 0.25 + 0.1 * bounce(time);
  if (time < 18) return 0.45 + 0.25 * ((time - 10) / 8) + 0.1 * bounce(time);
  if (time < 30) return 0.85 + 0.1 * bounce(time);
  return 0.7 + 0.1 * bounce(time);
}

function bassAt(time: number): number {
  if (time < 18) return 0.3 * bounce(time);
  return 0.55 + 0.4 * bounce(time);
}

function highAt(time: number): number {
  if (time < 18) return 0.2 + 0.15 * bounce(time);
  return 0.6 + 0.3 * bounce(time * 2);
}

function beats(): number[] {
  const list: number[] = [];
  for (let time = 0; time < DURATION; time += BEAT) list.push(Number(time.toFixed(3)));
  return list;
}

/** Analyse synthétique : 40 s, 120 BPM, binaire, quatre sections. */
export function goldenAnalysis(): Analysis {
  const beatList = beats();
  const energy = curve(energyAt);
  const bass = curve(bassAt);
  const high = curve(highAt);
  const mid = curve((time) => (energyAt(time) + highAt(time)) / 2);

  return {
    schema: 2,
    duration: DURATION,
    tempo: BPM,
    meter: 4,
    beatCount: beatList.length,
    beatPeriod: BEAT,
    beats: beatList,
    onsets: beatList.map((time) => Number((time + BEAT / 2).toFixed(3))),
    pulses: beatList,
    energy,
    bass,
    mid,
    midLow: mid,
    midHigh: high,
    high,
    sections: [
      { start: 0, end: 10, label: "calme", energy: 0.28, group: "A", kind: "intro", occurrence: 1 },
      { start: 10, end: 18, label: "montee", energy: 0.55, group: "A", kind: "exposition", occurrence: 1 },
      { start: 18, end: 30, label: "intense", energy: 0.88, group: "B", kind: "refrain", occurrence: 1 },
      { start: 30, end: DURATION, label: "descente", energy: 0.7, group: "A", kind: "outro", occurrence: 2 },
    ],
    drops: [
      { time: 18, strength: 0.9, source: "return" },
      { time: 34, strength: 0.6, source: "beat-switch" },
    ],
    builds: [
      { start: 10, end: 18, strength: 0.85 },
      { start: 30, end: 34, strength: 0.6 },
    ],
  };
}

export interface GoldenFrame {
  /** Nom du fichier de référence, sans extension. */
  name: string;
  time: number;
  reduced?: boolean;
}

/**
 * Images de référence. L'impact tombe à 18 s : on capture juste après, quand
 * le flash de drop est encore visible.
 */
export const GOLDEN_FRAMES: GoldenFrame[] = [
  { name: "calme", time: 6 },
  { name: "montee", time: 14 },
  { name: "impact", time: 18.4 },
  { name: "intense", time: 24.5 },
  { name: "reduit", time: 24.5, reduced: true },
];

/** Charge utile d'un rendu de référence, identique en test et en mise à jour. */
export function goldenSetup(frame: GoldenFrame) {
  return {
    analysis: goldenAnalysis(),
    reduced: frame.reduced === true,
    width: GOLDEN_WIDTH,
    height: GOLDEN_HEIGHT,
    dpr: 1,
    quality: 1,
    settings: {
      intensity: 1,
      flashes: 0.9,
      reduced: frame.reduced === true,
      hard: "auto" as const,
      blackout: false,
    },
    reducedMotion: frame.reduced === true,
  };
}

export function goldenFrameNumber(frame: GoldenFrame, fps = GOLDEN_FPS): number {
  return Math.round(frame.time * fps);
}
