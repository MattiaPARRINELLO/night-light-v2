#!/usr/bin/env node
/**
 * Chronomètre un job de CI et publie sa durée dans le résumé du run.
 *
 *   node scripts/ci-timing.mjs start
 *   node scripts/ci-timing.mjs end "core (ubuntu-24.04)"
 *
 * `start` écrit l'instant de départ dans `GITHUB_ENV`, `end` calcule l'écart et
 * l'ajoute à `GITHUB_STEP_SUMMARY`. Hors CI, les deux commandes ne font rien,
 * pour que le script reste sans effet en local.
 */

import { appendFileSync } from "node:fs";

const [commande, etiquette = ""] = process.argv.slice(2);
const resume = process.env.GITHUB_STEP_SUMMARY;
const environnement = process.env.GITHUB_ENV;

if (environnement === undefined && resume === undefined) {
  process.exit(0);
}

if (commande === "start") {
  if (environnement !== undefined) {
    appendFileSync(environnement, `CI_STARTED_MS=${Date.now()}\n`);
  }
} else if (commande === "end") {
  const debut = Number(process.env.CI_STARTED_MS);
  if (!Number.isFinite(debut) || debut <= 0) {
    process.exit(0);
  }
  const secondes = Math.round((Date.now() - debut) / 1000);
  const texte = `Durée du job ${etiquette} : ${secondes} s\n`;
  if (resume !== undefined) appendFileSync(resume, texte);
  process.stdout.write(texte);
} else {
  process.stderr.write("Usage : node scripts/ci-timing.mjs start|end [étiquette]\n");
  process.exit(2);
}
