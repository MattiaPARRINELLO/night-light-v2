/**
 * Client WebSocket du pont DMX (issue #149).
 *
 * Le transport est un adaptateur fin : il ne calcule aucune lumière, il se
 * contente d'envoyer un univers déjà construit et de tenir la liaison avec le
 * serveur. Il reste remplaçable et testable sans matériel, et aucune exception
 * ne doit sortir de son API : le spectacle canvas ne dépend pas du DMX.
 */

import type { TransportConfig } from "./types";

/** Cadence maximale d'envoi : 40 trames par seconde. */
const SEND_INTERVAL_MS = 25;
/** Délai de reconnexion initial, doublé à chaque échec. */
const RECONNECT_MIN_MS = 500;
/** Plafond du délai de reconnexion. */
const RECONNECT_MAX_MS = 4000;
/** Octets d'un univers DMX complet. */
const UNIVERSE_BYTES = 512;
/** `readyState` d'un WebSocket ouvert, sans dépendre du constructeur global. */
const SOCKET_OPEN = 1;
/**
 * Code de fermeture propriétaire du serveur : un autre pilote a pris la main.
 * Se reconnecter relancerait une guerre de remplacements entre les deux clients.
 */
export const REPLACED_CLOSE_CODE = 4001;
/**
 * Variante : une console manuelle a pris la salle.
 *
 * Le show doit revenir dès que la console rend la main, mais pas au point de
 * lutter avec elle. Il retente donc à intervalle lent au lieu de s'arrêter.
 */
export const MANUAL_TAKEOVER_CLOSE_CODE = 4002;
/** Délai minimal avant de retenter la main pendant qu'une console pilote. */
const MANUAL_RETRY_MIN_MS = 2000;

export interface TransportStatus {
  connected: boolean;
  protocol: "open-dmx" | "udmx";
  device: string;
  fps: number;
  ageSec: number;
  error: string;
}

/** Message de statut poussé une fois par seconde par le serveur. */
interface ServerStatus {
  type: "status";
  connected?: boolean;
  fps?: number;
  ageSec?: number;
  error?: string;
}

/**
 * Pont WebSocket vers le serveur DMX.
 *
 * `now` et `url` sont injectables pour les tests : le throttle et la
 * reconnexion n'ont ainsi pas besoin d'horloge réelle ni de serveur.
 */
export class DmxTransport {
  private readonly now: () => number;
  private readonly url: string | undefined;
  /**
   * Rôle du client.
   *
   * `preview` publie les trames pour les simulateurs sans ouvrir le câble :
   * c'est le mode d'une copie du show intégrée dans la page de setup.
   * `manual` vient de la console : le serveur la laisse prendre la main sur le
   * show, qui revient ensuite tout seul.
   */
  private readonly source: "show" | "test" | "preview" | "manual";
  private socket: WebSocket | null = null;
  private config: TransportConfig | null = null;
  private lastFrame: Uint8Array<ArrayBuffer> | null = null;
  /** Slots déclarés au serveur. 512 par défaut : la page de test garde tout. */
  private extent = UNIVERSE_BYTES;
  private lastSentAt = -Infinity;
  private reconnectDelayMs = RECONNECT_MIN_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = true;
  private state: TransportStatus = {
    connected: false,
    protocol: "open-dmx",
    device: "",
    fps: 0,
    ageSec: 0,
    error: "",
  };

  constructor(
    options: {
      now?: () => number;
      url?: string;
      source?: "show" | "test" | "preview" | "manual";
    } = {},
  ) {
    this.now = options.now ?? (() => performance.now());
    this.url = options.url;
    this.source = options.source ?? "show";
  }

  /** Ouvre le WebSocket. La sortie physique attend le message `configure`. */
  connect(config: TransportConfig): void {
    try {
      this.config = { protocol: config.protocol, device: config.device };
      this.state.protocol = config.protocol;
      this.state.device = config.device;
      this.closed = false;
      this.reconnectDelayMs = RECONNECT_MIN_MS;
      this.clearReconnect();
      this.open();
    } catch (error) {
      this.state.error = describeError(error);
    }
  }

  /**
   * Envoie une trame, au plus une toutes les 25 ms.
   *
   * La dernière trame reçue est toujours conservée : c'est elle qu'on renvoie
   * après une reconnexion, pour que la salle retrouve tout de suite son état.
   */
  send(frame: Uint8Array): void {
    try {
      // Une longueur fausse n'est pas une erreur réseau : le serveur la
      // refuserait de toute façon. On l'ignore en silence.
      if (frame.length !== UNIVERSE_BYTES) return;

      this.lastFrame = new Uint8Array(frame);
      if (this.socket === null || this.socket.readyState !== SOCKET_OPEN) return;

      const now = this.now();
      if (now - this.lastSentAt < SEND_INTERVAL_MS) return;

      this.transmit(this.lastFrame);
      this.lastSentAt = now;
    } catch (error) {
      this.state.error = describeError(error);
    }
  }

  /**
   * Déclare le nombre de slots utiles du patch.
   *
   * Le serveur n'écrit que ces slots sur la ligne. Un changement de patch
   * ajuste l'étendue sans rouvrir le port, donc sans coupure de lumière.
   */
  setExtent(channels: number): void {
    try {
      const next = normalizeExtent(channels);
      if (next === this.extent) return;
      this.extent = next;
      if (this.socket !== null && this.socket.readyState === SOCKET_OPEN) {
        this.socket.send(JSON.stringify({ type: "extent", channels: next }));
      }
    } catch (error) {
      this.state.error = describeError(error);
    }
  }

  /** Blackout puis fermeture : couper la lumière est la sortie sûre. */
  close(): void {
    try {
      this.closed = true;
      this.clearReconnect();

      if (this.socket !== null && this.socket.readyState === SOCKET_OPEN) {
        this.socket.send(JSON.stringify({ type: "blackout" }));
      }
      this.disposeSocket();
      this.state.connected = false;
    } catch (error) {
      this.state.error = describeError(error);
    }
  }

  get status(): TransportStatus {
    return { ...this.state };
  }

  /** Ouvre un socket neuf et branche ses gestionnaires. */
  private open(): void {
    if (this.closed || this.config === null) return;

    try {
      this.disposeSocket();
      const socket = new WebSocket(this.url ?? defaultUrl());
      socket.binaryType = "arraybuffer";
      socket.onopen = () => this.handleOpen(socket);
      socket.onmessage = (event) => this.handleMessage(event.data);
      socket.onclose = (event) => this.handleClose(socket, event.code);
      socket.onerror = () => {
        // `close` suivra : la reconnexion est pilotée par un seul chemin.
        this.state.error = "erreur WebSocket";
      };
      this.socket = socket;
    } catch (error) {
      this.state.error = describeError(error);
      this.scheduleReconnect();
    }
  }

  private handleOpen(socket: WebSocket): void {
    const config = this.config;
    if (this.socket !== socket || config === null) return;
    this.state.connected = true;
    this.state.error = "";
    this.reconnectDelayMs = RECONNECT_MIN_MS;

    try {
      // Le serveur n'ouvre la sortie qu'après `configure` : c'est ce message qui
      // choisit le protocole et le port, jamais la simple connexion.
      socket.send(
        JSON.stringify({
          type: "configure",
          protocol: config.protocol,
          device: config.device,
          source: this.source,
          channels: this.extent,
        }),
      );
      if (this.lastFrame !== null) {
        this.transmit(this.lastFrame);
        this.lastSentAt = this.now();
      }
    } catch (error) {
      this.state.error = describeError(error);
    }
  }

  private handleMessage(data: unknown): void {
    if (typeof data !== "string") return;
    let message: ServerStatus;
    try {
      message = JSON.parse(data) as ServerStatus;
    } catch {
      return;
    }
    if (message === null || typeof message !== "object" || message.type !== "status") return;

    // Le statut serveur décrit la sortie, pas notre configuration : `protocol`
    // et `device` restent ceux demandés par le client, sinon l'interface
    // afficherait un port que l'utilisateur n'a pas choisi.
    if (typeof message.connected === "boolean") this.state.connected = message.connected;
    if (typeof message.fps === "number") this.state.fps = message.fps;
    if (typeof message.ageSec === "number") this.state.ageSec = message.ageSec;
    if (typeof message.error === "string") this.state.error = message.error;
  }

  private handleClose(socket: WebSocket, code: number): void {
    if (this.socket !== socket) return;
    this.socket = null;
    this.state.connected = false;

    if (code === REPLACED_CLOSE_CODE) {
      // Un autre pilote a la main : se reconnecter le délogerait à son tour et
      // ferait clignoter la salle entre deux univers. On attend une action.
      this.closed = true;
      this.clearReconnect();
      this.state.error = "remplacé par un autre pilote";
      return;
    }

    if (code === MANUAL_TAKEOVER_CLOSE_CODE) {
      // Une console manuelle tient la salle. Le show garde sa volonté de
      // reprendre, mais à cadence lente : il reviendra de lui-même quand la
      // console rendra la main, sans jamais la déloger pendant la soirée.
      this.state.error = "contrôleur manuel aux commandes";
      this.reconnectDelayMs = Math.max(this.reconnectDelayMs, MANUAL_RETRY_MIN_MS);
      this.scheduleReconnect();
      return;
    }

    if (this.closed) return;
    this.scheduleReconnect();
  }

  /** Replanifie une tentative, avec un recul exponentiel plafonné. */
  private scheduleReconnect(): void {
    if (this.closed || this.config === null || this.reconnectTimer !== null) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(delay * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer === null) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  /** Détache puis ferme le socket courant sans déclencher de reconnexion. */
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

  private transmit(frame: Uint8Array<ArrayBuffer>): void {
    this.socket?.send(frame);
  }
}

/**
 * Adresse du pont, sur l'hôte qui sert la page.
 *
 * L'application est servie par le même serveur que le WebSocket en production ;
 * en développement, `url` peut être fourni pour viser l'API directement.
 */
function defaultUrl(): string {
  const location = globalThis.location;
  if (location === undefined) return "ws://127.0.0.1:8787/ws/dmx";
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${location.host}/ws/dmx`;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Ramène une étendue à un entier de 1 à 512, 512 si la valeur est absurde. */
function normalizeExtent(channels: number): number {
  if (!Number.isFinite(channels)) return UNIVERSE_BYTES;
  const rounded = Math.trunc(channels);
  return Math.min(UNIVERSE_BYTES, Math.max(1, rounded));
}
