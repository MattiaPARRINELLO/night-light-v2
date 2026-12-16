/**
 * Témoins figés des shows hors couple fixe + mobile.
 *
 * Les règles propres au couple (un PAR fixe et une tête mobile) ne doivent
 * jamais déborder sur le mono, le duo de mobiles ni la troupe. Ces empreintes
 * SHA-256 de l'univers complet (512 octets) ont été relevées sur e87de79,
 * avant les règles du couple, sur six instants couvrant intro, couplet,
 * montée, drop et refrain.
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
      "23dbdf10d06ed76b3c6da41a6a3634b5e8faa7b6d56e4709d299b1a1314a09fd",
      "e55bdeec6e133cb3308b8e1d0c2c75e6fd73f036e4b7e06e497903e7dd77f080",
      "79d5ddc9664386211bf85a41772c9821e3c0e30719e0c1de4154ce3c64157ab0",
      "81ab252b27ba74c578839659f6bb1cf63d333c60b69e2bf47aca17e1983ad7a0",
      "5025803f3491be4121f4fc91f4812777c66337972dec8784a118e140d8146a0c",
      "3a4e6829278c2c76cbe2dc248ad6650cc39ef24bd2869fec06caa75a002128e5",
    ],
  },
  {
    name: "troupe 4 fixtures",
    patch: TROUPE,
    hashes: [
      "5863bc4d02394200ec0cb4f7b028fb95ff0f7cd3d7ed2f782e0e3285a6cb81de",
      "0c79728e6811e9e9f2e6f5418d8134dd8dc839cc6c6e656887767a0ec70510ef",
      "bc7d04f660c01b4b5e37e5fcabc3d6a494452ec6b668fe6bc81aeb9a73b7020c",
      "add0302a16427063afbaef5543b3884d87a8a45a6f214851571daf24319eba6a",
      "5be41243837e13bd88e9a89190231a67ef7f2afcca9a96f126cd076611004e7e",
      "b60f4f80e38d9a541b581fa62c3560cb9116574832103afcd68401dd4421e90c",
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
