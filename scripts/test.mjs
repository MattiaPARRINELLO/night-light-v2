#!/usr/bin/env node
/** Lance toute la suite de vérifications : types, tests front, tests serveur. */

import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { venvExecutable } from "./python.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pytest = venvExecutable(root, "pytest");
const serverTests =
  pytest !== null
    ? { command: pytest, args: ["tests", "-q"] }
    : { command: "uv", args: ["run", "pytest", "tests", "-q"] };

// `process.execPath` est Bun quand le script est lancé par `bun run test`.
// Éviter `shell: true` sous Windows : les chemins contenant un espace
// seraient concaténés sans échappement.
const bun = process.versions.bun ? process.execPath : "bun";

const steps = [
  { name: "types (tsc)", command: bun, args: ["x", "tsc", "--noEmit"] },
  { name: "tests front", command: bun, args: ["test", "tests"] },
  { name: "tests serveur", ...serverTests },
];

let failures = 0;
for (const step of steps) {
  process.stdout.write(`\n=== ${step.name} ===\n`);
  const result = spawnSync(step.command, step.args, {
    cwd: root,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    failures += 1;
    process.stderr.write(`\n[FAIL] ${step.name}\n`);
  }
}

if (failures > 0) {
  process.stderr.write(`\n${failures} étape(s) en échec.\n`);
  process.exit(1);
}
process.stdout.write("\nTout est vert.\n");
