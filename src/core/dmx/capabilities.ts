/**
 * Capacités d'effet par catégorie d'appareil.
 *
 * Une catégorie dit ce que l'appareil sait faire dans l'absolu, les canaux
 * disent ce qui est réellement câblé. Les deux sont nécessaires : un wash
 * mobile déclaré capable de mouvement mais patché sans pan ni tilt ne doit
 * jamais recevoir l'ordre de bouger. Le directeur s'appuie sur ces fonctions
 * pour ne pas promettre un effet que la salle ne peut pas rendre.
 */

import type { ChannelFunction, Fixture, FixtureCategory } from "./types";

/** Effet scénique qu'un appareil peut rendre. */
export type Effect = "couleur" | "mouvement" | "strobe" | "gobo" | "zoom";

/** Capacités déclarées par catégorie, indépendamment des canaux présents. */
export const CATEGORY_CAPABILITIES: Record<FixtureCategory, readonly Effect[]> = {
  "wash-fixe": ["couleur"],
  "wash-mobile": ["couleur", "mouvement"],
  lyre: ["couleur", "mouvement", "strobe", "gobo", "zoom"],
  strobe: ["strobe"],
  barre: ["couleur"],
};

/** Canaux suffisants pour chaque effet, tous obligatoires. */
const EFFECT_CHANNELS: Record<Effect, readonly ChannelFunction[]> = {
  couleur: ["rouge", "vert", "bleu", "blanc", "couleur"],
  mouvement: ["pan", "tilt"],
  strobe: ["strobe"],
  gobo: ["gobo"],
  zoom: ["zoom"],
};

/**
 * Vrai si la catégorie ET les canaux permettent l'effet.
 *
 * Le mouvement exige vraiment pan et tilt : un seul des deux ne suffit pas,
 * sinon la lyre recevrait un ordre impossible à exécuter.
 */
export function canApply(fixture: Fixture, effect: Effect): boolean {
  if (!CATEGORY_CAPABILITIES[fixture.category].includes(effect)) {
    return false;
  }

  const present = new Set(fixture.channels.map((channel) => channel.fn));

  if (effect === "couleur") {
    return EFFECT_CHANNELS.couleur.some((fn) => present.has(fn));
  }

  return EFFECT_CHANNELS[effect].every((fn) => present.has(fn));
}

/** Vrai si au moins un appareil du patch accepte l'effet. */
export function patchSupports(fixtures: readonly Fixture[], effect: Effect): boolean {
  return fixtures.some((fixture) => canApply(fixture, effect));
}
