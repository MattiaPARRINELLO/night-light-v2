/**
 * Page `/strobe-ensemble` : pilote tous les appareils à canal strobe en même
 * temps, à la même fréquence demandée.
 *
 * La page convertit la fréquence cible avec la courbe propre à chaque
 * catégorie (wash, lyre ou scanner), compose une seule trame DMX et l'envoie à cadence
 * fixe. Elle prend la main sur le câble comme la page de calibrage.
 */

import { loadPatch } from "../core/dmx/patch";
import {
  strobeCalibrationFor,
  strobeChannelDmx,
  strobeDmxFrequencyHz,
  type StrobeCalibrationPoint,
} from "../core/dmx/strobe";
import { DmxTransport } from "../core/dmx/transport";
import type { Fixture } from "../core/dmx/types";
import { hydrateDmxState, installDmxPersistence } from "../shared/dmxState";
import { strobeEnsembleUniverse } from "./strobe-tool";

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`élément absent : ${id}`);
  return element as T;
}

const freqValue = byId<HTMLSpanElement>("freq-value");
const freqRange = byId<HTMLInputElement>("freq-range");
const presetsEl = byId<HTMLDivElement>("presets");
const toggleButton = byId<HTMLButtonElement>("toggle");
const blackoutButton = byId<HTMLButtonElement>("blackout");
const statusEl = byId<HTMLParagraphElement>("status");
const fixtureRows = byId<HTMLTableSectionElement>("fixture-rows");
const emptyNote = byId<HTMLParagraphElement>("empty-note");

const PRESETS = [0, 2, 5, 8, 12, 15, 18, 20];

interface FixtureRow {
  fixture: Fixture;
  enabled: boolean;
  checkbox: HTMLInputElement;
  dmxCell: HTMLTableCellElement;
  hzCell: HTMLTableCellElement;
  stateCell: HTMLTableCellElement;
}

installDmxPersistence();
await hydrateDmxState();
const patch = loadPatch();
const candidates = patch.fixtures.filter((fixture) =>
  fixture.channels.some((channel) => channel.fn === "strobe"),
);
const rows: FixtureRow[] = [];

let targetHz = 12;
let active = false;
let timer: number | null = null;
const transport = new DmxTransport({ source: "manual" });

function calibrationFor(fixture: Fixture): readonly StrobeCalibrationPoint[] {
  return strobeCalibrationFor(fixture.category);
}

function strobeValueFor(fixture: Fixture, hz: number): number {
  return strobeChannelDmx(hz, calibrationFor(fixture));
}

function enabledRows(): FixtureRow[] {
  return rows.filter((row) => row.enabled);
}

function sendFrame(): void {
  if (!active) return;
  const targets = enabledRows().map((row) => ({
    fixture: row.fixture,
    strobeValue: strobeValueFor(row.fixture, targetHz),
  }));
  transport.send(strobeEnsembleUniverse(targets));
}

function stateLabel(fixture: Fixture, dmx: number): { text: string; kind: "ok" | "warn" | "muted" } {
  if (targetHz <= 0) return { text: "Fixe", kind: "muted" };
  const emitted = strobeDmxFrequencyHz(dmx, calibrationFor(fixture));
  const first = calibrationFor(fixture)[0]!;
  const last = calibrationFor(fixture)[calibrationFor(fixture).length - 1]!;
  if (targetHz > last.hz) return { text: `Plafonnée à ${last.hz.toFixed(1)} Hz`, kind: "warn" };
  if (targetHz < first.hz) return { text: `Butée basse à ${first.hz.toFixed(1)} Hz`, kind: "warn" };
  const gap = Math.abs(emitted - targetHz);
  return gap > 0.35
    ? { text: `Écart ${emitted.toFixed(1)} Hz`, kind: "warn" }
    : { text: "OK", kind: "ok" };
}

function refreshRows(): void {
  for (const row of rows) {
    const dmx = strobeValueFor(row.fixture, targetHz);
    const emitted = strobeDmxFrequencyHz(dmx, calibrationFor(row.fixture));
    row.dmxCell.textContent = String(dmx);
    row.hzCell.textContent =
      targetHz <= 0 ? "allumé fixe" : `${emitted.toFixed(2).replace(".", ",")} Hz`;
    const state = stateLabel(row.fixture, dmx);
    row.stateCell.textContent = row.enabled ? state.text : "Ignoré";
    row.stateCell.className = row.enabled ? `state ${state.kind}` : "state muted";
  }
}

function refreshControls(): void {
  freqValue.textContent = targetHz.toFixed(1).replace(".", ",");
  freqRange.value = String(targetHz);
}

function refreshStatus(): void {
  if (candidates.length === 0) {
    statusEl.textContent = "Aucun appareil avec canal strobe dans le patch.";
    statusEl.className = "status warn";
    return;
  }
  const count = enabledRows().length;
  if (!active) {
    statusEl.textContent = `${count} appareil(s) sélectionné(s) · inactif, choisis une fréquence puis Allumer.`;
    statusEl.className = "status";
    return;
  }
  if (count === 0) {
    statusEl.textContent = "Aucun appareil sélectionné : coche au moins un appareil.";
    statusEl.className = "status warn";
    return;
  }
  const state = transport.status;
  if (state.error !== "") {
    statusEl.textContent = `${count} appareil(s) · ${state.error}`;
    statusEl.className = "status warn";
    return;
  }
  statusEl.textContent = state.connected
    ? `${count} appareil(s) · allumés, ${state.fps} i/s vers ${state.device === "" ? "port auto" : state.device}`
    : `${count} appareil(s) · connexion…`;
  statusEl.className = state.connected ? "status ok" : "status";
}

function setTarget(hz: number): void {
  targetHz = Math.max(0, Math.min(20, Number.isFinite(hz) ? hz : 0));
  refreshControls();
  refreshRows();
  refreshStatus();
  if (active) sendFrame();
}

function start(): void {
  if (candidates.length === 0 || active) return;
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
  toggleButton.textContent = "Allumer";
  refreshStatus();
}

function renderFixtures(): void {
  fixtureRows.innerHTML = "";
  rows.length = 0;
  for (const fixture of candidates) {
    const tr = document.createElement("tr");
    const checkCell = document.createElement("td");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = true;
    checkbox.setAttribute("aria-label", `Inclure ${fixture.name}`);
    checkCell.append(checkbox);

    const nameCell = document.createElement("td");
    nameCell.textContent = `${fixture.name} · ${fixture.category}`;
    const dmxCell = document.createElement("td");
    const hzCell = document.createElement("td");
    const stateCell = document.createElement("td");
    stateCell.className = "state";

    tr.append(checkCell, nameCell, dmxCell, hzCell, stateCell);
    fixtureRows.append(tr);

    const row: FixtureRow = {
      fixture,
      enabled: true,
      checkbox,
      dmxCell,
      hzCell,
      stateCell,
    };
    rows.push(row);
    checkbox.addEventListener("change", () => {
      row.enabled = checkbox.checked;
      refreshRows();
      refreshStatus();
      if (active) sendFrame();
    });
  }
  emptyNote.classList.toggle("hidden", candidates.length > 0);
  if (candidates.length === 0) {
    toggleButton.disabled = true;
    blackoutButton.disabled = true;
  }
}

function renderPresets(): void {
  presetsEl.innerHTML = "";
  for (const value of PRESETS) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = value === 0 ? "fixe" : `${value} Hz`;
    button.addEventListener("click", () => setTarget(value));
    presetsEl.append(button);
  }
}

freqRange.addEventListener("input", () => setTarget(Number(freqRange.value)));
toggleButton.addEventListener("click", () => (active ? stop() : start()));
blackoutButton.addEventListener("click", stop);
window.addEventListener("pagehide", () => {
  if (active) stop();
});
window.setInterval(refreshStatus, 500);

renderFixtures();
renderPresets();
setTarget(targetHz);
