/**
 * Assistant de premier lancement.
 *
 * Parcours linéaire : sécurité, projecteur, audio, dossier musique, Deezer,
 * mode de lecture, langue, résumé. Les réglages ne sont écrits qu'à la fin, dans
 * `settings.json` côté serveur, pour qu'un rechargement ne laisse pas un état à
 * moitié appliqué. Seul le cookie Deezer, facultatif, est écrit dès qu'on
 * l'enregistre : c'est un secret, il n'a rien à faire dans un état de parcours.
 */

import {
  ApiError,
  fetchHealth,
  fetchLibraryStatus,
  fetchSettings,
  patchSettings,
  saveDeezerArl,
  type LibraryStatus,
  type PlaybackMode,
} from "../core/api";

const STEPS = [
  "Sécurité",
  "Projecteur",
  "Audio",
  "Musique",
  "Deezer",
  "Mode",
  "Langue",
  "Résumé",
] as const;

interface WizardState {
  acknowledged: boolean;
  reduceFlashes: boolean;
  projectorTested: boolean;
  musicDir: string;
  musicStatus: LibraryStatus | null;
  playbackMode: PlaybackMode;
  demoAvailable: boolean;
  deezerConfigured: boolean;
}

const state: WizardState = {
  acknowledged: false,
  reduceFlashes: false,
  projectorTested: false,
  musicDir: "",
  musicStatus: null,
  playbackMode: "both",
  demoAvailable: false,
  deezerConfigured: false,
};

let index = 0;
let audioContext: AudioContext | null = null;
let preferencesLoaded = false;
let musicRequest = 0;
let projectorOpener: HTMLElement | null = null;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`élément absent : ${id}`);
  return node as T;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function isLast(): boolean {
  return index === STEPS.length - 1;
}

function setHint(text: string, tone: "neutral" | "good" | "bad" = "neutral"): void {
  const hint = el<HTMLParagraphElement>("hint");
  hint.textContent = text;
  hint.classList.toggle("is-good", tone === "good");
  hint.classList.toggle("is-bad", tone === "bad");
}

function modeLabel(mode: PlaybackMode): string {
  if (mode === "local") return "Fichiers locaux";
  if (mode === "player") return "Lecteur automatique";
  return "Les deux";
}

function canProceed(): boolean {
  if (index === 0) return state.acknowledged;
  if (index === 3) {
    if (state.musicDir === "") return true;
    return state.musicStatus?.ok === true;
  }
  return true;
}

function renderRail(): void {
  const rail = el<HTMLOListElement>("step-rail");
  rail.innerHTML = STEPS.map(
    (label, position) => `
      <li class="${position === index ? "is-active" : position < index ? "is-done" : ""}">
        <span class="rail-number">${String(position + 1).padStart(2, "0")}</span>
        <span>${label}</span>
      </li>`,
  ).join("");
  el<HTMLElement>("step-index").textContent = String(index + 1);
  el<HTMLElement>("step-total").textContent = String(STEPS.length);
}

function renderSafety(): void {
  el<HTMLElement>("panel").innerHTML = `
    <p class="kicker">Avant de commencer</p>
    <h1>La lumière peut être intense.</h1>
    <p class="lede">
      Night Light projette des flashs et des variations rapides sur tout le mur.
      Certaines personnes sont sensibles aux lumières clignotantes.
    </p>
    <label class="check">
      <input id="ack-safety" type="checkbox" ${state.acknowledged ? "checked" : ""} />
      <span>J'ai compris et je préviendrai les personnes présentes.</span>
    </label>
    <label class="check">
      <input id="reduce-flashes" type="checkbox" ${state.reduceFlashes ? "checked" : ""} />
      <span>Réduire les flashs par défaut (recommandé si quelqu'un est sensible).</span>
    </label>
    <div class="notice">
      <strong>Pense à la salle.</strong> Un projecteur éclaire un mur, pas un public :
      évite de diriger la lumière directement vers les yeux et garde la touche
      <b>B</b> (blackout) accessible pendant la soirée.
    </div>
  `;
  el<HTMLInputElement>("ack-safety").addEventListener("change", (event) => {
    state.acknowledged = (event.currentTarget as HTMLInputElement).checked;
    refreshActions();
  });
  el<HTMLInputElement>("reduce-flashes").addEventListener("change", (event) => {
    state.reduceFlashes = (event.currentTarget as HTMLInputElement).checked;
  });
}

function renderProjector(): void {
  el<HTMLElement>("panel").innerHTML = `
    <p class="kicker">Étape projecteur</p>
    <h1>Vérifie que le mur est bien éclairé.</h1>
    <p class="lede">
      La mire affiche un blanc plein écran et une cible noire. Elle sert à régler
      la netteté, le cadrage et la luminosité avant la soirée.
    </p>
    <div class="row">
      <button id="show-mire" class="btn btn-primary" type="button">Afficher la mire</button>
    </div>
    <label class="check">
      <input id="projector-ok" type="checkbox" ${state.projectorTested ? "checked" : ""} />
      <span>La projection couvre le mur et l'image est assez lumineuse.</span>
    </label>
    <div class="notice">
      <strong>Si l'image est faible :</strong> monte la luminosité du projecteur,
      éteins les lumières de la salle et vérifie que la sortie écran est bien
      étendue, pas dupliquée.
    </div>
  `;
  el<HTMLButtonElement>("show-mire").addEventListener("click", openProjector);
  el<HTMLInputElement>("projector-ok").addEventListener("change", (event) => {
    state.projectorTested = (event.currentTarget as HTMLInputElement).checked;
  });
}

function playTestTone(): void {
  audioContext ??= new AudioContext();
  const context = audioContext;
  void context.resume();
  const started = context.currentTime;
  for (const [offset, frequency] of [
    [0, 220],
    [0.18, 330],
    [0.36, 440],
  ] as const) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, started + offset);
    gain.gain.exponentialRampToValueAtTime(0.09, started + offset + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0001, started + offset + 0.5);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(started + offset);
    oscillator.stop(started + offset + 0.52);
  }
}

function renderAudio(): void {
  el<HTMLElement>("panel").innerHTML = `
    <p class="kicker">Étape audio</p>
    <h1>Écoute la sortie avant la soirée.</h1>
    <p class="lede">
      Le son doit sortir par le système audio de la salle, pas par les
      haut-parleurs du portable. Lance le son de test, puis règle le volume.
    </p>
    <div class="row">
      <button id="play-tone" class="btn btn-primary" type="button">Jouer un son de test</button>
    </div>
    ${
      state.demoAvailable
        ? `<div class="demo-box">
             <span>Extrait du morceau de démonstration</span>
             <audio controls preload="none" src="/api/demo"></audio>
           </div>`
        : ""
    }
    <div class="notice">
      <strong>Rien ne sort ?</strong> Vérifie la sortie audio du navigateur et de
      l'ordinateur, puis le câble ou la connexion de la sono. Le show se cale sur
      la musique du lecteur, pas sur ce son de test.
    </div>
  `;
  el<HTMLButtonElement>("play-tone").addEventListener("click", playTestTone);
}

async function checkMusicDir(value: string): Promise<void> {
  const requested = value.trim();
  const request = ++musicRequest;
  state.musicDir = requested;
  state.musicStatus = null;
  const hint = document.getElementById("music-result");
  const dot = document.getElementById("music-dot");
  if (dot !== null) dot.className = "status-dot";
  if (requested === "") {
    if (hint !== null) {
      hint.textContent = "Aucun dossier choisi. Tu pourras déposer des fichiers à la main.";
    }
    refreshActions();
    return;
  }
  if (hint !== null) hint.textContent = "Lecture du dossier…";
  refreshActions();
  try {
    const status = await fetchLibraryStatus(requested);
    if (request !== musicRequest || state.musicDir !== requested) return;
    state.musicStatus = status;
    if (hint !== null) {
      if (!status.ok) {
        hint.textContent = "Dossier introuvable. Vérifie le chemin.";
      } else {
        const suffix = status.truncated ? " (scan partiel)" : "";
        hint.textContent = `${status.count} morceau${status.count === 1 ? "" : "x"} reconnu${status.count === 1 ? "" : "s"}${suffix}.`;
      }
    }
    if (dot !== null) dot.className = status.ok ? "status-dot is-good" : "status-dot is-bad";
  } catch (error) {
    if (request !== musicRequest || state.musicDir !== requested) return;
    state.musicStatus = null;
    if (hint !== null) {
      hint.textContent =
        error instanceof ApiError ? error.message : "Impossible de lire ce dossier.";
    }
    if (dot !== null) dot.className = "status-dot is-bad";
  }
  refreshActions();
}

function renderMusic(): void {
  const fallback = state.musicStatus?.defaultPath ?? "";
  el<HTMLElement>("panel").innerHTML = `
    <p class="kicker">Étape musique</p>
    <h1>Où sont tes morceaux ?</h1>
    <p class="lede">
      Night Light lit les MP3, WAV, OGG, FLAC, M4A, AAC, AIFF et WebM d'un dossier.
      Le scan reste sur cette machine.
    </p>
    <label class="field">
      <span>Dossier de musique</span>
      <input id="music-path" type="text" placeholder="${escapeHtml(fallback)}" value="${escapeHtml(state.musicDir)}" spellcheck="false" />
    </label>
    <div class="row">
      <button id="music-check" class="btn btn-primary" type="button">Vérifier le dossier</button>
      ${fallback === "" ? "" : `<button id="music-default" class="btn btn-ghost" type="button">Utiliser ${escapeHtml(fallback)}</button>`}
    </div>
    <p class="status-line"><span id="music-dot" class="status-dot ${state.musicStatus?.ok === true ? "is-good" : state.musicStatus === null ? "" : "is-bad"}"></span><span id="music-result">${
      state.musicStatus === null
        ? "Aucun dossier vérifié pour l'instant."
        : state.musicStatus.ok
          ? `${state.musicStatus.count} morceaux reconnus.`
          : "Dossier introuvable."
    }</span></p>
    <div class="notice">
      <strong>Tu peux passer cette étape.</strong> Le glisser-déposer reste
      disponible à tout moment dans le tableau de bord.
    </div>
  `;
  el<HTMLButtonElement>("music-check").addEventListener("click", () => {
    void checkMusicDir(el<HTMLInputElement>("music-path").value);
  });
  el<HTMLInputElement>("music-path").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void checkMusicDir((event.currentTarget as HTMLInputElement).value);
    }
  });
  el<HTMLInputElement>("music-path").addEventListener("input", (event) => {
    // Une modification invalide la vérification précédente : le chemin affiché
    // doit être celui qui a été contrôlé avant de pouvoir continuer.
    state.musicDir = (event.currentTarget as HTMLInputElement).value.trim();
    state.musicStatus = null;
    ++musicRequest;
    const hint = document.getElementById("music-result");
    if (hint !== null) {
      hint.textContent =
        state.musicDir === ""
          ? "Aucun dossier choisi. Tu pourras déposer des fichiers à la main."
          : "Dossier modifié, vérifie-le avant de continuer.";
    }
    const dot = document.getElementById("music-dot");
    if (dot !== null) dot.className = "status-dot";
    refreshActions();
  });
  document.getElementById("music-default")?.addEventListener("click", () => {
    const input = el<HTMLInputElement>("music-path");
    input.value = fallback;
    void checkMusicDir(fallback);
  });
}

function renderDeezer(): void {
  el<HTMLElement>("panel").innerHTML = `
    <p class="kicker">Étape Deezer</p>
    <h1>Récupérer un morceau sur Deezer</h1>
    <p class="lede">Facultatif. Night Light peut chercher un titre dans le catalogue
      Deezer et le télécharger depuis ta session. Sans ce cookie, le dépôt de
      fichier fonctionne normalement et reste le chemin recommandé.</p>
    <ol class="hint-list">
      <li>Ouvre <b>deezer.com</b> dans ton navigateur et connecte-toi.</li>
      <li>Outils de développement (<b>F12</b>), onglet <b>Application</b> (Stockage
        sous Firefox), section <b>Cookies</b>.</li>
      <li>Ligne <b>arl</b> : copie sa valeur et colle-la ci-dessous.</li>
    </ol>
    <label class="field">
      <span>Cookie ARL</span>
      <input id="deezer-arl" type="password" autocomplete="off" spellcheck="false"
        placeholder="colle la valeur du cookie arl" />
    </label>
    <p class="hint" id="deezer-hint" role="status">
      ${
        state.deezerConfigured
          ? "Un cookie est déjà enregistré sur cette machine."
          : "Aucun cookie enregistré pour l'instant."
      }
    </p>
    <button id="deezer-save" class="btn" type="button">Enregistrer le cookie</button>
    <p class="lede">Le cookie reste sur cette machine, lisible par ton seul compte.
      Cette récupération s'appuie sur ta session Deezer : son usage relève de ta
      responsabilité et des conditions d'utilisation de Deezer.</p>
  `;
  el<HTMLButtonElement>("deezer-save").addEventListener("click", () => {
    void enregistrerDeezer();
  });
  el<HTMLInputElement>("deezer-arl").addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void enregistrerDeezer();
  });
}

async function enregistrerDeezer(): Promise<void> {
  const input = el<HTMLInputElement>("deezer-arl");
  const hint = el<HTMLElement>("deezer-hint");
  const bouton = el<HTMLButtonElement>("deezer-save");
  const arl = input.value.trim();
  if (arl === "") {
    hint.textContent = "Colle d'abord la valeur du cookie arl, ou passe cette étape.";
    hint.className = "hint is-bad";
    input.focus();
    return;
  }
  bouton.disabled = true;
  try {
    const settings = await saveDeezerArl(arl);
    state.deezerConfigured = settings.secrets?.deezerArl?.configured === true;
    input.value = "";
    hint.textContent = state.deezerConfigured
      ? "Cookie enregistré : la recherche Deezer est active."
      : "Cookie enregistré.";
    hint.className = "hint is-good";
  } catch (error) {
    hint.textContent = error instanceof Error ? error.message : String(error);
    hint.className = "hint is-bad";
  } finally {
    bouton.disabled = false;
  }
}

function renderMode(): void {
  const options: Array<[PlaybackMode, string, string]> = [
    ["local", "Fichiers locaux", "Tu choisis un morceau dans ta bibliothèque ou tu le déposes."],
    ["player", "Lecteur automatique", "Night Light suit le morceau joué par ton lecteur (Spotify, Deezer, VLC)."],
    ["both", "Les deux", "Le lecteur automatique quand il joue, les fichiers locaux le reste du temps."],
  ];
  el<HTMLElement>("panel").innerHTML = `
    <p class="kicker">Étape mode</p>
    <h1>Comment veux-tu lancer la musique ?</h1>
    <p class="lede">Tu pourras changer d'avis dans les réglages.</p>
    <div class="option-list">
      ${options
        .map(
          ([value, title, description]) => `
            <label class="option">
              <input type="radio" name="playback-mode" value="${value}" ${state.playbackMode === value ? "checked" : ""} />
              <span><strong>${title}</strong><span>${description}</span></span>
            </label>`,
        )
        .join("")}
    </div>
  `;
  for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="playback-mode"]')) {
    radio.addEventListener("change", (event) => {
      state.playbackMode = (event.currentTarget as HTMLInputElement).value as PlaybackMode;
    });
  }
}

function renderLanguage(): void {
  el<HTMLElement>("panel").innerHTML = `
    <p class="kicker">Étape langue</p>
    <h1>Dans quelle langue ?</h1>
    <p class="lede">L'interface est en français. L'anglais arrive dans une prochaine version.</p>
    <div class="option-list">
      <label class="option">
        <input type="radio" name="language" value="fr" checked />
        <span><strong>Français</strong><span>Langue de l'interface et des messages.</span></span>
      </label>
      <label class="option">
        <input type="radio" name="language" value="en" disabled />
        <span><strong>English</strong><span>Bientôt disponible.</span></span>
      </label>
    </div>
  `;
}

function renderSummary(): void {
  const music = state.musicDir === "" ? "aucun dossier choisi" : state.musicDir;
  const count =
    state.musicStatus?.ok === true
      ? `${state.musicStatus.count} morceau${state.musicStatus.count === 1 ? "" : "x"}`
      : state.musicDir === ""
        ? "glisser-déposer"
        : "à vérifier";
  el<HTMLElement>("panel").innerHTML = `
    <p class="kicker">Dernière étape</p>
    <h1>Tout est prêt pour la première soirée.</h1>
    <p class="lede">
      Tu peux relancer cet assistant à tout moment depuis les réglages du
      tableau de bord.
    </p>
    <dl class="summary">
      <div><dt>Dossier musique</dt><dd>${escapeHtml(music)}</dd></div>
      <div><dt>Morceaux</dt><dd>${escapeHtml(count)}</dd></div>
      <div><dt>Deezer</dt><dd>${state.deezerConfigured ? "cookie enregistré" : "non configuré"}</dd></div>
      <div><dt>Mode de lecture</dt><dd>${modeLabel(state.playbackMode)}</dd></div>
      <div><dt>Langue</dt><dd>Français</dd></div>
      <div><dt>Flashs</dt><dd>${state.reduceFlashes ? "réduits" : "normaux"}</dd></div>
      <div><dt>Projecteur</dt><dd>${state.projectorTested ? "testé" : "non testé"}</dd></div>
    </dl>
    ${
      state.demoAvailable
        ? `<div class="demo-box">
             <span>Morceau de démonstration prêt à jouer</span>
             <audio controls preload="none" src="/api/demo"></audio>
           </div>`
        : ""
    }
    <div class="notice">
      <strong>Le premier show :</strong> ouvre le tableau de bord, choisis un
      morceau puis lance le show en plein écran. Le blackout reste sur <b>B</b>.
    </div>
  `;
}

function render(): void {
  renderRail();
  el<HTMLButtonElement>("btn-back").hidden = index === 0;
  el<HTMLButtonElement>("btn-next").textContent = isLast() ? "Terminer" : "Continuer";
  switch (index) {
    case 0:
      renderSafety();
      break;
    case 1:
      renderProjector();
      break;
    case 2:
      renderAudio();
      break;
    case 3:
      renderMusic();
      break;
    case 4:
      renderDeezer();
      break;
    case 5:
      renderMode();
      break;
    case 6:
      renderLanguage();
      break;
    default:
      renderSummary();
  }
  refreshActions();
  const heading = el<HTMLElement>("panel").querySelector("h1");
  if (heading instanceof HTMLElement) {
    heading.tabIndex = -1;
    heading.focus();
  }
}

function refreshActions(): void {
  el<HTMLButtonElement>("btn-next").disabled = !canProceed();
  if (index === 0 && !state.acknowledged) {
    setHint("Coche la case pour continuer.");
    return;
  }
  if (index === 3 && state.musicDir !== "" && state.musicStatus?.ok !== true) {
    setHint("Vérifie le dossier avant de continuer.");
    return;
  }
  setHint("");
}

async function finish(): Promise<void> {
  if (!preferencesLoaded) {
    setHint(
      "Impossible de lire les réglages existants. Recharge la page avant de terminer.",
      "bad",
    );
    return;
  }
  const next = el<HTMLButtonElement>("btn-next");
  next.disabled = true;
  setHint("Enregistrement des réglages…");
  try {
    await patchSettings({
      musicDir: state.musicDir,
      playbackMode: state.playbackMode,
      language: "fr",
      onboardingCompleted: true,
      reduceFlashes: state.reduceFlashes,
    });
    setHint("C'est enregistré. Ouverture du tableau de bord.", "good");
    window.location.href = "/dashboard";
  } catch (error) {
    setHint(
      error instanceof ApiError ? error.message : "Impossible d'enregistrer les réglages.",
      "bad",
    );
    next.disabled = false;
  }
}

function setBackgroundInert(inert: boolean): void {
  for (const node of document.querySelectorAll<HTMLElement>(".onb-head, .onb-main")) {
    node.inert = inert;
  }
}

function openProjector(): void {
  const overlay = el<HTMLElement>("projector");
  projectorOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  overlay.hidden = false;
  setBackgroundInert(true);
  el<HTMLButtonElement>("projector-close").focus();
  if (document.documentElement.requestFullscreen !== undefined) {
    void document.documentElement.requestFullscreen().catch(() => undefined);
  }
  const field = overlay.querySelector<HTMLElement>(".projector-field");
  const brightness = el<HTMLInputElement>("projector-brightness");
  if (field !== null) {
    const level = Math.round((Number(brightness.value) / 100) * 255);
    field.style.background = `rgb(${level}, ${level}, ${level})`;
  }
}

function closeProjector(): void {
  el<HTMLElement>("projector").hidden = true;
  setBackgroundInert(false);
  state.projectorTested = true;
  if (document.fullscreenElement !== null) {
    void document.exitFullscreen().catch(() => undefined);
  }
  const check = document.getElementById("projector-ok");
  if (check instanceof HTMLInputElement) check.checked = true;
  projectorOpener?.focus();
  projectorOpener = null;
}

function trapProjectorFocus(event: KeyboardEvent): void {
  if (event.key !== "Tab") return;
  const overlay = el<HTMLElement>("projector");
  const focusables = Array.from(
    overlay.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (first === undefined || last === undefined) return;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
    return;
  }
  if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function bindProjector(): void {
  const brightness = el<HTMLInputElement>("projector-brightness");
  brightness.addEventListener("input", () => {
    const field = el<HTMLElement>("projector").querySelector<HTMLElement>(".projector-field");
    if (field === null) return;
    const level = Math.round((Number(brightness.value) / 100) * 255);
    field.style.background = `rgb(${level}, ${level}, ${level})`;
  });
  el<HTMLButtonElement>("projector-close").addEventListener("click", closeProjector);
  document.addEventListener("keydown", (event) => {
    if (el<HTMLElement>("projector").hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeProjector();
      return;
    }
    trapProjectorFocus(event);
  });
}

function goNext(): void {
  if (!canProceed()) return;
  if (isLast()) {
    void finish();
    return;
  }
  index += 1;
  render();
}

function goBack(): void {
  if (index === 0) return;
  index -= 1;
  render();
}

async function loadPreferences(): Promise<void> {
  // Les réglages et la démo sont indépendants : un échec de `/api/health` ne
  // doit pas effacer des préférences pourtant relues correctement. Le délai
  // borne l'attente : un serveur muet ne laisse pas l'assistant vide.
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 5000);
  const [settingsResult, healthResult] = await Promise.allSettled([
    fetchSettings(controller.signal),
    fetchHealth(controller.signal),
  ]);
  window.clearTimeout(timeout);
  if (settingsResult.status === "fulfilled") {
    state.musicDir = settingsResult.value.values.musicDir ?? "";
    state.playbackMode = settingsResult.value.values.playbackMode ?? "both";
    state.reduceFlashes = settingsResult.value.values.reduceFlashes ?? false;
    state.deezerConfigured = settingsResult.value.secrets?.deezerArl?.configured === true;
    preferencesLoaded = true;
  }
  if (healthResult.status === "fulfilled") {
    state.demoAvailable = healthResult.value.demo?.available === true;
  }
  // Rendu immédiat : l'écran ne doit jamais attendre le scan du dossier.
  render();
  if (preferencesLoaded && state.musicDir !== "") {
    // Le rendu a déjà eu lieu : un scan lent ne doit pas laisser l'écran vide.
    const request = ++musicRequest;
    try {
      const status = await fetchLibraryStatus(state.musicDir);
      if (request !== musicRequest) return;
      state.musicStatus = status;
      if (index === 3) {
        const hint = document.getElementById("music-result");
        const dot = document.getElementById("music-dot");
        if (hint !== null) {
          hint.textContent = status.ok
            ? `${status.count} morceau${status.count === 1 ? "" : "x"} reconnu${status.count === 1 ? "" : "s"}.`
            : "Dossier introuvable. Vérifie le chemin.";
        }
        if (dot !== null) dot.className = status.ok ? "status-dot is-good" : "status-dot is-bad";
        refreshActions();
      }
    } catch {
      if (request === musicRequest) state.musicStatus = null;
    }
  }
}

el<HTMLButtonElement>("btn-next").addEventListener("click", goNext);
el<HTMLButtonElement>("btn-back").addEventListener("click", goBack);
bindProjector();
void loadPreferences();
