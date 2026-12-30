/**
 * Contrat partagé de la file d'attente serveur.
 *
 * Téléphone, tableau de bord et écran de show consomment la même API REST et
 * le même WebSocket : ce module est le seul endroit qui connaît les URL et le
 * format des messages. Le serveur reste la source de vérité ; les mutations
 * passent par le REST, le WebSocket ne fait que lire l'état.
 */


import { apiUrl, socketUrl } from "./apiBase";
import { tickStageFrames } from "../browser/frameScheduler";

export const QUEUE_STATE_PATH = "/api/player/state";
export const QUEUE_WS_PATH = "/api/player/ws";
export const QUEUE_TOKEN_STORAGE = "night-light-remote-token";

export type QueueSource = "library" | "deezer";
export type PreparationState = "pending" | "preparing" | "ready" | "error";

export interface QueueEntry {
  id: string;
  source: QueueSource;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  path: string | null;
  deezerId: string | null;
  isrc: string | null;
  coverUrl: string | null;
  previewUrl?: string | null;
  preparation: PreparationState;
  preparationError: string;
  addedBy?: string;
  ownerTag?: string;
  addedAt: number;
}

export interface QueuePlayback {
  status: "idle" | "playing" | "paused";
  positionSec: number;
  updatedAt: number;
  pausedByUser?: boolean;
}

export interface QueueState {
  version: 1;
  revision: number;
  /** File manuelle : prioritaire sur la file automatique. */
  queue: QueueEntry[];
  /** File automatique (radio), jouée seulement quand la file manuelle est vide. */
  autoQueue: QueueEntry[];
  current: QueueEntry | null;
  /** Vrai quand le morceau courant vient de la file automatique. */
  currentAuto: boolean;
  /** Faux quand l'utilisateur a coupé la radio automatique. */
  autoPlay: boolean;
  playback: QueuePlayback;
  updatedAt: number;
}

export type QueueEntryInput =
  | {
      autostart?: boolean;
      next?: boolean;
      source: "library";
      path: string;
      title: string;
      artist: string;
      album?: string;
      durationSec?: number;
      coverUrl?: string | null;
      previewUrl?: string | null;
      addedBy?: string;
    }
  | {
      autostart?: boolean;
      next?: boolean;
      source: "deezer";
      title: string;
      artist: string;
      album?: string;
      deezerId?: string | null;
      isrc?: string | null;
      durationSec?: number;
      coverUrl?: string | null;
      previewUrl?: string | null;
      addedBy?: string;
    };

export interface PlaybackReport {
  entryId: string;
  positionSec: number;
  status: "playing" | "paused" | "ended";
}

export type QueueLinkStatus = "connecting" | "open" | "offline" | "denied";

/** Erreur HTTP du serveur, avec le code pour distinguer 403 des autres échecs. */
export class QueueRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "QueueRequestError";
    this.status = status;
  }
}

/**
 * Récupère le jeton de la télécommande dans le fragment `#t=`, sinon dans
 * `sessionStorage`, le mémorise et retire le fragment de la barre d'adresse.
 *
 * Le fragment n'est jamais envoyé au serveur, mais on l'efface quand même de
 * l'écran pour qu'un voisin ne le lise pas par-dessus l'épaule.
 */
export function takeQueueToken(): string | undefined {
  const hash = location.hash.startsWith("#") ? location.hash.slice(1) : "";
  const params = new URLSearchParams(hash);
  const fromHash = params.get("t")?.trim() || params.get("g")?.trim() || undefined;
  let stored: string | undefined;
  try {
    stored =
      localStorage.getItem(QUEUE_TOKEN_STORAGE)?.trim() ||
      sessionStorage.getItem(QUEUE_TOKEN_STORAGE)?.trim() ||
      undefined;
  } catch {
    stored = undefined;
  }
  const token = fromHash ?? stored;
  if (token !== undefined) {
    try {
      localStorage.setItem(QUEUE_TOKEN_STORAGE, token);
    } catch {
      // Stockage indisponible : le jeton reste valable pour la page.
    }
    try {
      sessionStorage.setItem(QUEUE_TOKEN_STORAGE, token);
    } catch {
      // idem
    }
  }
  if (fromHash !== undefined) {
    history.replaceState(null, "", `${location.pathname}${location.search}`);
  }
  return token;
}

/** Adresse du WebSocket de la file : même origine que la page. */
export function queueSocketUrl(): string {
  const configured = import.meta.env.VITE_QUEUE_WS as string | undefined;
  if (typeof configured === "string" && configured.trim() !== "") return configured.trim();
  return socketUrl(QUEUE_WS_PATH);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function parseQueueEntry(raw: unknown): QueueEntry | null {
  if (!isRecord(raw)) return null;
  if (raw.source !== "library" && raw.source !== "deezer") return null;
  if (raw.preparation !== "pending" && raw.preparation !== "preparing" && raw.preparation !== "ready" && raw.preparation !== "error") {
    return null;
  }
  if (typeof raw.id !== "string" || raw.id === "") return null;
  if (typeof raw.title !== "string") return null;
  if (typeof raw.artist !== "string") return null;
  if (typeof raw.album !== "string") return null;
  if (!isFiniteNumber(raw.durationSec)) return null;
  if (!isNullableString(raw.path)) return null;
  if (!isNullableString(raw.deezerId)) return null;
  if (!isNullableString(raw.isrc)) return null;
  if (raw.coverUrl !== undefined && !isNullableString(raw.coverUrl)) return null;
  if (raw.previewUrl !== undefined && !isNullableString(raw.previewUrl)) return null;
  if (raw.addedBy !== undefined && typeof raw.addedBy !== "string") return null;
  if (raw.ownerTag !== undefined && typeof raw.ownerTag !== "string") return null;
  if (typeof raw.preparationError !== "string") return null;
  if (!isFiniteNumber(raw.addedAt)) return null;
  return {
    id: raw.id,
    source: raw.source,
    title: raw.title,
    artist: raw.artist,
    album: raw.album,
    durationSec: raw.durationSec,
    path: raw.path,
    deezerId: raw.deezerId,
    isrc: raw.isrc,
    coverUrl: typeof raw.coverUrl === "string" ? raw.coverUrl : null,
    previewUrl: typeof raw.previewUrl === "string" ? raw.previewUrl : null,
    preparation: raw.preparation,
    preparationError: raw.preparationError,
    addedBy: typeof raw.addedBy === "string" ? raw.addedBy : "",
    ownerTag: typeof raw.ownerTag === "string" ? raw.ownerTag : "",
    addedAt: raw.addedAt,
  };
}

function parseQueuePlayback(raw: unknown): QueuePlayback | null {
  if (!isRecord(raw)) return null;
  if (raw.status !== "idle" && raw.status !== "playing" && raw.status !== "paused") return null;
  if (!isFiniteNumber(raw.positionSec)) return null;
  if (!isFiniteNumber(raw.updatedAt)) return null;
  return {
    status: raw.status,
    positionSec: raw.positionSec,
    updatedAt: raw.updatedAt,
    pausedByUser: raw.pausedByUser === true,
  };
}

/**
 * Valide strictement un état de file reçu du serveur.
 *
 * Toute forme inattendue est rejetée (`null`) plutôt que devinée : un client
 * ne doit jamais afficher ni jouer un état à moitié compris.
 */
export function parseQueueState(raw: unknown): QueueState | null {
  if (!isRecord(raw)) return null;
  if (raw.version !== 1) return null;
  if (!Number.isInteger(raw.revision) || (raw.revision as number) < 0) return null;
  if (!Array.isArray(raw.queue)) return null;
  const queue: QueueEntry[] = [];
  for (const item of raw.queue) {
    const entry = parseQueueEntry(item);
    if (entry === null) return null;
    queue.push(entry);
  }
  let current: QueueEntry | null = null;
  if (raw.current !== null) {
    current = parseQueueEntry(raw.current);
    if (current === null) return null;
  }
  const autoQueue: QueueEntry[] = [];
  if (raw.autoQueue !== undefined) {
    if (!Array.isArray(raw.autoQueue)) return null;
    for (const item of raw.autoQueue) {
      const entry = parseQueueEntry(item);
      if (entry === null) return null;
      autoQueue.push(entry);
    }
  }
  if (raw.currentAuto !== undefined && typeof raw.currentAuto !== "boolean") return null;
  if (raw.autoPlay !== undefined && typeof raw.autoPlay !== "boolean") return null;
  const playback = parseQueuePlayback(raw.playback);
  if (playback === null) return null;
  if (!isFiniteNumber(raw.updatedAt)) return null;
  return {
    version: 1,
    revision: raw.revision as number,
    queue,
    autoQueue,
    current,
    currentAuto: raw.currentAuto === true,
    autoPlay: raw.autoPlay !== false,
    playback,
    updatedAt: raw.updatedAt,
  };
}

function normalizedToken(token: string | undefined): string | undefined {
  const trimmed = token?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === "") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function errorMessage(payload: unknown, status: number): string {
  if (isRecord(payload) && typeof payload.detail === "string" && payload.detail !== "") {
    return payload.detail;
  }
  return `Le serveur a refusé la requête (${status}).`;
}

const OWNER_STORAGE = "night-light-owner-id";
let memoryOwnerId: string | undefined;

function newOwnerId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `owner-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** Identifiant anonyme de ce navigateur, pour annuler ses propres ajouts. */
export function queueOwnerId(): string {
  try {
    const stored = localStorage.getItem(OWNER_STORAGE)?.trim();
    if (stored !== undefined && stored !== "") return stored;
    const fresh = newOwnerId();
    localStorage.setItem(OWNER_STORAGE, fresh);
    return fresh;
  } catch {
    // Stockage bloqué : un identifiant par page, jamais partagé entre invités.
    memoryOwnerId ??= newOwnerId();
    return memoryOwnerId;
  }
}

function ownerHeaders(): Record<string, string> {
  return { "X-Nightlight-Owner": queueOwnerId() };
}

async function requestQueue(
  path: string,
  method: string,
  body: unknown,
  token: string | undefined,
  keepalive = false,
): Promise<QueueState> {
  const headers: Record<string, string> = { ...ownerHeaders() };
  const bearer = normalizedToken(token);
  if (bearer !== undefined) headers.Authorization = `Bearer ${bearer}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const init: RequestInit = { method, headers };
  if (keepalive) init.keepalive = true;
  if (body !== undefined) init.body = JSON.stringify(body);
  const response = await fetch(apiUrl(path), init);
  const payload = await readJson(response);
  if (!response.ok) throw new QueueRequestError(errorMessage(payload, response.status), response.status);
  const state = parseQueueState(payload);
  if (state === null) throw new Error("État de file invalide reçu du serveur.");
  return state;
}

export function fetchQueueState(token?: string): Promise<QueueState> {
  return requestQueue(QUEUE_STATE_PATH, "GET", undefined, token);
}

export function addQueueEntry(input: QueueEntryInput, token?: string): Promise<QueueState> {
  return requestQueue("/api/player/queue/entries", "POST", input, token);
}

export function removeQueueEntry(id: string, token?: string): Promise<QueueState> {
  return requestQueue(`/api/player/queue/entries/${encodeURIComponent(id)}`, "DELETE", undefined, token);
}

export interface GuestSummary {
  owner: string;
  name: string;
  count: number;
  blocked: boolean;
}

export async function fetchGuests(token?: string): Promise<GuestSummary[]> {
  const headers: Record<string, string> = { ...ownerHeaders() };
  const bearer = normalizedToken(token);
  if (bearer !== undefined) headers.Authorization = `Bearer ${bearer}`;
  const response = await fetch(apiUrl("/api/player/guests"), { headers, cache: "no-store" });
  if (!response.ok) return [];
  const payload = (await response.json()) as { guests?: unknown };
  if (!Array.isArray(payload.guests)) return [];
  return payload.guests.filter(
    (guest): guest is GuestSummary =>
      typeof guest === "object" &&
      guest !== null &&
      typeof (guest as GuestSummary).owner === "string" &&
      typeof (guest as GuestSummary).name === "string" &&
      typeof (guest as GuestSummary).count === "number",
  );
}

export function clearGuestQueue(owner: string, token?: string): Promise<QueueState> {
  return requestQueue(
    `/api/player/guests/${encodeURIComponent(owner)}/queue`,
    "DELETE",
    undefined,
    token,
  );
}

export async function blockGuest(
  owner: string,
  blocked: boolean,
  token?: string,
): Promise<void> {
  await requestQueueJson(
    `/api/player/guests/${encodeURIComponent(owner)}/block`,
    "POST",
    { blocked },
    token,
  );
}

async function requestQueueJson(
  path: string,
  method: string,
  body: unknown,
  token: string | undefined,
): Promise<unknown> {
  const headers: Record<string, string> = { ...ownerHeaders() };
  const bearer = normalizedToken(token);
  if (bearer !== undefined) headers.Authorization = `Bearer ${bearer}`;
  headers["Content-Type"] = "application/json";
  const response = await fetch(apiUrl(path), {
    method,
    headers,
    body: JSON.stringify(body),
  });
  const payload = await readJson(response);
  if (!response.ok) throw new QueueRequestError(errorMessage(payload, response.status), response.status);
  return payload;
}

/** Annule son propre ajout pendant la fenêtre de 60 s. */
export function removeOwnQueueEntry(id: string, token?: string): Promise<QueueState> {
  return requestQueue(
    `/api/player/queue/entries/${encodeURIComponent(id)}/mine`,
    "DELETE",
    undefined,
    token,
  );
}

export function moveQueueEntry(id: string, index: number, token?: string): Promise<QueueState> {
  return requestQueue(`/api/player/queue/entries/${encodeURIComponent(id)}/move`, "POST", { index }, token);
}

export function playQueueEntry(id: string, token?: string): Promise<QueueState> {
  return requestQueue(`/api/player/queue/entries/${encodeURIComponent(id)}/play`, "POST", undefined, token);
}

export function nextQueue(token?: string): Promise<QueueState> {
  return requestQueue("/api/player/queue/next", "POST", undefined, token);
}

export function setQueuePaused(paused: boolean, token?: string): Promise<QueueState> {
  return requestQueue("/api/player/queue/pause", "POST", { paused }, token);
}

export function clearQueue(token?: string): Promise<QueueState> {
  return requestQueue("/api/player/queue/clear", "POST", undefined, token);
}

export function reportPlayback(
  report: PlaybackReport,
  token?: string,
  keepalive = false,
): Promise<QueueState> {
  return requestQueue("/api/player/playback", "POST", report, token, keepalive);
}

export interface QueueLinkOptions {
  token?: string;
  /** Demande au serveur un tick à ~30 Hz pour garder le show actif en arrière-plan. */
  stageFrames?: boolean;
  /** Appelé quand le serveur refuse le jeton (code de fermeture 1008). */
  onAuthError?: (code: number) => void;
}

/**
 * Lien WebSocket en lecture seule vers la file serveur.
 *
 * Se reconnecte seul avec un délai exponentiel (400 ms plafonné à 5 s) ; le
 * jeton, s'il existe, voyage dans la première trame `auth`, jamais dans l'URL.
 */
const QUEUE_HEARTBEAT_MS = 10_000;
const QUEUE_STALE_MS = 25_000;

export class QueueLink {
  private readonly token: string | undefined;
  private readonly stageFrames: boolean;
  private readonly authErrorHandler: ((code: number) => void) | undefined;
  private socket: WebSocket | null = null;
  private stateHandler: ((state: QueueState) => void) | null = null;
  private statusHandler: ((status: QueueLinkStatus) => void) | null = null;
  private status: QueueLinkStatus = "connecting";
  private closed = false;
  private retry = 0;
  private retryTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private lastState: QueueState | null = null;
  private lastMessageAt = 0;
  private readonly handleOnline = (): void => this.reconnectIfNeeded();
  private readonly handleVisibility = (): void => {
    if (typeof document === "undefined" || document.visibilityState !== "visible") return;
    const stale = Date.now() - this.lastMessageAt > QUEUE_STALE_MS;
    if (stale || this.socket === null || this.socket.readyState !== 1) this.reconnectNow();
  };

  constructor(options: QueueLinkOptions = {}) {
    this.token = normalizedToken(options.token);
    this.stageFrames = options.stageFrames === true;
    this.authErrorHandler = options.onAuthError;
    this.bindLifecycle();
    this.connect();
  }

  onState(handler: (state: QueueState) => void): void {
    this.stateHandler = handler;
  }

  onStatus(handler: (status: QueueLinkStatus) => void): void {
    this.statusHandler = handler;
    handler(this.status);
  }

  close(): void {
    this.closed = true;
    this.unbindLifecycle();
    this.stopHeartbeat();
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.socket?.close();
    this.socket = null;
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
      if (Date.now() - this.lastMessageAt > QUEUE_STALE_MS) {
        this.reconnectNow();
        return;
      }
      try {
        socket.send(JSON.stringify({ type: "ping" }));
      } catch {
        this.reconnectNow();
      }
    }, QUEUE_HEARTBEAT_MS);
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

  private setStatus(status: QueueLinkStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.statusHandler?.(status);
  }

  private connect(): void {
    if (this.closed) return;
    try {
      const baseUrl = queueSocketUrl();
      const socket = new WebSocket(
        this.stageFrames ? `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}frames=1` : baseUrl,
      );
      this.socket = socket;
      socket.addEventListener("open", () => {
        if (this.socket !== socket) return;
        if (this.token !== undefined) {
          socket.send(JSON.stringify({ type: "auth", token: this.token }));
        }
        this.retry = 0;
        this.lastMessageAt = Date.now();
        this.setStatus("open");
        this.startHeartbeat();
      });
      socket.addEventListener("message", (event: MessageEvent<unknown>) => {
        if (this.socket !== socket) return;
        this.lastMessageAt = Date.now();
        if (typeof event.data !== "string") return;
        this.receive(event.data);
      });
      const drop = (event: CloseEvent): void => {
        if (this.socket !== socket) return;
        this.socket = null;
        this.stopHeartbeat();
        this.setStatus("offline");
        if (event.code === 1008) {
          // Jeton refusé : inutile de marteler le serveur, il faut rescanner.
          // On annule aussi toute reconnexion déjà armée pour ne jamais boucler.
          this.closed = true;
          this.unbindLifecycle();
          this.setStatus("denied");
          if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
          this.retryTimer = null;
          this.authErrorHandler?.(1008);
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

  private receive(data: string): void {
    let message: unknown;
    try {
      message = JSON.parse(data) as unknown;
    } catch {
      return;
    }
    if (!isRecord(message)) return;
    if (message.type === "frame") {
      tickStageFrames();
      return;
    }
    if (message.type === "playback") {
      const playback = parseQueuePlayback(message.playback);
      if (
        playback === null ||
        this.lastState === null ||
        !isFiniteNumber(message.revision) ||
        message.revision < this.lastState.revision
      ) {
        return;
      }
      const state: QueueState = {
        ...this.lastState,
        revision: message.revision,
        updatedAt: isFiniteNumber(message.updatedAt)
          ? message.updatedAt
          : this.lastState.updatedAt,
        playback,
      };
      this.lastState = state;
      this.stateHandler?.(state);
      return;
    }
    if (message.type !== "state") return;
    const state = parseQueueState(message.state);
    if (state === null) return;
    this.lastState = state;
    this.stateHandler?.(state);
  }
}


export interface DeezerPlaylist {
  id: string;
  title: string;
  trackCount: number;
  coverUrl: string | null;
  owner: string;
  owned: boolean;
}

export interface DeezerPlaylistTrack {
  deezerId: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  coverUrl: string | null;
  isrc: string | null;
  previewUrl?: string | null;
  explicit?: boolean;
}

async function requestPage<T>(
  path: string,
  token: string | undefined,
): Promise<{ items: T[]; total: number }> {
  const headers: Record<string, string> = { ...ownerHeaders() };
  const bearer = normalizedToken(token);
  if (bearer !== undefined) headers.Authorization = `Bearer ${bearer}`;
  const response = await fetch(apiUrl(path), { headers, cache: "no-store" });
  const payload = await readJson(response);
  if (!response.ok) throw new QueueRequestError(errorMessage(payload, response.status), response.status);
  if (!isRecord(payload) || !Array.isArray(payload.items)) {
    throw new Error("Réponse du serveur invalide.");
  }
  const total = isFiniteNumber(payload.total) ? payload.total : payload.items.length;
  return { items: payload.items as T[], total };
}

/** Playlists Deezer de l'utilisateur connecté (cookie ARL côté serveur). */
export async function fetchPlaylists(token?: string, refresh = false): Promise<DeezerPlaylist[]> {
  const path = refresh ? "/api/player/playlists?refresh=1" : "/api/player/playlists";
  const page = await requestPage<DeezerPlaylist>(path, token);
  return page.items;
}

export interface PlaylistTracksPage {
  items: DeezerPlaylistTrack[];
  total: number;
  offset: number;
  limit: number;
}

/** Page de morceaux d'une playlist Deezer, avec le total pour la pagination. */
export async function fetchPlaylistTracks(
  playlistId: string,
  limit = 100,
  offset = 0,
  token?: string,
): Promise<PlaylistTracksPage> {
  const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  const page = await requestPage<DeezerPlaylistTrack>(
    `/api/player/playlists/${encodeURIComponent(playlistId)}/tracks?${query.toString()}`,
    token,
  );
  return { items: page.items, total: page.total, offset, limit };
}

/** Toute une playlist Deezer en un seul appel serveur. */
export async function fetchPlaylistAllTracks(
  playlistId: string,
  limit = 5000,
  token?: string,
): Promise<PlaylistTracksPage> {
  const query = new URLSearchParams({ limit: String(limit) });
  const page = await requestPage<DeezerPlaylistTrack>(
    `/api/player/playlists/${encodeURIComponent(playlistId)}/tracks/all?${query.toString()}`,
    token,
  );
  return { items: page.items, total: page.total, offset: 0, limit };
}

export interface BulkQueueInput {
  entries: QueueEntryInput[];
  shuffle?: boolean;
  play?: boolean;
  replace?: boolean;
  autostart?: boolean;
}

/** Ajout groupé : playlist entière, éventuellement mélangée et lancée. */
export function addQueueEntriesBulk(input: BulkQueueInput, token?: string): Promise<QueueState> {
  return requestQueue("/api/player/queue/entries/bulk", "POST", input, token);
}


/** Vide la file automatique sans toucher à la file manuelle. */
export function clearAutoQueue(token?: string): Promise<QueueState> {
  return requestQueue("/api/player/queue/auto/clear", "POST", undefined, token);
}

/** Active ou coupe la radio automatique. */
export function setAutoPlay(enabled: boolean, token?: string): Promise<QueueState> {
  return requestQueue("/api/player/queue/auto", "POST", { enabled }, token);
}
