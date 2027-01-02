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
import {
  CALIBRATION_MAX_RMS_DEG,
  calibrationDmxForSample,
  calibrationDmxForTarget,
  calibrationFrameFor,
  canCalibrateLive,
  defaultForwardDeg,
  isCalibrationCoherent,
  mechanicalReferenceDmx,
  recordedSampleForPoint,
  solveMechanicalCalibration,
  solveMultiCalibration,
} from "../core/dmx/calibration";
import { aimPointsForFixture, autoAimPoints } from "../core/dmx/points";
import { aimReach } from "../core/dmx/reach";
import { isMobile } from "../core/dmx/rig";
import { defaultScreen } from "../core/dmx/screen";
import { TEMPLATES, instantiateTemplate } from "../core/dmx/templates";
import {
  addressRange,
  appendChannelAddress,
  cloneFixture,
  hasAddressConflict,
  slugify,
  suggestChannelFunction,
  uniqueId,
  uniqueName,
} from "../core/dmx/fixtures";
import {
  defaultPlacement,
  orientationTowards,
  snapPosition,
} from "../core/dmx/placement";
import { aimTarget } from "../core/dmx/aim";
import { hitFixture, screenToPlane } from "../core/dmx/scene";
import { DmxTransport } from "../core/dmx/transport";
import {
  PRESET_BLEND_MODES,
  createPreset,
  loadActivePreset,
  loadPresets,
  saveActivePreset,
  savePresets,
  validatePreset,
  type Preset,
  type PresetBlendMode,
  type PresetTarget,
} from "../core/dmx/presets";
import { TUNING } from "../core/dmx/tuning";
import { discardStaleActivePreset, hydrateDmxState, installDmxPersistence } from "../shared/dmxState";
import {
  SIMULATOR_HEIGHT,
  SIMULATOR_WIDTH,
  createSimulatorView,
  drawSimulator,
  groundDragDelta,
  moveZoneCenter,
  orbitView,
  resetView,
  zoneHandleAt,
  zoomView,
  type ZoneHandleKind,
} from "./simulator";
import { DmxPreviewClient, PREVIEW_STATE_LABELS, type PreviewState } from "./preview";
import { CATEGORY_LABELS, FUNCTION_LABELS } from "./labels";
import { applyGamepadSticks, GAMEPAD_BUTTONS } from "./gamepad";
import { asShowCanvas } from "./show-source";
import { createVolumeRenderer } from "./volume";
import type {
  AimPoint,
  AimZone,
  CalibrationSample,
  ChannelFunction,
  Fixture,
  FixtureCalibrationPoint,
  FixtureCategory,
  FixtureMount,
  FixtureRole,
  Patch,
  TransportConfig,
} from "../core/dmx/types";

const PRESET_MODE_LABELS: Record<PresetBlendMode, string> = {
  replace: "Remplacer",
  add: "Ajouter",
  multiply: "Multiplier",
};

/** Le moniteur se rafraîchit au plus à 20 Hz : au-delà, l'œil ne voit rien. */
const MONITOR_INTERVAL_MS = 50;
/** Le statut du transport est relu deux fois par seconde, comme le demande #150. */
const STATUS_INTERVAL_MS = 500;
/**
 * Cadence de renvoi de la trame de calibrage.
 *
 * Le serveur éteint progressivement la sortie quand plus aucune trame n'arrive
 * pendant deux secondes. En calibrage, le faisceau doit rester allumé sans que
 * l'utilisateur bouge un curseur : on renvoie donc la trame courante.
 */
const CALIBRATION_KEEPALIVE_MS = 100;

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
const roomTruss = byId<HTMLInputElement>("room-truss");
const zoneAreaX = byId<HTMLInputElement>("zone-area-x");
const zoneAreaZ = byId<HTMLInputElement>("zone-area-z");
const zoneAreaRadius = byId<HTMLInputElement>("zone-area-radius");
const zoneHeight = byId<HTMLInputElement>("zone-height");
const zoneDeadEnabled = byId<HTMLInputElement>("zone-dead-enabled");
const zoneDeadX = byId<HTMLInputElement>("zone-dead-x");
const zoneDeadZ = byId<HTMLInputElement>("zone-dead-z");
const zoneDeadRadius = byId<HTMLInputElement>("zone-dead-radius");
const fixtureReach = byId("fixture-reach");
const pointsCount = byId("points-count");
const customPoints = byId("custom-points");
const pointAdd = byId<HTMLButtonElement>("point-add");
const simulatorPoints = byId<HTMLButtonElement>("simulator-points");
const screenEnabled = byId<HTMLInputElement>("screen-enabled");
const screenFields = byId<HTMLElement>("patch-screen");
const screenWidth = byId<HTMLInputElement>("screen-width");
const screenHeight = byId<HTMLInputElement>("screen-height");
const screenX = byId<HTMLInputElement>("screen-x");
const screenY = byId<HTMLInputElement>("screen-y");
const screenZ = byId<HTMLInputElement>("screen-z");
const screenYaw = byId<HTMLInputElement>("screen-yaw");
const screenReset = byId<HTMLButtonElement>("screen-reset");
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
const fixtureRole = byId<HTMLSelectElement>("fixture-role");
const fixtureAddress = byId<HTMLInputElement>("fixture-address");
const fixtureMount = byId<HTMLSelectElement>("fixture-mount");
const fixtureX = byId<HTMLInputElement>("fixture-x");
const fixtureY = byId<HTMLInputElement>("fixture-y");
const fixtureZ = byId<HTMLInputElement>("fixture-z");
const fixtureAim = byId<HTMLButtonElement>("fixture-aim");
const fixtureAimReadout = byId("fixture-aim-readout");
const panZero = byId<HTMLInputElement>("fixture-pan-zero");
const tiltZero = byId<HTMLInputElement>("fixture-tilt-zero");
const panRange = byId<HTMLInputElement>("fixture-pan-range");
const tiltRange = byId<HTMLInputElement>("fixture-tilt-range");
const panInvert = byId<HTMLInputElement>("fixture-pan-invert");
const tiltInvert = byId<HTMLInputElement>("fixture-tilt-invert");
const calibrationBlock = byId<HTMLElement>("fixture-calibration");
const calibrationToggle = byId<HTMLButtonElement>("calibration-toggle");
const calibrationStatus = byId("calibration-status");
const calibrationBody = byId<HTMLElement>("calibration-body");
const calibrationPan = byId<HTMLInputElement>("calibration-pan");
const calibrationTilt = byId<HTMLInputElement>("calibration-tilt");
const calibrationPanReadout = byId("calibration-pan-readout");
const calibrationTiltReadout = byId("calibration-tilt-readout");
const calibrationPanFine = byId<HTMLInputElement>("calibration-pan-fine");
const calibrationTiltFine = byId<HTMLInputElement>("calibration-tilt-fine");
const calibrationPanFineReadout = byId("calibration-pan-fine-readout");
const calibrationTiltFineReadout = byId("calibration-tilt-fine-readout");
const calibrationPanFineField = byId<HTMLElement>("calibration-pan-fine-field");
const calibrationTiltFineField = byId<HTMLElement>("calibration-tilt-fine-field");
const calibrationPoint = byId<HTMLSelectElement>("calibration-point");
const calibrationPointSend = byId<HTMLButtonElement>("calibration-point-send");
const calibrationPointRecord = byId<HTMLButtonElement>("calibration-point-record");
const calibrationForward = byId<HTMLSelectElement>("calibration-forward");
const calibrationMechanicalSend = byId<HTMLButtonElement>("calibration-mechanical-send");
const calibrationMechanicalRecord = byId<HTMLButtonElement>("calibration-mechanical-record");
const calibrationMechanicalStatus = byId<HTMLParagraphElement>("calibration-mechanical-status");
const calibrationSamples = byId<HTMLDivElement>("calibration-samples");
const calibrationGamepad = byId<HTMLParagraphElement>("calibration-gamepad");
const calibrationTargetHint = byId<HTMLParagraphElement>("calibration-target-hint");
const fixtureChannels = byId<HTMLTableSectionElement>("fixture-channels");
const fixtureChannelAdd = byId<HTMLButtonElement>("fixture-channel-add");
const fixtureAddressAuto = byId<HTMLButtonElement>("fixture-address-auto");
const fixtureDuplicate = byId<HTMLButtonElement>("fixture-duplicate");
const fixtureDelete = byId<HTMLButtonElement>("fixture-delete");

const testAddress = byId<HTMLInputElement>("channel-test-address");
const testValue = byId<HTMLInputElement>("channel-test-value");
const testReadout = byId("channel-test-readout");
const testApply = byId<HTMLButtonElement>("channel-test-apply");
const testReset = byId<HTMLButtonElement>("channel-test-reset");
const monitor = byId<HTMLCanvasElement>("universe-monitor");

const presetPads = byId("preset-pads");
const presetAdd = byId<HTMLButtonElement>("preset-add");
const presetEditor = byId("preset-editor");
const presetStatus = byId("preset-status");
const presetErrors = byId("preset-errors");

const undoToast = byId<HTMLElement>("undo-toast");
const undoMessage = byId("undo-message");
const undoButton = byId<HTMLButtonElement>("undo-button");
let undoTimer: number | null = null;
let undoAction: (() => void) | null = null;

/** Masque la barre d'annulation et oublie l'action en attente. */
function hideUndoToast(): void {
  if (undoTimer !== null) window.clearTimeout(undoTimer);
  undoTimer = null;
  undoAction = null;
  undoToast.hidden = true;
}

/**
 * Annonce une suppression et laisse quelques secondes pour l'annuler.
 *
 * Les suppressions d'appareil et de point restent immédiates (le patch est
 * sauvé tout de suite), mais l'utilisateur peut revenir à l'état d'avant sans
 * avoir à recréer l'élément à la main.
 */
function showUndoToast(message: string, restore: () => void): void {
  if (undoTimer !== null) window.clearTimeout(undoTimer);
  undoMessage.textContent = message;
  undoAction = restore;
  undoToast.hidden = false;
  undoTimer = window.setTimeout(() => {
    undoTimer = null;
    undoAction = null;
    undoToast.hidden = true;
  }, 9000);
}

undoButton.addEventListener("click", () => {
  const restore = undoAction;
  hideUndoToast();
  restore?.();
});

// Le setup durable arrive du serveur avant la première lecture du patch : le
// profil du navigateur est temporaire, donc `localStorage` est vide au départ.
// L'attente est bornée dans `hydrateDmxState` et ne bloque pas indéfiniment.
installDmxPersistence();
await hydrateDmxState();
discardStaleActivePreset();

let patch: Patch = loadPatch();
let selectedId: string | null = patch.fixtures[0]?.id ?? null;
let showPointsOverlay = true;
let calibrating = false;
let calibrationId: string | null = null;
let calibrationKeepalive: number | null = null;
let gamepadRaf = 0;
let gamepadLastTs = 0;
let gamepadButtons: boolean[] = [];
/** Univers local : point de départ du test et source du moniteur. */
const universe = new Uint8Array(UNIVERSE_SIZE);
// La page de setup est un pilote de test : elle ne doit jamais déloger le show,
// qui reste la source de vérité de la salle.
const transport = new DmxTransport({ source: "test" });

/* ------------------------------------------------------- Effets manuels */

let presets: Preset[] = loadPresets();
let selectedPresetId: string | null = presets[0]?.id ?? null;
const initialActive = loadActivePreset();
let activePresetId: string | null = initialActive?.id ?? null;
let activeSerial = initialActive?.serial ?? 0;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;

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

/* ------------------------------------------------------ Calibrage mobile */

function setCalibrationSliders(
  pan: number,
  tilt: number,
  panFine = 0,
  tiltFine = 0,
): void {
  calibrationPan.value = String(pan);
  calibrationTilt.value = String(tilt);
  calibrationPanReadout.textContent = String(pan);
  calibrationTiltReadout.textContent = String(tilt);
  calibrationPanFine.value = String(panFine);
  calibrationTiltFine.value = String(tiltFine);
  calibrationPanFineReadout.textContent = String(panFine);
  calibrationTiltFineReadout.textContent = String(tiltFine);
}

/** Hauteur d'un appareil : canaux fins nécessaires au calibrage 16 bits. */
function hasFineAxis(fixture: Fixture, axis: "pan" | "tilt"): boolean {
  return fixture.channels.some((channel) => channel.fn === (axis === "pan" ? "pan-fin" : "tilt-fin"));
}

/** Écrit la trame de test de l'appareil : lui seul s'allume, en blanc plein. */
function writeCalibrationFrame(
  fixture: Fixture,
  pan: number,
  tilt: number,
  panFine = 0,
  tiltFine = 0,
): void {
  const frame = calibrationFrameFor(fixture, pan, tilt, panFine, tiltFine);
  universe.set(frame);
  transport.send(universe);
}

/** Coupe toute la trame de test. */
function clearCalibrationFixture(_fixture: Fixture): void {
  universe.fill(0);
  transport.send(universe);
}

function startCalibrationKeepalive(): void {
  if (calibrationKeepalive !== null) return;
  calibrationKeepalive = window.setInterval(() => {
    if (calibrating) transport.send(universe);
  }, CALIBRATION_KEEPALIVE_MS);
}

function stopCalibrationKeepalive(): void {
  if (calibrationKeepalive === null) return;
  window.clearInterval(calibrationKeepalive);
  calibrationKeepalive = null;
}

function stopCalibration(): void {
  if (!calibrating) return;
  const fixture = patch.fixtures.find((entry) => entry.id === calibrationId);
  calibrating = false;
  calibrationId = null;
  stopCalibrationKeepalive();
  stopGamepadLoop();
  if (fixture !== undefined) clearCalibrationFixture(fixture);
}

/**
 * Relevés pris en compte pour un appareil.
 *
 * Un scanner ne se calibre que sur la zone au sol : un ancien relevé écran,
 * mur ou plafond resté dans le patch est ignoré et disparaît au prochain
 * enregistrement.
 */
function calibrationSamplesFor(fixture: Fixture): CalibrationSample[] {
  const samples = fixture.calibrationSamples ?? [];
  if (fixture.category !== "scanner") return samples;
  const allowed = new Set(aimPointsForFixture(patch, fixture).map((point) => point.id));
  return samples.filter(
    (sample) => sample.pointId !== null && allowed.has(sample.pointId),
  );
}

function calibrationSummary(fixture: Fixture): string {
  if (fixture.mechanicalCalibration !== undefined) {
    return `repère mécanique ${fixture.mechanicalCalibration.forwardDeg}° · pan ` +
      `${fixture.mechanicalCalibration.pan} · tilt ${fixture.mechanicalCalibration.tilt}`;
  }
  const samples = calibrationSamplesFor(fixture);
  const count = samples.length;
  if (count === 0) return "aucun point calibré";
  const solution = solveMultiCalibration(fixture, samples);
  const base = count === 1 ? "1 point calibré" : `${count} points calibrés`;
  return isCalibrationCoherent(solution)
    ? base
    : `${base} · incohérents (${solution.rmsDeg.toFixed(1)}°)`;
}

function renderCalibration(fixture: Fixture | null): void {
  const eligible = fixture !== null && canCalibrateLive(fixture);
  calibrationBlock.hidden = !eligible;
  if (!eligible || fixture === null) return;

  const active = calibrating && calibrationId === fixture.id;
  calibrationToggle.textContent = active ? "Quitter le calibrage" : "Mode calibrage";
  calibrationToggle.setAttribute("aria-pressed", String(active));
  calibrationBody.hidden = !active;
  if (!active) {
    calibrationStatus.textContent = calibrationSummary(fixture);
    return;
  }
  calibrationPanReadout.textContent = calibrationPan.value;
  calibrationTiltReadout.textContent = calibrationTilt.value;
  calibrationPanFineReadout.textContent = calibrationPanFine.value;
  calibrationTiltFineReadout.textContent = calibrationTiltFine.value;
  calibrationPanFineField.hidden = !hasFineAxis(fixture, "pan");
  calibrationTiltFineField.hidden = !hasFineAxis(fixture, "tilt");
  renderCalibrationPointOptions(fixture);
  updateCalibrationHint(fixture);
  syncMechanicalCalibration(fixture);
  renderCalibrationSamples(fixture);
  startGamepadLoop();
}

function mechanicalForwardDeg(fixture: Fixture): number {
  const raw = Number(calibrationForward.value);
  return Number.isFinite(raw) ? raw : defaultForwardDeg(fixture);
}

/** Reflète le repère mécanique courant dans le sélecteur et le statut. */
function syncMechanicalCalibration(fixture: Fixture): void {
  const reading = fixture.mechanicalCalibration;
  calibrationForward.value = String(reading?.forwardDeg ?? defaultForwardDeg(fixture));
  calibrationMechanicalStatus.textContent = reading === undefined
    ? "Aucun repère mécanique : choisis une direction, règle les curseurs pour que le faisceau soit horizontal dans cette direction, puis relève."
    : `Repère ${reading.forwardDeg}° · pan ${reading.pan} · tilt ${reading.tilt}` +
      (reading.panFine !== undefined ? ` · pan fin ${reading.panFine}` : "") +
      (reading.tiltFine !== undefined ? ` · tilt fin ${reading.tiltFine}` : "");
}

/** Remplit la liste des points de visée du calibrage guidé. */
function renderCalibrationPointOptions(fixture: Fixture): void {
  const current = calibrationPoint.value;
  const points = aimPointsForFixture(patch, fixture);
  calibrationPoint.replaceChildren();
  for (const point of points) {
    const option = document.createElement("option");
    option.value = point.id;
    option.textContent = point.name;
    calibrationPoint.append(option);
  }
  if (points.some((point) => point.id === current)) {
    calibrationPoint.value = current;
  } else if (points[0] !== undefined) {
    calibrationPoint.value = points[0].id;
  }
}

/** Affiche les relevés persistés et leurs résidus de calibrage. */
function renderCalibrationSamples(fixture: Fixture): void {
  calibrationSamples.replaceChildren();
  const samples = calibrationSamplesFor(fixture);
  if (samples.length === 0) {
    const note = document.createElement("p");
    note.className = "note";
    note.textContent = "Aucun relevé. Un seul point suffit pour caler le zéro ; deux ou trois points étalés confirment la géométrie (repères approximatifs acceptés).";
    calibrationSamples.append(note);
    return;
  }
  const solution = solveMultiCalibration(fixture, samples);
  const coherent = isCalibrationCoherent(solution);
  const summary = document.createElement("p");
  summary.className = coherent ? "note" : "note calibration-warning";
  summary.textContent = coherent
    ? `${samples.length} relevé(s), résidu moyen ${solution.rmsDeg.toFixed(1)}°.`
    : `${samples.length} relevé(s), résidu moyen ${solution.rmsDeg.toFixed(1)}° : relevés incohérents, le faisceau peut viser à côté. Vérifie la position, les courses et les inversions, puis efface les relevés et recommence.`;
  const clear = document.createElement("button");
  clear.className = "btn";
  clear.type = "button";
  clear.textContent = "Tout effacer";
  clear.addEventListener("click", () => {
    commit(() => {
      fixture.calibrationSamples = undefined;
    });
    calibrationStatus.textContent = "Relevés effacés · reprends le calibrage point par point";
    renderFixtureDetail();
    paintSimulator();
  });
  const summaryRow = document.createElement("div");
  summaryRow.className = "calibration-summary";
  summaryRow.append(summary, clear);
  calibrationSamples.append(summaryRow);
  for (const sample of samples) {
    const residual = solution.residuals.find((entry) => entry.sampleId === sample.id);
    const row = document.createElement("div");
    row.className = "calibration-sample";
    const label = document.createElement("span");
    const residualText = residual === undefined
      ? ""
      : ` · écart pan ${residual.panErrorDeg.toFixed(1)}° · tilt ${residual.tiltErrorDeg.toFixed(1)}°`;
    label.textContent =
      `${sample.label} · pan ${sample.pan} · tilt ${sample.tilt}${residualText}`;
    const actions = document.createElement("span");
    actions.className = "calibration-sample-actions";
    const send = document.createElement("button");
    send.className = "btn";
    send.type = "button";
    send.textContent = "Envoyer";
    send.addEventListener("click", () => {
      const dmx = calibrationDmxForSample(sample);
      setCalibrationSliders(
        dmx.pan,
        dmx.tilt,
        dmx.panFine ?? 0,
        dmx.tiltFine ?? 0,
      );
      writeCalibrationFrame(
        fixture,
        dmx.pan,
        dmx.tilt,
        dmx.panFine ?? 0,
        dmx.tiltFine ?? 0,
      );
      calibrationStatus.textContent =
        `${sample.label} · position enregistrée · pan ${dmx.pan} · tilt ${dmx.tilt}`;
      paintSimulator();
    });
    const remove = document.createElement("button");
    remove.className = "btn";
    remove.type = "button";
    remove.textContent = "Retirer";
    remove.addEventListener("click", () => {
      const remaining = samples.filter((entry) => entry.id !== sample.id);
      const next = solveMultiCalibration(fixture, remaining);
      commit(() => {
        fixture.calibrationSamples = remaining.length === 0 ? undefined : remaining;
        fixture.placement.orientation = next.orientation;
      });
      renderCalibration(fixture);
      paintSimulator();
    });
    actions.append(send, remove);
    row.append(label, actions);
    calibrationSamples.append(row);
  }
}

function enterCalibration(fixture: Fixture): void {
  calibrating = true;
  calibrationId = fixture.id;
  startCalibrationKeepalive();
  const points = aimPointsForFixture(patch, fixture);
  const point =
    points.find((entry) => entry.id === "auto-zone-centre") ?? points[0];
  if (point !== undefined) {
    const saved = recordedSampleForPoint(fixture, point.id);
    const dmx = saved === null
      ? calibrationDmxForTarget(fixture, point.position)
      : calibrationDmxForSample(saved);
    calibrationPoint.value = point.id;
    setCalibrationSliders(dmx.pan, dmx.tilt, dmx.panFine ?? 0, dmx.tiltFine ?? 0);
    writeCalibrationFrame(
      fixture,
      dmx.pan,
      dmx.tilt,
      dmx.panFine ?? 0,
      dmx.tiltFine ?? 0,
    );
    calibrationStatus.textContent = saved === null
      ? `${point.name} · pan ${dmx.pan} · tilt ${dmx.tilt}`
      : `${point.name} · position enregistrée · pan ${dmx.pan} · tilt ${dmx.tilt}`;
  }
  renderCalibration(fixture);
  if (point !== undefined) {
    calibrationPoint.value = point.id;
    updateCalibrationHint(fixture);
  }
  startGamepadLoop();
  paintSimulator();
}

function renderAll(): void {
  roomWidth.value = String(patch.room.width);
  roomDepth.value = String(patch.room.depth);
  roomHeight.value = String(patch.room.height);
  roomTruss.value = String(patch.room.trussHeight);
  renderZone();
  renderScreen();
  renderPoints();
  renderFixtureList();
  renderFixtureDetail();
}

/**
 * Réaffiche la zone dans le panneau.
 *
 * Quand la zone morte est désactivée, ses champs gardent un brouillon plausible
 * au lieu de vider la zone : la cocher redonne tout de suite une zone morte
 * utilisable, sans repasser par zéro.
 */
function renderZone(): void {
  const zone = patch.zone;
  zoneAreaX.value = String(zone.area.center.x);
  zoneAreaZ.value = String(zone.area.center.z);
  zoneAreaRadius.value = String(zone.area.radius);
  zoneHeight.value = String(zone.height);

  const dead = zone.dead;
  zoneDeadEnabled.checked = dead !== null;
  zoneDeadX.value = String(dead?.center.x ?? zone.area.center.x);
  zoneDeadZ.value = String(dead?.center.z ?? zone.area.center.z);
  zoneDeadRadius.value = String(dead?.radius ?? Math.max(0.1, zone.area.radius * 0.4));
  for (const input of [zoneDeadX, zoneDeadZ, zoneDeadRadius]) {
    input.disabled = dead === null;
  }
}

/** Réaffiche l'écran de projection dans le panneau. */
function renderScreen(): void {
  screenEnabled.checked = patch.screenEnabled !== false;
  screenFields.hidden = patch.screenEnabled === false;
  const screen = patch.screen;
  screenWidth.value = String(screen.width);
  screenHeight.value = String(screen.height);
  screenX.value = String(screen.center.x);
  screenY.value = String(screen.center.y);
  screenZ.value = String(screen.center.z);
  screenYaw.value = String(screen.yawDeg);
}

/** Réaffiche la bibliothèque de points : compteur auto et lignes personnalisées. */
function renderPoints(): void {
  const auto = autoAimPoints(patch);
  pointsCount.textContent =
    patch.screenEnabled === false
      ? `${auto.length} points automatiques dérivés de la salle et de la zone.`
      : `${auto.length} points automatiques dérivés de la salle, de la zone et de l'écran.`;
  customPoints.replaceChildren();
  if (patch.points.length === 0) {
    const empty = document.createElement("p");
    empty.className = "note";
    empty.textContent = "Aucun point personnalisé pour l'instant.";
    customPoints.append(empty);
    return;
  }
  for (const point of patch.points) {
    customPoints.append(pointRow(point));
  }
}

function pointRow(point: AimPoint): HTMLElement {
  const row = document.createElement("div");
  row.className = "point-row";
  row.dataset.pointId = point.id;
  const fields: Array<[string, "name" | "x" | "y" | "z"]> = [
    ["Nom", "name"],
    ["X", "x"],
    ["Y", "y"],
    ["Z", "z"],
  ];
  for (const [label, field] of fields) {
    const wrapper = document.createElement("label");
    wrapper.className = "field";
    const caption = document.createElement("span");
    caption.textContent = label;
    const input = document.createElement("input");
    if (field === "name") {
      input.type = "text";
      input.value = point.name;
    } else {
      input.type = "number";
      input.step = "0.1";
      input.value = String(point.position[field]);
    }
    input.addEventListener("input", () => {
      if (field === "name") {
        if (input.value.trim() === "") return;
        commit(() => {
          point.name = input.value.trim().slice(0, 40);
        });
      } else {
        if (input.value.trim() === "") return;
        const value = readNumber(input);
        if (!Number.isFinite(value)) return;
        commit(() => {
          point.position[field] = value;
        });
        const selected = selectedFixture();
        if (selected !== null) renderReach(selected);
      }
      paintSimulator();
    });
    wrapper.append(caption, input);
    row.append(wrapper);
  }
  const remove = document.createElement("button");
  remove.className = "btn";
  remove.type = "button";
  remove.textContent = "Supprimer";
  remove.addEventListener("click", () => {
    const snapshot = structuredClone(patch);
    const pointName = point.name;
    commit(() => {
      patch.points = patch.points.filter((entry) => entry.id !== point.id);
    });
    renderPoints();
    const selected = selectedFixture();
    if (selected !== null) renderReach(selected);
    paintSimulator();
    showUndoToast(`Point « ${pointName} » supprimé.`, () => {
      patch = snapshot;
      savePatch(patch);
      renderAll();
      paintSimulator();
    });
  });
  row.append(remove);
  return row;
}

pointAdd.addEventListener("click", () => {
  let index = patch.points.length + 1;
  while (patch.points.some((entry) => entry.id === `point-${index}`)) index += 1;
  const point: AimPoint = {
    id: `point-${index}`,
    name: `Point ${index}`,
    position: {
      x: patch.zone.area.center.x,
      y: patch.zone.height,
      z: patch.zone.area.center.z,
    },
    kind: "custom",
  };
  commit(() => {
    patch.points = [...patch.points, point];
  });
  renderPoints();
  const selected = selectedFixture();
  if (selected !== null) renderReach(selected);
  paintSimulator();
});

function renderFixtureList(): void {
  fixtureList.replaceChildren();

  if (patch.fixtures.length === 0) {
    const empty = document.createElement("p");
    empty.className = "fixture-empty";
    empty.textContent =
      "Aucun appareil. Choisis un gabarit, ajoute-le, puis place-le dans le simulateur.";
    fixtureList.append(empty);
    return;
  }

  for (const fixture of patch.fixtures) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "fixture-row";
    if (fixture.id === selectedId) row.classList.add("is-selected");
    if (hasAddressConflict(patch, fixture.id)) row.classList.add("is-conflict");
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
    const conflict = hasAddressConflict(patch, fixture.id) ? " · conflit" : "";
    const role = fixture.role === "accent" ? "accent · " : "";
    meta.textContent = `${role}${CATEGORY_LABELS[fixture.category]} · ${addressLabel(fixture)}${conflict}`;

    row.append(name, meta);
    fixtureList.append(row);
  }
}

function addressLabel(fixture: Fixture): string {
  const range = addressRange(fixture);
  if (range === null) return "aucun canal";
  return range.first === range.last
    ? `adresse ${range.first}`
    : `adresses ${range.first} à ${range.last}`;
}

function renderFixtureDetail(): void {
  fixtureChannels.replaceChildren();
  const fixture = selectedFixture();
  if (
    calibrating &&
    (fixture === null || fixture.id !== calibrationId || !canCalibrateLive(fixture))
  ) {
    stopCalibration();
  }
  const hasFixture = fixture !== null;
  fixtureDelete.disabled = !hasFixture;
  fixtureAddressAuto.disabled = !hasFixture;
  fixtureDuplicate.disabled = !hasFixture;
  fixtureChannelAdd.disabled = !hasFixture;

  // Le choix des cibles d'un effet suit le patch : un appareil renommé ou
  // supprimé doit disparaître de l'éditeur sans recharger la page.
  renderPresets();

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
    fixtureMount.value = "sol";
    fixtureAimReadout.textContent = "pan 0° · tilt 0°";
    panInvert.checked = false;
    tiltInvert.checked = false;
    renderCalibration(null);
    fixtureReach.replaceChildren();
    fixtureRole.value = "ambiance";
    return;
  }

  fixtureDetail.disabled = false;
  fixtureTag.textContent = `${fixture.category} · ${fixture.id}`;
  fixtureName.value = fixture.name;
  fixtureCategory.value = fixture.category;
  fixtureRole.value = fixture.role ?? "ambiance";
  fixtureAddress.value = String(fixture.channels[0]?.address ?? 1);
  fixtureMount.value = fixture.placement.mount ?? mountFromHeight(fixture.placement.position.y);
  fixtureX.value = String(fixture.placement.position.x);
  fixtureY.value = String(fixture.placement.position.y);
  fixtureZ.value = String(fixture.placement.position.z);
  renderAimReadout(fixture);
  panZero.value = String(fixture.placement.orientation.panZeroDeg);
  tiltZero.value = String(fixture.placement.orientation.tiltZeroDeg);
  panRange.value = String(fixture.placement.orientation.panRangeDeg);
  tiltRange.value = String(fixture.placement.orientation.tiltRangeDeg);
  panInvert.checked = fixture.placement.invert.pan;
  tiltInvert.checked = fixture.placement.invert.tilt;

  fixture.channels.forEach((_channel, index) => {
    fixtureChannels.append(channelRow(fixture, index));
  });
  renderCalibration(fixture);
  renderReach(fixture);
}

/** Diagnostic d'atteignabilité des points de visée pour la tête sélectionnée. */
function renderReach(fixture: Fixture): void {
  fixtureReach.replaceChildren();
  if (!isMobile(fixture)) {
    fixtureReach.hidden = true;
    return;
  }
  fixtureReach.hidden = false;
  const heading = document.createElement("p");
  heading.className = "note";
  const reach = aimPointsForFixture(patch, fixture).map((point) => aimReach(fixture, point));
  const ok = reach.filter((entry) => entry.reachable);
  heading.textContent = `Visée : ${ok.length} / ${reach.length} points atteignables par cette tête.`;
  fixtureReach.append(heading);
  const limit = reach
    .filter((entry) => !entry.reachable)
    .sort((a, b) => b.panMarginDeg - a.panMarginDeg);
  if (limit.length === 0) return;
  const list = document.createElement("ul");
  for (const entry of limit.slice(0, 6)) {
    const item = document.createElement("li");
    item.textContent =
      `${entry.point.name} : pan ${entry.panRelDeg.toFixed(0)}°, ` +
      `tilt ${entry.tiltRelDeg.toFixed(0)}° (course ${fixture.placement.orientation.panRangeDeg}° / ` +
      `${fixture.placement.orientation.tiltRangeDeg}°)`;
    list.append(item);
  }
  fixtureReach.append(list);
}

/** Accroche déduite de la hauteur, pour un patch migré sans `mount`. */
function mountFromHeight(y: number): FixtureMount {
  if (y <= 0.05) return "sol";
  if (Math.abs(y - patch.room.trussHeight) <= 0.3) return "pont";
  return "mur";
}

/** Affiche la visée réelle, en degrés, à côté du bouton. */
function renderAimReadout(fixture: Fixture): void {
  const { panZeroDeg, tiltZeroDeg } = fixture.placement.orientation;
  fixtureAimReadout.textContent = `pan ${panZeroDeg}° · tilt ${tiltZeroDeg}°`;
}

/** Met à jour X/Y/Z sans reconstruire la table des canaux pendant un glisser. */
function renderPositionInputs(fixture: Fixture): void {
  fixtureX.value = String(fixture.placement.position.x);
  fixtureY.value = String(fixture.placement.position.y);
  fixtureZ.value = String(fixture.placement.position.z);
}

function channelRow(fixture: Fixture, index: number): HTMLTableRowElement {
  const channel = fixture.channels[index];
  const channelNumber = index + 1;
  const row = document.createElement("tr");

  const offset = document.createElement("td");
  offset.textContent = String(channelNumber);

  const fnCell = document.createElement("td");
  const fnSelect = document.createElement("select");
  fnSelect.setAttribute("aria-label", `Fonction du canal ${channelNumber}`);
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
  minInput.setAttribute("aria-label", `Minimum du canal ${channelNumber}`);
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
  maxInput.setAttribute("aria-label", `Maximum du canal ${channelNumber}`);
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
  invertInput.setAttribute("aria-label", `Inverser le canal ${channelNumber}`);
  invertInput.checked = channel?.invert === true;
  invertInput.addEventListener("change", () => {
    const target = fixture.channels[index];
    if (target === undefined) return;
    commit(() => {
      target.invert = invertInput.checked;
    });
  });
  invertCell.append(invertInput);

  const removeCell = document.createElement("td");
  const removeButton = document.createElement("button");
  removeButton.type = "button";
  removeButton.className = "channel-remove";
  removeButton.textContent = "✕";
  removeButton.title = "Supprimer le canal";
  removeButton.setAttribute("aria-label", `Supprimer le canal ${index + 1}`);
  removeButton.addEventListener("click", () => {
    const target = fixture.channels[index];
    if (target === undefined) return;
    commit(() => {
      const position = fixture.channels.indexOf(target);
      if (position >= 0) fixture.channels.splice(position, 1);
    });
    renderFixtureList();
    renderFixtureDetail();
  });
  removeCell.append(removeButton);

  row.append(offset, fnCell, minCell, maxCell, invertCell, removeCell);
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

  const name = uniqueName(
    template.name,
    patch.fixtures.map((entry) => entry.name),
  );
  const fixture = instantiateTemplate(
    template,
    start,
    uniqueId(
      slugify(name),
      patch.fixtures.map((entry) => entry.id),
    ),
    name,
  );
  // Placement de départ cohérent avec la catégorie et la salle : l'appareil
  // arrive à un endroit plausible au lieu de l'origine, et vise déjà le centre.
  fixture.placement = defaultPlacement(template.category, patch.room, patch.room.trussHeight);
  commit(() => {
    patch.fixtures.push(fixture);
  });
  selectedId = fixture.id;
  renderAll();
});

fixtureDelete.addEventListener("click", () => {
  const fixture = selectedFixture();
  if (fixture === null) return;
  const snapshot = structuredClone(patch);
  const previousSelected = selectedId;
  const removedName = fixture.name;
  stopCalibration();
  commit(() => {
    patch.fixtures = patch.fixtures.filter((entry) => entry.id !== fixture.id);
  });
  selectedId = patch.fixtures[0]?.id ?? null;
  renderFixtureList();
  renderFixtureDetail();
  paintSimulator();
  showUndoToast(`Appareil « ${removedName} » supprimé.`, () => {
    patch = snapshot;
    selectedId = previousSelected;
    savePatch(patch);
    renderAll();
    paintSimulator();
  });
});

fixtureChannelAdd.addEventListener("click", () => {
  const fixture = selectedFixture();
  if (fixture === null) return;

  // Un appareil réel occupe des adresses consécutives : on refuse plutôt que
  // d'aller chercher un trou plus loin, sinon la table DMX ne correspond plus.
  const address = appendChannelAddress(patch, fixture);
  if (address === null) {
    renderErrors([
      "ajout impossible : le canal suivant est hors univers ou déjà utilisé",
    ]);
    return;
  }

  commit(() => {
    fixture.channels.push({ address, fn: suggestChannelFunction(fixture) });
  });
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

fixtureRole.addEventListener("change", () => {
  const fixture = selectedFixture();
  if (fixture === null) return;
  commit(() => {
    fixture.role = fixtureRole.value as FixtureRole;
  });
  renderFixtureList();
});

/** Décale toute la plage d'un appareil, offsets relatifs compris. */
function shiftAddresses(fixture: Fixture, target: number): void {
  const range = addressRange(fixture);
  if (range === null) return;

  const delta = target - range.first;
  if (delta === 0) return;
  commit(() => {
    for (const channel of fixture.channels) channel.address += delta;
  });
  renderFixtureList();
}

fixtureAddress.addEventListener("input", () => {
  const fixture = selectedFixture();
  if (fixture === null) return;

  const target = Number(fixtureAddress.value);
  if (!Number.isInteger(target)) return;
  shiftAddresses(fixture, target);
});

fixtureAddressAuto.addEventListener("click", () => {
  const fixture = selectedFixture();
  if (fixture === null) return;

  // allocateAddress place tout l'appareil d'un bloc : sans plage libre, on
  // laisse les adresses en place et on explique pourquoi.
  const start = allocateAddress(patch, fixture.channels.length);
  if (start === null) {
    renderErrors(["plus de place dans l'univers"]);
    return;
  }
  shiftAddresses(fixture, start);
  renderFixtureDetail();
});

fixtureDuplicate.addEventListener("click", () => {
  const source = selectedFixture();
  if (source === null) return;

  const start = allocateAddress(patch, source.channels.length);
  if (start === null) {
    renderErrors(["plus de place dans l'univers"]);
    return;
  }

  const name = uniqueName(
    source.name,
    patch.fixtures.map((entry) => entry.name),
  );
  const id = uniqueId(
    slugify(name),
    patch.fixtures.map((entry) => entry.id),
  );
  const clone = cloneFixture(source, start, id, name);
  commit(() => {
    patch.fixtures.push(clone);
  });
  selectedId = id;
  renderAll();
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

fixtureMount.addEventListener("change", () => {
  const fixture = selectedFixture();
  if (fixture === null) return;
  const mount = fixtureMount.value as FixtureMount;
  const y =
    mount === "sol"
      ? 0
      : mount === "pont"
        ? patch.room.trussHeight
        : fixture.placement.position.y > 0.05
          ? fixture.placement.position.y
          : patch.room.height / 2;
  const position = snapPosition({ ...fixture.placement.position, y }, patch.room, {
    trussHeightM: patch.room.trussHeight,
  });

  commit(() => {
    fixture.placement.mount = mount;
    fixture.placement.position = position;
  });
  renderFixtureDetail();
});

fixtureAim.addEventListener("click", () => {
  const fixture = selectedFixture();
  if (fixture === null) return;

  // Viser ne change que le zéro mécanique : les courses et les inversions
  // restent celles réglées pour l'appareil.
  commit(() => {
    fixture.placement.orientation = orientationTowards(
      fixture.placement.position,
      aimTarget(patch.room),
      fixture.placement.orientation.panRangeDeg,
      fixture.placement.orientation.tiltRangeDeg,
    );
  });
  renderFixtureDetail();
});

/* ------------------------------------------------------ Calibrage en direct */

calibrationToggle.addEventListener("click", () => {
  const fixture = selectedFixture();
  if (fixture === null) return;
  if (calibrating) {
    stopCalibration();
    renderCalibration(fixture);
    paintSimulator();
    return;
  }
  if (canCalibrateLive(fixture)) enterCalibration(fixture);
});

function onCalibrationSlider(): void {
  const fixture = selectedFixture();
  if (fixture === null || !calibrating || calibrationId !== fixture.id) return;
  const pan = Number(calibrationPan.value);
  const tilt = Number(calibrationTilt.value);
  const panFine = Number(calibrationPanFine.value);
  const tiltFine = Number(calibrationTiltFine.value);
  calibrationPanReadout.textContent = String(pan);
  calibrationTiltReadout.textContent = String(tilt);
  calibrationPanFineReadout.textContent = String(panFine);
  calibrationTiltFineReadout.textContent = String(tiltFine);
  writeCalibrationFrame(fixture, pan, tilt, panFine, tiltFine);
  updateCalibrationHint(fixture);
}

calibrationPan.addEventListener("input", onCalibrationSlider);
calibrationTilt.addEventListener("input", onCalibrationSlider);
calibrationPanFine.addEventListener("input", onCalibrationSlider);
calibrationTiltFine.addEventListener("input", onCalibrationSlider);

function currentCalibrationPoint(fixture: Fixture): AimPoint | null {
  return (
    aimPointsForFixture(patch, fixture).find(
      (entry) => entry.id === calibrationPoint.value,
    ) ?? null
  );
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

/** Valeurs DMX attendues du point sélectionné : relevé mémorisé ou géométrie. */
function calibrationExpectedFor(fixture: Fixture, point: AimPoint): FixtureCalibrationPoint {
  const saved = recordedSampleForPoint(fixture, point.id);
  return saved === null
    ? calibrationDmxForTarget(fixture, point.position)
    : calibrationDmxForSample(saved);
}

/** Affiche l'écart entre les curseurs courants et la cible du point choisi. */
function updateCalibrationHint(fixture: Fixture): void {
  const point = currentCalibrationPoint(fixture);
  if (point === null) {
    calibrationTargetHint.textContent = "";
    return;
  }
  const expected = calibrationExpectedFor(fixture, point);
  const pan = Number(calibrationPan.value);
  const tilt = Number(calibrationTilt.value);
  const panFine = Number(calibrationPanFine.value);
  const tiltFine = Number(calibrationTiltFine.value);
  const fine = [];
  if (hasFineAxis(fixture, "pan")) fine.push(`fin pan ${panFine}`);
  if (hasFineAxis(fixture, "tilt")) fine.push(`fin tilt ${tiltFine}`);
  calibrationTargetHint.textContent =
    `${point.name} · attendu pan ${expected.pan} / tilt ${expected.tilt} · ` +
    `actuel pan ${pan} / tilt ${tilt} · écart pan ${signed(expected.pan - pan)} / ` +
    `tilt ${signed(expected.tilt - tilt)}` +
    (fine.length > 0 ? ` · ${fine.join(" · ")}` : "");
}

/** Envoie la tête sur le point sélectionné, ou sur la position relevée s'il existe. */
function sendCalibrationToPoint(): void {
  const fixture = selectedFixture();
  if (fixture === null || !calibrating) return;
  const point = currentCalibrationPoint(fixture);
  if (point === null) return;
  const saved = recordedSampleForPoint(fixture, point.id);
  const dmx = calibrationExpectedFor(fixture, point);
  setCalibrationSliders(dmx.pan, dmx.tilt, dmx.panFine ?? 0, dmx.tiltFine ?? 0);
  writeCalibrationFrame(fixture, dmx.pan, dmx.tilt, dmx.panFine ?? 0, dmx.tiltFine ?? 0);
  updateCalibrationHint(fixture);
  calibrationStatus.textContent = saved === null
    ? `${point.name} · pan ${dmx.pan} · tilt ${dmx.tilt}`
    : `${point.name} · position enregistrée · pan ${dmx.pan} · tilt ${dmx.tilt}`;
  paintSimulator();
}

/** Enregistre la position courante comme relevé du point sélectionné. */
function recordCalibrationPoint(): void {
  const fixture = selectedFixture();
  if (fixture === null || !calibrating) return;
  const point = currentCalibrationPoint(fixture);
  if (point === null) return;
  const pan = Number(calibrationPan.value);
  const tilt = Number(calibrationTilt.value);
  const panFine = hasFineAxis(fixture, "pan") ? Number(calibrationPanFine.value) : undefined;
  const tiltFine = hasFineAxis(fixture, "tilt") ? Number(calibrationTiltFine.value) : undefined;
  const sample: CalibrationSample = {
    id: `releve-${(fixture.calibrationSamples?.length ?? 0) + 1}-${Math.round(performance.now())}`,
    pointId: point.id,
    label: point.name,
    target: { ...point.position },
    pan,
    tilt,
    ...(panFine !== undefined ? { panFine } : {}),
    ...(tiltFine !== undefined ? { tiltFine } : {}),
    enabled: true,
  };
  const existing = calibrationSamplesFor(fixture).filter((entry) => entry.pointId !== point.id);
  const samples = [...existing, sample].slice(-12);
  const solution = solveMultiCalibration(fixture, samples);
  const coherent = isCalibrationCoherent(solution);
  commit(() => {
    fixture.calibrationSamples = samples;
    fixture.placement.orientation = solution.orientation;
  });
  calibrationStatus.textContent = coherent
    ? `${point.name} enregistré · pan ${pan} · tilt ${tilt} · zéro pan ${solution.orientation.panZeroDeg}° · tilt ${solution.orientation.tiltZeroDeg}°`
    : `${point.name} enregistré avec un écart moyen de ${solution.rmsDeg.toFixed(1)}° ` +
      `(seuil ${CALIBRATION_MAX_RMS_DEG}°) · pan ${pan} · tilt ${tilt} · ` +
      `zéro pan ${solution.orientation.panZeroDeg}° · tilt ${solution.orientation.tiltZeroDeg}° · ` +
      "vérifie la position, les courses et les inversions";
  renderFixtureDetail();
  writeCalibrationFrame(fixture, pan, tilt, panFine ?? 0, tiltFine ?? 0);
  paintSimulator();
}

/** Change de point de visée et envoie la tête sur sa cible ou son relevé. */
function selectCalibrationPoint(fixture: Fixture, delta: number): void {
  const points = aimPointsForFixture(patch, fixture);
  if (points.length === 0) return;
  const current = points.findIndex((entry) => entry.id === calibrationPoint.value);
  const index = (Math.max(0, current) + delta + points.length * 2) % points.length;
  const point = points[index];
  if (point === undefined) return;
  calibrationPoint.value = point.id;
  sendCalibrationToPoint();
}

calibrationPoint.addEventListener("change", () => {
  const fixture = selectedFixture();
  if (fixture !== null && calibrating) updateCalibrationHint(fixture);
});

calibrationPointSend.addEventListener("click", sendCalibrationToPoint);
calibrationPointRecord.addEventListener("click", recordCalibrationPoint);

/* ------------------------------------------ Repère mécanique sans salle mesurée */

calibrationForward.addEventListener("change", () => {
  const fixture = selectedFixture();
  if (fixture === null || !calibrating) return;
  const reading = fixture.mechanicalCalibration;
  if (reading === undefined) {
    updateCalibrationHint(fixture);
    return;
  }
  const forwardDeg = mechanicalForwardDeg(fixture);
  const next = { ...reading, forwardDeg };
  const orientation = solveMechanicalCalibration(fixture, next);
  commit(() => {
    fixture.mechanicalCalibration = next;
    fixture.placement.orientation = orientation;
  });
  calibrationStatus.textContent =
    `Repère ${forwardDeg}° · zéro pan ${orientation.panZeroDeg}° · tilt ${orientation.tiltZeroDeg}°`;
  renderFixtureDetail();
  paintSimulator();
});

calibrationMechanicalSend.addEventListener("click", () => {
  const fixture = selectedFixture();
  if (fixture === null || !calibrating) return;
  const forwardDeg = mechanicalForwardDeg(fixture);
  const dmx = mechanicalReferenceDmx(fixture, forwardDeg);
  setCalibrationSliders(dmx.pan, dmx.tilt, dmx.panFine ?? 0, dmx.tiltFine ?? 0);
  writeCalibrationFrame(fixture, dmx.pan, dmx.tilt, dmx.panFine ?? 0, dmx.tiltFine ?? 0);
  calibrationMechanicalStatus.textContent =
    `Repère ${forwardDeg}° envoyé · pan ${dmx.pan} · tilt ${dmx.tilt}`;
  paintSimulator();
});

calibrationMechanicalRecord.addEventListener("click", () => {
  const fixture = selectedFixture();
  if (fixture === null || !calibrating) return;
  const forwardDeg = mechanicalForwardDeg(fixture);
  const pan = Number(calibrationPan.value);
  const tilt = Number(calibrationTilt.value);
  const panFine = hasFineAxis(fixture, "pan") ? Number(calibrationPanFine.value) : undefined;
  const tiltFine = hasFineAxis(fixture, "tilt") ? Number(calibrationTiltFine.value) : undefined;
  const reading = {
    forwardDeg,
    pan,
    ...(panFine !== undefined ? { panFine } : {}),
    tilt,
    ...(tiltFine !== undefined ? { tiltFine } : {}),
  };
  const orientation = solveMechanicalCalibration(fixture, reading);
  commit(() => {
    fixture.mechanicalCalibration = reading;
    fixture.placement.orientation = orientation;
  });
  calibrationStatus.textContent =
    `Repère ${forwardDeg}° enregistré · zéro pan ${orientation.panZeroDeg}° · ` +
    `tilt ${orientation.tiltZeroDeg}°`;
  renderFixtureDetail();
  writeCalibrationFrame(fixture, pan, tilt, panFine ?? 0, tiltFine ?? 0);
  paintSimulator();
});

/* --------------------------------------------------- Manette de calibrage */

function firstConnectedGamepad(): Gamepad | null {
  if (typeof navigator.getGamepads !== "function") return null;
  for (const pad of navigator.getGamepads()) {
    if (pad !== null && pad.connected) return pad;
  }
  return null;
}

function setGamepadHint(text: string): void {
  if (calibrationGamepad.textContent !== text) calibrationGamepad.textContent = text;
}

function startGamepadLoop(): void {
  if (gamepadRaf !== 0) return;
  gamepadLastTs = performance.now();
  gamepadButtons = [];
  gamepadRaf = requestAnimationFrame(gamepadLoop);
}

function stopGamepadLoop(): void {
  if (gamepadRaf !== 0) cancelAnimationFrame(gamepadRaf);
  gamepadRaf = 0;
  gamepadButtons = [];
}

function gamepadLoop(now: number): void {
  if (!calibrating) {
    gamepadRaf = 0;
    return;
  }
  gamepadRaf = requestAnimationFrame(gamepadLoop);
  const fixture = selectedFixture();
  if (fixture === null || fixture.id !== calibrationId) return;

  const pad = firstConnectedGamepad();
  if (pad === null) {
    gamepadButtons = [];
    gamepadLastTs = now;
    setGamepadHint(
      "Manette : branche une manette puis appuie sur un bouton pour la détecter. " +
        "Stick gauche pan/tilt, stick droit fin ou lent, A relever, B envoyer, LB/RB changer de point.",
    );
    return;
  }

  const dt = Math.min(0.05, Math.max(0, (now - gamepadLastTs) / 1000));
  gamepadLastTs = now;
  const pressed = pad.buttons.map((button) => button.pressed);
  const edge = (index: number): boolean =>
    pressed[index] === true && gamepadButtons[index] !== true;
  const record = edge(GAMEPAD_BUTTONS.record);
  const send = edge(GAMEPAD_BUTTONS.send);
  const previousPoint = edge(GAMEPAD_BUTTONS.previousPoint);
  const nextPoint = edge(GAMEPAD_BUTTONS.nextPoint);
  gamepadButtons = pressed;

  const label = pad.id.trim() === "" ? "manette connectée" : pad.id;
  const hasPanFine = hasFineAxis(fixture, "pan");
  const hasTiltFine = hasFineAxis(fixture, "tilt");
  setGamepadHint(
    `Manette : ${label} · stick gauche pan/tilt · stick droit ${hasPanFine || hasTiltFine ? "fin" : "lent"} · A relever · B envoyer · LB/RB changer de point`,
  );

  if (previousPoint || nextPoint) {
    selectCalibrationPoint(fixture, nextPoint ? 1 : -1);
    return;
  }
  if (send) {
    sendCalibrationToPoint();
    return;
  }
  if (record) {
    recordCalibrationPoint();
    return;
  }

  const next = applyGamepadSticks({
    values: {
      pan: Number(calibrationPan.value),
      tilt: Number(calibrationTilt.value),
      panFine: Number(calibrationPanFine.value),
      tiltFine: Number(calibrationTiltFine.value),
    },
    left: { x: pad.axes[0] ?? 0, y: pad.axes[1] ?? 0 },
    right: { x: pad.axes[2] ?? 0, y: pad.axes[3] ?? 0 },
    hasPanFine,
    hasTiltFine,
    dtSec: dt,
  });
  if (
    next.pan !== Number(calibrationPan.value) ||
    next.tilt !== Number(calibrationTilt.value) ||
    next.panFine !== Number(calibrationPanFine.value) ||
    next.tiltFine !== Number(calibrationTiltFine.value)
  ) {
    setCalibrationSliders(next.pan, next.tilt, next.panFine, next.tiltFine);
    writeCalibrationFrame(fixture, next.pan, next.tilt, next.panFine, next.tiltFine);
    updateCalibrationHint(fixture);
  }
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
  [roomTruss, "trussHeight"],
] as const) {
  input.addEventListener("input", () => {
    commit(() => {
      patch.room[axis] = readNumber(input);
    });
    renderPoints();
    paintSimulator();
  });
}

/* --------------------------------------------------------- Zone visée */

/** Applique un champ numérique de zone, avec le même garde-fou que le reste. */
function bindZoneNumber(
  input: HTMLInputElement,
  write: (zone: AimZone, value: number) => void,
  needsDead = false,
): void {
  input.addEventListener("input", () => {
    // Les champs de la zone morte restent visibles quand elle est désactivée :
    // les modifier ne doit pas la ressusciter par surprise.
    if (needsDead && patch.zone.dead === null) return;
    if (input.value.trim() === "") return;
    const value = readNumber(input);
    if (Number.isNaN(value)) return;
    commit(() => {
      write(patch.zone, value);
    });
    renderPoints();
    paintSimulator();
  });
}

bindZoneNumber(zoneAreaX, (zone, value) => {
  zone.area.center.x = value;
});
bindZoneNumber(zoneAreaZ, (zone, value) => {
  zone.area.center.z = value;
});
bindZoneNumber(zoneAreaRadius, (zone, value) => {
  zone.area.radius = value;
});
bindZoneNumber(zoneHeight, (zone, value) => {
  zone.height = value;
});
bindZoneNumber(zoneDeadX, (zone, value) => {
  if (zone.dead !== null) zone.dead.center.x = value;
}, true);
bindZoneNumber(zoneDeadZ, (zone, value) => {
  if (zone.dead !== null) zone.dead.center.z = value;
}, true);
bindZoneNumber(zoneDeadRadius, (zone, value) => {
  if (zone.dead !== null) zone.dead.radius = value;
}, true);

zoneDeadEnabled.addEventListener("change", () => {
  if (!zoneDeadEnabled.checked) {
    commit(() => {
      patch.zone.dead = null;
    });
    renderZone();
    paintSimulator();
    return;
  }

  const radius = readNumber(zoneDeadRadius);
  const deadX = readNumber(zoneDeadX);
  const deadZ = readNumber(zoneDeadZ);
  commit(() => {
    patch.zone.dead = {
      center: {
        x: Number.isFinite(deadX) ? deadX : patch.zone.area.center.x,
        z: Number.isFinite(deadZ) ? deadZ : patch.zone.area.center.z,
      },
      radius: Number.isFinite(radius) && radius > 0 ? radius : patch.zone.area.radius * 0.4,
    };
  });
  renderZone();
  paintSimulator();
});

/* ------------------------------------------------------ Écran de projection */

/** Applique un champ numérique de l'écran, avec le même garde-fou que la zone. */
function bindScreenNumber(
  input: HTMLInputElement,
  write: (screen: Patch["screen"], value: number) => void,
): void {
  input.addEventListener("input", () => {
    if (input.value.trim() === "") return;
    const value = readNumber(input);
    if (Number.isNaN(value)) return;
    commit(() => {
      write(patch.screen, value);
    });
    renderPoints();
    paintSimulator();
  });
}

bindScreenNumber(screenWidth, (screen, value) => {
  screen.width = value;
});
bindScreenNumber(screenHeight, (screen, value) => {
  screen.height = value;
});
bindScreenNumber(screenX, (screen, value) => {
  screen.center.x = value;
});
bindScreenNumber(screenY, (screen, value) => {
  screen.center.y = value;
});
bindScreenNumber(screenZ, (screen, value) => {
  screen.center.z = value;
});
bindScreenNumber(screenYaw, (screen, value) => {
  screen.yawDeg = value;
});

screenReset.addEventListener("click", () => {
  commit(() => {
    patch.screen = defaultScreen(patch.room);
  });
  renderScreen();
  paintSimulator();
});

screenEnabled.addEventListener("change", () => {
  commit(() => {
    patch.screenEnabled = screenEnabled.checked;
  });
  renderScreen();
  renderPoints();
  const selected = selectedFixture();
  if (selected !== null) renderFixtureDetail();
  paintSimulator();
});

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
    stopCalibration();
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
    ? ["connecté", status.protocol, status.device === "" ? "port auto" : status.device, `${status.fps} Hz`]
    : ["déconnecté"];
  if (status.error !== "") parts.push(status.error);
  const text = parts.join(" · ");
  statusEl.textContent = text;
  statusEl.title = text;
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

/* ------------------------------------------------------- Effets manuels */

function selectedPreset(): Preset | null {
  return presets.find((preset) => preset.id === selectedPresetId) ?? null;
}

function renderPresets(): void {
  renderPresetPads();
  renderPresetEditor();
  presetStatus.textContent =
    activePresetId === null ? "aucun" : `actif · ${presetName(activePresetId)}`;
}

function presetName(id: string): string {
  return presets.find((preset) => preset.id === id)?.name ?? id;
}

function renderPresetPads(): void {
  presetPads.replaceChildren();

  if (presets.length === 0) {
    const empty = document.createElement("p");
    empty.className = "preset-empty";
    empty.textContent = "Aucun effet. Ajoute un pad pour prendre la main sur le directeur.";
    presetPads.append(empty);
    return;
  }

  for (const preset of presets) {
    const pad = document.createElement("button");
    pad.type = "button";
    pad.className = "preset-pad";
    pad.dataset.presetId = preset.id;
    if (preset.id === activePresetId) pad.classList.add("is-active");

    const label = document.createElement("span");
    label.textContent = preset.name;
    pad.append(label);

    if (preset.hold) {
      const hold = document.createElement("span");
      hold.className = "preset-pad-hold";
      hold.textContent = "maintien";
      pad.append(hold);
    }

    // Un second clic sur le pad actif le libère : le geste reste le même que
    // pour allumer, on n'ajoute pas un bouton d'arrêt séparé.
    pad.addEventListener("click", () => {
      selectedPresetId = preset.id;
      if (activePresetId === preset.id) releasePreset();
      else triggerPreset(preset);
      renderPresets();
    });

    presetPads.append(pad);
  }
}

function triggerPreset(preset: Preset): void {
  clearReleaseTimer();
  activePresetId = preset.id;
  activeSerial += 1;
  saveActivePreset({ id: preset.id, serial: activeSerial, at: Date.now() });
  if (!preset.hold) scheduleRelease(preset.id, TUNING.manualReleaseSec * 1000);
}

function releasePreset(): void {
  clearReleaseTimer();
  activePresetId = null;
  saveActivePreset(null);
}

function scheduleRelease(presetId: string, delayMs: number): void {
  clearReleaseTimer();
  releaseTimer = setTimeout(() => {
    if (activePresetId !== presetId) return;
    activePresetId = null;
    saveActivePreset(null);
    renderPresets();
  }, Math.max(0, delayMs));
}

function clearReleaseTimer(): void {
  if (releaseTimer === null) return;
  clearTimeout(releaseTimer);
  releaseTimer = null;
}

function renderPresetEditor(): void {
  presetEditor.replaceChildren();
  const preset = selectedPreset();
  if (preset === null) return;

  const identity = document.createElement("div");
  identity.className = "field-row";

  const chooser = document.createElement("select");
  for (const entry of presets) {
    const option = document.createElement("option");
    option.value = entry.id;
    option.textContent = entry.name;
    if (entry.id === preset.id) option.selected = true;
    chooser.append(option);
  }
  chooser.addEventListener("change", () => {
    selectedPresetId = chooser.value;
    renderPresets();
  });
  identity.append(field("Effet édité", chooser));

  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.value = preset.name;
  nameInput.addEventListener("input", () => {
    preset.name = nameInput.value;
    commitPresets();
  });
  identity.append(field("Nom", nameInput));

  // Le mode décide comment la couche se pose sur la salle vivante : remplacer
  // le canal visé, l'ajouter (flash), ou l'atténuer sans l'éteindre.
  const modeSelect = document.createElement("select");
  for (const mode of PRESET_BLEND_MODES) {
    const option = document.createElement("option");
    option.value = mode;
    option.textContent = PRESET_MODE_LABELS[mode];
    option.selected = (preset.mode ?? "replace") === mode;
    modeSelect.append(option);
  }
  modeSelect.addEventListener("change", () => {
    preset.mode = modeSelect.value as PresetBlendMode;
    commitPresets();
  });
  identity.append(field("Mode de fusion", modeSelect));

  const holdSwitch = document.createElement("label");
  holdSwitch.className = "switch";
  const holdInput = document.createElement("input");
  holdInput.type = "checkbox";
  holdInput.checked = preset.hold;
  holdInput.addEventListener("change", () => {
    preset.hold = holdInput.checked;
    // Basculer en maintien pendant que l'effet est actif doit annuler la
    // libération déjà programmée, et inversement.
    if (activePresetId === preset.id) {
      if (preset.hold) clearReleaseTimer();
      else scheduleRelease(preset.id, TUNING.manualReleaseSec * 1000);
    }
    commitPresets();
  });
  const holdLabel = document.createElement("span");
  holdLabel.textContent = "Maintenir jusqu'à libération";
  holdSwitch.append(holdInput, holdLabel);
  identity.append(holdSwitch);

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "btn btn-danger";
  remove.textContent = "Supprimer l'effet";
  remove.addEventListener("click", () => {
    presets = presets.filter((entry) => entry.id !== preset.id);
    if (activePresetId === preset.id) releasePreset();
    selectedPresetId = presets[0]?.id ?? null;
    commitPresets();
    renderPresets();
  });
  identity.append(remove);

  presetEditor.append(identity);

  preset.targets.forEach((target, index) => {
    presetEditor.append(targetEditor(preset, target, index));
  });

  const addTarget = document.createElement("button");
  addTarget.type = "button";
  addTarget.className = "btn";
  addTarget.textContent = "Ajouter une cible";
  addTarget.addEventListener("click", () => {
    preset.targets.push({ category: "wash-fixe", values: {} });
    commitPresets();
    renderPresets();
  });
  presetEditor.append(addTarget);
}

function targetEditor(preset: Preset, target: PresetTarget, index: number): HTMLElement {
  const container = document.createElement("div");
  container.className = "preset-target";

  const head = document.createElement("div");
  head.className = "preset-target-head";

  const kind = document.createElement("select");
  for (const [value, label] of [
    ["category", "Toute une catégorie"],
    ["fixture", "Un appareil"],
  ] as const) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    option.selected = (target.fixtureId === undefined) === (value === "category");
    kind.append(option);
  }

  const targetSelect = document.createElement("select");
  const fillTargets = (): void => {
    targetSelect.replaceChildren();
    if (kind.value === "category") {
      for (const [value, label] of Object.entries(CATEGORY_LABELS)) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        if (target.category === value) option.selected = true;
        targetSelect.append(option);
      }
      return;
    }
    for (const fixture of patch.fixtures) {
      const option = document.createElement("option");
      option.value = fixture.id;
      option.textContent = `${fixture.name} (${fixture.id})`;
      if (target.fixtureId === fixture.id) option.selected = true;
      targetSelect.append(option);
    }
  };
  fillTargets();

  kind.addEventListener("change", () => {
    // Une cible ne porte qu'un mode : changer de mode efface l'ancien pour
    // éviter qu'un fixtureId fantôme l'emporte sur la catégorie.
    if (kind.value === "category") {
      delete target.fixtureId;
      target.category = "wash-fixe";
    } else {
      delete target.category;
      target.fixtureId = patch.fixtures[0]?.id ?? "appareil";
    }
    fillTargets();
    commitPresets();
    renderPresets();
  });

  targetSelect.addEventListener("change", () => {
    if (kind.value === "category") target.category = targetSelect.value as FixtureCategory;
    else target.fixtureId = targetSelect.value;
    // Les fonctions disponibles changent avec la cible : on reconstruit les
    // champs de valeur pour ne pas garder un canal absent.
    commitPresets();
    renderPresets();
  });

  head.append(field(kind.value === "category" ? "Catégorie" : "Appareil", targetSelect));

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "btn btn-danger";
  remove.textContent = "Retirer la cible";
  remove.addEventListener("click", () => {
    preset.targets.splice(index, 1);
    commitPresets();
    renderPresets();
  });
  head.append(remove);
  container.append(head);

  const values = document.createElement("div");
  values.className = "preset-values";
  for (const fn of targetFunctions(target)) {
    const valueInput = document.createElement("input");
    valueInput.type = "number";
    valueInput.min = "0";
    valueInput.max = "255";
    valueInput.value = target.values[fn] === undefined ? "" : String(target.values[fn]);
    valueInput.placeholder = "0";
    valueInput.addEventListener("input", () => {
      const raw = valueInput.value.trim();
      if (raw === "") {
        delete target.values[fn];
      } else {
        target.values[fn] = Number(raw);
      }
      commitPresets();
    });

    const wrapper = document.createElement("label");
    const caption = document.createElement("span");
    caption.textContent = FUNCTION_LABELS[fn];
    wrapper.append(caption, valueInput);
    values.append(wrapper);
  }
  container.append(values);

  return container;
}

/** Fonctions présentes sur les appareils visés, pour ne proposer que du réel. */
function targetFunctions(target: PresetTarget): ChannelFunction[] {
  const fixtures =
    target.fixtureId === undefined
      ? patch.fixtures.filter((fixture) => fixture.category === target.category)
      : patch.fixtures.filter((fixture) => fixture.id === target.fixtureId);

  const functions = new Set<ChannelFunction>();
  for (const fixture of fixtures) {
    for (const channel of fixture.channels) {
      // Les canaux réservés ne sont jamais pilotés : pas de valeur d'effet.
      if (channel.fn !== "reserve") functions.add(channel.fn);
    }
  }
  // Sans appareil correspondant, on garde de quoi saisir un effet valide.
  if (functions.size === 0) return ["dimmer"];
  return [...functions].sort((a, b) => a.localeCompare(b));
}

/** Sauvegarde seulement un jeu sain, mais laisse toujours corriger à l'écran. */
function commitPresets(): void {
  const errors = presets.flatMap((preset) =>
    validatePreset(preset).map((message) => `${preset.name || preset.id} : ${message}`),
  );
  renderPresetErrors(errors);
  if (errors.length === 0) savePresets(presets);

  renderPresetPads();
  presetStatus.textContent =
    activePresetId === null ? "aucun" : `actif · ${presetName(activePresetId)}`;
}

function renderPresetErrors(errors: readonly string[]): void {
  presetErrors.hidden = errors.length === 0;
  presetErrors.replaceChildren();
  if (errors.length === 0) return;

  const list = document.createElement("ul");
  for (const message of errors) {
    const item = document.createElement("li");
    item.textContent = message;
    list.append(item);
  }
  presetErrors.append(list);
}

function field(labelText: string, control: HTMLElement): HTMLElement {
  const wrapper = document.createElement("label");
  wrapper.className = "field";
  const caption = document.createElement("span");
  caption.textContent = labelText;
  wrapper.append(caption, control);
  return wrapper;
}

function uniquePresetName(): string {
  const names = new Set(presets.map((preset) => preset.name));
  let counter = 1;
  while (names.has(`Effet ${counter}`)) counter += 1;
  return `Effet ${counter}`;
}

function uniquePresetId(name: string): string {
  const ids = new Set(presets.map((preset) => preset.id));
  const base = slugify(name);
  if (!ids.has(base)) return base;
  let counter = 2;
  while (ids.has(`${base}-${counter}`)) counter += 1;
  return `${base}-${counter}`;
}

presetAdd.addEventListener("click", () => {
  const name = uniquePresetName();
  const preset = createPreset(uniquePresetId(name), name, []);
  // Un pad manuel sert d'abord à tenir une ambiance : le maintien est le
  // défaut utile, l'effet ponctuel reste un choix explicite.
  preset.hold = true;
  presets.push(preset);
  selectedPresetId = preset.id;
  commitPresets();
  renderPresets();
});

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
renderPresets();

// Un effet ponctuel déclenché avant le rechargement ne doit pas rester
// affiché comme actif : on reprend le délai restant, ou on libère tout de suite.
if (initialActive !== null) {
  const preset = presets.find((entry) => entry.id === initialActive.id);
  if (preset === undefined) {
    releasePreset();
  } else if (!preset.hold) {
    scheduleRelease(preset.id, TUNING.manualReleaseSec * 1000 - (Date.now() - initialActive.at));
  }
}

/* ------------------------------------------------------------- Simulateur */

const simulator = byId<HTMLCanvasElement>("simulator");
const simulatorContext = simulator.getContext("2d");
let simulatorView = createSimulatorView();

// Le tactile ne doit pas faire défiler la page quand on tourne autour de la
// salle : c'est la toile qui capte le geste. Le curseur annonce qu'on peut la
// saisir, puis qu'elle est saisie.
simulator.style.touchAction = "none";
simulator.style.cursor = "grab";

/** Geste en cours dans le simulateur : tourner la caméra ou poser un appareil. */
type DragMode = "orbit" | "fixture";
let dragMode: DragMode | null = null;
let dragFixtureId: string | null = null;
/** Décalage entre le point saisi et le centre de l'appareil, en mètres. */
let dragOffset = { x: 0, z: 0 };
/** Zone dont le centre est en cours de déplacement, sinon null. */
let zoneDrag: ZoneHandleKind | null = null;
let simulatorPointer = { x: 0, y: 0 };

/**
 * Taille logique de la toile, en pixels CSS.
 *
 * Le simulateur se dessine dans le repère de sa taille affichée : en plein
 * écran, la toile change de dimensions sans être étirée, donc les appareils et
 * les zones restent attrapables au même endroit sous le curseur.
 */
function simulatorLogicalSize(): { width: number; height: number } {
  const rect = simulator.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return { width: SIMULATOR_WIDTH, height: SIMULATOR_HEIGHT };
  }
  return { width: rect.width, height: rect.height };
}

/** Coordonnées d'un événement pointeur dans le repère logique de la toile. */
function simulatorPoint(event: PointerEvent): { x: number; y: number } {
  const rect = simulator.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
  return {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  };
}

const followButton = byId<HTMLButtonElement>("simulator-follow");
const fullscreenButton = byId<HTMLButtonElement>("simulator-fullscreen");
const simulatorSection = byId<HTMLElement>("simulator-section");
const simulatorState = byId("simulator-state");

// Le suivi ne sert qu'à regarder : la page ne joue aucun son et n'envoie rien
// au serveur, elle lit le même flux que celui écrit sur le câble DMX.
let followingShow = false;
const previewClient = new DmxPreviewClient({ onState: renderPreviewState });
// Sans WebGL2, le rendu 2D garde la main : la page ne dépend pas du volume.
const volumeRenderer = createVolumeRenderer();

function renderPreviewState(state: PreviewState): void {
  simulatorState.textContent = PREVIEW_STATE_LABELS[state];
  followButton.setAttribute("aria-pressed", String(followingShow));
}

simulatorPoints.addEventListener("click", () => {
  showPointsOverlay = !showPointsOverlay;
  simulatorPoints.setAttribute("aria-pressed", String(showPointsOverlay));
  paintSimulator();
});

followButton.addEventListener("click", () => {
  followingShow = !followingShow;
  if (followingShow) previewClient.start();
  else previewClient.stop();
  renderPreviewState(previewClient.currentState);
});

// Quitter la page doit couper le canal : sans ça le serveur garde une
// connexion ouverte jusqu'au délai de garde du proxy.
window.addEventListener("pagehide", () => {
  if (!followingShow) return;
  followingShow = false;
  previewClient.stop();
  renderPreviewState("absent");
});

function paintSimulator(): void {
  if (simulatorContext === null) return;

  // Le plafond à 2 évite de payer quatre fois le remplissage sur un écran
  // Retina, sans perdre la finesse des arêtes sur un écran classique.
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const size = simulatorLogicalSize();
  const pixelWidth = Math.max(1, Math.round(size.width * ratio));
  const pixelHeight = Math.max(1, Math.round(size.height * ratio));
  if (simulator.width !== pixelWidth || simulator.height !== pixelHeight) {
    simulator.width = pixelWidth;
    simulator.height = pixelHeight;
  }

  // Le redimensionnement remet la transformation à zéro : on la réapplique à
  // chaque frame pour que le dessin reste en unités CSS.
  simulatorContext.setTransform(ratio, 0, 0, ratio, 0, 0);
  // Une trame fraîche vient du show ; sinon la page retrouve son univers de
  // test, ce qui garde le simulateur utile sans musique lancée.
  const sample = calibrating ? null : previewClient.sample();
  const frame = sample?.frame ?? universe;
  const blend = sample?.blend ?? null;
  const nowMs = performance.now();

  volumeRenderer?.draw(patch, frame, simulatorView, pixelWidth, pixelHeight, nowMs, blend);

  drawSimulator(
    simulatorContext,
    patch,
    frame,
    simulatorView,
    size.width,
    size.height,
    {
      selectedId,
      showPoints: showPointsOverlay,
      screenSource: showCanvas(),
      volumeSource: volumeRenderer?.canvas ?? null,
      nowMs,
      blend,
    },
  );
}

/**
 * Toile du show lue dans l'iframe same-origin, ou `null`.
 *
 * Sans page chargée, sans toile ou sur une origine devenue étrangère, l'écran
 * du simulateur retombe sur sa surface neutre : la page de setup ne casse
 * jamais pour un aperçu absent.
 */
function showCanvas(): HTMLCanvasElement | null {
  try {
    return asShowCanvas(showFrame.contentDocument?.getElementById("stage"));
  } catch {
    return null;
  }
}

/**
 * Ouvre ou referme la salle en plein écran.
 *
 * Le navigateur peut refuser hors geste utilisateur : on garde alors le bouton
 * dans son état, sans casser la page.
 */
async function toggleSimulatorFullscreen(): Promise<void> {
  try {
    if (document.fullscreenElement === null) await simulatorSection.requestFullscreen();
    else await document.exitFullscreen();
  } catch {
    // Refus ou sortie déjà en cours : rien à rétablir.
  }
}

fullscreenButton.addEventListener("click", () => void toggleSimulatorFullscreen());

document.addEventListener("fullscreenchange", () => {
  const full = document.fullscreenElement === simulatorSection;
  fullscreenButton.textContent = full ? "Quitter" : "Plein écran";
  fullscreenButton.setAttribute("aria-pressed", String(full));
  // La toile change de taille : une trame immédiate évite un cadre étiré.
  paintSimulator();
});

document.addEventListener("keydown", (event) => {
  if (event.key.toLowerCase() !== "f" || event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return;
  }
  void toggleSimulatorFullscreen();
});

simulator.addEventListener("pointerdown", (event) => {
  // Bouton gauche seulement à la souris : le clic droit garde son menu, et un
  // doigt arrive avec le bouton 0, ce qui couvre déjà le tactile.
  if (event.pointerType === "mouse" && event.button !== 0) return;

  // Un marqueur de zone sous le curseur capte le geste ; un appareil ensuite,
  // puis partout ailleurs le glisser fait tourner la caméra.
  const point = simulatorPoint(event);
  const size = simulatorLogicalSize();
  const handle = zoneHandleAt(
    point.x,
    point.y,
    patch,
    simulatorView,
    size.width,
    size.height,
  );
  if (handle !== null) {
    zoneDrag = handle;
    simulatorPointer = { x: event.clientX, y: event.clientY };
    simulator.setPointerCapture(event.pointerId);
    simulator.style.cursor = "grabbing";
    return;
  }

  simulatorPointer = { x: event.clientX, y: event.clientY };
  // La capture garde les mouvements même quand le curseur sort de la toile :
  // sans elle, un geste rapide s'arrêterait au bord.
  simulator.setPointerCapture(event.pointerId);

  const hit = hitFixture(point, patch, simulatorView, size.width, size.height);
  if (hit !== null) {
    selectedId = hit.id;
    renderFixtureList();
    renderFixtureDetail();

    const plane = screenToPlane(
      point,
      patch.room,
      simulatorView,
      size.width,
      size.height,
      hit.placement.position.y,
    );
    if (plane !== null) {
      dragMode = "fixture";
      dragFixtureId = hit.id;
      dragOffset = {
        x: hit.placement.position.x - plane.x,
        z: hit.placement.position.z - plane.z,
      };
      simulator.style.cursor = "grabbing";
      paintSimulator();
      return;
    }
  }

  dragMode = "orbit";
  simulator.style.cursor = "grabbing";
});

simulator.addEventListener("pointermove", (event) => {
  const size = simulatorLogicalSize();
  if (zoneDrag !== null) {
    // `groundDragDelta` attend des pixels de la toile, et la toile se dessine
    // dans le repère de sa taille affichée.
    const dx = event.clientX - simulatorPointer.x;
    const dy = event.clientY - simulatorPointer.y;
    simulatorPointer = { x: event.clientX, y: event.clientY };
    if (dx === 0 && dy === 0) return;

    const center =
      zoneDrag === "dead" ? patch.zone.dead?.center : patch.zone.area.center;
    if (center === undefined) return;
    const delta = groundDragDelta(
      center,
      dx,
      dy,
      patch,
      simulatorView,
      size.width,
      size.height,
    );
    if (delta === null) return;

    const kind = zoneDrag;
    commit(() => {
      patch.zone = moveZoneCenter(patch.zone, kind, delta.x, delta.z, patch.room);
    });
    // Les champs suivent le geste : déplacer à la souris et lire les valeurs
    // exactes restent le même geste mental.
    renderZone();
    paintSimulator();
    return;
  }

  if (dragMode === null) {
    // Le curseur annonce ce que le prochain geste fera.
    const point = simulatorPoint(event);
    const handle = zoneHandleAt(
      point.x,
      point.y,
      patch,
      simulatorView,
      size.width,
      size.height,
    );
    simulator.style.cursor = handle === null ? "grab" : "move";
    return;
  }

  const dx = event.clientX - simulatorPointer.x;
  const dy = event.clientY - simulatorPointer.y;
  simulatorPointer = { x: event.clientX, y: event.clientY };
  if (dx === 0 && dy === 0) return;

  if (dragMode === "orbit") {
    simulatorView = orbitView(simulatorView, dx, dy);
    // Redessiner tout de suite fait suivre la salle au doigt ; la boucle de fond
    // reste à 20 Hz pour le rafraîchissement de l'univers.
    paintSimulator();
    return;
  }

  const fixture = patch.fixtures.find((entry) => entry.id === dragFixtureId);
  if (fixture === undefined) return;

  // Le glisser reste sur le plan où l'appareil est posé : une lyre au pont
  // coulisse le long du pont au lieu de tomber au sol.
  const plane = screenToPlane(
    simulatorPoint(event),
    patch.room,
    simulatorView,
    size.width,
    size.height,
    fixture.placement.position.y,
  );
  if (plane === null) return;

  const position = snapPosition(
    { x: plane.x + dragOffset.x, y: fixture.placement.position.y, z: plane.z + dragOffset.z },
    patch.room,
    { trussHeightM: patch.room.trussHeight },
  );
  commit(() => {
    fixture.placement.position = position;
  });
  renderPositionInputs(fixture);
  paintSimulator();
});

function stopDrag(event: PointerEvent): void {
  if (dragMode === null && zoneDrag === null) return;
  const wasFixture = dragMode === "fixture";
  dragMode = null;
  dragFixtureId = null;
  zoneDrag = null;
  simulator.style.cursor = "grab";
  if (simulator.hasPointerCapture(event.pointerId)) {
    simulator.releasePointerCapture(event.pointerId);
  }
  if (wasFixture) {
    renderFixtureList();
    renderFixtureDetail();
  }
}

simulator.addEventListener("pointerup", stopDrag);
simulator.addEventListener("pointercancel", stopDrag);

/**
 * Ramène le déplacement de molette en pixels.
 *
 * Firefox et les réglages système peuvent compter en lignes ou en pages :
 * `zoomView` attend une échelle unique pour que le zoom reste régulier d'un
 * navigateur à l'autre.
 */
function wheelDeltaPx(event: WheelEvent): number {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return event.deltaY * 16;
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    return event.deltaY * simulatorLogicalSize().height;
  }
  return event.deltaY;
}

simulator.addEventListener(
  "wheel",
  (event) => {
    // Sans cela, la page défilerait pendant qu'on zoome sur la salle.
    event.preventDefault();
    simulatorView = zoomView(simulatorView, wheelDeltaPx(event));
    paintSimulator();
  },
  // Le navigateur rend l'écouteur passif par défaut : sans cette option,
  // `preventDefault` serait ignoré et le zoom ferait aussi défiler la page.
  { passive: false },
);

simulator.addEventListener("dblclick", () => {
  // Un cadrage perdu se retrouve d'un geste, sans bouton dédié qui encombrerait
  // la page de setup.
  simulatorView = resetView(simulatorView);
  paintSimulator();
});

/**
 * Boucle d'affichage à la fréquence de l'écran.
 *
 * Le transport n'émet qu'à 40 Hz : peindre à 20 Hz faisait sauter une trame sur
 * deux, d'où des déplacements saccadés. Le rendu suit maintenant le
 * rafraîchissement et interpole les axes entre les deux dernières trames.
 */
function simulatorLoop(): void {
  paintSimulator();
  requestAnimationFrame(simulatorLoop);
}

requestAnimationFrame(simulatorLoop);

/* --------------------------------------------------------- Panneau show */

/**
 * L'iframe charge la vraie page show : aucun rendu n'est reconstruit ici.
 *
 * L'état masqué vit dans `sessionStorage` : il suit la session de travail sans
 * s'imposer au prochain démarrage, contrairement à un réglage persistant.
 */
const SHOW_PANEL_STORAGE_KEY = "night-light-dmx-show-panel-hidden";
/** Au-delà, on considère que le show ne répond pas : mieux vaut le dire que
 * laisser une iframe blanche sans explication. */
const SHOW_PANEL_TIMEOUT_MS = 10_000;

const showPanelBody = byId("show-panel-body");
const showPanelToggle = byId<HTMLButtonElement>("show-panel-toggle");
const showPanelStatus = byId("show-panel-status");
const showFrame = byId<HTMLIFrameElement>("show-frame");

function setShowPanelHidden(hidden: boolean): void {
  showPanelBody.hidden = hidden;
  showPanelToggle.textContent = hidden ? "Afficher" : "Masquer";
  showPanelToggle.setAttribute("aria-expanded", String(!hidden));
  sessionStorage.setItem(SHOW_PANEL_STORAGE_KEY, hidden ? "1" : "0");
}

showPanelToggle.addEventListener("click", () => {
  setShowPanelHidden(!showPanelBody.hidden);
});

function showFrameReady(): boolean {
  try {
    // Même origine : la toile du spectacle prouve que la page show a démarré,
    // pas seulement qu'une réponse HTTP est arrivée.
    return showFrame.contentDocument?.getElementById("stage") !== null;
  } catch {
    return false;
  }
}

function reportShowUnavailable(): void {
  showPanelStatus.hidden = false;
  showPanelStatus.textContent =
    "Le show ne répond pas. La page de setup reste utilisable : le patch, les effets et le simulateur fonctionnent sans lui.";
  showFrame.hidden = true;
}

function showReady(): void {
  showPanelStatus.hidden = true;
  showFrame.hidden = false;
}

let showAnswered = false;

function checkShowFrame(): void {
  if (showAnswered) return;
  if (showFrameReady()) {
    showAnswered = true;
    showReady();
  }
}

showFrame.addEventListener("load", checkShowFrame);
showFrame.addEventListener("error", () => {
  showAnswered = true;
  reportShowUnavailable();
});

if (showFrameReady()) {
  showAnswered = true;
  showReady();
} else {
  // La page show peut échouer sans déclencher `error` sur l'iframe : le délai
  // garantit un message explicite au lieu d'un cadre vide.
  setTimeout(() => {
    if (showAnswered) return;
    showAnswered = true;
    reportShowUnavailable();
  }, SHOW_PANEL_TIMEOUT_MS);
}

setShowPanelHidden(sessionStorage.getItem(SHOW_PANEL_STORAGE_KEY) === "1");

// La page a appliqué le setup durable et l'état de session : les vérifications
// navigateur peuvent lire le DOM sans courir contre l'hydratation.
document.body.dataset.dmxReady = "true";
