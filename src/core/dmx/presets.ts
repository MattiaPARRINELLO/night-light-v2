/**
 * Effets manuels DMX (issue #152).
 *
 * Un preset est une photo de valeurs imposées à un ou plusieurs appareils. Il
 * ne remplace pas le directeur : il fournit une couche (overlay) que `AppDmx`
 * superpose à l'univers vivant tant qu'un effet est actif. Les fonctions de ce module
 * restent pures (sauf la persistance), pour être testables sans matériel.
 *
 * Le déclenchement vient de la page de setup, qui vit dans une autre fenêtre du
 * même navigateur. Comme le patch, on passe donc par `localStorage` : un onglet
 * écrit le preset actif, l'autre le relit à chaque image.
 */

import { UNIVERSE_SIZE } from "./patch";
import { persistDmx } from "./persist";
import type { ChannelFunction, ChannelSlot, Fixture, FixtureCategory, Patch } from "./types";

/**
 * Façon dont une cible se superpose à l'univers du directeur.
 *
 * `replace` impose la valeur, `add` l'ajoute (utile pour un flash), et
 * `multiply` atténue ce qui existe déjà sans jamais l'éteindre complètement.
 */
export const PRESET_BLEND_MODES = ["replace", "add", "multiply"] as const;

export type PresetBlendMode = (typeof PRESET_BLEND_MODES)[number];

export interface PresetTarget {
  /** Cible un appareil précis, ou tous ceux d'une catégorie si `fixtureId` est absent. */
  fixtureId?: string;
  category?: FixtureCategory;
  /** Valeurs imposées, 0 à 255. Une fonction absente n'est pas modifiée. */
  values: Partial<Record<ChannelFunction, number>>;
  /** Mode propre à la cible. Absent : mode du preset, puis `replace`. */
  mode?: PresetBlendMode;
}

export interface Preset {
  id: string;
  name: string;
  targets: PresetTarget[];
  /** Si vrai, l'effet reste actif jusqu'à un nouveau déclenchement. */
  hold: boolean;
  /** Mode par défaut des cibles. Absent : `replace`. */
  mode?: PresetBlendMode;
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
  "scanner",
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
  // exploitable et on jette le reste, comme pour le patch. Les champs ajoutés
  // depuis (mode de fusion) ou manquants (hold) sont normalisés au passage :
  // un preset enregistré par une version précédente reste utilisable.
  const presets: Preset[] = [];
  for (const entry of value) {
    const preset = readPreset(entry);
    if (preset !== null) presets.push(preset);
  }
  return presets;
}

/** Sauvegarde silencieuse : un quota plein ne casse pas la page de setup. */
export function savePresets(presets: Preset[]): void {
  const storage = localStorageOrNull();
  if (storage !== null) {
    try {
      storage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(presets, null, 2));
    } catch {
      // Quota dépassé ou stockage désactivé : les presets restent en mémoire.
    }
  }
  persistDmx("presets", presets);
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
  if (storage !== null) {
    try {
      if (active === null) {
        storage.removeItem(ACTIVE_PRESET_STORAGE_KEY);
      } else {
        storage.setItem(ACTIVE_PRESET_STORAGE_KEY, JSON.stringify(active));
      }
    } catch {
      // Stockage indisponible : le déclenchement reste local à cette fenêtre.
    }
  }
  // Le preset actif est un effet transitoire : il ne survit volontairement pas
  // au lancement, sinon une soirée commencerait avec un effet resté actif.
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
  if (preset.mode !== undefined && !isBlendMode(preset.mode)) {
    errors.push("mode : replace, add ou multiply attendu");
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
    if (target.mode !== undefined && !isBlendMode(target.mode)) {
      errors.push(`${label} : mode replace, add ou multiply attendu`);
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

/** Options de superposition d'un preset sur un univers existant. */
export interface OverlayOptions {
  /** Part du preset appliquée, 0 à 1. Sert au fondu de la couche navigateur. */
  amount?: number;
  /** Mode imposé, prioritaire sur le preset et sur chaque cible. */
  mode?: PresetBlendMode;
}

/**
 * Superpose un preset à un univers existant.
 *
 * L'univers du directeur n'est jamais remplacé : seuls les canaux visés par une
 * cible changent, les autres gardent leur valeur. `amount` permet d'entrer et
 * de sortir en fondu sans que le reste de la salle ne s'éteigne, et le mode
 * (`replace`, `add`, `multiply`) se résout dans cet ordre :
 * option d'appel, cible, preset, puis `replace`.
 */
export function overlayPreset(
  base: Uint8Array,
  preset: Preset,
  patch: Patch,
  options: OverlayOptions = {},
): Uint8Array {
  const univers = Uint8Array.from(base);
  const amount = clamp(options.amount ?? 1, 0, 1);
  if (amount <= 0) return univers;

  for (const target of preset.targets) {
    const mode = resolveBlendMode(options.mode, target.mode, preset.mode);
    const fixtures = matchingFixtures(target, patch);
    if (fixtures.length === 0) continue;

    const values = Object.entries(target.values) as [ChannelFunction, number][];
    for (const fixture of fixtures) {
      for (const [fn, value] of values) {
        if (!isDmxValue(value)) continue;
        // Un canal réservé appartient à l'appareil, pas au show : aucun preset
        // ne doit l'écrire, même importé avec une cible qui le nomme.
        if (fn === "reserve" || fn === "reset") continue;
        const slot = fixture.channels.find((channel) => channel.fn === fn);
        if (slot === undefined) continue;
        const index = slot.address - 1;
        const current = univers[index];
        if (current === undefined) continue;
        univers[index] = blend(current, slotValue(slot, value), mode, amount);
      }
    }
  }

  return univers;
}

/**
 * Univers produit par un preset, en partant d'un univers noir.
 *
 * Conservé pour les appelants qui veulent une photo isolée. Pour agir en direct
 * sans éteindre la salle, utiliser `overlayPreset` sur l'univers du directeur.
 */
export function presetUniverse(preset: Preset, patch: Patch): Uint8Array {
  return overlayPreset(new Uint8Array(UNIVERSE_SIZE), preset, patch);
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

/** Valeur de canal après min/max/invert, avant fusion. */
function slotValue(slot: ChannelSlot, raw: number): number {
  const min = slot.min ?? 0;
  const max = slot.max ?? 255;
  const scaled = Math.round(min + ((max - min) * clamp(raw, 0, 255)) / 255);
  return slot.invert === true ? 255 - scaled : scaled;
}

/** Fusionne une valeur cible avec la valeur courante, sans jamais déborder. */
function blend(
  current: number,
  target: number,
  mode: PresetBlendMode,
  amount: number,
): number {
  switch (mode) {
    case "add":
      return clamp(Math.round(current + target * amount), 0, 255);
    case "multiply":
      // amount = 0 laisse la valeur courante, amount = 1 applique le facteur.
      return clamp(Math.round(current * (1 + (target / 255 - 1) * amount)), 0, 255);
    default:
      return clamp(Math.round(current + (target - current) * amount), 0, 255);
  }
}

/** Premier mode valide de la liste, ou `replace`. */
function resolveBlendMode(...candidates: (PresetBlendMode | undefined)[]): PresetBlendMode {
  for (const candidate of candidates) {
    if (isBlendMode(candidate)) return candidate;
  }
  return "replace";
}

/**
 * Relit un preset stocké, en tolérant les champs ajoutés ou manquants.
 *
 * Un preset de la première version n'a ni `mode` ni forcément `hold` : on le
 * normalise au lieu de le jeter, et on ignore les valeurs de canal invalides.
 */
function readPreset(value: unknown): Preset | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || value.id === "") return null;
  if (typeof value.name !== "string" || value.name === "") return null;
  if (!Array.isArray(value.targets)) return null;

  const targets: PresetTarget[] = [];
  for (const entry of value.targets) {
    const target = readTarget(entry);
    if (target !== null) targets.push(target);
  }
  if (targets.length === 0) return null;

  const preset: Preset = {
    id: value.id,
    name: value.name,
    targets,
    hold: value.hold === true,
  };
  if (isBlendMode(value.mode)) preset.mode = value.mode;
  return preset;
}

/** Cible stockée, ou `null` quand ni l'appareil ni la catégorie ne sont valides. */
function readTarget(value: unknown): PresetTarget | null {
  if (!isRecord(value)) return null;

  const target: PresetTarget = { values: {} };
  if (typeof value.fixtureId === "string" && value.fixtureId !== "") {
    target.fixtureId = value.fixtureId;
  } else if (isCategory(value.category)) {
    target.category = value.category;
  } else {
    return null;
  }
  if (isBlendMode(value.mode)) target.mode = value.mode;

  if (isRecord(value.values)) {
    for (const [fn, raw] of Object.entries(value.values)) {
      if (!isDmxValue(raw)) continue;
      target.values[fn as ChannelFunction] = raw;
    }
  }
  return target;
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

function isCategory(value: unknown): value is FixtureCategory {
  return typeof value === "string" && CATEGORIES.includes(value as FixtureCategory);
}

function isBlendMode(value: unknown): value is PresetBlendMode {
  return typeof value === "string" && PRESET_BLEND_MODES.includes(value as PresetBlendMode);
}

function isDmxValue(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
