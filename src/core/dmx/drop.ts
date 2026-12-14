/**
 * Chorégraphie de drop du monolight.
 *
 * Un seul appareil ne peut pas raconter un drop en se contentant de remonter en
 * luminosité : il faut une séquence courte et lisible. La salle se coupe un
 * instant, claque en blanc, puis revient sur la teinte d'accent portée par le
 * strobe de drop existant. Les durées viennent de `TUNING`.
 *
 * La séquence est une fonction pure de l'âge du drop : deux frames identiques
 * donnent la même phase, et une même chute ne se déclenche jamais deux fois.
 */

import type { FrameState } from "../families/types";
import type { RenderSettings } from "../../types";
import { envelopeAt } from "./envelope";
import { TUNING } from "./tuning";

/** Phase courante d'un drop sur une salle à un seul appareil. */
export type DropPhase = "aucune" | "noir" | "blanc" | "accent";

/** État de la chorégraphie de drop à un instant donné. */
export interface DropChoreography {
  phase: DropPhase;
  /** Niveau de l'éclat blanc, 0..1. Nul hors de la phase blanche. */
  white: number;
  /** Virage vers la teinte d'accent, 0..1. Nul hors de la phase d'accent. */
  accentMix: number;
}

const AUCUNE: DropChoreography = { phase: "aucune", white: 0, accentMix: 0 };

/** Instant de fin de la séquence, en secondes après le drop. */
function choreographyEndSec(): number {
  return (
    TUNING.dropBlackoutSec + TUNING.dropWhiteSec + TUNING.dropAccentSec
  );
}

/**
 * Chorégraphie de drop applicable à une frame, ou `aucune`.
 *
 * Le mode réduit et un budget de flashs nul annulent toute la séquence : la
 * salle ne doit pas plonger dans le noir ni claquer si les flashs sont coupés.
 * Un drop trop faible après son attaque ne relance pas de politesse.
 */
export function dropChoreography(
  frame: FrameState,
  settings: Pick<RenderSettings, "reduced" | "flashes">,
): DropChoreography {
  if (settings.reduced) return AUCUNE;
  if (!Number.isFinite(settings.flashes) || settings.flashes <= 0) return AUCUNE;
  if (!Number.isFinite(frame.dropAge) || frame.dropAge < 0) return AUCUNE;
  if (clamp01(frame.drop) <= TUNING.dropChoreographyMin) return AUCUNE;
  if (frame.dropAge >= choreographyEndSec()) return AUCUNE;

  if (frame.dropAge < TUNING.dropBlackoutSec) {
    return { phase: "noir", white: 0, accentMix: 0 };
  }

  const whiteEnd = TUNING.dropBlackoutSec + TUNING.dropWhiteSec;
  if (frame.dropAge < whiteEnd) {
    return { phase: "blanc", white: whiteLevel(settings.flashes), accentMix: 0 };
  }

  // Le retour se fait progressivement : la teinte d'accent tient le début de la
  // phase, puis s'efface pour rendre la salle à l'ambiance sans saut visible.
  const offset = frame.dropAge - whiteEnd;
  const accentMix = envelopeAt(offset, {
    attackSec: 0,
    decaySec: TUNING.dropAccentSec,
    curve: 1,
  });
  return { phase: "accent", white: 0, accentMix };
}

/** Niveau du blanc de drop, adouci par le budget de flashs comme le strobe. */
function whiteLevel(flashes: number): number {
  // Même plancher que `strobeFor` : un budget partiel garde un éclat lisible,
  // un budget nul est déjà filtré plus haut.
  const budget = clamp01(flashes / 1.5);
  const force = TUNING.strobeBudgetFloor + (1 - TUNING.strobeBudgetFloor) * budget;
  return clamp01(TUNING.dropWhiteLevel * force);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
