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
      "4b698005dc4ce9af3cc65ddebb7277a36f85e5f6f40f0ac82df104b5df04f335",
      "d2e1e4572af089d81e24be02ca4c2ad9b381cd1fc0b1c391c654e6b0a0b922a7",
      "8d64c4e516632d92a4cd7eacd54793240e74bd7d30caba17abf8199429d1064a",
      "7761524abf679af5633c3ad02cfaa957f3b08d6af07b163e469f0d4f63863b0c",
      "5c2ef6bffa3887c0f5e11ecf650745e86350cd898079eb5fc06e119a3700e361",
    ],
  },
  {
    name: "troupe 4 fixtures",
    patch: TROUPE,
    hashes: [
      "1a595bc919799c40ffa410de21c78a77218b51791697a443659433ff751b34dd",
      "44139606f6bf6099201df013db24ad2f04b842242eb67a62269b7bcbae2efdb1",
      "3938cd6f1229f00bd664c56e8929144b1e66716841672c1785c3485ad0112781",
      "2752f5ce32d117bbf3e8f3d488707382ed82faca8054bd4b8483fff080f9a562",
      "3a6a858fd01d915103879635741b9f85cadab7f2094c0c1d352b5c106ab0c7b8",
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
