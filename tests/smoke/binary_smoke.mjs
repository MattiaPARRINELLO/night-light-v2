#!/usr/bin/env node
/**
 * Fumée du binaire empaqueté : lancement, health, page, arrêt.
 *
 *   bun run smoke:binary                                  # packaging/dist
 *   bun run smoke:binary chemin/vers/nightlight-server
 *
 * Le binaire est celui produit par `bun run build:server` (PyInstaller). Le
 * script choisit un port libre, attend la ligne « Night Light écoute sur … »,
 * interroge `/api/health` et `/`, puis arrête le processus et vérifie qu'il
 * rend la main. Un échec de démarrage remonte les dernières lignes de sortie.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ATTENTE_MS = 120_000;
const EXTENSION = process.platform === "win32" ? ".exe" : "";
const defaut = join("packaging", "dist", "nightlight", `nightlight-server${EXTENSION}`);
const binaire = resolve(process.cwd(), process.argv[2] ?? defaut);

if (!existsSync(binaire)) {
  process.stderr.write(
    `Binaire introuvable : ${binaire}\nLance d'abord bun run build:server.\n`,
  );
  process.exit(2);
}

const lignes = [];
// Données isolées : un Night Light déjà lancé sur la machine ne doit ni
// verrouiller ce binaire de test ni écrire dans les vrais dossiers.
const donnees = mkdtempSync(join(tmpdir(), "night-light-smoke-"));
const enfant = spawn(binaire, ["--no-open", "--port", "0"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    ONBOARDING_COMPLETED: "1",
    // Sortie UTF-8 y compris sur Windows : la ligne d'écoute contient un
    // accent, et une console cp1252 empêcherait de la reconnaître.
    PYTHONIOENCODING: "utf-8",
    PYTHONUTF8: "1",
    NIGHTLIGHT_OPEN_BROWSER: "0",
    CONFIG_DIR: join(donnees, "config"),
    DATA_DIR: join(donnees, "data"),
    CACHE_DIR: join(donnees, "cache"),
    SESSION_DIR: join(donnees, "night-light-sessions"),
    NIGHTLIGHT_LOCK_FILE: join(donnees, "instance.lock"),
  },
  stdio: ["ignore", "pipe", "pipe"],
});

enfant.stdout.on("data", (bloc) => collecter(bloc));
enfant.stderr.on("data", (bloc) => collecter(bloc));

function collecter(bloc) {
  for (const ligne of bloc.toString().split("\n")) {
    if (ligne.trim() !== "") lignes.push(ligne);
  }
  if (lignes.length > 80) lignes.splice(0, lignes.length - 80);
}

function get(url, delai = 20_000) {
  return new Promise((resoudre, rejeter) => {
    const requete = request(url, { method: "GET" }, (reponse) => {
      const morceaux = [];
      reponse.on("data", (morceau) => morceaux.push(morceau));
      reponse.on("end", () =>
        resoudre({
          statut: reponse.statusCode ?? 0,
          corps: Buffer.concat(morceaux).toString("utf8"),
        }),
      );
    });
    requete.on("error", rejeter);
    requete.setTimeout(delai, () => requete.destroy(new Error("délai dépassé")));
    requete.end();
  });
}

/**
 * Attend que l'API réponde vraiment : l'URL est affichée avant la fin du
 * démarrage, et la première analyse peut compiler numba plusieurs secondes.
 */
async function attendreHealth(base) {
  const limite = Date.now() + ATTENTE_MS;
  let derniere = "aucune réponse";
  while (Date.now() < limite) {
    try {
      const reponse = await get(`${base}/api/health`, 5_000);
      if (reponse.statut === 200) return reponse;
      derniere = `statut ${reponse.statut}`;
    } catch (erreur) {
      derniere = erreur.message;
    }
    if (enfant.exitCode !== null) {
      throw new Error(`le binaire s'est arrêté avec le code ${enfant.exitCode}`);
    }
    await new Promise((resoudre) => setTimeout(resoudre, 500));
  }
  throw new Error(`/api/health injoignable en ${ATTENTE_MS / 1000} s (${derniere})`);
}

function arreter() {
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(enfant.pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  enfant.kill("SIGTERM");
}

async function attendreUrl() {
  const limite = Date.now() + ATTENTE_MS;
  while (Date.now() < limite) {
    if (enfant.exitCode !== null) {
      throw new Error(`le binaire s'est arrêté avec le code ${enfant.exitCode}`);
    }
    // On ne dépend pas de l'accent : une console Windows peut encore livrer
    // le texte dans un autre encodage malgré PYTHONIOENCODING.
    const ligne = lignes.find((texte) => /Night Light .*https?:\/\//.test(texte));
    if (ligne !== undefined) {
      const trouve = ligne.match(/https?:\/\/\S+/);
      if (trouve !== null) return trouve[0].replace(/\/+$/, "");
    }
    await new Promise((resoudre) => setTimeout(resoudre, 250));
  }
  throw new Error(`aucune adresse affichée en ${ATTENTE_MS / 1000} s`);
}

try {
  const base = await attendreUrl();
  process.stdout.write(`Binaire démarré : ${base}\n`);

  const health = await attendreHealth(base);
  const corps = JSON.parse(health.corps);
  if (typeof corps.status !== "string" && typeof corps.ok !== "boolean") {
    throw new Error("/api/health ne ressemble pas à un rapport de santé");
  }

  const page = await get(`${base}/`);
  if (page.statut !== 200) throw new Error(`la page d'accueil a répondu ${page.statut}`);
  if (!/<html/i.test(page.corps)) throw new Error("la page d'accueil n'est pas du HTML");

  // Un binaire gelé qui relance son propre point d'entrée avec les arguments
  // de multiprocessing démarre quand même : seul le journal le trahit. On le
  // refuse ici, sinon la fumée passerait sur un serveur incapable d'analyser.
  const bavard = lignes.filter((ligne) => ligne.includes("unrecognized arguments"));
  if (bavard.length > 0) {
    throw new Error(`le binaire relance argparse avec des arguments internes : ${bavard[0]}`);
  }

  arreter();
  const code = await new Promise((resoudre) => {
    const delai = setTimeout(() => resoudre(null), 20_000);
    enfant.once("exit", (valeur) => {
      clearTimeout(delai);
      resoudre(valeur);
    });
  });
  if (code === null) throw new Error("le binaire ne s'est pas arrêté en 20 s");
  process.stdout.write(`Health, page et arrêt OK (code ${code}).\n`);
} catch (erreur) {
  arreter();
  process.stderr.write(`Fumée du binaire en échec : ${erreur.message}\n`);
  process.stderr.write("Dernières lignes :\n");
  for (const ligne of lignes.slice(-20)) process.stderr.write(`  ${ligne}\n`);
  process.exit(1);
}
