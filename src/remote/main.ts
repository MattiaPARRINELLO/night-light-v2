/**
 * Télécommande mobile : lecture et file d'attente, plus les réglages lumière.
 *
 * Elle ne touche jamais au moteur : les réglages passent par `ControlLink`, la
 * file par l'API REST et le WebSocket du serveur. Le boost est une impulsion
 * courte renouvelée tant que le bouton est tenu, pour que la salle ne reste
 * jamais en strobe si le téléphone se déconnecte.
 */

import { apiBase, apiUrl } from "../shared/apiBase";
import { ControlLink, type ShowState } from "../shared/control";
import { queueOwnerId, takeQueueToken, type QueueLinkStatus } from "../shared/queue";
import { initPlayer, type AccessFailure, type RemoteRole } from "./player";

/** Durée de chaque impulsion de boost, en secondes. */
const BOOST_PULSE_SEC = 3;
/** Renouvellement de l'impulsion tant que le bouton est maintenu. */
const BOOST_PULSE_MS = 1200;

type AccessReason = AccessFailure | "missing" | "network";

type Access =
  | { kind: RemoteRole; ownerTag: string }
  | { kind: "blocked"; reason: AccessReason };

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`Élément manquant dans la page : #${id}`);
  return node as T;
}

const status = el<HTMLElement>("rm-status");
const blocked = el<HTMLElement>("rm-blocked");
const blockedTitle = el<HTMLElement>("rm-blocked-title");
const blockedText = el<HTMLElement>("rm-blocked-text");
const blockedCode = el<HTMLElement>("rm-blocked-code");
const intensity = el<HTMLInputElement>("rm-intensity");
const intensityValue = el<HTMLOutputElement>("rm-intensity-value");
const flashes = el<HTMLInputElement>("rm-flashes");
const flashesValue = el<HTMLOutputElement>("rm-flashes-value");
const volume = el<HTMLInputElement>("rm-volume");
const volumeValue = el<HTMLOutputElement>("rm-volume-value");
const lightNote = el<HTMLElement>("rm-light-note");
const boost = el<HTMLButtonElement>("rm-boost");
const reduced = el<HTMLButtonElement>("rm-reduced");
const noflash = el<HTMLButtonElement>("rm-noflash");
const blackout = el<HTMLButtonElement>("rm-blackout");
const blackoutLabel = el<HTMLElement>("rm-blackout-label");
const blackoutHelp = el<HTMLElement>("rm-blackout-help");

const token = takeQueueToken();

/** Le serveur dit si ce jeton est celui de l'opérateur ou d'un invité. */
async function resolveAccess(): Promise<Access> {
  try {
    const headers: Record<string, string> = { "X-Nightlight-Owner": queueOwnerId() };
    if (token !== undefined) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(apiUrl("/api/player/session"), { headers, cache: "no-store" });
    if (response.ok) {
      const payload = (await response.json().catch(() => ({}))) as {
        role?: unknown;
        ownerTag?: unknown;
      };
      return {
        kind: payload.role === "guest" ? "guest" : "operator",
        ownerTag: typeof payload.ownerTag === "string" ? payload.ownerTag : "",
      };
    }
    if (response.status === 403) {
      return { kind: "blocked", reason: token === undefined ? "missing" : "forbidden" };
    }
    return { kind: "blocked", reason: "network" };
  } catch {
    return { kind: "blocked", reason: "network" };
  }
}

/** Écran clair quand un invité arrive sans jeton ou avec un lien refusé. */
function showBlocked(reason: AccessReason): void {
  document.body.classList.add("is-blocked");
  document.body.classList.remove("is-guest");
  if (reason === "missing") {
    blockedTitle.textContent = "Lien invité incomplet";
    blockedText.textContent =
      "Ce lien ne contient pas de jeton invité. Scanne le QR code affiché par l'hôte pour rejoindre la soirée.";
    blockedCode.textContent = "Jeton manquant";
  } else if (reason === "forbidden") {
    blockedTitle.textContent = "Lien invité expiré ou refusé";
    blockedText.textContent =
      "Ce lien n'est plus valide (accès refusé 403). Scanne à nouveau le QR code affiché par l'hôte.";
    blockedCode.textContent = "HTTP 403";
  } else if (reason === "expired") {
    blockedTitle.textContent = "Session invité expirée";
    blockedText.textContent =
      "Le serveur a refusé la session (code 1008). Scanne à nouveau le QR code affiché par l'hôte.";
    blockedCode.textContent = "WebSocket 1008";
  } else {
    blockedTitle.textContent = "Serveur injoignable";
    blockedText.textContent =
      "Impossible de joindre la soirée pour l'instant. Vérifie le Wi-Fi de la salle puis réessaie.";
    blockedCode.textContent = "";
  }
  blockedCode.hidden = blockedCode.textContent === "";
  blocked.hidden = false;
  status.textContent = "accès refusé";
  status.classList.remove("is-online");
  status.classList.add("is-offline");
  document
    .querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
      "button, input, select, textarea",
    )
    .forEach((control) => {
      control.disabled = true;
    });
}

const access = await resolveAccess();
const isGuest = access.kind === "guest";
let link: ControlLink | null = null;

let holding = false;
let pulseTimer: number | null = null;
let pointerBoost = false;
let blackoutActive = false;

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function setStatus(kind: QueueLinkStatus): void {
  status.classList.toggle("is-online", kind === "open");
  status.classList.toggle("is-offline", kind === "offline" || kind === "denied");
  if (kind === "open") {
    setText(status, isGuest ? "invité · connecté" : "connecté");
    return;
  }
  if (kind === "denied") {
    setText(status, "accès refusé");
    return;
  }
  setText(status, kind === "offline" ? "hors ligne" : "connexion…");
}

function setToggle(button: HTMLButtonElement, on: boolean): void {
  button.setAttribute("aria-pressed", String(on));
}

function sendSettings(patch: Partial<ShowState["settings"]>): void {
  link?.send({ type: "set-settings", patch });
}

/* ------------------------------------------------------------------- boost */

function sendBoost(active: boolean): void {
  link?.send({
    type: "strobe-boost",
    active,
    durationSec: active ? BOOST_PULSE_SEC : undefined,
  });
}

function startBoost(event?: Event): void {
  if (holding || boost.disabled) return;
  event?.preventDefault();
  holding = true;
  boost.classList.add("is-held");
  boost.setAttribute("aria-pressed", "true");
  sendBoost(true);
  if (pulseTimer !== null) window.clearInterval(pulseTimer);
  pulseTimer = window.setInterval(() => {
    if (holding) sendBoost(true);
  }, BOOST_PULSE_MS);
}

function stopBoost(event?: Event): void {
  if (!holding) return;
  event?.preventDefault();
  holding = false;
  boost.classList.remove("is-held");
  boost.setAttribute("aria-pressed", "false");
  if (pulseTimer !== null) {
    window.clearInterval(pulseTimer);
    pulseTimer = null;
  }
  sendBoost(false);
}

boost.addEventListener("pointerdown", (event) => {
  pointerBoost = true;
  if (event.button !== 0 && event.pointerType === "mouse") return;
  try {
    boost.setPointerCapture(event.pointerId);
  } catch {
    // Pas de capture possible (navigateur ancien) : le relâchement reste écouté.
  }
  startBoost(event);
});
boost.addEventListener("pointerup", (event) => stopBoost(event));
boost.addEventListener("pointercancel", (event) => stopBoost(event));
boost.addEventListener("lostpointercapture", () => stopBoost());
boost.addEventListener("contextmenu", (event) => event.preventDefault());
boost.addEventListener("click", (event) => {
  event.preventDefault();
  if (pointerBoost) {
    pointerBoost = false;
    return;
  }
  // Clic synthétique (lecteur d'écran, double-tap) : impulsion courte.
  if (boost.disabled || holding) return;
  startBoost(event);
  window.setTimeout(() => stopBoost(), 3000);
});
boost.addEventListener("keydown", (event) => {
  if (event.key === " " || event.key === "Enter") startBoost(event);
});
boost.addEventListener("keyup", (event) => {
  if (event.key === " " || event.key === "Enter") stopBoost(event);
});
// La tabulation peut déplacer le focus avant le keyup : sans cela, le boost
// resterait armé et continuerait à se renouveler.
boost.addEventListener("blur", () => stopBoost());

// Un appel, un changement d'onglet ou un téléphone verrouillé ne doit pas
// laisser le doigt "collé" : on relâche explicitement.
window.addEventListener("blur", () => stopBoost());
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopBoost();
});

/* ----------------------------------------------------------------- réglages */

function clampPercent(input: HTMLInputElement, percent: number): number {
  const min = Number(input.min);
  const max = Number(input.max);
  const low = Number.isFinite(min) ? min : 0;
  const high = Number.isFinite(max) ? max : 100;
  return Math.min(high, Math.max(low, Math.round(percent)));
}

intensity.addEventListener("input", () => {
  const percent = Math.round(Number(intensity.value));
  intensityValue.value = `${percent} %`;
  sendSettings({ intensity: percent / 100 });
});

flashes.addEventListener("input", () => {
  const percent = Math.round(Number(flashes.value));
  flashesValue.value = `${percent} %`;
  sendSettings({ flashes: percent / 100 });
});

volume.addEventListener("input", () => {
  const percent = Math.round(Number(volume.value));
  volumeValue.value = `${percent} %`;
  sendSettings({ volume: percent / 100 });
});

reduced.addEventListener("click", () => {
  const on = reduced.getAttribute("aria-pressed") !== "true";
  setToggle(reduced, on);
  if (on) stopBoost();
  sendSettings({ reduced: on });
});

noflash.addEventListener("click", () => {
  const on = noflash.getAttribute("aria-pressed") !== "true";
  setToggle(noflash, on);
  sendSettings({ noflash: on });
  if (on) stopBoost();
});

function paintBlackout(on: boolean): void {
  blackoutActive = on;
  blackout.classList.toggle("is-active", on);
  setText(blackoutLabel, on ? "Rétablir la lumière" : "Blackout");
  setText(
    blackoutHelp,
    on
      ? "Blackout actif : l'écran est noir, la musique continue."
      : "Écran noir, la musique continue.",
  );
  blackout.setAttribute(
    "aria-label",
    on ? "Blackout actif, rétablir la lumière" : "Activer le blackout",
  );
}

blackout.addEventListener("click", () => {
  paintBlackout(!blackoutActive);
  sendSettings({ blackout: blackoutActive });
});

/* ------------------------------------------------------------------- rendu */

function paintState(state: ShowState): void {
  const intensityPercent = clampPercent(intensity, state.settings.intensity * 100);
  const flashesPercent = clampPercent(flashes, state.settings.flashes * 100);
  const volumePercent = clampPercent(volume, (state.settings.volume ?? 0.8) * 100);
  // Ne pas voler le curseur pendant que l'utilisateur le déplace.
  if (document.activeElement !== intensity) intensity.value = String(intensityPercent);
  if (document.activeElement !== flashes) flashes.value = String(flashesPercent);
  if (document.activeElement !== volume) volume.value = String(volumePercent);
  intensityValue.value = `${Math.round(Number(intensity.value))} %`;
  flashesValue.value = `${Math.round(Number(flashes.value))} %`;
  volumeValue.value = `${Math.round(Number(volume.value))} %`;

  setToggle(reduced, state.settings.reduced);
  setToggle(noflash, state.settings.noflash);
  paintBlackout(state.settings.blackout);

  const locked = state.settings.reduced || state.settings.noflash;
  if (locked && holding) stopBoost();
  flashes.disabled = locked;
  flashes.closest(".rm-field")?.classList.toggle("is-locked", locked);
  boost.disabled = locked;
  boost.classList.toggle("is-locked", locked);

  const notes: string[] = [];
  if (state.settings.reduced) notes.push("Mode réduit actif");
  if (state.settings.noflash) notes.push("Sans flashs actif");
  lightNote.hidden = notes.length === 0;
  lightNote.textContent = notes.length === 0 ? "" : `${notes.join(" · ")} : flashs et boost coupés.`;

  const active = holding || state.strobeBoost !== null;
  boost.setAttribute("aria-pressed", String(active));
  const sub = boost.querySelector<HTMLElement>(".rm-boost-sub");
  if (sub !== null) {
    setText(
      sub,
      state.settings.reduced
        ? "Mode réduit actif"
        : state.settings.noflash
          ? "Sans flashs actif"
          : active
            ? "Boost en cours"
            : "Maintenir pour booster",
    );
  }
}

/* ---------------------------------------------------------------- liaison */

if (access.kind === "blocked") {
  showBlocked(access.reason);
} else {
  if (isGuest) document.body.classList.add("is-guest");
  link = isGuest ? null : new ControlLink({ token });

  if (link !== null) {
    link.onStatus((kind) => {
      if (kind === "open") link?.send({ type: "hello" });
    });
    link.onMessage((message) => {
      if (message.state === undefined) return;
      paintState(message.state);
    });
    // Battement de cœur : garde le show en mode piloté et réessaie le hello
    // après une reconnexion, sans jamais envoyer de réglage à la place.
    link.send({ type: "hello" });
    window.setInterval(() => link?.send({ type: "hello" }), 2000);
  }

  initPlayer({
    token,
    onStatus: setStatus,
    role: access.kind,
    ownerTag: access.ownerTag,
    onAuthError: (reason) => showBlocked(reason),
  });
}

// PWA : la télécommande peut être ajoutée à l'écran d'accueil de l'invité.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register(`${apiBase()}/sw.js`).catch(() => {
      // Pas de service worker : la page reste utilisable normalement.
    });
  });
}
