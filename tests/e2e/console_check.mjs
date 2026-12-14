#!/usr/bin/env node
/**
 * Régression : console DMX manuelle (/controler-dmx).
 *
 *   bun tests/e2e/console_check.mjs
 *
 * La page doit être servie depuis `dist/`, refléter le patch (une carte et un
 * fader par appareil), suivre les curseurs dans son moniteur, prendre la main
 * au premier geste, couper la lumière au noir et tout remettre à zéro. Aucune
 * erreur console n'est tolérée au chargement.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { spawnApi, stopApi } from "./api_process.mjs";
import { createEmptyPatch, PATCH_STORAGE_KEY } from "../../src/core/dmx/patch";
import { TEMPLATES, instantiateTemplate } from "../../src/core/dmx/templates";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const API_PORT = 8821;
const API = `http://127.0.0.1:${API_PORT}`;

const { loadChromium } = await import("./playwright.mjs");
const chromium = await loadChromium();

const failures = [];
const workspace = mkdtempSync(join(tmpdir(), "night-light-console-"));
const api = spawnApi(root, API_PORT, {
  SESSION_DIR: join(workspace, "night-light-sessions"),
});

/** Patch minimal : un wash 4 canaux puis un wash mobile 9 canaux. */
function seedPatch() {
  const patch = createEmptyPatch();
  const mobile = TEMPLATES.find((template) => template.id === "wash-rgbw-9ch");
  patch.fixtures.push(instantiateTemplate(TEMPLATES[0], 1, "console-a"));
  if (mobile !== undefined) {
    patch.fixtures.push(instantiateTemplate(mobile, 17, "console-b"));
  }
  return patch;
}

async function waitForApi(url, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).status < 500) return;
    } catch {
      // pas encore prêt
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`API injoignable : ${url}`);
}

/** Pixels allumés dans le moniteur, de quoi prouver qu'il suit le fader. */
async function litPixels(page) {
  return page.$eval("#universe-monitor", (node) => {
    const context = node.getContext("2d");
    const data = context.getImageData(0, 0, node.width, node.height).data;
    let lit = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index + 2] > 60) lit += 1;
    }
    return lit;
  });
}

let browser = null;

try {
  await waitForApi(`${API}/api/health`);
  browser = await chromium.launch();
  const context = await browser.newContext();
  await context.addInitScript(
    ([key, value]) => localStorage.setItem(key, value),
    [PATCH_STORAGE_KEY, JSON.stringify(seedPatch())],
  );
  const page = await context.newPage();
  page.setViewportSize({ width: 1280, height: 1000 });

  const erreurs = [];
  page.on("pageerror", (error) => erreurs.push(`page : ${String(error).slice(0, 200)}`));
  page.on("console", (message) => {
    if (message.type() === "error") erreurs.push(`console : ${message.text().slice(0, 240)}`);
  });

  const response = await page.goto(`${API}/controler-dmx`, { waitUntil: "domcontentloaded" });
  if (response === null || response.status() !== 200) {
    failures.push(`/controler-dmx ne répond pas 200 (${response?.status() ?? "aucune réponse"})`);
  }
  await page.waitForSelector('body[data-console-ready="true"]', { timeout: 15000 });

  // Le build remplace le script source par un asset haché : la page vient bien
  // de dist/, pas d'un serveur de développement.
  const scriptSrc = (await page.getAttribute("script[type='module']", "src")) ?? "";
  console.log(`page servie : ${scriptSrc}`);
  if (!scriptSrc.startsWith("/assets/")) failures.push(`page non servie depuis dist (${scriptSrc})`);

  const cartes = await page.locator(".fixture").count();
  const faders = await page.locator(".fader").count();
  console.log(`cartes : ${cartes} · faders : ${faders}`);
  if (cartes !== 2) failures.push(`deux cartes attendues, ${cartes} trouvée(s)`);
  if (faders !== 13) failures.push(`treize faders attendus, ${faders} trouvé(s)`);

  const etendue = (await page.textContent("#extent-tag"))?.trim() ?? "";
  console.log(`étendue : ${etendue}`);
  if (etendue !== "25 canaux") failures.push(`étendue inattendue (${etendue})`);

  if ((await page.textContent("#console-status"))?.trim() !== "en veille") {
    failures.push("le statut initial n'est pas « en veille »");
  }

  // ---- un fader remplit le moniteur et prend la main
  const avant = await litPixels(page);
  await page.locator(".fader[data-fn='rouge'] input").first().evaluate((node) => {
    node.value = "200";
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForTimeout(300);
  const apres = await litPixels(page);
  console.log(`moniteur : ${avant} → ${apres} pixels allumés`);
  if (apres <= avant) failures.push("le moniteur ne suit pas le fader");

  const valeur = (await page.locator(".fader[data-fn='rouge'] output").first().textContent())?.trim();
  if (valeur !== "200") failures.push(`valeur affichée inattendue (${valeur})`);

  await page.waitForTimeout(600);
  const statusGeste = (await page.textContent("#console-status"))?.trim() ?? "";
  console.log(`statut après geste : ${statusGeste}`);
  if (statusGeste === "en veille") failures.push("un geste devrait prendre la main");

  // ---- le noir coupe tout, sans perdre les faders
  await page.click("#blackout");
  await page.waitForTimeout(300);
  if ((await page.getAttribute("#blackout", "aria-pressed")) !== "true") {
    failures.push("le bouton noir ne s'annonce pas actif");
  }
  if ((await litPixels(page)) !== 0) failures.push("le noir ne coupe pas le moniteur");

  await page.click("#blackout");
  await page.waitForTimeout(300);
  if ((await litPixels(page)) === 0) failures.push("sortir du noir ne rallume pas la console");

  // ---- tout à zéro ramène master et faders au repos
  await page.click("#reset");
  await page.waitForTimeout(200);
  const master = (await page.textContent("#master-readout"))?.trim();
  const rouge = (await page.locator(".fader[data-fn='rouge'] output").first().textContent())?.trim();
  console.log(`après reset : master ${master}, rouge ${rouge}`);
  if (master !== "100 %") failures.push(`master non remis à fond (${master})`);
  if (rouge !== "0") failures.push(`fader non remis à zéro (${rouge})`);

  if (erreurs.length > 0) failures.push(...erreurs);
} catch (error) {
  failures.push(`exception : ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await browser?.close();
  stopApi(api);
}

if (failures.length > 0) {
  for (const failure of failures) process.stderr.write(`ÉCHEC : ${failure}\n`);
  process.exit(1);
}
process.stdout.write("Console DMX : vérifications passées.\n");
