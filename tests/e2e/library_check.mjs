#!/usr/bin/env node
/**
 * Parcours de la bibliothèque locale.
 *
 *   bun run check:library
 *
 * Exige `bun run build`. Ouvre le show et le dashboard, cherche un morceau,
 * l'ajoute à la file, le joue, puis vérifie l'historique et la purge du cache.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { spawnApi, stopApi } from "./api_process.mjs";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const API_PORT = 8795;
const API = `http://127.0.0.1:${API_PORT}`;

const { loadChromium } = await import("./playwright.mjs");
const chromium = await loadChromium();
const failures = [];

const workspace = mkdtempSync(join(tmpdir(), "night-light-library-"));
const musicDir = join(workspace, "musique");
const configFile = join(workspace, "config", "settings.json");
mkdirSync(musicDir, { recursive: true });
mkdirSync(dirname(configFile), { recursive: true });
writeFileSync(
  configFile,
  JSON.stringify({
    version: 1,
    musicDir,
    onboardingCompleted: true,
    playbackMode: "both",
  }),
  "utf-8",
);
const fixture = join(musicDir, "Test - Court.wav");
const generated = spawnSync(
  "uv",
  ["run", "python", "tests/support/make_fixture.py", fixture, "8.0"],
  { cwd: root, encoding: "utf8" },
);
if (generated.status !== 0) throw new Error("impossible de générer le morceau de test");

const api = spawnApi(root, API_PORT, {
  CONFIG_FILE: configFile,
  DATA_DIR: join(workspace, "data"),
  SESSION_DIR: join(workspace, "night-light-sessions"),
  CACHE_DIR: join(workspace, "cache"),
});

async function waitForApi(url, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).status < 500) return;
    } catch {
      // pas encore prête
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error("api non démarrée");
}

const pageErrors = [];
let browser = null;
let showPage = null;
let page = null;

try {
  await waitForApi(`${API}/api/health`);
  browser = await chromium.launch();
  showPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  showPage.on("pageerror", (error) => pageErrors.push(String(error)));
  await showPage.goto(`${API}/`, { waitUntil: "domcontentloaded" });

  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  await page.goto(`${API}/dashboard`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#library-results .library-row", { timeout: 20000 });
  console.log("bibliothèque chargée");

  const court = page.locator("#library-results .library-row", { hasText: "Court" }).first();
  await court.getByRole("button", { name: "Ajouter" }).click();
  await page.waitForFunction(
    () => document.querySelectorAll("#library-queue .library-row").length === 1,
    null,
    { timeout: 10000 },
  );
  console.log("file d'attente : ajout OK");

  await court.getByRole("button", { name: "Lire" }).click();
  await page.waitForFunction(
    () => (document.querySelector("#track-title")?.textContent ?? "").includes("Court"),
    null,
    { timeout: 90000 },
  );
  console.log("lecture locale : show lancé");

  const history = await (await fetch(`${API}/api/history`)).json();
  if (history.items?.[0]?.title !== "Court") {
    failures.push(`historique inattendu : ${JSON.stringify(history.items?.[0])}`);
  }

  const search = page.locator("#library-search");
  await search.fill("Court");
  await page.locator("#library-refresh").click();
  await page.waitForFunction(
    () => document.querySelectorAll("#library-results .library-row").length === 1,
    null,
    { timeout: 10000 },
  );
  console.log("recherche : OK");

  const aCorriger = page.locator("#library-results .library-row", { hasText: "Court" }).first();
  await aCorriger.getByRole("button", { name: "Corriger" }).click();
  const edit = page.locator("#library-edit");
  await edit.locator("#library-edit-artist").fill("Artiste corrigé");
  await edit.locator("#library-edit-save").click();
  await page.waitForFunction(
    () => (document.querySelector("#library-results")?.textContent ?? "").includes("Artiste corrigé"),
    null,
    { timeout: 10000 },
  );
  const corrige = await (
    await fetch(`${API}/api/library?q=${encodeURIComponent("artiste corrigé")}`)
  ).json();
  if (corrige.items?.[0]?.artist !== "Artiste corrigé") {
    failures.push(`métadonnées non corrigées : ${JSON.stringify(corrige.items?.[0])}`);
  }
  console.log("correction des métadonnées : OK");

  const purge = await fetch(`${API}/api/cache/purge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target: "analysis", confirm: true }),
  });
  if (!purge.ok) failures.push(`purge du cache refusée (${purge.status})`);

  if (pageErrors.length > 0) {
    failures.push(`erreurs page : ${pageErrors.slice(0, 4).join(" | ")}`);
  }
} catch (error) {
  failures.push(`exception : ${error && error.stack ? error.stack : String(error)}`);
  failures.push(`journal de l'API :\n${api.output()}`);
} finally {
  if (page !== null) await page.close().catch(() => {});
  if (showPage !== null) await showPage.close().catch(() => {});
  if (browser !== null) await browser.close().catch(() => {});
  stopApi(api);
}

if (failures.length > 0) {
  console.error("\nÉCHECS :");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log("\nBibliothèque locale : OK");
