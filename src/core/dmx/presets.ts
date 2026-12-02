/**
 * Effets manuels DMX (issue #152).
 *
 * Un preset est une photo de valeurs imposées à un ou plusieurs appareils. Il
 * ne remplace pas le directeur : il fournit seulement l'univers d'override que
 * `AppDmx` applique tant qu'un effet est actif. Les fonctions de ce module
 * restent pures (sauf la persistance), pour être testables sans matériel.
 *
 * Le déclenchement vient de la page de setup, qui vit dans une autre fenêtre du
 * même navigateur. Comme le patch, on passe donc par `localStorage` : un onglet
 * écrit le preset actif, l'autre le relit à chaque image.
 */

import { UNIVERSE_SIZE } from "./patch";
import type { ChannelFunction, ChannelSlot, Fixture, FixtureCategory, Patch } from "./types";

export interface PresetTarget {
  /** Cible un appareil précis, ou tous ceux d'une catégorie si `fixtureId` est absent. */
  fixtureId?: string;
  category?: FixtureCategory;
  /** Valeurs imposées, 0 à 255. Une fonction absente n'est pas modifiée. */
  values: Partial<Record<ChannelFunction, number>>;
}

export interface Preset {
  id: string;
  name: string;
  targets: PresetTarget[];
  /** Si vrai, l'effet reste actif jusqu'à un nouveau déclenchement. */
  hold: boolean;
}

/** Preset actuellement déclenché, partagé entre la page de setup et le show. */
export interface ActivePreset {
  id: string;
  /**
   * Numéro de déclenchement, strictement croissant.
   *
   * Un simple identifiant ne suffit pas : recliquer sur le même pad doit
   * relancer le délai de libération, donc compter comme un nouvel évènement.
   */
  serial: number;
  /** Horodatage epoch du déclenchement, pour l'affichage. */
  at: number;
}

export const PRESETS_STORAGE_KEY = "night-light-dmx-presets";
export const ACTIVE_PRESET_STORAGE_KEY = "night-light-dmx-active-preset";

const CATEGORIES: readonly FixtureCategory[] = [
  "wash-fixe",
  "wash-mobile",
  "lyre",
  "strobe",
  "barre",
];

export function createPreset(id: string, name: string, targets: PresetTarget[]): Preset {
  return { id, name, targets, hold: false };
}

/** Recharge les presets locaux. Un stockage illisible ou corrompu donne une liste vide. */
export function loadPresets(): Preset[] {
  const storage = localStorageOrNull();
  if (storage === null) return [];

  let raw: string | null;
  try {
    raw = storage.getItem(PRESETS_STORAGE_KEY);
  } catch {
    return [];
  }
  if (raw === null) return [];

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];

  // Un preset abîmé ne doit pas masquer les autres : on garde ce qui est
  // exploitable et on jette le reste, comme pour le patch.
  return value.filter(isPreset);
}

/** Sauvegarde silencieuse : un quota plein ne casse pas la page de setup. */
export function savePresets(presets: Preset[]): void {
  const storage = localStorageOrNull();
  if (storage === null) return;

  try {
    storage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(presets, null, 2));
  } catch {
    // Quota dépassé ou stockage désactivé : les presets restent en mémoire.
  }
}

/** Preset déclenché, ou `null` quand rien n'est actif. */
export function loadActivePreset(): ActivePreset | null {
  const storage = localStorageOrNull();
  if (storage === null) return null;

  let raw: string | null;
  try {
    raw = storage.getItem(ACTIVE_PRESET_STORAGE_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;

  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value)) return null;
    if (typeof value.id !== "string" || value.id === "") return null;
    if (typeof value.serial !== "number" || !Number.isFinite(value.serial)) return null;
    if (typeof value.at !== "number" || !Number.isFinite(value.at)) return null;
    return { id: value.id, serial: value.serial, at: value.at };
  } catch {
    return null;
  }
}

/** Écrit le preset actif. `null` libère l'effet pour toutes les fenêtres. */
export function saveActivePreset(active: ActivePreset | null): void {
  const storage = localStorageOrNull();
  if (storage === null) return;

  try {
    if (active === null) {
      storage.removeItem(ACTIVE_PRESET_STORAGE_KEY);
      return;
    }
    storage.setItem(ACTIVE_PRESET_STORAGE_KEY, JSON.stringify(active));
  } catch {
    // Stockage indisponible : le déclenchement reste local à cette fenêtre.
  }
}

/** Erreurs d'un preset, en français et cumulatives. Jamais d'exception. */
export function validatePreset(preset: Preset): string[] {
  const errors: string[] = [];

  if (typeof preset.id !== "string" || preset.id === "") {
    errors.push("id : chaîne non vide attendue");
  }
  if (typeof preset.name !== "string" || preset.name === "") {
    errors.push("name : chaîne non vide attendue");
  }
  if (!Array.isArray(preset.targets) || preset.targets.length === 0) {
    errors.push("targets : au moins une cible attendue");
    return errors;
  }

  preset.targets.forEach((target, index) => {
    const label = `cible ${index + 1}`;
    if (!isRecord(target)) {
      errors.push(`${label} : objet attendu`);
      return;
    }

    const hasFixture = typeof target.fixtureId === "string" && target.fixtureId !== "";
    const hasCategory =
      typeof target.category === "string" &&
      CATEGORIES.includes(target.category as FixtureCategory);
    if (!hasFixture && !hasCategory) {
      errors.push(`${label} : fixtureId ou category attendu`);
    }

    if (!isRecord(target.values)) {
      errors.push(`${label} : values doit être un objet`);
      return;
    }
    const entries = Object.entries(target.values);
    if (entries.length === 0) {
      errors.push(`${label} : au moins une fonction attendue`);
    }
    for (const [fn, value] of entries) {
      if (!isDmxValue(value)) {
        errors.push(`${label}, ${fn} : entier entre 0 et 255 attendu`);
      }
    }
  });

  return errors;
}

/**
 * Univers produit par un preset, en partant d'un univers noir.
 *
 * Une cible inconnue est ignorée, jamais levée : un appareil supprimé du patch
 * ne doit pas empêcher de déclencher les autres effets.
 */
export function presetUniverse(preset: Preset, patch: Patch): Uint8Array {
  const univers = new Uint8Array(UNIVERSE_SIZE);

  for (const target of preset.targets) {
    const fixtures = matchingFixtures(target, patch);
    if (fixtures.length === 0) continue;

    const values = Object.entries(target.values) as [ChannelFunction, number][];
    for (const fixture of fixtures) {
      for (const [fn, value] of values) {
        if (!isDmxValue(value)) continue;
        const slot = fixture.channels.find((channel) => channel.fn === fn);
        if (slot === undefined) continue;
        writeSlot(univers, slot, value);
      }
    }
  }

  return univers;
}

/** Appareils visés : l'identifiant précis l'emporte sur la catégorie. */
function matchingFixtures(target: PresetTarget, patch: Patch): Fixture[] {
  if (typeof target.fixtureId === "string" && target.fixtureId !== "") {
    const fixture = patch.fixtures.find((candidate) => candidate.id === target.fixtureId);
    return fixture === undefined ? [] : [fixture];
  }
  if (typeof target.category !== "string") return [];
  return patch.fixtures.filter((fixture) => fixture.category === target.category);
}

/** Écrit une valeur sur un canal, avec la même règle min/max/invert que le directeur. */
function writeSlot(univers: Uint8Array, slot: ChannelSlot, raw: number): void {
  const min = slot.min ?? 0;
  const max = slot.max ?? 255;
  const scaled = Math.round(min + ((max - min) * clamp(raw, 0, 255)) / 255);
  const value = slot.invert === true ? 255 - scaled : scaled;
  const index = slot.address - 1;
  if (index < 0 || index >= univers.length) return;
  univers[index] = clamp(Math.round(value), 0, 255);
}

function isPreset(value: unknown): value is Preset {
  if (!isRecord(value)) return false;
  if (typeof value.id !== "string" || value.id === "") return false;
  if (typeof value.name !== "string" || value.name === "") return false;
  if (typeof value.hold !== "boolean") return false;
  if (!Array.isArray(value.targets)) return false;
  return value.targets.every(isTarget);
}

function isTarget(value: unknown): value is PresetTarget {
  if (!isRecord(value)) return false;
  const hasFixture = typeof value.fixtureId === "string" && value.fixtureId !== "";
  const hasCategory =
    typeof value.category === "string" &&
    CATEGORIES.includes(value.category as FixtureCategory);
  if (!hasFixture && !hasCategory) return false;
  return isRecord(value.values);
}

function localStorageOrNull(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDmxValue(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
