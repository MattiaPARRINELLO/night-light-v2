/**
 * Mesure de la teinte affichée par le canvas de projection.
 *
 * Le canvas peut faire plusieurs millions de pixels : on le réduit à une
 * vignette de 32 × 18 avant de lire les pixels, ce qui suffit pour une teinte
 * dominante et coûte presque rien à 40 Hz. Toute erreur de lecture renvoie
 * `null` : le directeur retombe alors sur la palette de la scène.
 */

import { dominantHue } from "../core/dmx/screenColor";

/** Teinte du canvas, en degrés, ou `null` si elle est illisible. */
export type ScreenHueSampler = () => number | null;

export function createScreenHueSampler(canvas: HTMLCanvasElement): ScreenHueSampler {
  const thumb = document.createElement("canvas");
  thumb.width = 32;
  thumb.height = 18;
  const ctx = thumb.getContext("2d", { willReadFrequently: true });
  if (ctx === null) return () => null;

  return () => {
    try {
      ctx.drawImage(canvas, 0, 0, thumb.width, thumb.height);
      const pixels = ctx.getImageData(0, 0, thumb.width, thumb.height).data;
      return dominantHue(pixels);
    } catch {
      return null;
    }
  };
}
