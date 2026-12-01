#!/usr/bin/env node
/**
 * Enchaîne toutes les vérifications, dans l'ordre, et s'arrête au premier échec.
 *
 *   bun run check
 *
 * Contrairement à `bun run test` (qui exécute toutes les étapes et agrège les
 * échecs), ce script sort immédiatement en cas de problème : c'est le point
 * d'entrée à utiliser avant un commit ou en intégration continue. Aucun shell
 * externe n'est requis, donc il fonctionne aussi sous Windows.
 */

import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const steps = [
  { name: "dépendances (bun install)", command: "bun", args: ["install"] },
  { name: "types (tsc)", command: "bun", args: ["run", "typecheck"] },
  { name: "lint (oxlint + ruff)", command: "bun", args: ["run", "lint"] },
  { name: "tests (front + serveur)", command: "bun", args: ["run", "test"] },
];

const shell = process.platform === "win32";
for (const step of steps) {
  process.stdout.write(`\n== ${step.name} ==\n`);
  const result = spawnSync(step.command, step.args, {
    cwd: root,
    stdio: "inherit",
    shell,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.stderr.write(`\nÉchec : ${step.name}\n`);
    process.exit(result.status ?? 1);
  }
}

process.stdout.write("\nTout est vert.\n");
