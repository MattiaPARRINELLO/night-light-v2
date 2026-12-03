/**
 * Profil de la salle : combien de têtes mobiles, et de quel côté.
 *
 * Le même directeur ne peut pas produire un solo, un duo et une troupe avec la
 * même grammaire. Ce module lit le patch une fois par image et résume ce qui
 * est réellement installé, sans réglage utilisateur supplémentaire.
 */

import type { Fixture, Patch } from "./types";

export type RigMode = "solo" | "duo" | "troupe";

export interface RigProfile {
  mode: RigMode;
  /** Nombre de têtes mobiles (lyres et washes mobiles). */
  mobileCount: number;
  /** Vrai si au moins une tête est franchement à gauche. */
  hasLeft: boolean;
  /** Vrai si au moins une tête est franchement à droite. */
  hasRight: boolean;
}

/** Distance au centre en dessous de laquelle un appareil est « au milieu ». */
const SIDE_MARGIN_M = 0.4;

/** Résume la salle en un mode de jeu et deux côtés. */
export function rigProfile(patch: Patch): RigProfile {
  const mobile = patch.fixtures.filter(isMobile);
  const hasLeft = mobile.some((fixture) => fixture.placement.position.x < -SIDE_MARGIN_M);
  const hasRight = mobile.some((fixture) => fixture.placement.position.x > SIDE_MARGIN_M);
  const count = mobile.length;

  return {
    mode: count === 1 ? "solo" : count === 2 ? "duo" : "troupe",
    mobileCount: count,
    hasLeft,
    hasRight,
  };
}

/** Vrai si l'appareil est une tête mobile. */
export function isMobile(fixture: Fixture): boolean {
  return fixture.category === "lyre" || fixture.category === "wash-mobile";
}
