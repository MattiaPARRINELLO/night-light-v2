/**
 * Témoins figés des shows hors couple fixe + mobile.
 *
 * Les règles propres au couple (un PAR fixe et une tête mobile) ne doivent
 * jamais déborder sur le mono, le duo de mobiles ni la troupe. Ces empreintes
 * SHA-256 de l'univers complet (512 octets) ont été relevées sur e87de79,
 * avant les règles du couple, sur six instants couvrant intro, couplet,
 * montée, drop et refrain, puis mises à jour le 2026-12-16 pour la
 * calibration et la tenue globales du strobe, le 2026-12-21 pour la figure
 * plafond et le mouvement continu autour de l'écran, puis le 2026-12-28 pour
 * la plage de tilt signée et le pool de points étendu.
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
      "6090ca882b38cd198dd8ddc719325d768aa689b0829b0c5a0b6c60dfc26407a3",
      "4812b1474f45e95517540845f91096ade5b26d480452c50aa11a8cc9de25ff40",
      "f9fbb8146b779e702a1cc30985d27ce861858f76a6d5f60bb71aa7087b9c6d92",
      "2fb21a9ddc039bc0c9c5593fdce5d7a56b5977dba8eeb5da90c94f24119f6d85",
      "f11e27a5a95952bbfc3a3e90729788aa135e219a143a783698812657ef7addfe",
      "5083c779ac0c9164db5dc4ff3ec1cd93d3f66ff53896a9e80140ff8f1eefdc73",
    ],
  },
  {
    name: "troupe 4 fixtures",
    patch: TROUPE,
    hashes: [
      "51ce48b1097e93ab404bedfd5cc6509f075f03cc0bc420c8e05bf4873137659d",
      "59ed7806be905e1d755ae03323b70f2b05c158e57c423075daf87667aeabc9d9",
      "b42db6cb5d8905d1a02b33f2f7dae0bf0534aad35cc678229ec4888115dfe34f",
      "03e6e618f35196b74b8f9e1e96f9d4af70c625e5fdda72969a9280b6fe2b99db",
      "3d8400be433123e611b49943c2d3bc9db689f98ec3873e0dabe1d1f94111e7ce",
      "a6028aa17f3d4e3e8a1bcf33db88c2638c542c266da6bcd12e5530cf44c104a5",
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
