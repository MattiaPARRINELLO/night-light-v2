/**
 * Goldens visuels : l'image de référence ne doit pas bouger sans qu'on le voie.
 *
 * Chaque image du morceau synthétique (`tests/support/golden_track.ts`) est
 * rendue en 320×180 par le vrai moteur Chromium, puis comparée à un PNG
 * versionné dans `tests/golden/`. Un pixel compte comme différent au-delà de
 * `GOLDEN_CHANNEL_DELTA` niveaux sur un canal, et la part de pixels différents
 * doit rester sous `GOLDEN_MAX_MISMATCH` (2 %).
 *
 * Le test ne tourne que si `GOLDEN=1` (`bun run golden`) : un changement
 * esthétique volontaire ne doit pas casser la boucle de test ordinaire, il se
 * livre avec ses références mises à jour (`bun run golden:update`).
 */

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  GOLDEN_CHANNEL_DELTA,
  GOLDEN_FRAMES,
  GOLDEN_MAX_MISMATCH,
  goldenFrameNumber,
  goldenSetup,
} from "../support/golden_track";
import { createHeadlessRenderer, type HeadlessRenderer } from "../support/headless_render";

const GOLDEN_DIR = resolve(import.meta.dir, "..", "golden");

let renderer: HeadlessRenderer;

describe.skipIf(process.env.GOLDEN !== "1")("goldens visuels", () => {
  beforeAll(async () => {
    renderer = await createHeadlessRenderer();
  }, 120_000);

  afterAll(async () => {
    await renderer?.close();
  });

  for (const frame of GOLDEN_FRAMES) {
    test(
      `${frame.name} : part de pixels différents sous ${GOLDEN_MAX_MISMATCH * 100} %`,
      async () => {
        const path = resolve(GOLDEN_DIR, `${frame.name}.png`);
        expect(existsSync(path)).toBe(true);
        const reference = `data:image/png;base64,${readFileSync(path).toString("base64")}`;

        await renderer.setup(goldenSetup(frame));
        const actual = await renderer.framePng(frame.time, goldenFrameNumber(frame));
        const diff = await renderer.comparePngs(reference, actual, GOLDEN_CHANNEL_DELTA);

        if (diff.ratio > GOLDEN_MAX_MISMATCH) {
          throw new Error(
            `${frame.name} : ${diff.mismatched} px différents sur ${diff.total} ` +
              `(${(diff.ratio * 100).toFixed(2)} %, écart max ${diff.maxDelta} niveaux). ` +
              "Si le changement est voulu : bun run golden:update",
          );
        }
        expect(diff.ratio).toBeLessThanOrEqual(GOLDEN_MAX_MISMATCH);
      },
      120_000,
    );
  }
});
