/**
 * Témoins figés hors couple fixe + mobile.
 *
 * Les empreintes SHA-256 couvrent les 512 octets complets de l'univers DMX à
 * cinq instants répartis sur les sections (intro, couplet, montée, drop,
 * refrain). Elles ont été relevées sur HEAD e87de79 avant le chantier du
 * couple, puis mises à jour le 2026-12-16 pour la calibration et la tenue
 * globales du strobe (changement voulu des canaux strobe et du hachage), et
 * le 2026-12-31 pour la course des troupes moins freinée vers leur pôle, et le
 * 2027-01-01 pour le balayage angulaire ample des lyres.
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
// temps, évolution par phrase, duo et troupe) et la bascule latérale du strobe :
// le mono reste figé.
const MONO = new Map<number, string>([
  [2, "7cc246f7b32e75d5bbbd92f37e88f5077f221fc4a5ea41dfe9b778eaf176425c"],
  [10, "51ac8fc711e661cf4125a8b017abdbe2f7687a9d4416b99d86d6e8dcfab9df3c"],
  [28, "bc70796c31f56762032d1cefc387a807e1c6690a883e32d1c8c5a9d9bf20a45d"],
  [35, "2a558c541025a553300c63df569edcde18cf5b39af40bfb2c3f4b213a0d56e8b"],
  [44, "9b8179fd8ab7f2bd01a55fc01665a0b3b6c42b947b8f6607e625c729c2a4204c"],
]);
const DUO = new Map<number, string>([
  [2, "a9caae74053693edb085263ee40ae0fd2825bd3d98da1e84552bee97c5550c5c"],
  [10, "4eb404d690c13211173080a24dc2f446b23dc6520e1d8557cccd6539b23508a9"],
  [28, "2038e8db29e139922edc4a1fd6c3cab0977cf9185a153cf03d32dc3f00bb76b3"],
  [35, "f99c7a3c2300573ab7216b061f26d63273bf6dd6a26d77f2768780a561f81df3"],
  [44, "c7084c74856d1a501216aa1b86ceae3ec0102ebfa2500e13e60813078a24c978"],
]);
const TROUPE = new Map<number, string>([
  [2, "2e59ba5fd046a32bd3d090149bf17d612856a54e7ad8a25a9df18a3785f3b6be"],
  [10, "5eeca9f57db1eb8f1ca79ccf0caf3b94b6af711bdfca82194179775caadf56ec"],
  [28, "28f187e6c50d44c1d3a1506d78bf3ec3ad77e77018b3a874b5195b920d2f8019"],
  [35, "cb415fdbc2bf2f2ec975ee4c67686b71318dc595dfc2fe6c5c277ede48121932"],
  [44, "a7150e0e14b97caaa401859d2d491ec0781ee8082871468b09f6bb9f190f3858"],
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
