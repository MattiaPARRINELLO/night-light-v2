/**
 * Reset matériel des têtes mobiles entre deux morceaux.
 *
 * Certains washes bon marché se décalent au fil de la soirée. Leur canal
 * `reset` à 255 relance le zéro mécanique en trois secondes, temps pendant
 * lequel l'appareil s'éteint. Le pulse est envoyé une seule fois au passage
 * entre deux morceaux, puis relâché : le show reprend la main normalement.
 */

import type { Fixture, Patch } from "./types";

/** Durée de la réinitialisation matérielle, en millisecondes. */
export const RESET_PULSE_MS = 3000;
/** Valeur du canal reset qui déclenche la remise à zéro. */
export const RESET_DMX_VALUE = 255;

/** Vrai si l'appareil expose un canal de reset matériel. */
export function hasResetChannel(fixture: Fixture): boolean {
  return fixture.channels.some((channel) => channel.fn === "reset");
}

/**
 * Éteint les appareils à reset et met leur canal reset à 255.
 *
 * Les autres appareils gardent leur univers : un reset ne doit pas couper une
 * lampe qui n'a pas de canal dédié.
 */
export function applyResetPulse(univers: Uint8Array, patch: Patch): void {
  for (const fixture of patch.fixtures) {
    if (!hasResetChannel(fixture)) continue;
    for (const channel of fixture.channels) {
      const index = channel.address - 1;
      if (index < 0 || index >= univers.length) continue;
      univers[index] = channel.fn === "reset" ? RESET_DMX_VALUE : 0;
    }
  }
}
