/**
 * Validation, sérialisation, allocation d'adresses et persistance du patch DMX.
 *
 * Le patch vient de l'interface ou du stockage local, donc d'une donnée non
 * fiable. La validation est volontairement défensive et cumulative : elle
 * renvoie toutes les erreurs d'un coup pour éviter à l'utilisateur de corriger
 * un problème à la fois. Aucune fonction de ce module ne doit lever, car un
 * patch corrompu ne doit jamais empêcher l'application de démarrer.
 */

import { degreesToDmx, degreesToDmx16 } from "./aim";
import { persistDmx } from "./persist";
import { defaultTrussHeight } from "./placement";
import type {
  AimPoint,
  AimPointKind,
  AimZone,
  ChannelFunction,
  FixtureCategory,
  FixtureMount,
  FixtureRole,
  Patch,
  ProjectionScreen,
  Room,
  ZoneCircle,
} from "./types";
import { defaultScreen, screenFitsRoom } from "./screen";
import { TUNING } from "./tuning";
import { defaultZone } from "./zone";

export const PATCH_STORAGE_KEY = "night-light-dmx-patch";
export const UNIVERSE_SIZE = 512;
/**
 * Version du format écrit par l'application.
 *
 * La version 2 ajoute la hauteur de pont et le type d'accroche, la version 3
 * l'écran de projection, la version 4 les points de visée personnalisés, la
 * version 5 le mode sans écran et la version 6 la plage de tilt signée : les
 * relevés de calibrage des versions précédentes sont réencodés du zéro butée
 * vers le zéro médian. Les patchs plus anciens restent lisibles : `parsePatch`
 * les migre avant validation.
 *
 * Pour un patch édité à la main, `tiltZeroDeg` est la visée médiane du tilt :
 * le DMX 0 correspond à `tiltZeroDeg - tiltRangeDeg / 2` et le DMX 255 à
 * `tiltZeroDeg + tiltRangeDeg / 2`.
 */
export const PATCH_VERSION = 6;

/** Au-delà, la page de setup devient impraticable et le patch suspect. */
const MAX_FIXTURES = 64;
/** Plafond des points personnalisés : garde le patch lisible et sous la limite serveur. */
const MAX_POINTS = 64;
/** Longueur maximale d'un nom de point de visée. */
const MAX_POINT_NAME = 40;
const POINT_KINDS: readonly AimPointKind[] = [
  "zone",
  "ecran",
  "mur",
  "plafond",
  "custom",
];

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
  "reset",
  "reserve",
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

const MOUNTS: readonly FixtureMount[] = ["sol", "mur", "pont"];

type Validation = { ok: true; patch: Patch } | { ok: false; errors: string[] };

/**
 * Patch minimal valide : une salle de taille neutre, aucun appareil, une
 * détection automatique du port. C'est aussi le repli quand le stockage est
 * illisible.
 */
export function createEmptyPatch(): Patch {
  const room: Room = { width: 10, depth: 8, height: 4, trussHeight: 3.5 };
  return {
    version: PATCH_VERSION,
    room,
    fixtures: [],
    transport: { protocol: "open-dmx", device: "" },
    zone: defaultZone(room),
    screen: defaultScreen(room),
    screenEnabled: true,
    points: [],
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

  if (value.version !== PATCH_VERSION) {
    errors.push(`version : ${PATCH_VERSION} attendu`);
  }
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
  // Une zone ou un écran absents ne sont pas des erreurs : un patch enregistré
  // avant #182 ou #161 doit rester valide et recevoir sa valeur par défaut.
  const zone = readZone(value.zone, room, errors);
  const screen = readScreen(value.screen, room, errors);
  const screenEnabled = readScreenEnabled(value.screenEnabled, errors);
  const points = readAimPoints(value.points, room, errors);

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    // Le patch repart avec ses surfaces normalisées, seule façon d'assurer que
    // tout consommateur du patch en dispose, même après un import ancien.
    patch: {
      ...(value as unknown as Patch),
      zone: zone as AimZone,
      screen: screen as ProjectionScreen,
      screenEnabled,
      points: points ?? [],
    },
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
  return validatePatch(migratePatch(value));
}

/**
 * Fait monter un patch vers la version courante.
 *
 * La migration est volontairement tolérante : elle complète ce qui manque sans
 * rien inventer sur ce qui est déjà là. Un patch d'une version inconnue est
 * rendu tel quel, et la validation signalera le problème.
 */
export function migratePatch(value: unknown): unknown {
  if (!isRecord(value)) return value;

  if (value.version === 1) {
    const room = migrateRoom(value.room);
    const height = roomHeight(room);
    const fixtures = Array.isArray(value.fixtures)
      ? value.fixtures.map((fixture) => migrateFixture(fixture, height))
      : value.fixtures;
    return migrateCenteredTiltSamples(
      withDefaultPoints(withDefaultScreen({ ...value, room, fixtures })),
    );
  }

  if (value.version === 2) {
    return migrateCenteredTiltSamples(withDefaultPoints(withDefaultScreen(value)));
  }
  if (value.version === 3 || value.version === 4 || value.version === 5) {
    return migrateCenteredTiltSamples(withDefaultPoints(value));
  }
  return value;
}

/**
 * Réencode les relevés de tilt des versions 1 à 5 dans la plage centrée.
 *
 * Un ancien relevé stockait l'octet tilt pour une plage `[tiltZeroDeg,
 * tiltZeroDeg + tiltRangeDeg]`. On décode d'abord l'angle physique avec cette
 * convention, en respectant l'inversion de placement et les canaux (min, max,
 * inversion, 16 bits), puis on le réencode autour du zéro médian. Un relevé
 * hors de la nouvelle plage est désactivé explicitement plutôt que décalé.
 */
function migrateCenteredTiltSamples(patch: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(patch.fixtures)) return patch;
  return {
    ...patch,
    fixtures: patch.fixtures.map((fixture) => migrateFixtureTiltSamples(fixture)),
  };
}

function migrateFixtureTiltSamples(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.calibrationSamples)) return value;
  return {
    ...value,
    calibrationSamples: value.calibrationSamples.map((sample) =>
      migrateSampleTiltBytes(value, sample),
    ),
  };
}

function migrateSampleTiltBytes(fixture: Record<string, unknown>, value: unknown): unknown {
  if (!isRecord(value)) return value;
  const converted = convertLegacyTiltBytes(fixture, value);
  if (converted === null) return { ...value, enabled: false };
  const next: Record<string, unknown> = { ...value, tilt: converted.tilt };
  if (converted.tiltFine === undefined) delete next.tiltFine;
  else next.tiltFine = converted.tiltFine;
  return next;
}

function convertLegacyTiltBytes(
  fixture: Record<string, unknown>,
  sample: Record<string, unknown>,
): { tilt: number; tiltFine?: number } | null {
  const placement = fixture.placement;
  if (!isRecord(placement) || !isRecord(placement.orientation)) return null;
  const orientation = placement.orientation;
  const zero = orientation.tiltZeroDeg;
  const range = orientation.tiltRangeDeg;
  if (!isFiniteNumber(zero) || !isFiniteNumber(range) || range <= 0) return null;
  if (!isIntegerByte(sample.tilt)) return null;

  const channels = Array.isArray(fixture.channels) ? fixture.channels : [];
  const slot = channels.find((channel) => isRecord(channel) && channel.fn === "tilt");
  if (!isRecord(slot)) return null;
  const fineSlot = channels.find((channel) => isRecord(channel) && channel.fn === "tilt-fin");
  const invertPlacement = isRecord(placement.invert) && placement.invert.tilt === true;

  let oldRelative: number;
  if (isRecord(fineSlot)) {
    const fine = sample.tiltFine === undefined ? 0 : sample.tiltFine;
    if (!isIntegerByte(fine)) return null;
    const raw = sample.tilt * 256 + fine;
    const k = invertPlacement ? 65535 - raw : raw;
    oldRelative = (k / 65535) * range;
  } else {
    const min = isFiniteNumber(slot.min) ? slot.min : 0;
    const max = isFiniteNumber(slot.max) ? slot.max : 255;
    const span = max - min;
    if (!(span > 0)) return null;
    const scaled = slot.invert === true ? 255 - sample.tilt : sample.tilt;
    const raw = clamp(((scaled - min) / span) * 255, 0, 255);
    const k = invertPlacement ? 255 - raw : raw;
    oldRelative = (k / 255) * range;
  }
  const physicalAngle = zero + oldRelative;
  const lower = zero - range / 2;
  if (range < 360 && (physicalAngle < lower - 1e-6 || physicalAngle > zero + range / 2 + 1e-6)) {
    return null;
  }

  if (isRecord(fineSlot)) {
    const pair = degreesToDmx16(physicalAngle, lower, range, invertPlacement);
    return { tilt: pair.coarse, tiltFine: pair.fine };
  }
  const min = isFiniteNumber(slot.min) ? slot.min : 0;
  const max = isFiniteNumber(slot.max) ? slot.max : 255;
  const raw = degreesToDmx(physicalAngle, lower, range, invertPlacement);
  const scaled = Math.round(min + ((max - min) * raw) / 255);
  const output = slot.invert === true ? 255 - scaled : scaled;
  return { tilt: clamp(Math.round(output), 0, 255) };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isIntegerByte(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Ajoute les champs optionnels manquants et passe le patch en version courante. */
function withDefaultPoints(patch: Record<string, unknown>): Record<string, unknown> {
  return {
    ...patch,
    version: PATCH_VERSION,
    screenEnabled: patch.screenEnabled === undefined ? true : patch.screenEnabled,
    points: patch.points === undefined ? [] : patch.points,
  };
}

function readScreenEnabled(value: unknown, errors: string[]): boolean {
  if (value === undefined) return true;
  if (typeof value !== "boolean") {
    errors.push("screenEnabled : booléen attendu");
    return true;
  }
  return value;
}

/**
 * Ajoute l'écran par défaut d'une salle lisible.
 *
 * Une salle invalide est laissée telle quelle : la validation signalera la
 * dimension fautive, et l'écran absent ne doit pas ajouter une erreur en
 * cascade qui masquerait la vraie cause.
 */
function withDefaultScreen(patch: Record<string, unknown>): Record<string, unknown> {
  const next = { ...patch };
  if (patch.screen !== undefined) return next;

  const room = patch.room;
  if (!isRecord(room)) return next;
  const { width, depth, height } = room;
  if (
    typeof width !== "number" ||
    !Number.isFinite(width) ||
    width <= 0 ||
    typeof depth !== "number" ||
    !Number.isFinite(depth) ||
    depth <= 0 ||
    typeof height !== "number" ||
    !Number.isFinite(height) ||
    height <= 0
  ) {
    return next;
  }

  return { ...next, screen: defaultScreen({ width, depth, height }) };
}

function migrateRoom(value: unknown): unknown {
  if (!isRecord(value) || value.trussHeight !== undefined) return value;

  const height = typeof value.height === "number" && Number.isFinite(value.height) ? value.height : 4;

  return { ...value, trussHeight: defaultTrussHeight({ height }) };
}

/** Hauteur exploitable d'une salle migrée, pour déduire le type d'accroche. */
function roomHeight(room: unknown): number {
  if (!isRecord(room)) return 4;
  return typeof room.height === "number" && Number.isFinite(room.height) ? room.height : 4;
}

/**
 * Déduit l'accroche d'un appareil version 1 depuis sa hauteur.
 *
 * Au sol, un appareil posé au pont, sinon au mur : c'est l'interprétation la
 * plus utile d'un patch qui ne distinguait pas encore les surfaces.
 */
function migrateFixture(value: unknown, height: number): unknown {
  if (!isRecord(value)) return value;
  const placement = value.placement;
  if (!isRecord(placement) || placement.mount !== undefined) return value;

  const position = placement.position;
  const y = isRecord(position) && typeof position.y === "number" ? position.y : 0;
  const mount = mountFromHeight(y, height);
  return { ...value, placement: { ...placement, mount } };
}

function mountFromHeight(y: number, height: number): FixtureMount {
  if (y <= 0.05) return "sol";
  if (y >= Math.max(1, height) * 0.6) return "pont";
  return "mur";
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
  if (storage !== null) {
    try {
      storage.setItem(PATCH_STORAGE_KEY, serializePatch(patch));
    } catch {
      // Quota dépassé ou stockage désactivé : le patch reste valide en mémoire.
    }
  }
  // Le serveur garde le setup même quand le stockage du navigateur est absent.
  persistDmx("patch", patch);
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

/**
 * Dernière adresse occupée par le patch, de 1 à 512.
 *
 * Sert à l'affichage (moniteur de la console, nombre de canaux du patch). Le
 * câble, lui, reçoit toujours l'univers complet : une trame tronquée n'est pas
 * fiable sur tous les appareils.
 */
export function universeExtent(patch: Patch): number {
  let extent = 0;
  for (const fixture of patch.fixtures) {
    for (const channel of fixture.channels) {
      if (channel.address > extent) extent = channel.address;
    }
  }
  return Math.min(UNIVERSE_SIZE, Math.max(1, extent));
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
  const height = value.height;
  // Un patch antérieur au pont n'a pas de hauteur d'accroche : elle se déduit
  // de la salle plutôt que d'invalider un patch par ailleurs correct.
  const truss =
    value.trussHeight === undefined &&
    typeof height === "number" &&
    Number.isFinite(height) &&
    height > 0
      ? defaultTrussHeight({ height })
      : value.trussHeight;
  if (typeof truss !== "number" || !Number.isFinite(truss) || truss < 0) {
    errors.push("room.trussHeight : nombre fini positif attendu");
    valid = false;
  }

  if (
    typeof truss === "number" &&
    Number.isFinite(truss) &&
    typeof height === "number" &&
    Number.isFinite(height) &&
    truss > height
  ) {
    errors.push("room.trussHeight : le pont doit rester sous le plafond");
    valid = false;
  }

  if (!valid) return null;
  return {
    width: value.width as number,
    depth: value.depth as number,
    height: value.height as number,
    trussHeight: truss as number,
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

/**
 * Valide l'écran de projection et renvoie sa forme normalisée.
 *
 * Un écran absent prend la valeur par défaut de la salle. Comme la zone, il ne
 * doit jamais dépasser de la salle : un écran à moitié dans le mur serait
 * invisible dans le simulateur sans que l'on comprenne pourquoi.
 */
function readScreen(
  value: unknown,
  room: Room | null,
  errors: string[],
): ProjectionScreen | null {
  if (value === undefined) return room === null ? null : defaultScreen(room);
  if (room === null) return null;
  if (!isRecord(value)) {
    errors.push("screen : objet attendu");
    return null;
  }

  let valid = true;
  const center = isRecord(value.center) ? value.center : null;
  if (center === null) {
    errors.push("screen.center : objet attendu");
    valid = false;
  } else {
    for (const axis of ["x", "y", "z"] as const) {
      const coordinate = center[axis];
      if (typeof coordinate !== "number" || !Number.isFinite(coordinate)) {
        errors.push(`screen.center.${axis} : nombre fini attendu`);
        valid = false;
      }
    }
  }

  for (const dimension of ["width", "height"] as const) {
    const size = value[dimension];
    if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) {
      errors.push(`screen.${dimension} : nombre fini strictement positif attendu`);
      valid = false;
    }
  }

  if (typeof value.yawDeg !== "number" || !Number.isFinite(value.yawDeg)) {
    errors.push("screen.yawDeg : nombre fini attendu");
    valid = false;
  }

  if (!valid || center === null) return null;

  const screen: ProjectionScreen = {
    center: {
      x: center.x as number,
      y: center.y as number,
      z: center.z as number,
    },
    width: value.width as number,
    height: value.height as number,
    yawDeg: value.yawDeg as number,
  };
  if (!screenFitsRoom(screen, room)) {
    errors.push("screen : l'écran doit tenir entièrement dans la salle");
    return null;
  }
  return screen;
}

/** Valide les points de visée personnalisés ; absents, ils valent une liste vide. */
function readAimPoints(value: unknown, room: Room | null, errors: string[]): AimPoint[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    errors.push("points : tableau attendu");
    return null;
  }
  if (value.length > MAX_POINTS) {
    errors.push(`points : ${MAX_POINTS} points au plus`);
  }

  const seen = new Set<string>();
  const points: AimPoint[] = [];
  let valid = true;
  value.forEach((entry, index) => {
    const label = `points[${index}]`;
    if (!isRecord(entry)) {
      errors.push(`${label} : objet attendu`);
      valid = false;
      return;
    }
    const id = entry.id;
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(id)) {
      errors.push(`${label}.id : slug minuscule attendu`);
      valid = false;
    } else if (id.startsWith("auto-")) {
      errors.push(`${label}.id : préfixe auto- réservé aux points automatiques`);
      valid = false;
    } else if (seen.has(id)) {
      errors.push(`${label}.id : identifiant ${id} déjà utilisé`);
      valid = false;
    } else {
      seen.add(id);
    }

    const name = entry.name;
    if (typeof name !== "string" || name.trim() === "" || name.length > MAX_POINT_NAME) {
      errors.push(`${label}.name : nom non vide de ${MAX_POINT_NAME} caractères au plus attendu`);
      valid = false;
    }

    const kind = entry.kind;
    if (typeof kind !== "string" || !POINT_KINDS.includes(kind as AimPointKind)) {
      errors.push(`${label}.kind : type de point inconnu`);
      valid = false;
    }

    const position = readPointPosition(entry.position, label, room, errors);
    if (position === null) {
      valid = false;
      return;
    }
    if (valid || (typeof id === "string" && typeof name === "string" && typeof kind === "string")) {
      points.push({
        id: id as string,
        name: name as string,
        position,
        kind: kind as AimPointKind,
      });
    }
  });
  return valid ? points : null;
}

function readPointPosition(
  value: unknown,
  label: string,
  room: Room | null,
  errors: string[],
): AimPoint["position"] | null {
  if (!isRecord(value)) {
    errors.push(`${label}.position : objet attendu`);
    return null;
  }
  let valid = true;
  for (const axis of ["x", "y", "z"] as const) {
    const coordinate = value[axis];
    if (typeof coordinate !== "number" || !Number.isFinite(coordinate)) {
      errors.push(`${label}.position.${axis} : nombre fini attendu`);
      valid = false;
    }
  }
  if (!valid) return null;
  const position = { x: value.x as number, y: value.y as number, z: value.z as number };
  if (room !== null) {
    const tolerance = 0.05;
    if (
      Math.abs(position.x) > room.width / 2 + tolerance ||
      position.y < -tolerance ||
      position.y > room.height + tolerance ||
      Math.abs(position.z) > room.depth / 2 + tolerance
    ) {
      errors.push(`${label}.position : le point doit rester dans la salle`);
    }
  }
  return position;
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
  readRole(value.role, label, errors);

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
  validateCalibrationSamples(value.calibrationSamples, label, errors);
}

/** Valide les relevés de calibrage facultatifs d'un appareil. */
function validateCalibrationSamples(value: unknown, fixtureLabel: string, errors: string[]): void {
  if (value === undefined) return;
  const label = `${fixtureLabel}, calibrationSamples`;
  if (!Array.isArray(value)) {
    errors.push(`${label} : tableau attendu`);
    return;
  }
  if (value.length > 12) errors.push(`${label} : 12 relevés au plus`);
  const seen = new Set<string>();
  value.forEach((entry, index) => {
    const where = `${label} ${index + 1}`;
    if (!isRecord(entry)) {
      errors.push(`${where} : objet attendu`);
      return;
    }
    if (typeof entry.id !== "string" || entry.id === "") {
      errors.push(`${where} : id non vide attendu`);
    } else if (seen.has(entry.id)) {
      errors.push(`${where} : id ${entry.id} en double`);
    } else {
      seen.add(entry.id);
    }
    if (typeof entry.label !== "string" || entry.label === "") {
      errors.push(`${where} : nom attendu`);
    }
    if (entry.pointId !== null && typeof entry.pointId !== "string") {
      errors.push(`${where} : pointId chaîne ou null attendu`);
    }
    if (typeof entry.enabled !== "boolean") {
      errors.push(`${where} : enabled booléen attendu`);
    }
    if (!isDmxValue(entry.pan)) errors.push(`${where} : pan entre 0 et 255 attendu`);
    if (!isDmxValue(entry.tilt)) errors.push(`${where} : tilt entre 0 et 255 attendu`);
    if (entry.panFine !== undefined && !isDmxValue(entry.panFine)) {
      errors.push(`${where} : panFine entre 0 et 255 attendu`);
    }
    if (entry.tiltFine !== undefined && !isDmxValue(entry.tiltFine)) {
      errors.push(`${where} : tiltFine entre 0 et 255 attendu`);
    }
    if (!isRecord(entry.target)) {
      errors.push(`${where} : target doit être un objet`);
    } else {
      for (const axis of ["x", "y", "z"] as const) {
        const coordinate = entry.target[axis];
        if (typeof coordinate !== "number" || !Number.isFinite(coordinate)) {
          errors.push(`${where} : target.${axis} doit être un nombre fini`);
        }
      }
    }
  });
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

/** Rôle optionnel : son absence vaut `ambiance` et n'est pas une erreur. */
function readRole(value: unknown, label: string, errors: string[]): FixtureRole | null {
  if (value === undefined) return null;
  if (value !== "ambiance" && value !== "accent") {
    errors.push(`${label} : rôle ambiance ou accent attendu`);
    return null;
  }
  return value;
}

function validateCategoryRules(
  category: FixtureCategory,
  fixture: Record<string, unknown>,
  functions: Set<ChannelFunction>,
  label: string,
  errors: string[],
): void {
  // Le master dimmer reste facultatif : un PAR RGBW quatre canaux n'a que ses
  // composantes, et le directeur porte déjà l'intensité sur la couleur. Exiger
  // un dimmer obligerait à inventer un canal que l'appareil n'a pas.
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

  if (value.mount !== undefined && !MOUNTS.includes(value.mount as FixtureMount)) {
    errors.push(`${label} : placement.mount doit être sol, mur ou pont`);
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
