/**
 * Effets applicables aux appareils du patch (issue #144).
 *
 * Une catégorie seule ne suffit pas : un wash mobile peut recevoir un mouvement,
 * mais uniquement s'il possède réellement les canaux pan et tilt. Le directeur
 * s'appuie sur ces deux conditions pour ne jamais demander un effet qu'un
 * appareil ne sait pas rendre. Aucun calcul de valeur DMX ici, uniquement de la
 * capacité.
 */

import type { ChannelFunction, Fixture, FixtureCategory } from "./types";

/** Effet qu'un appareil peut rendre sur scène. */
export type Effect = "couleur" | "mouvement" | "strobe" | "gobo" | "zoom";

/** Capacités déclarées par catégorie, indépendamment des canaux présents. */
export const CATEGORY_CAPABILITIES: Record<FixtureCategory, readonly Effect[]> = {
  // Un PAR fixe peut porter un canal strobe dédié (voir le gabarit 5 canaux) ;
  // la présence effective du canal reste exigée par `canApply`.
  "wash-fixe": ["couleur", "strobe"],
  // Un wash mobile de petite salle embarque souvent un strobe : le gabarit 9
  // canaux en déclare un, il serait absurde de ne jamais l'écrire.
  "wash-mobile": ["couleur", "mouvement", "strobe"],
  lyre: ["couleur", "mouvement", "strobe", "gobo", "zoom"],
  // Un scanner à miroir porte le mouvement, la roue de couleurs, la roue de
  // gobos et le strobe, sans zoom motorisé.
  scanner: ["couleur", "mouvement", "strobe", "gobo"],
  strobe: ["strobe"],
  barre: ["couleur", "strobe"],
};

/**
 * Canaux dont la présence est indispensable pour chaque effet.
 *
 * Le mouvement exige pan et tilt ensemble : un appareil qui n'aurait que l'un
 * des deux ne peut pas orienter son faisceau dans la salle.
 */
const REQUIRED_CHANNELS: Record<Effect, readonly ChannelFunction[]> = {
  couleur: ["rouge", "vert", "bleu", "blanc", "couleur"],
  mouvement: ["pan", "tilt"],
  strobe: ["strobe"],
  gobo: ["gobo"],
  zoom: ["zoom"],
};

/**
 * Vrai si la catégorie ET les canaux permettent l'effet.
 *
 * Pour la couleur, un seul canal de la liste suffit : RGB, RGBW et roue de
 * couleurs sont trois façons équivalentes de produire une teinte.
 */
export function canApply(fixture: Fixture, effect: Effect): boolean {
  if (!CATEGORY_CAPABILITIES[fixture.category].includes(effect)) return false;

  const present = new Set(fixture.channels.map((channel) => channel.fn));
  const required = REQUIRED_CHANNELS[effect];

  if (effect === "couleur") return required.some((fn) => present.has(fn));

  return required.every((fn) => present.has(fn));
}

/** Vrai si au moins un appareil du patch accepte l'effet. */
export function patchSupports(fixtures: readonly Fixture[], effect: Effect): boolean {
  return fixtures.some((fixture) => canApply(fixture, effect));
}
