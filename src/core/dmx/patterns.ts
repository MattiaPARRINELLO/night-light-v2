/**
 * Motifs rythmiques planifiés (#272).
 *
 * Les strobes, kicks et flashs ne décident plus au hachage frame par frame :
 * la partition choisit, pour chaque mesure d'un cue, un motif lisible dans une
 * banque indexée par la graine et le thème du cue. Les transitoires réels
 * (onset, hat, snare) gardent seulement le calage de l'instant d'attaque.
 *
 * Tout reste une fonction pure de la frame et de la partition : aucun état
 * accumulé, aucune horloge.
 */

import type { FrameState } from "../families/types";
import type { RestWindow } from "../rests";
import type { Scene } from "../show";
import { hash01 } from "./hash";
import { TUNING } from "./tuning";

/** Motif d'une mesure sur une grille de deux pas par temps. */
export type RhythmMotif = "kick" | "contretemps" | "croches" | "silence";

/** Thème d'un cue, qui choisit sa banque de motifs. */
export type RhythmTheme = "montee" | "drop" | "refrain" | "couplet" | "repos";

/** Motifs planifiés d'un cue, mesure par mesure. */
export interface CueRhythm {
  theme: RhythmTheme;
  /** Motif de chaque mesure couverte par le cue, dans l'ordre. */
  motifs: RhythmMotif[];
  /** Numéro de la première mesure du cue dans la grille du morceau. */
  startBar: number;
}

/** Position courante dans le motif d'un cue. */
export interface RhythmHit {
  /** Vrai si le pas courant du motif porte un coup. */
  active: boolean;
  motif: RhythmMotif;
  theme: RhythmTheme;
  /** Mesure locale dans le cue. */
  bar: number;
  /** Pas dans la mesure, 0..2×meterBeats-1. */
  step: number;
}

/** Les quatre motifs de la banque. */
export const RHYTHM_MOTIFS: readonly RhythmMotif[] = [
  "kick",
  "contretemps",
  "croches",
  "silence",
];

/** Banque de motifs par thème, ordonnée du plus aéré au plus dense. */
export const MOTIF_BANK: Record<RhythmTheme, readonly RhythmMotif[]> = {
  montee: ["kick", "contretemps", "croches"],
  drop: ["kick", "contretemps", "croches"],
  refrain: ["kick", "contretemps", "silence"],
  couplet: ["kick", "silence", "contretemps", "silence"],
  repos: ["silence"],
};

const THEME_SALT: Record<RhythmTheme, number> = {
  montee: 101,
  drop: 211,
  refrain: 307,
  couplet: 409,
  repos: 503,
};

/**
 * Vrai si un pas de la grille (deux pas par temps) porte un coup.
 *
 * `kick` frappe sur les temps, `contretemps` sur les demi-temps, `croches`
 * frappe les croches et `silence` ne frappe jamais.
 */
export function motifStepActive(motif: RhythmMotif, step: number): boolean {
  if (!Number.isFinite(step) || step < 0) return false;
  const index = Math.floor(step);
  if (motif === "silence") return false;
  if (motif === "croches") return true;
  if (motif === "kick") return index % 2 === 0;
  return index % 2 === 1;
}

/** Nombre de pas actifs par mesure pour un motif et une métrique. */
export function motifHitsPerBar(motif: RhythmMotif, meterBeats = 4): number {
  const beats = meterBeats === 3 ? 3 : 4;
  let hits = 0;
  for (let step = 0; step < beats * 2; step += 1) {
    if (motifStepActive(motif, step)) hits += 1;
  }
  return hits;
}

/** Thème de motif d'un cue selon son rôle, sa raison et son humeur. */
export function rhythmThemeFor(scene: Pick<Scene, "role" | "reason" | "mood">): RhythmTheme {
  if (scene.role === "drop" || scene.reason === "drop") return "drop";
  if (scene.role === "montee" || scene.reason === "build") return "montee";
  if (scene.role === "refrain") return "refrain";
  if (
    scene.mood === "calme" ||
    scene.mood === "sombre" ||
    scene.role === "intro" ||
    scene.role === "finale"
  ) {
    return "repos";
  }
  return "couplet";
}

/**
 * Planifie les motifs d'un cue.
 *
 * Les thèmes de groove répètent un cycle de quatre mesures repéré par la
 * graine, pour que le motif reste identifiable à distance. Une montée suit
 * l'avancement du cue : d'abord des temps, puis des contretemps, enfin des
 * croches. Un cue de repos ne porte que du silence.
 */
export function planRhythm(
  theme: RhythmTheme,
  seed: number,
  sceneIndex: number,
  bars: number,
): RhythmMotif[] {
  const count = Math.max(1, Math.floor(bars));
  if (theme === "montee") return planBuildRhythm(seed, sceneIndex, count);
  if (theme === "repos") return Array.from({ length: count }, () => "silence");
  return planCycleRhythm(theme, seed, sceneIndex, count);
}

function planBuildRhythm(seed: number, sceneIndex: number, bars: number): RhythmMotif[] {
  const motifs: RhythmMotif[] = [];
  for (let bar = 0; bar < bars; bar += 1) {
    const progress = (bar + 0.5) / Math.max(bars, 1);
    const roll = hash01(seed, sceneIndex, THEME_SALT.montee + bar * 31);
    if (progress < TUNING.rhythmBuildSparseShare) {
      motifs.push(roll < 0.8 ? "kick" : "silence");
    } else if (progress < TUNING.rhythmBuildDenseShare) {
      motifs.push(roll < 0.55 ? "kick" : "contretemps");
    } else {
      motifs.push(roll < 0.35 ? "contretemps" : "croches");
    }
  }
  return motifs;
}

function planCycleRhythm(
  theme: RhythmTheme,
  seed: number,
  sceneIndex: number,
  bars: number,
): RhythmMotif[] {
  const bank = MOTIF_BANK[theme];
  const cycleBars = Math.max(1, Math.floor(TUNING.rhythmCycleBars));
  const cycle: RhythmMotif[] = [];
  for (let phase = 0; phase < cycleBars; phase += 1) {
    const roll = hash01(seed, sceneIndex, THEME_SALT[theme] + phase * 37);
    const index = Math.min(bank.length - 1, Math.floor(roll * bank.length));
    cycle.push(bank[Math.max(0, index)]!);
  }
  // Un cycle entièrement silencieux pour un thème actif éteindrait toute la
  // section : le premier temps reprend la main.
  const allSilent = cycle.every((motif) => motif === "silence");
  const adjusted: RhythmMotif[] = allSilent
    ? cycle.map((motif, index): RhythmMotif => (index === 0 ? "kick" : motif))
    : cycle;
  return Array.from({ length: bars }, (_, bar) => adjusted[bar % cycleBars]!);
}

/** Motif d'une mesure locale d'un cue, ou silence si la partition est vide. */
export function motifForBar(rhythm: CueRhythm, bar: number): RhythmMotif {
  if (rhythm.motifs.length === 0) return "silence";
  const index = ((Math.floor(bar) % rhythm.motifs.length) + rhythm.motifs.length) % rhythm.motifs.length;
  return rhythm.motifs[index] ?? "silence";
}

/**
 * Position courante dans le motif planifié du cue, ou `null` hors partition.
 *
 * La mesure vient de la grille réelle (`barIndex`) quand elle est fournie ; à
 * défaut, on la déduit de l'avancement dans le cue. Le pas dans la mesure suit
 * la phase du temps fort : deux pas par temps.
 */
export function rhythmHitAt(frame: FrameState): RhythmHit | null {
  const cue = frame.cue;
  if (cue === undefined) return null;
  const rhythm = cue.rhythm;
  if (rhythm === undefined || rhythm.motifs.length === 0) return null;
  const beats = frame.meterBeats === 3 ? 3 : 4;
  const rawBeat =
    frame.beatInBar !== undefined && Number.isFinite(frame.beatInBar)
      ? frame.beatInBar
      : frame.beatIndex % beats;
  const beatInBar = ((Math.floor(rawBeat) % beats) + beats) % beats;
  const half = clamp01(frame.beatPhase) >= 0.5 ? 1 : 0;
  const step = beatInBar * 2 + half;
  const bar = localBarFor(frame, rhythm);
  const motif = motifForBar(rhythm, bar);
  return {
    active: motifStepActive(motif, step),
    motif,
    theme: rhythm.theme,
    bar,
    step,
  };
}

function localBarFor(frame: FrameState, rhythm: CueRhythm): number {
  if (Number.isFinite(frame.barIndex)) {
    const local = Math.floor(frame.barIndex as number) - rhythm.startBar;
    if (local >= 0) return local;
  }
  const cue = frame.cue;
  if (cue === undefined) return 0;
  const span = cue.end - cue.start;
  if (!(span > 0) || !Number.isFinite(frame.t)) return 0;
  const ratio = clamp01((frame.t - cue.start) / span);
  return Math.min(rhythm.motifs.length - 1, Math.floor(ratio * rhythm.motifs.length));
}

/** Plafond de strobe du cue courant, 1 sans partition. */
export function cueStrobeCap(frame: FrameState): number {
  const safety = frame.cue?.safety;
  if (safety === undefined) return 1;
  return clamp01(safety.strobe);
}

/** Plafond de flash du cue courant, 1 sans partition. */
export function cueFlashCap(frame: FrameState): number {
  const safety = frame.cue?.safety;
  if (safety === undefined) return 1;
  return clamp01(safety.flash);
}

/** Vrai si le cue courant autorise le blanc plein, vrai sans partition. */
export function cueWhiteAllowed(frame: FrameState): boolean {
  return frame.cue?.safety.white !== false;
}

/** Profondeur du repos planifié porté par le cue courant, 0..1. */
export function cueRestDepth(frame: FrameState): number {
  const windows = frame.cue?.rests;
  if (windows === undefined || windows.length === 0) return 0;
  let depth = 0;
  for (const window of windows) {
    if (!restWindowContains(window, frame.t)) continue;
    depth = Math.max(depth, clamp01(window.depth));
  }
  return depth;
}

function restWindowContains(window: RestWindow, t: number): boolean {
  return Number.isFinite(t) && t >= window.start && t < window.end;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
