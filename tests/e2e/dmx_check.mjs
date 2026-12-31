#!/usr/bin/env node
/**
 * Régression : page de setup et de test DMX (#150).
 *
 *   bun tests/e2e/dmx_check.mjs
 *
 * La page doit être servie depuis `dist/`, créer des appareils aux adresses
 * libres, refuser un patch invalide sans écraser la sauvegarde, exporter puis
 * réimporter le même patch, et voir bouger le moniteur quand on pousse une
 * valeur. Aucune erreur console n'est tolérée au chargement.
 */

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { spawnApi, stopApi } from "./api_process.mjs";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const API_PORT = 8819;
const API = `http://127.0.0.1:${API_PORT}`;
const STORAGE_KEY = "night-light-dmx-patch";

const { loadChromium } = await import("./playwright.mjs");
const chromium = await loadChromium();

const failures = [];
const workspace = mkdtempSync(join(tmpdir(), "night-light-dmx-"));
const api = spawnApi(root, API_PORT, {
  SESSION_DIR: join(workspace, "night-light-sessions"),
});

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
  throw new Error("api non démarrée");
}

/** Patch réellement sauvegardé, ou null avant la première écriture. */
const savedPatch = (page) =>
  page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw === null ? null : JSON.parse(raw);
  }, STORAGE_KEY);

/** Couleur d'un pixel au pied de la barre du canal demandé. */
const monitorPixel = (page, channel) =>
  page.evaluate((index) => {
    const node = document.querySelector("#universe-monitor");
    const context = node.getContext("2d");
    const x = Math.floor((index - 0.5) * (node.width / 512));
    const data = context.getImageData(x, node.height - 4, 1, 1).data;
    return { r: data[0], g: data[1], b: data[2] };
  }, channel);

let browser = null;

try {
  await waitForApi(`${API}/api/health`);
  browser = await chromium.launch();
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  page.setViewportSize({ width: 1280, height: 1000 });
  // Compte les trames DMX binaires émises par la page, pour vérifier que le
  // calibrage continue d'alimenter le serveur au-delà du délai d'extinction.
  await page.addInitScript(() => {
    const NativeWebSocket = window.WebSocket;
    window.__dmxFrames = [];
    window.WebSocket = class extends NativeWebSocket {
      send(data) {
        if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
          window.__dmxFrames.push(performance.now());
        }
        super.send(data);
      }
    };
  });

  const erreurs = [];
  page.on("pageerror", (error) => erreurs.push(`page : ${String(error).slice(0, 200)}`));
  page.on("console", (message) => {
    if (message.type() === "error") erreurs.push(`console : ${message.text().slice(0, 240)}`);
  });

  const response = await page.goto(`${API}/dmx`, { waitUntil: "domcontentloaded" });
  if (response === null || response.status() !== 200) {
    failures.push(`/dmx ne répond pas 200 (${response?.status() ?? "aucune réponse"})`);
  }
  await page.waitForSelector("#universe-monitor");
  // Le setup durable arrive du serveur avant l'initialisation : on attend le
  // repère posé en fin de démarrage, pas seulement le DOM statique.
  await page.waitForSelector('body[data-dmx-ready="true"]', { timeout: 15000 });

  // Le build remplace le script source par un asset haché : c'est la preuve que
  // la page vient bien de dist/, pas d'un serveur de développement.
  const scriptSrc = (await page.getAttribute("script[type='module']", "src")) ?? "";
  console.log(`page servie : ${scriptSrc}`);
  const assetPath = scriptSrc.startsWith("./") ? scriptSrc.slice(1) : scriptSrc;
  if (!assetPath.startsWith("/assets/")) failures.push(`page non servie depuis dist (${scriptSrc})`);

  if ((await page.textContent("#dmx-status"))?.trim() !== "déconnecté") {
    failures.push("le statut initial n'est pas « déconnecté »");
  }

  // ---- créer deux appareils : les adresses doivent être libres
  await page.selectOption("#fixture-template", "par-rgbw-4ch");
  await page.click("#fixture-add");
  await page.click("#fixture-add");
  const apresAjout = await savedPatch(page);
  const adresses = (apresAjout?.fixtures ?? []).map((fixture) =>
    fixture.channels.map((channel) => channel.address).join(","),
  );
  console.log(`adresses créées : ${adresses.join(" | ")}`);
  if (apresAjout?.fixtures?.length !== 2) {
    failures.push(`deux appareils attendus, ${apresAjout?.fixtures?.length ?? 0} trouvé(s)`);
  }
  if (adresses.join("|") !== "1,2,3,4|5,6,7,8") {
    failures.push(`adresses libres attendues 1-4 puis 5-8, obtenu ${adresses.join(" | ")}`);
  }
  if ((await page.locator("#fixture-list .fixture-row").count()) !== 2) {
    failures.push("la liste de patch n'affiche pas les deux appareils");
  }

  // ---- ajouter puis retirer un canal sur l'appareil sélectionné
  await page.click("#fixture-channel-add");
  const avecCanal = (await savedPatch(page))?.fixtures?.[1];
  const dernierCanal = avecCanal?.channels?.[avecCanal.channels.length - 1];
  console.log(`canal ajouté : ${dernierCanal?.fn} à ${dernierCanal?.address}`);
  if (avecCanal?.channels?.length !== 5 || dernierCanal?.address !== 9) {
    failures.push("l'ajout de canal n'a pas allongé la table DMX");
  }
  await page.click("#fixture-channels tr:last-child .channel-remove");
  if ((await savedPatch(page))?.fixtures?.[1]?.channels?.length !== 4) {
    failures.push("le retrait de canal n'est pas sauvegardé");
  }

  // ---- un patch invalide s'affiche mais ne remplace pas la sauvegarde
  await page.fill("#room-width", "0");
  await page.waitForSelector("#patch-errors:not([hidden])");
  const erreursTexte = (await page.textContent("#patch-errors")) ?? "";
  console.log(`erreur affichée : ${erreursTexte.trim().replace(/\s+/g, " ")}`);
  if (!erreursTexte.includes("room.width")) failures.push("l'erreur de salle n'est pas affichée");
  const apresInvalide = await savedPatch(page);
  if (apresInvalide?.room?.width !== 10) {
    failures.push("un patch invalide a écrasé la sauvegarde");
  }
  await page.fill("#room-width", "10");
  await page.waitForSelector("#patch-errors", { state: "hidden" });

  // ---- export puis import du même patch
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.click("#patch-export"),
  ]);
  const nom = download.suggestedFilename();
  const fichier = await download.path();
  const exporte = JSON.parse(readFileSync(fichier, "utf8"));
  console.log(`export : ${nom} · ${exporte.fixtures.length} appareil(s)`);
  if (nom !== "night-light-patch.json") failures.push(`nom d'export inattendu (${nom})`);

  await page.click("#fixture-list .fixture-row");
  await page.click("#fixture-delete");
  if ((await savedPatch(page))?.fixtures?.length !== 1) {
    failures.push("la suppression d'un appareil n'est pas sauvegardée");
  }

  await page.setInputFiles("#patch-import", fichier);
  await page.waitForFunction(
    (key) => {
      const raw = localStorage.getItem(key);
      if (raw === null) return false;
      return JSON.parse(raw).fixtures.length === 2;
    },
    STORAGE_KEY,
  );
  const importe = await savedPatch(page);
  if (JSON.stringify(importe) !== JSON.stringify(exporte)) {
    failures.push("exporter puis importer ne redonne pas le même patch");
  }
  if ((await page.locator("#fixture-list .fixture-row").count()) !== 2) {
    failures.push("l'import n'a pas reconstruit la liste de patch");
  }

  // ---- pousser une valeur sur un canal doit bouger le moniteur
  await page.fill("#channel-test-address", "5");
  await page.waitForTimeout(150);
  const eteint = await monitorPixel(page, 5);
  await page.$eval("#channel-test-value", (node) => {
    node.value = "200";
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.click("#channel-test-apply");
  await page.waitForTimeout(250);
  const allume = await monitorPixel(page, 5);
  console.log(`moniteur canal 5 : ${eteint.b} → ${allume.b} (bleu)`);
  if (allume.b <= eteint.b + 50) failures.push("le moniteur ne suit pas la valeur poussée");

  await page.click("#channel-test-reset");
  await page.waitForTimeout(250);
  const eteintApres = await monitorPixel(page, 5);
  if (eteintApres.b > eteint.b + 50) failures.push("le reset ne remet pas le canal à zéro");

  // ---- mode calibrage : la trame de test continue après le délai d'extinction
  await page.selectOption("#fixture-template", "wash-rgbw-11ch");
  await page.click("#fixture-add");
  await page.click("#dmx-connect");
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    window.__dmxFrames = [];
  });
  await page.click("#calibration-toggle");
  await page.waitForTimeout(2300);
  const tramesCalibrage = await page.evaluate(() => window.__dmxFrames.length);
  console.log(`trames envoyées en 2,3 s de calibrage : ${tramesCalibrage}`);
  if (tramesCalibrage < 5) {
    failures.push(
      `le calibrage n'entretient pas la trame (${tramesCalibrage} trame(s) en 2,3 s)`,
    );
  }
  const setRange = (id, value) =>
    page.evaluate(
      ({ id: targetId, value: targetValue }) => {
        const input = document.getElementById(targetId);
        input.value = String(targetValue);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      },
      { id, value },
    );
  await page.selectOption("#calibration-point", "auto-zone-centre");
  await setRange("calibration-pan", 0);
  await setRange("calibration-tilt", 128);
  await page.click("#calibration-point-record");
  await page.selectOption("#calibration-point", "auto-zone-droite");
  await setRange("calibration-pan", 255);
  await setRange("calibration-tilt", 128);
  await page.click("#calibration-point-record");
  const releves = await page.evaluate(() => {
    const patch = JSON.parse(localStorage.getItem("night-light-dmx-patch"));
    return patch.fixtures.find((fixture) => fixture.category === "wash-mobile")?.calibrationSamples ?? [];
  });
  if (releves.length !== 2) {
    failures.push(`un relevé incohérent a été refusé (${releves.length} relevé(s) conservé(s))`);
  }
  await page.click("#calibration-toggle");

  // ---- un scanner ne propose que les points de la zone au sol au calibrage
  await page.selectOption("#fixture-template", "dymano-scan-led-9ch");
  await page.click("#fixture-add");
  await page.click("#calibration-toggle");
  const pointsScanner = await page.locator("#calibration-point option").allTextContents();
  if (pointsScanner.length !== 5 || pointsScanner.some((name) => !name.startsWith("Zone"))) {
    failures.push(`points de calibrage scanner inattendus : ${pointsScanner.join(", ")}`);
  }
  await page.click("#calibration-toggle");

  // ---- panneau show : vrai rendu dans une iframe muette et masquable
  const showSrc = await page.getAttribute("#show-frame", "src");
  if (showSrc !== "/?embed=1") failures.push(`iframe du show inattendue (${showSrc})`);

  try {
    await page.waitForFunction(
      () => {
        const frame = document.querySelector("#show-frame");
        try {
          return frame?.contentDocument?.getElementById("stage") !== null;
        } catch {
          return false;
        }
      },
      null,
      { timeout: 15000 },
    );
  } catch {
    failures.push("le panneau show n'a pas chargé la page show");
  }

  const etatShow = await page.evaluate(() => {
    const frame = document.querySelector("#show-frame");
    const audio = frame?.contentDocument?.querySelector("audio");
    return {
      attenteVisible: !document.querySelector("#show-panel-status").hidden,
      volume: audio?.volume ?? null,
    };
  });
  console.log(`show intégré : volume ${etatShow.volume}`);
  if (etatShow.attenteVisible) {
    failures.push("le message d'attente reste affiché après le chargement du show");
  }
  if (etatShow.volume !== 0) failures.push(`le show intégré n'est pas muet (${etatShow.volume})`);

  await page.click("#show-panel-toggle");
  if (await page.locator("#show-panel-body").isVisible()) {
    failures.push("le bouton ne masque pas le panneau show");
  }
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("#universe-monitor");
  await page.waitForSelector('body[data-dmx-ready="true"]', { timeout: 15000 });
  if (await page.locator("#show-panel-body").isVisible()) {
    failures.push("l'état masqué du panneau ne survit pas au rechargement");
  }
  await page.click("#show-panel-toggle");
  if (!(await page.locator("#show-panel-body").isVisible())) {
    failures.push("le panneau show ne se réaffiche pas");
  }

  // ---- plein écran : la salle occupe le moniteur et la toile suit sa taille
  await page.locator("#simulator-fullscreen").scrollIntoViewIfNeeded();
  await page.click("#simulator-fullscreen");
  await page.waitForTimeout(400);
  const pleinEcran = await page.evaluate(() => {
    const canvas = document.getElementById("simulator");
    const rect = canvas?.getBoundingClientRect();
    return {
      id: document.fullscreenElement?.id ?? null,
      label: document.getElementById("simulator-fullscreen")?.textContent ?? null,
      canvas: rect === undefined ? null : { width: Math.round(rect.width), height: Math.round(rect.height) },
      backing: canvas === null ? null : { width: canvas.width, height: canvas.height },
    };
  });
  if (pleinEcran.id !== "simulator-section") {
    failures.push(`le simulateur ne passe pas en plein écran (${pleinEcran.id})`);
  }
  if (pleinEcran.label !== "Quitter") {
    failures.push(`le bouton plein écran ne bascule pas (${pleinEcran.label})`);
  }
  if (pleinEcran.canvas === null || pleinEcran.canvas.width <= 800) {
    failures.push("la toile ne s'agrandit pas en plein écran");
  }
  if (
    pleinEcran.backing === null ||
    pleinEcran.backing.width < pleinEcran.canvas.width
  ) {
    failures.push("la résolution de la toile ne suit pas sa taille affichée");
  }
  await page.evaluate(() => void document.exitFullscreen());
  await page.waitForTimeout(300);
  if ((await page.evaluate(() => document.fullscreenElement?.id ?? null)) !== null) {
    failures.push("le plein écran ne se referme pas");
  }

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
  console.error(`\nDernières lignes de l'API :\n${api.output()}`);
  process.exit(1);
}
console.log("\nSetup DMX : tout est vert.");
