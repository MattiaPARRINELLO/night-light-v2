#!/usr/bin/env node
/**
 * Régression : deux morceaux à la suite depuis le dashboard.
 *
 *   bun tests/e2e/dashboard_check.mjs
 *
 * Le premier show fonctionnait, le deuxième restait bloqué sur l'ancien : la
 * garde `syncedMode` de `tryAutoSynced` valait encore `true` et faisait sortir
 * avant tout démarrage. On enchaîne donc deux analyses et on vérifie que
 * l'écran de show suit la deuxième : mode, position, et pixels qui bougent.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { spawnApi, stopApi } from "./api_process.mjs";
import { fakePlayerEnv } from "./fake_player.mjs";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const API_PORT = 8818;
const API = `http://127.0.0.1:${API_PORT}`;

const { loadChromium } = await import("./playwright.mjs");
const chromium = await loadChromium();

/** Assez long pour que le show ne soit pas figé par la fin de piste. */
const DUREE = 90;
const failures = [];
const workspace = mkdtempSync(join(tmpdir(), "night-light-deux-"));

function prepare(name) {
  const track = join(workspace, `${name}.wav`);
  const built = spawnSync("uv", ["run", "python", "tests/support/make_fixture.py", track, String(DUREE)], {
    cwd: root,
    encoding: "utf8",
  });
  if (built.status !== 0 || !existsSync(track)) throw new Error(`fixture absente : ${name}`);
  return track;
}

const statePath = join(workspace, "player-state.json");
/** Le faux lecteur joue `name` à la position `position`. */
const play = (name, position) =>
  writeFileSync(
    statePath,
    JSON.stringify({
      status: "Playing",
      title: name,
      artist: "",
      album: "",
      length_us: DUREE * 1_000_000,
      position,
      updated_at: Date.now() / 1000,
    }),
  );

const premier = prepare("Premier Morceau");
const second = prepare("Second Morceau");

const api = spawnApi(root, API_PORT, {
  SESSION_DIR: join(workspace, "night-light-sessions"),
  ...fakePlayerEnv(root, statePath),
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

const text = (page, id) => page.$eval(`#${id}`, (node) => (node.textContent ?? "").trim());

/**
 * Empreinte du canvas : moyenne, pixels allumés, maximum et une somme de
 * contrôle. La moyenne seule ne suffit pas — sur une scène sombre elle varie à
 * peine alors que l'image change complètement.
 */
const pixels = (page) =>
  page.evaluate(() => {
    const node = document.querySelector("#stage");
    const data = node.getContext("2d").getImageData(0, 0, node.width, node.height).data;
    let sum = 0;
    let lit = 0;
    let max = 0;
    let empreinte = 0;
    let total = 0;
    for (let index = 0; index < data.length; index += 4 * 53) {
      const v = (data[index] + data[index + 1] + data[index + 2]) / 3;
      sum += v;
      total += 1;
      if (v > 40) lit += 1;
      if (v > max) max = v;
      empreinte = (empreinte + Math.round(v)) % 1_000_003;
    }
    return { moyenne: Math.round(sum / Math.max(total, 1)), lit, max, empreinte };
  });

/** Attend que le show affiche `titre` et que sa position réelle avance. */
async function attendShow(page, titre, show, timeout = 120000) {
  const end = Date.now() + timeout;
  let mode = "";
  let attendu = "";
  let positions = [];
  while (Date.now() < end) {
    mode = await text(page, "kpi-mode");
    attendu = await text(page, "sync-expected");
    if (mode === "Show calé" && attendu === titre) {
      const position = await show.evaluate(() => {
        const app = window.nightLight;
        return (app.syncedStartMs + (Date.now() - app.syncedStartedAtEpoch)) / 1000;
      });
      positions.push(position);
      // Deux positions différentes et croissantes : le show vit vraiment.
      const dernier = positions[positions.length - 1];
      const premierV = positions[0];
      if (positions.length >= 3 && dernier > premierV && dernier > 0) {
        return { mode, attendu, position: dernier, positions };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return { mode, attendu, position: positions.at(-1) ?? -1, positions };
}

let browser = null;

try {
  await waitForApi(`${API}/api/health`);
  browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const context = await browser.newContext();
  const show = await context.newPage();
  show.setViewportSize({ width: 1280, height: 800 });
  const dash = await context.newPage();
  dash.setViewportSize({ width: 1280, height: 900 });

  const erreurs = [];
  show.on("pageerror", (error) => erreurs.push(`show : ${String(error).slice(0, 200)}`));
  dash.on("pageerror", (error) => erreurs.push(`dash : ${String(error).slice(0, 200)}`));
  show.on("console", (message) => {
    if (message.type() !== "error") return;
    const texte = message.text();
    // La capture du son système dépend de l'OS et du serveur audio : absente
    // sur un runner Linux sans PulseAudio, explicitement non supportée sur
    // macOS, dépendante de WASAPI sur Windows. Le show la désactive et
    // l'annonce, ce n'est pas une régression du parcours testé ici.
    if (/capture en erreur/i.test(texte)) return;
    erreurs.push(`show[console] ${texte.slice(0, 240)}`);
  });

  await show.goto(`${API}/`, { waitUntil: "domcontentloaded" });
  await dash.goto(`${API}/dashboard`, { waitUntil: "domcontentloaded" });
  // L'application doit avoir fini de démarrer avant d'envoyer un raccourci.
  await show.waitForSelector("canvas#stage");
  await show.waitForFunction(() => typeof window.nightLight !== "undefined");

  // ---- les trois gestes utiles sont visibles sans lire la page
  const actions = await dash.evaluate(() => {
    const quick = Array.from(document.querySelectorAll(".quick-actions .quick"));
    const visible = (node) => {
      const box = node.getBoundingClientRect();
      return box.width > 1 && box.height > 1 && box.top < window.innerHeight;
    };
    const valeur = (id) => document.getElementById(id)?.textContent?.trim() ?? "";
    return {
      libelles: quick.map((node) => (node.querySelector("b")?.textContent ?? "").trim()),
      visibles: quick.every(visible),
      systeme: ["system-player-value", "system-capture-value", "system-projector-value"].map(valeur),
      resume: valeur("system-tag"),
      diagnostic: document.getElementById("btn-diagnostic")?.getAttribute("href") ?? "",
      assistant: document.getElementById("btn-restart-onboarding") !== null,
    };
  });
  console.log(
    `actions : ${actions.libelles.join(" · ")} · état système : ${actions.resume}`,
  );
  const attendues = ["Choisir un morceau", "Lancer le show", "Plein écran"];
  if (JSON.stringify(actions.libelles) !== JSON.stringify(attendues)) {
    failures.push(`les trois actions prioritaires manquent (${actions.libelles.join(" / ")})`);
  }
  if (!actions.visibles) failures.push("les actions prioritaires ne tiennent pas dans le premier écran");
  if (actions.systeme.some((value) => value === "" || value === "—")) {
    failures.push(`l'état du système reste vide (${actions.systeme.join(" / ")})`);
  }
  if (actions.resume === "" || actions.resume === "—") {
    failures.push("le résumé de l'état du système reste vide");
  }
  if (actions.diagnostic !== "/diagnostic") {
    failures.push(`le lien de diagnostic est faux (${actions.diagnostic || "absent"})`);
  }
  if (!actions.assistant) failures.push("la relance de l'assistant n'est plus accessible");

  // ---- les onglets regroupent la page, et le DMX reste joignable
  const onglets = await dash.evaluate(() => {
    const nav = Array.from(document.querySelectorAll(".tab[data-tab]"));
    const scene = document.getElementById("tab-scene");
    const autres = Array.from(document.querySelectorAll(".tab-panel")).filter(
      (panel) => panel.id !== "tab-scene",
    );
    return {
      libelles: nav.map((node) => (node.textContent ?? "").trim()),
      sceneVisible: scene !== null && scene.getBoundingClientRect().height > 1,
      autresMasques: autres.every((panel) => panel.hidden),
      lienDmx:
        document.querySelector('.topbar-links a[href="/dmx"]') !== null ||
        document.querySelector('#tab-dmx a[href="/dmx"]') !== null,
    };
  });
  if (JSON.stringify(onglets.libelles) !== JSON.stringify(["Scène", "Morceau", "Audio", "DMX", "Système"])) {
    failures.push(`les onglets sont faux (${onglets.libelles.join(" / ")})`);
  }
  if (!onglets.sceneVisible || !onglets.autresMasques) {
    failures.push("seul l'onglet Scène devrait être visible au démarrage");
  }
  if (!onglets.lienDmx) failures.push("aucun lien vers la page DMX");
  console.log(`onglets : ${onglets.libelles.join(" · ")}`);

  // ---- les réglages avancés restent accessibles en un clic, mais repliés
  const replie = await dash.evaluate(() => {
    const box = document.getElementById("advanced-settings");
    return { tag: box?.tagName ?? "", ouvert: box instanceof HTMLDetailsElement ? box.open : true };
  });
  if (replie.tag !== "DETAILS" || replie.ouvert) {
    failures.push("les réglages avancés ne sont pas derrière un panneau replié");
  }
  // La page est découpée en onglets : les réglages vivent dans « Système ».
  await dash.click("#tab-system-btn");
  await dash.click("#advanced-settings > summary");
  const deplie = await dash.evaluate(() => {
    const visible = (id) => {
      const node = document.getElementById(id);
      if (node === null) return false;
      const box = node.getBoundingClientRect();
      return box.width > 1 && box.height > 1;
    };
    return {
      ouvert: document.getElementById("advanced-settings")?.open === true,
      reglages: visible("panel-settings"),
      actions: visible("panel-actions"),
      file: visible("panel-queue"),
    };
  });
  if (!deplie.ouvert || !deplie.reglages || !deplie.actions || !deplie.file) {
    failures.push("un clic sur « Réglages avancés » ne déplie pas les panneaux");
  }
  await dash.click("#advanced-settings > summary");

  // ---- « Choisir un morceau » ouvre vraiment le sélecteur de fichier
  try {
    await Promise.all([
      dash.waitForEvent("filechooser", { timeout: 5000 }),
      dash.click("#btn-source-jump"),
    ]);
  } catch {
    failures.push("le bouton « Choisir un morceau » n'ouvre pas le sélecteur");
  }

  // ---- « Lancer le show » sans morceau conduit au choix du morceau
  await dash.click("#btn-launch-show");
  await dash.waitForTimeout(700);
  const focus = await dash.evaluate(() => document.activeElement?.id ?? "");
  if (focus !== "btn-pick") {
    failures.push(`« Lancer le show » sans morceau ne mène pas au choix (focus=${focus || "aucun"})`);
  }

  // ---- le dashboard voit l'écran de show et le met en kiosk
  const lien = Date.now() + 15000;
  let connecte = false;
  while (Date.now() < lien) {
    if ((await text(dash, "link-pill")) === "Écran connecté") {
      connecte = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  if (!connecte) failures.push("le dashboard ne voit pas l'écran de show");
  // Le passage en kiosk dépend d'un message reçu par l'autre page : sur un
  // runner chargé, 500 ms ne suffisent pas toujours. On attend le basculement
  // jusqu'à dix secondes, puis on échoue pour de vrai.
  let kiosk = false;
  const bascule = Date.now() + 10000;
  while (Date.now() < bascule) {
    kiosk = await show.evaluate(() => document.body.classList.contains("kiosk"));
    if (kiosk) break;
    await show.waitForTimeout(250);
  }
  if (!kiosk) failures.push("l'écran de show n'est pas passé en kiosk");

  // Le bouton « Afficher panneau » a été supprimé (il ajoutait un overlay sur
  // l'écran de show) : on vérifie qu'il n'existe plus du tout, puis on relève
  // tout ce qui reste réellement peint à l'écran en mode kiosk.
  const boutonSupprime = await show.evaluate(() => {
    const restes = document.querySelectorAll("#btn-show-dock, .control-toggle");
    // On masque le dock : sans le bouton supprimé, rien ne doit réapparaître.
    document.getElementById("dock-panel")?.classList.add("is-hidden");
    return restes.length;
  });
  await show.waitForTimeout(500);
  if (boutonSupprime > 0) failures.push(`le bouton « Afficher panneau » existe encore (${boutonSupprime})`);

  // Un runner sans GPU affiche le bandeau de rendu logiciel au-dessus du
  // canvas. On le referme avant de relever l'interface : sa croix doit
  // fonctionner, mais il ne doit pas masquer une vraie régression du show.
  const bandeau = show.locator("#render-warning");
  if (await bandeau.isVisible()) {
    await show.locator("#render-warning-close").click();
    await show.waitForTimeout(100);
    if (await bandeau.isVisible()) failures.push("le bandeau de rendu logiciel ne se referme pas");
  }

  const residuel = await show.evaluate(() => {
    const visibles = [];
    for (const node of document.querySelectorAll("button, input, select, aside, main, .panel, .hud")) {
      if (node.id === "stage" || node.id === "live-stage" || node.id === "debug-overlay") continue;
      let cache = false;
      for (let current = node; current !== null; current = current.parentElement) {
        const style = getComputedStyle(current);
        if (style.display === "none" || style.visibility === "hidden") {
          cache = true;
          break;
        }
      }
      if (!cache && node.getBoundingClientRect().width > 1) visibles.push(node.id || node.className);
    }
    return visibles;
  });
  console.log(
    `lien=${connecte ? "connecté" : "HORS LIGNE"} · kiosk=${kiosk} · ` +
      `interface résiduelle : ${residuel.length === 0 ? "aucune" : residuel.join(", ")}`,
  );
  if (residuel.length > 0) failures.push(`interface encore visible en kiosk : ${residuel.join(", ")}`);

  // ---- premier morceau
  play("Premier Morceau", 65.0);
  await dash.setInputFiles("#file-input", premier);
  const un = await attendShow(dash, "Premier Morceau", show);
  console.log(`1er morceau : ${un.mode} · attendu=${un.attendu} · positions ${un.positions.map((p) => p.toFixed(1)).join(" → ")}`);
  if (un.mode !== "Show calé" || un.attendu !== "Premier Morceau") {
    failures.push(`1er morceau non calé (${un.mode} / ${un.attendu})`);
  }
  if (un.position < 4) failures.push(`1er morceau : position inattendue (${un.position} s)`);
  // Le show calé occupe l'écran de spectacle : le dashboard doit le voir, sinon
  // il reste figé sur « Écran affiché : Dépôt » et l'étape Dépôt surlignée.
  const ecran = await dash.evaluate(() => ({
    ecran: (document.getElementById("prog-screen")?.textContent ?? "").trim(),
    stage: document.getElementById("stage-show")?.className ?? "",
  }));
  console.log(`écran du dashboard : ${ecran.ecran} · ${ecran.stage}`);
  if (ecran.ecran !== "Show") failures.push(`le dashboard reste sur l'écran « ${ecran.ecran} » au lieu de Show`);
  if (!ecran.stage.includes("is-active")) failures.push("l'étape Show n'est pas active dans la chaîne du dashboard");
  const pixelsUn = await pixels(show);

  // ---- deuxième morceau, pendant que le premier show tourne
  play("Second Morceau", 67.0);
  // Le dashboard doit suivre le lecteur dès son annonce, sans attendre
  // l'analyse : il restait sinon figé sur le morceau précédent pendant toute
  // la résolution (mode, morceau attendu, morceau lu et titre du graphe).
  const suiviFin = Date.now() + 6000;
  let attenduSuivant = "";
  let titreSuivant = "";
  while (Date.now() < suiviFin) {
    attenduSuivant = await text(dash, "sync-expected");
    titreSuivant = await text(dash, "track-title");
    if (attenduSuivant === "Second Morceau" && titreSuivant === "Second Morceau") break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  console.log(`suivi du lecteur : attendu=${attenduSuivant || "—"} · titre=${titreSuivant || "—"}`);
  if (attenduSuivant !== "Second Morceau") {
    failures.push(`le dashboard ne suit pas le morceau annoncé (attendu=${attenduSuivant || "—"})`);
  }
  if (titreSuivant !== "Second Morceau") {
    failures.push(`le dashboard garde l'ancien morceau affiché (${titreSuivant || "—"})`);
  }
  await dash.setInputFiles("#file-input", second);
  const deux = await attendShow(dash, "Second Morceau", show);
  console.log(`2e morceau  : ${deux.mode} · attendu=${deux.attendu} · positions ${deux.positions.map((p) => p.toFixed(1)).join(" → ")}`);
  if (deux.mode !== "Show calé" || deux.attendu !== "Second Morceau") {
    failures.push(`2e morceau non calé (${deux.mode} / ${deux.attendu})`);
  }
  if (deux.position < 60) failures.push(`le show n'a pas suivi le 2e morceau (${deux.position} s)`);

  // ---- le show doit continuer à dessiner une image qui change
  const avant = await pixels(show);
  await show.waitForTimeout(1200);
  const apres = await pixels(show);
  console.log(`pixels : ${pixelsUn.lit} allumés → ${avant.lit} → ${apres.lit} · empreintes ${avant.empreinte} → ${apres.empreinte}`);
  if (avant.empreinte === apres.empreinte) failures.push("le canvas ne dessine plus après le 2e morceau");
  if (apres.lit < 50) failures.push(`canvas quasi vide après le 2e morceau (${apres.lit} pixels allumés)`);

  // ---- la capture doit continuer à vivre pendant le show, sinon le panneau
  // « Audio en direct » du dashboard reste figé sur les dernières valeurs.
  // Le visualiseur en barres, lui, doit rester masqué : il se superposerait
  // au spectacle.
  const capture = await show.evaluate(() => {
    const app = window.nightLight;
    const visuel = document.querySelector("#live-stage");
    return {
      ouverte: app.liveCapture !== null,
      messages: app.debugCapture.messages,
      visuelMasque:
        visuel === null || visuel.hasAttribute("hidden") || getComputedStyle(visuel).display === "none",
    };
  });
  console.log(
    `capture pendant le show : ${capture.ouverte ? "ouverte" : "FERMÉE"} · ${capture.messages} messages · ` +
      `visualiseur ${capture.visuelMasque ? "masqué" : "VISIBLE"}`,
  );
  if (!capture.ouverte) failures.push("la capture est coupée pendant le show (panneau audio figé)");
  if (!capture.visuelMasque) failures.push("le visualiseur en barres reste affiché par-dessus le show");
  if ((await text(dash, "audio-rate")) === "capture fermée") {
    failures.push("le dashboard annonce la capture fermée pendant le show");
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
  process.exit(1);
}
console.log("\nDeux morceaux à la suite : tout est vert.");
