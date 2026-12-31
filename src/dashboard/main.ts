/**
 * Tableau de bord de Night Light.
 *
 * Écran de contrôle complet : audio en direct, synchronisation, morceau en cours
 * (analyse complète), état du programme, rendu visuel et réglages.
 */

import {
  ApiError,
  fetchHealth,
  fetchSettings,
  playLibraryTrack,
  resolveAndAnalyze,
  saveDeezerArl,
  saveGroqKey,
  uploadAndAnalyze,
  type Limits,
} from "../core/api";
import { normalizeEveningSeed } from "../core/show";
import { displayRemoteUrl, fetchGuestTicket, guestQrSrc } from "../shared/remote-ticket";
import {
  ControlLink,
  MODE_LABELS,
  SCREEN_LABELS,
  emptyShowState,
  type DashboardCommand,
  type ShowState,
} from "../shared/control";
import type { Analysis, HardMode } from "../types";
import { fmtTime, sampleCurve } from "./format";
import { installLibrary } from "./library";
import { systemReport, type SystemFact } from "./systemStatus";
import { TrackChart } from "./trackChart";

const HISTORY_MS = 60_000;
const SAMPLE_MS = 250;
const LINK_TIMEOUT_MS = 3000;
/** Au-delà, la capture est ouverte mais n'envoie plus rien. */
const CAPTURE_STALE_MS = 2000;
/** Fréquence de repeinture des graphes d'historique (huit tracés de 240 points). */
const HISTORY_RENDER_MS = 250;
/** Le journal affiché s'arrête aux dernières lignes : au-delà, il noie l'écran. */
const LOG_LIMIT = 200;

/** Les onglets du tableau de bord ; l'ordre suit la barre d'onglets. */
const TAB_IDS = ["scene", "track", "audio", "dmx", "system"] as const;
type TabId = (typeof TAB_IDS)[number];

/**
 * Résout le fragment d'URL : un onglet (`#audio`) ou un panneau / bloc
 * (`#panel-audio`, `#advanced-settings`…). Les alias des liens du diagnostic
 * ouvrent l'onglet qui contient la cible puis la ramènent à l'écran.
 */
function hashTarget(): { tab: TabId; target: HTMLElement | null } {
  const value = decodeURIComponent(window.location.hash.replace(/^#/, ""));
  const direct = (TAB_IDS as readonly string[]).find((id) => id === value) as TabId | undefined;
  if (direct !== undefined) return { tab: direct, target: null };
  const target = value === "" ? null : document.getElementById(value);
  if (target !== null) {
    const panel = target.closest<HTMLElement>(".tab-panel");
    const id = panel?.id.startsWith("tab-") ? panel.id.slice(4) : "";
    const tab = (TAB_IDS as readonly string[]).find((entry) => entry === id) as TabId | undefined;
    if (tab !== undefined) return { tab, target };
  }
  return { tab: "scene", target: null };
}

interface Sample {
  at: number;
  rms: number;
  energy: number;
  bass: number;
  mid: number;
  high: number;
  transient: number;
  showMs: number;
  playerMs: number;
  driftMs: number;
  correlation: number | null;
  liveFps: number;
  showFps: number;
  liveQuality: number;
  showQuality: number;
}

interface QueueStatus {
  provider: string;
  note: string;
  preload: Array<{
    key: string;
    title: string;
    artist: string;
    state: string;
    method: string;
    error: string;
  }>;
}

/**
 * Les nœuds de la page sont fixes : on les résout une fois. `render()` tourne à
 * chaque message du show et appelait `getElementById` plus d'une centaine de
 * fois par passe, pour les mêmes éléments à chaque fois.
 */
const nodes = new Map<string, HTMLElement>();

function el<T extends HTMLElement>(id: string): T {
  let node = nodes.get(id);
  if (node === undefined) {
    const found = document.getElementById(id);
    if (found === null) throw new Error(`Élément manquant dans le DOM : #${id}`);
    node = found;
    nodes.set(id, found);
  }
  return node as T;
}

function signed(value: number): string {
  return `${value > 0 ? "+" : ""}${Math.round(value)} ms`;
}

/** Écrit le texte seulement s'il change : inutile de repeindre 60 fois par seconde. */
function setText(node: HTMLElement, value: string): void {
  if (node.textContent !== value) node.textContent = value;
}

/**
 * Phrase de synthèse d'un panneau : une ligne, colorée selon qu'elle annonce une
 * bonne nouvelle, un doute ou un problème.
 */
function setVerdict(node: HTMLElement, text: string, tone: "good" | "warn" | "bad" | ""): void {
  setText(node, text);
  node.classList.toggle("is-good", tone === "good");
  node.classList.toggle("is-warn", tone === "warn");
  node.classList.toggle("is-bad", tone === "bad");
}

/** Section jouée à cet instant, sous forme lisible : « refrain n°2 ». */
function sectionAt(analysis: Analysis, seconds: number): string {
  const section = analysis.sections.find((entry) => seconds >= entry.start && seconds < entry.end);
  if (section === undefined) return "hors section";
  const kind = section.kind ?? section.label;
  return section.occurrence ? `${kind} n°${section.occurrence}` : kind;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Signature des compteurs d'une analyse. Deux analyses du même morceau qui ne
 * diffèrent que par leur précision (rapide puis finale) ont des compteurs
 * différents : c'est ce qui permet au dashboard de savoir qu'il doit
 * redemander les courbes.
 */
function analysisSignature(entry: {
  duration: number;
  tempo: number;
  beats: number;
  builds: number;
  sections: number;
  coverage?: [number, number] | null;
}): string {
  return [
    entry.duration.toFixed(2),
    entry.tempo.toFixed(1),
    entry.beats,
    entry.builds,
    entry.sections,
    entry.coverage ? entry.coverage.join(",") : "",
  ].join("|");
}

/** « 1 montée », « 3 montées » : un compteur qui se lit sans accroc. */
function pluriel(count: number, singulier: string, pluriels: string): string {
  return `${count} ${count > 1 ? pluriels : singulier}`;
}

/** Résumé des paroles disponibles pour le morceau analysé. */
function lyricsSummary(analysis: Analysis | null): string {
  const lyrics = analysis?.lyrics;
  if (lyrics === undefined) return "Paroles : —";
  if (lyrics.lines.length === 0) return "Paroles : aucune (instrumental ou introuvable)";
  const parts = [
    pluriel(lyrics.lines.length, "ligne", "lignes"),
    lyrics.wordSynced ? "mot à mot" : "ligne à ligne",
    pluriel(lyrics.keywords.length, "mot marquant", "mots marquants"),
    `refrain ${pluriel(lyrics.chorusLines.length, "ligne", "lignes")}`,
  ];
  const shouts = lyrics.shoutLines ?? [];
  if (shouts.length > 0) parts.push(`${shouts.length} lignes criées`);
  parts.push(lyrics.source === "llm" ? (lyrics.model ?? "modèle") : "repli local");
  return `Paroles : ${parts.join(" · ")}`;
}

/** Mot affiché à l'écran à cette position, avec sa nature. */
function currentLyricLabel(analysis: Analysis, positionSec: number): string {
  const lyrics = analysis.lyrics;
  if (lyrics === undefined || lyrics.lines.length === 0) return "—";
  const ms = positionSec * 1000;
  let index = -1;
  for (let cursor = 0; cursor < lyrics.lines.length; cursor += 1) {
    if (lyrics.lines[cursor]!.startMs <= ms) index = cursor;
    else break;
  }
  if (index < 0) return "—";
  const line = lyrics.lines[index]!;
  const word = line.words.find((entry) => entry.startMs <= ms && ms < entry.endMs);
  const badge = lyrics.chorusLines.includes(index)
    ? "refrain"
    : (lyrics.shoutLines ?? []).includes(index)
      ? "criée"
      : "";
  const text = (word?.text ?? line.text).trim();
  const short = text.length > 34 ? `${text.slice(0, 33)}…` : text;
  return badge === "" ? short : `${short} (${badge})`;
}

/** Courbe simple. */
function drawSeries(
  canvas: HTMLCanvasElement,
  samples: Sample[],
  pick: (sample: Sample) => number,
  color: string,
  options: { min?: number; max?: number; zero?: boolean; tolerance?: number } = {},
): void {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const min = options.min ?? 0;
  const max = options.max ?? 1;
  const span = Math.max(max - min, 1e-6);

  // Zone de tolérance : ce que le graphe de synchronisation annonce sous le
  // trait (la note sous le panneau la décrit).
  if (options.tolerance !== undefined) {
    const top = h - ((options.tolerance - min) / span) * h;
    const bottom = h - ((-options.tolerance - min) / span) * h;
    ctx.fillStyle = "rgba(255,255,255,0.06)";
    ctx.fillRect(0, top, w, bottom - top);
  }

  if (options.zero === true) {
    const y = h - ((0 - min) / span) * h;
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  if (samples.length < 2) return;
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  const timeSpan = Math.max(last.at - first.at, 1);
  ctx.beginPath();
  for (const sample of samples) {
    const x = ((sample.at - first.at) / timeSpan) * w;
    const value = Math.min(Math.max(pick(sample), min), max);
    const y = h - ((value - min) / span) * h;
    if (sample === first) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.stroke();
}

/** Spectre en barres. Sans signal, des barres à zéro : plutôt qu'un faux niveau. */
function drawSpectrum(canvas: HTMLCanvasElement, state: ShowState, idle: boolean): void {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const bands: Array<[string, number]> = [
    ["basses", idle ? 0 : state.audio.bass],
    ["médiums", idle ? 0 : state.audio.mid],
    ["aigus", idle ? 0 : state.audio.high],
  ];
  const barWidth = w / bands.length;
  for (const [index, [label, value]] of bands.entries()) {
    const x = index * barWidth;
    const height = h * Math.min(1, Math.max(idle ? 0 : 0.04, value));
    // Une seule teinte pour la donnée, des gris pour le reste : pas de dégradé
    // recalculé à chaque message.
    ctx.fillStyle = index === 0 ? "rgba(111, 195, 255, 0.9)" : "rgba(180, 180, 180, 0.45)";
    if (idle) ctx.fillStyle = index === 0 ? "rgba(111, 195, 255, 0.25)" : "rgba(180, 180, 180, 0.12)";
    ctx.fillRect(x + barWidth * 0.14, h - height, barWidth * 0.72, height);
    ctx.fillStyle = "rgba(148, 148, 148, 0.9)";
    ctx.font = "11px system-ui, sans-serif";
    ctx.fillText(label, x + barWidth * 0.14, h - 4);
  }

  if (idle) {
    ctx.fillStyle = "rgba(220, 232, 248, 0.75)";
    ctx.font = "600 13px system-ui, sans-serif";
    const text = state.capture.open ? "aucun son capté" : "capture fermée";
    ctx.fillText(text, 16, 24);
    return;
  }

  ctx.fillStyle = `rgba(255,255,255,${0.12 + state.audio.energy * 0.35})`;
  ctx.fillRect(0, h - 2 - state.audio.energy * (h - 20), w, 1.5);
}

/** Historique multi-courbes. `idle` aplatit les bandes : voir `drawSpectrum`. */
function drawHistory(canvas: HTMLCanvasElement, samples: Sample[], idle: boolean): void {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  // grilles
  ctx.strokeStyle = "rgba(255,255,255,0.05)";
  for (let i = 1; i < 4; i++) {
    const y = (h * i) / 4;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  if (samples.length < 2) return;
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  const timeSpan = Math.max(last.at - first.at, 1);

  const draw = (pick: (sample: Sample) => number, color: string, width: number): void => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    samples.forEach((sample, index) => {
      const x = ((sample.at - first.at) / timeSpan) * w;
      const value = Math.min(1, Math.max(0, pick(sample)));
      const y = h - value * (h - 4) - 2;
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  };

  const flat = (value: number): number => (idle ? 0 : value);
  draw((sample) => flat(sample.bass), "rgba(180, 180, 180, 0.35)", 1.2);
  draw((sample) => flat(sample.mid), "rgba(180, 180, 180, 0.22)", 1.2);
  draw((sample) => flat(sample.high), "rgba(180, 180, 180, 0.14)", 1.2);
  draw((sample) => sample.energy, "rgba(111, 195, 255, 0.85)", 2);
  draw((sample) => sample.rms, "#e6e6e6", 2);
}

/** Images par seconde du show, mises à l'échelle sur 60 : la vraie activité du rendu. */
function drawRender(canvas: HTMLCanvasElement, samples: Sample[]): void {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  // Repère des 40 images/s, en dessous desquelles le spectacle peut saccader.
  const floor = h - (40 / 60) * h;
  ctx.strokeStyle = "rgba(148, 148, 148, 0.45)";
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(0, floor);
  ctx.lineTo(w, floor);
  ctx.stroke();
  ctx.setLineDash([]);

  if (samples.length < 2) return;
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  const span = Math.max(last.at - first.at, 1);
  ctx.strokeStyle = "#6fc3ff";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  samples.forEach((sample, index) => {
    const x = ((sample.at - first.at) / span) * w;
    const y = h - Math.min(1, Math.max(0, sample.showFps / 60)) * h;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

class Dashboard {
  private readonly link = new ControlLink();
  private state: ShowState = emptyShowState();
  private readonly limits = new Map<string, Limits>();
  private samples: Sample[] = [];
  private lastSampleAt = 0;
  private controller: AbortController | null = null;
  private analysis: Analysis | null = null;
  private analysisTitle = "";
  private analysisArtist = "";
  private sectionsSource: Analysis | null = null;
  private lastAnalysisRequestAt = 0;
  /**
   * Dernier instant où une analyse a été chargée localement.
   *
   * Sert de garde avant d'effacer un graphe parce que le show n'en porte plus :
   * juste après un envoi, l'état du show peut encore décrire le morceau
   * précédent le temps d'un aller-retour.
   */
  private analysisLoadedAt = 0;
  private readonly chart: TrackChart;
  /** Dernière passe des graphes d'historique. */
  private lastHistoryAt = 0;
  /** Canvas sortis de la fenêtre : inutile de les repeindre. */
  private readonly offscreen = new Set<string>();
  /** Signatures des blocs reconstruits : on ne réécrit que s'ils changent. */
  private lastLogKey = "";
  private lastUpcomingKey = "";
  private lastQueueKey = "";
  /** Profil hard réellement actif ou forcé, pour le bouton rapide du header. */
  private hardActive = false;
  /** Profil concert réellement actif ou forcé, pour son bouton rapide. */
  private dynamicActive = false;
  /** Dernier clic sur « Plein écran » : sert à afficher une consigne utile. */
  private fullscreenAt = 0;
  /** Onglet affiché : lui seul peint ses panneaux, les autres restent à jour. */
  private activeTab: TabId = "scene";

  constructor() {
    // Le tracé a sa propre boucle d'animation : la position lissée qu'il produit
    // sert aussi à faire vivre l'horloge et la barre de progression.
    this.chart = new TrackChart(
      el<HTMLCanvasElement>("track-canvas"),
      el<HTMLElement>("track-plot"),
      el<HTMLElement>("track-tooltip"),
      el<HTMLButtonElement>("track-zoom"),
      (seconds) => this.updateLivePosition(seconds),
    );
    this.link.onMessage((message) => {
      if (message.analysisPayload !== undefined) {
        const payload = message.analysisPayload;
        this.analysis = payload.analysis;
        this.analysisTitle = payload.title;
        this.analysisArtist = payload.artist;
        this.analysisLoadedAt = Date.now();
        this.sectionsSource = null;
        if (!document.hidden) this.render();
        return;
      }
      if (message.state === undefined) return;
      this.state = message.state;
      // Le résumé ne contient pas les courbes : on réclame l'analyse complète
      // dès qu'un morceau est actif et qu'on ne l'a pas encore localement (par
      // exemple après un rechargement du dashboard).
      this.requestAnalysisIfNeeded();
      // Onglet caché : on garde l'état et l'historique à jour, sans repeindre
      // une page que personne ne regarde.
      if (!document.hidden) this.render();
      this.sample();
    });
    this.link.onStatus(() => {
      if (!document.hidden) this.checkLink();
    });
    this.send({ type: "hello" });
    window.setInterval(() => this.send({ type: "hello" }), 2000);
    window.setInterval(() => this.checkLink(), 1000);
    window.setInterval(() => {
      if (!document.hidden) void this.refreshQueue();
    }, 2000);
    this.observeCharts();
    void this.loadLimits();
    this.bindControls();
    this.bindTabs();
    this.checkLink();
    void this.refreshQueue();
    void this.bindRemoteTicket();
    void this.bindDeezerArl();
    void this.bindGroqKey();
  }

  /**
   * Affiche le QR de la télécommande si le serveur trouve une adresse LAN.
   *
   * Le ticket est réservé au loopback : cette page tourne sur la machine du
   * show. Sans réseau local, le panneau reste masqué plutôt que d'afficher un
   * QR inutilisable.
   */
  private async bindRemoteTicket(): Promise<void> {
    const panel = document.getElementById("remote-panel");
    const image = document.getElementById("remote-qr");
    const url = document.getElementById("remote-url");
    if (!(image instanceof HTMLImageElement) || panel === null || url === null) return;
    const ticket = await fetchGuestTicket();
    if (ticket === null || !ticket.available || ticket.url === null) return;
    image.src = guestQrSrc();
    // Le fragment porte le jeton : on ne l'affiche jamais en clair.
    url.textContent = displayRemoteUrl(ticket.url);
    panel.hidden = false;
  }

  /**
   * Saisie guidée du cookie Deezer.
   *
   * Le cookie part au serveur, qui l'écrit dans `secrets.json` (0600) : il
   * n'est jamais réaffiché ici. L'état annonce seulement s'il est enregistré et
   * d'où il vient, et la saisie est neutralisée quand l'environnement prime.
   */
  /**
   * Clé Groq des mots marquants : même contrat que le cookie Deezer.
   *
   * Facultative, stockée dans `secrets.json` en 0600, jamais réaffichée. La
   * saisie est neutralisée quand `GROQ_API_KEY` vient de l'environnement.
   */
  private async bindGroqKey(): Promise<void> {
    const input = el<HTMLInputElement>("groq-key-input");
    const save = el<HTMLButtonElement>("groq-key-save");
    const clear = el<HTMLButtonElement>("groq-key-clear");
    const status = el<HTMLElement>("groq-key-state");
    const tag = el<HTMLElement>("groq-tag");
    // Une seule mutation à la fois : sans ce verrou, un clic sur Effacer pendant
    // l'enregistrement peut partir avec un état serveur encore différent.
    let enCours = false;
    let configuree = false;
    let origine: "env" | "file" | null = null;
    // Le message d'erreur survit au rendu final : sans cela, le `finally`
    // remplacerait « clé refusée » par l'état courant, et l'utilisateur ne
    // saurait pas pourquoi sa saisie n'a pas été prise.
    let erreur: string | null = null;
    // Une erreur de saisie ne doit pas être effacée par le chargement initial
    // des réglages, qui peut répondre après le clic de l'utilisateur.
    let erreurLocale = false;
    // Une mutation gagne sur une lecture en cours : sans ce compteur, un GET
    // initial lent écraserait l'état d'un PUT déjà acquitté.
    let generation = 0;

    // Le rendu des boutons dépend de l'état ET de la mutation en cours : il est
    // recalculé après chaque changement, y compris à la fin d'une requête.
    const appliquer = (): void => {
      setText(tag, configuree ? "IA active" : "heuristiques");
      tag.className = configuree ? "tag is-good" : "tag is-off";
      if (origine === "env") {
        setText(
          status,
          "Clé fournie par la variable d'environnement GROQ_API_KEY : la saisie ici n'a aucun effet.",
        );
        input.disabled = true;
        save.disabled = true;
        clear.disabled = true;
        return;
      }
      setText(
        status,
        erreur ??
          (configuree
            ? "Clé enregistrée : les mots marquants viennent du modèle."
            : "Aucune clé : les mots marquants sont choisis localement."),
      );
      input.disabled = false;
      save.disabled = enCours;
      clear.disabled = enCours || !configuree;
    };

    const show = (configured: boolean, source: "env" | "file" | null): void => {
      configuree = configured;
      origine = source;
      appliquer();
    };

    const refresh = async (): Promise<void> => {
      const vue = generation;
      try {
        const settings = await fetchSettings();
        if (vue !== generation) return;
        const state = settings.secrets?.groqApiKey;
        if (!erreurLocale) erreur = null;
        show(state?.configured === true, state?.source ?? null);
      } catch {
        if (vue !== generation) return;
        erreur = "Réglages indisponibles : le serveur d'analyse ne répond pas.";
        appliquer();
      }
    };

    const failure = (error: unknown): void => {
      erreur = error instanceof Error ? error.message : String(error);
      erreurLocale = true;
      appliquer();
    };

    const submit = async (): Promise<void> => {
      // La touche Entrée passe par ici : elle doit respecter le même verrou que
      // les boutons, sinon deux mutations peuvent se croiser.
      if (enCours) return;
      const value = input.value.trim();
      if (value === "") {
        erreur = "Colle d'abord la clé, ou passe cette étape.";
        erreurLocale = true;
        appliquer();
        input.focus();
        return;
      }
      enCours = true;
      save.disabled = true;
      clear.disabled = true;
      try {
        // La réponse du PUT porte déjà l'état : pas besoin d'un GET, qui peut
        // échouer alors que la clé est bien enregistrée.
        const reponse = await saveGroqKey(value);
        const state = reponse.secrets?.groqApiKey;
        erreur = null;
        erreurLocale = false;
        generation += 1;
        input.value = "";
        show(state?.configured === true, state?.source ?? null);
      } catch (error) {
        failure(error);
      } finally {
        enCours = false;
        appliquer();
      }
    };

    save.addEventListener("click", () => void submit());
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      void submit();
    });
    clear.addEventListener("click", () => {
      if (enCours) return;
      enCours = true;
      save.disabled = true;
      clear.disabled = true;
      void saveGroqKey("")
        .then((reponse) => {
          const state = reponse.secrets?.groqApiKey;
          erreur = null;
          erreurLocale = false;
          generation += 1;
          show(state?.configured === true, state?.source ?? null);
        })
        .catch(failure)
        .finally(() => {
          enCours = false;
          appliquer();
        });
    });
    await refresh();
  }

  private async bindDeezerArl(): Promise<void> {
    const input = el<HTMLInputElement>("deezer-arl-input");
    const save = el<HTMLButtonElement>("deezer-arl-save");
    const clear = el<HTMLButtonElement>("deezer-arl-clear");
    const status = el<HTMLElement>("deezer-arl-state");
    let configuree = false;
    let origine: "env" | "file" | null = null;
    let enCours = false;
    let erreur: string | null = null;

    const appliquer = (): void => {
      if (origine === "env") {
        setText(
          status,
          "Cookie fourni par la variable d'environnement DEEZER_ARL : la saisie ici n'a aucun effet.",
        );
        input.disabled = true;
        save.disabled = true;
        clear.disabled = true;
        return;
      }
      setText(
        status,
        erreur ??
          (configuree
            ? "Cookie enregistré : la recherche Deezer est active."
            : "Aucun cookie enregistré : la recherche Deezer est désactivée, le dépôt de fichier fonctionne."),
      );
      input.disabled = false;
      save.disabled = enCours;
      clear.disabled = enCours || !configuree;
    };

    const show = (configured: boolean, source: "env" | "file" | null): void => {
      configuree = configured;
      origine = source;
      appliquer();
    };

    const refresh = async (): Promise<void> => {
      try {
        const settings = await fetchSettings();
        const state = settings.secrets?.deezerArl;
        erreur = null;
        show(state?.configured === true, state?.source ?? null);
      } catch (error) {
        erreur = error instanceof Error ? error.message : String(error);
        appliquer();
        setText(status, erreur);
      }
    };

    const submit = async (): Promise<void> => {
      if (enCours) return;
      const value = input.value.trim();
      if (value === "") {
        erreur = "Colle d'abord la valeur du cookie arl.";
        appliquer();
        input.focus();
        return;
      }
      enCours = true;
      appliquer();
      try {
        await saveDeezerArl(value);
        input.value = "";
        erreur = null;
        await refresh();
      } catch (error) {
        erreur = error instanceof Error ? error.message : String(error);
      } finally {
        enCours = false;
        appliquer();
      }
    };

    save.addEventListener("click", () => void submit());
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      void submit();
    });
    clear.addEventListener("click", () => {
      if (enCours || !configuree) return;
      enCours = true;
      appliquer();
      void saveDeezerArl("")
        .then(async () => {
          erreur = null;
          await refresh();
        })
        .catch((error: unknown) => {
          erreur = error instanceof Error ? error.message : String(error);
        })
        .finally(() => {
          enCours = false;
          appliquer();
        });
    });
    await refresh();
  }

  /** Repère les graphes hors écran pour ne pas les repeindre pour rien. */
  private observeCharts(): void {
    if (!("IntersectionObserver" in window)) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = entry.target.id;
          if (entry.isIntersecting) this.offscreen.delete(id);
          else this.offscreen.add(id);
        }
      },
      { rootMargin: "200px" },
    );
    for (const id of [
      "rms-canvas",
      "drift-canvas",
      "render-canvas",
      "render-spark",
      "spark-drift",
      "spark-corr",
    ]) {
      const node = document.getElementById(id);
      if (node !== null) observer.observe(node);
    }
  }

  private async refreshQueue(): Promise<void> {
    try {
      const response = await fetch("/api/queue");
      if (!response.ok) return;
      const queue = (await response.json()) as QueueStatus;
      const key = JSON.stringify(queue);
      if (key === this.lastQueueKey) return;
      this.lastQueueKey = key;
      el<HTMLElement>("queue-provider").textContent = queue.provider || "MPRIS seul";
      el<HTMLElement>("queue-method").textContent =
        `Source : ${queue.provider} · ${queue.note || "—"}`;
      // Les titres viennent du lecteur : texte, jamais HTML.
      const list = el<HTMLElement>("queue-preload");
      list.replaceChildren();
      if (queue.preload.length === 0) {
        const item = document.createElement("li");
        item.textContent = "Aucune piste préchargée.";
        list.append(item);
        return;
      }
      for (const entry of queue.preload) {
        const item = document.createElement("li");
        const state = entry.error ? `${entry.state} (${entry.error})` : entry.state;
        item.textContent = `${entry.title} — ${entry.artist} · ${state} · ${entry.method}`;
        list.append(item);
      }
    } catch {
      // Le dashboard reste utilisable si le serveur redémarre.
    }
  }

  private send(command: DashboardCommand): void {
    this.link.send(command);
  }

  private async loadLimits(): Promise<void> {
    try {
      const health = await fetchHealth();
      this.limits.set("health", health.limits);
      el<HTMLElement>("limits-note").textContent =
        `Limites : ${Math.round(health.limits.maxFileBytes / 1048576)} Mo par fichier, ` +
        `${health.limits.maxDurationSec} s par morceau.`;
      el<HTMLElement>("prog-limits").textContent =
        `${Math.round(health.limits.maxFileBytes / 1048576)} Mo · ${health.limits.maxDurationSec} s`;
    } catch {
      el<HTMLElement>("limits-note").textContent = "Limites inconnues (serveur injoignable).";
      el<HTMLElement>("prog-limits").textContent = "serveur injoignable";
    }
  }

  /** Réclame au show l'analyse complète si on ne l'a pas ou qu'elle a changé. */
  private requestAnalysisIfNeeded(): void {
    const remote = this.state.analysis;
    if (remote === null) {
      // Le show ne porte plus de morceau : changement de piste, retour au
      // dépôt ou morceau terminé. Garder le graphe, les paroles et les sections
      // précédents laisserait croire que le dashboard suit encore l'ancien.
      if (Date.now() - this.analysisLoadedAt > 2000) {
        this.analysis = null;
        this.analysisTitle = "";
        this.analysisArtist = "";
        this.sectionsSource = null;
        this.lastUpcomingKey = "";
      }
      return;
    }
    // Un morceau différent de celui qu'on a localement (chargé depuis le show,
    // par MPRIS, ou après un rechargement) : on jette le graphe périmé.
    if (this.analysis !== null) {
      const local = this.analysis;
      const localKey = `${this.analysisTitle}|${local.duration.toFixed(2)}`;
      const remoteKey = `${remote.title}|${remote.durationSec.toFixed(2)}`;
      if (localKey !== remoteKey) {
        this.analysis = null;
        this.analysisTitle = "";
        this.analysisArtist = "";
        this.sectionsSource = null;
      } else {
        // Même morceau : on compare la version d'analyse. Une analyse rapide
        // déjà affichée ne doit jamais écraser une analyse finale, et l'arrivée
        // de l'analyse finale doit remplacer les courbes rapides.
        const localPartial = local.coverage !== undefined;
        const remotePartial = remote.coverage !== null;
        const localSignature = analysisSignature({
          duration: local.duration,
          tempo: local.tempo,
          beats: local.beats.length,
          builds: local.builds.length,
          sections: local.sections.length,
          coverage: local.coverage ?? null,
        });
        const remoteSignature = analysisSignature({
          duration: remote.durationSec,
          tempo: remote.tempo,
          beats: remote.beats,
          builds: remote.builds,
          sections: remote.sections,
          coverage: remote.coverage,
        });
        const stale =
          localPartial === remotePartial ? localSignature !== remoteSignature : !remotePartial;
        if (!stale) return;
        // On garde l'ancienne analyse à l'écran pendant l'aller-retour : elle
        // décrit le même morceau, seule sa précision change.
      }
    }
    const now = Date.now();
    if (now - this.lastAnalysisRequestAt < 3000) return;
    this.lastAnalysisRequestAt = now;
    this.send({ type: "request-analysis" });
  }

  /** Vrai tant que l'écran de show a donné signe de vie récemment. */
  private linkAlive(): boolean {
    return this.state.at > 0 && Date.now() - this.state.at < LINK_TIMEOUT_MS;
  }

  private checkLink(): void {
    const seen = this.state.at > 0;
    const age = seen ? Date.now() - this.state.at : null;
    const alive = this.linkAlive();

    setText(el<HTMLElement>("link-pill"), alive ? "Écran connecté" : "Écran hors ligne");
    setText(
      el<HTMLElement>("sb-link-note"),
      !seen
        ? "aucun signe reçu"
        : alive
          ? "à jour"
          : `dernier signe il y a ${Math.round((age ?? 0) / 1000)} s`,
    );
    const link = el<HTMLElement>("sb-link");
    link.classList.toggle("is-good", alive);
    link.classList.toggle("is-bad", !alive);
    setText(
      el<HTMLElement>("freshness"),
      !seen
        ? "aucun signe reçu"
        : alive
          ? "à jour"
          : `dernier signe il y a ${Math.round((age ?? 0) / 1000)} s`,
    );

    // Une liaison perdue ne doit pas se lire comme un dashboard en panne : on dit
    // explicitement que tout ce qui est affiché est figé, et depuis quand.
    const stale = el<HTMLElement>("alert-stale");
    stale.hidden = !(seen && !alive);
    if (!stale.hidden) {
      setText(
        el<HTMLElement>("stale-text"),
        `L'écran de show ne répond plus depuis ${Math.round((age ?? 0) / 1000)} s : tout ce qui suit est la dernière valeur reçue.`,
      );
    }
    this.refreshAlerts();
    this.renderSystem(alive);
    document.body.classList.toggle("is-show-offline", !alive);
    this.applyOperatorAvailability(alive);
  }

  /**
   * Les commandes opérateur n'agissent que si le show répond : hors ligne,
   * elles sont désactivées au lieu de laisser croire qu'un réglage est passé.
   * Le mode réduit neutralise aussi les contrôles de flashs et de profil.
   */
  private applyOperatorAvailability(alive: boolean): void {
    const state = this.state;
    const reduced = alive && state.settings.reduced;
    const setDisabled = (id: string, disabled: boolean): void => {
      const node = document.getElementById(id) as HTMLButtonElement | HTMLInputElement | HTMLSelectElement | null;
      if (node !== null) node.disabled = disabled;
    };
    for (const id of [
      "hard-toggle",
      "dynamic-toggle",
      "blackout-toggle",
      "intensity",
      "chk-reduced",
      "chk-noflash",
      "hard-mode",
      "transition-mode",
      "evening-seed",
      "latency",
      "latency-wired",
      "latency-bt",
      "latency-calibrate",
      "btn-capture",
      "btn-force-live",
      "btn-debug",
      "btn-cancel",
    ]) {
      setDisabled(id, !alive);
    }
    setDisabled("flashes", !alive || reduced);
    setDisabled("hard-mode", !alive || reduced);
    setDisabled("hard-toggle", !alive || reduced);
    setDisabled("dynamic-toggle", !alive || reduced);
    setDisabled("btn-force-show", !alive || (state.analysis === null && this.analysis === null));

    const flashesField = document.getElementById("flashes-field");
    flashesField?.classList.toggle("is-disabled", reduced);
    const flashes = document.getElementById("flashes") as HTMLInputElement | null;
    if (flashes !== null) {
      flashes.title = reduced
        ? "Mode réduit actif : les flashs sont désactivés."
        : "";
    }
    const reducedNote = document.getElementById("reduced-note");
    if (reducedNote !== null) reducedNote.hidden = !reduced;
    const hardToggle = document.getElementById("hard-toggle");
    if (hardToggle !== null) {
      hardToggle.title = reduced
        ? "Mode réduit actif : le profil Rave est désactivé."
        : this.hardActive
          ? "Mode rave actif, touche H pour couper"
          : "Mode rave inactif, touche H pour forcer";
    }
    const dynamicToggle = document.getElementById("dynamic-toggle");
    if (dynamicToggle !== null) {
      dynamicToggle.title = reduced
        ? "Mode réduit actif : le profil Concert est désactivé."
        : this.dynamicActive
          ? "Mode concert actif, touche C pour couper"
          : "Mode concert inactif, touche C pour forcer";
    }
  }

  /**
   * Les trois constats de la carte « État du système », en français courant :
   * un lecteur, le son du PC, l'écran de show. La phrase globale résume le plus
   * grave, pour qu'une seule ligne suffise à savoir s'il y a quelque chose à
   * corriger.
   */
  /** Boutons des effets manuels DMX : le dashboard est réservé à l'opérateur. */
  private renderDmxPresets(): void {
    const container = document.getElementById("dmx-presets");
    const note = document.getElementById("dmx-presets-note");
    if (container === null) return;
    const alive = this.linkAlive();
    const active = this.state.activeDmxPreset;
    const presets = this.state.dmxPresets;
    const signature = JSON.stringify([
      alive,
      active,
      presets.map((preset) => [preset.id, preset.name, preset.hold]),
    ]);
    if (container.dataset.signature === signature) return;
    container.dataset.signature = signature;
    container.replaceChildren();
    if (note !== null) note.hidden = alive && presets.length > 0;
    for (const preset of presets) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn btn-ghost dmx-preset-btn";
      button.textContent = preset.name;
      const isActive = active === preset.id;
      button.setAttribute("aria-pressed", String(isActive));
      if (isActive) button.classList.add("is-active");
      button.disabled = !alive;
      button.addEventListener("click", () => {
        const current = this.state.activeDmxPreset;
        const next = current === preset.id ? null : preset.id;
        this.send({ type: "dmx-preset", id: next });
        this.state = { ...this.state, activeDmxPreset: next };
        this.render();
      });
      container.append(button);
    }
  }

  private renderSystem(alive: boolean): void {
    const state = this.state;
    const report = systemReport({
      now: Date.now(),
      linkAlive: alive,
      playerSource: state.sync.source,
      playerTitle: state.sync.playerTitle,
      captureOpen: state.capture.open,
      captureRate: state.capture.rate,
      captureLastAt: state.capture.lastAt,
      rms: state.audio.rms,
      showFps: state.render.showFps,
    });
    const paint = (rowId: string, valueId: string, noteId: string, fact: SystemFact): void => {
      const row = el<HTMLElement>(rowId);
      row.classList.toggle("is-good", fact.tone === "good");
      row.classList.toggle("is-warn", fact.tone === "warn");
      row.classList.toggle("is-bad", fact.tone === "bad");
      row.classList.toggle("is-off", fact.tone === "off");
      setText(el<HTMLElement>(valueId), fact.value);
      setText(el<HTMLElement>(noteId), fact.note);
    };
    paint("system-player", "system-player-value", "system-player-note", report.player);
    paint("system-capture", "system-capture-value", "system-capture-note", report.capture);
    paint("system-projector", "system-projector-value", "system-projector-note", report.projector);
    setVerdict(
      el<HTMLElement>("system-tag"),
      report.overall.label,
      report.overall.tone === "off" ? "" : report.overall.tone,
    );

    const title = this.analysisTitle || state.analysis?.title || "";
    setText(
      el<HTMLElement>("quick-show-note"),
      title === "" ? "choisis d'abord un morceau" : `prêt : ${title}`,
    );
    setText(
      el<HTMLElement>("quick-fullscreen-note"),
      Date.now() - this.fullscreenAt < 5000
        ? "demandé · si le navigateur refuse, appuie sur F"
        : alive
          ? "sur l'écran de show connecté"
          : "aucun écran de show connecté",
    );
  }

  private sample(): void {
    const now = Date.now();
    if (now - this.lastSampleAt < SAMPLE_MS) return;
    this.lastSampleAt = now;
    this.samples.push({
      at: now,
      rms: this.state.audio.rms,
      energy: this.state.audio.energy,
      bass: this.state.audio.bass,
      mid: this.state.audio.mid,
      high: this.state.audio.high,
      transient: this.state.audio.transient,
      showMs: this.state.sync.showMs,
      playerMs: this.state.sync.playerMs,
      driftMs: this.state.sync.driftMs,
      correlation: this.state.sync.correlation,
      liveFps: this.state.render.liveFps,
      showFps: this.state.render.showFps,
      liveQuality: this.state.render.liveQuality,
      showQuality: this.state.render.quality,
    });
    // Les échantillons sont triés : on retire par le début, sans recréer le tableau.
    while (this.samples.length > 0 && now - this.samples[0]!.at > HISTORY_MS) this.samples.shift();
  }

  private render(): void {
    const state = this.state;
    const sync = state.sync;
    this.refreshSummary();
    this.renderSystem(this.linkAlive());
    this.renderDmxPresets();

    // ---- bande d'état : cinq faits ; le reste de la page ne fait que détailler
    // Avant le premier signe de l'écran, aucun fait n'est mesuré : afficher les
    // valeurs initiales ferait croire à un show cassé plutôt qu'à une attente.
    const waiting = state.at === 0;
    setText(el<HTMLElement>("kpi-mode"), waiting ? "—" : MODE_LABELS[state.mode]);
    setText(
      el<HTMLElement>("kpi-screen"),
      waiting ? "aucun écran" : `à l'écran : ${SCREEN_LABELS[state.screen]}`,
    );
    el<HTMLElement>("sb-mode").classList.toggle("is-mode-active", state.mode !== "live");

    const trackPositionSec = Math.max(0, sync.showMs / 1000);
    const live = state.mode === "live";
    const driftAbs = Math.abs(sync.driftMs);
    const driftLabel = waiting
      ? "—"
      : live
        ? "suit le direct"
        : driftAbs <= 150
          ? "calé"
          : driftAbs < 1500
            ? "décalé"
            : "désynchronisé";
    setText(el<HTMLElement>("sb-drift-value"), driftLabel);
    setText(
      el<HTMLElement>("sb-drift-note"),
      waiting ? "aucun signe" : live ? "aucun morceau à caler" : `écart de ${signed(sync.driftMs)}`,
    );
    const sbDrift = el<HTMLElement>("sb-drift");
    sbDrift.classList.toggle("is-good", !waiting && !live && driftAbs <= 150);
    sbDrift.classList.toggle("is-warn", !waiting && !live && driftAbs > 150 && driftAbs < 1500);
    sbDrift.classList.toggle("is-bad", !waiting && !live && driftAbs >= 1500);

    const captureStale =
      state.capture.open && state.capture.lastAt > 0 && Date.now() - state.capture.lastAt > CAPTURE_STALE_MS;
    const silence = state.capture.open && !captureStale && state.audio.rms < 0.004;
    /** Rien n'arrive du PC : les jauges et le spectre doivent le montrer. */
    const idle = !state.capture.open || silence;
    setText(
      el<HTMLElement>("sb-capture-value"),
      waiting ? "—" : state.capture.open ? "entendu" : "coupé",
    );
    setText(
      el<HTMLElement>("sb-capture-note"),
      waiting
        ? "aucun signe"
        : state.capture.open
          ? silence
            ? "silence : rien n'arrive du PC"
            : `${state.capture.rate.toFixed(0)} mesures par seconde`
          : "le show n'écoute pas le son du PC",
    );
    el<HTMLElement>("sb-capture").classList.toggle("is-good", state.capture.open && !captureStale && !silence);

    const showFpsBand = state.render.showFps;
    setText(
      el<HTMLElement>("sb-render-value"),
      waiting
        ? "—"
        : showFpsBand >= 40
          ? "fluide"
          : showFpsBand >= 24
            ? "un peu juste"
            : "saccadé",
    );
    setText(
      el<HTMLElement>("sb-render-note"),
      waiting ? "aucun écran" : `${showFpsBand.toFixed(0)} images par seconde`,
    );
    const sbRender = el<HTMLElement>("sb-render");
    sbRender.classList.toggle("is-good", !waiting && showFpsBand >= 40);
    sbRender.classList.toggle("is-warn", !waiting && showFpsBand < 40 && showFpsBand >= 24);
    sbRender.classList.toggle("is-bad", !waiting && showFpsBand < 24);

    // Paroles : mot à mot (cyan), ligne à ligne (orange), ou introuvables (rouge).
    const sbLyrics = el<HTMLElement>("sb-lyrics");
    const lyrics = this.analysis?.lyrics;
    sbLyrics.classList.remove("is-good", "is-warn", "is-bad");
    if (lyrics === undefined) {
      setText(el<HTMLElement>("sb-lyrics-value"), "—");
      setText(el<HTMLElement>("sb-lyrics-note"), "aucune analyse");
    } else if (lyrics.lines.length === 0) {
      setText(el<HTMLElement>("sb-lyrics-value"), "non trouvées");
      setText(el<HTMLElement>("sb-lyrics-note"), "instrumental ou absent de LRCLIB");
      sbLyrics.classList.add("is-bad");
    } else {
      setText(el<HTMLElement>("sb-lyrics-value"), lyrics.wordSynced ? "mot à mot" : "ligne à ligne");
      setText(
        el<HTMLElement>("sb-lyrics-note"),
        `${pluriel(lyrics.lines.length, "ligne", "lignes")} · ${pluriel(lyrics.keywords.length, "mot", "mots")}`,
      );
      sbLyrics.classList.add(lyrics.wordSynced ? "is-good" : "is-warn");
    }

    const stages = ["drop", "analysis", "show", "live"];
    for (const stage of stages) {
      const node = document.getElementById(`stage-${stage}`);
      if (node === null) continue;
      node.classList.remove("is-active", "is-done");
      let active = false;
      if (stage === "drop") active = state.screen === "drop";
      else if (stage === "analysis") active = state.screen === "analysis";
      else if (stage === "show") active = state.screen === "show" && state.mode !== "live" && state.mode !== "paused";
      else if (stage === "live") active = state.mode === "live" || state.mode === "paused";
      node.classList.toggle("is-active", active);
    }

    // audio
    setText(el<HTMLElement>("audio-rate"), state.capture.open ? `${state.capture.rate.toFixed(0)} par seconde` : "son coupé");
    el<HTMLElement>("audio-rate").classList.toggle("is-off", !state.capture.open);
    if (!state.capture.open) {
      setVerdict(
        el<HTMLElement>("audio-verdict"),
        "Capture fermée : le show n'écoute pas le son du PC. Rouvre-la pour que les lumières suivent la musique.",
        "",
      );
    } else if (captureStale) {
      setVerdict(
        el<HTMLElement>("audio-verdict"),
        `Capture ouverte, mais plus rien n'arrive depuis ${Math.round((Date.now() - state.capture.lastAt) / 1000)} s.`,
        "warn",
      );
    } else if (silence) {
      setVerdict(el<HTMLElement>("audio-verdict"), "Capture ouverte, mais silence : rien n'arrive du PC.", "warn");
    } else {
      setVerdict(
        el<HTMLElement>("audio-verdict"),
        "Le son du PC arrive, les lumières peuvent suivre la musique.",
        "good",
      );
    }

    const meter = (id: string, value: number): void => {
      const node = document.getElementById(id);
      if (node === null) return;
      const clipped = Math.min(1, Math.max(0, value));
      node.style.width = `${(clipped * 100).toFixed(0)}%`;
      node.parentElement?.classList.toggle("is-hot", clipped > 0.82);
    };
    meter("meter-rms", state.audio.rms);
    meter("meter-energy", state.audio.energy);
    meter("meter-bass", idle ? 0 : state.audio.bass);
    meter("meter-mid", idle ? 0 : state.audio.mid);
    meter("meter-high", idle ? 0 : state.audio.high);
    meter("meter-transient", state.audio.transient);

    el<HTMLElement>("capture-state").textContent = state.capture.state || (state.capture.open ? "ouverte" : "fermée");
    el<HTMLElement>("capture-source").textContent = state.capture.source || "—";
    el<HTMLElement>("capture-messages").textContent = String(state.capture.messages);
    el<HTMLElement>("capture-last").textContent =
      state.capture.lastAt > 0 ? new Date(state.capture.lastAt).toLocaleTimeString("fr-FR") : "—";
    el<HTMLElement>("prog-capture").textContent = state.capture.open
      ? `${state.capture.state} · ${state.capture.rate.toFixed(1)} messages/s`
      : "fermée";

    // synchronisation
    el<HTMLElement>("sync-source").textContent = sync.source === "" ? "aucune source" : sync.source;
    // En direct, il n'y a pas de position de show à comparer : garder les
    // dernières valeurs synchronisées les ferait passer pour des mesures
    // vivantes, alors qu'elles datent du morceau abandonné.
    el<HTMLElement>("sync-player").textContent = live ? "—" : fmtTime(sync.playerMs / 1000);
    el<HTMLElement>("sync-show").textContent = live ? "—" : fmtTime(sync.showMs / 1000);
    const syncDrift = el<HTMLElement>("sync-drift");
    syncDrift.textContent = live ? "—" : signed(sync.driftMs);
    syncDrift.classList.toggle("is-good", !live && driftAbs <= 150);
    syncDrift.classList.toggle("is-warn", !live && driftAbs > 150 && driftAbs < 1500);
    syncDrift.classList.toggle("is-bad", !live && driftAbs >= 1500);
    el<HTMLElement>("sync-latency").textContent = `${sync.latencyMs} ms`;
    el<HTMLElement>("sync-attempts").textContent = String(sync.attempts);
    el<HTMLElement>("sync-correlation").textContent =
      sync.correlation === null ? "—" : sync.correlation.toFixed(3);
    el<HTMLElement>("sync-audio-offset").textContent =
      sync.audioOffsetMs === null ? "—" : signed(sync.audioOffsetMs);
    el<HTMLElement>("sync-expected").textContent = sync.expectedTitle || "—";
    el<HTMLElement>("sync-read").textContent = sync.playerTitle || "—";

    // Le verdict du show est déjà une phrase (« synchronisé (≤ 150 ms) ») : on la
    // remonte en tête du panneau plutôt que de la noyer en bas d'une liste.
    if (live) {
      setVerdict(el<HTMLElement>("sync-verdict"), "Rien à synchroniser : le show suit le son en direct.", "");
    } else if (state.mode === "show-local") {
      setVerdict(
        el<HTMLElement>("sync-verdict"),
        "Show local : le morceau analysé tourne, mais aucun lecteur n'est suivi.",
        "warn",
      );
    } else if (state.mode === "lost") {
      setVerdict(el<HTMLElement>("sync-verdict"), "Synchronisation perdue : le show ne retrouve plus le lecteur.", "bad");
    } else {
      setVerdict(
        el<HTMLElement>("sync-verdict"),
        sync.match === "" ? "En attente d'un signal du lecteur…" : capitalize(sync.match),
        driftAbs <= 150 ? "good" : driftAbs < 1500 ? "warn" : "bad",
      );
    }

    // réglages
    const reduced = el<HTMLInputElement>("chk-reduced");
    const noflash = el<HTMLInputElement>("chk-noflash");
    const transition = el<HTMLSelectElement>("transition-mode");
    const latency = el<HTMLInputElement>("latency");
    if (document.activeElement !== latency) latency.value = String(sync.latencyMs);
    const intensityInput = el<HTMLInputElement>("intensity");
    if (document.activeElement !== intensityInput) intensityInput.value = String(Math.round(state.settings.intensity * 100));
    const flashesInput = el<HTMLInputElement>("flashes");
    if (document.activeElement !== flashesInput) flashesInput.value = String(Math.round(state.settings.flashes * 100));
    const eveningSeedInput = el<HTMLInputElement>("evening-seed");
    if (document.activeElement !== eveningSeedInput) {
      eveningSeedInput.value =
        state.settings.eveningSeed === null ? "" : String(state.settings.eveningSeed);
    }
    el<HTMLElement>("intensity-value").textContent = `${Math.round(state.settings.intensity * 100)} %`;
    el<HTMLElement>("flashes-value").textContent = `${Math.round(state.settings.flashes * 100)} %`;
    if (document.activeElement !== reduced) reduced.checked = state.settings.reduced;
    if (document.activeElement !== noflash) noflash.checked = state.settings.noflash;
    if (document.activeElement !== transition) transition.value = state.settings.transition;
    const hardMode = el<HTMLSelectElement>("hard-mode");
    if (document.activeElement !== hardMode) hardMode.value = state.settings.hard ?? "auto";
    this.syncHardToggle(state);
    this.syncDynamicToggle(state);
    this.syncBlackout(state);
    this.applyOperatorAvailability(this.linkAlive());

    // canvases
    // Sans signal, tous les relevés audio tombent à plat : un niveau de repos de
    // ⅓ affiché à côté de « silence » se lirait comme un son réel.
    // Le spectre suit les messages (trois barres, rien de coûteux) ; l'historique
    // est peint quatre fois par seconde, et seulement pour les graphes à l'écran.
    drawSpectrum(el<HTMLCanvasElement>("audio-canvas"), state, idle);
    const now = Date.now();
    if (now - this.lastHistoryAt >= HISTORY_RENDER_MS && !document.hidden) {
      this.lastHistoryAt = now;
      this.renderHistory(idle);
    }

    // morceau en cours : titre, artiste, puis la fiche technique en une ligne
    const trackTitle = el<HTMLElement>("track-title");
    const trackArtist = el<HTMLElement>("track-artist");
    const trackStatus = el<HTMLElement>("track-status");
    const trackFacts = el<HTMLElement>("track-facts");
    const sectionCount = el<HTMLElement>("section-count");
    el<HTMLElement>("track-plot").classList.toggle("is-empty", this.analysis === null);
    if (this.analysis !== null) {
      // Une analyse rapide ne couvre qu'une fenêtre du morceau : le dire évite
      // de la lire comme l'analyse définitive en attendant la finale.
      const partial = this.analysis.coverage !== undefined;
      trackTitle.textContent = this.analysisTitle || "Morceau analysé";
      trackArtist.textContent =
        this.analysisArtist !== ""
          ? this.analysisArtist
          : partial
            ? "fenêtre partielle du morceau"
            : "fichier local";
      trackStatus.textContent = partial ? "analyse rapide" : "analyse locale complète";
      trackFacts.textContent = [
        fmtTime(this.analysis.duration),
        `${this.analysis.tempo.toFixed(1)} BPM`,
        pluriel(this.analysis.sections.length, "section", "sections"),
        pluriel(this.analysis.beats.length, "temps fort", "temps forts"),
        pluriel(this.analysis.builds.length, "montée", "montées"),
      ].join(" · ");
      sectionCount.textContent = pluriel(this.analysis.sections.length, "section", "sections");
    } else if (state.analysis !== null) {
      trackTitle.textContent = state.analysis.title || "Morceau chargé";
      trackArtist.textContent = "analyse résumée : les courbes arrivent du show";
      trackStatus.textContent = state.screen === "analysis" ? "analyse en cours" : MODE_LABELS[state.mode];
      trackFacts.textContent = [
        fmtTime(state.analysis.durationSec),
        `${state.analysis.tempo.toFixed(1)} BPM`,
        pluriel(state.analysis.sections, "section", "sections"),
        pluriel(state.analysis.beats, "temps fort", "temps forts"),
        pluriel(state.analysis.builds, "montée", "montées"),
      ].join(" · ");
      sectionCount.textContent = pluriel(state.analysis.sections, "section", "sections");
    } else if (state.mode === "live" && state.sync.playerTitle.trim() !== "") {
      // Le lecteur joue un morceau que le show n'a pas encore analysé : on
      // affiche son titre plutôt que l'ancien morceau ou « aucun morceau ».
      trackTitle.textContent = state.sync.playerTitle;
      trackArtist.textContent = "le show suit le direct · analyse du lecteur en cours";
      trackStatus.textContent = "en attente d'analyse";
      trackFacts.textContent = "—";
      sectionCount.textContent = "—";
    } else {
      trackTitle.textContent = "Aucun morceau chargé";
      trackArtist.textContent = "Dépose un fichier ou cherche par titre, dans « Choisir un morceau »";
      trackStatus.textContent = "en attente";
      trackFacts.textContent = "—";
      sectionCount.textContent = "—";
    }

    el<HTMLElement>("track-lyrics").textContent = lyricsSummary(this.analysis);

    const trackTimings = el<HTMLElement>("track-timings");
    if (state.timings === null) {
      trackTimings.textContent = "Chronologie : —";
    } else {
      const t = state.timings;
      const stage = (label: string, value: number | null): string =>
        `${label} ${value === null ? "—" : `+${Math.round(value)} ms`}`;
      const parts = [
        "détecté",
        stage("trouvé", t.foundMs),
        stage("téléchargé", t.downloadedMs),
        stage("partiel", t.partialMs),
        stage("analysé", t.analyzedMs),
        stage("calé", t.syncedMs),
        stage("premier frame", t.firstFrameMs),
      ];
      if (t.planMs !== null) parts.push(`plan ${Math.round(t.planMs)} ms`);
      if (t.analysisCache) parts.push("analyse en cache");
      else if (t.audioCache) parts.push("audio en cache");
      trackTimings.textContent = `Chronologie : ${parts.join(" → ")}`;
    }

    const trackPhases = el<HTMLElement>("track-phases");
    if (state.timings?.phases == null) {
      trackPhases.textContent = "Phases d’analyse : —";
    } else {
      const labels: Record<string, string> = {
        processStartImportsSec: "processus/imports",
        workerWarmupSec: "préchauffage worker",
        decodeSec: "décodage",
        resampleSec: "rééchantillonnage",
        onsetSec: "onset",
        beatTrackSec: "beat_track",
        onsetsSec: "onsets",
        stftSec: "stft",
        featuresSec: "bandes/rms",
        mfccChromaSec: "mfcc/chroma",
        curvesSec: "courbes",
        buildsSec: "montées",
        serializationMs: "sérialisation",
      };
      const entries = Object.entries(state.timings.phases)
        .filter(([, value]) => Number.isFinite(value))
        .map(([key, value]) => {
          const label = labels[key] ?? key;
          const text =
            key === "processStartImportsSec" || key.endsWith("Ms")
              ? `${Math.round(value)} ms`
              : `${(value * 1000).toFixed(0)} ms`;
          return `${label} ${text}`;
        });
      trackPhases.textContent = `Phases d’analyse : ${entries.join(" · ")}`;
    }

    // tableau des sections (reconstruit seulement quand l'analyse change)
    const sectionHost = el<HTMLElement>("track-sections");
    if (this.analysis !== this.sectionsSource) {
      this.sectionsSource = this.analysis;
      if (this.analysis === null) {
        sectionHost.innerHTML = "";
      } else {
        const head =
          `<div class="section-row is-head"><span>Rôle</span><span>Plage</span><span>Durée</span><span>Énergie moyenne</span><span>Groupe</span></div>`;
        const analysis = this.analysis;
        const rows = analysis.sections
          .map((section) => {
            const kind = section.kind ?? section.label;
            const occurrence = section.occurrence ? ` (n°${section.occurrence})` : "";
            const length = Math.max(0, section.end - section.start);
            const energy = Math.min(1, Math.max(0, section.energy));
            const group = section.group ? `groupe ${section.group}` : "—";
            return (
              `<div class="section-row">` +
              `<span class="sec-kind">${kind}${occurrence}</span>` +
              `<span class="sec-range">${fmtTime(section.start)} → ${fmtTime(section.end)}</span>` +
              `<span class="sec-len">${length.toFixed(1)} s</span>` +
              `<span class="energy-cell" title="énergie moyenne ${energy.toFixed(2)}"><i style="width:${(energy * 100).toFixed(0)}%"></i><b>${energy.toFixed(2)}</b></span>` +
              `<span class="sec-group">${group}</span>` +
              `</div>`
            );
          })
          .join("");
        sectionHost.innerHTML = head + rows;
        // Le tableau et le tracé parlent du même morceau : survoler une ligne
        // montre où se joue le passage, cliquer le cadre.
        const rowNodes = Array.from(sectionHost.querySelectorAll<HTMLElement>(".section-row:not(.is-head)"));
        rowNodes.forEach((row, index) => {
          const section = analysis.sections[index];
          if (section === undefined) return;
          const range = { start: section.start, end: section.end };
          row.addEventListener("pointerenter", () => this.chart.setHighlight(range));
          row.addEventListener("pointerleave", () => this.chart.setHighlight(null));
          row.addEventListener("click", () => {
            this.chart.focusRange(range.start, range.end);
            // Le tracé est au-dessus du tableau : on le ramène à l'écran pour
            // que le cadrage se voie.
            el<HTMLElement>("track-plot").scrollIntoView({ behavior: "smooth", block: "center" });
          });
        });
      }
    }
    if (this.analysis !== null) {
      const currentIndex = this.analysis.sections.findIndex(
        (entry) => trackPositionSec >= entry.start && trackPositionSec < entry.end,
      );
      Array.from(sectionHost.querySelectorAll(".section-row:not(.is-head)")).forEach((child, index) => {
        child.classList.toggle("is-current", index === currentIndex);
      });
    }

    this.chart.setFrame({
      analysis: this.analysis,
      showMs: state.sync.showMs,
      at: state.at,
      playing: state.mode !== "paused" && state.mode !== "lost" && state.analysis !== null,
      driftMs: state.sync.driftMs,
    });

    // lecture en cours dans le morceau : tout de suite une valeur juste, puis
    // la boucle du tracé prend le relais image par image pendant la lecture.
    this.updateLivePosition(trackPositionSec);
    if (this.analysis !== null) {
      // prochains événements
      const events: string[] = [];
      for (const build of this.analysis.builds.filter((entry) => entry.end >= trackPositionSec).slice(0, 2)) {
        events.push(
          `<span class="upcoming-item is-build">Montée dans ${fmtTime(Math.max(0, build.start - trackPositionSec))} → impact dans ${fmtTime(Math.max(0, build.end - trackPositionSec))} · force ${(build.strength * 100).toFixed(0)} %</span>`,
        );
      }
      for (const future of this.analysis.sections.filter((entry) => entry.start > trackPositionSec).slice(0, 2)) {
        events.push(
          `<span class="upcoming-item">${future.kind ?? future.label} dans ${fmtTime(future.start - trackPositionSec)} · énergie ${(future.energy * 100).toFixed(0)} %</span>`,
        );
      }
      const key = events.length > 0 ? events.join("|") : "fin";
      if (key !== this.lastUpcomingKey) {
        this.lastUpcomingKey = key;
        el<HTMLElement>("upcoming").innerHTML =
          events.length > 0 ? events.join("") : `<span class="upcoming-item is-muted">Fin du morceau proche</span>`;
      }
    } else if (this.lastUpcomingKey !== "vide") {
      this.lastUpcomingKey = "vide";
      el<HTMLElement>("upcoming").replaceChildren();
    }

    // état du programme
    el<HTMLElement>("prog-screen").textContent = SCREEN_LABELS[state.screen];
    el<HTMLElement>("prog-mode").textContent = MODE_LABELS[state.mode];
    el<HTMLElement>("prog-controlled").textContent = state.controlled ? "oui, l'écran de show obéit ici" : "non";
    el<HTMLElement>("prog-capture").textContent = state.capture.open
      ? `${state.capture.state} · ${state.capture.rate.toFixed(1)} messages/s`
      : "fermée";
    el<HTMLElement>("prog-debug").textContent = state.debugOverlay ? "actif" : "inactif";
    if (!this.limits.has("health")) el<HTMLElement>("prog-limits").textContent = "—";

    // Ce qui demande une action : erreur, repli discret, liaison perdue.
    setText(el<HTMLElement>("prog-error"), state.error ? `${state.error.title} : ${state.error.message}` : "—");
    el<HTMLElement>("alert-error").hidden = state.error === null;
    setText(el<HTMLElement>("notice-text"), state.notice === null ? "—" : state.notice.text);
    el<HTMLElement>("alert-notice").hidden = state.notice === null;
    if (state.resolve === null) {
      setText(el<HTMLElement>("resolve-text"), "—");
    } else {
      const name = state.resolve.artist === ""
        ? state.resolve.title
        : `${state.resolve.title} — ${state.resolve.artist}`;
      setText(el<HTMLElement>("resolve-text"), `« ${name} » — non trouvé : ${state.resolve.detail}`);
    }
    el<HTMLElement>("alert-resolve").hidden = state.resolve === null;
    this.refreshAlerts();

    // rendu visuel
    el<HTMLElement>("render-live-fps").textContent = state.render.liveFps.toFixed(1);
    el<HTMLElement>("render-show-fps").textContent = state.render.showFps.toFixed(1);
    el<HTMLElement>("render-live-q").textContent = state.render.liveQuality.toFixed(2);
    el<HTMLElement>("render-show-q").textContent = state.render.quality.toFixed(2);
    el<HTMLElement>("render-live-frame").textContent = String(state.render.liveFrame);
    el<HTMLElement>("render-show-frame").textContent = String(state.render.frame);
    const showFps = state.render.showFps;
    const renderVerdict = el<HTMLElement>("render-verdict");
    setVerdict(
      renderVerdict,
      showFps >= 40 ? "fluide" : showFps >= 24 ? "un peu juste" : "saccadé",
      showFps >= 40 ? "good" : showFps >= 24 ? "warn" : "bad",
    );

    // journal
    const log = el<HTMLElement>("log");
    const lines = state.log.length > LOG_LIMIT ? state.log.slice(-LOG_LIMIT) : state.log;
    const logText = lines.length === 0 ? "Rien à signaler." : lines.join("\n");
    // Comparer avant d'écrire : un textContent de journal réécrit douze fois par
    // seconde force un nouveau calcul de mise en page du bloc.
    if (logText !== this.lastLogKey) {
      this.lastLogKey = logText;
      log.textContent = logText;
    }
    setText(
      el<HTMLElement>("log-count"),
      state.log.length === 0
        ? "vide"
        : state.log.length > LOG_LIMIT
          ? `${state.log.length} lignes · ${LOG_LIMIT} affichées`
          : `${state.log.length} lignes`,
    );

    el<HTMLButtonElement>("btn-capture").textContent = state.capture.open
      ? "Couper la capture"
      : "Écouter le son du PC";
  }

  /** La phrase sous le titre : le constat que l'écran existe pour donner. */
  private refreshSummary(): void {
    const state = this.state;
    const age = state.at > 0 ? Date.now() - state.at : null;
    let text: string;
    if (state.error !== null) {
      text = `Erreur : ${state.error.title}. ${state.error.message}`;
    } else if (age === null) {
      text = "En attente du premier signe de l'écran de show…";
    } else if (age >= LINK_TIMEOUT_MS) {
      text = `L'écran de show ne répond plus depuis ${Math.round(age / 1000)} s : les valeurs affichées sont les dernières reçues.`;
    } else if (state.mode === "live") {
      text = state.capture.open
        ? `Le show suit le son du PC en direct · capture à ${state.capture.rate.toFixed(1)} messages par seconde.`
        : "Le show suit le son du PC, mais la capture audio est fermée.";
    } else if (this.analysis !== null) {
      const drift = Math.abs(state.sync.driftMs);
      const verdict = drift <= 150 ? "calé" : drift < 1500 ? "décalé" : "désynchronisé";
      const place = sectionAt(this.analysis, Math.max(0, state.sync.showMs / 1000));
      const name = this.analysisTitle || "morceau analysé";
      text = `Le show est ${verdict} (${signed(state.sync.driftMs)} d'écart), ${place} en cours sur « ${name} ».`;
    } else if (state.analysis !== null) {
      text = `« ${state.analysis.title} » est chargé : les courbes arrivent du show.`;
    } else {
      text = "Aucun morceau chargé : dépose un fichier ou cherche un titre pour lancer le show.";
    }
    setText(el<HTMLElement>("title-summary"), text);
  }

  /** La zone d'alertes ne s'affiche que s'il y a quelque chose à dire. */
  private refreshAlerts(): void {
    const alerts = el<HTMLElement>("alerts");
    const any = Array.from(alerts.children).some((child) => !(child as HTMLElement).hidden);
    alerts.hidden = !any;
  }

  /**
   * Position lue dans le morceau : horloge, pourcentage, section, énergie et
   * pulsation. Appelée depuis `render()` et, pendant la lecture, à chaque image
   * du tracé — c'est ce qui fait couler l'horloge au lieu de la faire sauter.
   */
  private updateLivePosition(seconds: number): void {
    if (this.analysis === null) {
      setText(el<HTMLElement>("now-time"), "Position —");
      setText(el<HTMLElement>("now-percent"), "—");
      setText(el<HTMLElement>("now-section"), "Aucune analyse");
      setText(el<HTMLElement>("now-energy"), "—");
      setText(el<HTMLElement>("now-build"), "—");
      el<HTMLElement>("now-build").classList.remove("is-good", "is-idle");
      el<HTMLElement>("track-progress-fill").style.width = "0%";
      el<HTMLElement>("track-progress-fill").parentElement?.setAttribute("aria-valuenow", "0");
      const beat = el<HTMLElement>("beat-pulse");
      beat.style.opacity = "0.3";
      beat.style.transform = "scale(0.8)";
      return;
    }

    const duration = Math.max(this.analysis.duration, 0.001);
    // Une position au-delà de la fin (le lecteur a dépassé le morceau) ne doit
    // pas afficher 290 % : on borne à ce qui existe.
    const position = Math.min(Math.max(0, seconds), duration);
    const percent = Math.min(100, (position / duration) * 100);
    const section = this.analysis.sections.find((entry) => position >= entry.start && position < entry.end) ?? null;
    const energyNow = sampleCurve(this.analysis.energy, position);
    const nextBuild = this.analysis.builds.find((entry) => entry.end >= position) ?? null;
    const kindLabel = section
      ? `${section.kind ?? section.label}${section.occurrence ? ` n°${section.occurrence}` : ""}`
      : "—";
    setText(el<HTMLElement>("now-time"), `${fmtTime(position)} / ${fmtTime(duration)}`);
    setText(el<HTMLElement>("now-percent"), `${percent.toFixed(1)} %`);
    setText(el<HTMLElement>("now-section"), kindLabel);
    setText(el<HTMLElement>("now-lyrics"), currentLyricLabel(this.analysis, position));
    setText(el<HTMLElement>("now-energy"), `${energyNow.toFixed(2)} / 1`);
    setText(
      el<HTMLElement>("now-build"),
      nextBuild
        ? `dans ${fmtTime(Math.max(0, nextBuild.start - position))} · force ${(nextBuild.strength * 100).toFixed(0)} %`
        : "aucune montée restante",
    );
    // Vert seulement s'il reste vraiment une montée à venir.
    const build = el<HTMLElement>("now-build");
    build.classList.toggle("is-good", nextBuild !== null);
    build.classList.toggle("is-idle", nextBuild === null);
    el<HTMLElement>("track-progress-fill").style.width = `${percent}%`;
    el<HTMLElement>("track-progress-fill").parentElement?.setAttribute("aria-valuenow", percent.toFixed(0));

    const beatPeriod = this.analysis.beatPeriod > 0.05 ? this.analysis.beatPeriod : 0.5;
    const pulse = 1 - ((position % beatPeriod) / beatPeriod);
    const beat = el<HTMLElement>("beat-pulse");
    beat.style.opacity = String(0.35 + pulse * 0.65);
    beat.style.transform = `scale(${0.8 + pulse * 0.6})`;
  }

  /**
   * Historique sur 60 s. Huit courbes de 240 points coûtent cher : on ne les
   * peint que quatre fois par seconde, et seulement si le graphe est dans la
   * fenêtre (ou à moins de 200 px d'elle).
   */
  private renderHistory(idle: boolean): void {
    const canDraw = (id: string): boolean => !this.offscreen.has(id);
    if (canDraw("rms-canvas")) drawHistory(el<HTMLCanvasElement>("rms-canvas"), this.samples, idle);
    if (canDraw("drift-canvas")) {
      drawSeries(el<HTMLCanvasElement>("drift-canvas"), this.samples, (sample) => sample.driftMs, "#b4b4b4", {
        min: -1500,
        max: 1500,
        zero: true,
        tolerance: 150,
      });
    }
    if (canDraw("spark-drift")) {
      drawSeries(el<HTMLCanvasElement>("spark-drift"), this.samples, (sample) => Math.abs(sample.driftMs) / 1500, "#8a8a8a", { max: 1 });
    }
    if (canDraw("spark-corr")) {
      drawSeries(el<HTMLCanvasElement>("spark-corr"), this.samples, (sample) => sample.correlation ?? 0.5, "#8a8a8a", { max: 1 });
    }
    if (canDraw("render-canvas")) drawRender(el<HTMLCanvasElement>("render-canvas"), this.samples);
    if (canDraw("render-spark")) {
      drawSeries(el<HTMLCanvasElement>("render-spark"), this.samples, (sample) => sample.showQuality, "#b4b4b4", { max: 1 });
    }
  }

  /** Reflète l'état réel du profil dans le bouton rapide du header. */
  private syncHardToggle(state: ShowState): void {
    this.hardActive =
      !state.settings.reduced && (state.profile === "hard" || state.settings.hard === "on");
    this.paintHardToggle();
  }
  private paintHardToggle(): void {
    const button = el<HTMLButtonElement>("hard-toggle");
    button.classList.toggle("is-on", this.hardActive);
    button.setAttribute("aria-pressed", String(this.hardActive));
    el<HTMLElement>("hard-toggle-label").textContent = this.hardActive ? "Rave actif" : "Rave";
    button.title = this.hardActive
      ? "Mode rave actif, touche H pour couper"
      : "Mode rave inactif, touche H pour forcer";
  }

  /**
   * Bascule rapide rave. L'état affiché ne change qu'à la confirmation du show
   * via ShowState : un clic hors ligne ou refusé ne fait pas mentir le bouton.
   */
  private toggleHard(): void {
    if (!this.linkAlive() || this.state.settings.reduced) return;
    this.send({ type: "set-settings", patch: { hard: this.hardActive ? "off" : "on" } });
  }

  /** Reflète l'état réel du profil concert dans son bouton du header. */
  private syncDynamicToggle(state: ShowState): void {
    this.dynamicActive =
      !state.settings.reduced && (state.profile === "dynamic" || state.settings.hard === "dynamic");
    this.paintDynamicToggle();
  }

  private paintDynamicToggle(): void {
    const button = el<HTMLButtonElement>("dynamic-toggle");
    button.classList.toggle("is-on", this.dynamicActive);
    button.setAttribute("aria-pressed", String(this.dynamicActive));
    el<HTMLElement>("dynamic-toggle-label").textContent = this.dynamicActive
      ? "Concert actif"
      : "Concert";
    button.title = this.dynamicActive
      ? "Mode concert actif, touche C pour couper"
      : "Mode concert inactif, touche C pour forcer";
  }

  /** Bascule rapide concert. Rave et concert sont exclusifs. */
  private toggleDynamic(): void {
    if (!this.linkAlive() || this.state.settings.reduced) return;
    this.send({
      type: "set-settings",
      patch: { hard: this.dynamicActive ? "off" : "dynamic" },
    });
  }

  /** Reflète le blackout confirmé par le show dans le bouton du header. */
  private syncBlackout(state: ShowState): void {
    const on = state.settings.blackout;
    const button = el<HTMLButtonElement>("blackout-toggle");
    button.classList.toggle("is-on", on);
    button.setAttribute("aria-pressed", String(on));
    el<HTMLElement>("blackout-toggle-label").textContent = on ? "Blackout actif" : "Blackout";
    button.title = on
      ? "Blackout actif, touche B pour rétablir la lumière"
      : "Blackout inactif, touche B pour couper la lumière";
    button.setAttribute("aria-label", on ? "Blackout actif, rétablir la lumière" : "Activer le blackout");
  }

  private toggleBlackout(): void {
    if (!this.linkAlive()) return;
    this.send({ type: "set-settings", patch: { blackout: !this.state.settings.blackout } });
  }

  /**
   * Barre d'onglets : une seule famille d'informations à l'écran.
   *
   * Le fragment d'URL porte l'onglet (`#track`, `#audio`…) : un rechargement
   * retrouve la même vue et un lien peut viser directement un panneau.
   */
  private bindTabs(): void {
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(".tab[data-tab]"));
    for (const button of buttons) {
      button.addEventListener("click", () => this.showTab(button.dataset.tab as TabId));
      button.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        const index = buttons.indexOf(button);
        const step = event.key === "ArrowRight" ? 1 : -1;
        const next = buttons[(index + step + buttons.length) % buttons.length];
        if (next === undefined) return;
        next.focus();
        this.showTab(next.dataset.tab as TabId);
      });
    }
    window.addEventListener("hashchange", () => this.applyHash());
    this.applyHash();
  }

  /** Ouvre la cible si c'est un bloc replié et tous ses parents repliés. */
  private openAncestors(target: HTMLElement): void {
    let node: HTMLElement | null = target;
    while (node !== null) {
      if (node instanceof HTMLDetailsElement) node.open = true;
      node = node.parentElement;
    }
  }

  /** Ouvre l'onglet du fragment et, si c'est un panneau, l'amène à l'écran. */
  private applyHash(): void {
    const { tab, target } = hashTarget();
    this.showTab(tab, false);
    if (target === null) return;
    this.openAncestors(target);
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.classList.remove("sb-flash");
    void target.offsetWidth;
    target.classList.add("sb-flash");
    window.setTimeout(() => target.classList.remove("sb-flash"), 1300);
  }

  /** Affiche un onglet, masque les autres et repeint la vue qui arrive. */
  private showTab(id: TabId, updateHash = true): void {
    this.activeTab = TAB_IDS.includes(id) ? id : "scene";
    for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>(".tab[data-tab]"))) {
      const active = button.dataset.tab === this.activeTab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
    }
    for (const panel of Array.from(document.querySelectorAll<HTMLElement>(".tab-panel"))) {
      panel.hidden = panel.id !== `tab-${this.activeTab}`;
    }
    if (updateHash && window.location.hash !== `#${this.activeTab}`) {
      window.history.replaceState(null, "", `#${this.activeTab}`);
    }
    // Les canvas cachés étaient sortis de l'observateur : on les repeint dès
    // l'affichage au lieu d'attendre le prochain message du show.
    this.offscreen.clear();
    this.lastHistoryAt = 0;
    this.render();
  }

  private bindControls(): void {
    // La bande d'état sert de sommaire : cliquer un fait mène au panneau qui le
    // détaille, et le fait clignoter une fois pour qu'on voie où on a atterri.
    for (const node of Array.from(document.querySelectorAll<HTMLButtonElement>(".stat[data-jump]"))) {
      node.addEventListener("click", () => {
        const target = document.getElementById(node.dataset.jump ?? "");
        if (target === null) return;
        // Le panneau visé peut vivre dans un autre onglet : on l'ouvre d'abord,
        // sinon le défilement n'aurait rien à montrer.
        const panel = target.closest<HTMLElement>(".tab-panel");
        if (panel !== null) this.showTab((panel.id.replace("tab-", "") || "scene") as TabId);
        // Le panneau visé peut aussi vivre dans un bloc replié, ou être un bloc.
        this.openAncestors(target);
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.classList.remove("sb-flash");
        void target.offsetWidth;
        target.classList.add("sb-flash");
        window.setTimeout(() => target.classList.remove("sb-flash"), 1300);
      });
    }

    const intensity = el<HTMLInputElement>("intensity");
    const flashes = el<HTMLInputElement>("flashes");
    const reduced = el<HTMLInputElement>("chk-reduced");
    const noflash = el<HTMLInputElement>("chk-noflash");
    const transition = el<HTMLSelectElement>("transition-mode");
    const hardMode = el<HTMLSelectElement>("hard-mode");
    const eveningSeed = el<HTMLInputElement>("evening-seed");
    const latency = el<HTMLInputElement>("latency");

    el<HTMLButtonElement>("hard-toggle").addEventListener("click", () => this.toggleHard());
    el<HTMLButtonElement>("dynamic-toggle").addEventListener("click", () => this.toggleDynamic());
    el<HTMLButtonElement>("blackout-toggle").addEventListener("click", () => this.toggleBlackout());

    // Le geste courant de l'écran : choisir un morceau. Le bouton ouvre
    // directement le sélecteur de fichier ; le panneau juste en dessous garde
    // le dépôt et la recherche par titre pour ceux qui préfèrent.
    el<HTMLButtonElement>("btn-source-jump").addEventListener("click", () => {
      el<HTMLInputElement>("file-input").click();
    });

    // Lancer le show : avec un morceau prêt, on force le show local ; sinon on
    // conduit au choix du morceau plutôt que d'échouer sans rien dire.
    el<HTMLButtonElement>("btn-launch-show").addEventListener("click", () => {
      if (this.analysis !== null || this.state.analysis !== null) {
        this.send({ type: "force-show" });
        return;
      }
      this.showTab("scene");
      el<HTMLElement>("panel-source").scrollIntoView({ behavior: "smooth", block: "center" });
      window.setTimeout(() => el<HTMLElement>("btn-pick").focus({ preventScroll: true }), 320);
    });

    // Plein écran : la commande part vers l'écran de show. Sans écran connecté,
    // on ouvre la page du show, qui accepte ensuite F comme avant.
    el<HTMLButtonElement>("btn-fullscreen").addEventListener("click", () => {
      this.fullscreenAt = Date.now();
      if (this.linkAlive()) {
        this.send({ type: "fullscreen" });
        this.renderSystem(true);
        return;
      }
      window.open("/", "night-light-show");
      this.renderSystem(false);
    });

    window.addEventListener("keydown", (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      const target = event.target;
      // On ne vole jamais une frappe dans un champ de texte ni dans un menu.
      // Les curseurs, cases et boutons laissent passer H, C et B.
      const textField =
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLInputElement &&
          !["checkbox", "radio", "range", "button", "submit"].includes(target.type)) ||
        (target instanceof HTMLElement && target.isContentEditable);
      if (textField) return;
      if (key === "h") {
        event.preventDefault();
        this.toggleHard();
      }
      if (key === "c") {
        event.preventDefault();
        this.toggleDynamic();
      }
      if (key === "b") {
        event.preventDefault();
        this.toggleBlackout();
      }
    });

    hardMode.addEventListener("change", () => {
      this.send({ type: "set-settings", patch: { hard: hardMode.value as HardMode } });
      hardMode.blur();
    });

    eveningSeed.addEventListener("change", () => {
      const raw = eveningSeed.value.trim();
      if (raw === "") {
        this.send({ type: "set-settings", patch: { eveningSeed: null } });
        return;
      }
      const value = normalizeEveningSeed(Number(raw));
      if (value !== undefined) {
        this.send({ type: "set-settings", patch: { eveningSeed: value } });
      }
    });

    transition.addEventListener("change", () => {
      this.send({
        type: "set-settings",
        patch: { transition: transition.value === "black" ? "black" : "crossfade" },
      });
    });

    intensity.addEventListener("change", () => {
      const value = Number(intensity.value);
      if (Number.isFinite(value)) {
        this.send({ type: "set-settings", patch: { intensity: value / 100 } });
      }
    });
    flashes.addEventListener("change", () => {
      const value = Number(flashes.value);
      if (Number.isFinite(value)) {
        this.send({ type: "set-settings", patch: { flashes: value / 100 } });
      }
    });
    reduced.addEventListener("change", () => {
      this.send({ type: "set-settings", patch: { reduced: reduced.checked } });
    });
    noflash.addEventListener("change", () => {
      this.send({ type: "set-settings", patch: { noflash: noflash.checked } });
    });
    latency.addEventListener("change", () => {
      const value = Number(latency.value);
      if (Number.isFinite(value)) {
        this.send({ type: "set-latency", ms: Math.max(-500, Math.min(1000, value)) });
      }
    });
    el<HTMLButtonElement>("latency-wired").addEventListener("click", () => {
      latency.value = "0";
      this.send({ type: "set-latency", ms: 0 });
    });
    el<HTMLButtonElement>("latency-bt").addEventListener("click", () => {
      latency.value = "200";
      this.send({ type: "set-latency", ms: 200 });
    });
    el<HTMLButtonElement>("latency-calibrate").addEventListener("click", () => {
      this.send({ type: "set-latency", ms: Number(latency.value) || 0 });
    });

    el<HTMLButtonElement>("btn-capture").addEventListener("click", () => {
      this.send({ type: "capture", on: !this.state.capture.open });
    });
    el<HTMLButtonElement>("btn-force-live").addEventListener("click", () => {
      this.send({ type: "force-live" });
    });
    el<HTMLButtonElement>("btn-force-show").addEventListener("click", () => {
      this.send({ type: "force-show" });
    });
    el<HTMLButtonElement>("btn-debug").addEventListener("click", () => {
      this.send({ type: "debug-overlay", on: !this.state.debugOverlay });
    });
    el<HTMLButtonElement>("btn-cancel").addEventListener("click", () => {
      this.send({ type: "cancel-analysis" });
    });
    el<HTMLButtonElement>("track-zoom").addEventListener("click", () => this.chart.resetZoom());
    el<HTMLButtonElement>("btn-restart-onboarding").addEventListener("click", () => {
      this.restartOnboarding();
    });

    this.bindSource();
    installLibrary({
      play: (track) => this.startLibraryTrack(track),
    });
  }

  /** Rouvre l'assistant sans modifier les réglages déjà enregistrés. */
  private restartOnboarding(): void {
    // Aucun PATCH ici : si l'utilisateur abandonne l'assistant, l'installation
    // reste configurée. Le réglage n'est réécrit qu'à la fin du parcours.
    window.location.href = "/bienvenue";
  }

  private bindSource(): void {
    const zone = el<HTMLElement>("dropzone");
    const input = el<HTMLInputElement>("file-input");
    zone.addEventListener("click", () => input.click());
    zone.addEventListener("dragover", (event) => {
      event.preventDefault();
      zone.classList.add("is-dragover");
    });
    zone.addEventListener("dragleave", () => zone.classList.remove("is-dragover"));
    zone.addEventListener("drop", (event) => {
      event.preventDefault();
      zone.classList.remove("is-dragover");
      const file = event.dataTransfer?.files?.[0];
      if (file !== undefined) void this.analyzeFile(file);
    });
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (file !== undefined) void this.analyzeFile(file);
    });

    const resolveTitle = el<HTMLInputElement>("resolve-title");
    const resolveArtist = el<HTMLInputElement>("resolve-artist");
    const resolveStatus = el<HTMLElement>("resolve-status");
    const clearResolveError = (): void => {
      resolveTitle.removeAttribute("aria-invalid");
      resolveArtist.removeAttribute("aria-invalid");
      resolveStatus.hidden = true;
      resolveStatus.textContent = "";
    };
    resolveTitle.addEventListener("input", clearResolveError);
    resolveArtist.addEventListener("input", clearResolveError);
    el<HTMLFormElement>("resolve-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const title = resolveTitle.value.trim();
      const artist = resolveArtist.value.trim();
      if (title === "" || artist === "") {
        resolveStatus.textContent = "Le titre et l'artiste sont requis.";
        resolveStatus.hidden = false;
        resolveTitle.setAttribute("aria-invalid", String(title === ""));
        resolveArtist.setAttribute("aria-invalid", String(artist === ""));
        (title === "" ? resolveTitle : resolveArtist).focus();
        return;
      }
      clearResolveError();
      void this.resolve(title, artist);
    });
  }

  private setProgress(phase: string, ratio: number, detail?: string): void {
    const box = el<HTMLElement>("analyze-progress");
    box.hidden = false;
    const percent = Math.round(Math.min(1, Math.max(0, ratio)) * 100);
    el<HTMLElement>("analyze-fill").style.width = `${percent}%`;
    el<HTMLElement>("analyze-phase").textContent = detail === undefined ? phase : `${phase} — ${detail}`;
    el<HTMLElement>("analyze-percent").textContent = `${percent} %`;
  }

  private hideProgress(): void {
    el<HTMLElement>("analyze-progress").hidden = true;
  }

  private async analyzeFile(file: File): Promise<void> {
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    const title = file.name.replace(/\.[^.]+$/, "");
    this.setProgress("Envoi", 0);
    try {
      const { jobId, analysis } = await uploadAndAnalyze(file, {
        signal: controller.signal,
        onUploadProgress: (ratio) => this.setProgress("Envoi", ratio * 0.25, `${Math.round(ratio * 100)} % envoyé`),
        onPhase: ({ progress, phase, detail }) =>
          this.setProgress(phase, 0.25 + progress * 0.75, detail),
        onPartial: (partial, timings, partialJobId) => {
          if (partialJobId === undefined) return;
          this.setProgress("Analyse rapide", 0.75, "Le show démarre sur l'analyse rapide");
          this.send({
            type: "analysis-ready",
            jobId: partialJobId,
            title,
            artist: "",
            analysis: partial,
            timings,
            partial: true,
          });
        },
      });
      this.analysis = analysis;
      this.analysisTitle = title;
      this.analysisArtist = "";
      this.analysisLoadedAt = Date.now();
      this.send({ type: "analysis-ready", jobId, title, artist: "", analysis });
      this.setProgress("Terminé", 1, "Spectacle prêt — calage en cours");
      window.setTimeout(() => this.hideProgress(), 2500);
    } catch (error) {
      if (error instanceof ApiError && error.code === "aborted") {
        this.hideProgress();
        return;
      }
      this.fail(error);
    }
  }

  private async startLibraryTrack(track: {
    path: string;
    title: string;
    artist: string;
  }): Promise<void> {
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.setProgress("Analyse", 0, track.title);
    try {
      const { jobId, analysis, timings } = await playLibraryTrack(track.path, {
        signal: controller.signal,
        onPhase: ({ progress, phase, detail }) => this.setProgress(phase, progress, detail),
        onPartial: (partial, partialTimings, partialJobId) => {
          if (partialJobId === undefined) return;
          this.setProgress("Analyse rapide", 0.75, "Le show démarre sur l'analyse rapide");
          this.send({
            type: "analysis-ready",
            jobId: partialJobId,
            title: track.title,
            artist: track.artist,
            analysis: partial,
            timings: partialTimings,
            local: true,
            partial: true,
          });
        },
      });
      this.analysis = analysis;
      this.analysisTitle = track.title;
      this.analysisArtist = track.artist;
      this.analysisLoadedAt = Date.now();
      this.send({
        type: "analysis-ready",
        jobId,
        title: track.title,
        artist: track.artist,
        analysis,
        timings,
        local: true,
      });
      this.setProgress("Terminé", 1, "Spectacle prêt — calage en cours");
      window.setTimeout(() => this.hideProgress(), 2500);
    } catch (error) {
      if (error instanceof ApiError && error.code === "aborted") {
        this.hideProgress();
        // Une lecture remplacée par une autre n'est pas un succès : l'appelant
        // doit laisser le morceau dans la file et ne rien annoncer.
        throw error;
      }
      this.fail(error);
      throw error;
    }
  }

  private async resolve(title: string, artist: string): Promise<void> {
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.setProgress("Recherche", 0, title);
    try {
      const { jobId, analysis, timings } = await resolveAndAnalyze(title, artist, undefined, {
        signal: controller.signal,
        onPhase: ({ progress, phase, detail }) => this.setProgress(phase, progress, detail),
        onPartial: (partial, partialTimings, partialJobId) => {
          if (partialJobId === undefined) return;
          this.setProgress("Analyse rapide", 0.75, "Le show démarre sur l'analyse rapide");
          this.send({
            type: "analysis-ready",
            jobId: partialJobId,
            title,
            artist,
            analysis: partial,
            timings: partialTimings,
            partial: true,
          });
        },
      });
      this.analysis = analysis;
      this.analysisTitle = title;
      this.analysisArtist = artist;
      this.analysisLoadedAt = Date.now();
      this.send({ type: "analysis-ready", jobId, title, artist, analysis, timings });
      this.setProgress("Terminé", 1, "Spectacle prêt — calage en cours");
      window.setTimeout(() => this.hideProgress(), 2500);
    } catch (error) {
      if (error instanceof ApiError && error.code === "aborted") {
        this.hideProgress();
        return;
      }
      this.fail(error);
    }
  }

  private fail(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.setProgress("Échec", 1, message);
    window.setTimeout(() => this.hideProgress(), 6000);
  }
}

/** Le dashboard complet est réservé au PC hôte : l'API refuse le LAN en 403. */
async function hostOnlyBlocked(): Promise<boolean> {
  try {
    const response = await fetch("/api/health", { cache: "no-store" });
    return response.status === 403;
  } catch {
    return false;
  }
}

function showHostOnly(): void {
  document.body.classList.add("is-host-blocked");
  const notice = document.getElementById("host-only");
  if (notice !== null) notice.hidden = false;
  for (const id of ["hard-toggle", "dynamic-toggle", "blackout-toggle"]) {
    const button = document.getElementById(id);
    if (button instanceof HTMLButtonElement) button.disabled = true;
  }
  notice?.querySelector<HTMLElement>("h1")?.focus();
}

async function boot(): Promise<void> {
  if (await hostOnlyBlocked()) {
    showHostOnly();
    return;
  }
  new Dashboard();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => void boot(), { once: true });
} else {
  void boot();
}
