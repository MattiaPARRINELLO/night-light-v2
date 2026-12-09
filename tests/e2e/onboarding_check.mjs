#!/usr/bin/env node
/**
 * Vérification du parcours de premier lancement.
 *
 *   bun run check:onboarding
 *
 * Exige un `bun run build` préalable : l'API sert `dist/`. Parcourt l'assistant
 * complet, vérifie que les réglages sont écrits dans settings.json, que le show
 * ne redirige plus ensuite et que l'assistant se relance depuis le dashboard.
 */

import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { spawnApi, stopApi } from "./api_process.mjs";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const API_PORT = 8794;
const API = `http://127.0.0.1:${API_PORT}`;

const { loadChromium } = await import("./playwright.mjs");
const chromium = await loadChromium();
const failures = [];

if (!existsSync(join(root, "dist", "bienvenue.html"))) {
  console.error("dist/bienvenue.html absent : lance `bun run build` d'abord.");
  process.exit(1);
}

const workspace = mkdtempSync(join(tmpdir(), "night-light-onboarding-"));
const configFile = join(workspace, "config", "settings.json");
const musique = join(workspace, "musique");
mkdirSync(musique, { recursive: true });
const morceau = join(musique, "Artiste - Titre.mp3");
writeFileSync(morceau, "");

const api = spawnApi(root, API_PORT, {
  CONFIG_FILE: configFile,
  DATA_DIR: join(workspace, "data"),
  SESSION_DIR: join(workspace, "night-light-sessions"),
  CACHE_DIR: join(workspace, "cache"),
  ONBOARDING_COMPLETED: "",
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
let page = null;

try {
  await waitForApi(`${API}/api/health`);
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("pageerror", (error) => pageErrors.push(String(error)));

  await page.goto(`${API}/`, { waitUntil: "domcontentloaded" });
  await page.waitForURL("**/bienvenue", { timeout: 15000 });
  console.log("premier lancement : assistant ouvert");

  // 1. Sécurité
  await page.check("#ack-safety");
  await page.click("#btn-next");

  // 2. Projecteur
  await page.waitForSelector("#show-mire");
  await page.click("#show-mire");
  await page.waitForSelector("#projector:not([hidden])");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelector("#projector")?.hidden === true);
  await page.click("#btn-next");

  // 3. Audio
  await page.click("#play-tone");
  await page.click("#btn-next");

  // 4. Dossier musique
  await page.waitForSelector("#music-path");
  await page.fill("#music-path", musique);
  await page.click("#music-check");
  await page.waitForFunction(() => {
    const node = document.querySelector("#music-result");
    return node !== null && /1 morceau/.test(node.textContent ?? "");
  });
  await page.click("#btn-next");

  // 5. Deezer (facultatif) : l'étape existe, on la passe sans cookie.
  await page.waitForSelector("#deezer-arl");
  await page.click("#btn-next");

  // 6. Mode de lecture
  await page.check('input[name="playback-mode"][value="local"]');
  await page.click("#btn-next");

  // 7. Langue
  await page.click("#btn-next");

  // 8. Résumé
  await page.click("#btn-next");
  await page.waitForURL("**/dashboard", { timeout: 15000 });
  console.log("assistant terminé : réglages enregistrés");

  const settings = await (await fetch(`${API}/api/settings`)).json();
  if (settings.values.onboardingCompleted !== true) {
    failures.push("onboardingCompleted non enregistré");
  }
  if (settings.values.musicDir !== musique) {
    failures.push(`musicDir inattendu : ${settings.values.musicDir}`);
  }
  if (settings.values.playbackMode !== "local") {
    failures.push(`playbackMode inattendu : ${settings.values.playbackMode}`);
  }

  // Le show ne redirige plus vers l'assistant.
  await page.goto(`${API}/`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(800);
  if (page.url().includes("/bienvenue")) {
    failures.push("le show redirige encore vers l'assistant");
  }

  // Relance depuis le dashboard.
  await page.goto(`${API}/dashboard`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#btn-restart-onboarding", { timeout: 10000 });
  await page.click("#btn-restart-onboarding");
  await page.waitForURL("**/bienvenue", { timeout: 15000 });
  // La relance ne doit pas effacer l'état déjà configuré.
  const afterRestart = await (await fetch(`${API}/api/settings`)).json();
  if (afterRestart.values.onboardingCompleted !== true) {
    failures.push("la relance a effacé onboardingCompleted");
  }
  console.log("relance depuis les réglages : OK");

  if (pageErrors.length > 0) {
    failures.push(`erreurs page : ${pageErrors.slice(0, 4).join(" | ")}`);
  }
} catch (error) {
  failures.push(`exception : ${error && error.stack ? error.stack : String(error)}`);
  failures.push(`journal de l'API :\n${api.output()}`);
} finally {
  if (page !== null) await page.close().catch(() => {});
  if (browser !== null) await browser.close().catch(() => {});
  stopApi(api);
}

if (failures.length > 0) {
  console.error("\nÉCHECS :");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log("\nAssistant de premier lancement : OK");
