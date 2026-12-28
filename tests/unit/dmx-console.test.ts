/**
 * Tests de la console DMX manuelle.
 *
 * Le modèle est pur : chaque test construit un petit patch, bouge des faders et
 * lit l'univers attendu, sans navigateur ni câble.
 */

import { describe, expect, test } from "bun:test";

import {
  STROBE_FADER_NOTE,
  consoleFixture,
  createConsoleState,
  setChannel,
  setFixtureLevel,
  setMaster,
  strobeFaderLabel,
  writeUniverse,
  type ConsoleState,
} from "../../src/dmx/console";
import { UNIVERSE_SIZE, createEmptyPatch } from "../../src/core/dmx/patch";
import type { ChannelSlot, Fixture, FixturePlacement, Patch } from "../../src/core/dmx/types";

function placement(): FixturePlacement {
  return {
    position: { x: 0, y: 0, z: 0 },
    orientation: {
      panZeroDeg: 0,
      tiltZeroDeg: 0,
      panRangeDeg: 540,
      tiltRangeDeg: 180,
    },
    invert: { pan: false, tilt: false },
  };
}

function fixture(id: string, channels: ChannelSlot[]): Fixture {
  return {
    id,
    name: id,
    category: "wash-fixe",
    role: "ambiance",
    channels,
    placement: placement(),
  };
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

function universe(): Uint8Array {
  return new Uint8Array(UNIVERSE_SIZE);
}

describe("createConsoleState", () => {
  test("un canal de lumière part au minimum, le pointage au centre", () => {
    const state = createConsoleState(
      patchWith(
        fixture("a", [
          { address: 1, fn: "pan", min: 0, max: 255 },
          { address: 2, fn: "tilt", min: 10, max: 250 },
          { address: 3, fn: "dimmer" },
        ]),
      ),
    );

    const channels = state.fixtures[0]!.channels;
    expect(channels.map((channel) => channel.value)).toEqual([128, 130, 0]);
    expect(state.master).toBe(1);
    expect(state.fixtures[0]!.level).toBe(1);
  });

  test("un canal réservé n'a pas de fader et reste hors de l'univers", () => {
    const state = createConsoleState(
      patchWith(
        fixture("a", [
          { address: 1, fn: "dimmer" },
          { address: 2, fn: "reserve" },
          { address: 3, fn: "rouge" },
        ]),
      ),
    );

    expect(state.fixtures[0]!.channels.map((channel) => channel.address)).toEqual([1, 3]);
    expect(setChannel(state, "a", 2, 255)).toBe(false);

    setChannel(state, "a", 3, 200);
    const frame = universe();
    frame[1] = 200;
    writeUniverse(state, frame);
    expect(Array.from(frame.slice(0, 3))).toEqual([0, 0, 200]);
  });

  test("les bornes du patch sont reprises et ramenées dans 0..255", () => {
    const state = createConsoleState(
      patchWith(
        fixture("a", [
          { address: 1, fn: "dimmer", min: -20, max: 300 },
        ]),
      ),
    );

    const channel = state.fixtures[0]!.channels[0]!;
    expect(channel.min).toBe(0);
    expect(channel.max).toBe(255);
  });
});

describe("setChannel", () => {
  test("une valeur est bornée par le canal", () => {
    const state = createConsoleState(
      patchWith(
        fixture("a", [
          { address: 5, fn: "dimmer", min: 10, max: 200 },
        ]),
      ),
    );

    expect(setChannel(state, "a", 5, 999)).toBe(true);
    expect(consoleFixture(state, "a")!.channels[0]!.value).toBe(200);
    expect(setChannel(state, "a", 5, -3)).toBe(true);
    expect(consoleFixture(state, "a")!.channels[0]!.value).toBe(10);
  });

  test("une valeur identique ne compte pas comme un changement", () => {
    const state = createConsoleState(
      patchWith(fixture("a", [{ address: 1, fn: "dimmer" }])),
    );

    expect(setChannel(state, "a", 1, 0)).toBe(false);
    expect(setChannel(state, "inconnu", 1, 10)).toBe(false);
    expect(setChannel(state, "a", 99, 10)).toBe(false);
  });

  test("les niveaux restent entre 0 et 1", () => {
    const state = createConsoleState(
      patchWith(fixture("a", [{ address: 1, fn: "dimmer" }])),
    );

    expect(setMaster(state, 3)).toBe(false);
    expect(state.master).toBe(1);
    expect(setMaster(state, -1)).toBe(true);
    expect(state.master).toBe(0);
    expect(setFixtureLevel(state, "a", -2)).toBe(true);
    expect(state.fixtures[0]!.level).toBe(0);
    expect(setFixtureLevel(state, "inconnu", 0.5)).toBe(false);
  });
});

describe("writeUniverse", () => {
  function consoleWith(master = 1, level = 1): ConsoleState {
    const state = createConsoleState(
      patchWith(
        fixture("a", [
          { address: 1, fn: "dimmer" },
          { address: 2, fn: "rouge" },
          { address: 3, fn: "pan" },
          { address: 4, fn: "gobo" },
        ]),
      ),
    );
    setMaster(state, master);
    setFixtureLevel(state, "a", level);
    for (const address of [1, 2, 3, 4]) setChannel(state, "a", address, 200);
    return state;
  }

  test("sans atténuation, la valeur brute part telle quelle", () => {
    const frame = universe();
    writeUniverse(consoleWith(), frame);

    expect(Array.from(frame.slice(0, 5))).toEqual([200, 200, 200, 200, 0]);
  });

  test("le niveau de l'appareil atténue la lumière, jamais le pointage", () => {
    const frame = universe();
    writeUniverse(consoleWith(1, 0.5), frame);

    // Dimmer et rouge à moitié, pan et gobo intacts : baisser un niveau ne
    // doit pas faire pivoter la tête ni changer de gobo.
    expect(Array.from(frame.slice(0, 5))).toEqual([100, 100, 200, 200, 0]);
  });

  test("le master multiplie le niveau de l'appareil", () => {
    const frame = universe();
    writeUniverse(consoleWith(0.5, 0.4), frame);

    expect(Array.from(frame.slice(0, 3))).toEqual([40, 40, 200]);
  });

  test("un univers déjà allumé est remis à zéro avant écriture", () => {
    const frame = universe();
    frame.fill(255);
    writeUniverse(consoleWith(0, 0), frame);

    expect(Array.from(frame.slice(0, 5))).toEqual([0, 0, 200, 200, 0]);
    // Aucun canal du patch n'occupe les slots suivants : ils restent éteints.
    expect(frame[100]).toBe(0);
  });

  test("une adresse hors univers est ignorée sans lever", () => {
    const state = createConsoleState(
      patchWith(
        fixture("a", [
          { address: 0, fn: "dimmer" },
          { address: 513, fn: "dimmer" },
          { address: 512, fn: "dimmer" },
        ]),
      ),
    );
    setChannel(state, "a", 512, 255);

    const frame = universe();
    expect(() => writeUniverse(state, frame)).not.toThrow();
    expect(frame[511]).toBe(255);
  });
});

describe("libellé du fader strobe", () => {
  test("la plage 0 à 7 signale un appareil allumé fixe", () => {
    for (let value = 0; value <= 7; value += 1) {
      expect(strobeFaderLabel(value)).toBe("allumé fixe");
    }
  });

  test("au-delà, la valeur est convertie en fréquence calibrée en hertz", () => {
    expect(strobeFaderLabel(8)).toBe("2,29 Hz");
    expect(strobeFaderLabel(64)).toBe("2,98 Hz");
    expect(strobeFaderLabel(128)).toBe("4,30 Hz");
    expect(strobeFaderLabel(255)).toBe("19,70 Hz");
  });

  test("le rappel documente une vitesse et non un niveau", () => {
    expect(STROBE_FADER_NOTE).toContain("pas un niveau");
    expect(STROBE_FADER_NOTE).toContain("allumé fixe");
  });
});
