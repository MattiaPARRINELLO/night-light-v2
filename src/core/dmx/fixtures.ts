/**
 * Opérations pures sur les appareils d'un patch : plage d'adresses, conflits,
 * duplication et noms uniques.
 *
 * L'interface de setup s'appuie dessus pour rendre la configuration assistée
 * testable : aucune de ces fonctions ne lit le DOM ni ne sauvegarde quoi que ce
 * soit. Elles ne modifient jamais leur entrée.
 */

import { UNIVERSE_SIZE } from "./patch";
import type { ChannelFunction, Fixture, Patch } from "./types";

export interface AddressRange {
  first: number;
  last: number;
  count: number;
}

/** Plage d'adresses occupée par un appareil, ou `null` s'il n'a aucun canal. */
export function addressRange(fixture: Fixture): AddressRange | null {
  if (fixture.channels.length === 0) return null;

  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  for (const channel of fixture.channels) {
    first = Math.min(first, channel.address);
    last = Math.max(last, channel.address);
  }
  return { first, last, count: last - first + 1 };
}

/**
 * Adresses partagées par plusieurs appareils.
 *
 * La clé est l'adresse, la valeur la liste des identifiants concernés. Une
 * adresse n'apparaît que si au moins deux appareils la revendiquent : un canal
 * seul n'est pas un conflit.
 */
export function conflictingAddresses(patch: Patch): Map<number, string[]> {
  const owners = new Map<number, Set<string>>();

  for (const fixture of patch.fixtures) {
    for (const channel of fixture.channels) {
      const existing = owners.get(channel.address);
      if (existing === undefined) owners.set(channel.address, new Set([fixture.id]));
      else existing.add(fixture.id);
    }
  }

  const conflicts = new Map<number, string[]>();
  for (const [address, ids] of owners) {
    if (ids.size > 1) conflicts.set(address, [...ids]);
  }
  return conflicts;
}

/** Un appareil est-il concerné par au moins un conflit d'adresse ? */
export function hasAddressConflict(patch: Patch, fixtureId: string): boolean {
  for (const ids of conflictingAddresses(patch).values()) {
    if (ids.includes(fixtureId)) return true;
  }
  return false;
}

/**
 * Adresse du prochain canal d'un appareil, ou `null` si elle est occupée.
 *
 * Un appareil réel occupe des adresses consécutives : le nouveau canal prend
 * donc la suivante, jamais un trou plus loin. Quand elle appartient déjà à un
 * autre appareil, l'ajout est refusé : décaler l'appareil ou libérer la place
 * reste une décision de l'utilisateur, pas un effet de bord silencieux.
 */
export function appendChannelAddress(patch: Patch, fixture: Fixture): number | null {
  const occupied = new Set<number>();
  for (const entry of patch.fixtures) {
    for (const channel of entry.channels) occupied.add(channel.address);
  }

  const range = addressRange(fixture);
  if (range === null) {
    for (let address = 1; address <= UNIVERSE_SIZE; address += 1) {
      if (!occupied.has(address)) return address;
    }
    return null;
  }

  const next = range.last + 1;
  if (next > UNIVERSE_SIZE || occupied.has(next)) return null;
  return next;
}

/** Ordre de proposition d'un canal ajouté à la main. */
const NEW_CHANNEL_ORDER: readonly ChannelFunction[] = [
  "dimmer",
  "rouge",
  "vert",
  "bleu",
  "blanc",
  "strobe",
  "macro",
];

/**
 * Fonction proposée pour un canal ajouté à la main.
 *
 * Le premier canal manquant est le plus probable : un master dimmer sur un
 * appareil qui n'en a pas, puis la composante de couleur absente, puis le
 * strobe. Au-delà, `macro` sert de valeur neutre que l'utilisateur corrige.
 */
export function suggestChannelFunction(fixture: Fixture): ChannelFunction {
  const present = new Set(fixture.channels.map((channel) => channel.fn));
  for (const fn of NEW_CHANNEL_ORDER) {
    if (!present.has(fn)) return fn;
  }
  return "macro";
}

/**
 * Copie un appareil configuré à une nouvelle adresse de départ.
 *
 * Les canaux, la roue et le placement sont copiés en profondeur : modifier la
 * copie ne doit jamais toucher l'original. L'ordre des canaux est conservé et
 * les adresses suivent la nouvelle plage, comme pour un gabarit.
 */
export function cloneFixture(
  source: Fixture,
  startAddress: number,
  id: string,
  name: string,
): Fixture {
  const channelCount = source.channels.length;
  const lastAddress = startAddress + channelCount - 1;

  if (!Number.isInteger(startAddress) || startAddress < 1) {
    throw new Error(
      `adresse de départ ${startAddress} invalide pour ${channelCount} canaux : ` +
        "l'adresse doit être un entier supérieur ou égal à 1",
    );
  }
  if (lastAddress > UNIVERSE_SIZE) {
    throw new Error(
      `adresse de départ ${startAddress} invalide pour ${channelCount} canaux : ` +
        `le dernier canal ${lastAddress} dépasse ${UNIVERSE_SIZE}`,
    );
  }

  const first = source.channels.reduce(
    (minimum, channel) => Math.min(minimum, channel.address),
    Number.POSITIVE_INFINITY,
  );
  const offset = Number.isFinite(first) ? startAddress - first : 0;

  const clone: Fixture = {
    id,
    name,
    category: source.category,
    channels: source.channels.map((channel) => ({
      ...channel,
      address: channel.address + offset,
    })),
    placement: {
      position: { ...source.placement.position },
      orientation: { ...source.placement.orientation },
      invert: { ...source.placement.invert },
    },
  };

  if (source.placement.mount !== undefined) clone.placement.mount = source.placement.mount;
  if (source.colorWheel !== undefined) {
    clone.colorWheel = source.colorWheel.map((stop) => ({ ...stop }));
  }
  if (source.calibration !== undefined) {
    clone.calibration = cloneCalibration(source.calibration);
  }
  if (source.calibrationSamples !== undefined) {
    clone.calibrationSamples = source.calibrationSamples.map((sample) => ({
      ...sample,
      target: { ...sample.target },
    }));
  }

  return clone;
}

function cloneCalibration(
  calibration: NonNullable<Fixture["calibration"]>,
): NonNullable<Fixture["calibration"]> {
  const clone: NonNullable<Fixture["calibration"]> = {};
  if (calibration.center !== undefined) clone.center = { ...calibration.center };
  if (calibration.screen !== undefined) clone.screen = { ...calibration.screen };
  return clone;
}

/** Nom libre, suffixé d'un compteur : deux appareils identiques restent lisibles. */
export function uniqueName(base: string, used: Iterable<string>): string {
  const names = new Set(used);
  if (!names.has(base)) return base;
  let counter = 2;
  while (names.has(`${base} ${counter}`)) counter += 1;
  return `${base} ${counter}`;
}

/** Identifiant libre, slug du nom puis compteur en cas de collision. */
export function uniqueId(base: string, used: Iterable<string>): string {
  const ids = new Set(used);
  if (!ids.has(base)) return base;
  let counter = 2;
  while (ids.has(`${base}-${counter}`)) counter += 1;
  return `${base}-${counter}`;
}

/** Slug stable : minuscules, sans accents, séparateurs simples. */
export function slugify(text: string): string {
  const plain = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return plain === "" ? "appareil" : plain;
}
