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
  createConsoleState,
  setChannel,
  setFixtureLevel,
  setMaster,
  writeUniverse,
  type ConsoleChannel,
  type ConsoleState,
} from "./console";
import { CATEGORY_LABELS, FUNCTION_LABELS } from "./labels";
import { hydrateDmxState } from "../shared/dmxState";

/** Le statut du transport est relu deux fois par seconde, comme au setup. */
const STATUS_INTERVAL_MS = 500;
const ROLE_LABELS: Record<string, string> = {
  ambiance: "ambiance",
  accent: "accent",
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
const takeButton = byId<HTMLButtonElement>("take");
const releaseButton = byId<HTMLButtonElement>("release");
const blackoutButton = byId<HTMLButtonElement>("blackout");
const resetButton = byId<HTMLButtonElement>("reset");
const reloadButton = byId<HTMLButtonElement>("reload");
const monitor = byId<HTMLCanvasElement>("universe-monitor");
const extentTag = byId("extent-tag");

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
const levelInputs = new Map<string, HTMLInputElement>();
const levelOutputs = new Map<string, HTMLOutputElement>();

/* --------------------------------------------------------------- Transport */

/** Prend la main sur la salle, en déclarant l'étendue du patch. */
function takeControl(): void {
  if (owning) return;
  owning = true;
  dirty = true;
  transport.setExtent(universeExtent(patch));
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
}

setInterval(updateStatus, STATUS_INTERVAL_MS);

/* -------------------------------------------------------------------- Rendu */

/** Reconstruit les cartes depuis le patch et l'état courant de la console. */
function renderFixtures(): void {
  channelInputs.clear();
  channelOutputs.clear();
  levelInputs.clear();
  levelOutputs.clear();
  fixturesEl.replaceChildren();
  emptyEl.hidden = patch.fixtures.length > 0;

  for (const fixture of patch.fixtures) {
    const consoleFixture = state.fixtures.find((entry) => entry.id === fixture.id);
    if (consoleFixture === undefined) continue;
    fixturesEl.append(renderFixture(fixture, consoleFixture.channels));
  }

  masterInput.value = String(Math.round(state.master * 100));
  masterReadout.textContent = `${Math.round(state.master * 100)} %`;
  const extent = universeExtent(patch);
  extentTag.textContent = `${extent} ${extent > 1 ? "canaux" : "canal"}`;
}

function renderFixture(fixture: Fixture, channels: readonly ConsoleChannel[]): HTMLElement {
  const card = document.createElement("article");
  card.className = "fixture";
  card.dataset.fixtureId = fixture.id;

  const head = document.createElement("header");
  head.className = "fixture-head";

  const title = document.createElement("div");
  title.className = "fixture-title";
  const heading = document.createElement("h2");
  heading.textContent = fixture.name;
  const meta = document.createElement("span");
  meta.className = "fixture-meta";
  meta.textContent = `${CATEGORY_LABELS[fixture.category]} · ${ROLE_LABELS[fixture.role ?? "ambiance"] ?? "ambiance"} · ${addressRangeText(fixture)}`;
  title.append(heading, meta);

  head.append(title, renderLevel(fixture.id));

  const faders = document.createElement("div");
  faders.className = "faders";
  for (const channel of channels) faders.append(renderFader(fixture.id, channel));

  card.append(head, faders);
  return card;
}

/** Niveau de l'appareil, en pourcentage : une prise en main rapide. */
function renderLevel(fixtureId: string): HTMLElement {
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
  input.setAttribute("aria-label", "Niveau de l'appareil");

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
function renderFader(fixtureId: string, channel: ConsoleChannel): HTMLElement {
  const label = document.createElement("label");
  label.className = "fader";
  label.dataset.fn = channel.fn;

  const head = document.createElement("span");
  head.className = "fader-head";
  const name = document.createElement("b");
  name.textContent = FUNCTION_LABELS[channel.fn];
  const address = document.createElement("span");
  address.textContent = `canal ${channel.address}`;
  head.append(name, address);

  const input = document.createElement("input");
  input.type = "range";
  input.min = String(channel.min);
  input.max = String(channel.max);
  input.step = "1";
  input.value = String(channel.value);
  input.setAttribute("aria-label", `${FUNCTION_LABELS[channel.fn]}, canal ${channel.address}`);

  const output = document.createElement("output");
  output.textContent = String(channel.value);

  const key = `${fixtureId}:${channel.address}`;
  input.addEventListener("input", () => {
    output.textContent = input.value;
    if (setChannel(state, fixtureId, channel.address, Number(input.value))) {
      dirty = true;
      ensureControl();
    }
  });

  channelInputs.set(key, input);
  channelOutputs.set(key, output);
  label.append(head, input, output);
  return label;
}

/** Réécrit les curseurs depuis l'état, après un « tout à zéro ». */
function syncInputs(): void {
  masterInput.value = String(Math.round(state.master * 100));
  masterReadout.textContent = `${Math.round(state.master * 100)} %`;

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
      if (output !== undefined) output.textContent = String(channel.value);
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
  monitorContext.fillStyle = "#171717";
  monitorContext.fillRect(0, 0, width, height);

  const extent = Math.min(UNIVERSE_SIZE, Math.max(1, universeExtent(patch)));
  const barWidth = width / extent;
  monitorContext.fillStyle = "#6fc3ff";
  for (let index = 0; index < extent; index += 1) {
    const value = universe[index] ?? 0;
    if (value === 0) continue;
    const barHeight = (value / 255) * (height - 2);
    monitorContext.fillRect(
      index * barWidth,
      height - barHeight,
      Math.max(1, barWidth - 0.5),
      barHeight,
    );
  }
}

/* ------------------------------------------------------------------ Boucle */

/**
 * Compose l'univers à chaque changement.
 *
 * Le transport se charge du rythme : il n'accepte qu'une trame toutes les
 * 25 ms. Inutile de renvoyer un univers identique, le serveur maintient le
 * dernier reçu à 40 Hz.
 */
function pump(): void {
  if (!dirty) return;
  dirty = false;
  writeUniverse(state, universe);
  if (blackout) universe.fill(0);
  drawMonitor();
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
    dirty = true;
    ensureControl();
  }
});

takeButton.addEventListener("click", () => takeControl());
releaseButton.addEventListener("click", () => releaseControl());

blackoutButton.addEventListener("click", () => {
  blackout = !blackout;
  blackoutButton.setAttribute("aria-pressed", String(blackout));
  blackoutButton.textContent = blackout ? "Noir actif" : "Noir";
  dirty = true;
  // Un noir doit couper la lumière maintenant : la console prend la main.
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
  blackoutButton.textContent = "Noir";
  renderFixtures();
  dirty = true;
  if (owning) transport.setExtent(universeExtent(patch));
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
