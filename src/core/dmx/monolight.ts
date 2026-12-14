/**
 * Mesure objective du show d'un seul wash fixe RGBW (monolight).
 *
 * Sans matériel, on rejoue une timeline musicale réaliste (intro, couplet,
 * montée, drop, refrain) à la cadence DMX réelle. Chaque image passe dans le
 * directeur, l'univers est décodé canal par canal, puis réduit en indicateurs
 * comparables : contraste du dimmer, teinte parcourue, part du blanc, rythme des
 * flashs et strobes, alignement sur les temps forts.
 *
 * Le module est pur : la timeline est une fonction du seul temps, sans état ni
 * aléa système. Deux appels avec la même graine et les mêmes réglages donnent
 * exactement les mêmes observations et les mêmes métriques.
 */

import type { FrameState } from "../families/types";
import {
  dropSignature,
  type DropHue,
  type DropSignature,
  type Palette,
  type Scene,
  type SceneRole,
} from "../show";
import { DEFAULT_SETTINGS, type RenderSettings } from "../../types";
import { direct } from "./director";
import type { DmxCueWindow } from "./metrics";
import { createEmptyPatch } from "./patch";
import { strobeFor } from "./strobe";
import { TUNING } from "./tuning";
import type { ChannelSlot, Fixture, Patch } from "./types";

export type MonolightSectionName = "intro" | "couplet" | "montee" | "drop" | "refrain";

export interface MonolightSectionSpec {
  name: MonolightSectionName;
  startSec: number;
  endSec: number;
  role: SceneRole;
  mood: Scene["mood"];
  energyStart: number;
  energyEnd: number;
  buildStart: number;
  buildEnd: number;
  chorus: number;
  /** Présence de charleston et de caisse claire, pour un groove réaliste. */
  groove: boolean;
  palette: Palette;
}

/** Tempo de la timeline de mesure, en battements par minute. */
export const MONOLIGHT_BPM = 120;
/** Durée d'un temps de la timeline, en secondes. */
export const MONOLIGHT_BEAT_SEC = 60 / MONOLIGHT_BPM;

const METER_BEATS = 4;
const PHRASE_BEATS = 16;
const SCENE_FADE_SEC = 0.4;
const BEAT_DECAY_RATE = 6;
const HAT_PERIOD_SEC = MONOLIGHT_BEAT_SEC / 2;
const HAT_WINDOW_SEC = TUNING.hatStrobeWindowSec;
const SNARE_WINDOW_SEC = TUNING.snareBodyDecaySec;
const DROP_DECAY_RATE = 2.2;
const DEFAULT_SEED = 7;
/**
 * Seuil de hausse du dimmer pour compter un flash.
 *
 * La respiration de temps d'un appareil seul (pompage) fait déjà remonter le
 * dimmer à chaque temps. Le seuil reste au-dessus de cette respiration pour ne
 * compter que les vrais éclats d'accent.
 */
const DEFAULT_FLASH_THRESHOLD = 0.2;
const DEFAULT_HUE_CHANGE_THRESHOLD_DEG = 10;
const DEFAULT_HUE_TRAVEL_NOISE_DEG = 3;
const DEFAULT_HUE_EVENT_GAP_SEC = 0.15;
const DEFAULT_BEAT_TOLERANCE_SEC = 0.08;
const DEFAULT_LIT_THRESHOLD = 0.02;

function palette(
  name: string,
  hue: number,
  accent: number,
  spread: number,
  saturation: number,
  lightness: number,
): Palette {
  return { name, hue, accent, spread, saturation, lightness };
}

/** Timeline de référence : 56 secondes à 120 BPM, cinq sections contrastées. */
export const MONOLIGHT_SECTIONS: readonly MonolightSectionSpec[] = [
  {
    name: "intro",
    startSec: 0,
    endSec: 8,
    role: "intro",
    mood: "calme",
    energyStart: 0.25,
    energyEnd: 0.3,
    buildStart: 0,
    buildEnd: 0,
    chorus: 0,
    groove: false,
    palette: palette("intro", 220, 190, 30, 0.75, 0.6),
  },
  {
    name: "couplet",
    startSec: 8,
    endSec: 24,
    role: "couplet",
    mood: "pulse",
    energyStart: 0.55,
    energyEnd: 0.6,
    buildStart: 0,
    buildEnd: 0,
    chorus: 0,
    groove: true,
    palette: palette("couplet", 170, 35, 135, 0.8, 0.6),
  },
  {
    name: "montee",
    startSec: 24,
    endSec: 32,
    role: "montee",
    mood: "pulse",
    energyStart: 0.55,
    energyEnd: 0.9,
    buildStart: 0,
    buildEnd: 1,
    chorus: 0,
    groove: true,
    palette: palette("montee", 40, 20, 20, 0.8, 0.65),
  },
  {
    name: "drop",
    startSec: 32,
    endSec: 40,
    role: "drop",
    mood: "explosif",
    energyStart: 1,
    energyEnd: 0.95,
    buildStart: 0,
    buildEnd: 0,
    chorus: 0,
    groove: true,
    palette: palette("drop", 325, 55, 90, 0.85, 0.65),
  },
  {
    name: "refrain",
    startSec: 40,
    endSec: 56,
    role: "refrain",
    mood: "explosif",
    energyStart: 0.85,
    energyEnd: 0.85,
    buildStart: 0,
    buildEnd: 0,
    chorus: 1,
    groove: true,
    palette: palette("refrain", 130, 280, 150, 0.8, 0.65),
  },
];

export interface MonolightDropOptions {
  /** Rang du drop dans le morceau. */
  rank?: number;
  /** Force du drop, 0..1. */
  strength?: number;
  /** Teinte de signature imposée pour comparer deux variantes. */
  hue?: DropHue;
}

export interface MonolightOptions {
  /** Graine du morceau simulé. */
  seed?: number;
  /** Réglages du directeur, partiels. */
  settings?: Partial<RenderSettings>;
  /** Cadence d'échantillonnage. Défaut : cadence DMX du projet. */
  refreshHz?: number;
  /** Patch imposé. Défaut : un seul wash fixe RGBW. */
  patch?: Patch;
  /** Signature du drop simulé, pour mesurer la gradation. */
  drop?: MonolightDropOptions;
}

export interface MonolightFrameSample {
  /** Instant de la frame, en secondes. */
  time: number;
  section: MonolightSectionName;
  frame: FrameState;
}

/** Patch minimal d'une salle réduite à un wash fixe RGBW et son dimmer. */
export function createMonolightPatch(): Patch {
  const fixture: Fixture = {
    id: "monolight",
    name: "Wash fixe",
    category: "wash-fixe",
    role: "ambiance",
    channels: [
      { address: 1, fn: "rouge" },
      { address: 2, fn: "vert" },
      { address: 3, fn: "bleu" },
      { address: 4, fn: "blanc" },
      { address: 5, fn: "dimmer" },
    ],
    placement: {
      position: { x: 0, y: 0, z: 0 },
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 180, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
  return { ...createEmptyPatch(), fixtures: [fixture] };
}

/** Timeline complète à la cadence demandée, dans l'ordre chronologique. */
export function monolightFrames(options: MonolightOptions = {}): MonolightFrameSample[] {
  const settings = resolveSettings(options);
  const seed = options.seed ?? DEFAULT_SEED;
  const refreshHz = positiveOr(options.refreshHz, TUNING.dmxRefreshHz);
  const totalSec = MONOLIGHT_SECTIONS[MONOLIGHT_SECTIONS.length - 1]?.endSec ?? 0;
  const count = Math.max(0, Math.round(totalSec * refreshHz));
  const samples: MonolightFrameSample[] = [];

  for (let index = 0; index < count; index += 1) {
    const time = index / refreshHz;
    const section = sectionAtTime(time);
    const frame = frameFor(time, section, settings, seed, index, options.drop);
    samples.push({ time, section: section.name, frame });
  }

  return samples;
}

/** Une lecture décodée de l'unique appareil à un instant donné. */
export interface MonolightObservation {
  time: number;
  section: MonolightSectionName;
  /** Dimmer maître, 0..1. */
  dimmer: number;
  /** Excédent de dimmer dû aux accents par rapport à une ambiance sans accents, 0..1. */
  flashExcess: number;
  /** Vrai quand le directeur joue un événement de strobe. */
  strobe: boolean;
  /** Vrai quand cet événement de strobe est blanc. */
  strobeWhite: boolean;
  /** Teinte mesurée sur les canaux RVB, `null` si la lumière est blanche ou éteinte. */
  hueDeg: number | null;
  /** Vrai quand la lampe allumée émet un blanc (canal W dominant). */
  white: boolean;
}

/** Décode la timeline d'un monolight en observations de l'appareil. */
export function monolightObservations(options: MonolightOptions = {}): MonolightObservation[] {
  const settings = resolveSettings(options);
  const patch = options.patch ?? createMonolightPatch();
  const fixture = patch.fixtures[0];
  if (fixture === undefined) return [];
  const observations: MonolightObservation[] = [];

  const ambientSettings: RenderSettings = { ...settings, reduced: true };
  for (const sample of monolightFrames(options)) {
    const univers = direct({ frame: sample.frame, settings, patch });
    const ambient = direct({ frame: sample.frame, settings: ambientSettings, patch });
    const strobe = strobeFor(sample.frame, settings, "solo");
    const strobeActive = !settings.blackout && strobe.active;
    observations.push(
      decodeObservation(univers, ambient, fixture, sample, strobeActive, strobe.color),
    );
  }

  return observations;
}

/** Mesure complète du show monolight avec la timeline de référence. */
export function measureMonolight(options: MonolightOptions = {}): MonolightMetrics {
  return reduceMonolightMetrics(monolightObservations(options));
}

/** Rapport DMX d'un cue de la timeline mono-appareil. */
export interface MonolightCueReport {
  cue: string;
  role: string | null;
  startSec: number;
  endSec: number;
  metrics: MonolightMetrics;
}

/** Fenêtres de cue de la timeline monolight : une par section de référence. */
export function monolightSectionCues(): DmxCueWindow[] {
  return MONOLIGHT_SECTIONS.map((section) => ({
    cue: section.name,
    role: section.role,
    startSec: section.startSec,
    endSec: section.endSec,
  }));
}

/**
 * Réduit les observations monolight par fenêtre de cue.
 *
 * Chaque cue est demi-ouvert `[startSec, endSec)` et garde ses propres
 * métriques : contraste, strobe, blanc, alignement sur les temps forts. Un cue
 * vide produit des zéros lisibles, jamais un NaN.
 */
export function reduceMonolightByCue(
  observations: readonly MonolightObservation[],
  cues: readonly DmxCueWindow[],
  options: MonolightReduceOptions = {},
): MonolightCueReport[] {
  return [...cues]
    .map((cue, index) => ({ cue, index }))
    .sort(
      (left, right) =>
        left.cue.startSec - right.cue.startSec ||
        left.cue.endSec - right.cue.endSec ||
        compareIds(left.cue.cue, right.cue.cue) ||
        left.index - right.index,
    )
    .map(({ cue }) => {
      const startSec = Number.isFinite(cue.startSec) ? cue.startSec : 0;
      const endSec = Number.isFinite(cue.endSec) ? Math.max(startSec, cue.endSec) : startSec;
      const sliced = observations.filter(
        (sample) =>
          Number.isFinite(sample.time) && sample.time >= startSec && sample.time < endSec,
      );
      return {
        cue: cue.cue,
        role: cue.role ?? null,
        startSec,
        endSec,
        metrics: reduceMonolightMetrics(sliced, options),
      };
    });
}

/** Mesure complète du show monolight, découpée par cue de section. */
export function measureMonolightByCue(
  options: MonolightOptions = {},
  cues: readonly DmxCueWindow[] = monolightSectionCues(),
): MonolightCueReport[] {
  return reduceMonolightByCue(monolightObservations(options), cues);
}

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export interface MonolightDimmerMetrics {
  mean: number;
  p5: number;
  p95: number;
  stdDev: number;
  min: number;
  max: number;
}

export interface MonolightHueMetrics {
  /** Distance angulaire cumulée parcourue par la teinte, en degrés. */
  travelDeg: number;
  /** Nombre d'événements de changement de teinte significatifs. */
  changeCount: number;
  changesPerMinute: number;
  /** Moyenne circulaire des teintes mesurées, en degrés. */
  meanDeg: number | null;
  stdDevDeg: number | null;
}

export interface MonolightAlignmentMetrics {
  /** Nombre de pics observés (flashs et débuts de strobe). */
  peaks: number;
  /** Part des pics à moins de `toleranceSec` d'un temps fort. */
  onBeatShare: number;
  meanOffsetSec: number;
  toleranceSec: number;
}

export interface MonolightSectionReport {
  name: MonolightSectionName;
  startSec: number;
  endSec: number;
  frames: number;
  dimmer: MonolightDimmerMetrics;
  hue: MonolightHueMetrics;
  /** Part des images allumées où la lumière émise est blanche. */
  whiteShare: number;
  /**
   * Part des images allumées hors strobe où le canal W ponctue la couleur.
   *
   * C'est la mesure du blanc comme ponctuation : le blanc porté par un strobe
   * n'y entre pas, il reste compté par `whiteStrobeShare`.
   */
  whitePunctuationShare: number;
  /** Part des images en strobe dont la couleur est blanche. */
  whiteStrobeShare: number;
  flashEventCount: number;
  flashEventsPerMinute: number;
  strobeEventCount: number;
  strobeEventsPerMinute: number;
  alignment: MonolightAlignmentMetrics;
}

export interface MonolightMetrics {
  durationSec: number;
  frames: number;
  dimmer: MonolightDimmerMetrics;
  hue: MonolightHueMetrics;
  whiteShare: number;
  whitePunctuationShare: number;
  whiteStrobeShare: number;
  flashEventCount: number;
  flashEventsPerMinute: number;
  strobeEventCount: number;
  strobeEventsPerMinute: number;
  alignment: MonolightAlignmentMetrics;
  sections: MonolightSectionReport[];
}

export interface MonolightReduceOptions {
  /** Fenêtre de silence qui sépare deux événements de strobe, en secondes. */
  eventGapSec?: number;
  /** Excédent minimal de dimmer qui déclenche un flash, 0..1. */
  flashExcessThreshold?: number;
  /** Écart minimal entre deux changements de teinte comptés, en degrés. */
  hueChangeThresholdDeg?: number;
  /** Bruit de quantification ignoré dans la distance parcourue, en degrés. */
  hueTravelNoiseDeg?: number;
  /** Silence minimal entre deux changements de teinte, en secondes. */
  hueEventGapSec?: number;
  /** Seuil d'allumage pour la part de blanc, 0..1. */
  litThreshold?: number;
  /** Tolérance autour d'un temps fort pour parler d'alignement, en secondes. */
  beatToleranceSec?: number;
  /** Grille des temps forts, en secondes. Défaut : 120 BPM sur la durée observée. */
  beatTimes?: readonly number[];
}

const SECTION_ORDER: readonly MonolightSectionName[] = [
  "intro",
  "couplet",
  "montee",
  "drop",
  "refrain",
];

interface TimedEvent {
  time: number;
  section: MonolightSectionName;
}

interface PeakTime extends TimedEvent {
  offsetSec: number;
  onBeat: boolean;
}

interface ReduceConfig {
  eventGapSec: number;
  flashExcessThreshold: number;
  hueChangeThresholdDeg: number;
  hueTravelNoiseDeg: number;
  hueEventGapSec: number;
  litThreshold: number;
  beatToleranceSec: number;
  beatTimes: readonly number[];
}

/** Réduit des observations monolight en métriques comparables. */
export function reduceMonolightMetrics(
  observations: readonly MonolightObservation[],
  options: MonolightReduceOptions = {},
): MonolightMetrics {
  const ordered = orderObservations(observations);
  const config = resolveReduceOptions(options, ordered);
  const flashes = detectFlashEvents(ordered, config);
  const strobes = detectStrobeEvents(ordered, config);
  const peaks = alignPeaks(flashes, strobes, config);
  const durationSec = spanSeconds(ordered);

  return {
    durationSec,
    frames: ordered.length,
    dimmer: dimmerMetrics(ordered.map((sample) => sample.dimmer)),
    hue: hueMetrics(ordered, config, null, false),
    whiteShare: whiteShare(ordered, config.litThreshold),
    whitePunctuationShare: whitePunctuationShare(ordered, config.litThreshold),
    whiteStrobeShare: whiteStrobeShare(ordered),
    flashEventCount: flashes.length,
    flashEventsPerMinute: rate(flashes.length, durationSec),
    strobeEventCount: strobes.length,
    strobeEventsPerMinute: rate(strobes.length, durationSec),
    alignment: alignmentMetrics(peaks, config.beatToleranceSec),
    sections: SECTION_ORDER.map((name) =>
      sectionReportFor(name, ordered, flashes, strobes, config),
    ),
  };
}

function resolveReduceOptions(
  options: MonolightReduceOptions,
  observations: readonly MonolightObservation[],
): ReduceConfig {
  const beatTimes = options.beatTimes ?? defaultBeatTimes(observations);
  return {
    eventGapSec: nonNegativeOr(options.eventGapSec, 0.15),
    flashExcessThreshold: nonNegativeOr(
      options.flashExcessThreshold,
      DEFAULT_FLASH_THRESHOLD,
    ),
    hueChangeThresholdDeg: positiveOr(
      options.hueChangeThresholdDeg,
      DEFAULT_HUE_CHANGE_THRESHOLD_DEG,
    ),
    hueTravelNoiseDeg: nonNegativeOr(options.hueTravelNoiseDeg, DEFAULT_HUE_TRAVEL_NOISE_DEG),
    hueEventGapSec: nonNegativeOr(options.hueEventGapSec, DEFAULT_HUE_EVENT_GAP_SEC),
    litThreshold: nonNegativeOr(options.litThreshold, DEFAULT_LIT_THRESHOLD),
    beatToleranceSec: nonNegativeOr(options.beatToleranceSec, DEFAULT_BEAT_TOLERANCE_SEC),
    beatTimes,
  };
}

function defaultBeatTimes(observations: readonly MonolightObservation[]): number[] {
  if (observations.length === 0) return [];
  const first = observations[0]!.time;
  const last = observations[observations.length - 1]!.time;
  const times: number[] = [];
  const startBeat = Math.floor(first / MONOLIGHT_BEAT_SEC);
  for (let index = startBeat; ; index += 1) {
    const time = index * MONOLIGHT_BEAT_SEC;
    if (time > last + 1e-9) break;
    if (time >= first - 1e-9) times.push(time);
  }
  return times;
}

function resolveSettings(options: MonolightOptions): RenderSettings {
  return { ...DEFAULT_SETTINGS, ...options.settings };
}

function sectionAtTime(time: number): MonolightSectionSpec {
  for (const section of MONOLIGHT_SECTIONS) {
    if (time >= section.startSec && time < section.endSec) return section;
  }
  return MONOLIGHT_SECTIONS[MONOLIGHT_SECTIONS.length - 1]!;
}

function frameFor(
  time: number,
  section: MonolightSectionSpec,
  settings: RenderSettings,
  seed: number,
  frameIndex: number,
  dropChoice: MonolightDropOptions | undefined,
): FrameState {
  const duration = Math.max(section.endSec - section.startSec, 0.001);
  const progress = clamp01((time - section.startSec) / duration);
  const localTime = time - section.startSec;
  const energy = lerp(section.energyStart, section.energyEnd, progress);
  const build = clamp01(lerp(section.buildStart, section.buildEnd, progress));
  const beatIndex = Math.floor(time / MONOLIGHT_BEAT_SEC);
  const beatAge = time - beatIndex * MONOLIGHT_BEAT_SEC;
  const beat = Math.exp(-beatAge * BEAT_DECAY_RATE);
  const beatInBar = modulo(beatIndex, METER_BEATS);
  const backbeat = beatInBar === 1 || beatInBar === 3;
  const dropAge = section.role === "drop" ? localTime : Number.POSITIVE_INFINITY;
  const drop = section.role === "drop" ? Math.exp(-localTime * DROP_DECAY_RATE) : 0;
  const surge = section.name === "montee" ? Math.max(0, (progress - 0.6) / 0.4) * 0.7 : 0;
  const hatAge = hatAgeAt(time, section);
  const snareAge = backbeat && section.groove ? beatAge : Number.POSITIVE_INFINITY;
  const baseIntensity = clamp01(0.35 + energy * 0.65);
  const intensity = baseIntensity * clamp01(settings.intensity);
  const scene: Scene = {
    index: MONOLIGHT_SECTIONS.indexOf(section),
    start: section.startSec,
    end: section.endSec,
    family: "beams",
    variant: "tunnel",
    backdrop: "waves",
    palette: section.palette,
    intensity: baseIntensity,
    fadeIn: SCENE_FADE_SEC,
    fadeOut: SCENE_FADE_SEC,
    mood: section.mood,
    role: section.role,
    reason: reasonFor(section),
  };
  if (section.role === "drop") {
    scene.drop = dropSignatureFor(seed, section, dropChoice);
  }

  return {
    t: time,
    width: 128,
    height: 72,
    dpr: 1,
    scene,
    palette: section.palette,
    energy,
    bass: clamp01(energy * 0.75 + beat * 0.2),
    mid: clamp01(energy * 0.6),
    high: section.groove ? clamp01(0.35 + energy * 0.25) : clamp01(0.15 + energy * 0.2),
    beat,
    beatPhase: beatAge / MONOLIGHT_BEAT_SEC,
    beatIndex,
    beatGap: MONOLIGHT_BEAT_SEC,
    beatGapAverage: MONOLIGHT_BEAT_SEC,
    meterBeats: METER_BEATS,
    barIndex: Math.floor(beatIndex / METER_BEATS),
    beatInBar,
    phraseIndex: Math.floor(beatIndex / PHRASE_BEATS),
    beatInPhrase: modulo(beatIndex, PHRASE_BEATS),
    phraseBeats: PHRASE_BEATS,
    hat: hatAge <= HAT_WINDOW_SEC ? 0.75 : 0,
    hatAge: hatAge <= HAT_WINDOW_SEC ? hatAge : Number.POSITIVE_INFINITY,
    snare: snareAge <= SNARE_WINDOW_SEC ? 0.85 : 0,
    snareAge: snareAge <= SNARE_WINDOW_SEC ? snareAge : Number.POSITIVE_INFINITY,
    build,
    buildStrength: build,
    drop,
    beatAge,
    dropAge,
    surge,
    intensity,
    alpha: clamp01(0.25 + localTime / SCENE_FADE_SEC),
    reduced: settings.reduced,
    quality: 1,
    seed,
    flashes: settings.flashes,
    frame: frameIndex,
  };
}

/**
 * Signature du drop de la timeline de mesure.
 *
 * Elle suit la même règle que le plan réel (graine, rang, force), avec une
 * surcharge possible pour comparer deux variantes dans la même timeline.
 */
function dropSignatureFor(
  seed: number,
  section: MonolightSectionSpec,
  choice: MonolightDropOptions | undefined,
): DropSignature {
  const rank = Number.isFinite(choice?.rank) ? Math.max(0, Math.floor(choice!.rank!)) : 0;
  const strength = clamp01(choice?.strength ?? section.energyStart);
  const signature = dropSignature(seed, rank, strength);
  if (choice?.hue !== undefined) signature.hue = choice.hue;
  return signature;
}

function hatAgeAt(time: number, section: MonolightSectionSpec): number {
  if (!section.groove) return Number.POSITIVE_INFINITY;
  const index = Math.floor(time / HAT_PERIOD_SEC);
  return time - index * HAT_PERIOD_SEC;
}

function reasonFor(section: MonolightSectionSpec): Scene["reason"] {
  if (section.role === "intro") return "ouverture";
  if (section.role === "montee") return "build";
  if (section.role === "drop") return "drop";
  return "section";
}

function decodeObservation(
  univers: Uint8Array,
  ambient: Uint8Array,
  fixture: Fixture,
  sample: MonolightFrameSample,
  strobeActive: boolean,
  strobeColor: string,
): MonolightObservation {
  const dimmer = readDimmer(univers, fixture);
  const ambientDimmer = readDimmer(ambient, fixture);
  const red = readChannel(univers, findChannel(fixture, "rouge")) ?? 0;
  const green = readChannel(univers, findChannel(fixture, "vert")) ?? 0;
  const blue = readChannel(univers, findChannel(fixture, "bleu")) ?? 0;
  const whiteChannel = readChannel(univers, findChannel(fixture, "blanc")) ?? 0;
  const maxColor = Math.max(red, green, blue);
  const chroma = maxColor - Math.min(red, green, blue);
  const hueDeg = chroma >= DEFAULT_LIT_THRESHOLD ? rgbHueDeg(red, green, blue) : null;
  const white = dimmer > DEFAULT_LIT_THRESHOLD && whiteChannel > 0 && whiteChannel >= maxColor;

  return {
    time: sample.time,
    section: sample.section,
    dimmer,
    flashExcess: Math.max(0, dimmer - ambientDimmer),
    strobe: strobeActive,
    strobeWhite: strobeActive && strobeColor === "blanc",
    hueDeg,
    white,
  };
}

function readDimmer(univers: Uint8Array, fixture: Fixture): number {
  return (
    readChannel(univers, findChannel(fixture, "dimmer")) ?? maxColor(univers, fixture)
  );
}

function findChannel(fixture: Fixture, fn: ChannelSlot["fn"]): ChannelSlot | undefined {
  return fixture.channels.find((channel) => channel.fn === fn);
}

function readChannel(univers: Uint8Array, slot: ChannelSlot | undefined): number | null {
  if (slot === undefined) return null;
  const raw = univers[slot.address - 1] ?? 0;
  const min = slot.min ?? 0;
  const max = slot.max ?? 255;
  if (max <= min) return 0;
  const scaled = slot.invert === true ? 255 - raw : raw;
  return clamp01((scaled - min) / (max - min));
}

function maxColor(univers: Uint8Array, fixture: Fixture): number {
  const functions = ["rouge", "vert", "bleu", "blanc"] as const;
  let maximum = 0;
  for (const fn of functions) {
    maximum = Math.max(maximum, readChannel(univers, findChannel(fixture, fn)) ?? 0);
  }
  return maximum;
}

function rgbHueDeg(red: number, green: number, blue: number): number {
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;
  if (delta <= 0) return 0;
  let hue: number;
  if (max === red) hue = 60 * (((green - blue) / delta) % 6);
  else if (max === green) hue = 60 * ((blue - red) / delta + 2);
  else hue = 60 * ((red - green) / delta + 4);
  return ((hue % 360) + 360) % 360;
}

function orderObservations(observations: readonly MonolightObservation[]): MonolightObservation[] {
  return observations
    .map((sample, index) => ({ sample, index }))
    .filter((entry) => Number.isFinite(entry.sample.time))
    .sort((left, right) => left.sample.time - right.sample.time || left.index - right.index)
    .map((entry) => entry.sample);
}

function detectFlashEvents(
  observations: readonly MonolightObservation[],
  config: ReduceConfig,
): TimedEvent[] {
  const events: TimedEvent[] = [];
  let lastEventTime = Number.NEGATIVE_INFINITY;

  for (const sample of observations) {
    if (sample.strobe) continue;
    const excess = unit(sample.flashExcess);
    if (excess < config.flashExcessThreshold) continue;
    if (sample.time - lastEventTime < config.eventGapSec) continue;
    events.push({ time: sample.time, section: sample.section });
    lastEventTime = sample.time;
  }

  return events;
}

function detectStrobeEvents(
  observations: readonly MonolightObservation[],
  config: ReduceConfig,
): TimedEvent[] {
  const events: TimedEvent[] = [];
  let lastActiveTime = Number.NEGATIVE_INFINITY;

  for (const sample of observations) {
    if (!sample.strobe) continue;
    if (sample.time - lastActiveTime > config.eventGapSec) {
      events.push({ time: sample.time, section: sample.section });
    }
    lastActiveTime = sample.time;
  }

  return events;
}

function alignPeaks(
  flashes: readonly TimedEvent[],
  strobes: readonly TimedEvent[],
  config: ReduceConfig,
): PeakTime[] {
  return [...flashes, ...strobes].map((event) => {
    const nearest = nearestBeat(event.time, config.beatTimes);
    const offsetSec = nearest === null ? Number.POSITIVE_INFINITY : Math.abs(event.time - nearest);
    return {
      time: event.time,
      section: event.section,
      offsetSec,
      onBeat: nearest !== null && offsetSec <= config.beatToleranceSec,
    };
  });
}

function nearestBeat(time: number, beatTimes: readonly number[]): number | null {
  if (beatTimes.length === 0) return null;
  let nearest = beatTimes[0]!;
  let best = Math.abs(time - nearest);
  for (const beat of beatTimes) {
    const distance = Math.abs(time - beat);
    if (distance < best) {
      best = distance;
      nearest = beat;
    }
  }
  return nearest;
}

function sectionReportFor(
  name: MonolightSectionName,
  observations: readonly MonolightObservation[],
  flashes: readonly TimedEvent[],
  strobes: readonly TimedEvent[],
  config: ReduceConfig,
): MonolightSectionReport {
  const samples = observations.filter((sample) => sample.section === name);
  const sectionFlashes = flashes.filter((event) => event.section === name);
  const sectionStrobes = strobes.filter((event) => event.section === name);
  const peaks = alignPeaks(sectionFlashes, sectionStrobes, config);
  const span = spanSeconds(samples);
  const spec = MONOLIGHT_SECTIONS.find((section) => section.name === name);
  const entryHue = previousChromaticHue(name, observations);

  return {
    name,
    startSec: samples[0]?.time ?? spec?.startSec ?? 0,
    endSec: samples[samples.length - 1]?.time ?? spec?.endSec ?? 0,
    frames: samples.length,
    dimmer: dimmerMetrics(samples.map((sample) => sample.dimmer)),
    hue: hueMetrics(samples, config, entryHue, true),
    whiteShare: whiteShare(samples, config.litThreshold),
    whitePunctuationShare: whitePunctuationShare(samples, config.litThreshold),
    whiteStrobeShare: whiteStrobeShare(samples),
    flashEventCount: sectionFlashes.length,
    flashEventsPerMinute: rate(sectionFlashes.length, span),
    strobeEventCount: sectionStrobes.length,
    strobeEventsPerMinute: rate(sectionStrobes.length, span),
    alignment: alignmentMetrics(peaks, config.beatToleranceSec),
  };
}

function dimmerMetrics(values: readonly number[]): MonolightDimmerMetrics {
  const finite = values.map(unit);
  if (finite.length === 0) {
    return { mean: 0, p5: 0, p95: 0, stdDev: 0, min: 0, max: 0 };
  }
  return {
    mean: mean(finite),
    p5: percentile(finite, 0.05),
    p95: percentile(finite, 0.95),
    stdDev: stdDev(finite),
    min: Math.min(...finite),
    max: Math.max(...finite),
  };
}

function hueMetrics(
  samples: readonly MonolightObservation[],
  config: ReduceConfig,
  entryHue: number | null,
  includeEntryChange: boolean,
): MonolightHueMetrics {
  let travelAnchor: number | null = entryHue;
  let changeAnchor: number | null = entryHue;
  let changeTime = Number.NEGATIVE_INFINITY;
  let travelDeg = 0;
  let changeCount = 0;
  let cosSum = 0;
  let sinSum = 0;
  let count = 0;

  for (const sample of samples) {
    const hue = normalizeHue(sample.hueDeg);
    if (hue === null) continue;
    const radians = (hue * Math.PI) / 180;
    cosSum += Math.cos(radians);
    sinSum += Math.sin(radians);
    count += 1;

    if (travelAnchor === null) travelAnchor = hue;
    if (travelAnchor !== null) {
      const travelDrift = Math.abs(shortestDelta(travelAnchor, hue));
      if (travelDrift >= config.hueTravelNoiseDeg) {
        travelDeg += travelDrift;
        travelAnchor = hue;
      }
    }

    if (changeAnchor === null) {
      changeAnchor = hue;
      changeTime = sample.time;
      continue;
    }
    const drift = Math.abs(shortestDelta(changeAnchor, hue));
    const cooldownDone =
      includeEntryChange || sample.time - changeTime >= config.hueEventGapSec;
    if (drift >= config.hueChangeThresholdDeg && cooldownDone) {
      changeCount += 1;
      changeAnchor = hue;
      changeTime = sample.time;
    }
  }

  return {
    travelDeg,
    changeCount,
    changesPerMinute: rate(changeCount, spanSeconds(samples)),
    meanDeg: circularMeanDeg(cosSum, sinSum, count),
    stdDevDeg: circularStdDevDeg(cosSum, sinSum, count),
  };
}

/** Dernière teinte chromatique observée avant cette section. */
function previousChromaticHue(
  section: MonolightSectionName,
  observations: readonly MonolightObservation[],
): number | null {
  let hue: number | null = null;
  for (const sample of observations) {
    if (sample.section === section) return hue;
    const observed = normalizeHue(sample.hueDeg);
    if (observed !== null) hue = observed;
  }
  return hue;
}

function whiteShare(samples: readonly MonolightObservation[], litThreshold: number): number {
  let lit = 0;
  let white = 0;
  for (const sample of samples) {
    if (unit(sample.dimmer) <= litThreshold) continue;
    lit += 1;
    if (sample.white) white += 1;
  }
  return lit === 0 ? 0 : white / lit;
}

function whitePunctuationShare(
  samples: readonly MonolightObservation[],
  litThreshold: number,
): number {
  let lit = 0;
  let white = 0;
  for (const sample of samples) {
    if (sample.strobe) continue;
    if (unit(sample.dimmer) <= litThreshold) continue;
    lit += 1;
    if (sample.white) white += 1;
  }
  return lit === 0 ? 0 : white / lit;
}

function whiteStrobeShare(samples: readonly MonolightObservation[]): number {
  let strobe = 0;
  let white = 0;
  for (const sample of samples) {
    if (!sample.strobe) continue;
    strobe += 1;
    if (sample.strobeWhite) white += 1;
  }
  return strobe === 0 ? 0 : white / strobe;
}

function alignmentMetrics(
  peaks: readonly PeakTime[],
  toleranceSec: number,
): MonolightAlignmentMetrics {
  if (peaks.length === 0) {
    return { peaks: 0, onBeatShare: 0, meanOffsetSec: 0, toleranceSec };
  }
  const aligned = peaks.filter((peak) => peak.onBeat).length;
  const finiteOffsets = peaks
    .map((peak) => peak.offsetSec)
    .filter((offset) => Number.isFinite(offset));
  return {
    peaks: peaks.length,
    onBeatShare: aligned / peaks.length,
    meanOffsetSec: finiteOffsets.length === 0 ? 0 : mean(finiteOffsets),
    toleranceSec,
  };
}

function spanSeconds(samples: readonly MonolightObservation[]): number {
  if (samples.length <= 1) return 0;
  return Math.max(0, samples[samples.length - 1]!.time - samples[0]!.time);
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}

function stdDev(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const average = mean(values);
  return Math.sqrt(Math.max(0, mean(values.map((value) => (value - average) ** 2))));
}

function percentile(values: readonly number[], ratio: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function rate(count: number, durationSec: number): number {
  return durationSec > 0 ? count / (durationSec / 60) : 0;
}

function circularMeanDeg(cosSum: number, sinSum: number, count: number): number | null {
  if (count <= 0) return null;
  const angle = Math.atan2(sinSum, cosSum);
  return ((angle * 180) / Math.PI + 360) % 360;
}

function circularStdDevDeg(cosSum: number, sinSum: number, count: number): number | null {
  if (count <= 0) return null;
  const resultant = Math.hypot(cosSum, sinSum) / count;
  if (resultant >= 1) return 0;
  if (resultant <= 1e-12) return 180;
  return Math.min(180, Math.sqrt(-2 * Math.log(resultant)) * (180 / Math.PI));
}

function shortestDelta(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

function normalizeHue(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return ((value % 360) + 360) % 360;
}

function unit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return clamp01(value);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function lerp(from: number, to: number, ratio: number): number {
  return from + (to - from) * clamp01(ratio);
}

function modulo(value: number, divisor: number): number {
  const remainder = value % divisor;
  return remainder < 0 ? remainder + divisor : remainder;
}

function positiveOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function nonNegativeOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
}
