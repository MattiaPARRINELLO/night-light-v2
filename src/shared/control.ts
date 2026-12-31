/**
 * Protocole de contrôle entre l'écran de show et le dashboard.
 *
 * Les deux pages vivent dans le même navigateur (souvent deux écrans, deux
 * fenêtres) : un `BroadcastChannel` suffit, et il est instantané. Le serveur
 * n'a rien à relayer, il continue de servir ce qu'il sait déjà faire (fichiers,
 * analyse, position de lecture).
 *
 * Sens de circulation :
 *   show  → dashboard : `ShowState`, publié plusieurs fois par seconde ;
 *   dashboard → show  : `DashboardCommand`, à la demande.
 *
 * Tout est typé et versionné : si un jour les deux pages ne sont pas de la même
 * version, elles se ignorent au lieu de se comprendre de travers.
 */

import { socketUrl } from "./apiBase";
import type { Analysis, HardMode } from "../types";
import type { JobTimings } from "../core/api";
import type { FamilyId, Mood, SceneRole, ShowProfile } from "../core/show";


export const CONTROL_CHANNEL = "night-light-control";
/** Version du protocole. Incrémentée à toute rupture de compatibilité. */
export const CONTROL_VERSION = 1;

/**
 * Plafond de flashs accepté par le rendu (`src/core/render.ts`).
 *
 * Une télécommande ne peut donc pas pousser la lumière au-delà de ce que le
 * spectacle sait déjà produire : le boost momentané est écrêté ici.
 */
export const FLASH_CEILING = 1.5;
/** Niveau visé par un boost de strobe, volontairement au plafond du rendu. */
export const STROBE_BOOST_LEVEL = FLASH_CEILING;
/** Durée par défaut d'un boost, en secondes. */
export const STROBE_BOOST_DEFAULT_SEC = 8;
/** Durée maximale d'un boost, en secondes : au-delà, la sécurité prime. */
export const STROBE_BOOST_MAX_SEC = 30;

/**
 * Boost de strobe momentané.
 *
 * `until` est une échéance absolue : le show libère le boost tout seul, même
 * si le téléphone qui l'a demandé se déconnecte. L'utilisateur garde son
 * réglage de flashs intact, le boost ne fait que le composer.
 */
export interface StrobeBoostState {
  /** Fin du boost, en millisecondes epoch. */
  until: number;
  /** Niveau de flashs visé, 0..FLASH_CEILING. */
  level: number;
}

/** Écrête une valeur de flashs dans la plage que le rendu comprend. */
export function clampFlashes(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(FLASH_CEILING, Math.max(0, value));
}

/** Borne la durée demandée par une télécommande. */
export function clampBoostDuration(durationSec?: number): number {
  if (durationSec === undefined || !Number.isFinite(durationSec)) {
    return STROBE_BOOST_DEFAULT_SEC;
  }
  return Math.min(STROBE_BOOST_MAX_SEC, Math.max(1, durationSec));
}

/** Ouvre un boost qui expirera de lui-même. */
export function startStrobeBoost(now: number, durationSec?: number): StrobeBoostState {
  return { until: now + clampBoostDuration(durationSec) * 1000, level: STROBE_BOOST_LEVEL };
}

/** Vrai tant que l'échéance n'est pas atteinte. */
export function strobeBoostActive(boost: StrobeBoostState | null, now: number): boolean {
  return boost !== null && Number.isFinite(boost.until) && now < boost.until;
}

/**
 * Compose le réglage utilisateur et le boost momentané.
 *
 * Les garde-fous d'accessibilité gagnent toujours : `noflash` éteint tout et
 * le mode réduit ignore le boost. Sans boost actif, la valeur de l'utilisateur
 * est rendue telle quelle, ce qui garantit une restauration exacte.
 */
export function effectiveFlashes(
  base: number,
  options: { noflash: boolean; reduced: boolean },
  boost: StrobeBoostState | null,
  now: number,
): number {
  const safeBase = clampFlashes(base);
  if (options.noflash) return 0;
  if (options.reduced) return safeBase;
  if (boost === null || !strobeBoostActive(boost, now)) return safeBase;
  return Math.max(safeBase, clampFlashes(boost.level));
}

export type ShowMode = "live" | "syncing" | "show-synced" | "show-local" | "paused" | "lost";

export type ScreenName = "drop" | "analysis" | "error" | "show";

/**
 * Chronologie d'un morceau résolu, en millisecondes depuis la détection.
 * `null` = étape pas encore atteinte. Le dashboard l'affiche tel quel.
 */
export interface TrackTimings {
  detectedAt: number;
  foundMs: number | null;
  downloadedMs: number | null;
  analyzedMs: number | null;
  partialMs: number | null;
  syncedMs: number | null;
  firstFrameMs: number | null;
  planMs: number | null;
  audioCache: boolean;
  analysisCache: boolean;
  /** Durées détaillées des phases de la dernière analyse. */
  phases: Record<string, number> | null;
}

/**
 * Effet manuel DMX exposé à la télécommande.
 *
 * Seuls l'identité et le maintien traversent le canal : les valeurs de canaux
 * restent locales à l'écran de show, qui relit le preset complet au
 * déclenchement.
 */
export interface DmxPresetSummary {
  id: string;
  name: string;
  hold: boolean;
}

/** Ce que l'écran de show sait de lui-même, publié pour le dashboard. */
export interface ShowState {
  version: number;
  /** Horodatage d'émission, en millisecondes epoch. */
  at: number;
  page: "show";
  screen: ScreenName;
  mode: ShowMode;
  /**
   * Profil réellement appliqué au plan en cours, `null` hors show analysé.
   * Le dashboard s'en sert pour afficher l'état du mode hard, y compris quand
   * la détection automatique l'a activé sans réglage explicite.
   */
  profile: ShowProfile | null;
  /** false tant que le show n'a pas reçu de signe de vie du dashboard. */
  controlled: boolean;
  capture: {
    open: boolean;
    state: string;
    source: string;
    error: string;
    rate: number;
    messages: number;
    lastAt: number;
  };
  audio: {
    rms: number;
    energy: number;
    bass: number;
    mid: number;
    high: number;
    transient: number;
  };
  /** Valeurs lissées réellement envoyées au rendu. */
  smooth: {
    rms: number;
    energy: number;
    bass: number;
    mid: number;
    high: number;
    transient: number;
  };
  render: {
    liveFps: number;
    liveQuality: number;
    liveFrame: number;
    showFps: number;
    quality: number;
    frame: number;
  };
  sync: {
    source: string;
    playerTitle: string;
    expectedTitle: string;
    playerMs: number;
    showMs: number;
    driftMs: number;
    latencyMs: number;
    attempts: number;
    match: string;
    correlation: number | null;
    /** Décalage mesuré du show sur le son capturé, en millisecondes. */
    audioOffsetMs: number | null;
  };
  analysis: {
    title: string;
    artist: string;
    durationSec: number;
    tempo: number;
    beats: number;
    builds: number;
    sections: number;
    /**
     * Fenêtre réellement analysée quand le show tourne sur une analyse rapide ;
     * `null` pour une analyse finale. Le dashboard s'en sert pour savoir s'il
     * doit redemander les courbes à la fin de l'analyse.
     */
    coverage: [number, number] | null;
  } | null;
  settings: {
    intensity: number;
    flashes: number;
    /** Volume de lecture, 0..1. */
    volume: number;
    reduced: boolean;
    noflash: boolean;
    /** Profil esthétique : automatique, hard forcé ou standard. */
    hard: HardMode;
    /** Écran noir instantané, sans couper la musique. */
    blackout: boolean;
    /** Entrée dans le show : voile noir historique ou fondu enchaîné. */
    transition: "black" | "crossfade";
    /** Graine de soirée optionnelle, `null` pour le mode déterministe par défaut. */
    eveningSeed: number | null;
  };
  /** Boost de strobe momentané en cours, `null` quand il est éteint. */
  strobeBoost: StrobeBoostState | null;
  limits: { maxFileBytes: number; maxDurationSec: number } | null;
  debugOverlay: boolean;
  error: { title: string; message: string; detail: string } | null;
  /**
   * Information discrète, affichée en bas : un repli n'est pas une erreur et ne
   * doit jamais prendre l'écran.
   */
  notice: { text: string; at: number } | null;
  /**
   * Échec de la résolution automatique du morceau du lecteur. Volontairement
   * réservé au dashboard : l'écran de show continue en direct.
   */
  resolve: { title: string; artist: string; detail: string; at: number } | null;
  /** Chronologie détecté → trouvé → téléchargé → analysé → calé → premier frame. */
  timings: TrackTimings | null;
  /** Effet forcé depuis le studio, s'il y en a un à l'écran. */
  effect: { family: FamilyId; label: string } | null;
  /** Vrai quand le directeur DMX choisit lui-même les looks. */
  autoLooks: boolean;
  /** Effets manuels DMX disponibles, pour que la télécommande les déclenche. */
  dmxPresets: DmxPresetSummary[];
  /** Identifiant de l'effet manuel DMX actif, ou `null`. */
  activeDmxPreset: string | null;
  /** Dernières lignes du journal de debug, pour le journal du dashboard. */
  log: string[];
}

/**
 * Effet imposé à l'écran de show depuis le studio.
 *
 * Il porte à la fois l'apparence (famille, palette, rôle) et la petite timeline
 * synthétique qui l'anime : l'écran de projection n'a donc pas besoin d'un
 * morceau analysé pour jouer l'effet.
 */
export interface EffectOverride {
  family: FamilyId;
  variant: FamilyId;
  role: SceneRole;
  mood: Mood;
  hue: number;
  /** Écart entre la teinte principale et la complémentaire, en degrés. */
  spread: number;
  saturation: number;
  lightness: number;
  tempo: number;
  energy: number;
  bass: number;
  high: number;
  impacts: boolean;
  seed: number;
  speed: number;
  intensity: number;
  flashes: number;
  reduced: boolean;
}

/** Ce que le dashboard demande à l'écran de show. */
export type DashboardCommand =
  | { type: "hello" }
  | { type: "set-latency"; ms: number }
  | { type: "set-settings"; patch: Partial<ShowState["settings"]> }
  | { type: "capture"; on: boolean }
  | { type: "force-live" }
  | { type: "force-show" }
  | { type: "cancel-analysis" }
  /** Bascule le plein écran de l'écran de show (le geste F reste disponible). */
  | { type: "fullscreen" }
  | { type: "debug-overlay"; on: boolean }
  /** Force un effet du studio sur l'écran de show, ou rend la main au show. */
  | { type: "set-effect"; effect: EffectOverride | null }
  /**
   * Boost momentané du strobe depuis la télécommande.
   *
   * `durationSec` est une sécurité : le show éteint le boost seul à
   * l'échéance, même si le téléphone disparaît. Le réglage de flashs de
   * l'utilisateur n'est jamais modifié.
   */
  | { type: "strobe-boost"; active: boolean; durationSec?: number }
  /** Le dashboard réclame l'analyse complète du morceau en cours. */
  | { type: "request-analysis" }
  /** Déclenche un effet manuel DMX par son identifiant, ou le libère si `null`. */
  | { type: "dmx-preset"; id: string | null }
  | {
      /** Analyse terminée côté dashboard : le show prend le relais et se cale. */
      type: "analysis-ready";
      jobId: string;
      title: string;
      artist: string;
      /** Analyse complète, ou rapide quand `partial` est vrai. */
      analysis: Analysis;
      /** Position de reprise en secondes après une coupure ou un redémarrage. */
      startAtSec?: number;
      /** Le morceau a été mis en pause volontairement : ne pas relancer. */
      startPaused?: boolean;
      /** Analyse rapide de fenêtre : permet de démarrer le show tout de suite. */
      partial?: boolean;
      /** Morceau local : le show le joue lui-même, sans chercher un lecteur. */
      local?: boolean;
      /** Chronologie serveur, pour l'affichage du dashboard. */
      timings?: JobTimings;
    };

/** Analyse complète envoyée du show vers le dashboard, à la demande. */
export interface AnalysisPayload {
  title: string;
  artist: string;
  analysis: Analysis;
}

export interface ControlMessage {
  version: number;
  at: number;
  state?: ShowState;
  command?: DashboardCommand;
  /** Réponse ponctuelle à `request-analysis` (le résumé `analysis` de `ShowState` ne contient pas les courbes). */
  analysisPayload?: AnalysisPayload;
}

function supported(message: ControlMessage): boolean {
  return message !== null && typeof message === "object" && message.version === CONTROL_VERSION;
}

/**
 * Lien de contrôle : publie l'état d'un côté, envoie des commandes de l'autre.
 *
 * `BroadcastChannel` ne se renvoie pas ses propres messages, ce qui est
 * exactement ce qu'on veut : chaque page ne reçoit que ce que dit l'autre.
 */
/** État de la liaison avec le relais serveur. */
export type ControlStatus = "connecting" | "open" | "offline";

/**
 * Options du lien de contrôle.
 *
 * `token` n'est utile que depuis le réseau local : la boucle locale garde
 * l'accès direct. Le jeton voyage dans la première trame WebSocket, jamais dans
 * l'URL du relais.
 */
export interface ControlLinkOptions {
  token?: string;
}

/** Adresse du relais : même origine que la page, donc téléphone comme PC. */
function controlSocketUrl(): string {
  const configured = import.meta.env.VITE_CONTROL_WS as string | undefined;
  if (typeof configured === "string" && configured.trim() !== "") return configured.trim();
  return socketUrl("/api/control");
}

/**
 * Lien de contrôle : publie l'état d'un côté, envoie des commandes de l'autre.
 *
 * Deux transports, dans cet ordre :
 *   1. un WebSocket vers `/api/control`, qui traverse les appareils (téléphone
 *      → PC) via le relais serveur ;
 *   2. `BroadcastChannel`, qui reste le repli instantané quand les deux pages
 *      vivent dans le même navigateur et que le serveur est injoignable.
 *
 * L'émission choisit un seul transport (le WebSocket dès qu'il est ouvert),
 * pour ne pas doubler les commandes sur une machine locale. La réception, elle,
 * écoute les deux : chaque page ignore de toute façon les messages qu'elle ne
 * sait pas traiter.
 */
const CONTROL_HEARTBEAT_MS = 10_000;
const CONTROL_STALE_MS = 25_000;

export class ControlLink {
  private readonly channel: BroadcastChannel;
  private readonly token: string | undefined;
  private socket: WebSocket | null = null;
  private handler: ((message: ControlMessage) => void) | null = null;
  private statusHandler: ((status: ControlStatus) => void) | null = null;
  private closed = false;
  private retry = 0;
  private retryTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private lastMessageAt = 0;
  private pending: ControlMessage[] = [];
  private readonly handleOnline = (): void => this.reconnectIfNeeded();
  private readonly handleVisibility = (): void => {
    if (typeof document === "undefined" || document.visibilityState !== "visible") return;
    const stale = Date.now() - this.lastMessageAt > CONTROL_STALE_MS;
    if (stale || this.socket === null || this.socket.readyState !== 1) this.reconnectNow();
  };

  constructor(options: ControlLinkOptions = {}) {
    const token = options.token?.trim();
    this.token = token === undefined || token === "" ? undefined : token;
    this.channel = new BroadcastChannel(CONTROL_CHANNEL);
    this.channel.onmessage = (event: MessageEvent<ControlMessage>) => this.receive(event.data);
    this.bindLifecycle();
    this.connect();
  }

  close(): void {
    this.closed = true;
    this.unbindLifecycle();
    this.stopHeartbeat();
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.socket?.close();
    this.socket = null;
    this.channel.close();
  }

  private bindLifecycle(): void {
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("online", this.handleOnline);
    }
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", this.handleVisibility);
    }
  }

  private unbindLifecycle(): void {
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("online", this.handleOnline);
    }
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", this.handleVisibility);
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    if (typeof window === "undefined" || typeof window.setInterval !== "function") return;
    this.heartbeatTimer = window.setInterval(() => {
      const socket = this.socket;
      if (socket === null || socket.readyState !== 1) return;
      if (Date.now() - this.lastMessageAt > CONTROL_STALE_MS) {
        this.reconnectNow();
        return;
      }
      try {
        socket.send(JSON.stringify({ type: "ping" }));
      } catch {
        this.reconnectNow();
      }
    }, CONTROL_HEARTBEAT_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private reconnectIfNeeded(): void {
    if (this.closed) return;
    if (this.socket === null || this.socket.readyState !== 1) this.reconnectNow();
  }

  private reconnectNow(): void {
    if (this.closed) return;
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const previous = this.socket;
    this.socket = null;
    this.stopHeartbeat();
    if (previous !== null) {
      try {
        previous.close();
      } catch {
        // Socket déjà mort : la reconnexion repart de toute façon.
      }
    }
    this.retry = 0;
    this.connect();
  }

  onMessage(handler: (message: ControlMessage) => void): void {
    this.handler = handler;
  }

  /** Préviens l'interface de l'état de la liaison distante. */
  onStatus(handler: (status: ControlStatus) => void): void {
    this.statusHandler = handler;
    handler(this.socket === null ? "connecting" : this.socket.readyState === WebSocket.OPEN ? "open" : "connecting");
  }

  private connect(): void {
    if (this.closed) return;
    try {
      const socket = new WebSocket(controlSocketUrl());
      this.socket = socket;
      socket.addEventListener("open", () => {
        if (this.socket !== socket) return;
        // Le relais attend cette trame avant tout message de contrôle. Un
        // client loopback n'a pas de jeton et n'envoie rien : le serveur
        // l'accepte déjà.
        if (this.token !== undefined) {
          socket.send(JSON.stringify({ type: "auth", token: this.token }));
        }
        this.retry = 0;
        this.lastMessageAt = Date.now();
        this.statusHandler?.("open");
        this.startHeartbeat();
        const pending = this.pending;
        this.pending = [];
        for (const message of pending) socket.send(JSON.stringify(message));
      });
      socket.addEventListener("message", (event: MessageEvent<unknown>) => {
        if (this.socket !== socket) return;
        this.lastMessageAt = Date.now();
        if (typeof event.data !== "string") return;
        try {
          this.receive(JSON.parse(event.data) as ControlMessage);
        } catch {
          // Un message illisible est ignoré : le canal reste ouvert.
        }
      });
      const drop = (event: CloseEvent): void => {
        if (this.socket !== socket) return;
        this.socket = null;
        this.stopHeartbeat();
        this.statusHandler?.("offline");
        if (event.code === 1008) {
          this.closed = true;
          this.unbindLifecycle();
          return;
        }
        this.scheduleReconnect();
      };
      socket.addEventListener("close", drop);
      socket.addEventListener("error", () => socket.close());
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.retryTimer !== null) return;
    const delay = Math.min(5000, 400 * 2 ** this.retry);
    this.retry += 1;
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private receive(message: ControlMessage): void {
    if (!supported(message)) return;
    this.handler?.(message);
  }

  /** Un seul transport par message : WebSocket s'il est ouvert, sinon canal local. */
  private transmit(message: ControlMessage): void {
    if (this.socket !== null && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
      return;
    }
    if (this.socket !== null && this.socket.readyState === WebSocket.CONNECTING) {
      this.pending.push(message);
      if (this.pending.length > 30) this.pending.shift();
      return;
    }
    this.channel.postMessage(message);
  }

  /** Publie l'état complet (côté show). */
  publishState(state: ShowState): void {
    this.transmit({ version: CONTROL_VERSION, at: Date.now(), state } satisfies ControlMessage);
  }

  /** Renvoie une seule fois l'analyse complète au dashboard (côté show). */
  publishAnalysis(payload: AnalysisPayload): void {
    this.transmit({ version: CONTROL_VERSION, at: Date.now(), analysisPayload: payload } satisfies ControlMessage);
  }

  /** Envoie une commande (côté dashboard ou studio). */
  send(command: DashboardCommand): void {
    this.transmit({ version: CONTROL_VERSION, at: Date.now(), command } satisfies ControlMessage);
  }
}

/** État vide, pour un dashboard sans écran de show connecté. */
export function emptyShowState(): ShowState {
  return {
    version: CONTROL_VERSION,
    at: 0,
    page: "show",
    screen: "drop",
    mode: "live",
    profile: null,
    controlled: false,
    capture: { open: false, state: "inactive", source: "", error: "", rate: 0, messages: 0, lastAt: 0 },
    audio: { rms: 0, energy: 0, bass: 1 / 3, mid: 1 / 3, high: 1 / 3, transient: 0 },
    smooth: { rms: 0, energy: 0, bass: 1 / 3, mid: 1 / 3, high: 1 / 3, transient: 0 },
    render: { liveFps: 0, liveQuality: 0, liveFrame: 0, showFps: 0, quality: 0, frame: 0 },
    sync: {
      source: "",
      playerTitle: "",
      expectedTitle: "",
      playerMs: 0,
      showMs: 0,
      driftMs: 0,
      latencyMs: 0,
      attempts: 0,
      match: "",
      correlation: null,
      audioOffsetMs: null,
    },
    analysis: null,
    settings: { intensity: 1, flashes: 0.9, volume: 0.8, reduced: false, noflash: false, hard: "auto", blackout: false, transition: "crossfade", eveningSeed: null },
    strobeBoost: null,
    limits: null,
    debugOverlay: false,
    error: null,
    notice: null,
    resolve: null,
    timings: null,
    effect: null,
    autoLooks: true,
    dmxPresets: [],
    activeDmxPreset: null,
    log: [],
  };
}

/** Libellés courts et stables pour l'interface. */
export const MODE_LABELS: Record<ShowMode, string> = {
  live: "Live",
  syncing: "Calage…",
  "show-synced": "Show calé",
  "show-local": "Show local",
  paused: "En pause",
  lost: "Synchro perdue",
};

export const SCREEN_LABELS: Record<ScreenName, string> = {
  drop: "Dépôt",
  analysis: "Analyse",
  error: "Erreur",
  show: "Show",
};
