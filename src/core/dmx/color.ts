/**
 * Couleurs du directeur DMX (issue #146).
 *
 * Le spectacle raisonne en HSL : une teinte, une saturation, une luminosité.
 * Le matériel, lui, attend soit quatre canaux RGBW, soit un cran de roue. Ce
 * module fait les deux conversions sans connaître le patch, ce qui permet de le
 * tester au centième près sans matériel.
 */

import { TUNING } from "./tuning";

export interface Rgbw {
  r: number;
  g: number;
  b: number;
  w: number;
}

/**
 * HSL vers RGBW, chaque composante 0 à 255, avant application du dimmer.
 *
 * `whiteMix`, de 0 à 1, délave volontairement la teinte en déplaçant une part
 * des trois canaux vers le canal blanc. Sans lui, une couleur saturée ne laisse
 * presque rien dans W : le blanc d'un appareil RGBW ne servait donc qu'aux
 * frappes. Un flash ou une montée peut désormais blanchir l'appareil lui-même.
 */
export function hslToRgbw(
  hue: number,
  saturation: number,
  lightness: number,
  whiteMix = 0,
): Rgbw {
  const { r, g, b } = hslToRgb(hue, saturation, lightness);

  // Le blanc est la part commune aux trois canaux. On ne la retire pas toute :
  // une couleur saturée ne doit pas être délavée par le canal W. La part blanche
  // est donc pondérée par l'absence de saturation, et une teinte pleine garde
  // ses trois composantes intactes.
  const naturalWhite = Math.min(r, g, b) * (1 - clamp01(saturation));
  const tint = { r: r - naturalWhite, g: g - naturalWhite, b: b - naturalWhite };

  // La part demandée s'ajoute au blanc naturel et retire d'autant les trois
  // composantes colorées. Le rouge part le plus vite et le bleu le moins : la
  // teinte résiduelle se refroidit au lieu de virer au gris neutre. À 1,
  // l'appareil n'émet presque plus que son canal blanc.
  const mix = clamp01(whiteMix);
  const moved = {
    r: tint.r * mix * TUNING.whiteColdRed,
    g: tint.g * mix * TUNING.whiteColdGreen,
    b: tint.b * mix * TUNING.whiteColdBlue,
  };
  return {
    r: Math.round(tint.r - moved.r),
    g: Math.round(tint.g - moved.g),
    b: Math.round(tint.b - moved.b),
    w: Math.round(Math.min(255, naturalWhite + moved.r + moved.g + moved.b)),
  };
}

/**
 * Courbe gamma du dimmer.
 *
 * Le DMX est linéaire en lumière, l'œil ne l'est pas : sans courbe, les bas
 * niveaux paraissent trop lumineux et la salle manque de contraste. La courbe
 * garde les extrêmes (0 et 1) et assombrit les valeurs intermédiaires.
 */
export function perceptualDimmer(level: number): number {
  return Math.pow(clamp01(level), TUNING.dimmerGamma);
}

/** Cran de roue le plus proche d'une teinte, par distance circulaire. */
export function nearestWheelStop(
  stops: readonly { slot: number; hue: number }[],
  hue: number,
): number {
  if (stops.length === 0) throw new Error("nearestWheelStop : roue de couleurs vide");

  let best: { slot: number; hue: number } | null = null;
  let bestDistance = Infinity;

  for (const stop of stops) {
    const distance = hueDistance(stop.hue, hue);
    // Une égalité de distance se tranche par le plus petit slot : sans cela le
    // résultat dépendrait de l'ordre du tableau, donc du hasard du patch.
    const closer = distance < bestDistance;
    const smallerSlot = distance === bestDistance && best !== null && stop.slot < best.slot;
    if (closer || smallerSlot) {
      best = stop;
      bestDistance = distance;
    }
  }

  // Le tableau est non vide, donc la boucle a forcément retenu un cran.
  if (best === null) throw new Error("nearestWheelStop : aucun cran retenu");
  return best.slot;
}

/** HSL vers RGB, composantes flottantes 0 à 255. */
function hslToRgb(hue: number, saturation: number, lightness: number): { r: number; g: number; b: number } {
  const h = (((hue % 360) + 360) % 360) / 360;
  const s = clamp01(saturation);
  const l = clamp01(lightness);

  if (s === 0) {
    const gray = l * 255;
    return { r: gray, g: gray, b: gray };
  }

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;

  return {
    r: hueToChannel(p, q, h + 1 / 3) * 255,
    g: hueToChannel(p, q, h) * 255,
    b: hueToChannel(p, q, h - 1 / 3) * 255,
  };
}

/** Composante chromatique d'une teinte ramenée autour du cercle. */
function hueToChannel(p: number, q: number, t: number): number {
  let h = t;
  if (h < 0) h += 1;
  if (h > 1) h -= 1;
  if (h < 1 / 6) return p + (q - p) * 6 * h;
  if (h < 1 / 2) return q;
  if (h < 2 / 3) return p + (q - p) * (2 / 3 - h) * 6;
  return p;
}

/** Écart le plus court entre deux teintes, sur le cercle de 360 degrés. */
function hueDistance(a: number, b: number): number {
  return Math.abs(((a - b + 540) % 360) - 180);
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
