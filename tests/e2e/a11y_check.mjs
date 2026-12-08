#!/usr/bin/env node
/**
 * Accessibilité du dashboard et de l'écran de show.
 *
 *   bun run check:a11y
 *
 * Exige un `bun run build` préalable : l'API sert `dist/`. Le contrôle couvre
 * quatre points de l'issue #125 :
 *   - contraste WCAG réel des textes du dashboard (AA normal, AA large) ;
 *   - rôles, libellés et ordre de focus des parties non canvas ;
 *   - blackout clavier `B` depuis le show et depuis le dashboard ;
 *   - avertissement photosensibilité et réduction des flashs réellement actifs.
 *
 * `axe-core` complète les mesures : il vérifie les rôles ARIA, les libellés de
 * formulaires et le contraste qu'il sait résoudre. Ses limites sont documentées
 * dans `docs/accessibility.md`.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { spawnApi, stopApi } from "./api_process.mjs";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const API_PORT = 8836;
const API = `http://127.0.0.1:${API_PORT}`;
const AXE = join(root, "node_modules/axe-core/axe.min.js");

const { loadChromium } = await import("./playwright.mjs");
const chromium = await loadChromium();

const failures = [];
const workspace = mkdtempSync(join(tmpdir(), "night-light-a11y-"));

// `REDUCE_FLASHES=1` prouve que la préférence enregistrée par l'assistant est
// bien relue par l'écran de show, sans rejouer tout l'assistant.
const api = spawnApi(root, API_PORT, {
  SESSION_DIR: join(workspace, "night-light-sessions"),
  ONBOARDING_COMPLETED: "1",
  REDUCE_FLASHES: "1",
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

/** Mesure le contraste réel d'une liste de textes du dashboard. */
const measureContrast = (page) =>
  page.evaluate(() => {
    const parse = (value) => {
      const match = value.match(/rgba?\(([^)]+)\)/);
      if (match === null) return null;
      const parts = match[1].split(",").map((part) => Number(part.trim()));
      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
    };

    const over = (top, bottom) => ({
      r: top.r * top.a + bottom.r * (1 - top.a),
      g: top.g * top.a + bottom.g * (1 - top.a),
      b: top.b * top.a + bottom.b * (1 - top.a),
      a: 1,
    });

    const luminance = ({ r, g, b }) => {
      const canal = (value) => {
        const s = value / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * canal(r) + 0.7152 * canal(g) + 0.0722 * canal(b);
    };

    const ratio = (first, second) => {
      const l1 = luminance(first);
      const l2 = luminance(second);
      const clair = Math.max(l1, l2);
      const sombre = Math.min(l1, l2);
      return (clair + 0.05) / (sombre + 0.05);
    };

    // Remonte les fonds jusqu'au premier opaque (le body est noir), puis
    // compose les couches semi-transparentes du plus bas vers le plus haut.
    const effectiveBackground = (element) => {
      const layers = [];
      for (let node = element; node !== null; node = node.parentElement) {
        const bg = parse(getComputedStyle(node).backgroundColor);
        if (bg !== null && bg.a > 0) {
          layers.push(bg);
          if (bg.a >= 1) break;
        }
      }
      let base = { r: 0, g: 0, b: 0, a: 1 };
      for (let index = layers.length - 1; index >= 0; index -= 1) {
        base = over(layers[index], base);
      }
      return base;
    };

    const visible = (element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return box.width > 1 && box.height > 1 && style.visibility !== "hidden" && style.display !== "none";
    };

    const cibles = [
      ["Titre de la page", "h1"],
      ["Constat de synchronisation", "#title-summary"],
      ["Note sous un panneau", "#panel-source .note"],
      ["Libellé de statut", ".stat-label"],
      ["Valeur de statut", ".stat-value"],
      ["Note de statut", ".stat-note"],
      ["Étiquette de panneau", ".tag"],
      ["Sous-titre de marque", ".brand-text span"],
      ["Lien d'accès rapide", ".topbar-links a"],
      ["Libellé de champ", ".field > span"],
      ["Artiste du morceau", "#track-artist"],
      ["Légende des sections", ".legend span"],
    ];

    const mesures = [];
    for (const [label, selector] of cibles) {
      const element = document.querySelector(selector);
      if (element === null || !visible(element)) continue;
      const style = getComputedStyle(element);
      const fg = parse(style.color);
      if (fg === null) continue;
      const bg = effectiveBackground(element);
      const texte = over(fg, bg);
      const size = Number.parseFloat(style.fontSize);
      const weight = Number(style.fontWeight) || 400;
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      const seuil = large ? 3 : 4.5;
      const value = ratio(texte, bg);
      mesures.push({
        label,
        selector,
        size,
        weight,
        seuil,
        ratio: Math.round(value * 100) / 100,
        pass: value >= seuil,
        couleur: style.color,
        fond: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`,
      });
    }
    return mesures;
  });

/** Éléments focalisables réellement visibles, dans l'ordre du document. */
const focusables = (page) =>
  page.evaluate(() => {
    const selector = "a[href], button, input, select, textarea, [tabindex]";
    const visible = (element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return (
        box.width > 1 &&
        box.height > 1 &&
        style.visibility !== "hidden" &&
        style.display !== "none" &&
        !element.disabled
      );
    };
    const name = (element) => {
      const labelledby = element.getAttribute("aria-labelledby");
      if (labelledby !== null) {
        return labelledby
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
          .join(" ")
          .trim();
      }
      const label = element.getAttribute("aria-label");
      if (label !== null && label.trim() !== "") return label.trim();
      if (element instanceof HTMLInputElement) {
        if (element.labels !== null && element.labels.length > 0) {
          return Array.from(element.labels)
            .map((node) => node.textContent?.trim() ?? "")
            .join(" ")
            .trim();
        }
        if (element.type === "checkbox" || element.type === "radio") {
          return element.closest("label")?.textContent?.trim() ?? "";
        }
      }
      return (element.textContent ?? "").trim() || element.getAttribute("title") || "";
    };
    return Array.from(document.querySelectorAll(selector))
      .filter((element) => element.tabIndex >= 0 && visible(element))
      .map((element) => ({
        id: element.id,
        tag: element.tagName.toLowerCase(),
        tabindex: element.tabIndex,
        nom: name(element),
      }));
  });

let browser = null;

try {
  await waitForApi(`${API}/api/health`);
  browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const pageErrors = [];
  const watch = (page) => page.on("pageerror", (error) => pageErrors.push(String(error).slice(0, 200)));

  const dash = await context.newPage();
  watch(dash);
  await dash.goto(`${API}/dashboard`, { waitUntil: "domcontentloaded" });
  await dash.waitForSelector("#blackout-toggle");
  await dash.waitForTimeout(500);

  // ---- 1. contraste WCAG du dashboard
  const mesures = await measureContrast(dash);
  console.log("Contrastes mesurés (AA : 4.5 texte normal, 3 grands textes) :");
  for (const mesure of mesures) {
    console.log(
      `  ${mesure.pass ? "ok " : "KO "} ${mesure.ratio.toFixed(2)}:1 (seuil ${mesure.seuil}) · ` +
        `${mesure.label} · ${mesure.size}px/${mesure.weight} · ${mesure.couleur} sur ${mesure.fond}`,
    );
    if (!mesure.pass) {
      failures.push(`contraste insuffisant pour « ${mesure.label} » (${mesure.selector}) : ${mesure.ratio}:1 < ${mesure.seuil}`);
    }
  }
  if (mesures.length < 8) failures.push(`trop peu de textes mesurés (${mesures.length})`);

  // ---- 1 bis. contrôles ARIA et libellés via axe-core
  for (const [nom, url] of [
    ["dashboard", "/dashboard"],
    ["assistant", "/bienvenue"],
    ["show", "/"],
  ]) {
    await dash.goto(`${API}${url}`, { waitUntil: "domcontentloaded" });
    await dash.waitForTimeout(800);
    await dash.addScriptTag({ path: AXE });
    const result = await dash.evaluate(async () => {
      return await window.axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      });
    });
    for (const violation of result.violations) {
      const cibles = violation.nodes.map((node) => node.target.join(" ")).join(", ");
      failures.push(
        `axe ${nom} : ${violation.id} (${violation.impact}) sur ${cibles} : ${violation.help}`,
      );
    }
    console.log(
      `axe ${nom} : ${result.violations.length} violation(s) WCAG A/AA, ` +
        `${result.incomplete.length} contrôle(s) non résolu(s)`,
    );
  }

  // ---- 2. rôles, libellés et ordre de focus du dashboard
  await dash.goto(`${API}/dashboard`, { waitUntil: "domcontentloaded" });
  await dash.waitForSelector("#blackout-toggle");
  await dash.waitForTimeout(500);
  const ordre = await focusables(dash);
  const positifs = ordre.filter((element) => element.tabindex > 0);
  if (positifs.length > 0) {
    failures.push(`tabindex positif détecté : ${positifs.map((element) => element.id || element.tag).join(", ")}`);
  }
  const sansNom = ordre.filter((element) => element.nom === "");
  if (sansNom.length > 0) {
    failures.push(`éléments focalisables sans nom accessible : ${sansNom.map((element) => element.id || element.tag).join(", ")}`);
  }
  console.log(
    `focus : ${ordre.length} éléments nommés, ordre = ` +
      `${ordre.slice(0, 6).map((element) => element.id || element.tag).join(" → ")} …`,
  );

  // L'ordre réel des tabulations doit suivre l'ordre du document.
  await dash.evaluate(() => document.body.focus());
  const parcours = [];
  for (let index = 0; index < Math.min(6, ordre.length); index += 1) {
    await dash.keyboard.press("Tab");
    parcours.push(await dash.evaluate(() => document.activeElement?.id ?? ""));
  }
  const attendu = ordre.slice(0, parcours.length).map((element) => element.id);
  if (JSON.stringify(parcours) !== JSON.stringify(attendu)) {
    failures.push(`ordre de tabulation inattendu (${parcours.join(" → ")}) au lieu de (${attendu.join(" → ")})`);
  }

  // Le focus doit rester visible au clavier.
  const focusVisible = await dash.evaluate(() => {
    const element = document.activeElement;
    if (element === null) return null;
    const style = getComputedStyle(element);
    return {
      id: element.id,
      outline: style.outlineStyle,
      largeur: Number.parseFloat(style.outlineWidth),
    };
  });
  if (focusVisible === null || focusVisible.outline === "none" || focusVisible.largeur < 2) {
    failures.push(`focus clavier non visible (${JSON.stringify(focusVisible)})`);
  } else {
    console.log(`focus visible : ${focusVisible.id || "élément"} · contour ${focusVisible.largeur}px ${focusVisible.outline}`);
  }

  // ---- 3. blackout clavier depuis le dashboard
  await dash.evaluate(() => document.body.focus());
  const etatBlackout = () =>
    dash.evaluate(() => document.getElementById("blackout-toggle")?.getAttribute("aria-pressed"));
  if ((await etatBlackout()) === "true") {
    await dash.keyboard.press("b");
    await dash.waitForTimeout(150);
  }
  await dash.keyboard.press("b");
  await dash.waitForTimeout(150);
  const dashOn = await dash.evaluate(() => ({
    presse: document.getElementById("blackout-toggle")?.getAttribute("aria-pressed"),
    libelle: document.getElementById("blackout-toggle-label")?.textContent?.trim() ?? "",
  }));
  await dash.keyboard.press("b");
  await dash.waitForTimeout(150);
  const dashOff = await etatBlackout();
  if (dashOn.presse !== "true" || !/on/i.test(dashOn.libelle)) {
    failures.push(`la touche B n'active pas le blackout du dashboard (${JSON.stringify(dashOn)})`);
  }
  if (dashOff !== "false") failures.push("la touche B ne désactive pas le blackout du dashboard");
  console.log(`blackout dashboard : B allume=${dashOn.presse} (${dashOn.libelle}) puis éteint=${dashOff}`);

  // ---- 3 bis. blackout clavier depuis le show
  const show = await context.newPage();
  watch(show);
  await show.goto(`${API}/`, { waitUntil: "domcontentloaded" });
  await show.waitForFunction(() => typeof window.nightLight !== "undefined");
  await show.waitForTimeout(300);
  await show.keyboard.press("b");
  await show.waitForTimeout(150);
  const showOn = await show.evaluate(() => ({
    blackout: window.nightLight.settings.blackout,
    case: document.getElementById("chk-blackout")?.checked ?? null,
  }));
  await show.keyboard.press("b");
  await show.waitForTimeout(150);
  const showOff = await show.evaluate(() => window.nightLight.settings.blackout);
  if (showOn.blackout !== true || showOn.case !== true) {
    failures.push(`la touche B n'active pas le blackout du show (${JSON.stringify(showOn)})`);
  }
  if (showOff !== false) failures.push("la touche B ne rétablit pas la lumière du show");
  console.log(`blackout show : B allume=${showOn.blackout}/${showOn.case} puis éteint=${showOff}`);

  // ---- 4. avertissement photosensibilité et réduction des flashs
  const onboarding = await context.newPage();
  watch(onboarding);
  await onboarding.goto(`${API}/bienvenue`, { waitUntil: "domcontentloaded" });
  await onboarding.waitForSelector("#reduce-flashes");
  const securite = await onboarding.evaluate(() => ({
    texte: document.body.textContent ?? "",
    reduction: document.getElementById("reduce-flashes") !== null,
  }));
  if (!/sensibles aux lumières clignotantes/i.test(securite.texte)) {
    failures.push("l'avertissement photosensibilité est absent de l'assistant");
  }
  if (!securite.reduction) failures.push("la case « Réduire les flashs » est absente de l'assistant");
  if (!/blackout/i.test(securite.texte) || !/\bB\b/.test(securite.texte)) {
    failures.push("l'assistant ne mentionne plus le blackout clavier B");
  }

  const noflash = await show.evaluate(() => ({
    case: document.getElementById("chk-noflash")?.checked ?? null,
    actif: window.nightLight.noflash,
  }));
  if (noflash.case !== true || noflash.actif !== true) {
    failures.push(`la réduction des flashs enregistrée n'est pas appliquée au show (${JSON.stringify(noflash)})`);
  }
  console.log(`photosensibilité : avertissement et case présents, flashs réduits appliqués (${noflash.actif})`);

  if (pageErrors.length > 0) failures.push(`erreurs page : ${pageErrors.slice(0, 4).join(" | ")}`);
} catch (error) {
  failures.push(`exception : ${error instanceof Error ? error.stack : String(error)}`);
} finally {
  if (browser !== null) await browser.close().catch(() => {});
  stopApi(api);
}

if (failures.length > 0) {
  console.error("\nÉCHECS :");
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log("\nAccessibilité du dashboard et du show : tout est vert.");
