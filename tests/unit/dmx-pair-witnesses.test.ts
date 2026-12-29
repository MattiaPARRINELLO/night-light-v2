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
 * puis le même jour pour la chorégraphie et le calage musical des lyres : le
 * mono reste figé, seuls les canaux pan et tilt des têtes mobiles changent.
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
      "01e85cdc8669f43efed5be7653ffb3c3937b111bb706633758dbef6ebfce31d1",
      "17046b30a4712d83472752b3fabef600cf64b37cabf0ad1a67677cec89fbf699",
      "a17fd2e26b647b34b45a829606758fe0776e383fa63405d52452677c8f5e208e",
      "128fd42cbbba34255d683514c6ed23a46d2117034b21c325b9acb710edfcaf85",
      "5c7b23c9f6cd8ef38fd143be614afbec46557bd9ddae6fbec15287b0289773c7",
      "5c2ef6bffa3887c0f5e11ecf650745e86350cd898079eb5fc06e119a3700e361",
    ],
  },
  {
    name: "troupe 4 fixtures",
    patch: TROUPE,
    hashes: [
      "1a595bc919799c40ffa410de21c78a77218b51791697a443659433ff751b34dd",
      "1f0b970665617341d703fe7b688059c5a4244191e5e7b8609a88b7bc917befa1",
      "e64132f3fb8ffa448be7c325996d8e25dd2b2ccc4d8883bfc3ec179a95162fb3",
      "e4f81cbb2f5649cf468fa41b5df72a60c3b99a187d782418049c160cec50a3b7",
      "5c820178e2fcb48b62e2aeba238ee88ccb28fef596fead975cee97b270c597a3",
      "23388dbfabb60da76d739e45e4b2091fc303638fcaec0dc45339e36f7528cbbe",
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
