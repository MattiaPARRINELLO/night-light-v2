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
    panRangeDeg: 540,
    tiltRangeDeg: 180,
  };
  const right = instantiateTemplate(TEMPLATES[1]!, 10, "mobile-droite");
  right.placement.position = { x: 5, y: 0, z: 0 };
  right.placement.orientation = {
    panZeroDeg: 90,
    tiltZeroDeg: 16.7,
    panRangeDeg: 540,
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
      panRangeDeg: 540,
      tiltRangeDeg: 180,
    };
    return fixture;
  });
  return { ...createEmptyPatch(), fixtures };
}

// Empreintes mises à jour le 2026-12-16 : la calibration et la tenue du strobe
// sont une correction globale voulue, qui change les canaux strobe et le
// hachage logiciel des autres salles. Le reste de chaque univers demeure figé.
const MONO = new Map<number, string>([
  [2, "7cc246f7b32e75d5bbbd92f37e88f5077f221fc4a5ea41dfe9b778eaf176425c"],
  [10, "51ac8fc711e661cf4125a8b017abdbe2f7687a9d4416b99d86d6e8dcfab9df3c"],
  [28, "bc70796c31f56762032d1cefc387a807e1c6690a883e32d1c8c5a9d9bf20a45d"],
  [35, "bd690272bcce3f84bd9e32a3c8aec5c00d01f81dc7c5f005a61914efca7305bb"],
  [44, "9b8179fd8ab7f2bd01a55fc01665a0b3b6c42b947b8f6607e625c729c2a4204c"],
]);
const DUO = new Map<number, string>([
  [2, "b36773675279c7160b04ac35baf5582fd201546a163abc04656b92f5b69f4c47"],
  [10, "932262f9461f3b72859bc7a78ed2c7a4bf8bc2226bb4c646202c793e283ca3b7"],
  [28, "d2808a946c35cccee315d4eba07d1f7e7ab2007003b4c58e2e1d2045baaa362a"],
  [35, "bd9e1a0581e68f48d6d29ee71093a31e7e58bf299c6c451ca6c9d9e827ab84a3"],
  [44, "005aa903e2a6240d483401236f48ae1d567253077054ae3f4dd5a72d77d5daae"],
]);
const TROUPE = new Map<number, string>([
  [2, "c869334890c9c104f8dda6c83e6f6a757d0313c6e2c4dfac5780595ee2e0b8ae"],
  [10, "769ce838efcda26be70ff264b2970d3718c9223c57e40ed12c771f6f29eb7837"],
  [28, "d9b3ad5b4bd92481a1238fbdc0f46381cc6e5c7783db443e7d7d34f88048ac1a"],
  [35, "92b8200d7a40f95f739271fc47cc531a5356faf75ed2c37fd478ede5d678aa17"],
  [44, "2a30ca397287c2bf15aa5238bfc653fa5fcf7d55766f59aad673a1839ae1e75e"],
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
