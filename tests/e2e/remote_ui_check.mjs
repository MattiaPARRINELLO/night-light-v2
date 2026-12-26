#!/usr/bin/env node
/**
 * Vérification navigateur de la télécommande mobile, en émulation téléphone.
 *
 *   bun tests/e2e/remote_ui_check.mjs
 *
 * Exige un build (`bun run build`) et le venv du projet. Démarre l'API avec un
 * dossier musique isolé contenant deux petits WAV, puis pilote la page /remote
 * comme un écran tactile : recherche instantanée, ajout par glissement,
 * lecture immédiate, file, retrait avec annulation, onglets et animations.
 * Les captures sont écrites dans le dossier temporaire du test.
 */

import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { spawnApi, stopApi } from "./api_process.mjs";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const API_PORT = 8824;
const API = `http://127.0.0.1:${API_PORT}`;
const SCREENSHOT_DIR = process.env.REMOTE_SCREENSHOT_DIR ?? "/tmp/opencode";

const { loadChromium } = await import("./playwright.mjs");
const chromium = await loadChromium();

const failures = [];
const workspace = mkdtempSync(join(tmpdir(), "night-light-remote-ui-"));
const musicDir = join(workspace, "music");
mkdirSync(musicDir, { recursive: true });
copyFileSync(
  join(root, "tests/fixtures/corpus/g_court.wav"),
  join(musicDir, "Daft Punk - One More Time.wav"),
);
copyFileSync(
  join(root, "tests/fixtures/corpus/g_court.wav"),
  join(musicDir, "Justice - D.A.N.C.E.wav"),
);
copyFileSync(
  join(root, "tests/fixtures/corpus/g_court.wav"),
  join(musicDir, "Daft Punk - Around The World.wav"),
);
copyFileSync(join(root, "tests/fixtures/covers/cover-test.png"), join(musicDir, "cover.png"));
if (!existsSync(SCREENSHOT_DIR)) mkdirSync(SCREENSHOT_DIR, { recursive: true });

const api = spawnApi(root, API_PORT, {
  SESSION_DIR: join(workspace, "night-light-sessions"),
  MUSIC_DIR: musicDir,
  NIGHTLIGHT_RADIO: "0",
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

async function state() {
  const response = await fetch(`${API}/api/player/state`);
  return response.json();
}

async function waitForState(predicate, label, timeout = 8000) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    last = await state();
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  failures.push(`état serveur inattendu (${label}) : ${JSON.stringify(last)}`);
  return last;
}

async function swipe(page, locator, deltaX) {
  await locator.evaluate((node) => {
    node.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  });
  const box = await locator.boundingBox();
  if (box === null) throw new Error("ligne de glissement introuvable");
  const y = box.y + box.height / 2;
  const startX = box.x + box.width * 0.35;
  await page.mouse.move(startX, y);
  await page.mouse.down();
  for (let step = 1; step <= 10; step += 1) {
    await page.mouse.move(startX + (deltaX * step) / 10, y);
  }
  await page.mouse.up();
}

let browser = null;

try {
  await waitForApi(`${API}/api/health`);
  for (const page of ["remote.html"]) {
    if (!existsSync(join(root, "dist", page))) {
      throw new Error(`dist/${page} absent : lance \`bun run build\` d'abord.`);
    }
  }
  const ticket = await (await fetch(`${API}/api/remote/ticket?port=${API_PORT}`)).json();
  const token = typeof ticket.token === "string" ? ticket.token : "";
  if (token === "") failures.push("jeton de session absent");

  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error).slice(0, 200)));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (text.includes("Failed to load resource")) return;
    pageErrors.push(`console : ${text.slice(0, 200)}`);
  });

  await page.goto(`${API}/remote#t=${encodeURIComponent(token)}`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(
    () => document.getElementById("rm-status")?.textContent === "connecté",
    { timeout: 20000 },
  );
  await page.waitForSelector("#rm-panel-listen.is-active", { timeout: 5000 });
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(SCREENSHOT_DIR, "remote-01-lecture.png") });

  // Les animations sont bien posées : panneau actif et lignes de file.
  const panelAnimation = await page.evaluate(() => {
    const panel = document.getElementById("rm-panel-listen");
    return panel === null ? "" : getComputedStyle(panel).animationName;
  });
  if (!panelAnimation.includes("rm-panel-in")) {
    failures.push(`animation de panneau absente (${panelAnimation})`);
  }

  // Onglet Ajouter : la bibliothèque par défaut se charge, la recherche filtre.
  await page.click("#rm-tab-add");
  await page.waitForFunction(
    () => (document.querySelectorAll("#rm-lib-results .rm-swipe").length ?? 0) === 3,
    { timeout: 15000 },
  );
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(SCREENSHOT_DIR, "remote-02-ajouter.png") });
  const navTransform = await page.evaluate(
    () => document.getElementById("rm-nav-indicator")?.style.transform ?? "",
  );
  if (!navTransform.includes("200%")) failures.push(`indicateur de navigation figé (${navTransform})`);

  await page.fill("#rm-search-query", "One More");
  await page.waitForFunction(
    () => {
      const items = document.querySelectorAll("#rm-lib-results .rm-row-title");
      return items.length === 1 && items[0]?.textContent === "One More Time";
    },
    { timeout: 8000 },
  );
  const spinnerHidden = await page.evaluate(
    () => document.getElementById("rm-search-spinner")?.hidden === true,
  );
  if (!spinnerHidden) failures.push("le spinner de recherche reste affiché après les résultats");
  await page.waitForFunction(
    () => {
      const image = document.querySelector("#rm-lib-results .rm-art-img");
      return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
    },
    { timeout: 8000 },
  );

  // Glissement à droite sur le résultat : premier ajout, lancé immédiatement
  // puisque rien ne joue encore.
  const resultRow = page.locator("#rm-lib-results .rm-row").first();
  await swipe(page, resultRow, 120);
  await page.waitForFunction(
    () => document.getElementById("rm-toast-text")?.textContent === "Lecture : One More Time",
    { timeout: 5000 },
  );
  let current = await waitForState(
    (value) => value.current !== null && value.current.title === "One More Time",
    "ajout par glissement",
  );
  if (current.playback.status !== "playing") {
    failures.push(`statut de lecture après premier ajout : ${current.playback.status}`);
  }
  if (current.queue.length !== 0) {
    failures.push(`file après premier ajout lancé : ${current.queue.length} entrée(s)`);
  }

  // Deuxième morceau via le bouton + de l'autre résultat.
  await page.fill("#rm-search-query", "Justice");
  await page.waitForFunction(
    () => {
      const items = document.querySelectorAll("#rm-lib-results .rm-row-title");
      return items.length === 1 && items[0]?.textContent === "D.A.N.C.E";
    },
    { timeout: 8000 },
  );
  await page.click("#rm-lib-results .rm-row-actions button[aria-label^='Ajouter']");
  current = await waitForState((value) => value.queue.length === 1, "ajout par bouton");
  if (current.queue[0]?.title !== "D.A.N.C.E") {
    failures.push(`mauvais morceau ajouté : ${JSON.stringify(current.queue[0])}`);
  }

  // Onglet File : une ligne, badge de préparation, animation en cascade.
  await page.click("#rm-tab-queue");
  await page.waitForSelector("#rm-queue-list .rm-swipe", { timeout: 5000 });
  const queueRows = await page.locator("#rm-queue-list .rm-swipe").count();
  if (queueRows !== 1) failures.push(`file affichée : ${queueRows} lignes au lieu de 1`);
  const rowAnimation = await page.evaluate(() => {
    const row = document.querySelector("#rm-queue-list .rm-swipe");
    return row === null ? "" : getComputedStyle(row).animationName;
  });
  if (!rowAnimation.includes("rm-row-in")) {
    failures.push(`animation de ligne absente (${rowAnimation})`);
  }
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(SCREENSHOT_DIR, "remote-03-file.png") });

  // Glissement à gauche : retrait, puis annulation par le toast.
  await swipe(page, page.locator("#rm-queue-list .rm-row").first(), -120);
  await page.waitForFunction(
    () => document.getElementById("rm-toast-text")?.textContent === "Retiré de la file",
    { timeout: 5000 },
  );
  await waitForState((value) => value.queue.length === 0, "retrait par glissement");
  const undoVisible = await page.evaluate(
    () => document.getElementById("rm-toast-action")?.hidden === false,
  );
  if (!undoVisible) failures.push("le bouton Annuler du toast n'apparaît pas");
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SCREENSHOT_DIR, "remote-04-toast.png") });
  await page.click("#rm-toast-action");
  await waitForState((value) => value.queue.length === 1, "annulation du retrait");

  // Lecture immédiate : glissement à gauche sur un résultat de recherche.
  await page.click("#rm-tab-add");
  await page.fill("#rm-search-query", "One More");
  await page.waitForFunction(
    () => {
      const items = document.querySelectorAll("#rm-lib-results .rm-row-title");
      return items.length === 1 && items[0]?.textContent === "One More Time";
    },
    { timeout: 8000 },
  );
  await swipe(page, page.locator("#rm-lib-results .rm-row").first(), -120);
  current = await waitForState(
    (value) => value.current !== null && value.current.title === "One More Time",
    "lecture immédiate par glissement",
  );
  if (current.playback.status !== "playing") {
    failures.push(`statut de lecture après glissement : ${current.playback.status}`);
  }
  await page.click("#rm-tab-listen");
  await page.waitForFunction(
    () => document.getElementById("rm-now-title")?.textContent === "One More Time",
    { timeout: 5000 },
  );
  const artBackground = await page.evaluate(
    () => document.getElementById("rm-now-art")?.style.background ?? "",
  );
  if (!artBackground.includes("linear-gradient")) {
    failures.push("vignette typographique du morceau courant absente");
  }
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(SCREENSHOT_DIR, "remote-05-en-cours.png") });

  // Pause puis reprise depuis la carte En cours.
  await page.click("#rm-pause");
  await waitForState((value) => value.playback.status === "paused", "pause");
  await page.waitForFunction(
    () => document.getElementById("rm-pause")?.textContent === "Reprendre",
    { timeout: 5000 },
  );
  const pauseLabel = await page.textContent("#rm-pause");
  if (pauseLabel !== "Reprendre") failures.push(`libellé du bouton après pause : ${pauseLabel}`);
  await page.click("#rm-pause");
  await waitForState((value) => value.playback.status === "playing", "reprise");

  // Suivant : le morceau en attente devient courant.
  await page.click("#rm-next");
  current = await waitForState(
    (value) => value.current !== null && value.current.title === "D.A.N.C.E",
    "suivant",
  );
  if (current.queue.length !== 0) {
    failures.push(`file après suivant : ${current.queue.length} entrée(s)`);
  }

  // Playlists Deezer : routes simulées pour vérifier le parcours complet.
  await page.route("**/api/player/playlists**", async (route) => {
    const url = route.request().url();
    if (url.includes("/tracks")) {
      const offset = Number(new URL(url).searchParams.get("offset") ?? "0");
      const first = [
        {
          deezerId: "999",
          title: "Titre playlist",
          artist: "Artiste playlist",
          album: "Album playlist",
          durationSec: 180,
          coverUrl: `${API}/api/library/cover?path=${encodeURIComponent("Daft Punk - One More Time.wav")}`,
          isrc: null,
        },
        {
          deezerId: "1000",
          title: "Deuxième titre",
          artist: "Artiste playlist",
          album: "Album playlist",
          durationSec: 170,
          coverUrl: `${API}/api/library/cover?path=${encodeURIComponent("Daft Punk - One More Time.wav")}`,
          isrc: null,
        },
      ];
      const second = [
        {
          deezerId: "1001",
          title: "Troisième titre",
          artist: "Artiste playlist",
          album: "Album playlist",
          durationSec: 160,
          coverUrl: `${API}/api/library/cover?path=${encodeURIComponent("Daft Punk - One More Time.wav")}`,
          isrc: null,
        },
      ];
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: offset >= 2 ? second : first,
          total: 3,
          offset,
          limit: 100,
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [
          {
            id: "123",
            title: "Soirée test",
            trackCount: 12,
            coverUrl: `${API}/api/library/cover?path=${encodeURIComponent("Daft Punk - One More Time.wav")}`,
            owner: "Mattia",
            owned: true,
          },
        ],
      }),
    });
  });
  await page.click("#rm-tab-add");
  await page.click("#rm-add-tab-playlists");
  await page.waitForFunction(
    () => document.querySelector("#rm-playlist-list .rm-row-title")?.textContent === "Soirée test",
    { timeout: 8000 },
  );
  await page.click("#rm-playlist-list .rm-row-button");
  await page.waitForFunction(
    () => document.querySelector("#rm-playlist-tracks .rm-row-title")?.textContent === "Titre playlist",
    { timeout: 8000 },
  );
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SCREENSHOT_DIR, "remote-07-playlist.png") });
  await swipe(page, page.locator("#rm-playlist-tracks .rm-row").first(), 120);
  current = await waitForState(
    (value) => value.queue.some((entry) => entry.title === "Titre playlist"),
    "ajout depuis une playlist",
  );
  // Pagination : 2 morceaux sur 3 au départ, « Charger plus » ajoute le reste.
  await page.waitForFunction(
    () => document.getElementById("rm-playlist-more")?.hidden === false,
    { timeout: 5000 },
  );
  await page.click("#rm-playlist-more");
  await page.waitForFunction(
    () => document.querySelectorAll("#rm-playlist-tracks .rm-row").length === 3,
    { timeout: 8000 },
  );
  // Lecture aléatoire : toute la playlist remplace la file et démarre.
  await page.click("#rm-playlist-shuffle");
  current = await waitForState(
    (value) =>
      value.current !== null &&
      ["Titre playlist", "Deuxième titre", "Troisième titre"].includes(value.current.title) &&
      value.queue.length === 2 &&
      value.playback.status === "playing",
    "lecture aléatoire de la playlist",
  );
  const shuffledTitles = new Set([
    current.current?.title,
    ...current.queue.map((entry) => entry.title),
  ]);
  if (shuffledTitles.size !== 3) failures.push("la playlist mélangée ne contient pas 3 titres");
  await page.unroute("**/api/player/playlists**");

  // Deux ajouts lancés en même temps : aucune réponse ne doit écraser l'autre.
  await page.click("#rm-tab-add");
  await page.click("#rm-add-tab-search");
  await page.fill("#rm-search-query", "Daft");
  await page.waitForFunction(
    () => {
      const titles = Array.from(document.querySelectorAll("#rm-lib-results .rm-row-title")).map(
        (node) => node.textContent,
      );
      return (
        titles.length === 2 &&
        titles.includes("One More Time") &&
        titles.includes("Around The World")
      );
    },
    { timeout: 8000 },
  );
  await page.evaluate(() => {
    const buttons = Array.from(
      document.querySelectorAll("#rm-lib-results .rm-row-actions button[aria-label^='Ajouter']"),
    );
    for (const button of buttons) {
      if (button instanceof HTMLButtonElement) button.click();
    }
  });
  current = await waitForState(
    (value) =>
      value.queue.some((entry) => entry.title === "One More Time") &&
      value.queue.some((entry) => entry.title === "Around The World"),
    "ajouts rapides simultanés",
  );

  // Recherche paginée : le scroll charge les pages suivantes.
  await page.route("**/api/player/search/deezer**", async (route) => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get("offset") ?? "0");
    const limit = Number(url.searchParams.get("limit") ?? "20");
    const total = 45;
    const items = [];
    for (let index = offset; index < Math.min(total, offset + limit); index += 1) {
      items.push({
        deezerId: `d${index}`,
        title: `Damso ${index + 1}`,
        artist: "Damso",
        album: "Album",
        durationSec: 180,
        coverUrl: null,
        isrc: null,
      });
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items, total, offset, limit }),
    });
  });
  await page.fill("#rm-search-query", "damso");
  await page.waitForFunction(
    () => document.querySelectorAll("#rm-deezer-results .rm-row").length === 20,
    { timeout: 8000 },
  );
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(400);
  }
  await page.waitForFunction(
    () => document.querySelectorAll("#rm-deezer-results .rm-row").length === 45,
    { timeout: 8000 },
  );
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SCREENSHOT_DIR, "remote-08-recherche.png") });
  await page.unroute("**/api/player/search/deezer**");

  // File : les rapports de lecture ne doivent pas reconstruire les lignes,
  // et le glissement de la poignée doit réordonner côté serveur.
  await page.click("#rm-tab-queue");
  await page.waitForFunction(
    () => document.querySelectorAll("#rm-queue-list .rm-swipe").length === 4,
    { timeout: 8000 },
  );
  const beforeReorder = await state();
  const beforeIds = beforeReorder.queue.map((entry) => entry.id);
  await page.evaluate(() => {
    const first = document.querySelector("#rm-queue-list .rm-swipe");
    if (first instanceof HTMLElement) first.dataset.testMarker = "keep";
  });
  const playing = await state();
  for (let tick = 1; tick <= 3; tick += 1) {
    await fetch(`${API}/api/player/playback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entryId: playing.current.id,
        positionSec: tick * 0.4,
        status: "playing",
      }),
    });
    await page.waitForTimeout(250);
  }
  const markerKept = await page.evaluate(
    () => document.querySelector("#rm-queue-list .rm-swipe")?.dataset.testMarker === "keep",
  );
  if (!markerKept) failures.push("les lignes de la file sont reconstruites à chaque rapport de lecture");

  const handle = page.locator("#rm-queue-list .rm-handle").first();
  const handleBox = await handle.boundingBox();
  const firstRowBox = await page.locator("#rm-queue-list .rm-row").first().boundingBox();
  if (handleBox !== null && firstRowBox !== null) {
    const x = handleBox.x + handleBox.width / 2;
    const y = handleBox.y + handleBox.height / 2;
    const deltaY = (firstRowBox.height + 8) * 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let step = 1; step <= 8; step += 1) {
      await page.mouse.move(x, y + (deltaY * step) / 8);
    }
    await page.mouse.up();
    current = await waitForState(
      (value) => value.queue[2]?.id === beforeIds[0] && value.queue[0]?.id === beforeIds[1],
      "réordonnancement par la poignée",
    );
    const afterIds = current.queue.map((entry) => entry.id);
    if (afterIds.join(",") === beforeIds.join(",")) {
      failures.push("la file n'a pas changé d'ordre après le glissement");
    }
  } else {
    failures.push("poignée de réordonnancement introuvable");
  }

  // Recherche vide : suggestions Deezer, albums cliquables et recherches récentes.
  await page.route("**/api/player/discover", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        tracks: [
          {
            deezerId: "t1",
            title: "Suggestion du moment",
            artist: "Artiste tendance",
            album: "Album tendance",
            durationSec: 190,
            coverUrl: null,
            isrc: null,
          },
        ],
        albums: [
          {
            kind: "album",
            id: "77",
            title: "Album suggestion",
            artist: "Artiste album",
            coverUrl: null,
            trackCount: 2,
          },
        ],
        artists: [
          { kind: "artist", id: "88", name: "Artiste suggestion", coverUrl: null },
        ],
        playlists: [
          {
            kind: "playlist",
            id: "99",
            title: "Playlist suggestion",
            owner: "Deezer",
            coverUrl: null,
            trackCount: 3,
          },
        ],
      }),
    });
  });
  await page.route("**/api/player/deezer/tracks**", async (route) => {
    const url = new URL(route.request().url());
    const kind = url.searchParams.get("kind");
    const items =
      kind === "artist"
        ? [
            {
              deezerId: "a1",
              title: "Top artiste",
              artist: "Artiste suggestion",
              album: "Album",
              durationSec: 180,
              coverUrl: null,
              isrc: null,
            },
          ]
        : [
            {
              deezerId: "b1",
              title: "Piste album 1",
              artist: "Artiste album",
              album: "Album suggestion",
              durationSec: 180,
              coverUrl: null,
              isrc: null,
            },
            {
              deezerId: "b2",
              title: "Piste album 2",
              artist: "Artiste album",
              album: "Album suggestion",
              durationSec: 170,
              coverUrl: null,
              isrc: null,
            },
          ];
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items, total: items.length, offset: 0, limit: 100 }),
    });
  });
  await page.click("#rm-tab-add");
  await page.click("#rm-add-tab-search");
  await page.fill("#rm-search-query", "");
  await page.waitForFunction(
    () => document.querySelector("#rm-albums-results .rm-row-title")?.textContent === "Album suggestion",
    { timeout: 8000 },
  );
  const recentChips = await page.evaluate(
    () => Array.from(document.querySelectorAll("#rm-recent-chips .rm-chip")).map((node) => node.textContent),
  );
  if (!recentChips.includes("Daft")) failures.push(`recherches récentes absentes : ${recentChips.join(", ")}`);
  const suggestionsVisible = await page.evaluate(() => ({
    tracks: document.querySelectorAll("#rm-deezer-results .rm-row").length,
    artists: document.querySelectorAll("#rm-artists-results .rm-row").length,
    playlists: document.querySelectorAll("#rm-playlists-search-results .rm-row").length,
  }));
  if (
    suggestionsVisible.tracks !== 1 ||
    suggestionsVisible.artists !== 1 ||
    suggestionsVisible.playlists !== 1
  ) {
    failures.push(`suggestions incomplètes : ${JSON.stringify(suggestionsVisible)}`);
  }
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SCREENSHOT_DIR, "remote-09-suggestions.png") });
  await page.click("#rm-albums-results .rm-row-button");
  await page.waitForFunction(
    () =>
      document.getElementById("rm-playlist-title")?.textContent === "Album suggestion" &&
      document.querySelectorAll("#rm-playlist-tracks .rm-row").length === 2,
    { timeout: 8000 },
  );
  await page.click("#rm-playlist-back");
  await page.waitForFunction(
    () => document.getElementById("rm-search-view")?.hidden === false,
    { timeout: 5000 },
  );
  await page.unroute("**/api/player/discover");
  await page.unroute("**/api/player/deezer/tracks**");

  // Deux files : la radio auto se coupe et se réactive sans toucher à la manuelle.
  await page.click("#rm-tab-queue");
  await page.waitForFunction(
    () => document.getElementById("rm-auto-toggle")?.textContent === "Activée",
    { timeout: 5000 },
  );
  await page.click("#rm-auto-toggle");
  await page.waitForFunction(
    () => document.getElementById("rm-auto-toggle")?.textContent === "Désactivée",
    { timeout: 5000 },
  );
  const disabledState = await state();
  if (disabledState.autoPlay !== false) failures.push("la radio auto n'est pas désactivée côté serveur");
  await page.click("#rm-auto-toggle");
  await page.waitForFunction(
    () => document.getElementById("rm-auto-toggle")?.textContent === "Activée",
    { timeout: 5000 },
  );
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SCREENSHOT_DIR, "remote-10-files.png") });

  await page.click("#rm-tab-light");
  await page.waitForSelector("#rm-panel-light.is-active", { timeout: 5000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SCREENSHOT_DIR, "remote-06-lumiere.png") });

  for (const error of pageErrors) failures.push(error);
  console.log(
    `télécommande mobile : 390x844, ${current.queue.length} en attente, ` +
      `captures dans ${SCREENSHOT_DIR}`,
  );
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
console.log("\nTélécommande mobile : tout est vert.");
