#!/usr/bin/env node
/** Lance toute la suite de vérifications : types, tests front, tests serveur. */

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { venvExecutable, venvPython } from "./python.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const python = venvPython(root);
const pytest = venvExecutable(root, "pytest");
const serverTests =
  python !== null
    ? { command: python, args: ["-m", "pytest", "tests", "-q"] }
    : pytest !== null
      ? { command: pytest, args: ["tests", "-q"] }
      : { command: "uv", args: ["run", "pytest", "tests", "-q"] };

const steps = [
  { name: "types (tsc)", command: "bunx", args: ["tsc", "--noEmit"] },
  { name: "tests front", command: "bun", args: ["test", "tests"] },
  { name: "tests serveur", ...serverTests },
];

let failures = 0;
const shell = process.platform === "win32";
for (const step of steps) {
  process.stdout.write(`\n=== ${step.name} ===\n`);
  const result = spawnSync(step.command, step.args, {
    cwd: root,
    stdio: "inherit",
    shell,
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
