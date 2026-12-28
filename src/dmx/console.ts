/**
 * Modèle de la console DMX manuelle.
 *
 * La page `/controler-dmx` se comporte comme une vraie console : un fader par
 * canal du patch, un niveau par appareil et un master général. Ce module reste
 * pur, sans DOM, sans socket et sans horloge : il traduit l'état des faders en
 * univers de 512 octets, ce qui rend la console testable et laisse la page ne
 * faire que du rendu.
 *
 * Les valeurs des faders sont brutes, de 0 à 255 : c'est ce que la console
 * envoie sur le câble, pas une intention. Seuls les canaux de lumière sont
 * atténués par les niveaux, jamais le pointage : baisser le master ne doit pas
 * faire pivoter les têtes.
 */

import { UNIVERSE_SIZE } from "../core/dmx/patch";
import { strobeDmxFrequencyHz } from "../core/dmx/strobe";
import type { ChannelFunction, Patch } from "../core/dmx/types";

/** Canaux atténués par le niveau de l'appareil et le master. */
const DIMMED_FUNCTIONS: ReadonlySet<ChannelFunction> = new Set<ChannelFunction>([
  "dimmer",
  "strobe",
  "rouge",
  "vert",
  "bleu",
  "blanc",
]);

/**
 * Canaux de pointage : au repos, ils partent du milieu de leur course.
 *
 * Un fader de pan à zéro braque l'appareil en butée contre le mur. Le milieu
 * donne une salle plausible au premier geste, sans rien imposer ensuite.
 */
const CENTERED_FUNCTIONS: ReadonlySet<ChannelFunction> = new Set<ChannelFunction>([
  "pan",
  "pan-fin",
  "tilt",
  "tilt-fin",
]);

/** Un fader : un canal du patch, avec sa valeur courante. */
export interface ConsoleChannel {
  /** Adresse DMX absolue, 1 à 512. */
  address: number;
  fn: ChannelFunction;
  /** Bornes utiles héritées du patch. */
  min: number;
  max: number;
  /** Valeur brute du fader, dans `[min, max]`. */
  value: number;
}

/** Les faders d'un appareil, avec son niveau. */
export interface ConsoleFixture {
  id: string;
  name: string;
  /** Niveau de l'appareil, 0 à 1. */
  level: number;
  channels: ConsoleChannel[];
}

/** État complet de la console. */
export interface ConsoleState {
  /** Master général, 0 à 1. */
  master: number;
  fixtures: ConsoleFixture[];
}

/**
 * Construit une console au repos depuis le patch.
 *
 * Chaque appareil arrive avec son niveau à fond et ses canaux au minimum, sauf
 * le pointage qui part au centre. Rien ne s'allume avant le premier geste.
 * Les canaux réservés n'ont pas de fader : la console ne les écrit jamais.
 */
export function createConsoleState(patch: Patch): ConsoleState {
  return {
    master: 1,
    fixtures: patch.fixtures.map((fixture) => ({
      id: fixture.id,
      name: fixture.name,
      level: 1,
      channels: fixture.channels
        .filter((channel) => channel.fn !== "reserve" && channel.fn !== "reset")
        .map((channel) => {
          const min = clampByte(channel.min ?? 0);
          const max = clampByte(channel.max ?? 255);
          const value = CENTERED_FUNCTIONS.has(channel.fn)
            ? Math.round((min + max) / 2)
            : min;
          return { address: channel.address, fn: channel.fn, min, max, value };
        }),
    })),
  };
}

/** Retrouve un appareil de la console, ou `null`. */
export function consoleFixture(state: ConsoleState, id: string): ConsoleFixture | null {
  return state.fixtures.find((fixture) => fixture.id === id) ?? null;
}

/** Règle un fader. Renvoie faux quand la valeur ne change rien. */
export function setChannel(
  state: ConsoleState,
  fixtureId: string,
  address: number,
  value: number,
): boolean {
  const channel = consoleFixture(state, fixtureId)?.channels.find(
    (entry) => entry.address === address,
  );
  if (channel === undefined) return false;
  const next = clamp(Math.trunc(value), channel.min, channel.max);
  if (next === channel.value) return false;
  channel.value = next;
  return true;
}

/** Règle le niveau d'un appareil, entre 0 et 1. */
export function setFixtureLevel(
  state: ConsoleState,
  fixtureId: string,
  level: number,
): boolean {
  const fixture = consoleFixture(state, fixtureId);
  if (fixture === null) return false;
  const next = clamp01(level);
  if (next === fixture.level) return false;
  fixture.level = next;
  return true;
}

/** Règle le master général, entre 0 et 1. */
export function setMaster(state: ConsoleState, master: number): boolean {
  const next = clamp01(master);
  if (next === state.master) return false;
  state.master = next;
  return true;
}

/**
 * Écrit l'univers complet correspondant à la console.
 *
 * L'univers est remis à zéro avant écriture : la console est seule pilote, un
 * ancien canal allumé ne doit pas survivre à la fermeture d'un fader.
 */
export function writeUniverse(state: ConsoleState, universe: Uint8Array): void {
  universe.fill(0);
  const master = clamp01(state.master);

  for (const fixture of state.fixtures) {
    const level = master * clamp01(fixture.level);
    for (const channel of fixture.channels) {
      const index = channel.address - 1;
      if (index < 0 || index >= UNIVERSE_SIZE) continue;
      const scale = DIMMED_FUNCTIONS.has(channel.fn) ? level : 1;
      universe[index] = clampByte(Math.round(channel.value * scale));
    }
  }
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(255, Math.max(0, Math.round(value)));
}

/** Rappel affiché sous le fader strobe : la valeur est une vitesse, pas un niveau. */
export const STROBE_FADER_NOTE =
  "Vitesse de strobe (fréquence), pas un niveau : 0 à 7 = allumé fixe.";

/**
 * Libellé lisible d'une valeur de fader strobe.
 *
 * La valeur DMX pilote la vitesse du strobe, jamais son intensité : la table
 * calibrée donne la fréquence en hertz, et le palier 0 à 7 laisse l'appareil
 * allumé fixe sans clignoter.
 */
export function strobeFaderLabel(dmxValue: number): string {
  if (!Number.isFinite(dmxValue) || dmxValue < 8) return "allumé fixe";
  const hz = strobeDmxFrequencyHz(dmxValue);
  return `${hz.toFixed(2).replace(".", ",")} Hz`;
}
