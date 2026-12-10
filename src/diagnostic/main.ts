/**
 * Page de diagnostic.
 *
 * Elle lit `/api/health` et traduit chaque contrôle en un constat actionnable.
 * Le bouton de copie récupère `/api/diagnostic`, le rapport texte déjà assaini
 * par le serveur, et copie exactement ces octets : la page n'invente pas de
 * second assainissement qui pourrait diverger.
 */

import { ControlLink, type ControlStatus, type ShowState } from "../shared/control";
import {
  diagnosticView,
  type DiagnosticAction,
  type DiagnosticRow,
  type DiagnosticTone,
  type DiagnosticView,
  type HealthReport,
  type ShowFacts,
} from "./diagnostic";

/** Le journal affiché s'arrête aux dernières lignes, comme sur le dashboard. */
const LOG_LIMIT = 200;
/** Sans nouvel état du show depuis ce délai, la liaison est considérée perdue. */
const LINK_TIMEOUT_MS = 4000;
/** Un port occupé n'est visible qu'en constatant que l'API ne répond plus. */
const HEALTH_TIMEOUT_MS = 12000;

const TONE_LABELS: Record<DiagnosticTone, string> = {
  good: "Tout va bien",
  warn: "À vérifier",
  bad: "À corriger",
  pending: "Chargement",
};

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`Élément #${id} introuvable`);
  return node as T;
}

const els = {
  summary: byId<HTMLElement>("diag-summary"),
  status: byId<HTMLElement>("diag-status"),
  count: byId<HTMLElement>("diag-count"),
  rows: byId<HTMLUListElement>("diag-rows"),
  meta: byId<HTMLElement>("diag-meta"),
  retry: byId<HTMLButtonElement>("btn-retry"),
  copy: byId<HTMLButtonElement>("btn-copy"),
  copyNote: byId<HTMLElement>("copy-note"),
  logButton: byId<HTMLButtonElement>("btn-log"),
  logPanel: byId<HTMLDetailsElement>("panel-log"),
  log: byId<HTMLElement>("log"),
  logCount: byId<HTMLElement>("log-count"),
  logHint: byId<HTMLElement>("log-hint"),
};

const link = new ControlLink();
let report: HealthReport | null = null;
/**
 * Vrai dès que le premier rapport a été tenté.
 *
 * Avant, l'écran affichait « Serveur injoignable » alors que la requête était
 * encore en vol ; sur une machine lente, ce faux constat remplaçait le vrai
 * diagnostic.
 */
let hasLoaded = false;
let lastState: ShowState | null = null;
let lastStateAt = 0;
let linkStatus: ControlStatus = "connecting";
let loading = false;
let lastRowsKey = "";

function showFacts(): ShowFacts | null {
  if (lastState === null) return null;
  return {
    linkAlive: linkStatus === "open" && Date.now() - lastStateAt < LINK_TIMEOUT_MS,
    playerSource: lastState.sync.source,
    playerTitle: lastState.sync.playerTitle,
    captureOpen: lastState.capture.open,
    captureError: lastState.capture.error,
  };
}

async function fetchHealth(): Promise<HealthReport | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  try {
    const response = await fetch("/api/health", { signal: controller.signal });
    if (!response.ok) return null;
    return (await response.json()) as HealthReport;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

function actionButton(action: DiagnosticAction): HTMLButtonElement | HTMLAnchorElement {
  if (action.kind === "link" && action.href !== undefined) {
    const anchor = document.createElement("a");
    anchor.className = "btn btn-mini";
    anchor.href = action.href;
    anchor.textContent = action.label;
    return anchor;
  }
  const button = document.createElement("button");
  button.className = "btn btn-mini";
  button.type = "button";
  button.textContent = action.label;
  button.addEventListener("click", () => void load());
  return button;
}

function rowElement(row: DiagnosticRow): HTMLLIElement {
  const item = document.createElement("li");
  item.className = `diag-row is-${row.tone}`;
  item.dataset.check = row.id;

  const head = document.createElement("div");
  head.className = "diag-row-head";

  const dot = document.createElement("span");
  dot.className = "diag-dot";
  dot.setAttribute("aria-hidden", "true");

  const label = document.createElement("b");
  label.textContent = row.label;

  const value = document.createElement("span");
  value.className = "diag-value";
  value.textContent = row.value;

  head.append(dot, label, value);
  item.append(head);

  if (row.cause !== "" && row.cause !== row.value) {
    const cause = document.createElement("p");
    cause.className = "diag-cause";
    cause.textContent = row.cause;
    item.append(cause);
  }

  if (row.action !== null) {
    const actions = document.createElement("div");
    actions.className = "diag-row-actions";
    actions.append(actionButton(row.action));
    item.append(actions);
  }

  return item;
}

function render(view: DiagnosticView): void {
  els.summary.textContent = view.summary;
  els.status.textContent = TONE_LABELS[view.tone];
  els.status.className = `tag is-${view.tone}`;
  const failures = view.rows.filter((row) => row.tone === "bad").length;
  els.count.textContent =
    failures === 0 ? `${view.rows.length} contrôles` : `${failures} en échec sur ${view.rows.length}`;

  const key = JSON.stringify(view.rows);
  if (key !== lastRowsKey) {
    lastRowsKey = key;
    els.rows.replaceChildren(...view.rows.map(rowElement));
  }

  if (report === null) {
    // Tant que la requête n'a pas échoué, on ne parle pas de panne : le
    // rapport est simplement en cours de lecture.
    els.meta.textContent =
      view.tone === "pending"
        ? "Lecture du diagnostic en cours…"
        : "Serveur injoignable : le rapport copiable n'est pas disponible.";
    els.copy.disabled = true;
    return;
  }
  els.copy.disabled = false;
  const platform = report.platform;
  const system = [platform?.system, platform?.release].filter(Boolean).join(" ");
  els.meta.textContent = [
    `Version ${report.version ?? "?"}`,
    system === "" ? "" : system,
    report.workers !== undefined ? `${report.workers} workers d'analyse` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function renderLog(): void {
  const lines = lastState?.log ?? [];
  const shown = lines.length > LOG_LIMIT ? lines.slice(-LOG_LIMIT) : lines;
  els.log.textContent = shown.length === 0 ? "Rien à signaler." : shown.join("\n");
  els.logCount.textContent =
    lines.length === 0
      ? "aucune ligne"
      : lines.length > LOG_LIMIT
        ? `${lines.length} lignes · ${LOG_LIMIT} affichées`
        : `${lines.length} lignes`;
  if (lastState === null) {
    els.logHint.textContent =
      "Aucun écran de show connecté : ouvre l'écran de show pour recevoir son journal.";
  } else {
    els.logHint.textContent = "Dernières lignes reçues de l'écran de show.";
  }
}

function renderAll(): void {
  render(diagnosticView(report, showFacts(), { loading: !hasLoaded }));
  renderLog();
}

async function load(): Promise<void> {
  if (loading) return;
  loading = true;
  els.retry.disabled = true;
  els.copyNote.textContent = "";
  try {
    report = await fetchHealth();
    hasLoaded = true;
    renderAll();
  } finally {
    loading = false;
    els.retry.disabled = false;
  }
}

/** Repeint seulement ce qui dépend du show, sans relancer le diagnostic disque. */
function refreshShow(): void {
  const view = diagnosticView(report, showFacts(), { loading: !hasLoaded });
  render(view);
}

async function copyReport(): Promise<void> {
  els.copyNote.textContent = "Préparation du rapport…";
  let text: string;
  try {
    const response = await fetch("/api/diagnostic", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    text = await response.text();
  } catch {
    els.copyNote.textContent = "Rapport indisponible : le serveur ne répond pas.";
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    els.copyNote.textContent = "Rapport copié, sans chemin personnel ni secret.";
  } catch {
    // Presse-papiers refusé (permission, contexte non sécurisé) : on sélectionne
    // le rapport dans le journal pour que l'utilisateur puisse le copier.
    els.logPanel.open = true;
    els.logButton.setAttribute("aria-expanded", "true");
    els.log.textContent = text;
    els.copyNote.textContent = "Copie refusée par le navigateur : le rapport est affiché dans le journal.";
  }
}

els.retry.addEventListener("click", () => void load());
els.copy.addEventListener("click", () => void copyReport());
els.logButton.addEventListener("click", () => {
  els.logPanel.open = !els.logPanel.open;
  els.logButton.setAttribute("aria-expanded", String(els.logPanel.open));
});
els.logPanel.addEventListener("toggle", () => {
  els.logButton.setAttribute("aria-expanded", String(els.logPanel.open));
});

link.onMessage((message) => {
  if (message.state === undefined) return;
  lastState = message.state;
  lastStateAt = Date.now();
  renderAll();
});
link.onStatus((status) => {
  linkStatus = status;
  refreshShow();
});

renderAll();
void load();
window.setInterval(() => {
  if (document.hidden) return;
  refreshShow();
}, 1000);

// Le premier `hello` demande l'état courant au show, puis on le relance pour
// que le journal se remplisse même si le show était déjà connecté.
link.send({ type: "hello" });
window.setInterval(() => link.send({ type: "hello" }), 2000);
