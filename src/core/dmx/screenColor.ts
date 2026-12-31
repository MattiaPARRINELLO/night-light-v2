/**
 * Couleur réellement affichée par la projection.
 *
 * Le directeur suivait `frame.palette.hue`, c'est-à-dire l'intention de la
 * scène. Or un plan peut afficher l'accent, un dégradé ou un fond tiers : la
 * salle jurait alors avec le mur. On lit donc l'image projetée et on en tire la
 * teinte dominante, pondérée par la saturation et la luminosité, pour que les
 * projecteurs suivent ce que le public voit et pas ce que la scène prévoyait.
 *
 * Fonction pure sur des pixels RGBA : le navigateur fournit l'image, les tests
 * fournissent un tableau.
 */

/** Largeur d'un compartiment de teinte, en degrés. */
const BIN_DEG = 10;
const BIN_COUNT = 360 / BIN_DEG;

/**
 * Part de l'image que la teinte gagnante doit peser dans son voisinage pour
 * être considérée comme lisible.
 *
 * Sous ce seuil, plusieurs teintes éloignées se disputent le mur : le gagnant
 * change d'une image à l'autre et traverserait des teintes hors palette. Une
 * image franchement mono-teinte garde sa teinte ; une image partagée rend la
 * main à la palette de la scène.
 */
const MIN_DOMINANCE_SHARE = 0.6;

/**
 * Teinte dominante d'une image, en degrés, ou `null` si elle est trop terne ou
 * trop partagée entre des teintes éloignées.
 *
 * Chaque pixel pèse par sa saturation et sa valeur : un mur violet franchement
 * coloré l'emporte sur un fond gris ou un faisceau blanc. Une image presque
 * noire ou désaturée ne propose aucune teinte, et le directeur garde alors sa
 * palette. De même, une image où rouge, vert et bleu pèsent autant n'a pas de
 * teinte dominante stable : elle est déclarée illisible.
 */
export function dominantHue(rgba: ArrayLike<number>): number | null {
  const bins = new Float64Array(BIN_COUNT);
  let total = 0;

  for (let index = 0; index + 3 < rgba.length; index += 4) {
    const r = (rgba[index] ?? 0) / 255;
    const g = (rgba[index + 1] ?? 0) / 255;
    const b = (rgba[index + 2] ?? 0) / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const saturation = max === 0 ? 0 : (max - min) / max;
    // La saturation au carré écarte les pixels presque blancs, la valeur évite
    // qu'un noir coloré par l'arrondi ne pèse autant qu'un violet allumé.
    const weight = saturation * saturation * max;
    if (weight < 0.03) continue;
    const hue = hueOf(r, g, b, max, min);
    const bin = Math.floor(hue / BIN_DEG) % BIN_COUNT;
    bins[bin] = (bins[bin] ?? 0) + weight;
    total += weight;
  }

  if (total < 0.5) return null;
  const best = heaviestBin(bins);
  if (neighbourhoodShare(bins, best, total) < MIN_DOMINANCE_SHARE) return null;
  return weightedHue(bins, best);
}

/** Indice du compartiment le plus lourd. */
function heaviestBin(bins: Float64Array): number {
  let best = 0;
  for (let bin = 1; bin < BIN_COUNT; bin += 1) {
    if ((bins[bin] ?? 0) > (bins[best] ?? 0)) best = bin;
  }
  return best;
}

/** Part du total portée par le compartiment et ses deux voisins. */
function neighbourhoodShare(bins: Float64Array, best: number, total: number): number {
  let sum = 0;
  for (let offset = -1; offset <= 1; offset += 1) {
    const bin = (best + offset + BIN_COUNT) % BIN_COUNT;
    sum += bins[bin] ?? 0;
  }
  return sum / total;
}

/** Barycentre circulaire du voisinage du compartiment le plus lourd. */
function weightedHue(bins: Float64Array, best: number): number {
  const centre = (best + 0.5) * BIN_DEG;
  let sum = 0;
  let shifted = 0;
  for (let offset = -1; offset <= 1; offset += 1) {
    const bin = (best + offset + BIN_COUNT) % BIN_COUNT;
    const weight = bins[bin] ?? 0;
    let angle = (bin + 0.5) * BIN_DEG;
    // Un voisinage peut chevaucher 0 et 360 : on ramène les angles près du
    // centre avant de moyenner, sinon la moyenne part à l'opposé.
    if (angle - centre > 180) angle -= 360;
    if (centre - angle > 180) angle += 360;
    sum += weight;
    shifted += weight * angle;
  }

  if (sum === 0) return centre;
  return (((shifted / sum) % 360) + 360) % 360;
}

/** Teinte HSL d'un pixel, en degrés. */
function hueOf(r: number, g: number, b: number, max: number, min: number): number {
  const delta = max - min;
  if (delta === 0) return 0;
  let hue = 0;
  if (max === r) hue = ((g - b) / delta) % 6;
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  return ((hue * 60) % 360 + 360) % 360;
}
