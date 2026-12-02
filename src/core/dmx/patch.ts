/**
 * Validation, sérialisation, allocation d'adresses et persistance du patch DMX.
 *
 * Le patch vient de l'interface ou du stockage local, donc d'une donnée non
 * fiable. La validation est volontairement défensive et cumulative : elle
 * renvoie toutes les erreurs d'un coup pour éviter à l'utilisateur de corriger
 * un problème à la fois. Aucune fonction de ce module ne doit lever, car un
 * patch corrompu ne doit jamais empêcher l'application de démarrer.
 */

import type {
  AimZone,
  ChannelFunction,
  FixtureCategory,
  Patch,
  Room,
  ZoneCircle,
} from "./types";
import { TUNING } from "./tuning";
import { defaultZone } from "./zone";

export const PATCH_STORAGE_KEY = "night-light-dmx-patch";
export const UNIVERSE_SIZE = 512;

/** Au-delà, la page de setup devient impraticable et le patch suspect. */
const MAX_FIXTURES = 64;

const CATEGORIES: readonly FixtureCategory[] = [
  "wash-fixe",
  "wash-mobile",
  "lyre",
  "strobe",
  "barre",
];

const FUNCTIONS: readonly ChannelFunction[] = [
  "pan",
  "pan-fin",
  "tilt",
  "tilt-fin",
  "dimmer",
  "strobe",
  "vitesse",
  "rouge",
  "vert",
  "bleu",
  "blanc",
  "couleur",
  "gobo",
  "prisme",
  "zoom",
  "macro",
];

/**
 * Canaux qui composent une couleur par synthèse additive.
 *
 * `blanc` en est exclu : sur une lyre, c'est souvent un segment blanc dédié qui
 * coexiste avec la roue de couleurs, pas un quatrième canal de mélange RVB.
 */
const COLOR_MIX_FUNCTIONS: readonly ChannelFunction[] = ["rouge", "vert", "bleu"];

/** Canaux de mouvement, présents ou absents selon la catégorie. */
const DIRECTION_FUNCTIONS: readonly ChannelFunction[] = ["pan", "pan-fin", "tilt", "tilt-fin"];

const PROTOCOLS: readonly string[] = ["open-dmx", "udmx"];

type Validation = { ok: true; patch: Patch } | { ok: false; errors: string[] };

/**
 * Patch minimal valide : une salle de taille neutre, aucun appareil, une
 * détection automatique du port. C'est aussi le repli quand le stockage est
 * illisible.
 */
export function createEmptyPatch(): Patch {
  const room: Room = { width: 10, depth: 8, height: 4 };
  return {
    version: 1,
    room,
    fixtures: [],
    transport: { protocol: "open-dmx", device: "" },
    zone: defaultZone(room),
  };
}

/**
 * Vérifie un patch inconnu et renvoie toutes les erreurs ensemble.
 *
 * Le transtypage final est sûr : chaque champ consommé par le reste du code a
 * été contrôlé, et les règles croisées (adresses, catégories, couleur) aussi.
 */
export function validatePatch(value: unknown): Validation {
  if (!isRecord(value)) return { ok: false, errors: ["le patch doit être un objet"] };

  const errors: string[] = [];

  if (value.version !== 1) errors.push("version : 1 attendu");
  const room = readRoom(value.room, errors);

  const ids = new Map<string, string>();
  const addresses = new Map<number, string>();
  if (!Array.isArray(value.fixtures)) {
    errors.push("fixtures : tableau attendu");
  } else {
    if (value.fixtures.length > MAX_FIXTURES) {
      errors.push(`fixtures : ${MAX_FIXTURES} appareils au plus`);
    }
    value.fixtures.forEach((fixture, index) => {
      validateFixture(fixture, index, ids, addresses, errors);
    });
  }

  validateTransport(value.transport, errors);
  // Une zone absente n'est pas une erreur : un patch enregistré avant #182 doit
  // rester valide et recevoir la zone par défaut de sa salle.
  const zone = readZone(value.zone, room, errors);

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    // Le patch repart avec sa zone normalisée, seule façon d'assurer que tout
    // consommateur du patch en dispose, même après un import ancien.
    patch: { ...(value as unknown as Patch), zone: zone as AimZone },
  };
}

/** Lit un patch sérialisé, sans jamais lever sur un JSON invalide. */
export function parsePatch(json: string): Validation {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { ok: false, errors: ["JSON invalide"] };
  }
  return validatePatch(value);
}

/** Format lisible et stable, utilisé pour l'export et le stockage local. */
export function serializePatch(patch: Patch): string {
  return JSON.stringify(patch, null, 2);
}

/** Recharge le patch local, ou le patch vide si le stockage est indisponible. */
export function loadPatch(): Patch {
  const storage = localStorageOrNull();
  if (storage === null) return createEmptyPatch();

  let raw: string | null;
  try {
    raw = storage.getItem(PATCH_STORAGE_KEY);
  } catch {
    return createEmptyPatch();
  }
  if (raw === null) return createEmptyPatch();

  const result = parsePatch(raw);
  return result.ok ? result.patch : createEmptyPatch();
}

/** Sauvegarde silencieuse : un stockage plein ou bloqué ne casse pas le setup. */
export function savePatch(patch: Patch): void {
  const storage = localStorageOrNull();
  if (storage === null) return;

  try {
    storage.setItem(PATCH_STORAGE_KEY, serializePatch(patch));
  } catch {
    // Quota dépassé ou stockage désactivé : le patch reste valide en mémoire.
  }
}

/**
 * Première plage libre de `channelCount` canaux consécutifs.
 *
 * L'adresse de départ est choisie pour que le dernier canal reste dans
 * l'univers, ce qui évite un débordement silencieux côté serveur.
 */
export function allocateAddress(patch: Patch, channelCount: number): number | null {
  if (!Number.isInteger(channelCount) || channelCount <= 0 || channelCount > UNIVERSE_SIZE) {
    return null;
  }

  const occupied = new Set<number>();
  for (const fixture of patch.fixtures) {
    for (const channel of fixture.channels) occupied.add(channel.address);
  }

  const lastStart = UNIVERSE_SIZE - channelCount + 1;
  for (let start = 1; start <= lastStart; start += 1) {
    if (rangeIsFree(start, channelCount, occupied)) return start;
  }
  return null;
}

function rangeIsFree(start: number, count: number, occupied: Set<number>): boolean {
  for (let offset = 0; offset < count; offset += 1) {
    if (occupied.has(start + offset)) return false;
  }
  return true;
}

/** `localStorage` peut lui-même lever (cookies bloqués), d'où le try/catch. */
function localStorageOrNull(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readRoom(value: unknown, errors: string[]): Room | null {
  if (!isRecord(value)) {
    errors.push("room : objet attendu");
    return null;
  }
  let valid = true;
  for (const axis of ["width", "depth", "height"] as const) {
    const size = value[axis];
    if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) {
      errors.push(`room.${axis} : nombre fini strictement positif attendu`);
      valid = false;
    }
  }
  if (!valid) return null;
  return {
    width: value.width as number,
    depth: value.depth as number,
    height: value.height as number,
  };
}

/**
 * Valide la zone visée et renvoie sa forme normalisée.
 *
 * Une zone absente prend la valeur par défaut de la salle. Sans salle valide,
 * la containment ne peut pas être vérifiée et une erreur de salle est déjà
 * signalée : la zone n'ajoute pas de bruit.
 */
function readZone(value: unknown, room: Room | null, errors: string[]): AimZone | null {
  if (value === undefined) return room === null ? null : defaultZone(room);
  if (room === null) return null;
  if (!isRecord(value)) {
    errors.push("zone : objet attendu");
    return null;
  }

  const area = readCircle(value.area, "zone.area", room, errors);
  const dead =
    value.dead === null || value.dead === undefined
      ? null
      : readCircle(value.dead, "zone.dead", room, errors);

  const height = value.height;
  if (
    typeof height !== "number" ||
    !Number.isFinite(height) ||
    height < TUNING.zoneMinHeightM ||
    height > room.height
  ) {
    errors.push(
      `zone.height : hauteur entre ${TUNING.zoneMinHeightM} et ${room.height} attendue`,
    );
  }

  if (area === null || (dead === null && value.dead !== null && value.dead !== undefined)) {
    return null;
  }
  return {
    area,
    dead,
    height: height as number,
  };
}

/** Lit un disque au sol et vérifie qu'il tient entièrement dans la salle. */
function readCircle(
  value: unknown,
  label: string,
  room: Room,
  errors: string[],
): ZoneCircle | null {
  if (!isRecord(value)) {
    errors.push(`${label} : objet attendu`);
    return null;
  }

  let valid = true;
  if (!isRecord(value.center)) {
    errors.push(`${label}.center : objet attendu`);
    valid = false;
  } else {
    for (const axis of ["x", "z"] as const) {
      const coordinate = value.center[axis];
      if (typeof coordinate !== "number" || !Number.isFinite(coordinate)) {
        errors.push(`${label}.center.${axis} : nombre fini attendu`);
        valid = false;
      }
    }
  }

  const radius = value.radius;
  if (typeof radius !== "number" || !Number.isFinite(radius) || radius <= 0) {
    errors.push(`${label}.radius : rayon fini strictement positif attendu`);
    valid = false;
  }

  if (!valid) return null;

  const center = value.center as { x: number; z: number };
  const halfWidth = room.width / 2;
  const halfDepth = room.depth / 2;
  if (
    Math.abs(center.x) + (radius as number) > halfWidth ||
    Math.abs(center.z) + (radius as number) > halfDepth
  ) {
    errors.push(`${label} : le disque doit tenir dans la salle`);
  }

  return { center: { x: center.x, z: center.z }, radius: radius as number };
}

function validateTransport(value: unknown, errors: string[]): void {
  if (!isRecord(value)) {
    errors.push("transport : objet attendu");
    return;
  }
  if (typeof value.protocol !== "string" || !PROTOCOLS.includes(value.protocol)) {
    errors.push("transport.protocol : open-dmx ou udmx attendu");
  }
  if (typeof value.device !== "string") {
    errors.push("transport.device : chaîne attendue");
  }
}

function validateFixture(
  value: unknown,
  index: number,
  ids: Map<string, string>,
  addresses: Map<number, string>,
  errors: string[],
): void {
  let label = `appareil #${index + 1}`;
  if (!isRecord(value)) {
    errors.push(`${label} : objet attendu`);
    return;
  }

  if (typeof value.id === "string" && value.id.length > 0) {
    label = `appareil "${value.id}"`;
    if (!/^[a-z0-9-]+$/.test(value.id)) {
      errors.push(`${label} : identifiant limité à [a-z0-9-]`);
    }
    const previous = ids.get(value.id);
    if (previous !== undefined) {
      errors.push(`${label} : identifiant déjà utilisé par ${previous}`);
    } else {
      ids.set(value.id, label);
    }
  } else {
    errors.push(`${label} : identifiant non vide attendu`);
  }

  if (typeof value.name !== "string" || value.name.length === 0) {
    errors.push(`${label} : nom non vide attendu`);
  }

  const category = readCategory(value.category, label, errors);

  const functions = new Set<ChannelFunction>();
  if (Array.isArray(value.channels)) {
    value.channels.forEach((channel, channelIndex) => {
      const fn = validateChannel(channel, label, channelIndex, addresses, errors);
      if (fn !== null) functions.add(fn);
    });
  } else {
    errors.push(`${label} : channels doit être un tableau`);
  }

  // Sans catégorie valide, les règles qui en dépendent n'ont pas de sens ; on
  // continue quand même pour signaler les autres champs mal formés.
  if (category !== null) validateCategoryRules(category, value, functions, label, errors);
  validatePlacement(value.placement, label, errors);
}

function readCategory(
  value: unknown,
  label: string,
  errors: string[],
): FixtureCategory | null {
  if (typeof value !== "string" || !CATEGORIES.includes(value as FixtureCategory)) {
    errors.push(`${label} : catégorie inconnue`);
    return null;
  }
  return value as FixtureCategory;
}

function validateCategoryRules(
  category: FixtureCategory,
  fixture: Record<string, unknown>,
  functions: Set<ChannelFunction>,
  label: string,
  errors: string[],
): void {
  if (!functions.has("dimmer")) {
    errors.push(`${label} : canal dimmer obligatoire`);
  }

  const directions = DIRECTION_FUNCTIONS.filter((fn) => functions.has(fn));
  const fixed = category === "wash-fixe" || category === "strobe";
  const mobile = category === "lyre" || category === "wash-mobile";
  if (fixed && directions.length > 0) {
    errors.push(`${label} : la catégorie ${category} n'a ni pan ni tilt`);
  }
  if (mobile && (!functions.has("pan") || !functions.has("tilt"))) {
    errors.push(`${label} : la catégorie ${category} exige pan et tilt`);
  }

  const rgbw = COLOR_MIX_FUNCTIONS.filter((fn) => functions.has(fn));
  const hasWheel = functions.has("couleur");
  if (rgbw.length > 0 && hasWheel) {
    errors.push(`${label} : couleur contrôlée à la fois par ${rgbw.join(", ")} et par la roue`);
  }

  // La roue n'a de sens qu'avec son canal, et un canal couleur sans cran
  // laisserait le directeur sans valeur de repli.
  if (hasWheel && fixture.colorWheel === undefined) {
    errors.push(`${label} : colorWheel obligatoire avec un canal couleur`);
  }
  if (!hasWheel && fixture.colorWheel !== undefined) {
    errors.push(`${label} : colorWheel interdit sans canal couleur`);
  }
  if (hasWheel && fixture.colorWheel !== undefined) {
    validateColorWheel(fixture.colorWheel, label, errors);
  }
}

function validateChannel(
  value: unknown,
  fixtureLabel: string,
  index: number,
  addresses: Map<number, string>,
  errors: string[],
): ChannelFunction | null {
  const label = `${fixtureLabel}, canal ${index + 1}`;
  if (!isRecord(value)) {
    errors.push(`${label} : objet attendu`);
    return null;
  }

  const address = value.address;
  if (
    typeof address !== "number" ||
    !Number.isInteger(address) ||
    address < 1 ||
    address > UNIVERSE_SIZE
  ) {
    errors.push(`${label} : adresse entière entre 1 et ${UNIVERSE_SIZE} attendue`);
  } else {
    const previous = addresses.get(address);
    if (previous !== undefined) {
      // Les deux libellés sont répétés avec l'adresse pour rendre le conflit
      // identifiable dans l'interface, même si les appareils partagent l'adresse.
      errors.push(`conflit d'adresse : ${previous} (${address}) et ${label} (${address})`);
    } else {
      addresses.set(address, label);
    }
  }

  const min = value.min;
  const max = value.max;
  if (min !== undefined && !isDmxValue(min)) {
    errors.push(`${label} : min doit être un entier entre 0 et 255`);
  }
  if (max !== undefined && !isDmxValue(max)) {
    errors.push(`${label} : max doit être un entier entre 0 et 255`);
  }
  if (isDmxValue(min) && isDmxValue(max) && min > max) {
    errors.push(`${label} : min (${min}) supérieur à max (${max})`);
  }

  if (value.invert !== undefined && typeof value.invert !== "boolean") {
    errors.push(`${label} : invert doit être un booléen`);
  }

  if (typeof value.fn !== "string" || !FUNCTIONS.includes(value.fn as ChannelFunction)) {
    errors.push(`${label} : fonction inconnue`);
    return null;
  }
  return value.fn as ChannelFunction;
}

function validateColorWheel(value: unknown, label: string, errors: string[]): void {
  if (!Array.isArray(value)) {
    errors.push(`${label} : colorWheel doit être un tableau`);
    return;
  }
  if (value.length === 0) {
    errors.push(`${label} : colorWheel doit contenir au moins un cran`);
    return;
  }

  let previousSlot: number | null = null;
  value.forEach((stop, index) => {
    const where = `${label}, cran de couleur ${index + 1}`;
    if (!isRecord(stop)) {
      errors.push(`${where} : objet attendu`);
      return;
    }
    const slot = stop.slot;
    if (typeof slot !== "number" || !isDmxValue(slot)) {
      errors.push(`${where} : slot entier entre 0 et 255 attendu`);
    } else {
      if (previousSlot !== null && slot <= previousSlot) {
        errors.push(`${where} : les slots doivent être strictement croissants`);
      }
      previousSlot = slot;
    }
    const hue = stop.hue;
    if (typeof hue !== "number" || !Number.isFinite(hue) || hue < 0 || hue > 360) {
      errors.push(`${where} : hue entre 0 et 360 attendu`);
    }
  });
}

function validatePlacement(value: unknown, label: string, errors: string[]): void {
  if (!isRecord(value)) {
    errors.push(`${label} : placement manquant`);
    return;
  }

  if (!isRecord(value.position)) {
    errors.push(`${label} : placement.position doit être un objet`);
  } else {
    for (const axis of ["x", "y", "z"] as const) {
      const coordinate = value.position[axis];
      if (typeof coordinate !== "number" || !Number.isFinite(coordinate)) {
        errors.push(`${label} : placement.position.${axis} doit être un nombre fini`);
      }
    }
  }

  if (!isRecord(value.orientation)) {
    errors.push(`${label} : placement.orientation doit être un objet`);
  } else {
    for (const field of ["panZeroDeg", "tiltZeroDeg"] as const) {
      const angle = value.orientation[field];
      if (typeof angle !== "number" || !Number.isFinite(angle)) {
        errors.push(`${label} : placement.orientation.${field} doit être un nombre fini`);
      }
    }
    for (const field of ["panRangeDeg", "tiltRangeDeg"] as const) {
      const range = value.orientation[field];
      if (typeof range !== "number" || !Number.isFinite(range) || range <= 0) {
        errors.push(`${label} : placement.orientation.${field} doit être strictement positif`);
      }
    }
  }

  if (!isRecord(value.invert)) {
    errors.push(`${label} : placement.invert doit être un objet`);
  } else {
    for (const axis of ["pan", "tilt"] as const) {
      if (typeof value.invert[axis] !== "boolean") {
        errors.push(`${label} : placement.invert.${axis} doit être un booléen`);
      }
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDmxValue(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
}
