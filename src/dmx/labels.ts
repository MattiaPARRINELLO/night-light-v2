/**
 * Libellés français des appareils et des canaux DMX.
 *
 * Partagés par la page de setup et la console manuelle : les deux doivent
 * nommer un canal de la même façon, sinon la même valeur changerait de nom d'une
 * page à l'autre.
 */

import type { ChannelFunction, FixtureCategory } from "../core/dmx/types";

export const CATEGORY_LABELS: Record<FixtureCategory, string> = {
  "wash-fixe": "Wash fixe",
  "wash-mobile": "Wash mobile",
  lyre: "Lyre",
  scanner: "Scanner",
  strobe: "Strobe",
  barre: "Barre",
};

export const FUNCTION_LABELS: Record<ChannelFunction, string> = {
  pan: "Pan",
  "pan-fin": "Pan fin",
  tilt: "Tilt",
  "tilt-fin": "Tilt fin",
  dimmer: "Dimmer",
  strobe: "Strobe",
  vitesse: "Vitesse",
  rouge: "Rouge",
  vert: "Vert",
  bleu: "Bleu",
  blanc: "Blanc",
  couleur: "Roue de couleurs",
  gobo: "Gobo",
  prisme: "Prisme",
  zoom: "Zoom",
  macro: "Macro",
  reset: "Reset",
  reserve: "Réservé (non utilisé)",
};
