/**
 * Enveloppes attaque/décroissance du directeur DMX.
 *
 * Un gain instantané allume puis éteint d'un coup : la lumière claque, mais elle
 * ne respire pas. Ces enveloppes remplacent les gains bruts par une attaque
 * courte puis une descente continue, lues seulement dans l'âge de l'événement.
 * Rien n'est accumulé : deux frames de même âge donnent la même valeur.
 *
 * Un événement musical n'existe qu'une fois détecté : le premier échantillon est
 * déjà le pic. L'attaque est donc un maintien très court au sommet, avant que la
 * descente ne prenne le relais, plutôt qu'une montée depuis zéro.
 */

import { TUNING } from "./tuning";

/** Forme d'une enveloppe, en secondes. */
export interface Envelope {
  /** Maintien au sommet. Zéro fait démarrer la descente tout de suite. */
  attackSec: number;
  /** Durée de la descente après le maintien. */
  decaySec: number;
  /** Exposant de la descente : 1 est linéaire, plus grand tombe plus vite. */
  curve?: number;
}

/**
 * Valeur d'une enveloppe à un âge donné, entre 0 et 1.
 *
 * L'âge négatif, infini ou non fini vaut zéro : aucun événement n'a eu lieu. Le
 * sommet est tenu pendant `attackSec`, puis la descente suit une puissance pour
 * tomber franchement après l'attaque.
 */
export function envelopeAt(ageSec: number, envelope: Envelope): number {
  if (!Number.isFinite(ageSec) || ageSec < 0) return 0;

  const hold = Math.max(0, envelope.attackSec);
  if (ageSec < hold) return 1;

  const decay = Math.max(0, envelope.decaySec);
  if (decay <= 0) return 0;

  const progress = (ageSec - hold) / decay;
  if (progress >= 1) return 0;

  const curve = envelope.curve ?? TUNING.envelopeDecayCurve;
  return Math.pow(1 - progress, curve);
}
