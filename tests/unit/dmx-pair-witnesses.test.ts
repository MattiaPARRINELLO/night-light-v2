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
 * la fréquence tenue indépendante de la scène.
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
      "04d20892c37bd17c186ac6c796cc63e80723acc046028982eac77c1b8779650f",
      "51306ae18654ee371884d4a9b10eab3f5ea04452c7d5b79e5ba062a7f352ed31",
      "7eb09cc0805f7509178aa3c0e3d1831c832d2e52c8b7a43aa99053416974fe37",
      "90e3bb09b9843eb68bab899d4d3abcc936035a95682ee16c9afe8c43abc342a2",
      "a02df3797a0bcf8628e017000de14a70d1a71095cee7d4319fbf1efca7278182",
      "1af84daaa34658a55a6267a49a80d93423f3858bb060131dbc1d09aea795bcac",
    ],
  },
  {
    name: "troupe 4 fixtures",
    patch: TROUPE,
    hashes: [
      "cf34db2dfdddc3231c2787ffee7b2d8272f45b4a06ac82ac005801749891ed55",
      "a117d3fcbb5e484765effc16bb09a3aa47d857bd38ef6ff731196c05d351baec",
      "634e9db558df52b92cff9c9870908144d13275e7a345be6725f3283d087baf7a",
      "3f7eb78ab726fbeedd6ae10912ef4c1ad96a2cb452d28a65a500511d03ba31fb",
      "0a2a962388ebb8bc4d3a004590871835f5cf877af38b3dbe011322bcd8847796",
      "28e39e643a321d70e89d32851ba441348e4204dc83f989d32e948735b93dd46e",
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
