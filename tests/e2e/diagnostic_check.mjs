#!/usr/bin/env node
/**
 * Régression : la page /diagnostic explique chaque contrôle et copie un rapport
 * assaini.
 *
 *   bun tests/e2e/diagnostic_check.mjs
 *
 * Le test vérifie que les lignes du diagnostic sont rendues en français, que le
 * bouton de copie remplit le presse-papiers avec le rapport texte du serveur, et
 * que ni le nom d'utilisateur courant ni le dossier personnel n'y apparaissent.
 */

import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { spawnApi, stopApi } from "./api_process.mjs";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const API_PORT = 8821;
const API = `http://127.0.0.1:${API_PORT}`;

const { loadChromium } = await import("./playwright.mjs");
const chromium = await loadChromium();

const failures = [];
const workspace = mkdtempSync(join(tmpdir(), "night-light-diag-"));
const api = spawnApi(root, API_PORT, {
  SESSION_DIR: join(workspace, "night-light-sessions"),
});

async function waitForApi(url, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Pas encore prêt.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`API injoignable : ${url}\n${api.output?.() ?? ""}`);
}

let browser = null;

try {
  await waitForApi(`${API}/api/health`);
  // Une page de diagnostic servie par le build statique, pas par le proxy Vite.
  if (!existsSync(join(root, "dist", "diagnostic.html"))) {
    throw new Error("dist/diagnostic.html absent : lance `bun run build` d'abord.");
  }
  browser = await chromium.launch();
  const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  page.setViewportSize({ width: 1280, height: 900 });

  const erreurs = [];
  page.on("pageerror", (error) => erreurs.push(String(error).slice(0, 200)));
  page.on("console", (message) => {
    if (message.type() === "error") erreurs.push(`console : ${message.text().slice(0, 240)}`);
  });

  const response = await page.goto(`${API}/diagnostic`, { waitUntil: "domcontentloaded" });
  if (response?.status() !== 200) failures.push(`/diagnostic répond ${response?.status()}`);

  await page.waitForSelector(".diag-row:not(.is-pending)", { timeout: 15000 });

  const page_ = await page.evaluate(() => ({
    titre: document.querySelector("h1")?.textContent?.trim() ?? "",
    resume: document.getElementById("diag-summary")?.textContent?.trim() ?? "",
    statut: document.getElementById("diag-status")?.textContent?.trim() ?? "",
    lignes: Array.from(document.querySelectorAll(".diag-row")).map((row) => ({
      label: row.querySelector("b")?.textContent?.trim() ?? "",
      valeur: row.querySelector(".diag-value")?.textContent?.trim() ?? "",
      action: row.querySelector(".diag-row-actions .btn")?.textContent?.trim() ?? "",
      tone: row.className,
    })),
    copieActive: !document.getElementById("btn-copy")?.disabled,
    journal: document.getElementById("panel-log")?.tagName ?? "",
  }));
  console.log(
    `diagnostic : ${page_.statut} · ${page_.lignes.length} lignes · ` +
      page_.lignes.map((ligne) => `${ligne.label}=${ligne.valeur}`).join(" / "),
  );
  if (page_.titre !== "Diagnostic") failures.push(`titre inattendu (${page_.titre})`);
  if (page_.resume === "") failures.push("le résumé du diagnostic reste vide");
  if (page_.statut === "" || page_.statut === "—") failures.push("le statut du diagnostic reste vide");
  if (page_.lignes.length < 8) failures.push(`trop peu de contrôles rendus (${page_.lignes.length})`);
  for (const ligne of page_.lignes) {
    if (ligne.label === "" || ligne.valeur === "") failures.push("une ligne de diagnostic est vide");
    if (ligne.tone.includes("is-bad") && ligne.action === "") {
      failures.push(`la ligne en échec « ${ligne.label} » n'offre aucune action`);
    }
  }
  if (!page_.copieActive) failures.push("le bouton de copie est désactivé alors que l'API répond");
  if (page_.journal !== "DETAILS") failures.push("le journal n'est pas consultable");

  // ---- le rapport copié est celui du serveur, et il est assaini
  await page.click("#btn-copy");
  await page.waitForFunction(
    () => (document.getElementById("copy-note")?.textContent ?? "").includes("copié"),
    { timeout: 5000 },
  );
  const copie = await page.evaluate(() => navigator.clipboard.readText());
  const utilisateur = userInfo().username;
  console.log(`rapport copié : ${copie.split("\n").length} lignes · ${copie.length} caractères`);
  if (!copie.startsWith("Night Light · diagnostic")) {
    failures.push("le presse-papiers ne contient pas le rapport texte du serveur");
  }
  if (utilisateur.length > 2 && copie.includes(utilisateur)) {
    failures.push(`le rapport copié contient le nom d'utilisateur « ${utilisateur} »`);
  }
  if (copie.includes("/home/")) failures.push("le rapport copié contient un chemin personnel");

  for (const erreur of erreurs) failures.push(erreur);
  await browser.close();
} catch (error) {
  failures.push(`exception : ${error instanceof Error ? error.stack : String(error)}`);
} finally {
  if (browser !== null) await browser.close().catch(() => {});
  stopApi(api);
}

if (failures.length > 0) {
  console.error("\nÉCHECS :");
  for (const failure of failures) console.error(" -", failure);
  process.exit(1);
}
console.log("\nDiagnostic : tout est vert.");
