#!/usr/bin/env node
/**
 * Installe les services systemd utilisateur de soirée :
 *   - nightlight-api.service : API FastAPI sur 127.0.0.1:8787, redémarrage auto
 *   - nightlight-web.service : build + Vite preview sur 0.0.0.0:5173, redémarrage auto
 *
 * Usage : bun run services:install
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const userDir = join(homedir(), ".config", "systemd", "user");
mkdirSync(userDir, { recursive: true });

function which(name, fallback) {
  const result = spawnSync("which", [name], { encoding: "utf8" });
  const path = (result.stdout ?? "").trim();
  return path !== "" ? path : fallback;
}

const bun = which("bun", process.execPath);
const portless = which("portless", "/usr/bin/portless");
const uvicorn = existsSync(join(root, ".venv/bin/uvicorn"))
  ? join(root, ".venv/bin/uvicorn")
  : null;
const apiCommand = uvicorn
  ? `"${uvicorn}" server.main:app --host 127.0.0.1 --port 8787`
  : `"${which("uv", "uv")}" run uvicorn server.main:app --host 127.0.0.1 --port 8787`;
const webCommand = `"${bun}" x vite preview --host 0.0.0.0 --port 5173 --strictPort`;

const apiUnit = `[Unit]
Description=Night Light API (soirée)
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=120
StartLimitBurst=5

[Service]
Type=simple
WorkingDirectory=${root}
EnvironmentFile=-${root}/.env
ExecStartPre="${bun}" run build
ExecStart=${apiCommand}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;

const webUnit = `[Unit]
Description=Night Light interface (soirée)
After=network-online.target nightlight-api.service
Wants=network-online.target nightlight-api.service
StartLimitIntervalSec=120
StartLimitBurst=5

[Service]
Type=simple
WorkingDirectory=${root}
Environment=API_URL=http://127.0.0.1:8787
ExecStartPost=-${portless} alias nightlight 5173
ExecStart=${webCommand}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;

writeFileSync(join(userDir, "nightlight-api.service"), apiUnit);
writeFileSync(join(userDir, "nightlight-web.service"), webUnit);

for (const args of [
  ["--user", "daemon-reload"],
  ["--user", "enable", "--now", "nightlight-api.service", "nightlight-web.service"],
  ["--user", "restart", "nightlight-api.service", "nightlight-web.service"],
]) {
  const result = spawnSync("systemctl", args, { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
console.log("[services] nightlight-api et nightlight-web actifs (redémarrage automatique).");
