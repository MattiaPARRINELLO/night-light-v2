/**
 * Page de setup et de test DMX (issue #150).
 *
 * La page est volontairement indépendante du spectacle : elle ne lit pas
 * FrameState, elle règle le patch et pousse des valeurs à la main pour vérifier
 * le câble. Le patch reste la seule source de vérité, et toute modification
 * passe par `validatePatch` avant d'être sauvegardée : un patch invalide doit
 * rester visible et corrigeable, mais ne jamais remplacer la version stockée.
 */

import {
  UNIVERSE_SIZE,
  allocateAddress,
  loadPatch,
  parsePatch,
  savePatch,
  serializePatch,
  validatePatch,
} from "../core/dmx/patch";
import { TEMPLATES, instantiateTemplate } from "../core/dmx/templates";
import { DmxTransport } from "../core/dmx/transport";
import {
  SIMULATOR_HEIGHT,
  SIMULATOR_WIDTH,
  createSimulatorView,
  drawSimulator,
} from "./simulator";
import type {
  ChannelFunction,
  Fixture,
  FixtureCategory,
  Patch,
  TransportConfig,
} from "../core/dmx/types";

const CATEGORY_LABELS: Record<FixtureCategory, string> = {
  "wash-fixe": "Wash fixe",
  "wash-mobile": "Wash mobile",
  lyre: "Lyre",
  strobe: "Strobe",
  barre: "Barre",
};

const FUNCTION_LABELS: Record<ChannelFunction, string> = {
  pan: "Pan",
  "pan-fin": "Pan fin",
  tilt: "Tilt",
  "tilt-fin": "Tilt fin",
  dimmer: "Dimmer",
  strobe: "Strobe",
  vitesse: "Vitesse",
  rouge: "Rouge",
  vert: "Vert",
  bleu: "Bleu",
  blanc: "Blanc",
  couleur: "Roue de couleurs",
  gobo: "Gobo",
  prisme: "Prisme",
  zoom: "Zoom",
  macro: "Macro",
};

/** Le moniteur se rafraîchit au plus à 20 Hz : au-delà, l'œil ne voit rien. */
const MONITOR_INTERVAL_MS = 50;
/** Le statut du transport est relu deux fois par seconde, comme le demande #150. */
const STATUS_INTERVAL_MS = 500;

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`élément #${id} absent de dmx.html`);
  return node as T;
}

const statusEl = byId("dmx-status");
const protocolSelect = byId<HTMLSelectElement>("dmx-protocol");
const deviceInput = byId<HTMLInputElement>("dmx-device");
const connectButton = byId<HTMLButtonElement>("dmx-connect");
const blackoutButton = byId<HTMLButtonElement>("dmx-blackout");

const roomWidth = byId<HTMLInputElement>("room-width");
const roomDepth = byId<HTMLInputElement>("room-depth");
const roomHeight = byId<HTMLInputElement>("room-height");
const fixtureList = byId("fixture-list");
const fixtureAdd = byId<HTMLButtonElement>("fixture-add");
const templateSelect = byId<HTMLSelectElement>("fixture-template");
const patchExport = byId<HTMLButtonElement>("patch-export");
const patchImport = byId<HTMLInputElement>("patch-import");
const patchErrors = byId("patch-errors");

const fixtureTag = byId("fixture-tag");
const fixtureDetail = byId<HTMLFieldSetElement>("fixture-detail");
const fixtureName = byId<HTMLInputElement>("fixture-name");
const fixtureCategory = byId<HTMLSelectElement>("fixture-category");
const fixtureAddress = byId<HTMLInputElement>("fixture-address");
const fixtureX = byId<HTMLInputElement>("fixture-x");
const fixtureY = byId<HTMLInputElement>("fixture-y");
const fixtureZ = byId<HTMLInputElement>("fixture-z");
const panZero = byId<HTMLInputElement>("fixture-pan-zero");
const tiltZero = byId<HTMLInputElement>("fixture-tilt-zero");
const panRange = byId<HTMLInputElement>("fixture-pan-range");
const tiltRange = byId<HTMLInputElement>("fixture-tilt-range");
const panInvert = byId<HTMLInputElement>("fixture-pan-invert");
const tiltInvert = byId<HTMLInputElement>("fixture-tilt-invert");
const fixtureChannels = byId<HTMLTableSectionElement>("fixture-channels");
const fixtureDelete = byId<HTMLButtonElement>("fixture-delete");

const testAddress = byId<HTMLInputElement>("channel-test-address");
const testValue = byId<HTMLInputElement>("channel-test-value");
const testReadout = byId("channel-test-readout");
const testApply = byId<HTMLButtonElement>("channel-test-apply");
const testReset = byId<HTMLButtonElement>("channel-test-reset");
const monitor = byId<HTMLCanvasElement>("universe-monitor");

let patch: Patch = loadPatch();
let selectedId: string | null = patch.fixtures[0]?.id ?? null;
/** Univers local : point de départ du test et source du moniteur. */
const universe = new Uint8Array(UNIVERSE_SIZE);
const transport = new DmxTransport();

/* ------------------------------------------------------------ Patche & UI */

/** Applique une modification puis valide et sauvegarde si le patch est sain. */
function commit(change: () => void): void {
  change();
  const result = validatePatch(patch);
  if (!result.ok) {
    renderErrors(result.errors);
    return;
  }
  savePatch(patch);
  renderErrors([]);
}

function renderErrors(errors: readonly string[]): void {
  patchErrors.hidden = errors.length === 0;
  patchErrors.replaceChildren();
  if (errors.length === 0) return;

  const list = document.createElement("ul");
  for (const message of errors) {
    const item = document.createElement("li");
    item.textContent = message;
    list.append(item);
  }
  patchErrors.append(list);
}

function selectedFixture(): Fixture | null {
  return patch.fixtures.find((fixture) => fixture.id === selectedId) ?? null;
}

function renderAll(): void {
  roomWidth.value = String(patch.room.width);
  roomDepth.value = String(patch.room.depth);
  roomHeight.value = String(patch.room.height);
  renderFixtureList();
  renderFixtureDetail();
}

function renderFixtureList(): void {
  fixtureList.replaceChildren();

  if (patch.fixtures.length === 0) {
    const empty = document.createElement("p");
    empty.className = "fixture-empty";
    empty.textContent = "Aucun appareil. Choisis un gabarit puis ajoute-le au patch.";
    fixtureList.append(empty);
    return;
  }

  for (const fixture of patch.fixtures) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "fixture-row";
    if (fixture.id === selectedId) row.classList.add("is-selected");
    row.dataset.id = fixture.id;
    row.addEventListener("click", () => {
      selectedId = fixture.id;
      renderFixtureList();
      renderFixtureDetail();
    });

    const name = document.createElement("span");
    name.className = "fixture-name";
    name.textContent = fixture.name;

    const meta = document.createElement("span");
    meta.className = "fixture-meta";
    meta.textContent = addressLabel(fixture);

    row.append(name, meta);
    fixtureList.append(row);
  }
}

function addressLabel(fixture: Fixture): string {
  const addresses = fixture.channels.map((channel) => channel.address);
  if (addresses.length === 0) return "aucun canal";
  const first = Math.min(...addresses);
  const last = Math.max(...addresses);
  return first === last ? `adresse ${first}` : `adresses ${first} à ${last}`;
}

function renderFixtureDetail(): void {
  fixtureChannels.replaceChildren();
  const fixture = selectedFixture();

  if (fixture === null) {
    fixtureDetail.disabled = true;
    fixtureTag.textContent = "aucun";
    for (const input of [
      fixtureName,
      fixtureAddress,
      fixtureX,
      fixtureY,
      fixtureZ,
      panZero,
      tiltZero,
      panRange,
      tiltRange,
    ]) {
      input.value = "";
    }
    panInvert.checked = false;
    tiltInvert.checked = false;
    return;
  }

  fixtureDetail.disabled = false;
  fixtureTag.textContent = `${fixture.category} · ${fixture.id}`;
  fixtureName.value = fixture.name;
  fixtureCategory.value = fixture.category;
  fixtureAddress.value = String(fixture.channels[0]?.address ?? 1);
  fixtureX.value = String(fixture.placement.position.x);
  fixtureY.value = String(fixture.placement.position.y);
  fixtureZ.value = String(fixture.placement.position.z);
  panZero.value = String(fixture.placement.orientation.panZeroDeg);
  tiltZero.value = String(fixture.placement.orientation.tiltZeroDeg);
  panRange.value = String(fixture.placement.orientation.panRangeDeg);
  tiltRange.value = String(fixture.placement.orientation.tiltRangeDeg);
  panInvert.checked = fixture.placement.invert.pan;
  tiltInvert.checked = fixture.placement.invert.tilt;

  fixture.channels.forEach((_channel, index) => {
    fixtureChannels.append(channelRow(fixture, index));
  });
}

function channelRow(fixture: Fixture, index: number): HTMLTableRowElement {
  const channel = fixture.channels[index];
  const row = document.createElement("tr");

  const offset = document.createElement("td");
  offset.textContent = String(index + 1);

  const fnCell = document.createElement("td");
  const fnSelect = document.createElement("select");
  for (const [value, label] of Object.entries(FUNCTION_LABELS)) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    if (channel !== undefined && channel.fn === value) option.selected = true;
    fnSelect.append(option);
  }
  fnSelect.addEventListener("change", () => {
    const target = fixture.channels[index];
    if (target === undefined) return;
    commit(() => {
      target.fn = fnSelect.value as ChannelFunction;
    });
    renderFixtureList();
  });
  fnCell.append(fnSelect);

  const minCell = document.createElement("td");
  const minInput = document.createElement("input");
  minInput.type = "number";
  minInput.min = "0";
  minInput.max = "255";
  minInput.value = channel?.min === undefined ? "" : String(channel.min);
  minInput.placeholder = "0";
  minInput.addEventListener("input", () => {
    const target = fixture.channels[index];
    if (target === undefined) return;
    commit(() => {
      assignOptionalNumber(target, "min", minInput.value);
    });
  });
  minCell.append(minInput);

  const maxCell = document.createElement("td");
  const maxInput = document.createElement("input");
  maxInput.type = "number";
  maxInput.min = "0";
  maxInput.max = "255";
  maxInput.value = channel?.max === undefined ? "" : String(channel.max);
  maxInput.placeholder = "255";
  maxInput.addEventListener("input", () => {
    const target = fixture.channels[index];
    if (target === undefined) return;
    commit(() => {
      assignOptionalNumber(target, "max", maxInput.value);
    });
  });
  maxCell.append(maxInput);

  const invertCell = document.createElement("td");
  const invertInput = document.createElement("input");
  invertInput.type = "checkbox";
  invertInput.checked = channel?.invert === true;
  invertInput.addEventListener("change", () => {
    const target = fixture.channels[index];
    if (target === undefined) return;
    commit(() => {
      target.invert = invertInput.checked;
    });
  });
  invertCell.append(invertInput);

  row.append(offset, fnCell, minCell, maxCell, invertCell);
  return row;
}

function assignOptionalNumber(
  channel: { min?: number; max?: number },
  key: "min" | "max",
  raw: string,
): void {
  if (raw.trim() === "") {
    delete channel[key];
    return;
  }
  channel[key] = Number(raw);
}

/** Nombre saisi, ou NaN : la validation signalera la valeur absente. */
function readNumber(input: HTMLInputElement): number {
  return input.value.trim() === "" ? Number.NaN : Number(input.value);
}

/* --------------------------------------------------------------- Identité */

function slugify(text: string): string {
  const plain = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return plain === "" ? "appareil" : plain;
}

/** Nom libre, suffixé d'un compteur : deux appareils identiques restent lisibles. */
function uniqueName(base: string): string {
  const names = new Set(patch.fixtures.map((fixture) => fixture.name));
  if (!names.has(base)) return base;
  let counter = 2;
  while (names.has(`${base} ${counter}`)) counter += 1;
  return `${base} ${counter}`;
}

/** Identifiant libre, slug du nom puis compteur en cas de collision. */
function uniqueId(base: string): string {
  const ids = new Set(patch.fixtures.map((fixture) => fixture.id));
  if (!ids.has(base)) return base;
  let counter = 2;
  while (ids.has(`${base}-${counter}`)) counter += 1;
  return `${base}-${counter}`;
}

/* ----------------------------------------------------------------- Actions */

fixtureAdd.addEventListener("click", () => {
  const template = TEMPLATES.find((entry) => entry.id === templateSelect.value);
  if (template === undefined) return;

  // allocateAddress place tout l'appareil d'un bloc : sans plage libre, on
  // n'insère rien plutôt que de créer un patch qui se chevauche.
  const start = allocateAddress(patch, template.channels.length);
  if (start === null) {
    renderErrors(["plus de place dans l'univers"]);
    return;
  }

  const name = uniqueName(template.name);
  const fixture = instantiateTemplate(template, start, uniqueId(slugify(name)), name);
  commit(() => {
    patch.fixtures.push(fixture);
  });
  selectedId = fixture.id;
  renderAll();
});

fixtureDelete.addEventListener("click", () => {
  const fixture = selectedFixture();
  if (fixture === null) return;
  commit(() => {
    patch.fixtures = patch.fixtures.filter((entry) => entry.id !== fixture.id);
  });
  selectedId = patch.fixtures[0]?.id ?? null;
  renderFixtureList();
  renderFixtureDetail();
});

fixtureName.addEventListener("input", () => {
  const fixture = selectedFixture();
  if (fixture === null) return;
  commit(() => {
    fixture.name = fixtureName.value;
  });
  renderFixtureList();
});

fixtureCategory.addEventListener("change", () => {
  const fixture = selectedFixture();
  if (fixture === null) return;
  commit(() => {
    fixture.category = fixtureCategory.value as FixtureCategory;
  });
  renderFixtureList();
  renderFixtureDetail();
});

fixtureAddress.addEventListener("input", () => {
  const fixture = selectedFixture();
  if (fixture === null) return;
  const first = fixture.channels[0];
  if (first === undefined) return;

  const target = Number(fixtureAddress.value);
  if (!Number.isInteger(target)) return;
  // Toute la plage suit : l'adresse affichée est celle du premier canal, les
  // offsets relatifs restent ceux du profil.
  const delta = target - first.address;
  if (delta === 0) return;
  commit(() => {
    for (const channel of fixture.channels) channel.address += delta;
  });
  renderFixtureList();
});

bindPlacement(fixtureX, (fixture, value) => {
  fixture.placement.position.x = value;
});
bindPlacement(fixtureY, (fixture, value) => {
  fixture.placement.position.y = value;
});
bindPlacement(fixtureZ, (fixture, value) => {
  fixture.placement.position.z = value;
});
bindPlacement(panZero, (fixture, value) => {
  fixture.placement.orientation.panZeroDeg = value;
});
bindPlacement(tiltZero, (fixture, value) => {
  fixture.placement.orientation.tiltZeroDeg = value;
});
bindPlacement(panRange, (fixture, value) => {
  fixture.placement.orientation.panRangeDeg = value;
});
bindPlacement(tiltRange, (fixture, value) => {
  fixture.placement.orientation.tiltRangeDeg = value;
});

function bindPlacement(input: HTMLInputElement, write: (fixture: Fixture, value: number) => void): void {
  input.addEventListener("input", () => {
    const fixture = selectedFixture();
    if (fixture === null) return;
    if (input.value.trim() === "") return;
    const value = readNumber(input);
    if (Number.isNaN(value)) return;
    // La valeur n'est écrite que si elle est lisible : sinon on garderait un
    // NaN dans le patch, que la sérialisation transformerait en null.
    commit(() => {
      write(fixture, value);
    });
  });
}

panInvert.addEventListener("change", () => {
  const fixture = selectedFixture();
  if (fixture === null) return;
  commit(() => {
    fixture.placement.invert.pan = panInvert.checked;
  });
});

tiltInvert.addEventListener("change", () => {
  const fixture = selectedFixture();
  if (fixture === null) return;
  commit(() => {
    fixture.placement.invert.tilt = tiltInvert.checked;
  });
});

for (const [input, axis] of [
  [roomWidth, "width"],
  [roomDepth, "depth"],
  [roomHeight, "height"],
] as const) {
  input.addEventListener("input", () => {
    commit(() => {
      patch.room[axis] = readNumber(input);
    });
  });
}

/* ------------------------------------------------------- Export / import */

patchExport.addEventListener("click", () => {
  const blob = new Blob([serializePatch(patch)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "night-light-patch.json";
  link.click();
  // Révocation différée : Safari annule le téléchargement si l'URL disparaît
  // dans le même tour de boucle que le clic.
  setTimeout(() => URL.revokeObjectURL(url), 0);
});

patchImport.addEventListener("change", () => {
  const file = patchImport.files?.[0];
  if (file === undefined) return;

  void file.text().then((text) => {
    const result = parsePatch(text);
    if (!result.ok) {
      // Un import invalide ne remplace jamais le patch courant : l'utilisateur
      // garde sa configuration et lit ce qui cloche dans le fichier.
      renderErrors(result.errors);
      return;
    }
    patch = result.patch;
    selectedId = patch.fixtures[0]?.id ?? null;
    savePatch(patch);
    renderAll();
    renderErrors([]);
  });

  // Autorise de réimporter le même fichier juste après une première tentative.
  patchImport.value = "";
});

/* --------------------------------------------------------------- Transport */

function transportConfig(): TransportConfig {
  return {
    protocol: protocolSelect.value === "udmx" ? "udmx" : "open-dmx",
    device: deviceInput.value.trim(),
  };
}

function renderStatus(): void {
  const status = transport.status;
  const parts = status.connected
    ? ["connecté", status.protocol, status.device === "" ? "port auto" : status.device, `${status.fps} i/s`]
    : ["déconnecté"];
  if (status.error !== "") parts.push(status.error);
  statusEl.textContent = parts.join(" · ");
}

connectButton.addEventListener("click", () => {
  const config = transportConfig();
  commit(() => {
    patch.transport = { protocol: config.protocol, device: config.device };
  });
  transport.connect(config);
  renderStatus();
});

blackoutButton.addEventListener("click", () => {
  const config = transportConfig();
  // Couper la lumière d'abord, puis repartir d'un univers noir : sans ça, la
  // trame de test encore mémorisée rallumerait tout à la reconnexion.
  transport.close();
  universe.fill(0);
  transport.send(universe);
  transport.connect(config);
  renderStatus();
});

setInterval(renderStatus, STATUS_INTERVAL_MS);

/* ------------------------------------------------------ Test et moniteur */

function writeChannel(): void {
  const address = Math.min(UNIVERSE_SIZE, Math.max(1, Math.round(Number(testAddress.value) || 1)));
  const level = Math.min(255, Math.max(0, Math.round(Number(testValue.value) || 0)));
  testAddress.value = String(address);
  testValue.value = String(level);
  testReadout.textContent = String(level);
  universe[address - 1] = level;
  transport.send(universe);
}

testValue.addEventListener("input", () => {
  testReadout.textContent = String(Number(testValue.value) || 0);
});

testApply.addEventListener("click", () => {
  writeChannel();
});

testReset.addEventListener("click", () => {
  testValue.value = "0";
  writeChannel();
});

const monitorContext = monitor.getContext("2d");
let lastMonitorPaint = -Infinity;

function paintMonitor(): void {
  if (monitorContext === null) return;
  const { width, height } = monitor;
  monitorContext.fillStyle = "#171717";
  monitorContext.fillRect(0, 0, width, height);

  const barWidth = width / UNIVERSE_SIZE;
  monitorContext.fillStyle = "#6fc3ff";
  for (let index = 0; index < UNIVERSE_SIZE; index += 1) {
    const value = universe[index] ?? 0;
    if (value === 0) continue;
    const barHeight = (value / 255) * height;
    monitorContext.fillRect(index * barWidth, height - barHeight, barWidth, barHeight);
  }
}

function monitorLoop(now: number): void {
  if (now - lastMonitorPaint >= MONITOR_INTERVAL_MS) {
    lastMonitorPaint = now;
    paintMonitor();
  }
  requestAnimationFrame(monitorLoop);
}

requestAnimationFrame(monitorLoop);

/* ------------------------------------------------------------------- Init */

for (const template of TEMPLATES) {
  const option = document.createElement("option");
  option.value = template.id;
  option.textContent = `${template.name} (${template.channels.length} canaux)`;
  templateSelect.append(option);
}

for (const [value, label] of Object.entries(CATEGORY_LABELS)) {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = label;
  fixtureCategory.append(option);
}

protocolSelect.value = patch.transport.protocol;
deviceInput.value = patch.transport.device;
renderAll();
renderStatus();

/* ------------------------------------------------------------- Simulateur */

const simulator = byId<HTMLCanvasElement>("simulator");
const simulatorContext = simulator.getContext("2d");
const simulatorView = createSimulatorView();

/** Comme le moniteur, 20 Hz suffisent : au-delà l'œil ne distingue rien. */
const SIMULATOR_INTERVAL_MS = 50;

function paintSimulator(): void {
  if (simulatorContext === null) return;

  // Le plafond à 2 évite de payer quatre fois le remplissage sur un écran
  // Retina, sans perdre la finesse des arêtes sur un écran classique.
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const pixelWidth = Math.round(SIMULATOR_WIDTH * ratio);
  const pixelHeight = Math.round(SIMULATOR_HEIGHT * ratio);
  if (simulator.width !== pixelWidth || simulator.height !== pixelHeight) {
    simulator.width = pixelWidth;
    simulator.height = pixelHeight;
  }

  // Le redimensionnement remet la transformation à zéro : on la réapplique à
  // chaque frame pour que le dessin reste en unités CSS.
  simulatorContext.setTransform(ratio, 0, 0, ratio, 0, 0);
  drawSimulator(simulatorContext, patch, universe, simulatorView, SIMULATOR_WIDTH, SIMULATOR_HEIGHT);
}

let lastSimulatorPaint = -Infinity;

function simulatorLoop(now: number): void {
  if (now - lastSimulatorPaint >= SIMULATOR_INTERVAL_MS) {
    lastSimulatorPaint = now;
    paintSimulator();
  }
  requestAnimationFrame(simulatorLoop);
}

requestAnimationFrame(simulatorLoop);
