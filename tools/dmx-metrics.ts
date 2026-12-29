/**
 * Mesure de la lumière DMX d'un morceau.
 *
 * Le script rejoue le corpus de mesures, construit une `FrameState` avec les
 * mêmes expressions que `renderFrame`, appelle le directeur, puis décode
 * l'univers obtenu appareil par appareil. Le réducteur pur vit dans
 * `src/core/dmx/metrics.ts` ; ce fichier ne fait que produire les échantillons
 * et formater le rapport.
 *
 *   bun run measure:dmx --label baseline
 *   bun run measure:dmx --label apres-strobe --patch ~/patch.json
 *
 * Aucune constante artistique n'est modifiée ici : le but est de comparer un
 * avant et un après avec les mêmes entrées.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import {
  HAT_DECAY_SEC,
  SNARE_DECAY_SEC,
  buildShowPlan,
  musicalGridAt,
  sceneAt,
  sceneWeight,
  transientAt,
  type ShowPlan,
} from "../src/core/show";
import {
  beatDrive,
  beatStrength,
  sceneAnchor,
  sceneHue,
  variationStrength,
  visibleEnergy,
} from "../src/core/render";
import { cueAt, cueColorAt } from "../src/core/score";
import { createTrackView, type TrackView } from "../src/core/view";
import { chorusIntensityAt, outroStateAt } from "../src/core/lyrics";
import {
  degreesToDmx,
  degreesToDmx16,
  dmxToDegrees,
  dmxToDegrees16,
  leadAngleDeg,
  limitAngleStep,
  smoothAngle,
} from "../src/core/dmx/aim";
import { direct } from "../src/core/dmx/director";
import { fixtureSide } from "../src/core/dmx/kick";
import {
  computeDmxMetrics,
  computeDmxMetricsByCue,
  type DmxCueMetrics,
  type DmxCueWindow,
  type DmxFixtureReading,
  type DmxMetrics,
  type DmxSample,
} from "../src/core/dmx/metrics";
import { createMonolightPatch } from "../src/core/dmx/monolight";
import { createEmptyPatch, parsePatch } from "../src/core/dmx/patch";
import { rigProfile } from "../src/core/dmx/rig";
import { strobeFor, strobeRestWindow } from "../src/core/dmx/strobe";
import { instantiateTemplate, TEMPLATES } from "../src/core/dmx/templates";
import { TUNING } from "../src/core/dmx/tuning";
import type {
  ChannelSlot,
  Fixture,
  Patch,
} from "../src/core/dmx/types";
import type { FrameState } from "../src/core/families/types";
import type { Analysis, RenderSettings } from "../src/types";
import { DEFAULT_SETTINGS } from "../src/types";
import { corpusAnalyses } from "../tests/support/corpus";

const ROOT = resolve(import.meta.dir, "..");
const DMX_FPS = TUNING.dmxRefreshHz;
const DMX_STEP_SEC = 1 / DMX_FPS;

/* -------------------------------------------------------------- corpus */

interface Options {
  label: string;
  out: string;
  patch: string | null;
}

function parseArgs(argv: readonly string[]): Options {
  let label = "baseline";
  let out = "";
  let patch: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--label") label = argv[++index] ?? label;
    else if (arg.startsWith("--label=")) label = arg.slice("--label=".length);
    else if (arg === "--out") out = argv[++index] ?? out;
    else if (arg.startsWith("--out=")) out = arg.slice("--out=".length);
    else if (arg === "--patch") patch = argv[++index] ?? patch;
    else if (arg.startsWith("--patch=")) patch = arg.slice("--patch=".length);
    else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "usage : bun tools/dmx-metrics.ts [--label baseline|avant|apres] [--out fichier.json] [--patch patch.json]\n",
      );
      process.exit(0);
    }
  }
  return {
    label,
    out: out === "" ? join(ROOT, "docs/metrics", `dmx-${label}.json`) : out,
    patch,
  };
}

/* -------------------------------------------------------------- patch */

/**
 * Salle de référence du projet : quatre PAR RGBW aux coins, deux washes
 * mobiles contre les murs latéraux. Elle sert de base comparable tant qu'aucun
 * patch n'est fourni explicitement.
 */
function referencePatch(): Patch {
  const patch = createEmptyPatch();
  const fixtures: Fixture[] = [];
  const corners = [
    { id: "par-1", x: -5, z: 3.5, role: "ambiance" as const },
    { id: "par-2", x: 5, z: 3.5, role: "ambiance" as const },
    { id: "par-3", x: -5, z: -3.5, role: "accent" as const },
    { id: "par-4", x: 5, z: -3.5, role: "accent" as const },
  ];

  for (const corner of corners) {
    const fixture = instantiateTemplate(TEMPLATES[0]!, 1 + fixtures.length * 4, corner.id);
    fixture.placement.position = { x: corner.x, y: 0, z: corner.z };
    fixture.placement.orientation = {
      panZeroDeg: 0,
      tiltZeroDeg: 13.8,
      panRangeDeg: 360,
      tiltRangeDeg: 180,
    };
    fixture.role = corner.role;
    fixtures.push(fixture);
  }

  const washes = [
    { id: "wash-1", x: -5 },
    { id: "wash-2", x: 5 },
  ];
  for (const wash of washes) {
    const fixture = instantiateTemplate(TEMPLATES[1]!, 17 + (fixtures.length - 4) * 9, wash.id);
    fixture.placement.position = { x: wash.x, y: 0, z: 0 };
    fixture.placement.orientation = {
      panZeroDeg: wash.x < 0 ? 90 : -90,
      tiltZeroDeg: 16.7,
      panRangeDeg: 360,
      tiltRangeDeg: 180,
    };
    fixtures.push(fixture);
  }

  return { ...patch, fixtures };
}

function loadPatch(path: string | null): Patch {
  if (path === null) return referencePatch();
  const raw = readFileSync(path, "utf8");
  const result = parsePatch(raw);
  if (!result.ok) throw new Error(`patch invalide : ${result.errors.join(" ; ")}`);
  return result.patch;
}

/* --------------------------------------------------------- état d'image */

/**
 * Construit la frame minimale utile au directeur, avec les mêmes expressions
 * que `renderFrame`. Aucune toile n'est nécessaire : le directeur ne lit que
 * des scalaires et la scène.
 */
function frameStateAt(
  analysis: Analysis,
  plan: ShowPlan,
  view: TrackView,
  settings: RenderSettings,
  time: number,
  frame: number,
): FrameState {
  const outro = outroStateAt(view.analysis.lyrics, time, plan.duration);
  const sortie = outro === null ? 1 : outro.fade;
  const sceneTime =
    outro !== null && outro.fade < 1 ? Math.min(time, Math.max(outro.start, 0)) : time;
  const sceneFrozen = sceneTime !== time;
  const featureTime = sceneFrozen ? sceneTime : time;
  const scene = sceneAt(plan, sceneTime);
  const hard = plan.profile === "hard";
  const dynamic = plan.profile === "dynamic";
  const beat = beatStrength(view, featureTime) * sortie;
  const build = view.buildProgress(featureTime) * sortie;
  const buildNow = view.buildAt(featureTime);
  const lastBeat = view.lastAttackAt(featureTime);
  const lastImpact = view.lastBuildEnd(featureTime);
  const beatAge = lastBeat === -Infinity ? Infinity : featureTime - lastBeat;
  const dropAge = lastImpact === -Infinity ? Infinity : featureTime - lastImpact;
  const beatDriveValue = beatDrive(view, featureTime, view.analysis.builds.length) * sortie;
  const drop = view.buildIntensity(featureTime) * sortie;
  const reduced = settings.reduced;
  const variation = reduced ? 0 : variationStrength(scene, featureTime) * sortie;
  const surge = view.energyTrend(featureTime, 1.2) * sortie;
  const scoreCue = plan.score !== undefined ? cueAt(plan.score, featureTime) : undefined;
  const anchor = sceneAnchor(scene, plan.track);
  const scenePaletteHue = sceneHue(scene, featureTime, drop, variation, reduced, anchor);
  const cueColor = scoreCue !== undefined ? cueColorAt(scoreCue, featureTime) : null;
  const paletteHue = cueColor === "accent" ? scene.palette.accent : scenePaletteHue;
  const paletteAccent = paletteHue === scene.palette.hue ? scene.palette.accent : scene.palette.hue;
  const grid = musicalGridAt(plan, analysis, featureTime);
  const hatHit = transientAt(plan.highAttacks ?? [], featureTime, HAT_DECAY_SEC);
  const snareHit = transientAt(plan.midAttacks ?? [], featureTime, SNARE_DECAY_SEC);

  return {
    t: featureTime,
    width: 1280,
    height: 720,
    dpr: 1,
    scene,
    palette: {
      name: scene.palette.name,
      hue: paletteHue,
      accent: paletteAccent,
      ...(scene.palette.tertiary !== undefined ? { tertiary: scene.palette.tertiary } : {}),
      spread: scene.palette.spread * (0.75 + 0.5 * (0.5 + 0.5 * Math.sin(featureTime * 0.55))),
      saturation: Math.min(1, scene.palette.saturation + drop * 0.16 + variation * 0.1),
      lightness: Math.min(
        hard ? 0.8 : 0.94,
        scene.palette.lightness + drop * 0.14 + variation * 0.06 + beat * 0.07,
      ),
    },
    chorus:
      chorusIntensityAt(view.analysis.lyrics, featureTime, view.analysis.sections) * sortie,
    energy: Math.min(1, visibleEnergy(view.energyAt(featureTime)) * (dynamic ? 1.12 : 1)),
    bass: view.bassAt(featureTime),
    mid: view.midAt(featureTime),
    high: view.highAt(featureTime),
    beat,
    beatPhase: view.beatPhase(featureTime),
    beatIndex: view.beatIndexAt(featureTime),
    beatGap: view.beatGapAt(featureTime),
    beatGapAverage: view.beatGapAverageAt(featureTime),
    ...grid,
    ...(scoreCue !== undefined ? { cue: scoreCue } : {}),
    hat: hatHit.envelope,
    hatAge: hatHit.age,
    snare: snareHit.envelope,
    snareAge: snareHit.age,
    build,
    buildStrength: (buildNow?.strength ?? 0) * sortie,
    drop,
    beatAge,
    dropAge,
    surge,
    intensity:
      scene.intensity *
      settings.intensity *
      (dynamic ? 1.12 : 1) *
      (1 + surge * 0.6 + beatDriveValue * 0.5),
    alpha: sceneFrozen ? 1 : sceneWeight(scene, time),
    reduced,
    hard,
    dynamic,
    live: false,
    quality: 1,
    seed: plan.seed,
    flashes: settings.flashes,
    frame,
  };
}

/* ------------------------------------------------------------ décodage */

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function findChannel(fixture: Fixture, fn: ChannelSlot["fn"]): ChannelSlot | undefined {
  return fixture.channels.find((channel) => channel.fn === fn);
}

/** Lit un canal normalisé, en annulant min, max et inversion du patch. */
function readChannel(univers: Uint8Array, slot: ChannelSlot | undefined): number | null {
  if (slot === undefined) return null;
  const raw = univers[slot.address - 1] ?? 0;
  const min = slot.min ?? 0;
  const max = slot.max ?? 255;
  if (max <= min) return 0;
  const scaled = slot.invert === true ? 255 - raw : raw;
  return clamp01((scaled - min) / (max - min));
}

function readRaw(univers: Uint8Array, slot: ChannelSlot | undefined): number {
  return slot === undefined ? 0 : (univers[slot.address - 1] ?? 0);
}

function readDimmer(univers: Uint8Array, fixture: Fixture): number {
  const dimmer = readChannel(univers, findChannel(fixture, "dimmer"));
  if (dimmer !== null) return dimmer;
  const components = ["rouge", "vert", "bleu", "blanc"] as const;
  return Math.max(...components.map((fn) => readChannel(univers, findChannel(fixture, fn)) ?? 0));
}

function readAngle(
  univers: Uint8Array,
  fixture: Fixture,
  axis: "pan" | "tilt",
): number | null {
  const coarse = findChannel(fixture, axis);
  if (coarse === undefined) return null;
  const fine = findChannel(fixture, axis === "pan" ? "pan-fin" : "tilt-fin");
  const { panZeroDeg, tiltZeroDeg, panRangeDeg, tiltRangeDeg } = fixture.placement.orientation;
  const zeroDeg = axis === "pan" ? panZeroDeg : tiltZeroDeg;
  const rangeDeg = axis === "pan" ? panRangeDeg : tiltRangeDeg;
  const invert = axis === "pan" ? fixture.placement.invert.pan : fixture.placement.invert.tilt;

  if (fine !== undefined) {
    return dmxToDegrees16(readRaw(univers, coarse), readRaw(univers, fine), zeroDeg, rangeDeg, invert);
  }

  const raw = univers[coarse.address - 1] ?? 0;
  const min = coarse.min ?? 0;
  const max = coarse.max ?? 255;
  if (max <= min) return dmxToDegrees(0, zeroDeg, rangeDeg, invert);
  const scaled = coarse.invert === true ? 255 - raw : raw;
  const value = ((scaled - min) / (max - min)) * 255;
  return dmxToDegrees(value, zeroDeg, rangeDeg, invert);
}

/** Teinte déduite des canaux RVB, ou du cran de roue ; `null` si blanche. */
function readHue(univers: Uint8Array, fixture: Fixture): number | null {
  const red = readChannel(univers, findChannel(fixture, "rouge")) ?? 0;
  const green = readChannel(univers, findChannel(fixture, "vert")) ?? 0;
  const blue = readChannel(univers, findChannel(fixture, "bleu")) ?? 0;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);

  // Un mélange quasi achromatique n'a pas de teinte : le strobe blanc et les
  // accents blancs ne doivent pas polluer la variance de couleur.
  if (max - min >= 8 / 255) {
    let hue: number;
    if (max === red) hue = 60 * (((green - blue) / (max - min)) % 6);
    else if (max === green) hue = 60 * ((blue - red) / (max - min) + 2);
    else hue = 60 * ((red - green) / (max - min) + 4);
    return ((hue % 360) + 360) % 360;
  }

  const wheel = findChannel(fixture, "couleur");
  if (wheel !== undefined && fixture.colorWheel !== undefined) {
    const value = readRaw(univers, wheel);
    let nearest = fixture.colorWheel[0];
    for (const stop of fixture.colorWheel) {
      if (Math.abs(stop.slot - value) < Math.abs((nearest?.slot ?? 0) - value)) nearest = stop;
    }
    return nearest?.hue ?? null;
  }

  return null;
}

type MoveAxis = "pan" | "tilt";

const SMOOTHED_AXES: readonly MoveAxis[] = ["pan", "tilt"];

/**
 * Reproduit le lissage de mouvement de `AppDmx`.
 *
 * Le directeur écrit une cible ; le pont navigateur lisse pan et tilt avant de
 * l'envoyer au bus. Mesurer l'univers brut surestimerait donc la vitesse réelle,
 * surtout aux changements de scène. Ce lissage est le même, avec la même
 * constante de temps et les mêmes vitesses maximales.
 */
class MovementSmoother {
  private readonly smoothed = new Map<string, number>();
  private readonly lastTarget = new Map<string, number>();

  apply(univers: Uint8Array, patch: Patch, dtSec: number): void {
    for (const fixture of patch.fixtures) {
      for (const axis of SMOOTHED_AXES) this.axis(univers, fixture, axis, dtSec);
    }
  }

  private axis(univers: Uint8Array, fixture: Fixture, axis: MoveAxis, dtSec: number): void {
    const coarse = findChannel(fixture, axis);
    if (coarse === undefined) return;
    const fine = findChannel(fixture, axis === "pan" ? "pan-fin" : "tilt-fin");
    const { panZeroDeg, tiltZeroDeg, panRangeDeg, tiltRangeDeg } = fixture.placement.orientation;
    const zeroDeg = axis === "pan" ? panZeroDeg : tiltZeroDeg;
    const rangeDeg = axis === "pan" ? panRangeDeg : tiltRangeDeg;
    const invert = axis === "pan" ? fixture.placement.invert.pan : fixture.placement.invert.tilt;
    const maxSpeed =
      axis === "pan" ? TUNING.panMaxSpeedDegPerSec : TUNING.tiltMaxSpeedDegPerSec;

    const index = coarse.address - 1;
    const targetDeg =
      fine === undefined
        ? dmxToDegrees(univers[index] ?? 0, zeroDeg, rangeDeg, invert)
        : dmxToDegrees16(
            univers[index] ?? 0,
            univers[fine.address - 1] ?? 0,
            zeroDeg,
            rangeDeg,
            invert,
          );

    const key = `${fixture.id}:${axis}`;
    const previous = this.smoothed.get(key);
    const previousTarget = this.lastTarget.get(key);
    this.lastTarget.set(key, targetDeg);

    if (previous === undefined) {
      this.smoothed.set(key, targetDeg);
      return;
    }

    const lead = leadAngleDeg(
      targetDeg,
      previousTarget ?? targetDeg,
      dtSec,
      TUNING.smoothTauSec,
      maxSpeed,
    );
    const eased = smoothAngle(previous, lead, dtSec, TUNING.smoothTauSec);
    const next = limitAngleStep(previous, eased, maxSpeed, dtSec);
    this.smoothed.set(key, next);

    if (fine === undefined) {
      univers[index] = clampByte(degreesToDmx(next, zeroDeg, rangeDeg, invert));
      return;
    }
    const pair = degreesToDmx16(next, zeroDeg, rangeDeg, invert);
    univers[index] = clampByte(pair.coarse);
    univers[fine.address - 1] = clampByte(pair.fine);
  }
}

function clampByte(value: number): number {
  return Math.min(255, Math.max(0, value));
}

function sideName(x: number): DmxFixtureReading["side"] {
  const side = fixtureSide(x);
  if (side < 0) return "gauche";
  if (side > 0) return "droite";
  return "centre";
}

/** Décode l'univers d'une frame en lectures par appareil. */
function readUniverse(
  univers: Uint8Array,
  patch: Patch,
  frame: FrameState,
  settings: RenderSettings,
): DmxFixtureReading[] {
  const rig = rigProfile(patch);
  const strobe = strobeFor(frame, settings, rig.mode);
  const readings: DmxFixtureReading[] = [];

  for (const fixture of [...patch.fixtures].sort((left, right) => compareIds(left.id, right.id))) {
    const side = sideName(fixture.placement.position.x);
    const numericSide = fixtureSide(fixture.placement.position.x);
    // On mesure l'événement de strobe du directeur, pas le micro-strobe de temps
    // fort qui laisse le canal matériel allumé presque en continu. C'est cette
    // couche-là que la cadence de repos doit contenir.
    const targeted = strobe.side === 0 || numericSide === 0 || numericSide === strobe.side;
    const strobeActive = strobe.active && !strobe.blackout && targeted;

    // La table de calibration s'applique à la valeur brute du canal telle
    // qu'envoyée sur le câble, sans annuler min, max ni l'inversion du patch.
    const strobeSlot = findChannel(fixture, "strobe");
    const strobeChannelValue =
      strobeSlot === undefined ? null : readRaw(univers, strobeSlot);
    const softwareGateHz =
      strobeSlot === undefined ? (strobeActive ? strobe.frequencyHz : 0) : null;
    readings.push({
      fixtureId: fixture.id,
      side,
      role: fixture.role === "accent" ? "accent" : "ambiance",
      dimmer: readDimmer(univers, fixture),
      strobe: strobeActive ? 1 : 0,
      strobeChannel: strobeChannelValue,
      strobeSoftwareHz: softwareGateHz,
      hueDeg: readHue(univers, fixture),
      panDeg: readAngle(univers, fixture, "pan"),
      tiltDeg: readAngle(univers, fixture, "tilt"),
    });
  }

  return readings;
}

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/* ------------------------------------------------------------ morceau */

interface TrackCueData {
  samples: DmxSample[];
  cues: DmxCueWindow[];
}

/** Fenêtres de cue d'un morceau : scènes, repos planifiés et retraits. */
function cueWindowsFor(plan: ShowPlan): DmxCueWindow[] {
  const cues: DmxCueWindow[] = [];
  for (const scene of plan.scenes) {
    cues.push({
      cue: `${scene.role}-${scene.index + 1}`,
      role: scene.role,
      startSec: scene.start,
      endSec: scene.end,
    });
  }
  plan.rests.forEach((window, index) => {
    cues.push({
      cue: `repos-${index + 1}`,
      role: "repos",
      startSec: window.start,
      endSec: window.end,
    });
  });
  plan.withdrawals.forEach((cue, index) => {
    cues.push({
      cue: `retrait-${index + 1}`,
      role: "retrait",
      startSec: cue.start,
      endSec: cue.end,
    });
  });
  return cues;
}

function trackSamples(analysis: Analysis, patch: Patch): TrackCueData {
  const plan = buildShowPlan(analysis, false);
  const view = createTrackView(analysis);
  const settings = { ...DEFAULT_SETTINGS };
  const smoother = new MovementSmoother();
  const samples: DmxSample[] = [];
  const frameCount = Math.max(0, Math.ceil(analysis.duration * DMX_FPS));

  for (let frame = 0; frame < frameCount; frame += 1) {
    const time = frame * DMX_STEP_SEC;
    const state = frameStateAt(analysis, plan, view, settings, time, frame);
    const univers = direct({ frame: state, settings, patch });
    smoother.apply(univers, patch, DMX_STEP_SEC);
    // Fenêtre de repos du garde-fou : le drop reste autorisé, il ne compte donc
    // pas comme une violation de cadence.
    const dropAllowed =
      Number.isFinite(state.dropAge) &&
      state.dropAge <= TUNING.dropStrobeMinSec + TUNING.dropStrobeSecSpan;
    const resting =
      strobeRestWindow(state.t, state.seed, state.scene.index) && !dropAllowed;

    samples.push({
      time: state.t,
      fixtures: readUniverse(univers, patch, state, settings),
      resting,
    });
  }

  return { samples, cues: cueWindowsFor(plan) };
}

interface TrackDmxReport extends DmxMetrics {
  cues: DmxCueMetrics[];
}

interface CueRoleSummary {
  cues: number;
  meanDimmer: number;
  meanStrobeShare: number;
  meanBlackShare: number;
}

function cueSummary(tracks: ReadonlyArray<TrackDmxReport>): Record<string, CueRoleSummary> {
  const buckets = new Map<string, DmxCueMetrics[]>();
  for (const track of tracks) {
    for (const cue of track.cues) {
      const role = cue.role ?? "sans-rôle";
      const bucket = buckets.get(role) ?? [];
      bucket.push(cue);
      buckets.set(role, bucket);
    }
  }
  const summary: Record<string, CueRoleSummary> = {};
  for (const role of [...buckets.keys()].sort()) {
    const cues = buckets.get(role)!;
    summary[role] = {
      cues: cues.length,
      meanDimmer: mean(cues.map((cue) => cue.dimmerMean)),
      meanStrobeShare: mean(cues.map((cue) => cue.strobeShare)),
      meanBlackShare: mean(cues.map((cue) => cue.blackShare)),
    };
  }
  return summary;
}

/* -------------------------------------------------------------- sortie */

function round6(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 1e6) / 1e6 : 0;
}

function roundMetrics(value: unknown): unknown {
  if (typeof value === "number") return round6(value);
  if (Array.isArray(value)) return value.map(roundMetrics);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>)) {
      out[key] = roundMetrics((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function stableStringify(value: unknown): string {
  const sort = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(sort);
    if (input !== null && typeof input === "object") {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(input as Record<string, unknown>).sort()) {
        out[key] = sort((input as Record<string, unknown>)[key]);
      }
      return out;
    }
    return input;
  };
  return `${JSON.stringify(sort(value), null, 2)}\n`;
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function number(value: number, digits = 2): string {
  return value.toFixed(digits);
}

function printTable(tracks: Record<string, DmxMetrics>): void {
  const header = [
    "morceau".padEnd(24),
    "dimmer".padStart(7),
    "p95".padStart(7),
    "contr.".padStart(7),
    "noir".padStart(7),
    "strobe".padStart(7),
    "ev/min".padStart(7),
    "chgt/min".padStart(8),
    "cont.s".padStart(7),
    "tenue.s".padStart(7),
    "teinte°".padStart(8),
    "vit.moy".padStart(8),
    "vit.max".padStart(8),
    "repos.str".padStart(9),
  ].join(" ");
  process.stdout.write(`${header}\n`);
  process.stdout.write(`${"-".repeat(header.length)}\n`);

  for (const [name, metrics] of Object.entries(tracks)) {
    const line = [
      name.slice(0, 24).padEnd(24),
      number(metrics.dimmerMean).padStart(7),
      number(metrics.dimmerP95).padStart(7),
      number(metrics.dimmerStdDev).padStart(7),
      percent(metrics.blackShare).padStart(7),
      percent(metrics.strobeShare).padStart(7),
      number(metrics.strobeEventsPerMinute, 1).padStart(7),
      number(metrics.strobeFrequencyChangesPerMinute, 1).padStart(8),
      number(metrics.strobeMaxContinuousSec, 2).padStart(7),
      number(metrics.strobeMinHoldSec, 2).padStart(7),
      number(metrics.hueStdDevDeg ?? 0, 1).padStart(8),
      number(metrics.angularSpeedMeanDegPerSec, 1).padStart(8),
      number(metrics.angularSpeedMaxDegPerSec, 1).padStart(8),
      percent(metrics.rest.strobeShare).padStart(9),
    ].join(" ");
    process.stdout.write(`${line}\n`);
  }
}

function printCueSummary(label: string, summary: Record<string, CueRoleSummary>): void {
  process.stdout.write(`\n=== Par cue (${label}) ===\n`);
  const header = [
    "rôle".padEnd(22),
    "cues".padStart(5),
    "dimmer".padStart(7),
    "strobe".padStart(7),
    "noir".padStart(7),
  ].join(" ");
  process.stdout.write(`${header}\n${"-".repeat(header.length)}\n`);
  for (const [role, value] of Object.entries(summary)) {
    const line = [
      role.slice(0, 22).padEnd(22),
      String(value.cues).padStart(5),
      number(value.meanDimmer).padStart(7),
      percent(value.meanStrobeShare).padStart(7),
      percent(value.meanBlackShare).padStart(7),
    ].join(" ");
    process.stdout.write(`${line}\n`);
  }
}

function aggregateFor(values: readonly DmxMetrics[]): Record<string, number> {
  return {
    trackCount: values.length,
    meanDimmer: round6(mean(values.map((value) => value.dimmerMean))),
    meanDimmerStdDev: round6(mean(values.map((value) => value.dimmerStdDev))),
    meanBlackShare: round6(mean(values.map((value) => value.blackShare))),
    meanStrobeShare: round6(mean(values.map((value) => value.strobeShare))),
    meanStrobeEventsPerMinute: round6(mean(values.map((value) => value.strobeEventsPerMinute))),
    meanStrobeFrequencyChangesPerMinute: round6(
      mean(values.map((value) => value.strobeFrequencyChangesPerMinute)),
    ),
    maxStrobeContinuousSec: round6(
      values.length === 0 ? 0 : Math.max(...values.map((value) => value.strobeMaxContinuousSec)),
    ),
    minStrobeHoldSec: round6(
      minPositive(values.map((value) => value.strobeMinHoldSec)),
    ),
    meanStrobeHardwareFrequencyChangesPerMinute: round6(
      mean(values.map((value) => value.strobeHardware.frequencyChangesPerMinute)),
    ),
    maxStrobeHardwareContinuousSec: round6(
      values.length === 0
        ? 0
        : Math.max(...values.map((value) => value.strobeHardware.maxContinuousSec)),
    ),
    minStrobeHardwareHoldSec: round6(
      minPositive(values.map((value) => value.strobeHardware.minHoldSec)),
    ),
    meanStrobeSoftwareFrequencyChangesPerMinute: round6(
      mean(values.map((value) => value.strobeSoftware.frequencyChangesPerMinute)),
    ),
    maxStrobeSoftwareContinuousSec: round6(
      values.length === 0
        ? 0
        : Math.max(...values.map((value) => value.strobeSoftware.maxContinuousSec)),
    ),
    minStrobeSoftwareHoldSec: round6(
      minPositive(values.map((value) => value.strobeSoftware.minHoldSec)),
    ),
    meanHueStdDevDeg: round6(mean(values.map((value) => value.hueStdDevDeg ?? 0))),
    meanAngularSpeedDegPerSec: round6(mean(values.map((value) => value.angularSpeedMeanDegPerSec))),
    maxAngularSpeedDegPerSec: round6(
      values.length === 0 ? 0 : Math.max(...values.map((value) => value.angularSpeedMaxDegPerSec)),
    ),
    meanRestStrobeShare: round6(mean(values.map((value) => value.rest.strobeShare))),
    meanRestShare: round6(
      mean(values.map((value) => (value.durationSec > 0 ? value.rest.durationSec / value.durationSec : 0))),
    ),
  };
}

/* ---------------------------------------------------------------- main */

const options = parseArgs(process.argv.slice(2));
const patch = loadPatch(options.patch);
const monoPatch = patch.fixtures.length === 1 ? patch : createMonolightPatch();
const analyses = corpusAnalyses();
const tracks: Record<string, TrackDmxReport> = {};
const mono: Record<string, TrackDmxReport> = {};

process.stderr.write(`mesure DMX à ${DMX_FPS} Hz sur ${analyses.length} morceaux\n`);
for (const { name, analysis } of analyses) {
  const multiData = trackSamples(analysis, patch);
  const multiMetrics = computeDmxMetrics(multiData.samples);
  tracks[name] = {
    ...multiMetrics,
    cues: computeDmxMetricsByCue(multiData.samples, multiData.cues),
  };

  const monoData = trackSamples(analysis, monoPatch);
  const monoMetrics = computeDmxMetrics(monoData.samples);
  mono[name] = {
    ...monoMetrics,
    cues: computeDmxMetricsByCue(monoData.samples, monoData.cues),
  };
  process.stderr.write(`mesuré : ${name}\n`);
}

const values = Object.values(tracks);
const monoValues = Object.values(mono);
const aggregate = {
  ...aggregateFor(values),
  cues: cueSummary(values),
  mono: {
    ...aggregateFor(monoValues),
    cues: cueSummary(monoValues),
  },
};

const payload = {
  label: options.label,
  harness: "tools/dmx-metrics.ts",
  fps: DMX_FPS,
  patch: {
    source: options.patch ?? "reference",
    fixtures: patch.fixtures.length,
    monoFixtures: monoPatch.fixtures.length,
  },
  corpus: { tracks: analyses.length },
  tools: { bun: Bun.version, node: process.version },
  tracks,
  mono,
  aggregate,
};

mkdirSync(dirname(options.out), { recursive: true });
writeFileSync(options.out, stableStringify(roundMetrics(payload)), "utf8");
printTable(tracks);
printCueSummary("multi", aggregate.cues);
printCueSummary("mono", aggregate.mono.cues);
process.stdout.write(`\n${options.out}\n`);

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function minPositive(values: readonly number[]): number {
  const positives = values.filter((value) => value > 0);
  return positives.length === 0 ? 0 : Math.min(...positives);
}
