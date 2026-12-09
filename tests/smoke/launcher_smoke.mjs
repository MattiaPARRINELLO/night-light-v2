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
 *    le serveur comme le navigateur lancé doivent disparaître, sans orphelin.
 *
 * Chaque parcours vérifie le health avant l'arrêt, puis que le port ne répond
 * plus. Toute erreur coupe les processus lancés ici avant de remonter.
 *
 * Sous macOS et Windows, le lanceur ne suit pas de processus navigateur (l'app
 * est lancée par Launch Services ou `cmd /C start`) : le test est ignoré, comme
 * le documente `launcher/src/main.rs`.
 */

import { spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const RACINE = resolve(import.meta.dir, "../..");
const EXTENSION = process.platform === "win32" ? ".exe" : "";
const DEFAUT = join(RACINE, "packaging", "dist", "nightlight");
const DELAI_ECOUTE = 90_000;
const DELAI_HEALTH = 60_000;
const DELAI_ARRET = 20_000;
const DELAI_FERMETURE = 10_000;
/** Le faux navigateur doit survivre au délai de grâce du lanceur (1,2 s). */
// Seule la fenêtre kiosque (le show) est suivie : le script note son PID pour
// ce cas et sort aussitôt pour la seconde fenêtre (tableau de bord).
const NAVIGATEUR_FERME = `#!/bin/sh
case " $* " in
  *" --kiosk "*) sleep 3 ;;
  *) echo $$ > "$NIGHTLIGHT_TEST_DASHBOARD"; exec sleep 600 ;;
esac
`;
const NAVIGATEUR_OUVERT = `#!/bin/sh
case " $* " in
  *" --kiosk "*) echo $$ > "$NIGHTLIGHT_TEST_PIDFILE"; exec sleep 600 ;;
  *) echo $$ > "$NIGHTLIGHT_TEST_DASHBOARD"; exec sleep 600 ;;
esac
`;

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
const pidfile = join(travail, "browser.pid");
const pidServeur = join(travail, "server.pid");
const healthTouche = join(travail, "health.hit");
const tableauDeBord = join(travail, "dashboard.opened");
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

function vivant(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function attendre(predicat, delai, quoi) {
  const fin = Date.now() + delai;
  while (Date.now() < fin) {
    if (await predicat()) return;
    await new Promise((suite) => setTimeout(suite, 250));
  }
  throw new Error(`délai dépassé : ${quoi}`);
}

function demarrer(lanceur = launcher) {
  const lignes = [];
  const enfant = spawn(lanceur, [], {
    env: {
      ...process.env,
      // Tout isoler : réglages, sessions, cache et données de la machine.
      CONFIG_DIR: config,
      SESSION_DIR: join(travail, "night-light-sessions"),
      CACHE_DIR: join(travail, "cache"),
      DATA_DIR: join(travail, "data"),
      NIGHTLIGHT_TEST_PIDFILE: pidfile,
      NIGHTLIGHT_TEST_SERVER_PID: pidServeur,
      NIGHTLIGHT_TEST_HEALTH_HIT: healthTouche,
      NIGHTLIGHT_TEST_DASHBOARD: tableauDeBord,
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

  let minuterie = null;
  let regler = null;
  const port = new Promise((resoudre, rejeter) => {
    regler = (valeur) => {
      if (minuterie !== null) clearInterval(minuterie);
      minuterie = null;
      resoudre(valeur);
    };
    const fin = Date.now() + DELAI_ECOUTE;
    minuterie = setInterval(() => {
      const trouvé = lignes.map((ligne) => /écoute sur http:\/\/127\.0\.0\.1:(\d+)\//.exec(ligne)).find(Boolean);
      if (trouvé) {
        regler(Number(trouvé[1]));
      } else if (Date.now() > fin) {
        clearInterval(minuterie);
        minuterie = null;
        rejeter(new Error("le serveur n'a pas annoncé son port"));
      }
    }, 200);
  });

  // Un parcours peut arrêter le lanceur avant que le serveur n'annonce son port :
  // l'attente est marquée comme traitée pour ne pas faire échouer le processus.
  port.catch(() => {});

  const sortie = new Promise((resoudre) => {
    enfant.on("exit", (code, signal) => {
      // Plus rien à attendre : la minuterie s'arrête et l'attente se règle sur
      // « aucun port », sinon elle garderait le processus en vie 90 secondes.
      regler(null);
      resoudre({ code, signal });
    });
  });
  return { enfant, port, sortie, lignes };
}

/** Le port est annoncé avant le démarrage applicatif : on interroge jusqu'au ok. */
async function attendreHealth(port) {
  let dernier = "";
  await attendre(
    async () => {
      try {
        const reponse = await get(`http://127.0.0.1:${port}/api/health`);
        if (reponse.statut !== 200) return false;
        dernier = reponse.corps;
        // Un 200 peut annoncer un serveur dégradé (`ok: false`, ffmpeg absent) :
        // seul `ok: true` prouve que Night Light est réellement prêt.
        return JSON.parse(reponse.corps).ok === true;
      } catch {
        return false;
      }
    },
    DELAI_HEALTH,
    "le health du serveur",
  );
  return dernier;
}

async function arreter(enfant, sortie, lignes, delai) {
  return Promise.race([
    sortie,
    new Promise((_, rejeter) => setTimeout(() => rejeter(new Error("le lanceur ne s'arrête pas")), delai)),
  ]).catch((error) => {
    enfant.kill("SIGKILL");
    throw new Error(`${error.message}\n${lignes.slice(-12).join("\n")}`);
  });
}

/**
 * Le serveur doit avoir eu le temps de sortir proprement : son verrou
 * d'instance est libéré, donc le prochain lancement ne trouve pas de verrou
 * périmé à reprendre.
 */
async function verifierTableauDeBordArrete() {
  if (!existsSync(tableauDeBord)) return;
  const pid = Number(readFileSync(tableauDeBord, "utf8").trim());
  if (!Number.isFinite(pid) || pid <= 0) return;
  await attendre(() => !vivant(pid), DELAI_FERMETURE, `le tableau de bord ${pid} s'arrête`);
}

async function verifierVerrouLibere() {
  const verrou = join(config, "instance.lock");
  await attendre(() => !existsSync(verrou), DELAI_FERMETURE, "le verrou d'instance est libéré");
}

/** Arrête le faux navigateur même quand le lanceur a échoué à le faire. */
function tuerFauxNavigateur() {
  if (!existsSync(pidfile)) return;
  const pid = Number(readFileSync(pidfile, "utf8").trim());
  if (Number.isFinite(pid) && vivant(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // déjà parti
    }
  }
  rmSync(pidfile, { force: true });
}

async function scenarioFenetreFermee() {
  fauxNavigateur(NAVIGATEUR_FERME);
  rmSync(pidfile, { force: true });
  rmSync(tableauDeBord, { force: true });
  const { enfant, port, sortie, lignes } = demarrer();
  try {
    const numero = await port;
    await attendreHealth(numero);

    const arret = await arreter(enfant, sortie, lignes, DELAI_ARRET);
    if (arret.code !== 0) throw new Error(`le lanceur sort en ${arret.code}\n${lignes.slice(-12).join("\n")}`);

    await attendre(() => portFerme(numero), DELAI_FERMETURE, `le port ${numero} se libère`);
    await verifierVerrouLibere();
    await verifierTableauDeBordArrete();
    console.log(`ok  fenêtre fermée : serveur et tableau de bord arrêtés (port ${numero})`);
  } finally {
    enfant.kill("SIGKILL");
    tuerFauxNavigateur();
    await sortie;
  }
}

async function scenarioSignal() {
  fauxNavigateur(NAVIGATEUR_OUVERT);
  rmSync(pidfile, { force: true });
  rmSync(tableauDeBord, { force: true });
  const { enfant, port, sortie, lignes } = demarrer();
  try {
    const numero = await port;
    await attendreHealth(numero);
    await attendre(() => existsSync(pidfile), 10_000, "le faux navigateur démarre");
    await attendre(() => existsSync(tableauDeBord), 10_000, "le tableau de bord s'ouvre");
    const navigateur = Number(readFileSync(pidfile, "utf8").trim());

    enfant.kill("SIGTERM");
    const arret = await arreter(enfant, sortie, lignes, DELAI_ARRET);
    if (arret.code !== 0) throw new Error(`le lanceur sort en ${arret.code}\n${lignes.slice(-12).join("\n")}`);

    // Les deux vrais contrôles : le serveur n'est plus joignable, et le
    // navigateur lancé par le lanceur a bien été arrêté avec lui.
    await attendre(() => portFerme(numero), DELAI_FERMETURE, `le port ${numero} se libère`);
    await attendre(() => !vivant(navigateur), DELAI_FERMETURE, `le navigateur ${navigateur} s'arrête`);
    await verifierVerrouLibere();
    await verifierTableauDeBordArrete();
    console.log(`ok  SIGTERM : serveur, fenêtres et verrou arrêtés, pas d'orphelin (port ${numero})`);
  } finally {
    enfant.kill("SIGKILL");
    tuerFauxNavigateur();
    await sortie;
  }
}

/**
 * Signal pendant l'attente du health, de façon déterministe.
 *
 * Avec le vrai serveur, le health peut devenir prêt entre l'annonce du port et
 * le signal : le parcours ne prouverait pas que le signal tombe pendant
 * l'attente. Le lanceur est donc copié dans un dossier avec un faux serveur qui
 * annonce son port et ne répond jamais au health. Le signal tombe alors
 * forcément dans `wait_for_health`.
 */
async function scenarioSignalAuDemarrage() {
  const dossier = join(travail, "stub");
  mkdirSync(dossier, { recursive: true });
  const lanceur = join(dossier, basename(launcher));
  copyFileSync(launcher, lanceur);
  chmodSync(lanceur, 0o755);
  // Le faux serveur écoute vraiment : il annonce le port, note la première
  // connexion reçue (donc le lanceur sonde le health) et ne répond jamais.
  const corps = join(dossier, "stub-server.mjs");
  writeFileSync(
    corps,
    `import { createServer } from "node:net";
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const port = Number(args[args.indexOf("--port") + 1]);
writeFileSync(process.env.NIGHTLIGHT_TEST_SERVER_PID, String(process.pid));

const server = createServer((socket) => {
  // Une connexion prouve que le lanceur interroge /api/health.
  writeFileSync(process.env.NIGHTLIGHT_TEST_HEALTH_HIT, "1");
  socket.pause();
});

server.listen(port, "127.0.0.1", () => {
  console.log(\`Night Light écoute sur http://127.0.0.1:\${port}/\`);
});
`,
  );
  const stub = join(dossier, "nightlight-server");
  writeFileSync(stub, `#!/bin/sh\nexec bun "${corps}" "$@"\n`);
  chmodSync(stub, 0o755);

  // Le faux navigateur écrit son PID : s'il apparaît, une fenêtre a été ouverte.
  fauxNavigateur(NAVIGATEUR_OUVERT);
  rmSync(pidfile, { force: true });
  rmSync(pidServeur, { force: true });
  rmSync(tableauDeBord, { force: true });
  rmSync(healthTouche, { force: true });
  const { enfant, port, sortie, lignes } = demarrer(lanceur);
  try {
    const numero = await port;
    // Le lanceur a réellement sonde /api/health : il est dans wait_for_health.
    await attendre(() => existsSync(healthTouche), 10_000, "le lanceur interroge le health");
    enfant.kill("SIGTERM");

    const arret = await arreter(enfant, sortie, lignes, DELAI_ARRET);
    if (arret.code !== 0) throw new Error(`le lanceur sort en ${arret.code}\n${lignes.slice(-12).join("\n")}`);
    // Le signal tombe pendant le health : aucune fenêtre ne doit s'ouvrir, même
    // si elle était destinée à être refermée aussitôt.
    if (existsSync(pidfile)) {
      throw new Error("le lanceur a ouvert une fenêtre malgré le signal");
    }
    if (existsSync(tableauDeBord)) {
      throw new Error("le lanceur a ouvert le tableau de bord malgré le signal");
    }
    if (existsSync(pidServeur)) {
      const serveur = Number(readFileSync(pidServeur, "utf8").trim());
      await attendre(() => !vivant(serveur), DELAI_FERMETURE, `le faux serveur ${serveur} s'arrête`);
    }
    if (numero !== null) {
      await attendre(() => portFerme(numero), DELAI_FERMETURE, `le port ${numero} se libère`);
    }
    console.log("ok  SIGTERM pendant le health : arrêt immédiat, sans fenêtre ni serveur");
  } finally {
    enfant.kill("SIGKILL");
    tuerFauxNavigateur();
    await sortie;
  }
}

try {
  await scenarioFenetreFermee();
  await scenarioSignal();
  await scenarioSignalAuDemarrage();
  console.log("\nLanceur : fumée verte.");
} catch (error) {
  console.error(`\n[FAIL] ${error.message}`);
  process.exitCode = 1;
} finally {
  rmSync(travail, { recursive: true, force: true });
}
