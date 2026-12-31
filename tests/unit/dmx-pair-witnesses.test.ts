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
 * 2026-12-31 pour la course des troupes moins freinée vers leur pôle : le
 * mono reste figé, seuls les canaux pan, tilt et strobe latéral changent.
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
      "944b510435198aa8c5247298b7d532441506d5be95afb567f60943e126eb0bc2",
      "0c1d74a8003867ade2e0c6cfaa701e9039a262d4098d69b60ae14a86652cd694",
      "a987ab9b2aaea7428f184a2978a94344f67c16f4dadc8a7a1b8279c1c2e79fcc",
      "f254e225df0ce51d9fbe297b37b1ad7cdfa09b5685e607da667892347b346f66",
    ],
  },
  {
    name: "troupe 4 fixtures",
    patch: TROUPE,
    hashes: [
      "3cd6e7a2d00a522e3d49b37324dcea0b0555d2dd8feffda61c474c559309417d",
      "8058382563c989178ed6243b299a4365855bf297540fd341551419db3819b6fe",
      "b50692d02ae4d2abc51e8d109b218dc3b22be9cfdbade3f600c8931ebb9eac1f",
      "97b81d4a2368712debf556eb1ec6295404f10c10e1467aa7590c7dbfe68dbbbc",
      "7cd965fda22e7d75b39ebb984d3cb5c430d23dea673feef11353515aa9022614",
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
