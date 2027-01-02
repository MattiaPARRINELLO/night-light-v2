#!/usr/bin/env node
/**
 * Démarre l'API d'analyse et l'interface de développement.
 *
 *   bun run dev
 *   NIGHTLIGHT_LAN=1 bun run dev   (ou `bun run dev:lan`)
 *   NIGHTLIGHT_NO_PORTLESS=1 bun run dev
 *
 * L'API écoute sur 127.0.0.1 uniquement (jamais exposée sur le réseau). Quand
 * Portless est installé, l'interface est publiée sur https://nightlight.localhost
 * et relaie /api vers l'API ; sinon, Vite est lancé directement sur WEB_PORT.
 * En mode LAN, Vite écoute sur 0.0.0.0 et l'API reste joignable uniquement par
 * le proxy : le téléphone ne voit que l'interface.
 */

import { spawn, spawnSync } from "node:child_process";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { pythonCommand, venvExecutable, venvPython } from "./python.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const apiPort = process.env.API_PORT ?? "8787";
const webPort = process.env.WEB_PORT ?? "5173";
// Toujours un chemin explicite : une chaîne vide ferait résoudre le répertoire
// des sessions en répertoire courant, donc le projet lui-même.
const sessionDir = process.env.SESSION_DIR?.trim() || join(tmpdir(), "night-light-sessions");
/**
 * `NIGHTLIGHT_LAN=1` publie l'interface sur le réseau local pour piloter le
 * show depuis un téléphone. L'API, elle, reste sur 127.0.0.1 : c'est le proxy
 * Vite qui relaie `/api` (WebSocket de contrôle compris).
 */
const lan = process.env.NIGHTLIGHT_LAN === "1";
const windows = process.platform === "win32";

const children = [];
let shuttingDown = false;

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const { child } of children) {
    try {
      child.kill();
    } catch {
      // Déjà terminé.
    }
  }
  setTimeout(() => process.exit(0), 200);
}

function launch(name, command, args, env = {}, useShell = false) {
  const child = spawn(command, args, {
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, ...env },
    shell: useShell,
  });
  child.on("exit", (code, signal) => {
    if (!shuttingDown) {
      console.error(`[dev] ${name} s'est arrêté (code ${code ?? signal})`);
      shutdown();
    }
  });
  children.push({ name, child });
  return child;
}

/**
 * Portless est optionnel : sans lui, Vite est lancé directement. La détection
 * n'installe rien et n'attend pas plus de cinq secondes.
 */
function portlessAvailable() {
  const probe = spawnSync("npx", ["--no-install", "portless", "list"], {
    encoding: "utf8",
    stdio: "ignore",
    timeout: 5000,
    shell: windows,
  });
  return probe.status === 0;
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

// Garantit que le venv contient les dépendances de base (dont pyserial), même
// si le venv a été créé avant leur ajout. Sans ça, un venv ancien garderait
// pyserial absent et le DMX resterait déconnecté à chaque lancement.
const venvPythonPath = venvPython(root);
if (venvPythonPath !== null) {
  const probe = spawnSync(venvPythonPath, ["-c", "import serial"], {
    cwd: root,
    stdio: "ignore",
  });
  if (probe.status !== 0) {
    console.log("[dev] pyserial absent du venv : synchronisation des dépendances...");
    const sync = spawnSync("uv", ["sync"], { cwd: root, stdio: "inherit" });
    if (sync.status !== 0) {
      console.error("[dev] uv sync a échoué, le DMX restera peut-être indisponible.");
    }
  }
}

const uvicorn = venvExecutable(root, "uvicorn");
const apiCommand = uvicorn !== null ? uvicorn : "uv";
const apiArgs =
  uvicorn !== null
    ? ["server.main:app", "--host", "127.0.0.1", "--port", apiPort]
    : ["run", "uvicorn", "server.main:app", "--host", "127.0.0.1", "--port", apiPort];

launch("api", apiCommand, apiArgs, { SESSION_DIR: sessionDir, PORT: apiPort });

await new Promise((resolve) => setTimeout(resolve, 2500));

const webHost = lan ? "0.0.0.0" : "127.0.0.1";
const usePortless = process.env.NIGHTLIGHT_NO_PORTLESS !== "1" && portlessAvailable();
if (usePortless) {
  // Pas de --port : Portless fournit PORT à Vite, c'est ce qui garantit que la
  // route du proxy pointe sur le port réellement écouté.
  launch(
    "web",
    "npx",
    ["portless", "nightlight", "vite", "--host", webHost],
    { API_URL: `http://127.0.0.1:${apiPort}` },
    windows,
  );
} else {
  console.log(`[dev] Portless indisponible : Vite direct sur le port ${webPort}.`);
  launch("web", process.execPath, ["x", "vite", "--host", webHost, "--port", webPort], {
    API_URL: `http://127.0.0.1:${apiPort}`,
  });
}

/** Port réellement écouté par Vite (Portless le fournit, sinon WEB_PORT). */
function currentWebPort() {
  if (!usePortless) return webPort;
  const listed = spawnSync("npx", ["--no-install", "portless", "list"], {
    encoding: "utf8",
    shell: windows,
  });
  const line = (listed.stdout ?? "")
    .split("\n")
    .find((entry) => /https:\/\/nightlight\.localhost\s+->/.test(entry));
  const match = line?.match(/->\s*localhost:(\d+)/);
  return match?.[1] ?? null;
}

/** Affiche un QR (invité ou opérateur) dans la console, une fois l'API prête. */
async function printTicketQr(label, endpoint, attempt = 0) {
  const port = currentWebPort();
  if (port === null) {
    if (attempt < 20) setTimeout(() => void printTicketQr(label, endpoint, attempt + 1), 500);
    return;
  }
  try {
    const response = await fetch(
      `http://127.0.0.1:${apiPort}${endpoint}?port=${encodeURIComponent(port)}`,
      { headers: { accept: "application/json" } },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const ticket = await response.json();
    if (typeof ticket.url !== "string" || ticket.url === "") return;
    console.log(`\n[dev] ${label} :`);
    console.log(ticket.url);
    const python = pythonCommand(root);
    spawnSync(
      python.command,
      [
        ...python.args,
        "-c",
        "import segno, sys; segno.make(sys.argv[1], error='m').terminal(compact=True)",
        ticket.url,
      ],
      { cwd: root, stdio: ["ignore", "inherit", "inherit"] },
    );
  } catch {
    if (attempt < 20) setTimeout(() => void printTicketQr(label, endpoint, attempt + 1), 500);
  }
}

/**
 * Annonce les URL LAN, une fois que Portless a choisi son port.
 *
 * Le port appartient à Portless : on le relit dans `portless list`. La route
 * est le nom explicite passé au lancement (`nightlight`), donc `portless get`
 * (qui préfixe par le worktree) ne conviendrait pas ici.
 */
function announceLan(attempt = 0) {
  if (!usePortless) {
    announceAddresses(webPort);
    return;
  }
  const listed = spawnSync("npx", ["portless", "list"], {
    encoding: "utf8",
    shell: windows,
  });
  const line = (listed.stdout ?? "")
    .split("\n")
    .find((entry) => /https:\/\/nightlight\.localhost\s+->/.test(entry));
  const match = line?.match(/localhost:(\d+)/);
  if (match === undefined || match === null) {
    if (attempt < 6) {
      setTimeout(() => announceLan(attempt + 1), 1000);
      return;
    }
    console.log("[dev] réseau local : port Portless introuvable (`portless list`).");
    return;
  }
  announceAddresses(match[1]);
}

function announceAddresses(port) {
  const blocked = /^(br-|docker|veth|virbr)/;
  const addresses = Object.entries(networkInterfaces())
    .filter(([name]) => !blocked.test(name))
    .flatMap(([, entries]) => entries ?? [])
    .filter((entry) => entry.family === "IPv4" && !entry.internal)
    .map((entry) => entry.address);
  if (addresses.length === 0) {
    console.log("[dev] réseau local : aucune adresse IPv4 trouvée.");
    return;
  }
  for (const address of addresses) {
    console.log(`[dev] téléphone / LAN : http://${address}:${port}/effets.html`);
  }
}

if (lan) {
  setTimeout(() => announceLan(), usePortless ? 2000 : 1000);
}
// Les QR invité et opérateur s'affichent dans le terminal Bun dès que l'API répond.
setTimeout(() => {
  void printTicketQr("QR invité (à partager pour ajouter des morceaux)", "/api/remote/guest-ticket");
  void printTicketQr("QR contrôleur (opérateur, accès complet)", "/api/remote/ticket");
}, usePortless ? 2000 : 1000);

// Les deux processus tournent jusqu'à Ctrl-C : le gestionnaire de signaux
// installé plus haut déclenche shutdown(). `launch()` renvoie un enfant de
// process, pas une promesse, donc on n'attend rien d'autre ici.
await new Promise(() => {});
