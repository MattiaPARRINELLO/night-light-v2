/**
 * Entrée navigateur du rendu headless, bundlée par `headless_render.ts`.
 *
 * Ce fichier n'est pas un test : il est compilé pour Chromium headless et
 * expose une petite API synchrone sur `globalThis.__nightlight`. Il permet de
 * rendre une image réelle (vrai canvas) et de comparer des pixels, sans jamais
 * toucher à l'application ni au rendu de production.
 */

import { renderFrame } from "../../src/core/render";
import type { HazeLayer, HazeTarget } from "../../src/core/families";
import { buildShowPlan, type ShowPlan } from "../../src/core/show";
import { TrackView } from "../../src/core/view";
import type { Analysis, RenderSettings } from "../../src/types";
import { whitePixels } from "./saturation";

interface SetupPayload {
  analysis: Analysis;
  /** Plan réduit (`prefers-reduced-motion`). */
  reduced: boolean;
  /** Profil forcé, pour capturer le mode concert. */
  hard?: "auto" | "dynamic" | "on" | "off";
  /** Force toutes les scènes sur une famille, pour l'inspection visuelle. */
  family?: string;
  width: number;
  height: number;
  dpr: number;
  quality: number;
  settings: RenderSettings;
  reducedMotion: boolean;
  /** Active les deux nappes de fumée de production (flou inclus). */
  haze?: boolean;
}

interface Session {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  view: TrackView;
  plan: ShowPlan;
  setup: SetupPayload;
  haze?: HazeTarget;
}

interface DrawTarget {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

let session: Session | null = null;

function createTarget(setup: SetupPayload): DrawTarget {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(setup.width * setup.dpr));
  canvas.height = Math.max(1, Math.round(setup.height * setup.dpr));
  const ctx = canvas.getContext("2d", { alpha: false });
  if (ctx === null) throw new Error("canvas 2d indisponible");
  return { canvas, ctx };
}

function draw(
  target: DrawTarget,
  setup: SetupPayload,
  view: TrackView,
  plan: ShowPlan,
  time: number,
  frame: number,
  haze?: HazeTarget,
): void {
  // Neutralise le cache de rastérisation Skia interne au canvas. Il ne masque
  // aucun état applicatif : sans reset, le résidu mesuré est de 146 px / 57 600
  // (delta max 4 niveaux), dû au seul moteur, et la production ne fait
  // volontairement pas ce reset (le seek applicatif peut donc garder ce résidu).
  target.ctx.reset();
  renderFrame({
    ctx: target.ctx,
    width: setup.width,
    height: setup.height,
    dpr: setup.dpr,
    time,
    view,
    plan,
    settings: setup.settings,
    reducedMotion: setup.reducedMotion,
    quality: setup.quality,
    frame,
    ...(haze !== undefined ? { haze } : {}),
  });
}

/** Crée les deux nappes de fumée à la résolution de production. */
function createHaze(setup: SetupPayload): HazeTarget | undefined {
  if (setup.haze !== true) return undefined;
  const layer = (scale: number): HazeLayer | undefined => {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(setup.width * scale));
    canvas.height = Math.max(1, Math.round(setup.height * scale));
    const blur = document.createElement("canvas");
    blur.width = canvas.width;
    blur.height = canvas.height;
    const ctx = canvas.getContext("2d");
    const blurPass = blur.getContext("2d");
    if (ctx === null || blurPass === null) return undefined;
    return { ctx, blurPass, scale, used: false };
  };
  const fine = layer(setup.quality >= 0.6 ? 0.5 : 0.4);
  const large = layer(setup.quality >= 0.9 ? 0.42 : setup.quality >= 0.6 ? 0.36 : 0.3);
  if (fine === undefined || large === undefined) return undefined;
  return { fine, large };
}

function pixels(target: DrawTarget): Uint8ClampedArray {
  return target.ctx.getImageData(0, 0, target.canvas.width, target.canvas.height).data;
}

/** FNV-1a 32 bits sur les octets RGBA : empreinte exacte de l'image. */
function hashPixels(data: Uint8ClampedArray): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < data.length; index += 1) {
    hash ^= data[index] ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function setup(payload: SetupPayload): { scenes: number; width: number; height: number } {
  const target = createTarget(payload);
  const view = new TrackView(payload.analysis);
  const plan = buildShowPlan(payload.analysis, payload.reduced, undefined, {
    dramaturgy: true,
    hard: payload.hard ?? "auto",
  });
  if (payload.family !== undefined) {
    const family = payload.family as ShowPlan["scenes"][number]["family"];
    plan.scenes = plan.scenes.map((scene) => ({ ...scene, family, variant: family }));
  }
  session = { canvas: target.canvas, ctx: target.ctx, view, plan, setup: payload };
  const haze = createHaze(payload);
  if (haze !== undefined) session.haze = haze;
  return { scenes: plan.scenes.length, width: target.canvas.width, height: target.canvas.height };
}

function renderAt(time: number, frame: number): void {
  if (session === null) throw new Error("setup() d'abord");
  draw(session, session.setup, session.view, session.plan, time, frame, session.haze);
}

/** Variante sérialisable de `renderAt` pour l'API exposée. */
function renderAtPayload(payload: { time: number; frame: number }): void {
  renderAt(payload.time, payload.frame);
}

/** Efface le canvas courant (diagnostic de dépendance à l'historique). */
function clear(): void {
  if (session === null) throw new Error("setup() d'abord");
  session.ctx.setTransform(1, 0, 0, 1, 0, 0);
  session.ctx.globalCompositeOperation = "source-over";
  session.ctx.globalAlpha = 1;
  session.ctx.clearRect(0, 0, session.canvas.width, session.canvas.height);
}

/** Rendu d'une image, PNG seul : chemin rapide pour l'export vidéo. */
function framePng(payload: { time: number; frame: number }): string {
  renderAt(payload.time, payload.frame);
  if (session === null) throw new Error("setup() d'abord");
  return session.canvas.toDataURL("image/png");
}

export interface PngDiff {
  width: number;
  height: number;
  /** Nombre total de pixels comparés. */
  total: number;
  /** Pixels dont un canal dépasse `channelDelta`. */
  mismatched: number;
  /** `mismatched / total`, 0..1. */
  ratio: number;
  /** Plus grand écart de canal observé, 0..255. */
  maxDelta: number;
}

/** Décode un PNG (data URL) en pixels RGBA, sans mise à l'échelle. */
async function decodePng(dataUrl: string): Promise<ImageData> {
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
  if (ctx === null) throw new Error("canvas 2d indisponible");
  // Même taille des deux côtés : la copie est pixel à pixel, sans interpolation.
  ctx.drawImage(image, 0, 0);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * Compare deux PNG dans le navigateur : aucun décodeur natif n'est nécessaire
 * côté Bun, seul le canvas du Chromium headless sert de référence.
 */
async function comparePngs(payload: {
  reference: string;
  actual: string;
  channelDelta: number;
}): Promise<PngDiff> {
  const [reference, actual] = await Promise.all([
    decodePng(payload.reference),
    decodePng(payload.actual),
  ]);
  if (reference.width !== actual.width || reference.height !== actual.height) {
    throw new Error(
      `tailles différentes : ${reference.width}×${reference.height} contre ${actual.width}×${actual.height}`,
    );
  }
  let mismatched = 0;
  let maxDelta = 0;
  for (let index = 0; index < reference.data.length; index += 4) {
    let delta = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const value = Math.abs(
        (reference.data[index + channel] ?? 0) - (actual.data[index + channel] ?? 0),
      );
      if (value > delta) delta = value;
    }
    if (delta > maxDelta) maxDelta = delta;
    if (delta > payload.channelDelta) mismatched += 1;
  }
  const total = reference.width * reference.height;
  return {
    width: reference.width,
    height: reference.height,
    total,
    mismatched,
    ratio: total === 0 ? 0 : mismatched / total,
    maxDelta,
  };
}

function whiteRatioAt(time: number, frame: number): number {
  renderAt(time, frame);
  if (session === null) throw new Error("setup() d'abord");
  return whitePixels(pixels(session)).ratio;
}

/** Part de blanc pour une série d'instants, en un seul aller-retour. */
function whiteRatios(payload: { times: number[]; fps: number }): number[] {
  return payload.times.map((time) => whiteRatioAt(time, Math.round(time * payload.fps)));
}

function imageStats(payload: { time: number; frame: number }): {
  hash: string;
  whiteRatio: number;
  total: number;
  white: number;
} {
  renderAt(payload.time, payload.frame);
  if (session === null) throw new Error("setup() d'abord");
  const data = pixels(session);
  const stats = whitePixels(data);
  return {
    hash: hashPixels(data),
    whiteRatio: stats.ratio,
    total: stats.total,
    white: stats.white,
  };
}

/**
 * Capture 1080p d'une image : PNG (data URL) et mesures d'éclairage.
 *
 * - luminance : moyenne Rec. 709, 0..1 ;
 * - part de blanc : définition de `saturation.ts` (luminance > 0,92 et
 *   saturation < 0,15) ;
 * - centre/bords : luminance moyenne du cadre central 50 % divisée par celle
 *   des bords (0 quand les bords sont noirs) ;
 * - teintes dominantes : histogramme 12 × 30° pondéré par la saturation, une
 *   teinte compte si elle porte au moins 8 % de la couleur de l'image.
 */
function capture(payload: { time: number; frame: number }): {
  png: string;
  width: number;
  height: number;
  luminanceMean: number;
  whiteRatio: number;
  centerEdgeRatio: number;
  dominantHues: number;
  hueBuckets: Array<{ hue: number; share: number }>;
  saturationMean: number;
  hueMean: number;
  hueSaturated: number;
} {
  renderAt(payload.time, payload.frame);
  if (session === null) throw new Error("setup() d'abord");
  const canvas = session.canvas;
  const width = canvas.width;
  const height = canvas.height;
  const data = pixels(session);
  const white = whitePixels(data);
  let luminanceSum = 0;
  let centerSum = 0;
  let centerCount = 0;
  let borderSum = 0;
  let borderCount = 0;
  const buckets = Array.from({ length: 12 }, () => 0);
  let chromatic = 0;
  let saturationSum = 0;
  let saturationCount = 0;
  let hueX = 0;
  let hueY = 0;
  let strongX = 0;
  let strongY = 0;
  let strongWeight = 0;
  const x0 = width / 4;
  const x1 = (width * 3) / 4;
  const y0 = height / 4;
  const y1 = (height * 3) / 4;
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const index = pixel * 4;
    const r = (data[index] ?? 0) / 255;
    const g = (data[index + 1] ?? 0) / 255;
    const b = (data[index + 2] ?? 0) / 255;
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    luminanceSum += luminance;
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    if (x >= x0 && x < x1 && y >= y0 && y < y1) {
      centerSum += luminance;
      centerCount += 1;
    } else {
      borderSum += luminance;
      borderCount += 1;
    }
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const saturation = max === 0 ? 0 : (max - min) / max;
    if (luminance >= 0.05) {
      saturationSum += saturation;
      saturationCount += 1;
    }
    if (saturation < 0.2 || luminance < 0.05) continue;
    let hue: number;
    if (max === min) hue = 0;
    else if (max === r) hue = ((g - b) / (max - min)) % 6;
    else if (max === g) hue = (b - r) / (max - min) + 2;
    else hue = (r - g) / (max - min) + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
    const bucket = Math.min(11, Math.floor(hue / 30));
    const weight = saturation * luminance;
    buckets[bucket] = (buckets[bucket] ?? 0) + weight;
    chromatic += weight;
    const radians = (hue * Math.PI) / 180;
    hueX += Math.cos(radians) * weight;
    hueY += Math.sin(radians) * weight;
    if (saturation >= 0.45) {
      strongX += Math.cos(radians) * weight;
      strongY += Math.sin(radians) * weight;
      strongWeight += weight;
    }
  }
  const total = width * height;
  const hueBuckets = buckets.map((weight, index) => ({
    hue: index * 30,
    share: chromatic === 0 ? 0 : weight / chromatic,
  }));
  const centerMean = centerCount === 0 ? 0 : centerSum / centerCount;
  const borderMean = borderCount === 0 ? 0 : borderSum / borderCount;
  return {
    png: canvas.toDataURL("image/png"),
    width,
    height,
    luminanceMean: total === 0 ? 0 : luminanceSum / total,
    whiteRatio: white.ratio,
    centerEdgeRatio: borderMean === 0 ? 0 : centerMean / borderMean,
    dominantHues: hueBuckets.filter((bucket) => bucket.share >= 0.08).length,
    hueBuckets,
    saturationMean: saturationCount === 0 ? 0 : saturationSum / saturationCount,
    hueMean: chromatic === 0 ? 0 : ((Math.atan2(hueY, hueX) * 180) / Math.PI + 360) % 360,
    hueSaturated:
      strongWeight === 0 ? 0 : ((Math.atan2(strongY, strongX) * 180) / Math.PI + 360) % 360,
  };
}

/** Boucle de rendu in-page, pour mesurer un coût par image sans aller-retour. */
function renderLoop(payload: {
  count: number;
  fps: number;
  start: number;
}): { scenes: number; elapsedMs: number; perFrameMs: number } {
  if (session === null) throw new Error("setup() d'abord");
  const started = performance.now();
  for (let index = 0; index < payload.count; index += 1) {
    const time = payload.start + index / payload.fps;
    renderAt(time, Math.round(time * payload.fps));
  }
  const elapsedMs = performance.now() - started;
  return {
    scenes: session.plan.scenes.length,
    elapsedMs,
    perFrameMs: payload.count === 0 ? 0 : elapsedMs / payload.count,
  };
}

interface ComparePayload extends SetupPayload {
  /** Instant final, en secondes. */
  time: number;
  /** Cadence du rendu continu, en images/s. */
  fps: number;
  /**
   * Rend une fois `time` sur chaque canvas avant la mesure. Sert à isoler
   * l'artefact de premier rendu du cache de dégradés de Skia : après chauffe,
   * la comparaison doit être exacte.
   */
  warmup?: boolean;
}

/**
 * Rend `0 → time` en continu sur un canvas, puis `time` seul après un « seek »
 * sur un canvas neuf, et compare les pixels.
 */
function compareContinuousSeek(payload: ComparePayload): {
  time: number;
  diffPixels: number;
  maxDelta: number;
  totalPixels: number;
  hashContinuous: string;
  hashSeek: string;
  whiteRatioContinuous: number;
  whiteRatioSeek: number;
  scenes: number;
  diffBBox: { minX: number; minY: number; maxX: number; maxY: number } | null;
  diffSamples: Array<{ x: number; y: number; before: number[]; after: number[] }>;
} {
  const view = new TrackView(payload.analysis);
  const plan = buildShowPlan(payload.analysis, payload.reduced, undefined, { dramaturgy: true });
  const frame = Math.round(payload.time * payload.fps);

  const continuous = createTarget(payload);
  const seek = createTarget(payload);
  if (payload.warmup === true) {
    // Chauffe identique des deux canvas : élimine le premier usage du cache de
    // dégradés de Skia, qui décale 1 à 4 niveaux sur du fond sombre.
    draw(continuous, payload, view, plan, payload.time, frame);
    draw(seek, payload, view, plan, payload.time, frame);
  }

  const lastWhole = Math.floor(payload.time * payload.fps);
  for (let index = 0; index <= lastWhole; index += 1) {
    draw(continuous, payload, view, plan, index / payload.fps, index);
  }
  // L'image demandée exactement à `time`, après l'historique continu.
  draw(continuous, payload, view, plan, payload.time, frame);

  draw(seek, payload, view, plan, payload.time, frame);

  const before = pixels(continuous);
  const after = pixels(seek);
  let diffPixels = 0;
  let maxDelta = 0;
  const totalPixels = Math.min(before.length, after.length) / 4;
  const width = continuous.canvas.width;
  const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const diffSamples: Array<{ x: number; y: number; before: number[]; after: number[] }> = [];
  for (let index = 0; index < Math.min(before.length, after.length); index += 4) {
    let delta = 0;
    for (let channel = 0; channel < 4; channel += 1) {
      delta = Math.max(delta, Math.abs((before[index + channel] ?? 0) - (after[index + channel] ?? 0)));
    }
    if (delta > 0) {
      diffPixels += 1;
      const pixel = index / 4;
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      bbox.minX = Math.min(bbox.minX, x);
      bbox.minY = Math.min(bbox.minY, y);
      bbox.maxX = Math.max(bbox.maxX, x);
      bbox.maxY = Math.max(bbox.maxY, y);
      if (diffSamples.length < 5) {
        diffSamples.push({
          x,
          y,
          before: [before[index] ?? 0, before[index + 1] ?? 0, before[index + 2] ?? 0, before[index + 3] ?? 0],
          after: [after[index] ?? 0, after[index + 1] ?? 0, after[index + 2] ?? 0, after[index + 3] ?? 0],
        });
      }
    }
    if (delta > maxDelta) maxDelta = delta;
  }

  return {
    time: payload.time,
    diffPixels,
    maxDelta,
    totalPixels,
    hashContinuous: hashPixels(before),
    hashSeek: hashPixels(after),
    whiteRatioContinuous: whitePixels(before).ratio,
    whiteRatioSeek: whitePixels(after).ratio,
    scenes: plan.scenes.length,
    diffBBox: diffPixels === 0 ? null : bbox,
    diffSamples,
  };
}

export interface HeadlessApi {
  setup: typeof setup;
  renderAt: typeof renderAtPayload;
  clear: typeof clear;
  framePng: typeof framePng;
  whiteRatioAt: typeof whiteRatioAt;
  whiteRatios: typeof whiteRatios;
  imageStats: typeof imageStats;
  capture: typeof capture;
  renderLoop: typeof renderLoop;
  compareContinuousSeek: typeof compareContinuousSeek;
  comparePngs: typeof comparePngs;
}

(globalThis as unknown as { __nightlight: HeadlessApi }).__nightlight = {
  setup,
  renderAt: renderAtPayload,
  clear,
  framePng,
  whiteRatioAt,
  whiteRatios,
  imageStats,
  capture,
  renderLoop,
  compareContinuousSeek,
  comparePngs,
};
