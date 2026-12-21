import { describe, expect, test } from "bun:test";

import {
  applyResetPulse,
  hasResetChannel,
  resetCooldownAllows,
  RESET_COOLDOWN_MS,
  RESET_DMX_VALUE,
} from "../../src/core/dmx/reset";
import { createEmptyPatch, validatePatch } from "../../src/core/dmx/patch";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { Fixture, Patch } from "../../src/core/dmx/types";

function fixtureWithReset(id = "wash"): Fixture {
  const template = TEMPLATES.find((entry) => entry.id === "wash-rgbw-11ch")!;
  return instantiateTemplate(template, 1, id);
}

function fixedPar(id: string, address: number): Fixture {
  const fixture: Fixture = {
    id,
    name: id,
    category: "wash-fixe",
    channels: [
      { address, fn: "dimmer" },
      { address: address + 1, fn: "rouge" },
    ],
    placement: {
      position: { x: -2, y: 0, z: 2 },
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 180, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
  return fixture;
}

function patchWith(...fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures };
}

describe("canal reset matériel", () => {
  test("le gabarit wash 11 canaux déclare le canal 11 en reset", () => {
    const wash = fixtureWithReset();
    const reset = wash.channels.find((channel) => channel.fn === "reset");

    expect(hasResetChannel(wash)).toBe(true);
    expect(reset?.address).toBe(11);
    expect(validatePatch(patchWith(wash)).ok).toBe(true);
  });

  test("un patch existant peut passer un canal réservé en reset", () => {
    const wash = fixtureWithReset();
    const channel = wash.channels.find((entry) => entry.address === 11)!;
    channel.fn = "reset";

    expect(validatePatch(patchWith(wash)).ok).toBe(true);
  });

  test("le pulse allume le reset et éteint les autres canaux du wash", () => {
    const wash = fixtureWithReset();
    const univers = new Uint8Array(512);
    univers.fill(42);

    applyResetPulse(univers, patchWith(wash));

    expect(univers[10]).toBe(RESET_DMX_VALUE);
    for (let index = 0; index < 10; index += 1) {
      expect(univers[index]).toBe(0);
    }
  });

  test("un appareil sans canal reset n'est pas touché par le pulse", () => {
    const par = fixedPar("par", 20);
    const wash = fixtureWithReset();
    const univers = new Uint8Array(512);
    univers[19] = 77;
    univers[20] = 88;

    applyResetPulse(univers, patchWith(wash, par));

    expect(univers[19]).toBe(77);
    expect(univers[20]).toBe(88);
    expect(univers[10]).toBe(RESET_DMX_VALUE);
  });
});


describe("délai entre deux resets", () => {
  test("autorise un premier reset", () => {
    expect(resetCooldownAllows(null, 1000)).toBe(true);
  });

  test("bloque un second reset avant trente minutes", () => {
    const first = 1_000_000;
    expect(resetCooldownAllows(first, first + 1000)).toBe(false);
    expect(resetCooldownAllows(first, first + RESET_COOLDOWN_MS - 1)).toBe(false);
  });

  test("réautorise le reset une fois trente minutes écoulées", () => {
    const first = 1_000_000;
    expect(resetCooldownAllows(first, first + RESET_COOLDOWN_MS)).toBe(true);
    expect(resetCooldownAllows(first, first + RESET_COOLDOWN_MS + 5000)).toBe(true);
  });
});
