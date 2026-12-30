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
import {
  analyzeLuminanceFrames,
  buildStrobeCurveSnippet,
  strobeTestUniverse,
  type LuminanceSample,
  type StrobeVideoAnalysis,
} from "./strobe-tool";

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
const videoFile = byId<HTMLInputElement>("video-file");
const videoSlow = byId<HTMLInputElement>("video-slow");
const analyzeButton = byId<HTMLButtonElement>("analyze");
const analysisUseButton = byId<HTMLButtonElement>("analysis-use");
const analysisResult = byId<HTMLParagraphElement>("analysis-result");
const waveform = byId<HTMLCanvasElement>("waveform");
const curveCanvas = byId<HTMLCanvasElement>("curve");
const addPointButton = byId<HTMLButtonElement>("add-point");
const copyButton = byId<HTMLButtonElement>("copy");
const copyStatus = byId<HTMLSpanElement>("copy-status");
const pointsBody = byId<HTMLTableSectionElement>("points");
const snippetEl = byId<HTMLPreElement>("snippet");

const PRESETS = [10, 16, 32, 64, 96, 128, 160, 192, 224, 255];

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
let lastAnalysis: StrobeVideoAnalysis | null = null;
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

function drawCurve(): void {
  const ctx = curveCanvas.getContext("2d");
  if (ctx === null) return;
  const width = curveCanvas.width;
  const height = curveCanvas.height;
  const pad = { left: 42, right: 16, top: 16, bottom: 30 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const maxHz = 20;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#050505";
  ctx.fillRect(0, 0, width, height);
  // Axes et repères.
  ctx.strokeStyle = "#333";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad.left, pad.top);
  ctx.lineTo(pad.left, height - pad.bottom);
  ctx.lineTo(width - pad.right, height - pad.bottom);
  ctx.stroke();
  ctx.fillStyle = "#a0a0a0";
  ctx.font = "11px system-ui, sans-serif";
  ctx.textAlign = "right";
  for (let hz = 0; hz <= maxHz; hz += 5) {
    const y = height - pad.bottom - (hz / maxHz) * plotH;
    ctx.fillText(String(hz), pad.left - 6, y + 4);
    ctx.strokeStyle = "#161616";
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(width - pad.right, y);
    ctx.stroke();
  }
  ctx.textAlign = "center";
  for (let dmx = 0; dmx <= 255; dmx += 64) {
    const x = pad.left + (dmx / 255) * plotW;
    ctx.fillText(String(dmx), x, height - 10);
  }
  ctx.fillStyle = "#f2f2f2";
  ctx.textAlign = "left";
  ctx.fillText("DMX", width - pad.right - 34, height - 10);
  ctx.save();
  ctx.translate(12, pad.top + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = "center";
  ctx.fillText("Hz", 0, 0);
  ctx.restore();

  const measured = rows
    .map((row) => ({ dmx: row.dmx, hz: Number(row.hz.replace(",", ".")) }))
    .filter((point) => Number.isFinite(point.hz) && point.hz > 0)
    .sort((a, b) => a.dmx - b.dmx);
  if (measured.length === 0) {
    ctx.fillStyle = "#a0a0a0";
    ctx.textAlign = "left";
    ctx.fillText("Aucune fréquence mesurée pour tracer la courbe.", pad.left + 8, pad.top + 20);
    return;
  }
  // Courbe interpolée par morceaux entre les points mesurés.
  ctx.strokeStyle = "#58e6ff";
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let x = 0; x <= 255; x += 1) {
    const point = measured.reduce((best, current, index) => {
      if (current.dmx <= x) return index;
      return best;
    }, 0);
    let hz = measured[point]!.hz;
    const next = measured[point + 1];
    if (next !== undefined && measured[point]!.dmx < next.dmx) {
      const ratio = (x - measured[point]!.dmx) / (next.dmx - measured[point]!.dmx);
      hz = measured[point]!.hz + (next.hz - measured[point]!.hz) * ratio;
    }
    const px = pad.left + (x / 255) * plotW;
    const py = height - pad.bottom - (Math.min(maxHz, hz) / maxHz) * plotH;
    if (x === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  // Points mesurés.
  ctx.fillStyle = "#ffd166";
  for (const point of measured) {
    const px = pad.left + (point.dmx / 255) * plotW;
    const py = height - pad.bottom - (Math.min(maxHz, point.hz) / maxHz) * plotH;
    ctx.beginPath();
    ctx.arc(px, py, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "#f2f2f2";
  ctx.textAlign = "left";
  ctx.fillText(`Points mesurés : ${measured.length}`, pad.left, pad.top + 12);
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
  drawCurve();
}

function drawWaveform(samples: readonly LuminanceSample[]): void {
  const ctx = waveform.getContext("2d");
  if (ctx === null) return;
  const width = waveform.width;
  const height = waveform.height;
  ctx.clearRect(0, 0, width, height);
  if (samples.length < 2) return;
  let min = Infinity;
  let max = -Infinity;
  for (const sample of samples) {
    if (sample.value < min) min = sample.value;
    if (sample.value > max) max = sample.value;
  }
  const span = Math.max(1, max - min);
  ctx.beginPath();
  ctx.strokeStyle = "#58e6ff";
  ctx.lineWidth = 1.5;
  samples.forEach((sample, index) => {
    const x = (index / (samples.length - 1)) * width;
    const y = height - 6 - ((sample.value - min) / span) * (height - 12);
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.strokeStyle = "#555";
  ctx.setLineDash([4, 4]);
  for (const level of [0.35, 0.65]) {
    const y = height - 6 - level * (height - 12);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  ctx.setLineDash([]);
}

async function captureVideoSamples(file: File): Promise<LuminanceSample[]> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.src = url;
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error("vidéo illisible"));
    });
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = Math.max(
      1,
      Math.round((64 * video.videoHeight) / Math.max(1, video.videoWidth)),
    );
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx === null) throw new Error("canvas indisponible");
    const samples: LuminanceSample[] = [];
    await new Promise<void>((resolve, reject) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      const onFrame = (_now: number, metadata: VideoFrameCallbackMetadata) => {
        if (done) return;
        try {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          let sum = 0;
          let count = 0;
          for (let index = 0; index < data.length; index += 16) {
            sum +=
              0.2126 * (data[index] ?? 0) +
              0.7152 * (data[index + 1] ?? 0) +
              0.0722 * (data[index + 2] ?? 0);
            count += 1;
          }
          samples.push({ t: metadata.mediaTime, value: sum / Math.max(1, count) });
        } catch {
          // Une frame illisible est ignorée sans arrêter l'analyse.
        }
        if (video.ended) finish();
        else video.requestVideoFrameCallback(onFrame);
      };
      video.onended = finish;
      video.onerror = () => reject(new Error("lecture vidéo impossible"));
      video.requestVideoFrameCallback(onFrame);
      video.currentTime = 0;
      void video.play().catch(reject);
    });
    return samples;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function useAnalysis(): void {
  if (lastAnalysis === null || !(lastAnalysis.realHz > 0)) {
    analysisResult.textContent = "Analyse d'abord une vidéo avec des flashs détectés.";
    return;
  }
  let row = rows.find((entry) => entry.dmx === currentDmx);
  if (row === undefined) {
    row = { dmx: currentDmx, hz: "" };
    rows.push(row);
    rows.sort((a, b) => a.dmx - b.dmx);
  }
  row.hz = String(Number(lastAnalysis.realHz.toFixed(3)));
  renderPoints();
  refreshSnippet();
  analysisResult.textContent = `${lastAnalysis.realHz.toFixed(3)} Hz réel enregistré pour DMX ${currentDmx}.`;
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
analyzeButton.addEventListener("click", async () => {
  const file = videoFile.files?.[0];
  if (file === undefined) {
    analysisResult.textContent = "Choisis d'abord une vidéo ralentie.";
    return;
  }
  analyzeButton.disabled = true;
  analysisResult.textContent = "Lecture et analyse des frames…";
  try {
    const samples = await captureVideoSamples(file);
    drawWaveform(samples);
    lastAnalysis = analyzeLuminanceFrames(samples, Number(videoSlow.value));
    analysisResult.textContent =
      lastAnalysis.flashes >= 2
        ? `${lastAnalysis.frames} frames, ${lastAnalysis.flashes} flashs, ${lastAnalysis.realHz.toFixed(3)} Hz réel.`
        : `${lastAnalysis.frames} frames lues mais aucun clignotement détecté.`;
  } catch (error) {
    lastAnalysis = null;
    analysisResult.textContent = `Analyse impossible : ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    analyzeButton.disabled = false;
  }
});
analysisUseButton.addEventListener("click", useAnalysis);
addPointButton.addEventListener("click", () => {
  rows.push({ dmx: currentDmx, hz: "" });
  rows.sort((a, b) => a.dmx - b.dmx);
  renderPoints();
  refreshSnippet();
  drawCurve();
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
drawCurve();
refreshStatus();
