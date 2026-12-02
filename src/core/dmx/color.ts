/**
 * Couleurs du directeur DMX (issue #146).
 *
 * Le spectacle raisonne en HSL : une teinte, une saturation, une luminosité.
 * Le matériel, lui, attend soit quatre canaux RGBW, soit un cran de roue. Ce
 * module fait les deux conversions sans connaître le patch, ce qui permet de le
 * tester au centième près sans matériel.
 */

export interface Rgbw {
  r: number;
  g: number;
  b: number;
  w: number;
}

/** HSL vers RGBW, chaque composante 0 à 255, avant application du dimmer. */
export function hslToRgbw(hue: number, saturation: number, lightness: number): Rgbw {
  const { r, g, b } = hslToRgb(hue, saturation, lightness);

  // Le blanc est la part commune aux trois canaux : la retirer des composantes
  // colorées évite d'ajouter du gris et garde une teinte saturée. C'est aussi
  // la traduction physique du canal W, qui éclaire sans colorer.
  const w = Math.min(r, g, b);
  return {
    r: Math.round(r - w),
    g: Math.round(g - w),
    b: Math.round(b - w),
    w: Math.round(w),
  };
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
