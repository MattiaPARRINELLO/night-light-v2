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
      "cea9ea6b611b80a76f520358e7d28c140796650e534e489a038142ef537f13c8",
      "f538013fe21b98ca634cec1d97bf47d5ec1e121a0f6d00c498a9f4cd26015645",
      "56feb895cc2de36502f849991ffde913b41c296c7cfb45b30acdac20532c79b4",
      "f6aacc62e56438f12144d7833334cb0ed117b6daa9e9a523c0d88786d4fce6ec",
      "5c2ef6bffa3887c0f5e11ecf650745e86350cd898079eb5fc06e119a3700e361",
    ],
  },
  {
    name: "troupe 4 fixtures",
    patch: TROUPE,
    hashes: [
      "1a595bc919799c40ffa410de21c78a77218b51791697a443659433ff751b34dd",
      "217e8b6ddadaf62be4e84c7bfe7557e8c679e53390c78720787392f8a8dfa41d",
      "8940525b33c3e5447328bf8524423b08b99f33d45c9a57829a2724879e1b1c6c",
      "74c24cf6ce04a9d1de61c97074715f65e0c02d451f40ff87bed2812cbd2cfa8b",
      "d37da4e22c3c1dd081a374c423acddfa60a243ab43a546c75a6956e03f6a84d6",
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
