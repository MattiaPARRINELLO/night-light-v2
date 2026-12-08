/**
 * Télécommande mobile : intensité, flashs, boost de strobe et blackout.
 *
 * Elle ne touche jamais au moteur : elle envoie les commandes existantes via
 * `ControlLink`, et le show reste seul maître de la lumière. Le boost est une
 * impulsion courte renouvelée tant que le bouton est tenu, pour que la salle
 * ne reste jamais en strobe si le téléphone se déconnecte.
 */

import {
  ControlLink,
  MODE_LABELS,
  type ControlStatus,
  type ShowState,
} from "../shared/control";

/** Durée de chaque impulsion de boost, en secondes. */
const BOOST_PULSE_SEC = 3;
/** Renouvellement de l'impulsion tant que le bouton est maintenu. */
const BOOST_PULSE_MS = 1200;
/** Au-delà, l'écran de show est considéré comme absent. */
const SHOW_STALE_MS = 3500;
/** Jeton conservé le temps de l'onglet, après retrait du fragment d'URL. */
const TOKEN_STORAGE = "night-light-remote-token";

/**
 * Récupère le jeton du lien scanné, puis l'efface de la barre d'adresse.
 *
 * Le QR encode `...#t=<jeton>` : le fragment n'est jamais envoyé au serveur et
 * ne figure donc pas dans les journaux d'accès. On le retire quand même de
 * l'écran pour qu'un voisin ne le lise pas par-dessus l'épaule.
 */
function takeToken(): string | undefined {
  const hash = location.hash.startsWith("#") ? location.hash.slice(1) : "";
  const params = new URLSearchParams(hash);
  const fromHash = params.get("t")?.trim() || undefined;
  const stored = sessionStorage.getItem(TOKEN_STORAGE)?.trim() || undefined;
  const token = fromHash ?? stored;
  if (token !== undefined) sessionStorage.setItem(TOKEN_STORAGE, token);
  if (fromHash !== undefined) {
    history.replaceState(null, "", `${location.pathname}${location.search}`);
  }
  return token;
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`Élément manquant dans la page : #${id}`);
  return node as T;
}

const title = el<HTMLElement>("rm-title");
const meta = el<HTMLElement>("rm-meta");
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

const link = new ControlLink({ token: takeToken() });

let lastState: ShowState | null = null;
let lastStateAt = 0;
let holding = false;
let pulseTimer: number | null = null;

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function setStatus(kind: ControlStatus, online: boolean): void {
  status.classList.toggle("is-online", online);
  status.classList.toggle("is-offline", kind === "offline" && !online);
  if (online) {
    setText(status, "connecté");
    return;
  }
  setText(status, kind === "offline" ? "hors ligne" : "connexion…");
}

function setToggle(button: HTMLButtonElement, on: boolean): void {
  button.setAttribute("aria-pressed", String(on));
}

function sendSettings(patch: Partial<ShowState["settings"]>): void {
  link.send({ type: "set-settings", patch });
}

/* ------------------------------------------------------------------- boost */

function sendBoost(active: boolean): void {
  link.send({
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
boost.addEventListener("click", (event) => event.preventDefault());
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
  const label =
    state.analysis?.title !== undefined && state.analysis.title !== ""
      ? state.analysis.title
      : state.sync.expectedTitle || state.sync.playerTitle;
  setText(title, label === "" ? "Rien en cours" : label);

  const parts = [MODE_LABELS[state.mode]];
  if (state.analysis !== null) {
    parts.push(`${Math.round(state.analysis.durationSec)} s`, `${state.analysis.tempo.toFixed(1)} BPM`);
  }
  if (state.settings.noflash) parts.push("sans flashs");
  else if (state.settings.reduced) parts.push("mode réduit");
  if (state.settings.blackout) parts.push("blackout");
  setText(meta, parts.join(" · "));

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

link.onStatus((kind) => {
  const online = lastState !== null && Date.now() - lastStateAt <= SHOW_STALE_MS;
  setStatus(kind, online);
  if (kind === "open") link.send({ type: "hello" });
});

link.onMessage((message) => {
  if (message.state === undefined) return;
  lastState = message.state;
  lastStateAt = Date.now();
  setStatus("open", true);
  paintState(message.state);
});

// Battement de cœur : garde le show en mode piloté et réessaie le hello après
// une reconnexion, sans jamais envoyer de réglage à la place.
link.send({ type: "hello" });
window.setInterval(() => link.send({ type: "hello" }), 2000);

// Sans état récent, l'écran de show est absent : on le dit sans effacer le
// dernier morceau affiché.
window.setInterval(() => {
  if (lastStateAt !== 0 && Date.now() - lastStateAt > SHOW_STALE_MS) {
    setStatus("offline", false);
  }
}, 1000);
