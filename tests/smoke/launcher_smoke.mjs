#!/usr/bin/env node
/**
 * Fumée du lanceur empaqueté : fenêtre fermée et signal arrêtent le serveur.
 *
 *   bun run smoke:launcher                        # packaging/dist/nightlight
 *   bun run smoke:launcher chemin/du/dossier      # launcher et serveur côte à côte
 *
 * Deux parcours, avec un faux navigateur placé en tête du PATH :
 *
 * 1. « fenêtre fermée » : le navigateur rend la main, le lanceur doit sortir et
 *    arrêter le serveur ;
 * 2. « SIGTERM » : le navigateur reste ouvert, on envoie SIGTERM au lanceur, et
 *    le serveur doit disparaître au lieu de survivre en orphelin.
 *
 * Chaque parcours vérifie le health avant l'arrêt, puis que le port ne répond
 * plus. Un échec remonte les dernières lignes de sortie du lanceur.
 *
 * Sous macOS et Windows, le lanceur ne suit pas de processus navigateur (l'app
 * est lancée par Launch Services ou `cmd /C start`) : le test est ignoré, comme
 * le documente `launcher/src/main.rs`.
 */

import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const RACINE = resolve(import.meta.dir, "../..");
const EXTENSION = process.platform === "win32" ? ".exe" : "";
const DEFAUT = join(RACINE, "packaging", "dist", "nightlight");
const DELAI_ECOUTE = 90_000;
const DELAI_ARRET = 20_000;
const DELAI_FERMETURE = 10_000;
/** Le faux navigateur doit survivre au délai de grâce du lanceur (1,2 s). */
const NAVIGATEUR_FERME = "#!/bin/sh\nsleep 3\n";
const NAVIGATEUR_OUVERT = "#!/bin/sh\nexec sleep 600\n";

const dossier = resolve(process.argv[2] ?? DEFAUT);
const launcher = join(dossier, `nightlight-launcher${EXTENSION}`);
const serveur = join(dossier, `nightlight-server${EXTENSION}`);

if (process.platform !== "linux") {
  console.log(`Lanceur non testé ici (${process.platform}) : parcours réservé à Linux.`);
  process.exit(0);
}

if (!existsSync(launcher) || !existsSync(serveur)) {
  console.error(
    `Lanceur ou serveur absent dans ${dossier}.\n` +
      "Attendu : bun run build:server puis cargo build --release --manifest-path launcher/Cargo.toml.",
  );
  process.exit(1);
}

const travail = mkdtempSync(join(tmpdir(), "nightlight-launcher-"));
const navigateurs = join(travail, "browsers");
const config = join(travail, "config");
mkdirSync(navigateurs, { recursive: true });
mkdirSync(config, { recursive: true });

function fauxNavigateur(source) {
  // Le lanceur essaie Chrome puis Chromium : tous les noms pointent vers le
  // même script, sinon un vrai navigateur du runner prendrait la main.
  for (const nom of ["google-chrome", "chromium", "chromium-browser", "firefox"]) {
    const chemin = join(navigateurs, nom);
    writeFileSync(chemin, source);
    chmodSync(chemin, 0o755);
  }
}

function get(url, delai = 5_000) {
  return new Promise((resoudre, rejeter) => {
    const requete = request(url, { method: "GET" }, (reponse) => {
      const morceaux = [];
      reponse.on("data", (morceau) => morceaux.push(morceau));
      reponse.on("end", () =>
        resoudre({ statut: reponse.statusCode ?? 0, corps: Buffer.concat(morceaux).toString("utf8") }),
      );
    });
    requete.on("error", rejeter);
    requete.setTimeout(delai, () => requete.destroy(new Error("délai dépassé")));
    requete.end();
  });
}

function portFerme(port) {
  return new Promise((resoudre) => {
    const socket = connect(port, "127.0.0.1");
    socket.setTimeout(1000);
    socket.on("connect", () => {
      socket.destroy();
      resoudre(false);
    });
    socket.on("error", () => resoudre(true));
    socket.on("timeout", () => {
      socket.destroy();
      resoudre(true);
    });
  });
}

async function attendre(predicat, delai, quoi) {
  const fin = Date.now() + delai;
  while (Date.now() < fin) {
    if (await predicat()) return;
    await new Promise((suite) => setTimeout(suite, 250));
  }
  throw new Error(`délai dépassé : ${quoi}`);
}

async function attendreFermeture(port) {
  return attendre(() => portFerme(port), DELAI_FERMETURE, `le port ${port} se libère`);
}

function demarrer() {
  const lignes = [];
  const enfant = spawn(launcher, [], {
    env: {
      ...process.env,
      CONFIG_DIR: config,
      PATH: `${navigateurs}:${process.env.PATH ?? ""}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const garder = (morceau) => {
    for (const ligne of morceau.toString("utf8").split("\n")) {
      if (ligne.trim() !== "") lignes.push(ligne);
    }
    while (lignes.length > 60) lignes.shift();
  };
  enfant.stdout.on("data", garder);
  enfant.stderr.on("data", garder);

  const port = new Promise((resoudre, rejeter) => {
    const fin = Date.now() + DELAI_ECOUTE;
    const minuterie = setInterval(() => {
      const trouvé = lignes.map((ligne) => /écoute sur http:\/\/127\.0\.0\.1:(\d+)\//.exec(ligne)).find(Boolean);
      if (trouvé) {
        clearInterval(minuterie);
        resoudre(Number(trouvé[1]));
      } else if (Date.now() > fin) {
        clearInterval(minuterie);
        rejeter(new Error("le serveur n'a pas annoncé son port"));
      }
    }, 200);
  });

  const sortie = new Promise((resoudre) => {
    enfant.on("exit", (code, signal) => resoudre({ code, signal }));
  });
  return { enfant, port, sortie, lignes };
}

function verifierHealth(corps) {
  const health = JSON.parse(corps);
  if (health.ok !== true) throw new Error(`health inattendu : ${corps}`);
}

async function scenarioFenetreFermee() {
  fauxNavigateur(NAVIGATEUR_FERME);
  const { enfant, port, sortie, lignes } = demarrer();
  const numero = await port;
  const health = await get(`http://127.0.0.1:${numero}/api/health`);
  verifierHealth(health.corps);

  const arret = await Promise.race([
    sortie,
    new Promise((_, rejeter) =>
      setTimeout(() => rejeter(new Error("le lanceur ne s'arrête pas après la fenêtre")), DELAI_ARRET),
    ),
  ]).catch((error) => {
    enfant.kill("SIGKILL");
    throw new Error(`${error.message}\n${lignes.slice(-12).join("\n")}`);
  });
  if (arret.code !== 0) throw new Error(`le lanceur sort en ${arret.code}\n${lignes.slice(-12).join("\n")}`);

  await attendreFermeture(numero);
  console.log(`ok  fenêtre fermée : serveur arrêté (port ${numero})`);
}

async function scenarioSignal() {
  fauxNavigateur(NAVIGATEUR_OUVERT);
  const { enfant, port, sortie, lignes } = demarrer();
  const numero = await port;
  const health = await get(`http://127.0.0.1:${numero}/api/health`);
  verifierHealth(health.corps);

  enfant.kill("SIGTERM");
  const arret = await Promise.race([
    sortie,
    new Promise((_, rejeter) =>
      setTimeout(() => rejeter(new Error("le lanceur ne s'arrête pas sur SIGTERM")), DELAI_ARRET),
    ),
  ]).catch((error) => {
    enfant.kill("SIGKILL");
    throw new Error(`${error.message}\n${lignes.slice(-12).join("\n")}`);
  });
  if (arret.code !== 0) throw new Error(`le lanceur sort en ${arret.code}\n${lignes.slice(-12).join("\n")}`);

  // Le vrai contrôle : le serveur n'est plus joignable, il n'est pas orphelin.
  await attendreFermeture(numero);
  console.log(`ok  SIGTERM : serveur arrêté, pas d'orphelin (port ${numero})`);
}

try {
  await scenarioFenetreFermee();
  await scenarioSignal();
  console.log("\nLanceur : fumée verte.");
} catch (error) {
  console.error(`\n[FAIL] ${error.message}`);
  process.exitCode = 1;
} finally {
  rmSync(travail, { recursive: true, force: true });
}
