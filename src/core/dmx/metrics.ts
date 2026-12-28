/**
 * Métriques de lumière DMX, réducteur pur.
 *
 * Le directeur produit un univers d'octets ; ce module ne connaît ni le patch
 * ni le bus. Il reçoit des lectures déjà décodées (dimmer, strobe, teinte,
 * angles) et les réduit en indicateurs comparables d'un morceau à l'autre.
 *
 * Aucun état n'est conservé entre deux appels, aucune horloge n'est lue :
 * mêmes échantillons ⇒ mêmes métriques. Les valeurs non finies sont neutralisées
 * pour qu'une mesure aberrante ne contamine jamais le reste du rapport.
 */

import { strobeDmxFrequencyHz } from "./strobe";

export type DmxSide = "gauche" | "centre" | "droite";

/** Une lecture d'appareil à un instant donné. */
export interface DmxFixtureReading {
  /** Identifiant stable du patch. */
  fixtureId: string;
  side: DmxSide;
  role: "ambiance" | "accent";
  /** Intensité du dimmer, 0..1. */
  dimmer: number;
  /** Activité strobe, 0..1. Zéro quand l'appareil ne strobe pas. */
  strobe: number;
  /**
   * Valeur brute du canal strobe matériel, 0..255, ou `null` si l'appareil
   * n'a pas de canal strobe. Sert à mesurer la fréquence réellement émise.
   */
  strobeChannel?: number | null;
  /**
   * Fréquence demandée par le gate strobe logiciel, en hertz, ou `null` quand
   * le gate est fermé. Absente pour un appareil piloté par canal matériel.
   */
  strobeSoftwareHz?: number | null;
  /** Teinte effective en degrés, `null` si la lumière est blanche ou inconnue. */
  hueDeg?: number | null;
  /** Pan mécanique en degrés, `null` pour un appareil fixe. */
  panDeg?: number | null;
  /** Tilt mécanique en degrés, `null` pour un appareil fixe. */
  tiltDeg?: number | null;
}

/** Une image de mesures, à un instant musical. */
export interface DmxSample {
  /** Position de lecture, en secondes. */
  time: number;
  fixtures: readonly DmxFixtureReading[];
  /**
   * Vrai quand le directeur impose une fenêtre de repos (hors drop) : le strobe
   * doit y rester éteint. Absent vaut faux.
   */
  resting?: boolean;
}

export interface DmxMetricsOptions {
  /** Seuil sous lequel la salle est considérée noire, 0..1. Défaut 0,02. */
  blackThreshold?: number;
  /** Seuil d'activité du strobe, 0..1. Défaut 0,01. */
  strobeThreshold?: number;
  /** Silence minimal qui sépare deux événements de strobe, en secondes. Défaut 0,15. */
  eventGapSec?: number;
  /** Taille des fenêtres temporelles du rapport, en secondes. Défaut 10. */
  windowSec?: number;
}

/** Stabilité d'un signal strobe : fréquence, continuité et tenue. */
export interface DmxStrobeTimingMetrics {
  /** Nombre de changements de fréquence active par minute. */
  frequencyChangesPerMinute: number;
  /** Plus longue plage de strobe actif continu, en secondes. */
  maxContinuousSec: number;
  /** Plus courte tenue d'une fréquence active avant changement, en secondes. */
  minHoldSec: number;
}

export interface DmxFixtureMetrics {
  fixtureId: string;
  side: DmxSide;
  role: "ambiance" | "accent";
  frames: number;
  dimmerMean: number;
  dimmerP95: number;
  dimmerStdDev: number;
  /** Part des images où l'appareil est sous le seuil de noir. */
  blackShare: number;
  /** Part des images où l'appareil strobe. */
  strobeShare: number;
  /** Nombre d'événements de strobe par minute. */
  strobeEventsPerMinute: number;
  strobeEventCount: number;
  /** Changements de fréquence strobe par minute, sur le canal émis. */
  strobeFrequencyChangesPerMinute: number;
  /** Plus longue plage de strobe continu, en secondes. */
  strobeMaxContinuousSec: number;
  /** Plus courte tenue de fréquence strobe avant changement, en secondes. */
  strobeMinHoldSec: number;
  /** Même mesure sur le canal strobe matériel. */
  strobeHardware: DmxStrobeTimingMetrics;
  /** Même mesure sur le gate strobe logiciel. */
  strobeSoftware: DmxStrobeTimingMetrics;
  /** Écart-type circulaire de la teinte, en degrés. `null` sans teinte mesurée. */
  hueStdDevDeg: number | null;
  /** Vitesse angulaire moyenne, en degrés par seconde. */
  angularSpeedMeanDegPerSec: number;
  /** Pointe de vitesse angulaire, en degrés par seconde. */
  angularSpeedMaxDegPerSec: number;
}

export interface DmxSideMetrics {
  frames: number;
  dimmerMean: number;
  blackShare: number;
  strobeShare: number;
}

export interface DmxWindowMetrics {
  startSec: number;
  endSec: number;
  frames: number;
  dimmerMean: number;
  dimmerP95: number;
  blackShare: number;
  strobeShare: number;
}

export interface DmxRestMetrics {
  frames: number;
  /** Durée cumulée du repos, en secondes. */
  durationSec: number;
  dimmerMean: number;
  blackShare: number;
  /** Part du repos où le strobe est actif : à zéro en théorie. */
  strobeShare: number;
}

/** Fenêtre de cue dramaturgique (scène, repos ou retrait) à mesurer. */
export interface DmxCueWindow {
  /** Nom stable du cue dans le morceau. */
  cue: string;
  /** Rôle du cue (rôle de scène, `repos`, `retrait`…). */
  role?: string;
  /** Début inclus, en secondes. */
  startSec: number;
  /** Fin exclue, en secondes. */
  endSec: number;
}

export interface DmxCueMetrics extends DmxMetrics {
  cue: string;
  role: string | null;
  startSec: number;
  endSec: number;
}

export interface DmxMetrics {
  sampledFrames: number;
  durationSec: number;
  fixtureCount: number;
  /** Moyenne temporelle du dimmer moyen de la salle. */
  dimmerMean: number;
  dimmerP95: number;
  /** Écart-type temporel du dimmer moyen : le contraste de la salle. */
  dimmerStdDev: number;
  /** Part des images où la salle est sous le seuil de noir. */
  blackShare: number;
  /** Part des images où au moins un appareil strobe. */
  strobeShare: number;
  strobeEventsPerMinute: number;
  strobeEventCount: number;
  /** Changements de fréquence strobe par minute, sur le canal émis. */
  strobeFrequencyChangesPerMinute: number;
  /** Plus longue plage de strobe continu, en secondes. */
  strobeMaxContinuousSec: number;
  /** Plus courte tenue de fréquence strobe avant changement, en secondes. */
  strobeMinHoldSec: number;
  /** Mêmes mesures lues sur le canal strobe matériel des appareils qui en ont un. */
  strobeHardware: DmxStrobeTimingMetrics;
  /** Mêmes mesures lues sur le gate strobe logiciel des appareils sans canal. */
  strobeSoftware: DmxStrobeTimingMetrics;
  /** Écart-type circulaire de toutes les teintes mesurées, en degrés. */
  hueStdDevDeg: number | null;
  /** Moyenne des vitesses moyennes des appareils, en degrés par seconde. */
  angularSpeedMeanDegPerSec: number;
  /** Plus grande pointe observée sur un appareil, en degrés par seconde. */
  angularSpeedMaxDegPerSec: number;
  rest: DmxRestMetrics;
  sides: Record<DmxSide, DmxSideMetrics>;
  fixtures: DmxFixtureMetrics[];
  windows: DmxWindowMetrics[];
}

interface StrobePoint {
  time: number;
  frequencyHz: number;
}

interface FixtureAccumulator {
  fixtureId: string;
  side: DmxSide;
  role: "ambiance" | "accent";
  dimmers: number[];
  hardwareStrobe: StrobePoint[];
  softwareStrobe: StrobePoint[];
  strobeShareSum: number;
  strobeEventCount: number;
  lastStrobeTime: number | null;
  hueCos: number;
  hueSin: number;
  hueCount: number;
  speedTotalDeg: number;
  speedTimeSec: number;
  speedMaxDegPerSec: number;
  previousTime: number | null;
  previousPanDeg: number | null;
  previousTiltDeg: number | null;
}

interface WindowAccumulator {
  frames: number;
  dimmers: number[];
  blackFrames: number;
  strobeFrames: number;
}

const DEFAULT_BLACK_THRESHOLD = 0.02;
const DEFAULT_STROBE_THRESHOLD = 0.01;
const DEFAULT_EVENT_GAP_SEC = 0.15;
const DEFAULT_WINDOW_SEC = 10;

/** Réduit les échantillons d'un morceau en métriques de lumière. */
export function computeDmxMetrics(
  samples: readonly DmxSample[],
  options: DmxMetricsOptions = {},
): DmxMetrics {
  const blackThreshold = unitOption(options.blackThreshold, DEFAULT_BLACK_THRESHOLD);
  const strobeThreshold = unitOption(options.strobeThreshold, DEFAULT_STROBE_THRESHOLD);
  const eventGapSec = nonNegativeOption(options.eventGapSec, DEFAULT_EVENT_GAP_SEC);
  const windowSec = positiveOption(options.windowSec, DEFAULT_WINDOW_SEC);

  const ordered = orderSamples(samples);
  const fixtures = new Map<string, FixtureAccumulator>();
  const roomDimmers: number[] = [];
  const roomTimes: number[] = [];
  const roomStrobe: boolean[] = [];
  const sideDimmers: Record<DmxSide, number[]> = { gauche: [], centre: [], droite: [] };
  const sideStrobe: Record<DmxSide, boolean[]> = { gauche: [], centre: [], droite: [] };
  const roomHardwareStrobe: StrobePoint[] = [];
  const roomSoftwareStrobe: StrobePoint[] = [];
  const roomSelectedStrobe: StrobePoint[] = [];
  const restDimmers: number[] = [];
  const restStrobe: boolean[] = [];
  const windows = new Map<number, WindowAccumulator>();

  let roomCos = 0;
  let roomSin = 0;
  let roomHueCount = 0;
  let lastRoomStrobeTime: number | null = null;
  let roomStrobeEventCount = 0;
  let firstTime = Number.POSITIVE_INFINITY;
  let lastTime = Number.NEGATIVE_INFINITY;

  for (const sample of ordered) {
    const time = sample.time;
    firstTime = Math.min(firstTime, time);
    lastTime = Math.max(lastTime, time);
    roomTimes.push(time);

    const dimmers = sample.fixtures.map((reading) => unit(reading.dimmer));
    const roomDimmer = mean(dimmers);
    roomDimmers.push(roomDimmer);

    const resting = sample.resting === true;
    if (resting) restDimmers.push(roomDimmer);

    let anyStrobe = false;
    let sampleHardwareHz = 0;
    let hasHardwareSample = false;
    let sampleSoftwareHz = 0;
    let hasSoftwareSample = false;
    let sampleSelectedHz = 0;
    const sideValues: Record<DmxSide, number[]> = { gauche: [], centre: [], droite: [] };
    const sideActive: Record<DmxSide, boolean> = { gauche: false, centre: false, droite: false };

    for (const reading of sample.fixtures) {
      const side = reading.side;
      const dimmer = unit(reading.dimmer);
      const strobe = unit(reading.strobe);
      const active = strobe >= strobeThreshold;
      const hasHardwareChannel =
        reading.strobeChannel !== undefined && reading.strobeChannel !== null;
      const hardwareChannel = hasHardwareChannel
        ? clampByte(reading.strobeChannel as number)
        : null;
      const hardwareHz =
        hardwareChannel === null ? null : strobeDmxFrequencyHz(hardwareChannel);
      const softwareHz = softwareFrequencyFor(reading, strobeThreshold, hasHardwareChannel);
      const hue = normalizeHue(reading.hueDeg);
      const pan = finiteAngle(reading.panDeg);
      const tilt = finiteAngle(reading.tiltDeg);

      sideValues[side].push(dimmer);
      if (active) {
        sideActive[side] = true;
        anyStrobe = true;
      }

      if (hue !== null) {
        const radians = (hue * Math.PI) / 180;
        roomCos += Math.cos(radians);
        roomSin += Math.sin(radians);
        roomHueCount += 1;
      }

      let fixture = fixtures.get(reading.fixtureId);
      if (fixture === undefined) {
        fixture = {
          fixtureId: reading.fixtureId,
          side,
          role: reading.role,
          dimmers: [],
          hardwareStrobe: [],
          softwareStrobe: [],
          strobeShareSum: 0,
          strobeEventCount: 0,
          lastStrobeTime: null,
          hueCos: 0,
          hueSin: 0,
          hueCount: 0,
          speedTotalDeg: 0,
          speedTimeSec: 0,
          speedMaxDegPerSec: 0,
          previousTime: null,
          previousPanDeg: null,
          previousTiltDeg: null,
        };
        fixtures.set(reading.fixtureId, fixture);
      }

      fixture.dimmers.push(dimmer);
      if (hardwareHz !== null) {
        fixture.hardwareStrobe.push({ time, frequencyHz: hardwareHz });
        sampleHardwareHz = Math.max(sampleHardwareHz, hardwareHz);
        hasHardwareSample = true;
      }
      if (softwareHz !== null) {
        fixture.softwareStrobe.push({ time, frequencyHz: softwareHz });
        sampleSoftwareHz = Math.max(sampleSoftwareHz, softwareHz);
        hasSoftwareSample = true;
      }
      sampleSelectedHz = Math.max(
        sampleSelectedHz,
        hardwareHz ?? softwareHz ?? 0,
      );
      fixture.strobeShareSum += active ? 1 : 0;
      if (active) {
        if (fixture.lastStrobeTime === null || time - fixture.lastStrobeTime > eventGapSec) {
          fixture.strobeEventCount += 1;
        }
        fixture.lastStrobeTime = time;
      }

      if (hue !== null) {
        const radians = (hue * Math.PI) / 180;
        fixture.hueCos += Math.cos(radians);
        fixture.hueSin += Math.sin(radians);
        fixture.hueCount += 1;
      }

      accumulateSpeed(fixture, time, pan, tilt);
    }

    if (anyStrobe) {
      if (lastRoomStrobeTime === null || time - lastRoomStrobeTime > eventGapSec) {
        roomStrobeEventCount += 1;
      }
      lastRoomStrobeTime = time;
    }
    roomStrobe.push(anyStrobe);
    if (resting) restStrobe.push(anyStrobe);
    if (hasHardwareSample) {
      roomHardwareStrobe.push({ time, frequencyHz: sampleHardwareHz });
    }
    if (hasSoftwareSample) {
      roomSoftwareStrobe.push({ time, frequencyHz: sampleSoftwareHz });
    }
    roomSelectedStrobe.push({ time, frequencyHz: sampleSelectedHz });

    for (const side of SIDES) {
      if (sideValues[side].length === 0) continue;
      const sideDimmer = mean(sideValues[side]);
      sideDimmers[side].push(sideDimmer);
      sideStrobe[side].push(sideActive[side]);
    }

    const bucket = Math.floor((time - (firstTime === Number.POSITIVE_INFINITY ? time : firstTime)) / windowSec);
    const window = windows.get(bucket) ?? { frames: 0, dimmers: [], blackFrames: 0, strobeFrames: 0 };
    window.frames += 1;
    window.dimmers.push(roomDimmer);
    if (roomDimmer <= blackThreshold) window.blackFrames += 1;
    if (anyStrobe) window.strobeFrames += 1;
    windows.set(bucket, window);
  }

  const frames = ordered.length;
  const durationSec = frames <= 1 ? 0 : Math.max(0, lastTime - firstTime);
  const minutes = durationSec > 0 ? durationSec / 60 : 0;
  const restDurationSec = restingDuration(ordered);

  const fixtureMetrics = [...fixtures.values()]
    .sort((left, right) => compareIds(left.fixtureId, right.fixtureId))
    .map((fixture) => fixtureMetricsFor(fixture, minutes, durationSec, blackThreshold));
  const selectedTiming = strobeTimingFor(roomSelectedStrobe, durationSec);

  const angularMean =
    fixtureMetrics.length === 0
      ? 0
      : mean(fixtureMetrics.map((fixture) => fixture.angularSpeedMeanDegPerSec));
  const angularMax =
    fixtureMetrics.length === 0
      ? 0
      : Math.max(...fixtureMetrics.map((fixture) => fixture.angularSpeedMaxDegPerSec));

  return {
    sampledFrames: frames,
    durationSec,
    fixtureCount: fixtures.size,
    dimmerMean: mean(roomDimmers),
    dimmerP95: percentile(roomDimmers, 0.95),
    dimmerStdDev: stdDev(roomDimmers),
    blackShare: share(roomDimmers.filter((value) => value <= blackThreshold).length, frames),
    strobeShare: share(roomStrobe.filter(Boolean).length, frames),
    strobeEventsPerMinute: rate(roomStrobeEventCount, minutes),
    strobeEventCount: roomStrobeEventCount,
    strobeFrequencyChangesPerMinute: selectedTiming.frequencyChangesPerMinute,
    strobeMaxContinuousSec: selectedTiming.maxContinuousSec,
    strobeMinHoldSec: selectedTiming.minHoldSec,
    strobeHardware: strobeTimingFor(roomHardwareStrobe, durationSec),
    strobeSoftware: strobeTimingFor(roomSoftwareStrobe, durationSec),
    hueStdDevDeg: circularStdDevDeg(roomCos, roomSin, roomHueCount),
    angularSpeedMeanDegPerSec: angularMean,
    angularSpeedMaxDegPerSec: angularMax,
    rest: {
      frames: restDimmers.length,
      durationSec: restDurationSec,
      dimmerMean: mean(restDimmers),
      blackShare: share(restDimmers.filter((value) => value <= blackThreshold).length, restDimmers.length),
      strobeShare: share(restStrobe.filter(Boolean).length, restDimmers.length),
    },
    sides: {
      gauche: sideMetricsFor(sideDimmers.gauche, sideStrobe.gauche, blackThreshold),
      centre: sideMetricsFor(sideDimmers.centre, sideStrobe.centre, blackThreshold),
      droite: sideMetricsFor(sideDimmers.droite, sideStrobe.droite, blackThreshold),
    },
    fixtures: fixtureMetrics,
    windows: windowMetrics(windows, firstTime, windowSec),
  };
}

/**
 * Réduit chaque fenêtre de cue séparément, dans l'ordre chronologique.
 *
 * Une fenêtre est demi-ouverte `[startSec, endSec)` : une image posée pile sur
 * une frontière appartient au cue qui commence. Un cue sans image produit des
 * zéros lisibles, jamais un NaN.
 */
export function computeDmxMetricsByCue(
  samples: readonly DmxSample[],
  cues: readonly DmxCueWindow[],
  options: DmxMetricsOptions = {},
): DmxCueMetrics[] {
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
      const sliced = samples.filter(
        (sample) =>
          Number.isFinite(sample.time) && sample.time >= startSec && sample.time < endSec,
      );
      return {
        cue: cue.cue,
        role: cue.role ?? null,
        startSec,
        endSec,
        ...computeDmxMetrics(sliced, options),
      };
    });
}

const SIDES: readonly DmxSide[] = ["gauche", "centre", "droite"];

/** Trie une copie par temps, sans modifier l'entrée ; les temps non finis sont écartés. */
function orderSamples(samples: readonly DmxSample[]): DmxSample[] {
  return samples
    .map((sample, index) => ({ sample, index }))
    .filter((entry) => Number.isFinite(entry.sample.time))
    .sort((left, right) => left.sample.time - right.sample.time || left.index - right.index)
    .map((entry) => entry.sample);
}

function accumulateSpeed(
  fixture: FixtureAccumulator,
  time: number,
  panDeg: number | null,
  tiltDeg: number | null,
): void {
  const previousTime = fixture.previousTime;
  const previousPan = fixture.previousPanDeg;
  const previousTilt = fixture.previousTiltDeg;
  fixture.previousTime = time;
  fixture.previousPanDeg = panDeg;
  fixture.previousTiltDeg = tiltDeg;
  if (previousTime === null || panDeg === null || tiltDeg === null) return;
  if (previousPan === null || previousTilt === null) return;

  const dt = time - previousTime;
  if (!(dt > 0)) return;

  const panDelta = shortestAngleDelta(panDeg - previousPan);
  const tiltDelta = tiltDeg - previousTilt;
  const distance = Math.hypot(panDelta, tiltDelta);
  const speed = distance / dt;
  if (!Number.isFinite(speed)) return;

  fixture.speedTotalDeg += distance;
  fixture.speedTimeSec += dt;
  fixture.speedMaxDegPerSec = Math.max(fixture.speedMaxDegPerSec, speed);
}

function fixtureMetricsFor(
  fixture: FixtureAccumulator,
  minutes: number,
  durationSec: number,
  blackThreshold: number,
): DmxFixtureMetrics {
  const frames = fixture.dimmers.length;
  const hardware = strobeTimingFor(fixture.hardwareStrobe, durationSec);
  const software = strobeTimingFor(fixture.softwareStrobe, durationSec);
  const selected = fixture.hardwareStrobe.length > 0 ? hardware : software;
  return {
    fixtureId: fixture.fixtureId,
    side: fixture.side,
    role: fixture.role,
    frames,
    dimmerMean: mean(fixture.dimmers),
    dimmerP95: percentile(fixture.dimmers, 0.95),
    dimmerStdDev: stdDev(fixture.dimmers),
    blackShare: share(fixture.dimmers.filter((value) => value <= blackThreshold).length, frames),
    strobeShare: share(fixture.strobeShareSum, frames),
    strobeEventsPerMinute: rate(fixture.strobeEventCount, minutes),
    strobeEventCount: fixture.strobeEventCount,
    strobeFrequencyChangesPerMinute: selected.frequencyChangesPerMinute,
    strobeMaxContinuousSec: selected.maxContinuousSec,
    strobeMinHoldSec: selected.minHoldSec,
    strobeHardware: hardware,
    strobeSoftware: software,
    hueStdDevDeg: circularStdDevDeg(fixture.hueCos, fixture.hueSin, fixture.hueCount),
    angularSpeedMeanDegPerSec:
      fixture.speedTimeSec > 0 ? fixture.speedTotalDeg / fixture.speedTimeSec : 0,
    angularSpeedMaxDegPerSec: fixture.speedMaxDegPerSec,
  };
}

function sideMetricsFor(
  dimmers: number[],
  strobe: boolean[],
  blackThreshold: number,
): DmxSideMetrics {
  const frames = dimmers.length;
  return {
    frames,
    dimmerMean: mean(dimmers),
    blackShare: share(dimmers.filter((value) => value <= blackThreshold).length, frames),
    strobeShare: share(strobe.filter(Boolean).length, frames),
  };
}

function windowMetrics(
  windows: Map<number, WindowAccumulator>,
  firstTime: number,
  windowSec: number,
): DmxWindowMetrics[] {
  if (!Number.isFinite(firstTime)) return [];
  return [...windows.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([bucket, window]) => {
      const startSec = firstTime + bucket * windowSec;
      return {
        startSec,
        endSec: startSec + windowSec,
        frames: window.frames,
        dimmerMean: mean(window.dimmers),
        dimmerP95: percentile(window.dimmers, 0.95),
        blackShare: share(window.blackFrames, window.frames),
        strobeShare: share(window.strobeFrames, window.frames),
      };
    });
}

/** Durée cumulée des fenêtres de repos, mesurée entre échantillons consécutifs. */
function restingDuration(samples: readonly DmxSample[]): number {
  let total = 0;
  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1]!;
    const current = samples[index]!;
    if (previous.resting !== true || current.resting !== true) continue;
    const dt = current.time - previous.time;
    if (dt > 0 && Number.isFinite(dt)) total += dt;
  }
  return total;
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(255, Math.max(0, Math.round(value)));
}

function softwareFrequencyFor(
  reading: DmxFixtureReading,
  strobeThreshold: number,
  hasHardwareChannel: boolean,
): number | null {
  const explicit = reading.strobeSoftwareHz;
  if (explicit !== undefined && explicit !== null) {
    return Number.isFinite(explicit) && explicit > 0 ? explicit : 0;
  }
  if (hasHardwareChannel) return null;
  if (unit(reading.strobe) >= strobeThreshold) return 1;
  return 0;
}

function strobeTimingFor(
  points: readonly StrobePoint[],
  durationSec: number,
): DmxStrobeTimingMetrics {
  const minutes = durationSec > 0 ? durationSec / 60 : 0;
  let changes = 0;
  let lastFrequency: number | null = null;
  let holdStart = 0;
  let lastActiveTime: number | null = null;
  let minHold: number | null = null;
  let runStart: number | null = null;
  let runEnd = 0;
  let maxContinuous = 0;

  for (const point of points) {
    if (!(point.frequencyHz > 0)) {
      if (runStart !== null) {
        maxContinuous = Math.max(maxContinuous, runEnd - runStart);
        runStart = null;
      }
      continue;
    }
    if (runStart === null) {
      runStart = point.time;
      runEnd = point.time;
    } else {
      runEnd = point.time;
    }
    lastActiveTime = point.time;
    if (lastFrequency === null) {
      lastFrequency = point.frequencyHz;
      holdStart = point.time;
      continue;
    }
    if (point.frequencyHz !== lastFrequency) {
      const hold = point.time - holdStart;
      minHold = minHold === null ? hold : Math.min(minHold, hold);
      changes += 1;
      lastFrequency = point.frequencyHz;
      holdStart = point.time;
    }
  }
  if (runStart !== null) maxContinuous = Math.max(maxContinuous, runEnd - runStart);
  // La dernière fréquence tenue avant la fin du morceau compte aussi comme
  // tenue : un changement juste avant la fin ne doit pas passer sous silence.
  if (lastFrequency !== null && lastActiveTime !== null) {
    const finalHold = lastActiveTime - holdStart;
    minHold = minHold === null ? finalHold : Math.min(minHold, finalHold);
  }

  return {
    frequencyChangesPerMinute: rate(changes, minutes),
    maxContinuousSec: maxContinuous,
    minHoldSec: minHold ?? 0,
  };
}

function unit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function normalizeHue(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return ((value % 360) + 360) % 360;
}

function finiteAngle(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return value;
}

function shortestAngleDelta(delta: number): number {
  return (((delta % 360) + 540) % 360) - 180;
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}

function percentile(values: readonly number[], ratio: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function stdDev(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const average = mean(values);
  const variance = mean(values.map((value) => (value - average) ** 2));
  return Math.sqrt(Math.max(0, variance));
}

/**
 * Écart-type circulaire d'un ensemble de teintes.
 *
 * `R` est la longueur du vecteur moyen : 1 pour une teinte constante, 0 pour
 * des teintes uniformément réparties. La formule renvoie l'écart-type en degrés,
 * plafonné à 180 pour qu'un tour complet reste une valeur finie et lisible.
 */
function circularStdDevDeg(cosSum: number, sinSum: number, count: number): number | null {
  if (count <= 0) return null;
  const resultant = Math.hypot(cosSum, sinSum) / count;
  if (resultant >= 1) return 0;
  if (resultant <= 1e-12) return 180;
  return Math.min(180, Math.sqrt(-2 * Math.log(resultant)) * (180 / Math.PI));
}

function share(count: number, total: number): number {
  return total <= 0 ? 0 : count / total;
}

function rate(count: number, minutes: number): number {
  return minutes > 0 ? count / minutes : 0;
}

function unitOption(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

function nonNegativeOption(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) return fallback;
  return value;
}

function positiveOption(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return value;
}

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
