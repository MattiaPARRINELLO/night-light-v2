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

/**
 * Trame de test : appareil en blanc plein, seul le canal strobe varie.
 *
 * Le pan, le tilt et les autres canaux restent à zéro : on ne veut pas faire
 * bouger la tête pendant la mesure, seulement observer son clignotement.
 */
export function strobeTestUniverse(fixture: Fixture, strobeValue: number): Uint8Array {
  const universe = new Uint8Array(512);
  const value = Math.max(0, Math.min(255, Math.round(Number.isFinite(strobeValue) ? strobeValue : 0)));
  for (const channel of fixture.channels) {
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
  return universe;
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

/** Fréquence lue sur une vidéo ralentie : flashs comptés pendant la vidéo. */
export function slowedVideoHz(
  flashes: number,
  videoDurationSec: number,
  slowFactor: number,
): number {
  if (
    !Number.isFinite(flashes) ||
    !Number.isFinite(videoDurationSec) ||
    !Number.isFinite(slowFactor) ||
    flashes <= 0 ||
    videoDurationSec <= 0 ||
    slowFactor <= 0
  ) {
    return 0;
  }
  return (flashes * slowFactor) / videoDurationSec;
}
