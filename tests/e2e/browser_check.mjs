#!/usr/bin/env node
/**
 * Vérification navigateur de bout en bout (Playwright headless).
 *
 *   bun run check:browser
 *
 * Démarre l'API d'analyse, ouvre l'interface, dépose un morceau, lance le show
 * puis vérifie que le spectacle dessine, que la lecture avance et que toutes
 * les commandes répondent. C'est le seul test qui voit ce que les tests
 * unitaires ne peuvent pas voir.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { spawnApi, stopApi } from "./api_process.mjs";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const API_PORT = 8791;
const API = `http://127.0.0.1:${API_PORT}`;

const { loadChromium } = await import("./playwright.mjs");
const chromium = await loadChromium();
const failures = [];

function buildTrack(workspace) {
  const file = join(workspace, "piste-test.wav");
  const result = spawnSync("uv", ["run", "python", "tests/support/make_fixture.py", file, "12.0"], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.status !== 0 || !existsSync(file)) throw new Error("impossible de générer la piste de test");
  return file;
}

function startApi(sessionDir) {
  return spawnApi(root, API_PORT, { SESSION_DIR: sessionDir });
}

async function waitForUrl(url, timeout = 120000) {
  const started = Date.now();
  const deadline = started + timeout;
  let last = "aucune réponse";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.status < 500) return;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(
    `${url} n'a pas démarré après ${Math.round((Date.now() - started) / 1000)} s (${last})`,
  );
}

const audioState = (page) =>
  page.evaluate(() => {
    const node = document.querySelector("audio");
    if (node === null) return { missing: true, paused: true, time: 0, duration: 0, volume: 0 };
    return {
      missing: false,
      paused: node.paused,
      time: node.currentTime,
      duration: node.duration,
      volume: node.volume,
    };
  });

const litPixels = (page) =>
  page.evaluate(() => {
    const node = document.querySelector("#stage");
    const data = node.getContext("2d").getImageData(0, 0, node.width, node.height).data;
    let lit = 0;
    let total = 0;
    let brightest = 0;
    for (let index = 0; index < data.length; index += 4 * 97) {
      total += 1;
      const sum = data[index] + data[index + 1] + data[index + 2];
      if (sum > 40) lit += 1;
      if (sum > brightest) brightest = sum;
    }
    return { lit, total, brightest, width: node.width, height: node.height };
  });

const workspace = mkdtempSync(join(tmpdir(), "night-light-check-"));
const api = startApi(join(workspace, "night-light-sessions"));
const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });

try {
  await waitForUrl(`${API}/api/health`);
  await waitForUrl(`${API}/`);
  const track = buildTrack(workspace);

  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const consoleErrors = [];
  // La capture du son du PC dépend de PipeWire/PulseAudio, absents sur une
  // machine d'intégration sans serveur audio : son échec y est attendu et ne
  // dit rien du parcours testé. On l'ignore pour ne garder que les vraies
  // erreurs, celles qui trahiraient une régression.
  const captureError = /parec\/pactl indisponible|capture en erreur/i;
  page.on("console", (message) => {
    if (message.type() === "error" && !captureError.test(message.text())) {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => consoleErrors.push(String(error)));

  await page.goto(`${API}/`, { waitUntil: "domcontentloaded" });
  // L'application hydratée n'est prête que lorsque ses gestionnaires sont
  // posés : déposer un fichier avant ne déclenche aucune analyse.
  await page.waitForSelector('body[data-app-ready="true"]', { timeout: 30000 });

  const dropTitle = await page.locator(".dropzone-title").innerText();
  if (!dropTitle.includes("Dépose ta musique ici")) failures.push(`texte de la zone inattendu : ${dropTitle}`);
  if (!(await page.locator("#dropzone").isVisible())) failures.push("zone de dépôt invisible");

  // ---- upload et analyse
  await page.setInputFiles("#file-input", track);
  await page.waitForSelector('body[data-analysis-ready="true"]', { timeout: 120000 });
  console.log("analyse prête : show lancé automatiquement");
  const analyzePanel = await page.locator("#screen-analysis .panel").isVisible().catch(() => false);
  if (analyzePanel) failures.push("le panneau d'analyse en bas est toujours visible");

  // Pas de lecteur externe dans ce bac à sable : raccourci forcé pour le show analysé.
  await page.keyboard.press("s");
  await page.waitForSelector("#screen-show.is-active", { timeout: 20000 });
  // On attend que la lecture avance vraiment : sous charge, le décodage du
  // fichier peut prendre plusieurs secondes, et un délai fixe produisait des
  // alertes sans rapport avec le code. La lecture peut aussi être encore en
  // pause à l'instant du clic : on attend l'état réel, pas une durée.
  const waitAudio = async (predicate, timeout = 20000) => {
    const end = Date.now() + timeout;
    let state = await audioState(page);
    while (Date.now() < end && !predicate(state)) {
      await page.waitForTimeout(250);
      state = await audioState(page);
    }
    return state;
  };

  let started = await waitAudio((state) => !state.missing && !state.paused && state.time > 0.3);
  if (started.missing) {
    failures.push("élément audio introuvable");
  } else if (started.paused) {
    // Le HUD de l'écran de projection est masqué : on pilote au clavier.
    await page.keyboard.press(" ");
    started = await waitAudio((state) => !state.paused && state.time > 0.3);
  }
  if (started.paused) failures.push("l'audio est en pause juste après le lancement");
  if (started.time < 0.3) failures.push(`l'audio n'avance pas (${started.time}s)`);

  const canvas = await litPixels(page);
  if (canvas.lit < canvas.total * 0.02) failures.push(`canvas quasi vide : ${JSON.stringify(canvas)}`);
  console.log(`canvas ${canvas.width}x${canvas.height} — ${canvas.lit}/${canvas.total} pixels allumés, max ${canvas.brightest}`);

  // ---- pause / reprise
  // On part d'un état connu (lecture active) : la touche Espace doit mettre en
  // pause, et on attend que l'élément audio le confirme avant de mesurer.
  if (started.paused) {
    await page.keyboard.press(" ");
    started = await waitAudio((state) => !state.paused);
  }
  await page.keyboard.press(" ");
  const paused = await waitAudio((state) => state.paused, 5000);
  if (!paused.paused) failures.push("la pause ne s'applique pas");
  const pausedTime = paused.time;
  await page.waitForTimeout(800);
  const stillPaused = await audioState(page);
  if (!stillPaused.paused || Math.abs(stillPaused.time - pausedTime) > 0.05) {
    failures.push(`la pause ne fige pas la lecture (${pausedTime} -> ${stillPaused.time})`);
  }
  await page.keyboard.press(" ");
  const resumed = await waitAudio((state) => !state.paused && state.time > pausedTime + 0.2, 8000);
  if (resumed.paused || resumed.time < pausedTime + 0.2) {
    failures.push(`la reprise n'avance pas (${pausedTime} -> ${resumed.time})`);
  }
  console.log(`pause/reprise OK (${pausedTime.toFixed(2)}s -> ${resumed.time.toFixed(2)}s)`);

  // ---- confort visuel
  // Les cases du HUD restent dans le DOM mais sont masquées avec lui : on les
  // actionne directement pour vérifier que leurs liaisons sont toujours actives.
  const checked = await page.evaluate(() => {
    const reduced = document.getElementById("chk-reduced");
    const noflash = document.getElementById("chk-noflash");
    if (!(reduced instanceof HTMLInputElement) || !(noflash instanceof HTMLInputElement)) {
      return false;
    }
    if (!reduced.checked) reduced.click();
    if (!noflash.checked) noflash.click();
    return reduced.checked && noflash.checked;
  });
  if (!checked) failures.push("cases mode réduit ou sans flashs introuvables");
  await page.waitForTimeout(1200);
  const reducedTime = (await audioState(page)).time;
  if (reducedTime < resumed.time) failures.push("la lecture s'est arrêtée en mode réduit");
  console.log(`mode réduit : ${(await litPixels(page)).lit} pixels allumés, lecture à ${reducedTime.toFixed(2)}s`);

  // ---- retour au début
  await page.keyboard.press("r");
  await page.waitForTimeout(700);
  const restarted = (await audioState(page)).time;
  if (restarted > 4) failures.push(`le redémarrage ne revient pas au début (${restarted.toFixed(2)}s)`);

  // ---- volume
  for (let step = 0; step < 10; step += 1) await page.keyboard.press("ArrowDown");
  const volume = (await audioState(page)).volume;
  if (Math.abs(volume - 0.3) > 0.01) failures.push(`volume non appliqué (${volume})`);

  // ---- retour à l'écran de dépôt
  await page.evaluate(() => {
    const button = document.getElementById("btn-change-track");
    if (button instanceof HTMLButtonElement) button.click();
  });
  await page.waitForSelector("#screen-drop.is-active", { timeout: 8000 });
  if (!(await page.locator("#dropzone").isVisible())) failures.push("retour au dépôt impossible");

  if (consoleErrors.length > 0) failures.push(`erreurs console : ${consoleErrors.slice(0, 4).join(" | ")}`);

  await page.close();
} catch (error) {
  failures.push(`exception : ${error && error.stack ? error.stack : String(error)}`);
  const apiLog = api.output();
  if (apiLog !== "") failures.push(`journal de l'API :\n${apiLog}`);
} finally {
  await browser.close().catch(() => {});
  stopApi(api);
}

if (failures.length > 0) {
  console.error("\nÉCHECS :");
  for (const failure of failures) console.error(" -", failure);
  process.exit(1);
}
console.log("\nVérification navigateur : tout est vert.");
