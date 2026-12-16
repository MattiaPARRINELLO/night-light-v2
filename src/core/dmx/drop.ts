/**
 * Chorégraphie de drop du monolight.
 *
 * Un seul appareil ne peut pas raconter un drop en se contentant de remonter en
 * luminosité : il lui faut une séquence courte et lisible. La salle se coupe un
 * instant, claque en blanc, puis revient sur une teinte d'afterglow qui évolue
 * pendant la section. Les durées, la couleur et le style de strobe viennent de
 * la signature du drop (force, rang, teinte) et restent une fonction pure de la
 * frame : deux frames identiques donnent la même phase.
 */

import type { FrameState } from "../families/types";
import type { RenderSettings } from "../../types";
import { envelopeAt } from "./envelope";
import { hash01 } from "./hash";
import type { DropHue, DropStrobes } from "../show";
import type { StrobeStyle } from "./strobe";
import { TUNING } from "./tuning";

/** Phase courante d'un drop sur une salle à un seul appareil. */
export type DropPhase = "aucune" | "noir" | "blanc" | "accent";

/** Couleur tenue par l'afterglow d'un drop. */
export type DropColorMode = "accent" | "theme" | "bicolore";

/** Profil gradué d'un drop, dérivé de sa signature ou de la frame seule. */
export interface DropProfile {
  /** Rang du drop dans le morceau. */
  rank: number;
  /** Force de l'impact, 0..1. */
  strength: number;
  color: DropColorMode;
  strobeStyle: StrobeStyle;
  blackoutSec: number;
  whiteSec: number;
  whiteLevel: number;
  afterglowSec: number;
}

/** État de la chorégraphie de drop à un instant donné. */
export interface DropChoreography {
  phase: DropPhase;
  /** Niveau de l'éclat blanc, 0..1. Nul hors de la phase blanche. */
  white: number;
  /** Part de virage de teinte vers l'accent, 0..1. */
  hueMix: number;
  /** Couleur cible de l'afterglow. */
  color: DropColorMode;
  /** Afterglow restant, 0..1 : décroît sur la durée réelle de la section. */
  glow: number;
  /**
   * Pointe blanche de seconde moitié, dernier temps de mesure.
   *
   * Vrai seulement en drop mono après le seuil de voyage : le strobe blanc du
   * groove prend alors le pas sur l'excursion de teinte le temps de ce temps,
   * jamais les deux sur la même frame.
   */
  whiteSpike: boolean;
  strobeStyle: StrobeStyle;
  strength: number;
  rank: number;
  blackoutSec: number;
  whiteSec: number;
  afterglowSec: number;
}

const AUCUNE: DropChoreography = {
  phase: "aucune",
  white: 0,
  hueMix: 0,
  color: "accent",
  glow: 0,
  whiteSpike: false,
  strobeStyle: "couleur",
  strength: 0,
  rank: 0,
  blackoutSec: 0,
  whiteSec: 0,
  afterglowSec: 0,
};

/** Style de strobe tiré d'une variation 0..1, pour les frames sans signature. */
export function dropStyleForVariant(variant: number): StrobeStyle {
  if (variant < 0.3) return "blanc";
  if (variant < 0.58) return "couleur";
  if (variant < 0.82) return "cotes";
  return "coupe";
}

/** Profil gradué de la frame : force, rang, couleur, durées et style. */
export function dropProfileFor(frame: FrameState): DropProfile {
  const signature = frame.scene.drop;
  const rank = Math.max(
    0,
    Math.floor(
      Number.isFinite(signature?.rank)
        ? signature!.rank!
        : Number.isFinite(frame.scene.index)
          ? frame.scene.index
          : 0,
    ),
  );
  const strength = clamp01(signature?.strength ?? frame.drop);
  const variant = hash01(frame.seed, frame.scene.index, rank * 53 + 17);
  const color = colorForSignature(signature?.hue);
  const strobeStyle =
    signature !== undefined
      ? styleForStrobes(signature.strobes)
      : dropStyleForVariant(variant);

  const rankLift = Math.min(rank, 4) * TUNING.dropRankDurationLift;
  const blackoutScale =
    TUNING.dropBlackoutMinScale + (1 - TUNING.dropBlackoutMinScale) * strength;
  const whiteScale = TUNING.dropWhiteMinScale + (1 - TUNING.dropWhiteMinScale) * strength;
  const blackoutSec = TUNING.dropBlackoutSec * blackoutScale * (1 + rankLift);
  const whiteSec = TUNING.dropWhiteSec * whiteScale * (1 + rankLift * 0.5);
  const whiteLevel = clamp01(
    TUNING.dropWhiteFloor + (TUNING.dropWhiteLevel - TUNING.dropWhiteFloor) * strength,
  );

  const inDropScene = frame.scene.role === "drop" || frame.scene.reason === "drop";
  const sceneSpan = frame.scene.end - frame.scene.start;
  const remaining =
    inDropScene && Number.isFinite(sceneSpan) && sceneSpan > 0
      ? Math.max(0.2, sceneSpan - blackoutSec - whiteSec)
      : TUNING.dropAccentSec * (0.7 + 0.3 * strength);
  const share = clamp01(
    TUNING.dropAfterglowMinShare +
      (1 - TUNING.dropAfterglowMinShare) * strength +
      Math.min(rank, 4) * 0.02,
  );
  const afterglowSec = Math.max(0.1, remaining * share);

  return {
    rank,
    strength,
    color,
    strobeStyle,
    blackoutSec,
    whiteSec,
    whiteLevel,
    afterglowSec,
  };
}

/**
 * Chorégraphie de drop applicable à une frame, ou `aucune`.
 *
 * Le mode réduit et un budget de flashs nul annulent toute la séquence : la
 * salle ne doit pas plonger dans le noir ni claquer si les flashs sont coupés.
 * Un drop trop faible ne relance pas de politesse.
 */
export function dropChoreography(
  frame: FrameState,
  settings: Pick<RenderSettings, "reduced" | "flashes">,
  pair = false,
): DropChoreography {
  if (settings.reduced || frame.reduced === true) return AUCUNE;
  if (!Number.isFinite(settings.flashes) || settings.flashes <= 0) return AUCUNE;
  if (!Number.isFinite(frame.dropAge) || frame.dropAge < 0) return AUCUNE;

  const profile = dropProfileFor(frame);
  if (profile.strength <= TUNING.dropChoreographyMin) return AUCUNE;

  const totalSec = profile.blackoutSec + profile.whiteSec + profile.afterglowSec;
  if (frame.dropAge >= totalSec) return AUCUNE;

  const base: DropChoreography = {
    phase: "noir",
    white: 0,
    hueMix: 0,
    color: profile.color,
    glow: 0,
    whiteSpike: false,
    strobeStyle: profile.strobeStyle,
    strength: profile.strength,
    rank: profile.rank,
    blackoutSec: profile.blackoutSec,
    whiteSec: profile.whiteSec,
    afterglowSec: profile.afterglowSec,
  };

  if (frame.dropAge < profile.blackoutSec) return base;

  const whiteEnd = profile.blackoutSec + profile.whiteSec;
  if (frame.dropAge < whiteEnd) {
    return { ...base, phase: "blanc", white: profile.whiteLevel };
  }

  const offset = frame.dropAge - whiteEnd;
  const glow = envelopeAt(offset, {
    attackSec: 0,
    decaySec: profile.afterglowSec,
    curve: TUNING.dropAfterglowCurve,
  });
  return {
    ...base,
    phase: "accent",
    hueMix: afterglowHueMix(frame, profile, offset, glow, pair),
    glow,
    whiteSpike: singleDropWhiteSpike(frame, profile),
  };
}

/**
 * Pointe blanche du drop mono en seconde moitié.
 *
 * Même seuil que le voyage de teinte : après le partage de départ, le dernier
 * temps de chaque mesure est la pointe. Le groove de drop la joue en blanc
 * (voir strobe.ts, mode solo uniquement) et le directeur lui donne le pas sur
 * l'excursion de teinte ce temps-là. Fonction pure de la frame et du profil.
 */
export function singleDropWhiteSpike(frame: FrameState, profile: DropProfile): boolean {
  if (!Number.isFinite(frame.dropAge) || frame.dropAge < 0) return false;
  const offset = frame.dropAge - profile.blackoutSec - profile.whiteSec;
  if (offset < profile.afterglowSec * TUNING.singleDropTravelStartShare) return false;
  const beats = frame.meterBeats === 3 ? 3 : 4;
  const rawBeat =
    frame.beatInBar !== undefined && Number.isFinite(frame.beatInBar)
      ? frame.beatInBar
      : frame.beatIndex % beats;
  const beatInBar = ((Math.floor(rawBeat) % beats) + beats) % beats;
  return beatInBar === beats - 1;
}

/**
 * Part de virage vers l'accent pendant l'afterglow, 0..1.
 *
 * Première partie : la signature garde son comportement d'origine (thème tenu,
 * accent qui décroît avec l'afterglow, bicolore alterné par temps). Seconde
 * partie (drop mono uniquement, ce module n'est appelé que si singleFixture) :
 * la teinte part en excursion brève vers l'accent puis revient au thème, par
 * cycles alignés sur les temps. Une excursion par cycle, deux temps de repos
 * sur le thème : le voyage se lit en pleine puissance sans déplacer la
 * moyenne de teinte de la section, le retour régulier au thème l'ancre.
 * Le fondu sur le premier temps évite une coupe de teinte pour la signature
 * accent, dont le mélange hérité n'est pas nul au seuil du voyage.
 */
function afterglowHueMix(
  frame: FrameState,
  profile: DropProfile,
  offset: number,
  glow: number,
  pair = false,
): number {
  const beatSec = beatPeriodSec(frame);
  if (profile.color === "bicolore") {
    const beat = Math.floor(offset / beatSec);
    return beat % 2 === 0 ? glow : 0;
  }
  const legacy = profile.color === "theme" ? 0 : glow;
  const travelStartSec = profile.afterglowSec * TUNING.singleDropTravelStartShare;
  const startBeat = Math.ceil(travelStartSec / beatSec);
  const offsetBeats = offset / beatSec;
  if (!Number.isFinite(offsetBeats) || offsetBeats < startBeat) return legacy;

  const localBeats = offsetBeats - startBeat;
  const cycle = Math.max(2, TUNING.singleDropTravelCycleBeats);
  const position = localBeats % cycle;
  const excursion = position < 1 ? position : position < 2 ? 2 - position : 0;
  const depth =
    (pair ? TUNING.pairDropTravelDepth : TUNING.singleDropTravelDepth) *
    (0.65 + 0.35 * clamp01(profile.strength));
  const travel = excursion * depth;
  const blend = clamp01(localBeats);
  return clamp01(legacy * (1 - blend) + travel * blend);
}

/** Période d'alternance bicolore, bornée pour rester lisible. */
function beatPeriodSec(frame: FrameState): number {
  const gap = frame.beatGapAverage ?? frame.beatGap ?? TUNING.dropBicolorBeatSec;
  if (!Number.isFinite(gap) || gap <= 0) return TUNING.dropBicolorBeatSec;
  return Math.min(1.5, Math.max(0.2, gap));
}

function colorForSignature(hue: DropHue | undefined): DropColorMode {
  if (hue === "contraste") return "theme";
  if (hue === "bicolore") return "bicolore";
  return "accent";
}

/** Traduit le motif de strobes du plan en style lisible par le directeur DMX. */
function styleForStrobes(strobes: DropStrobes): StrobeStyle {
  if (strobes === "double") return "cotes";
  if (strobes === "cascade") return "coupe";
  return "couleur";
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
