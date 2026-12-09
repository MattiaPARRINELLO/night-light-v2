#!/usr/bin/env node
/**
 * Lance les goldens visuels (comparaison aux PNG de `tests/golden/`).
 *
 *   bun run golden
 *
 * Le test lui-même est ignoré par `bun test tests` : `GOLDEN=1` est posé ici,
 * de façon identique sous Linux, macOS et Windows (`NOM=valeur` ne passe pas
 * sous cmd.exe, d'où ce script).
 */

import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const bun = process.versions.bun ? process.execPath : "bun";

const result = spawnSync(bun, ["test", "tests/unit/golden-render.test.ts"], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, GOLDEN: "1" },
});

if (result.status !== 0) {
  process.stderr.write(
    "\nGoldens en échec. Si le changement est voulu : bun run golden:update\n",
  );
  process.exit(result.status ?? 1);
}
