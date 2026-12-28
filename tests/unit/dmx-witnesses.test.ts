/**
 * Témoins figés hors couple fixe + mobile.
 *
 * Les empreintes SHA-256 couvrent les 512 octets complets de l'univers DMX à
 * cinq instants répartis sur les sections (intro, couplet, montée, drop,
 * refrain). Elles ont été relevées sur HEAD e87de79 avant le chantier du
 * couple, puis mises à jour le 2026-12-16 pour la calibration et la tenue
 * globales du strobe (changement voulu des canaux strobe et du hachage), et le
 * 2026-12-28 pour la bascule gauche-droite du strobe latéral calée sur la
 * mesure (seules les empreintes duo et troupe à 35 s changent).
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

// Empreintes mises à jour le 2026-12-16 (calibration et tenue du strobe) puis
// le 2026-12-28 pour la bascule gauche-droite du strobe latéral calée sur la
// mesure, qui déplace les seules empreintes duo et troupe à 35 s.
const MONO = new Map<number, string>([
  [2, "7cc246f7b32e75d5bbbd92f37e88f5077f221fc4a5ea41dfe9b778eaf176425c"],
  [10, "51ac8fc711e661cf4125a8b017abdbe2f7687a9d4416b99d86d6e8dcfab9df3c"],
  [28, "bc70796c31f56762032d1cefc387a807e1c6690a883e32d1c8c5a9d9bf20a45d"],
  [35, "2a558c541025a553300c63df569edcde18cf5b39af40bfb2c3f4b213a0d56e8b"],
  [44, "9b8179fd8ab7f2bd01a55fc01665a0b3b6c42b947b8f6607e625c729c2a4204c"],
]);
const DUO = new Map<number, string>([
  [2, "729c38689f89da0d789b6ce513017d0738164326ac734853ac03f128763b6f0c"],
  [10, "d1d79c815648f6fc8646527e9926372bc959d08cd0d3f5ea5c50e202598da0d8"],
  [28, "eeba5b49acd2cbb48989ac24ba06ae836b70c9cc30b1c85e3a8c885e6c2f175e"],
  [35, "a19accaf371ca2bb0840dedf34627eb41872bc73f7fc98e017b36d8665a62ef3"],
  [44, "9a9fe11d7efcd59a2b4a2ba324b2bde0e7a6a3801c10551b96f1acecd5418ade"],
]);
const TROUPE = new Map<number, string>([
  [2, "d38c30794201e7aa9423b9bf385678e0fe89e9b1eb005e9b0743f488f2856bf0"],
  [10, "c684d9caf4155595ce4bc527e7efcc89dee6d206ce2fd959d27b508e645026e9"],
  [28, "41ecc1196d9111906480eaf04dbb687158d92a42026fc0453a6293b419abe671"],
  [35, "a094d2e6e1b5c4f0a361acc6d883e0356baf623938aee7222d58a5e653bf7d00"],
  [44, "568763cd8cfd44f1933400901d412d698e1d0a936e6d97a7b4b0f34d947acd6a"],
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
