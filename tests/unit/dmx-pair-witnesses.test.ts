/**
 * Témoins figés des shows hors couple fixe + mobile.
 *
 * Les règles propres au couple (un PAR fixe et une tête mobile) ne doivent
 * jamais déborder sur le mono, le duo de mobiles ni la troupe. Ces empreintes
 * SHA-256 de l'univers complet (512 octets) ont été relevées sur e87de79,
 * avant les règles du couple, sur six instants couvrant intro, couplet,
 * montée, drop et refrain, puis mises à jour le 2026-12-16 pour la
 * calibration et la tenue globales du strobe.
 */

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";

import { direct } from "../../src/core/dmx/director";
import {
  createMonolightPatch,
  monolightFrames,
} from "../../src/core/dmx/monolight";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import { DEFAULT_SETTINGS } from "../../src/types";

const TIMES = [4, 16, 28, 34.5, 37.5, 48] as const;

function mobile(id: string, start: number, x: number): Fixture {
  const template = TEMPLATES.find((entry) => entry.id === "wash-rgbw-9ch")!;
  const fixture = instantiateTemplate(template, start, id);
  fixture.placement.position = { x, y: 0, z: 0 };
  return fixture;
}

const MONO = createMonolightPatch();
const DUO: Patch = {
  ...createEmptyPatch(),
  fixtures: [mobile("gauche", 1, -3), mobile("droite", 10, 3)],
};
const TROUPE: Patch = {
  ...createEmptyPatch(),
  fixtures: [mobile("a", 1, -4), mobile("b", 10, -1), mobile("c", 19, 1), mobile("d", 28, 4)],
};

const WITNESSES: readonly { name: string; patch: Patch; hashes: readonly string[] }[] = [
  {
    name: "mono 1 fixture",
    patch: MONO,
    hashes: [
      "7bc1b815f7f4a74e16b23efb80fb0dff1187b344f3c5f4602fc6d14732362256",
      "6d223f365644b614a6c075828625a69499876dc00811a7137f739c24a3207e39",
      "bc70796c31f56762032d1cefc387a807e1c6690a883e32d1c8c5a9d9bf20a45d",
      "bc4aaa43319f8014831b980e2015da4a393d2d2dce55367fb3bfc2ebda1b6581",
      "bd690272bcce3f84bd9e32a3c8aec5c00d01f81dc7c5f005a61914efca7305bb",
      "6bebdcb1e2c6382b683db81c770f3abaa28f0fac380555cc908c53065b0b3ece",
    ],
  },
  {
    name: "duo de 2 mobiles",
    patch: DUO,
    hashes: [
      "27c86f3f0e148ead93cb47136aeff7dbf1a2b6e21f7fc715b1a25ccc158c7151",
      "1b7aaed7954d89789e2f684d0872ed1ab6815a8fc17286789ec448eb633e5bc3",
      "7f65b8115e6b965dfe95d98c13fbf7337dc4a7caf149826a50a7f40da019d114",
      "1ad0e26cf2e8dfa536d0469ba020cb0f486bf48de7f95d0c0fe28f625d547d3a",
      "2cf27f82c37cddc5f9a0bca01ff71a85f923b2e57c3b52642f2d74c7065bff46",
      "4574a4f63c00c087c0f040bd69a7a0aa446eb39b3d7bbe10441ae8f13a36b8ff",
    ],
  },
  {
    name: "troupe 4 fixtures",
    patch: TROUPE,
    hashes: [
      "c6c0e06d74d0d9470f05fbbf6d04d9fa44a61729393ee58a6a710715aa14b7be",
      "9e4a2164fddcc195efc27db551408bdeb2d35c105b9ce915974b9b2748277a3a",
      "d810bff0df78d7cb54715564d96ef880da33805bcaea024d7c69b6991ace2677",
      "97957df0e7c5378bb859e57a86944ba0e9cc77d6a25c91944d689e358fdad4ee",
      "894ac36edb8d151b0f393dc9032b7f80a185b0e805f0cba4191b44bf1198551d",
      "fc006efa8a6246d44728c712463415d5b6260f065701a90e62810604beea7920",
    ],
  },
];

describe("témoins hors couple inchangés", () => {
  const frames = monolightFrames({ seed: 7 });

  for (const witness of WITNESSES) {
    test(`${witness.name} : univers complet identique octet pour octet`, () => {
      TIMES.forEach((time, index) => {
        const sample = frames.find((entry) => Math.abs(entry.time - time) < 0.02)!;
        const univers = direct({
          frame: sample.frame,
          settings: DEFAULT_SETTINGS,
          patch: witness.patch,
        });
        expect(univers.length).toBe(512);
        const hash = createHash("sha256").update(univers).digest("hex");
        expect(hash).toBe(witness.hashes[index]!);
      });
    });
  }
});
