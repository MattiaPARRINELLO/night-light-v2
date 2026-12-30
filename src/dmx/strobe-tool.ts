/**
 * Outils purs de la page de calibrage strobe.
 *
 * La page ne calcule rien elle-même : elle compose une trame de test pour un
 * appareil et formate la courbe mesurée en table TypeScript.
 */

import type { StrobeCalibrationPoint } from "../core/dmx/strobe";
import type { ChannelSlot, Fixture } from "../core/dmx/types";

function channelByte(channel: ChannelSlot, value: number): number {
  const min = channel.min ?? 0;
  const max = channel.max ?? 255;
  const raw = channel.invert === true ? 255 - value : value;
  const scaled = Math.round(min + ((max - min) * Math.max(0, Math.min(255, raw))) / 255);
  return Math.max(0, Math.min(255, scaled));
}

/** Couple appareil et valeur strobe pour composer une trame de test. */
export interface StrobeTestTarget {
  fixture: Fixture;
  strobeValue: number;
}

/**
 * Trame de test commune à plusieurs appareils : chacun passe en blanc plein
 * avec sa propre valeur strobe, le pan et le tilt restent à zéro.
 */
export function strobeEnsembleUniverse(targets: readonly StrobeTestTarget[]): Uint8Array {
  const universe = new Uint8Array(512);
  for (const target of targets) {
    const value = Math.max(
      0,
      Math.min(255, Math.round(Number.isFinite(target.strobeValue) ? target.strobeValue : 0)),
    );
    for (const channel of target.fixture.channels) {
      if (channel.fn === "strobe") {
        universe[channel.address - 1] = channelByte(channel, value);
        continue;
      }
      if (
        channel.fn === "dimmer" ||
        channel.fn === "blanc" ||
        channel.fn === "rouge" ||
        channel.fn === "vert" ||
        channel.fn === "bleu"
      ) {
        universe[channel.address - 1] = channelByte(channel, 255);
      }
    }
  }
  return universe;
}

/**
 * Trame de test : appareil en blanc plein, seul le canal strobe varie.
 *
 * Le pan, le tilt et les autres canaux restent à zéro : on ne veut pas faire
 * bouger la tête pendant la mesure, seulement observer son clignotement.
 */
export function strobeTestUniverse(fixture: Fixture, strobeValue: number): Uint8Array {
  return strobeEnsembleUniverse([{ fixture, strobeValue }]);
}

/** Formate les points mesurés en table TypeScript collable dans strobe.ts. */
export function buildStrobeCurveSnippet(
  points: readonly StrobeCalibrationPoint[],
  constantName = "LYRE_STROBE_CALIBRATION",
): string {
  const sorted = points
    .filter((point) => Number.isFinite(point.dmx) && Number.isFinite(point.hz) && point.hz > 0)
    .map((point) => ({
      dmx: Math.max(0, Math.min(255, Math.round(point.dmx))),
      hz: point.hz,
    }))
    .sort((a, b) => a.dmx - b.dmx);
  const rows = sorted.map((point) => {
    const hz = Number(point.hz.toFixed(4));
    return `  { dmx: ${point.dmx}, hz: ${hz} },`;
  });
  return `export const ${constantName}: readonly StrobeCalibrationPoint[] = [\n${rows.join("\n")}\n];\n`;
}

/** Échantillon de luminance extrait d'une frame vidéo, temps en secondes vidéo. */
export interface LuminanceSample {
  t: number;
  value: number;
}

/** Résultat du comptage automatique des flashs sur une vidéo ralentie. */
export interface StrobeVideoAnalysis {
  frames: number;
  min: number;
  max: number;
  flashes: number;
  videoHz: number;
  realHz: number;
}

/**
 * Compte les flashs frame par frame sur une suite de luminaires moyennes.
 *
 * Un front montant est compté quand la luminance repasse au-dessus du seuil
 * haut après être descendue sous le seuil bas (hystérésis pour éviter de
 * compter deux fois un plateau bruité). La fréquence réelle est la fréquence
 * dans le temps de la vidéo multipliée par le facteur de ralentissement.
 */
export function analyzeLuminanceFrames(
  samples: readonly LuminanceSample[],
  slowFactor: number,
): StrobeVideoAnalysis {
  const valid = samples.filter(
    (sample) => Number.isFinite(sample.t) && Number.isFinite(sample.value),
  );
  if (valid.length < 3 || !Number.isFinite(slowFactor) || slowFactor <= 0) {
    return { frames: valid.length, min: 0, max: 0, flashes: 0, videoHz: 0, realHz: 0 };
  }
  let min = Infinity;
  let max = -Infinity;
  for (const sample of valid) {
    if (sample.value < min) min = sample.value;
    if (sample.value > max) max = sample.value;
  }
  const span = max - min;
  if (span < 4) {
    return { frames: valid.length, min, max, flashes: 0, videoHz: 0, realHz: 0 };
  }
  const low = min + span * 0.35;
  const high = min + span * 0.65;
  let below = valid[0]!.value <= low;
  const rises: number[] = [];
  for (const sample of valid) {
    if (sample.value <= low) {
      below = true;
    } else if (below && sample.value >= high) {
      below = false;
      rises.push(sample.t);
    }
  }
  const flashes = rises.length;
  const first = rises[0];
  const last = rises[rises.length - 1];
  const duration = flashes >= 2 && first !== undefined && last !== undefined ? last - first : 0;
  const videoHz = duration > 0 ? (flashes - 1) / duration : 0;
  return {
    frames: valid.length,
    min,
    max,
    flashes,
    videoHz,
    realHz: videoHz * slowFactor,
  };
}
