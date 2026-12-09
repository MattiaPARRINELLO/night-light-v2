/**
 * Régénère les images de référence des goldens visuels.
 *
 *   bun run golden:update
 *
 * Écrit un PNG par image de `GOLDEN_FRAMES` dans `tests/golden/`. À lancer
 * uniquement quand le changement de rendu est voulu, et à committer avec lui :
 * la CI compare ensuite chaque rendu à ces fichiers (seuil 2 %, voir
 * `tests/support/golden_track.ts`).
 */

import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  GOLDEN_FRAMES,
  goldenFrameNumber,
  goldenSetup,
} from "../tests/support/golden_track";
import { createHeadlessRenderer } from "../tests/support/headless_render";

const OUT_DIR = resolve(import.meta.dir, "..", "tests/golden");

async function main(): Promise<number> {
  mkdirSync(OUT_DIR, { recursive: true });
  // Une image retirée de `GOLDEN_FRAMES` ne doit pas rester en référence.
  const expected = new Set(GOLDEN_FRAMES.map((frame) => `${frame.name}.png`));
  for (const file of readdirSync(OUT_DIR)) {
    if (file.endsWith(".png") && !expected.has(file)) {
      rmSync(resolve(OUT_DIR, file));
      console.log(`supprimé : ${file}`);
    }
  }

  const renderer = await createHeadlessRenderer();
  try {
    for (const frame of GOLDEN_FRAMES) {
      await renderer.setup(goldenSetup(frame));
      const png = await renderer.framePng(frame.time, goldenFrameNumber(frame));
      const base64 = png.replace(/^data:image\/png;base64,/, "");
      writeFileSync(resolve(OUT_DIR, `${frame.name}.png`), Buffer.from(base64, "base64"));
      console.log(`${frame.name}.png (t = ${frame.time} s)`);
    }
  } finally {
    await renderer.close();
  }

  console.log(`\n${GOLDEN_FRAMES.length} références dans ${OUT_DIR}`);
  return 0;
}

if (import.meta.main) {
  process.exit(await main());
}
