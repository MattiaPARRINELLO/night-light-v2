/**
 * Témoins figés hors couple fixe + mobile.
 *
 * Les empreintes SHA-256 couvrent les 512 octets complets de l'univers DMX à
 * cinq instants répartis sur les sections (intro, couplet, montée, drop,
 * refrain). Elles ont été relevées sur HEAD e87de79 avant le chantier du
 * couple, puis mises à jour le 2026-12-16 pour la calibration et la tenue
 * globales du strobe (changement voulu des canaux strobe et du hachage).
 * Tout autre écart sur le mono, le duo de mobiles ou la troupe fait échouer
 * ce test.
 */

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";

import { direct } from "../../src/core/dmx/director";
import { createMonolightPatch, monolightFrames } from "../../src/core/dmx/monolight";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { Patch } from "../../src/core/dmx/types";
import { DEFAULT_SETTINGS } from "../../src/types";

const TIMES = [2, 10, 28, 35, 44] as const;

function sha256(univers: Uint8Array): string {
  return createHash("sha256").update(univers).digest("hex");
}

function duoPatch(): Patch {
  const left = instantiateTemplate(TEMPLATES[1]!, 1, "mobile-gauche");
  left.placement.position = { x: -5, y: 0, z: 0 };
  left.placement.orientation = {
    panZeroDeg: -90,
    tiltZeroDeg: 16.7,
    panRangeDeg: 360,
    tiltRangeDeg: 180,
  };
  const right = instantiateTemplate(TEMPLATES[1]!, 10, "mobile-droite");
  right.placement.position = { x: 5, y: 0, z: 0 };
  right.placement.orientation = {
    panZeroDeg: 90,
    tiltZeroDeg: 16.7,
    panRangeDeg: 360,
    tiltRangeDeg: 180,
  };
  return { ...createEmptyPatch(), fixtures: [left, right] };
}

function troupePatch(): Patch {
  const specs = [
    { id: "mobile-1", address: 1, x: -5, z: -2, pan: -90 },
    { id: "mobile-2", address: 10, x: 5, z: -2, pan: 90 },
    { id: "mobile-3", address: 19, x: -5, z: 2, pan: -90 },
    { id: "mobile-4", address: 28, x: 5, z: 2, pan: 90 },
  ];
  const fixtures = specs.map((spec) => {
    const fixture = instantiateTemplate(TEMPLATES[1]!, spec.address, spec.id);
    fixture.placement.position = { x: spec.x, y: 0, z: spec.z };
    fixture.placement.orientation = {
      panZeroDeg: spec.pan,
      tiltZeroDeg: 16.7,
      panRangeDeg: 360,
      tiltRangeDeg: 180,
    };
    return fixture;
  });
  return { ...createEmptyPatch(), fixtures };
}

// Empreintes mises à jour le 2026-12-16 pour la calibration et la tenue du
// strobe, le 2026-12-28 pour le pipeline unifié de mouvement et la plage de
// tilt signée avec le pool de points étendu, puis le 2026-12-29 pour la
// chorégraphie et le calage musical des lyres (grille de mesure, sauts sur le
// temps, évolution par phrase, duo et troupe) : le mono reste figé.
const MONO = new Map<number, string>([
  [2, "7cc246f7b32e75d5bbbd92f37e88f5077f221fc4a5ea41dfe9b778eaf176425c"],
  [10, "51ac8fc711e661cf4125a8b017abdbe2f7687a9d4416b99d86d6e8dcfab9df3c"],
  [28, "bc70796c31f56762032d1cefc387a807e1c6690a883e32d1c8c5a9d9bf20a45d"],
  [35, "2a558c541025a553300c63df569edcde18cf5b39af40bfb2c3f4b213a0d56e8b"],
  [44, "9b8179fd8ab7f2bd01a55fc01665a0b3b6c42b947b8f6607e625c729c2a4204c"],
]);
const DUO = new Map<number, string>([
  [2, "25ee73bd1b15a5bb172f558309391dbcf4230232ef8ed7a31d4d52f7ba0e5469"],
  [10, "21a4be77ac4f40b20dbf475014c595a3e84df77f083863a44068c1bfa5641ba3"],
  [28, "682695ce6a8e10ca6e6923393d04f8e607b4721062d5b045a084b2f56ded9608"],
  [35, "7f8a4ea4553d5ac8d015a2df67ef40bd0b56487e78e05781e2429b88b7c5f5bf"],
  [44, "990a1e8ad5f3a8f77eeb2f752ace3535d5df45d54f61991596f2ff5e5e3fa941"],
]);
const TROUPE = new Map<number, string>([
  [2, "1ae1f7f2bbc7bbce2d0392b1c6592cf4272ecc6f94fbc459db3cc1ba56f15161"],
  [10, "739a5f726cdb54506a0aa7e8c01a4b89ab6027fabbefd36fc74621e23405dc9b"],
  [28, "240c47e69193ab6df40e26687ea973c0e50f4379b8c35b71fb6187bea905718d"],
  [35, "09b0c2daa7edefa4e81437cd06bbbc04f0569054fa3c69f32880e9eca5d980e6"],
  [44, "4ec4d43a4c6fc19cc4e79ab9c823fcc7de69091e4eb7c8bd60e9e70b5be2e80f"],
]);

function verifyWitness(patch: Patch, expected: Map<number, string>): void {
  const frames = monolightFrames({ seed: 7 });
  for (const time of TIMES) {
    const sample = frames.find((entry) => Math.abs(entry.time - time) < 0.02);
    expect(sample).toBeDefined();
    const univers = direct({
      frame: sample!.frame,
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const expectedHash = expected.get(time);
    expect(expectedHash).toBeDefined();
    expect(univers.length).toBe(512);
    expect(sha256(univers)).toBe(expectedHash!);
  }
}

describe("témoins des autres shows inchangés", () => {
  test("mono 1 fixture (patch monolight intégré)", () => {
    verifyWitness(createMonolightPatch(), MONO);
  });

  test("duo de 2 mobiles", () => {
    verifyWitness(duoPatch(), DUO);
  });

  test("troupe de 4 appareils", () => {
    verifyWitness(troupePatch(), TROUPE);
  });
});
