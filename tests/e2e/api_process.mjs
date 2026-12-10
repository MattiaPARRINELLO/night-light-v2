/**
 * Démarrage de l'API d'analyse pour les vérifications navigateur.
 *
 * On préfère l'exécutable du venv du projet (version verrouillée, démarrage
 * immédiat), avec repli sur `uv run uvicorn` quand il n'existe pas encore : une
 * machine fraîchement clonée ne doit pas échouer sur un chemin absent.
 */

import { spawn, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";

import { venvExecutable } from "../../scripts/python.mjs";

const HOST = "127.0.0.1";

export function spawnApi(root, port, env = {}) {
  const local = venvExecutable(root, "uvicorn");
  // Les vérifications écrivent maintenant un setup DMX persistant : sans
  // dossier de données isolé, elles saliraient le `~/.local/share` de la
  // personne qui les lance. Le workspace du test sert de racine.
  const workspace = env.SESSION_DIR ? dirname(env.SESSION_DIR) : null;
  const isolation = workspace
    ? {
        DATA_DIR: join(workspace, "night-light-data"),
        CONFIG_DIR: join(workspace, "night-light-config"),
      }
    : {};
  // Bun charge automatiquement le `.env` du dépôt : sans ce retrait, les
  // vérifications héritaient de l'ARL Deezer réel et téléchargeaient pendant
  // les tests. Un test explicite peut toujours passer ces variables.
  const inherited = { ...process.env };
  delete inherited.DEEZER_ARL;
  delete inherited.GROQ_API_KEY;
  const useLocal = local !== null;
  const debug = Boolean(process.env.CHECK_DEBUG);
  const child = spawn(
    useLocal ? local : "uv",
    [
      ...(useLocal ? [] : ["run", "uvicorn"]),
      "server.main:app",
      "--host",
      HOST,
      "--port",
      String(port),
    ],
    {
      cwd: root,
      stdio: debug ? "inherit" : ["ignore", "pipe", "pipe"],
      // Les vérifications existantes démarrent directement sur le show : sans
      // ce réglage, le premier lancement les redirigerait vers /bienvenue.
      env: {
        ...inherited,
        PORT: String(port),
        PYTHONUNBUFFERED: "1",
        ONBOARDING_COMPLETED: "1",
        ...isolation,
        ...env,
      },
      detached: true,
    },
  );

  // Garde les dernières lignes de l'API quand elle refuse de démarrer : sans
  // ça, un échec en intégration ne dit rien d'autre que « health injoignable ».
  const tail = [];
  const collect = (chunk) => {
    for (const line of chunk.toString().split("\n")) {
      if (line.trim() !== "") tail.push(line);
    }
    if (tail.length > 40) tail.splice(0, tail.length - 40);
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  child.output = () => tail.join("\n");

  return child;
}

/**
 * Arrête l'API et ses enfants : groupe de processus sous Unix, `taskkill /T`
 * sous Windows. Remplace `pkill`, absent de macOS moderne et de Windows.
 */
export function stopApi(child) {
  if (child === null || child === undefined) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
    });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // Déjà terminé.
    }
  }
}
