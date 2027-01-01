/**
 * Témoins figés des shows hors couple fixe + mobile.
 *
 * Les règles propres au couple (un PAR fixe et une tête mobile) ne doivent
 * jamais déborder sur le mono, le duo de mobiles ni la troupe. Ces empreintes
 * SHA-256 de l'univers complet (512 octets) ont été relevées sur e87de79,
 * avant les règles du couple, sur six instants couvrant intro, couplet,
 * montée, drop et refrain, puis mises à jour le 2026-12-16 pour la
 * calibration et la tenue globales du strobe, le 2026-12-21 pour la figure
 * plafond et le mouvement continu autour de l'écran, le 2026-12-28 pour la
 * plage de tilt signée et le pool de points étendu, le 2026-12-29 pour la
 * planification cinématique des figures de lyres (vitesse et cône atteignable),
 * puis le même jour pour la chorégraphie et le calage musical des lyres, et
 * pour la bascule gauche-droite du strobe latéral calée sur la mesure, puis le
 * 2026-12-31 pour la course des troupes moins freinée vers leur pôle, et le
 * 2027-01-01 pour le balayage angulaire ample des lyres : le mono reste figé,
 * seuls les canaux pan, tilt et strobe latéral changent.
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
      "a31ea8c4a4152bbf3c2146981c2d2c6f91355397d5fc2caa0d6afbf6ba9e3146",
      "60e6a20da83d4ac3874de37e5be0d3ec0752f227254fe2df49b3fab806ca52be",
      "6a93063e40f9c515a86f7f124ff1f07d8fd73151d261d3563a37a1f12e1e4be1",
      "d3792ba98469c7956dcd5a6e68355c0955a2f319dc9437adca2687dfaa0e1a55",
      "8daed5626a15aee827087fdfe41053ebd7f7eb6143db873922387a3aed70634c",
      "f254e225df0ce51d9fbe297b37b1ad7cdfa09b5685e607da667892347b346f66",
    ],
  },
  {
    name: "troupe 4 fixtures",
    patch: TROUPE,
    hashes: [
      "9958966687aa66720feb112d15fe9a056c6b42ec2dc3546676653455f600c31b",
      "626c1f96edd759f8d3ab7defc5ae61b3139becb56aa4ac718c58cc17ffd23edd",
      "95d2e04db3d3b46a69582eea3e8b20f7d4d4c17e8528d992bcb2fce380a17cca",
      "e378949cb01a4367c098fea1cf96882537701ae3a6bfff3f3c4c1389d3483a2d",
      "893be5f4d054df923f346bca20b6301399da3d70e0019e84da18bebe68fced61",
      "1a9917c4015c2cc7d59d1af880faf43c019c5d8da88835f072befe6b2772e16b",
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
