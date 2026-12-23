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
import { takeQueueToken, type QueueLinkStatus } from "../shared/queue";
import { initPlayer, type RemoteRole } from "./player";

/** Durée de chaque impulsion de boost, en secondes. */
const BOOST_PULSE_SEC = 3;
/** Renouvellement de l'impulsion tant que le bouton est maintenu. */
const BOOST_PULSE_MS = 1200;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`Élément manquant dans la page : #${id}`);
  return node as T;
}

const status = el<HTMLElement>("rm-status");
const intensity = el<HTMLInputElement>("rm-intensity");
const intensityValue = el<HTMLOutputElement>("rm-intensity-value");
const flashes = el<HTMLInputElement>("rm-flashes");
const flashesValue = el<HTMLOutputElement>("rm-flashes-value");
const boost = el<HTMLButtonElement>("rm-boost");
const reduced = el<HTMLButtonElement>("rm-reduced");
const noflash = el<HTMLButtonElement>("rm-noflash");
const blackout = el<HTMLButtonElement>("rm-blackout");
const blackoutLabel = el<HTMLElement>("rm-blackout-label");

const token = takeQueueToken();

/** Le serveur dit si ce jeton est celui de l'opérateur ou d'un invité. */
async function fetchRole(): Promise<RemoteRole> {
  try {
    const headers: HeadersInit = token === undefined ? {} : { Authorization: `Bearer ${token}` };
    const response = await fetch(apiUrl("/api/player/session"), { headers, cache: "no-store" });
    if (!response.ok) return token === undefined ? "operator" : "guest";
    const payload = (await response.json()) as { role?: unknown };
    return payload.role === "guest" ? "guest" : "operator";
  } catch {
    return token === undefined ? "operator" : "guest";
  }
}

const role = await fetchRole();
const isGuest = role === "guest";
if (isGuest) document.body.classList.add("is-guest");
const link = isGuest ? null : new ControlLink({ token });

let holding = false;
let pulseTimer: number | null = null;
let pointerBoost = false;

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function setStatus(kind: QueueLinkStatus): void {
  status.classList.toggle("is-online", kind === "open");
  status.classList.toggle("is-offline", kind === "offline");
  if (kind === "open") {
    setText(status, isGuest ? "invité · connecté" : "connecté");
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

reduced.addEventListener("click", () => {
  const on = reduced.getAttribute("aria-pressed") !== "true";
  setToggle(reduced, on);
  sendSettings({ reduced: on });
});

noflash.addEventListener("click", () => {
  const on = noflash.getAttribute("aria-pressed") !== "true";
  setToggle(noflash, on);
  sendSettings({ noflash: on });
  if (on) stopBoost();
});

blackout.addEventListener("click", () => {
  const on = blackout.getAttribute("aria-pressed") !== "true";
  setToggle(blackout, on);
  setText(blackoutLabel, on ? "Lumière rétablie" : "Blackout");
  sendSettings({ blackout: on });
});

/* ------------------------------------------------------------------- rendu */

function paintState(state: ShowState): void {
  // Ne pas voler le curseur pendant que l'utilisateur le déplace.
  if (document.activeElement !== intensity) {
    intensity.value = String(Math.round(state.settings.intensity * 100));
  }
  if (document.activeElement !== flashes) {
    flashes.value = String(Math.round(state.settings.flashes * 100));
  }
  intensityValue.value = `${Math.round(Number(intensity.value))} %`;
  flashesValue.value = `${Math.round(Number(flashes.value))} %`;

  setToggle(reduced, state.settings.reduced);
  setToggle(noflash, state.settings.noflash);
  setToggle(blackout, state.settings.blackout);
  setText(blackoutLabel, state.settings.blackout ? "Lumière rétablie" : "Blackout");

  if (state.settings.noflash && holding) stopBoost();
  boost.disabled = state.settings.noflash;
  boost.setAttribute("aria-pressed", String(holding || state.strobeBoost !== null));
  const sub = boost.querySelector<HTMLElement>(".rm-boost-sub");
  if (sub !== null) {
    const active = holding || state.strobeBoost !== null;
    setText(
      sub,
      state.settings.noflash
        ? "Sans flashs actif"
        : active
          ? "Boost en cours"
          : "Maintenir pour booster",
    );
  }
}

/* ---------------------------------------------------------------- liaison */

if (link !== null) {
  link.onStatus((kind) => {
    if (kind === "open") link.send({ type: "hello" });
  });
  link.onMessage((message) => {
    if (message.state === undefined) return;
    paintState(message.state);
  });
  // Battement de cœur : garde le show en mode piloté et réessaie le hello
  // après une reconnexion, sans jamais envoyer de réglage à la place.
  link.send({ type: "hello" });
  window.setInterval(() => link.send({ type: "hello" }), 2000);
}

initPlayer({ token, onStatus: setStatus, role });

// PWA : la télécommande peut être ajoutée à l'écran d'accueil de l'invité.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register(`${apiBase()}/sw.js`).catch(() => {
      // Pas de service worker : la page reste utilisable normalement.
    });
  });
}
