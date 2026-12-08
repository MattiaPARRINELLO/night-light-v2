#!/usr/bin/env node
/**
 * Régression : QR de la télécommande et jeton de session.
 *
 *   bun tests/e2e/remote_check.mjs
 *
 * Le test ouvre le dashboard et l'écran de show servis par le build, vérifie
 * que le QR n'apparaît que si une adresse LAN joignable existe, que la
 * télécommande lit le jeton du fragment puis nettoie l'URL, et que le jeton
 * n'apparaît ni dans les diagnostics ni dans le texte des pages.
 */

import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { spawnApi, stopApi } from "./api_process.mjs";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const API_PORT = 8822;
const API = `http://127.0.0.1:${API_PORT}`;

const { loadChromium } = await import("./playwright.mjs");
const chromium = await loadChromium();

const failures = [];
const workspace = mkdtempSync(join(tmpdir(), "night-light-remote-"));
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

async function pageErrors(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    // Le bac à sable n'a pas de capture audio, et le navigateur signale chaque
    // reconnexion WebSocket comme une erreur : ces bruits ne disent rien de la
    // télécommande. La connexion réelle est vérifiée plus bas.
    if (text.includes("flux SSE de capture interrompu")) return;
    if (text.includes("Failed to load resource")) return;
    if (text.includes("WebSocket connection to") && text.includes("failed")) return;
    errors.push(`console : ${text.slice(0, 240)}`);
  });
  page.on("response", (response) => {
    // La bibliothèque locale n'est pas configurée dans ce bac à sable : ce 400
    // est sans rapport avec la télécommande et déjà couvert ailleurs.
    if (response.status() >= 400 && !response.url().includes("/api/library")) {
      errors.push(`HTTP ${response.status()} ${response.url()}`);
    }
  });
  return errors;
}

let browser = null;

try {
  await waitForApi(`${API}/api/health`);
  for (const page of ["dashboard.html", "remote.html", "index.html"]) {
    if (!existsSync(join(root, "dist", page))) {
      throw new Error(`dist/${page} absent : lance \`bun run build\` d'abord.`);
    }
  }

  const ticketResponse = await fetch(`${API}/api/remote/ticket?port=${API_PORT}`);
  const ticket = await ticketResponse.json();
  if (ticket.ok !== true) failures.push("le ticket loopback n'est pas servi");
  const token = typeof ticket.token === "string" ? ticket.token : "";
  if (token === "") failures.push("le ticket ne contient aucun jeton");
  if (token !== "" && ticket.url !== null && !ticket.url.includes(`#t=${token}`)) {
    failures.push("le jeton n'est pas dans le fragment de l'URL");
  }
  if (ticket.url !== null && /localhost|127\.0\.0\.1/.test(ticket.url)) {
    failures.push(`le QR pointe vers la boucle locale : ${ticket.url}`);
  }

  // Le jeton ne doit jamais apparaître dans les diagnostics.
  for (const [path, label] of [
    ["/api/health", "santé"],
    ["/api/diagnostic", "diagnostic"],
  ]) {
    const text = await (await fetch(`${API}${path}`)).text();
    if (token !== "" && text.includes(token)) {
      failures.push(`le jeton apparaît dans ${label}`);
    }
  }

  browser = await chromium.launch();
  const context = await browser.newContext();
  const dashboard = await context.newPage();
  const dashboardErrors = await pageErrors(dashboard);
  await dashboard.goto(`${API}/dashboard`, { waitUntil: "domcontentloaded" });

  const panelHidden = await dashboard.evaluate(
    () => document.getElementById("remote-panel")?.hidden ?? null,
  );
  if (ticket.available === true) {
    await dashboard.waitForSelector("#remote-panel:not([hidden])", {
      state: "attached",
      timeout: 15000,
    });
    const qr = await dashboard.evaluate(() => {
      const image = document.getElementById("remote-qr");
      return {
        src: image instanceof HTMLImageElement ? image.currentSrc : "",
        loaded: image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
        text: document.getElementById("remote-url")?.textContent ?? "",
      };
    });
    if (!qr.src.includes("/api/remote/qr.svg")) failures.push("le QR du dashboard n'est pas chargé");
    if (!qr.loaded) failures.push("l'image QR du dashboard est vide");
    if (token !== "" && qr.text.includes(token)) {
      failures.push("le jeton apparaît en clair sous le QR du dashboard");
    }
  } else if (panelHidden !== true) {
    failures.push("le QR du dashboard s'affiche sans adresse LAN");
  }

  const show = await context.newPage();
  const showErrors = await pageErrors(show);
  await show.goto(`${API}/`, { waitUntil: "domcontentloaded" });
  const showHidden = await show.evaluate(
    () => document.getElementById("show-remote-link")?.hidden ?? null,
  );
  if (ticket.available === true) {
    await show.waitForSelector("#show-remote-link:not([hidden])", {
      state: "attached",
      timeout: 15000,
    });
  } else if (showHidden !== true) {
    failures.push("le QR de l'écran de show s'affiche sans adresse LAN");
  }

  // La télécommande lit le jeton du fragment et nettoie l'URL.
  const remote = await context.newPage();
  const remoteErrors = await pageErrors(remote);
  await remote.goto(`${API}/remote#t=${encodeURIComponent(token)}`, {
    waitUntil: "domcontentloaded",
  });
  await remote.waitForFunction(
    () => sessionStorage.getItem("night-light-remote-token") !== null,
    { timeout: 15000 },
  );
  // Preuve fonctionnelle : le show ouvert en parallèle publie son état, la
  // télécommande authentifiée le reçoit et passe « connecté ».
  await remote.waitForFunction(
    () => document.getElementById("rm-status")?.textContent === "connecté",
    { timeout: 20000 },
  );
  const remoteState = await remote.evaluate(() => ({
    hash: location.hash,
    stored: sessionStorage.getItem("night-light-remote-token"),
    text: document.body.textContent ?? "",
  }));
  if (remoteState.hash !== "") failures.push("le fragment du jeton reste dans l'URL");
  if (remoteState.stored !== token) failures.push("le jeton n'est pas conservé pour la session");
  if (token !== "" && remoteState.text.includes(token)) {
    failures.push("le jeton apparaît dans le texte de la télécommande");
  }

  for (const error of [...dashboardErrors, ...showErrors, ...remoteErrors]) {
    failures.push(error);
  }
  console.log(
    `télécommande : ticket ${ticket.available === true ? "LAN" : "absent"} · ` +
      `QR dashboard ${panelHidden === true ? "masqué" : "affiché"} · jeton ${token.length} caractères`,
  );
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
console.log("\nTélécommande : tout est vert.");
