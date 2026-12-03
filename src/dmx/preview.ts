/**
 * Client de prévisualisation DMX (issue #175).
 *
 * Le simulateur doit voir le show comme le verrait le câble : ce module se
 * contente de lire le canal `/ws/dmx-preview`, en lecture seule. Il ne
 * calcule rien, ne reconstruit aucun spectacle et ne joue aucun son. Sans
 * trame fraîche, il rend la main à l'univers de test local de la page.
 */

import { UNIVERSE_SIZE } from "../core/dmx/patch";
import type { UniverseBlend } from "../core/dmx/beam";

/** Au-delà, l'univers reçu est considéré comme périmé : le show n'émet plus. */
const PREVIEW_FRESH_MS = 1000;
/**
 * Retard maximal appliqué à l'affichage pour interpoler.
 *
 * Le transport émet à 40 Hz : un retard d'une trame suffit à toujours disposer
 * d'un intervalle entre deux trames. Le plafond évite d'accumuler du retard si
 * le réseau ralentit.
 */
const INTERPOLATION_DELAY_MAX_MS = 60;
/** Délai de reconnexion initial, doublé à chaque échec. */
const RECONNECT_MIN_MS = 500;
/** Plafond du délai de reconnexion : inutile d'attendre plus longtemps. */
const RECONNECT_MAX_MS = 4000;

export type PreviewState = "absent" | "waiting" | "synced";

/** Trame à dessiner, avec de quoi interpoler les axes mécaniques. */
export interface PreviewSample {
  frame: Uint8Array;
  blend: UniverseBlend | null;
}

/** Libellés affichés à côté du bouton de suivi. */
export const PREVIEW_STATE_LABELS: Record<PreviewState, string> = {
  absent: "show absent",
  waiting: "en attente",
  synced: "synchronisé",
};

/**
 * Sous-ensemble du WebSocket utilisé ici.
 *
 * Les tests fournissent leur propre doublure : le client n'a besoin ni du
 * navigateur ni d'un serveur pour vérifier la fraîcheur et la reconnexion.
 */
export interface PreviewSocket {
  binaryType: string;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  close(): void;
}

export interface PreviewClientOptions {
  url?: string;
  /** Horloge en millisecondes, injectable pour les tests. */
  now?: () => number;
  createSocket?: (url: string) => PreviewSocket;
  /** Planificateur de reconnexion, injectable pour les tests. */
  schedule?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  cancel?: (handle: ReturnType<typeof setTimeout>) => void;
  onState?: (state: PreviewState) => void;
}

function defaultUrl(): string {
  const location = globalThis.location;
  if (location === undefined) return "ws://127.0.0.1:8787/ws/dmx-preview";
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${location.host}/ws/dmx-preview`;
}

function defaultSocket(url: string): PreviewSocket {
  return new WebSocket(url) as unknown as PreviewSocket;
}

export class DmxPreviewClient {
  private readonly url: string;
  private readonly now: () => number;
  private readonly createSocket: (url: string) => PreviewSocket;
  private readonly schedule: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  private readonly cancel: (handle: ReturnType<typeof setTimeout>) => void;
  private readonly onState: ((state: PreviewState) => void) | undefined;

  private socket: PreviewSocket | null = null;
  private following = false;
  private state: PreviewState = "absent";
  private lastFrame: Uint8Array | null = null;
  private lastFrameAt = 0;
  private previousFrame: Uint8Array | null = null;
  private previousFrameAt = 0;
  private startedAt = 0;
  private reconnectDelayMs = RECONNECT_MIN_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: PreviewClientOptions = {}) {
    this.url = options.url ?? defaultUrl();
    this.now = options.now ?? (() => performance.now());
    this.createSocket = options.createSocket ?? defaultSocket;
    this.schedule = options.schedule ?? ((callback, delayMs) => setTimeout(callback, delayMs));
    this.cancel = options.cancel ?? ((handle) => clearTimeout(handle));
    this.onState = options.onState;
  }

  get currentState(): PreviewState {
    return this.state;
  }

  /** Ouvre le suivi : état `en attente` jusqu'à la première trame. */
  start(): void {
    if (this.following) return;
    this.following = true;
    this.lastFrame = null;
    this.lastFrameAt = 0;
    this.previousFrame = null;
    this.previousFrameAt = 0;
    this.startedAt = this.now();
    this.reconnectDelayMs = RECONNECT_MIN_MS;
    this.setState("waiting");
    this.open();
  }

  /** Coupe le suivi proprement : plus de connexion, plus de minuterie. */
  stop(): void {
    this.following = false;
    this.clearReconnect();
    this.disposeSocket();
    this.lastFrame = null;
    this.previousFrame = null;
    this.setState("absent");
  }

  /**
   * Trame à dessiner maintenant, ou null quand l'univers local doit reprendre.
   *
   * La page appelle cette méthode dans sa boucle de rendu : c'est elle qui
   * fait basculer l'état quand les trames cessent d'arriver, sans minuterie
   * supplémentaire ni risque de fuite.
   */
  read(now: number = this.now()): Uint8Array | null {
    if (!this.following) {
      this.setState("absent");
      return null;
    }

    if (this.lastFrame !== null && now - this.lastFrameAt <= PREVIEW_FRESH_MS) {
      this.setState("synced");
      return this.lastFrame;
    }

    // Jamais de trame : on laisse une seconde au show avant de conclure à son
    // absence, le temps que la connexion s'établisse et que la musique parte.
    if (this.lastFrame === null && now - this.startedAt <= PREVIEW_FRESH_MS) {
      this.setState("waiting");
      return null;
    }

    this.setState("absent");
    return null;
  }

  /**
   * Échantillon prêt à dessiner, avec interpolation entre deux trames.
   *
   * Le rendu peut tourner à 60 Hz alors que le transport émet à 40 Hz : sans
   * mélange, chaque pas de pan saute et le mouvement paraît saccadé. On rend
   * donc avec une trame de retard, ce qui laisse toujours un intervalle entre
   * la trame précédente et la courante à parcourir.
   */
  sample(now: number = this.now()): PreviewSample | null {
    const frame = this.read(now);
    if (frame === null) return null;

    const previous = this.previousFrame;
    if (previous === null) return { frame, blend: null };

    const interval = this.lastFrameAt - this.previousFrameAt;
    if (!(interval > 0)) return { frame, blend: { previous, mix: 1 } };

    const delay = Math.min(INTERPOLATION_DELAY_MAX_MS, interval);
    const mix = clamp01((now - delay - this.previousFrameAt) / interval);
    return { frame, blend: { previous, mix } };
  }

  private open(): void {
    if (!this.following) return;
    this.disposeSocket();

    let socket: PreviewSocket;
    try {
      socket = this.createSocket(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }

    socket.binaryType = "arraybuffer";
    socket.onopen = () => this.handleOpen(socket);
    socket.onmessage = (event) => this.handleMessage(socket, event.data);
    socket.onclose = () => this.handleClose(socket);
    // `close` suivra une erreur : un seul chemin pilote la reconnexion.
    socket.onerror = () => undefined;
    this.socket = socket;
  }

  private handleOpen(socket: PreviewSocket): void {
    if (this.socket !== socket || !this.following) return;
    this.reconnectDelayMs = RECONNECT_MIN_MS;
    // Une reconnexion repart de zéro : le show doit avoir une seconde pour
    // renvoyer sa première trame avant d'être déclaré absent.
    this.startedAt = this.now();
  }

  private handleMessage(socket: PreviewSocket, data: unknown): void {
    if (this.socket !== socket || !this.following) return;
    if (!(data instanceof ArrayBuffer) || data.byteLength !== UNIVERSE_SIZE) return;

    this.previousFrame = this.lastFrame;
    this.previousFrameAt = this.lastFrameAt;
    this.lastFrame = new Uint8Array(data.slice(0));
    this.lastFrameAt = this.now();
    this.setState("synced");
  }

  private handleClose(socket: PreviewSocket): void {
    if (this.socket !== socket) return;
    this.socket = null;
    if (!this.following) return;
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (!this.following || this.reconnectTimer !== null) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(delay * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = this.schedule(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer === null) return;
    this.cancel(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private disposeSocket(): void {
    const socket = this.socket;
    this.socket = null;
    if (socket === null) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close();
    } catch {
      // Un socket déjà fermé n'a rien à faire : c'est le cas normal.
    }
  }

  private setState(state: PreviewState): void {
    if (this.state === state) return;
    this.state = state;
    this.onState?.(state);
  }
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
