/**
 * Page `/strobe` : calibrage rapide de la courbe strobe d'un appareil.
 *
 * Elle prend la main sur le câble DMX comme la console manuelle, allume
 * l'appareil choisi en blanc et envoie la valeur DMX demandée sur son canal
 * strobe. L'utilisateur mesure les fréquences en vidéo ralentie, les saisit,
 * puis copie la table générée dans `src/core/dmx/strobe.ts`.
 */

import { loadPatch } from "../core/dmx/patch";
import {
  strobeCalibrationFor,
  strobeDmxFrequencyHz,
  type StrobeCalibrationPoint,
} from "../core/dmx/strobe";
import { DmxTransport } from "../core/dmx/transport";
import type { Fixture } from "../core/dmx/types";
import { hydrateDmxState, installDmxPersistence } from "../shared/dmxState";
import { buildStrobeCurveSnippet, slowedVideoHz, strobeTestUniverse } from "./strobe-tool";

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`élément absent : ${id}`);
  return element as T;
}

const fixtureSelect = byId<HTMLSelectElement>("fixture");
const toggleButton = byId<HTMLButtonElement>("toggle");
const blackoutButton = byId<HTMLButtonElement>("blackout");
const statusEl = byId<HTMLParagraphElement>("status");
const dmxValueEl = byId<HTMLSpanElement>("dmx-value");
const dmxRange = byId<HTMLInputElement>("dmx-range");
const dmxNumber = byId<HTMLInputElement>("dmx-number");
const minusButton = byId<HTMLButtonElement>("minus");
const plusButton = byId<HTMLButtonElement>("plus");
const presetsEl = byId<HTMLDivElement>("presets");
const freqCurrentEl = byId<HTMLDivElement>("freq-current");
const calcFlashes = byId<HTMLInputElement>("calc-flashes");
const calcDuration = byId<HTMLInputElement>("calc-duration");
const calcFactor = byId<HTMLInputElement>("calc-factor");
const calcButton = byId<HTMLButtonElement>("calc");
const calcUseButton = byId<HTMLButtonElement>("calc-use");
const calcResult = byId<HTMLParagraphElement>("calc-result");
const addPointButton = byId<HTMLButtonElement>("add-point");
const copyButton = byId<HTMLButtonElement>("copy");
const copyStatus = byId<HTMLSpanElement>("copy-status");
const pointsBody = byId<HTMLTableSectionElement>("points");
const snippetEl = byId<HTMLPreElement>("snippet");

const PRESETS = [8, 16, 32, 64, 96, 128, 160, 192, 224, 255];

interface Row {
  dmx: number;
  hz: string;
}

installDmxPersistence();
await hydrateDmxState();
const patch = loadPatch();
const candidates = patch.fixtures.filter((fixture) =>
  fixture.channels.some((channel) => channel.fn === "strobe"),
);
const ordered = [
  ...candidates.filter((fixture) => fixture.category === "lyre"),
  ...candidates.filter((fixture) => fixture.category !== "lyre"),
];

let selected: Fixture | undefined = ordered[0];
let currentDmx = 128;
let active = false;
let timer: number | null = null;
let lastCalcHz = 0;
const rows: Row[] = PRESETS.map((dmx) => ({ dmx, hz: "" }));
const transport = new DmxTransport({ source: "manual" });

function selectedFixture(): Fixture | undefined {
  return selected;
}

function calibration(): readonly StrobeCalibrationPoint[] {
  return strobeCalibrationFor(selectedFixture()?.category);
}

function constantName(): string {
  return selectedFixture()?.category === "lyre" ? "LYRE_STROBE_CALIBRATION" : "STROBE_CALIBRATION";
}

function sendFrame(): void {
  const fixture = selectedFixture();
  if (!active || fixture === undefined) return;
  transport.send(strobeTestUniverse(fixture, currentDmx));
}

function refreshStatus(): void {
  if (ordered.length === 0) {
    statusEl.textContent = "Aucun appareil avec canal strobe dans le patch.";
    statusEl.className = "status warn";
    return;
  }
  const fixture = selectedFixture();
  const label = fixture === undefined ? "aucun appareil" : `${fixture.name} · ${fixture.category}`;
  if (!active) {
    statusEl.textContent = `${label} · inactif, règle une valeur puis Allumer.`;
    statusEl.className = "status";
    return;
  }
  const state = transport.status;
  if (state.error !== "") {
    statusEl.textContent = `${label} · ${state.error}`;
    statusEl.className = "status warn";
    return;
  }
  statusEl.textContent = state.connected
    ? `${label} · allumé, ${state.fps} i/s vers ${state.device === "" ? "port auto" : state.device}`
    : `${label} · connexion…`;
  statusEl.className = state.connected ? "status ok" : "status";
}

function updateFrequency(): void {
  const fixture = selectedFixture();
  const hz = strobeDmxFrequencyHz(currentDmx, calibration());
  const note = fixture === undefined ? "" : `courbe ${fixture.category === "lyre" ? "lyre" : "wash"} actuelle`;
  freqCurrentEl.textContent =
    currentDmx < 8
      ? `allumé fixe (DMX ${currentDmx}) · ${note}`
      : `≈ ${hz.toFixed(2).replace(".", ",")} Hz · ${note}`;
}

function refreshSnippet(): void {
  const points: StrobeCalibrationPoint[] = [];
  for (const row of rows) {
    const hz = Number(row.hz.replace(",", "."));
    if (Number.isFinite(hz) && hz > 0) points.push({ dmx: row.dmx, hz });
  }
  snippetEl.textContent = buildStrobeCurveSnippet(points, constantName());
}

function setDmx(value: number): void {
  currentDmx = Math.max(0, Math.min(255, Math.round(Number.isFinite(value) ? value : 0)));
  dmxValueEl.textContent = String(currentDmx);
  dmxRange.value = String(currentDmx);
  dmxNumber.value = String(currentDmx);
  updateFrequency();
  if (active) sendFrame();
}

function start(): void {
  if (ordered.length === 0 || active) return;
  active = true;
  transport.connect(patch.transport);
  sendFrame();
  timer = window.setInterval(sendFrame, 25);
  toggleButton.textContent = "Éteindre";
  refreshStatus();
}

function stop(): void {
  active = false;
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
  transport.close();
  toggleButton.textContent = "Allumer / tester";
  refreshStatus();
}

function renderFixtures(): void {
  fixtureSelect.innerHTML = "";
  for (const fixture of ordered) {
    const option = document.createElement("option");
    option.value = fixture.id;
    option.textContent = `${fixture.name} · ${fixture.category}`;
    fixtureSelect.append(option);
  }
  if (selected !== undefined) fixtureSelect.value = selected.id;
  if (ordered.length === 0) {
    fixtureSelect.disabled = true;
    toggleButton.disabled = true;
    blackoutButton.disabled = true;
  }
}

function renderPresets(): void {
  presetsEl.innerHTML = "";
  for (const value of PRESETS) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = String(value);
    button.addEventListener("click", () => setDmx(value));
    presetsEl.append(button);
  }
}

function renderPoints(): void {
  pointsBody.innerHTML = "";
  rows.forEach((row, index) => {
    const tr = document.createElement("tr");
    const dmxCell = document.createElement("td");
    const dmxInput = document.createElement("input");
    dmxInput.type = "number";
    dmxInput.min = "0";
    dmxInput.max = "255";
    dmxInput.value = String(row.dmx);
    dmxInput.addEventListener("input", () => {
      row.dmx = Math.max(0, Math.min(255, Math.round(Number(dmxInput.value) || 0)));
      refreshSnippet();
    });
    dmxCell.append(dmxInput);

    const actionCell = document.createElement("td");
    const testButton = document.createElement("button");
    testButton.type = "button";
    testButton.textContent = "Tester";
    testButton.addEventListener("click", () => {
      const dmx = Math.max(0, Math.min(255, Math.round(row.dmx)));
      setDmx(dmx);
      if (!active) start();
    });
    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.textContent = "×";
    removeButton.title = "Retirer ce point";
    removeButton.addEventListener("click", () => {
      rows.splice(index, 1);
      renderPoints();
      refreshSnippet();
    });
    actionCell.append(testButton, " ", removeButton);

    const hzCell = document.createElement("td");
    const hzInput = document.createElement("input");
    hzInput.type = "number";
    hzInput.step = "0.01";
    hzInput.className = "hz";
    hzInput.value = row.hz;
    hzInput.placeholder = strobeDmxFrequencyHz(row.dmx, calibration()).toFixed(2);
    hzInput.addEventListener("input", () => {
      row.hz = hzInput.value;
      refreshSnippet();
    });
    hzCell.append(hzInput);
    tr.append(dmxCell, actionCell, hzCell);
    pointsBody.append(tr);
  });
}

function useCalculatedHz(): void {
  if (!(lastCalcHz > 0)) {
    calcResult.textContent = "Calcule d'abord une fréquence.";
    return;
  }
  let row = rows.find((entry) => entry.dmx === currentDmx);
  if (row === undefined) {
    row = { dmx: currentDmx, hz: "" };
    rows.push(row);
    rows.sort((a, b) => a.dmx - b.dmx);
  }
  row.hz = String(Number(lastCalcHz.toFixed(3)));
  renderPoints();
  refreshSnippet();
  calcResult.textContent = `${lastCalcHz.toFixed(3)} Hz enregistré pour DMX ${currentDmx}.`;
}

fixtureSelect.addEventListener("change", () => {
  selected = ordered.find((fixture) => fixture.id === fixtureSelect.value);
  updateFrequency();
  renderPoints();
  refreshSnippet();
  if (active) sendFrame();
  refreshStatus();
});
dmxRange.addEventListener("input", () => setDmx(Number(dmxRange.value)));
dmxNumber.addEventListener("input", () => setDmx(Number(dmxNumber.value)));
minusButton.addEventListener("click", () => setDmx(currentDmx - 1));
plusButton.addEventListener("click", () => setDmx(currentDmx + 1));
toggleButton.addEventListener("click", () => (active ? stop() : start()));
blackoutButton.addEventListener("click", stop);
calcButton.addEventListener("click", () => {
  lastCalcHz = slowedVideoHz(
    Number(calcFlashes.value),
    Number(calcDuration.value),
    Number(calcFactor.value),
  );
  calcResult.textContent =
    lastCalcHz > 0
      ? `≈ ${lastCalcHz.toFixed(3)} Hz`
      : "Renseigne des valeurs valides.";
});
calcUseButton.addEventListener("click", useCalculatedHz);
addPointButton.addEventListener("click", () => {
  rows.push({ dmx: currentDmx, hz: "" });
  rows.sort((a, b) => a.dmx - b.dmx);
  renderPoints();
  refreshSnippet();
});
copyButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(snippetEl.textContent ?? "");
    copyStatus.textContent = "Table copiée.";
  } catch {
    copyStatus.textContent = "Copie refusée : sélectionne le texte.";
  }
});
window.addEventListener("pagehide", () => {
  if (active) stop();
});
window.setInterval(refreshStatus, 500);

renderFixtures();
renderPresets();
setDmx(currentDmx);
renderPoints();
refreshSnippet();
refreshStatus();
