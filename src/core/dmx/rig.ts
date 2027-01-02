/**
 * Profil de la salle : combien de têtes mobiles, et de quel côté.
 *
 * Le même directeur ne peut pas produire un solo, un duo et une troupe avec la
 * même grammaire. Ce module lit le patch une fois par image et résume ce qui
 * est réellement installé, sans réglage utilisateur supplémentaire.
 */

import { spatialRoom } from "./spatial";
import type { Fixture, Patch } from "./types";

export type RigMode = "solo" | "couple" | "duo" | "troupe";

export interface RigProfile {
  mode: RigMode;
  /** Nombre de têtes mobiles (lyres, scanners et washes mobiles). */
  mobileCount: number;
  /** Vrai si au moins une tête est franchement à gauche. */
  hasLeft: boolean;
  /** Vrai si au moins une tête est franchement à droite. */
  hasRight: boolean;
  /**
   * Rang latéral normalisé -1 (gauche), 0 (centre), +1 (droite) de chaque
   * wash mobile du trio, indexé par identifiant d'appareil. Présent seulement
   * quand le prédicat canonique `trioProfileFor` est vrai.
   */
  lateralRanks?: Readonly<Record<string, number>>;
  /** Vrai quand le patch complet forme exactement trois washes mobiles. */
  trio?: boolean;
}

/** Rangs latéraux du trio, prêts à être lus par appareil. */
export interface TrioProfile {
  /** Rang normalisé par identifiant de wash mobile, -1 à gauche, +1 à droite. */
  ranks: Readonly<Record<string, number>>;
}

/**
 * Prédicat canonique du trio : exactement trois têtes mobiles dans le patch
 * complet, scanners compris, et toutes de catégorie `wash-mobile`. Les washes
 * fixes ne comptent pas parmi les mobiles et ne bloquent donc pas le trio.
 */
export function trioProfileFor(patch: Patch): TrioProfile | null {
  const byId = new Map(patch.fixtures.map((fixture) => [fixture.id, fixture]));
  const mobiles = spatialRoom(patch).fixtures.filter((entry) => {
    const fixture = byId.get(entry.fixtureId);
    return fixture !== undefined && isMobile(fixture);
  });
  if (mobiles.length !== 3) return null;
  const allWash = mobiles.every(
    (entry) => byId.get(entry.fixtureId)?.category === "wash-mobile",
  );
  if (!allWash) return null;
  const ranks: Record<string, number> = {};
  mobiles.forEach((entry, index) => {
    ranks[entry.fixtureId] = lateralRankFor(index, 3);
  });
  return { ranks };
}

/**
 * Rang latéral normalisé d'un mobile, -1 à gauche, 0 au centre, +1 à droite.
 *
 * Le rang dérive uniquement de l'ordre spatial des mobiles, déjà triés de
 * gauche à droite par la salle : il reste donc net et symétrique même si la
 * géométrie réelle est décalée ou ambiguë près du centre.
 */
export function lateralRankFor(index: number, count: number): number {
  if (count <= 1) return 0;
  const clampedIndex = clamp(Math.round(index), 0, count - 1);
  return (clampedIndex / (count - 1)) * 2 - 1;
}

/**
 * Appareils qui décident du mode de la salle.
 *
 * Les scanners sont des renforts : dès que la salle a déjà deux appareils sans
 * eux (un couple fixe + mobile, deux washes, une troupe de lyres), ils
 * s'ajoutent au spectacle sans changer sa grammaire. Dans une salle qui n'a
 * qu'eux ou un seul autre appareil, ils redeviennent des appareils de base.
 */
export function rigFixtures(patch: Patch): Fixture[] {
  const base = patch.fixtures.filter((fixture) => fixture.category !== "scanner");
  if (base.length >= 2) return base;
  return [...patch.fixtures];
}

/** Résume la salle en un mode de jeu et deux côtés, lus sur le modèle spatial. */
export function rigProfile(patch: Patch): RigProfile {
  const selected = rigFixtures(patch);
  const byId = new Map(selected.map((fixture) => [fixture.id, fixture]));
  const mobile = spatialRoom(patch).fixtures.filter((entry) => {
    const fixture = byId.get(entry.fixtureId);
    return fixture !== undefined && isMobile(fixture);
  });
  const hasLeft = mobile.some((entry) => entry.side === "gauche");
  const hasRight = mobile.some((entry) => entry.side === "droite");
  const count = mobile.length;
  const total = selected.length;
  const trio = trioProfileFor(patch);

  const profile: RigProfile = {
    mode: rigMode(count, total),
    mobileCount: count,
    hasLeft,
    hasRight,
  };
  if (trio !== null) {
    profile.lateralRanks = trio.ranks;
    profile.trio = true;
  }
  return profile;
}

/**
 * Mode de jeu de la salle.
 *
 * Le solo est réservé à l'appareil unique (une seule tête mobile, rien
 * d'autre) : une salle à deux émetteurs dont un seul mobile forme un couple,
 * pas un solo. Deux têtes mobiles font un duo, le reste une troupe.
 */
function rigMode(mobileCount: number, totalFixtures: number): RigMode {
  if (mobileCount === 1 && totalFixtures === 1) return "solo";
  if (mobileCount === 1 && totalFixtures === 2) return "couple";
  if (mobileCount === 2) return "duo";
  return "troupe";
}

/** Vrai si l'appareil est une tête mobile. */
export function isMobile(fixture: Fixture): boolean {
  return (
    fixture.category === "lyre" ||
    fixture.category === "wash-mobile" ||
    fixture.category === "scanner"
  );
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}
