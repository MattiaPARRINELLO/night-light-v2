/**
 * Console DMX manuelle (`/controler-dmx`).
 *
 * La page est un pupitre : elle ne connaît ni musique ni analyse, elle lit le
 * patch, affiche un fader par canal et pousse l'univers tel qu'elle le compose.
 * Le serveur la déclare `manual`, ce qui lui permet de prendre le câble au show
 * ; le show revient ensuite de lui-même dès que la console rend la main.
 *
 * Le calcul des valeurs vit dans `console.ts`, pur et testé. Ici, uniquement du
 * DOM, un transport et une boucle d'affichage.
 */

import { PATCH_STORAGE_KEY, UNIVERSE_SIZE, loadPatch, universeExtent } from "../core/dmx/patch";
import { DmxTransport } from "../core/dmx/transport";
import type { Fixture, Patch } from "../core/dmx/types";
import {
  STROBE_FADER_NOTE,
  createConsoleState,
  setChannel,
  setFixtureLevel,
  setMaster,
  strobeFaderLabel,
  writeUniverse,
  type ConsoleChannel,
  type ConsoleState,
} from "./console";
import { CATEGORY_LABELS, FUNCTION_LABELS } from "./labels";
import { hydrateDmxState } from "../shared/dmxState";
import type { ChannelFunction } from "../core/dmx/types";

/** Le statut du transport est relu deux fois par seconde, comme au setup. */
const STATUS_INTERVAL_MS = 500;
const ROLE_LABELS: Record<string, string> = {
  ambiance: "ambiance",
  accent: "accent",
};

/** Couleur de chaque fonction, reprise à l'identique par le CSS des faders. */
const FADER_COLORS: Record<ChannelFunction, string> = {
  pan: "#8a8f96",
  "pan-fin": "#8a8f96",
  tilt: "#8a8f96",
  "tilt-fin": "#8a8f96",
  dimmer: "#e8e8e8",
  strobe: "#f5a524",
  vitesse: "#f5a524",
  rouge: "#ff4d5e",
  vert: "#3fc07a",
  bleu: "#4aa8ff",
  blanc: "#f2f2f2",
  couleur: "#b06fdc",
  gobo: "#b06fdc",
  prisme: "#b06fdc",
  zoom: "#6fc3ff",
  macro: "#b06fdc",
  reset: "#ff4d5e",
  reserve: "#5a6068",
};

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`élément #${id} absent de controler-dmx.html`);
  return node as T;
}

const statusEl = byId("console-status");
const fixturesEl = byId("fixtures");
const emptyEl = byId("console-empty");
const masterInput = byId<HTMLInputElement>("master");
const masterReadout = byId("master-readout");
const masterFill = byId("master-fill");
const takeButton = byId<HTMLButtonElement>("take");
const releaseButton = byId<HTMLButtonElement>("release");
const blackoutButton = byId<HTMLButtonElement>("blackout");
const resetButton = byId<HTMLButtonElement>("reset");
const reloadButton = byId<HTMLButtonElement>("reload");
const monitor = byId<HTMLCanvasElement>("universe-monitor");
const extentTag = byId("extent-tag");
const lcdOutput = byId("lcd-output");
const lcdChannels = byId("lcd-channels");
const lcdBanks = byId("lcd-banks");

// Le setup durable arrive du serveur avant la première lecture du patch : le
// profil du navigateur est temporaire, donc `localStorage` est vide au départ.
await hydrateDmxState();

let patch: Patch = loadPatch();
let state: ConsoleState = createConsoleState(patch);
const universe = new Uint8Array(UNIVERSE_SIZE);
// Console manuelle : le serveur la laisse prendre la main sur le show.
const transport = new DmxTransport({ source: "manual" });
/** Vrai quand la console a pris le câble (ou tente de le reprendre). */
let owning = false;
let blackout = false;
/** Une valeur a changé : la prochaine image recalculera l'univers. */
let dirty = true;

/** Entrées par `${appareil}:${adresse}`, pour resynchroniser sans reconstruire. */
const channelInputs = new Map<string, HTMLInputElement>();
const channelOutputs = new Map<string, HTMLOutputElement>();
const channelFills = new Map<string, HTMLElement>();
const levelInputs = new Map<string, HTMLInputElement>();
const levelOutputs = new Map<string, HTMLOutputElement>();
/** Couleur du canal par adresse, pour que le moniteur parle le même langage. */
const channelColors = new Map<number, string>();

/* --------------------------------------------------------------- Transport */

/**
 * Prend la main sur la salle.
 *
 * La console envoie l'univers complet, comme la page de setup : certains
 * appareils ne réagissent pas correctement à une trame courte, et c'est le
 * chemin qui est vérifié au câble. Le serveur, lui, n'écrit que ce qu'il reçoit.
 */
function takeControl(): void {
  if (owning) return;
  owning = true;
  dirty = true;
  transport.connect(patch.transport);
  takeButton.hidden = true;
  releaseButton.hidden = false;
  updateStatus();
}

/** Éteint la salle puis rend la main au show. */
function releaseControl(): void {
  if (!owning) return;
  owning = false;
  // `close()` envoie le blackout : la sortie sûre est toujours l'extinction.
  transport.close();
  takeButton.hidden = false;
  releaseButton.hidden = true;
  updateStatus();
}

function ensureControl(): void {
  if (!owning) takeControl();
}

/** Libellé du statut : veille, connexion, prise de main ou erreur du câble. */
function statusText(): string {
  if (!owning) return "en veille";
  const status = transport.status;
  if (status.error !== "") return status.error;
  if (!status.connected) return "connexion…";
  return `aux commandes · ${status.fps} Hz`;
}

function updateStatus(): void {
  const text = statusText();
  statusEl.textContent = text;
  statusEl.title = text;
  const status = transport.status;
  // LED du pupitre : repose, en ligne, ou quelque chose à comprendre.
  statusEl.dataset.state = !owning
    ? "idle"
    : status.error !== "" || !status.connected
      ? "warn"
      : "ok";
}

setInterval(updateStatus, STATUS_INTERVAL_MS);

/* -------------------------------------------------------------------- Rendu */

/** Reconstruit les cartes depuis le patch et l'état courant de la console. */
function renderFixtures(): void {
  channelInputs.clear();
  channelOutputs.clear();
  channelFills.clear();
  levelInputs.clear();
  levelOutputs.clear();
  channelColors.clear();
  fixturesEl.replaceChildren();
  emptyEl.hidden = patch.fixtures.length > 0;

  for (const [index, fixture] of patch.fixtures.entries()) {
    for (const channel of fixture.channels) {
      channelColors.set(channel.address, FADER_COLORS[channel.fn]);
    }
    const consoleFixture = state.fixtures.find((entry) => entry.id === fixture.id);
    if (consoleFixture === undefined) continue;
    fixturesEl.append(renderFixture(fixture, consoleFixture.channels, index));
  }

  masterInput.value = String(Math.round(state.master * 100));
  masterReadout.textContent = `${Math.round(state.master * 100)} %`;
  setFill(masterFill, state.master * 100);
  const extent = universeExtent(patch);
  extentTag.textContent = `${extent} ${extent > 1 ? "canaux" : "canal"}`;
  lcdOutput.textContent = patch.transport.protocol === "udmx" ? "uDMX" : "Open DMX";
  lcdChannels.textContent = String(extent);
  lcdBanks.textContent = String(patch.fixtures.length);
}

/** Hauteur du remplissage d'un fader, en pourcentage de sa course. */
function setFill(fill: HTMLElement, percent: number): void {
  fill.style.height = `${Math.min(100, Math.max(0, percent))}%`;
}

/** Position d'un canal dans sa course, 0 à 100. */
function channelPercent(channel: ConsoleChannel): number {
  const span = channel.max - channel.min;
  return span <= 0 ? 0 : ((channel.value - channel.min) / span) * 100;
}

function renderFixture(
  fixture: Fixture,
  channels: readonly ConsoleChannel[],
  index: number,
): HTMLElement {
  const card = document.createElement("article");
  card.className = "bank";
  card.dataset.fixtureId = fixture.id;
  card.dataset.role = fixture.role ?? "ambiance";

  const head = document.createElement("header");
  head.className = "bank-head";

  const title = document.createElement("div");
  title.className = "bank-title";
  const bankIndex = document.createElement("span");
  bankIndex.className = "bank-index";
  bankIndex.textContent = `Bank ${String(index + 1).padStart(2, "0")}`;
  const heading = document.createElement("h2");
  heading.textContent = fixture.name;
  const meta = document.createElement("span");
  meta.className = "bank-meta";
  const hiddenChannels = fixture.channels.length - channels.length;
  const faderText = `${channels.length} ${channels.length > 1 ? "faders affichés" : "fader affiché"}`;
  const hiddenText =
    hiddenChannels > 0
      ? `, ${hiddenChannels} ${hiddenChannels > 1 ? "canaux réservés ou reset masqués" : "canal réservé ou reset masqué"}`
      : "";
  meta.textContent = `${CATEGORY_LABELS[fixture.category]} · ${ROLE_LABELS[fixture.role ?? "ambiance"] ?? "ambiance"} · ${addressRangeText(fixture)} · ${faderText}${hiddenText}`;
  title.append(bankIndex, heading, meta);

  head.append(title, renderLevel(fixture.id, fixture.name));

  const faders = document.createElement("div");
  faders.className = "faders";
  for (const channel of channels) faders.append(renderFader(fixture.id, fixture.name, channel));

  const hint = document.createElement("p");
  hint.className = "faders-hint";
  if (channels.length > 9) hint.classList.add("is-wide");
  hint.textContent = "Fais défiler les faders horizontalement pour voir tous les canaux.";

  if (channels.length > 5) card.append(head, faders, hint);
  else card.append(head, faders);
  return card;
}

/** Niveau de l'appareil, en pourcentage : une prise en main rapide. */
function renderLevel(fixtureId: string, fixtureName: string): HTMLElement {
  const label = document.createElement("label");
  label.className = "level";
  label.textContent = "Niveau";

  const input = document.createElement("input");
  input.type = "range";
  input.min = "0";
  input.max = "100";
  input.step = "1";
  const fixture = state.fixtures.find((entry) => entry.id === fixtureId);
  input.value = String(Math.round((fixture?.level ?? 1) * 100));
  input.setAttribute("aria-label", `Niveau de ${fixtureName}`);

  const output = document.createElement("output");
  output.textContent = `${input.value} %`;

  input.addEventListener("input", () => {
    output.textContent = `${input.value} %`;
    if (setFixtureLevel(state, fixtureId, Number(input.value) / 100)) {
      dirty = true;
      ensureControl();
    }
  });

  levelInputs.set(fixtureId, input);
  levelOutputs.set(fixtureId, output);
  label.append(input, output);
  return label;
}

/** Un fader de canal, borné par les min/max du patch. */
function renderFader(fixtureId: string, fixtureName: string, channel: ConsoleChannel): HTMLElement {
  const label = document.createElement("label");
  label.className = "fader";
  label.dataset.fn = channel.fn;

  const isStrobe = channel.fn === "strobe";
  const head = document.createElement("span");
  head.className = "fader-name";
  head.textContent = FUNCTION_LABELS[channel.fn];
  const address = document.createElement("span");
  address.className = "fader-address";
  address.textContent = `CH ${channel.address}`;
  head.append(address);
  if (isStrobe) {
    const note = document.createElement("span");
    note.className = "fader-note";
    note.textContent = "vitesse";
    head.append(note);
  }

  const body = document.createElement("span");
  body.className = "fader-body";
  const rail = document.createElement("span");
  rail.className = "fader-rail";
  rail.setAttribute("aria-hidden", "true");
  const fill = document.createElement("span");
  fill.className = "fader-fill";
  fill.setAttribute("aria-hidden", "true");
  setFill(fill, channelPercent(channel));

  const input = document.createElement("input");
  input.type = "range";
  input.min = String(channel.min);
  input.max = String(channel.max);
  input.step = "1";
  input.value = String(channel.value);
  input.setAttribute(
    "aria-label",
    isStrobe
      ? `${FUNCTION_LABELS[channel.fn]} du canal ${channel.address}, ${fixtureName}, vitesse en hertz, 0 à 7 allumé fixe`
      : `${FUNCTION_LABELS[channel.fn]} du canal ${channel.address}, ${fixtureName}`,
  );
  body.append(rail, fill, input);

  const output = document.createElement("output");
  output.textContent = isStrobe ? strobeFaderLabel(channel.value) : String(channel.value);
  if (isStrobe) {
    output.title = STROBE_FADER_NOTE;
    label.title = STROBE_FADER_NOTE;
  }

  const key = `${fixtureId}:${channel.address}`;
  input.addEventListener("input", () => {
    const value = Number(input.value);
    output.textContent = isStrobe ? strobeFaderLabel(value) : input.value;
    if (setChannel(state, fixtureId, channel.address, value)) {
      setFill(fill, channelPercent(channel));
      dirty = true;
      ensureControl();
    }
  });

  channelInputs.set(key, input);
  channelOutputs.set(key, output);
  channelFills.set(key, fill);
  label.append(head, body, output);
  return label;
}

/** Réécrit les curseurs depuis l'état, après un « tout à zéro ». */
function syncInputs(): void {
  masterInput.value = String(Math.round(state.master * 100));
  masterReadout.textContent = `${Math.round(state.master * 100)} %`;
  setFill(masterFill, state.master * 100);

  for (const fixture of state.fixtures) {
    const level = levelInputs.get(fixture.id);
    if (level !== undefined) {
      level.value = String(Math.round(fixture.level * 100));
      const output = levelOutputs.get(fixture.id);
      if (output !== undefined) output.textContent = `${level.value} %`;
    }
    for (const channel of fixture.channels) {
      const key = `${fixture.id}:${channel.address}`;
      const input = channelInputs.get(key);
      if (input !== undefined) input.value = String(channel.value);
      const output = channelOutputs.get(key);
      if (output !== undefined) {
        output.textContent =
          channel.fn === "strobe" ? strobeFaderLabel(channel.value) : String(channel.value);
      }
      const fill = channelFills.get(key);
      if (fill !== undefined) setFill(fill, channelPercent(channel));
    }
  }
}

/** Étiquette d'adresses : « canaux 1 à 4 » ou « canal 7 ». */
function addressRangeText(fixture: Fixture): string {
  const addresses = fixture.channels.map((channel) => channel.address);
  if (addresses.length === 0) return "aucun canal";
  const first = Math.min(...addresses);
  const last = Math.max(...addresses);
  return first === last ? `canal ${first}` : `canaux ${first} à ${last}`;
}

/* ----------------------------------------------------------------- Moniteur */

const monitorContext = monitor.getContext("2d");

/** Peint une barre par canal utile : c'est l'univers réellement envoyé. */
function drawMonitor(): void {
  if (monitorContext === null) return;
  const { width, height } = monitor;
  monitorContext.fillStyle = "#05070a";
  monitorContext.fillRect(0, 0, width, height);

  const extent = Math.min(UNIVERSE_SIZE, Math.max(1, universeExtent(patch)));
  const barWidth = width / extent;
  for (let index = 0; index < extent; index += 1) {
    const value = universe[index] ?? 0;
    if (value === 0) continue;
    // Chaque barre reprend la couleur de son fader : rouge reste rouge.
    monitorContext.fillStyle = channelColors.get(index + 1) ?? "#6fc3ff";
    const barHeight = (value / 255) * (height - 3);
    monitorContext.fillRect(
      index * barWidth,
      height - barHeight,
      Math.max(1, barWidth - 0.5),
      barHeight,
    );
  }

  // Ligne de sol : sans elle, un canal à zéro se confond avec le fond.
  monitorContext.fillStyle = "#23282e";
  monitorContext.fillRect(0, height - 1, width, 1);
}

/* ------------------------------------------------------------------ Boucle */

/**
 * Compose l'univers à chaque changement, et le rafraîchit en continu.
 *
 * Le transport n'accepte qu'une trame toutes les 25 ms : une valeur arrivée
 * juste après un envoi serait perdue si on ne renvoyait que sur changement. On
 * réémet donc l'univers courant à chaque image, le transport se charge du
 * rythme. Le serveur, lui, maintient de toute façon le dernier univers reçu.
 */
function pump(): void {
  if (dirty) {
    dirty = false;
    writeUniverse(state, universe);
    if (blackout) universe.fill(0);
    drawMonitor();
  }
  if (owning) transport.send(universe);
}

function loop(): void {
  pump();
  requestAnimationFrame(loop);
}

/* ----------------------------------------------------------------- Commandes */

masterInput.addEventListener("input", () => {
  masterReadout.textContent = `${masterInput.value} %`;
  if (setMaster(state, Number(masterInput.value) / 100)) {
    setFill(masterFill, state.master * 100);
    dirty = true;
    ensureControl();
  }
});

takeButton.addEventListener("click", () => takeControl());
releaseButton.addEventListener("click", () => releaseControl());

blackoutButton.addEventListener("click", () => {
  blackout = !blackout;
  blackoutButton.setAttribute("aria-pressed", String(blackout));
  blackoutButton.textContent = blackout ? "Blackout actif" : "Blackout";
  dirty = true;
  // Un blackout doit couper la lumière maintenant : la console prend la main.
  if (blackout) ensureControl();
});

resetButton.addEventListener("click", () => {
  state = createConsoleState(patch);
  syncInputs();
  dirty = true;
});

reloadButton.addEventListener("click", () => {
  loadPatchIntoConsole();
});

/** Patch changé ailleurs, ou rechargé à la main : la console suit. */
function loadPatchIntoConsole(): void {
  patch = loadPatch();
  state = createConsoleState(patch);
  blackout = false;
  blackoutButton.setAttribute("aria-pressed", "false");
  blackoutButton.textContent = "Blackout";
  renderFixtures();
  dirty = true;
}

window.addEventListener("storage", (event) => {
  if (event.key === PATCH_STORAGE_KEY || event.key === null) loadPatchIntoConsole();
});

// Fermer la page ne doit jamais laisser la salle allumée sur un dernier fader.
window.addEventListener("pagehide", () => {
  if (owning) transport.close();
});

renderFixtures();
updateStatus();
requestAnimationFrame(loop);
document.body.dataset.consoleReady = "true";
