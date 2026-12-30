/**
 * Télécommande de lecture : mini-lecteur toujours visible, panneau Lecture,
 * file d'attente gestuelle, recherche instantanée bibliothèque et Deezer.
 *
 * Le serveur est la source de vérité : cet écran affiche le `QueueState` reçu
 * par le WebSocket et n'écrit que par les appels REST du contrat partagé.
 * Les gestes (glissement, poignée de réordonnancement) ne sont qu'une couche
 * tactile par-dessus les mêmes actions, toujours doublées de boutons.
 */

import { apiBase, apiUrl } from "../shared/apiBase";
import { displayRemoteUrl, fetchGuestQrUrl, fetchGuestTicket } from "../shared/remote-ticket";
import {
  QueueLink,
  QueueRequestError,
  addQueueEntry,
  addQueueEntriesBulk,
  clearAutoQueue,
  clearQueue,
  fetchPlaylistAllTracks,
  fetchPlaylistTracks,
  fetchPlaylists,
  fetchQueueState,
  moveQueueEntry,
  nextQueue,
  removeOwnQueueEntry,
  fetchGuests,
  clearGuestQueue,
  blockGuest,
  playQueueEntry,
  removeQueueEntry,
  setAutoPlay,
  setQueuePaused,
  type DeezerPlaylist,
  type DeezerPlaylistTrack,
  type PreparationState,
  type QueueEntry,
  type QueueEntryInput,
  type QueueLinkStatus,
  type QueueState,
} from "../shared/queue";

export type RemoteRole = "operator" | "guest";
export type AccessFailure = "forbidden" | "expired";

interface PlayerOptions {
  token: string | undefined;
  onStatus: (status: QueueLinkStatus) => void;
  role: RemoteRole;
  ownerTag?: string;
  onAuthError?: (reason: AccessFailure) => void;
}

interface LibraryTrack {
  path: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  coverUrl: string;
  previewUrl?: string | null;
}

interface DeezerTrack {
  deezerId: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  coverUrl: string | null;
  previewUrl?: string | null;
  explicit?: boolean;
}

type ResultItem =
  | { kind: "library"; key: string; track: LibraryTrack }
  | { kind: "deezer"; key: string; track: DeezerTrack };

interface AlbumCard {
  kind: "album";
  id: string;
  title: string;
  artist: string;
  coverUrl: string | null;
  trackCount: number;
}

interface ArtistCard {
  kind: "artist";
  id: string;
  name: string;
  coverUrl: string | null;
}

interface PlaylistCard {
  kind: "playlist";
  id: string;
  title: string;
  owner: string;
  coverUrl: string | null;
  trackCount: number;
}

type CollectionCard = AlbumCard | ArtistCard | PlaylistCard;

const PREPARATION_LABELS: Record<PreparationState, string> = {
  pending: "En attente",
  preparing: "Préparation",
  ready: "Prêt",
  error: "Erreur",
};

const SEARCH_DEBOUNCE_MS = 200;
const SEARCH_PAGE_SIZE = 20;
const SWIPE_THRESHOLD = 72;
const TOAST_MS = 3600;
const TOAST_UNDO_MS = 5500;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`Élément manquant dans la page : #${id}`);
  return node as T;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message !== "" ? error.message : "Action impossible.";
}

class LibraryUnavailableError extends Error {
  constructor() {
    super("Bibliothèque indisponible.");
    this.name = "LibraryUnavailableError";
  }
}

async function responseDetail(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as { detail?: unknown };
    return typeof payload.detail === "string" ? payload.detail : "";
  } catch {
    return "";
  }
}

function isAuthFailure(error: unknown): boolean {
  return (
    error instanceof QueueRequestError &&
    error.status === 403 &&
    error.message === "Accès refusé."
  );
}

function vibrate(pattern: number | number[]): void {
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    navigator.vibrate(pattern);
  }
}

function hashHue(text: string): number {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0;
  }
  return hash % 360;
}

function initials(title: string): string {
  const words = title
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word !== "");
  if (words.length === 0) return "♪";
  const letters = words.slice(0, 2).map((word) => word[0] ?? "");
  return letters.join("").toUpperCase();
}

/** Gammes de pochettes : dégradés francs, esprit Deezer. */
const ART_PALETTES: ReadonlyArray<readonly [string, string]> = [
  ["#7c3aed", "#ec4899"],
  ["#2563eb", "#06b6d4"],
  ["#f97316", "#ec4899"],
  ["#10b981", "#0ea5e9"],
  ["#f59e0b", "#ef4444"],
  ["#8b5cf6", "#3b82f6"],
  ["#db2777", "#f97316"],
  ["#14b8a6", "#8b5cf6"],
];

function libraryCoverPath(path: string): string {
  return `/api/library/cover?path=${encodeURIComponent(path)}`;
}

/**
 * Ramène une URL de pochette vers un chemin d'API local autorisé.
 *
 * Les URL absolues du même hôte sont ramenées à `/api/...` ; les images du CDN
 * Deezer passent par le proxy serveur (jamais un accès direct depuis le
 * téléphone, et jamais une URL refusée en 403 à l'ajout). Les autres URL
 * externes sont laissées telles quelles pour l'affichage opérateur seulement.
 */
function normalizeCoverUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const base = apiBase();
  if (trimmed.startsWith("/api/")) return trimmed;
  if (base !== "" && trimmed.startsWith(`${base}/api/`)) return trimmed.slice(base.length);
  try {
    const parsed = new URL(trimmed, location.href);
    if (parsed.origin === location.origin) {
      let path = parsed.pathname + parsed.search;
      if (base !== "" && path.startsWith(`${base}/api/`)) path = path.slice(base.length);
      return path.startsWith("/api/") ? path : null;
    }
    if (
      parsed.protocol === "https:" &&
      parsed.username === "" &&
      parsed.password === "" &&
      /(^|\.)dzcdn\.net$/i.test(parsed.hostname)
    ) {
      return `/api/player/cover?url=${encodeURIComponent(trimmed)}`;
    }
  } catch {
    return null;
  }
  return trimmed;
}

/** URL d'affichage d'une pochette, préfixée par la base publique si besoin. */
function displayCoverUrl(raw: string | null | undefined): string | null {
  const normalized = normalizeCoverUrl(raw);
  if (normalized === null) return null;
  if (normalized.startsWith("/api/")) return apiUrl(normalized);
  return normalized;
}

/** Pochette envoyée au serveur : jamais une URL externe pour un invité. */
function sendableCoverUrl(raw: string | null | undefined, isGuest: boolean): string | null {
  const normalized = normalizeCoverUrl(raw);
  if (normalized === null) return null;
  if (normalized.startsWith("/api/")) return normalized;
  return isGuest ? null : normalized;
}

/**
 * Peint une vignette : la vraie pochette si elle existe, sinon repli
 * typographique déterministe. Une image en erreur est retirée sans bruit.
 */
function paintArt(node: HTMLElement, title: string, artist: string, coverUrl?: string | null): void {
  const seed = `${title}|${artist}`;
  const [light, dark] = ART_PALETTES[hashHue(seed) % ART_PALETTES.length] ?? ["#7c3aed", "#ec4899"];
  node.textContent = initials(title);
  node.style.background = `linear-gradient(135deg, ${light}, ${dark})`;
  node.querySelectorAll("img").forEach((image) => image.remove());
  const src = displayCoverUrl(coverUrl);
  if (src === null) return;
  const image = document.createElement("img");
  image.className = "rm-art-img";
  image.alt = "";
  image.loading = "lazy";
  image.decoding = "async";
  image.src = src;
  image.addEventListener("error", () => image.remove());
  node.append(image);
}

function entryCoverSource(entry: QueueEntry): string | null {
  const raw = normalizeCoverUrl(entry.coverUrl);
  if (raw !== null && (raw.startsWith("/api/") || !raw.startsWith("http"))) return raw;
  if (entry.source === "library" && entry.path !== null && entry.path !== "") {
    return libraryCoverPath(entry.path);
  }
  return raw;
}

function authHeaders(token: string | undefined): HeadersInit {
  return token === undefined || token === "" ? {} : { Authorization: `Bearer ${token}` };
}

function isLibraryTrack(raw: unknown): raw is LibraryTrack {
  if (typeof raw !== "object" || raw === null) return false;
  const item = raw as Record<string, unknown>;
  return (
    typeof item.path === "string" &&
    typeof item.title === "string" &&
    typeof item.artist === "string"
  );
}

function isDeezerTrack(raw: unknown): raw is DeezerTrack {
  if (typeof raw !== "object" || raw === null) return false;
  const item = raw as Record<string, unknown>;
  return typeof item.deezerId === "string" && typeof item.title === "string";
}

function entryIdentity(entry: QueueEntry): string {
  if (entry.source === "library") return `library:${entry.path ?? ""}`;
  if (entry.deezerId !== null && entry.deezerId !== "") return `deezer:${entry.deezerId}`;
  return `text:${entry.title.trim().toLowerCase()}|${entry.artist.trim().toLowerCase()}`;
}

function inputForEntry(entry: QueueEntry, isGuest: boolean): QueueEntryInput {
  const coverUrl = sendableCoverUrl(entryCoverSource(entry), isGuest);
  if (entry.source === "library") {
    return {
      source: "library",
      path: entry.path ?? "",
      title: entry.title,
      artist: entry.artist,
      album: entry.album,
      durationSec: entry.durationSec,
      coverUrl,
      previewUrl: entry.previewUrl ?? null,
      ...(entry.addedBy === undefined || entry.addedBy === "" ? {} : { addedBy: entry.addedBy }),
    };
  }
  return {
    source: "deezer",
    title: entry.title,
    artist: entry.artist,
    album: entry.album,
    deezerId: entry.deezerId,
    isrc: entry.isrc,
    durationSec: entry.durationSec,
    coverUrl,
    previewUrl: entry.previewUrl ?? null,
    ...(entry.addedBy === undefined || entry.addedBy === "" ? {} : { addedBy: entry.addedBy }),
  };
}

function inputForResult(item: ResultItem, addedBy: string, isGuest: boolean): QueueEntryInput {
  if (item.kind === "library") {
    const coverUrl = sendableCoverUrl(item.track.coverUrl, isGuest);
    return {
      source: "library",
      path: item.track.path,
      title: item.track.title,
      artist: item.track.artist,
      album: item.track.album,
      durationSec: item.track.durationSec,
      coverUrl,
      previewUrl: item.track.previewUrl ?? null,
      ...(addedBy === "" ? {} : { addedBy }),
    };
  }
  return {
    source: "deezer",
    title: item.track.title,
    artist: item.track.artist,
    album: item.track.album,
    deezerId: item.track.deezerId,
    durationSec: item.track.durationSec,
    coverUrl: sendableCoverUrl(item.track.coverUrl, isGuest),
    previewUrl: item.track.previewUrl ?? null,
    ...(addedBy === "" ? {} : { addedBy }),
  };
}

function resultIdentity(item: ResultItem): string {
  if (item.kind === "library") return `library:${item.track.path}`;
  return `deezer:${item.track.deezerId}`;
}

/**
 * Propriété d'un morceau : l'identifiant serveur `ownerTag` quand les deux
 * côtés en ont un, sinon le repli historique sur le pseudo `addedBy`.
 */
export function isOwnQueueEntry(
  entry: Pick<QueueEntry, "ownerTag" | "addedBy">,
  ownerTag: string,
  nickname: string,
): boolean {
  const tag = (entry.ownerTag ?? "").trim();
  if (ownerTag !== "" && tag !== "") return tag === ownerTag;
  const name = nickname.trim().toLowerCase();
  return name !== "" && (entry.addedBy ?? "").trim().toLowerCase() === name;
}

function icon(kind: "play" | "pause" | "next" | "add" | "remove" | "handle"): string {
  if (kind === "play") {
    return '<svg class="rm-play-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg><svg class="rm-pause-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>';
  }
  if (kind === "pause") {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>';
  }
  if (kind === "next") {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5v14l8-7zM16 5h2v14h-2z"/></svg>';
  }
  if (kind === "add") {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z"/></svg>';
  }
  if (kind === "remove") {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.4 5l5.6 5.6L17.6 5 19 6.4 13.4 12 19 17.6 17.6 19 12 13.4 6.4 19 5 17.6 10.6 12 5 6.4z"/></svg>';
  }
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5h2v2H9zM13 5h2v2h-2zM9 11h2v2H9zM13 11h2v2h-2zM9 17h2v2H9zM13 17h2v2h-2z"/></svg>';
}

function makeIconButton(
  label: string,
  ariaLabel: string,
  kind: "play" | "pause" | "next" | "add" | "remove" | "handle",
  className = "",
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `rm-icon-btn${className === "" ? "" : ` ${className}`}`;
  button.setAttribute("aria-label", ariaLabel);
  button.title = ariaLabel;
  button.innerHTML = icon(kind);
  button.dataset.label = label;
  return button;
}

export function initPlayer({ token, onStatus, role, ownerTag = "", onAuthError }: PlayerOptions): void {
  const isGuest = role === "guest";
  /* -------------------------------------------------------------- éléments */
  const mini = el<HTMLElement>("rm-mini");
  const miniOpen = el<HTMLButtonElement>("rm-mini-open");
  const miniArt = el<HTMLElement>("rm-mini-art");
  const miniTitle = el<HTMLElement>("rm-mini-title");
  const miniArtist = el<HTMLElement>("rm-mini-artist");
  const miniPause = el<HTMLButtonElement>("rm-mini-pause");
  const miniNext = el<HTMLButtonElement>("rm-mini-next");
  const miniProgressFill = el<HTMLElement>("rm-mini-progress-fill");

  const nowPanel = el<HTMLElement>("rm-panel-listen");
  const nowArt = el<HTMLElement>("rm-now-art");
  const nowTitle = el<HTMLElement>("rm-now-title");
  const nowArtist = el<HTMLElement>("rm-now-artist");
  const progress = el<HTMLElement>("rm-progress");
  const progressFill = el<HTMLElement>("rm-progress-fill");
  const positionLabel = el<HTMLElement>("rm-position");
  const durationLabel = el<HTMLElement>("rm-duration");
  const pauseButton = el<HTMLButtonElement>("rm-pause");
  const nextButton = el<HTMLButtonElement>("rm-next");
  const upnextList = el<HTMLUListElement>("rm-upnext");
  const upnextEmpty = el<HTMLElement>("rm-upnext-empty");
  const upnextOpen = el<HTMLButtonElement>("rm-upnext-open");

  const queuePanel = el<HTMLElement>("rm-panel-queue");
  const queueCount = el<HTMLElement>("rm-queue-count");
  const queueList = el<HTMLUListElement>("rm-queue-list");
  const queueEmpty = el<HTMLElement>("rm-queue-empty");
  const queueEmptyWrap = el<HTMLElement>("rm-queue-empty-wrap");
  const queueEmptyAdd = el<HTMLButtonElement>("rm-queue-empty-add");
  const clearButton = el<HTMLButtonElement>("rm-clear");
  const autoList = el<HTMLUListElement>("rm-auto-list");
  const autoEmpty = el<HTMLElement>("rm-auto-empty");
  const autoToggle = el<HTMLButtonElement>("rm-auto-toggle");
  const autoClear = el<HTMLButtonElement>("rm-auto-clear");
  const upnextLabel = el<HTMLElement>("rm-upnext-label");

  const searchForm = el<HTMLFormElement>("rm-search-form");
  const searchQuery = el<HTMLInputElement>("rm-search-query");
  const searchSpinner = el<HTMLElement>("rm-search-spinner");
  const searchClear = el<HTMLButtonElement>("rm-search-clear");
  const searchMessage = el<HTMLElement>("rm-search-msg");
  const librarySection = el<HTMLElement>("rm-lib-section");
  const libraryResults = el<HTMLUListElement>("rm-lib-results");
  const libraryEmpty = el<HTMLElement>("rm-lib-empty");
  const deezerSection = el<HTMLElement>("rm-deezer-section");
  const deezerLabel = el<HTMLElement>("rm-deezer-label");
  const deezerResults = el<HTMLUListElement>("rm-deezer-results");
  const searchMore = el<HTMLButtonElement>("rm-search-more");
  const deezerMore = el<HTMLButtonElement>("rm-deezer-more");
  const libMore = el<HTMLButtonElement>("rm-lib-more");
  const albumsMore = el<HTMLButtonElement>("rm-albums-more");
  const artistsMore = el<HTMLButtonElement>("rm-artists-more");
  const playlistsSearchMore = el<HTMLButtonElement>("rm-playlists-search-more");
  const recentSection = el<HTMLElement>("rm-recent-section");
  const recentChips = el<HTMLElement>("rm-recent-chips");
  const recentClear = el<HTMLButtonElement>("rm-recent-clear");
  const albumsSection = el<HTMLElement>("rm-albums-section");
  const albumsResults = el<HTMLUListElement>("rm-albums-results");
  const artistsSection = el<HTMLElement>("rm-artists-section");
  const artistsResults = el<HTMLUListElement>("rm-artists-results");
  const playlistsSearchSection = el<HTMLElement>("rm-playlists-search-section");
  const playlistsSearchResults = el<HTMLUListElement>("rm-playlists-search-results");

  const addTabSearch = el<HTMLButtonElement>("rm-add-tab-search");
  const addTabPlaylists = el<HTMLButtonElement>("rm-add-tab-playlists");
  const searchView = el<HTMLElement>("rm-search-view");
  const playlistsView = el<HTMLElement>("rm-playlists-view");
  const playlistListSection = el<HTMLElement>("rm-playlist-list-section");
  const playlistDetail = el<HTMLElement>("rm-playlist-detail");
  const playlistList = el<HTMLUListElement>("rm-playlist-list");
  const playlistsMessage = el<HTMLElement>("rm-playlists-msg");
  const playlistsEmpty = el<HTMLElement>("rm-playlists-empty");
  const playlistsRefresh = el<HTMLButtonElement>("rm-playlists-refresh");
  const playlistBack = el<HTMLButtonElement>("rm-playlist-back");
  const playlistAddAll = el<HTMLButtonElement>("rm-playlist-add-all");
  const playlistShuffle = el<HTMLButtonElement>("rm-playlist-shuffle");
  const playlistMore = el<HTMLButtonElement>("rm-playlist-more");
  const collectionArt = el<HTMLElement>("rm-collection-art");
  const playlistTitle = el<HTMLElement>("rm-playlist-title");
  const playlistMeta = el<HTMLElement>("rm-playlist-meta");
  const playlistLoading = el<HTMLElement>("rm-playlist-loading");
  const playlistLoadingText = el<HTMLElement>("rm-playlist-loading-text");
  const playlistMessage = el<HTMLElement>("rm-playlist-msg");
  const playlistTracksEl = el<HTMLUListElement>("rm-playlist-tracks");

  const navIndicator = el<HTMLElement>("rm-nav-indicator");
  const ownedBanner = el<HTMLElement>("rm-owned");
  const ownedText = el<HTMLElement>("rm-owned-text");
  const queueMineButton = el<HTMLButtonElement>("rm-queue-mine");
  const explicitToggle = el<HTMLButtonElement>("rm-explicit-toggle");
  const copyLinkButton = el<HTMLButtonElement>("rm-copy-link");
  const onboard = el<HTMLElement>("rm-onboard");
  const nicknameInput = el<HTMLInputElement>("rm-nickname");
  const toast = el<HTMLElement>("rm-toast");
  const toastText = el<HTMLElement>("rm-toast-text");
  const toastAction = el<HTMLButtonElement>("rm-toast-action");

  let state: QueueState | null = null;
  const pendingAdds = new Set<string>();
  let lastCurrentId: string | null = null;
  let lastNowSignature = "";
  let lastUpnextSignature = "";
  let lastQueueSignature = "";
  let queueDragging = false;
  let queueRefreshPending = false;
  let queueRenderLimit = 200;
  let queueMoreObserver: IntersectionObserver | null = null;
  let toastTimer: number | null = null;
  let toastHandler: (() => void) | null = null;
  let progressBase = 0;
  let progressAt = performance.now();
  let progressPlaying = false;
  let progressDuration = 0;
  let previewAudio: HTMLAudioElement | null = null;
  let previewButton: HTMLButtonElement | null = null;
  let libraryAvailable = true;
  const OWN_ENTRIES_KEY = "night-light-own-entries";
  const OWN_WINDOW_MS = 60_000;
  const ownEntries = new Map<string, number>();
  try {
    const raw = localStorage.getItem(OWN_ENTRIES_KEY);
    if (raw !== null) {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed === "object" && parsed !== null) {
        for (const [id, at] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof at === "number" && Date.now() - at <= OWN_WINDOW_MS) ownEntries.set(id, at);
        }
      }
    }
  } catch {
    // Stockage indisponible : pas de suivi local des ajouts récents.
  }
  let hideExplicit = false;
  try {
    hideExplicit = localStorage.getItem("night-light-hide-explicit") === "1";
  } catch {
    hideExplicit = false;
  }
  let showMine = false;
  try {
    showMine = localStorage.getItem("night-light-show-mine") === "1";
  } catch {
    showMine = false;
  }

  function applyExplicitFilter(): void {
    document.body.classList.toggle("rm-hide-explicit", hideExplicit);
    explicitToggle.setAttribute("aria-pressed", String(hideExplicit));
    explicitToggle.textContent = hideExplicit
      ? "Sans explicite : activé"
      : "Sans explicite : désactivé";
    explicitToggle.title = hideExplicit
      ? "Les morceaux explicites sont masqués et exclus des ajouts groupés"
      : "Afficher les morceaux explicites";
  }

  function saveOwnEntries(): void {
    try {
      localStorage.setItem(OWN_ENTRIES_KEY, JSON.stringify(Object.fromEntries(ownEntries)));
    } catch {
      // Stockage indisponible : le suivi reste en mémoire pour la session.
    }
  }

  function pruneOwnEntries(): boolean {
    const now = Date.now();
    let changed = false;
    for (const [id, at] of ownEntries) {
      if (now - at > OWN_WINDOW_MS) {
        ownEntries.delete(id);
        changed = true;
      }
    }
    if (changed) saveOwnEntries();
    return changed;
  }

  function rememberOwnEntries(ids: Iterable<string>): void {
    if (!isGuest) return;
    pruneOwnEntries();
    const now = Date.now();
    let changed = false;
    for (const id of ids) {
      if (ownEntries.has(id)) continue;
      ownEntries.set(id, now);
      changed = true;
    }
    if (changed) saveOwnEntries();
  }

  function rememberOwnEntry(id: string): void {
    rememberOwnEntries([id]);
  }

  function forgetOwnEntry(id: string): void {
    if (ownEntries.delete(id)) saveOwnEntries();
  }

  function rememberNewOwnEntries(before: QueueState | null, next: QueueState): void {
    if (!isGuest || before === null) return;
    const known = new Set(before.queue.map((entry) => entry.id));
    const added: string[] = [];
    for (const entry of next.queue) {
      if (!known.has(entry.id)) added.push(entry.id);
    }
    rememberOwnEntries(added);
  }

  function isOwnRecent(entry: QueueEntry): boolean {
    if (!isGuest) return false;
    const at = ownEntries.get(entry.id);
    if (at !== undefined && Date.now() - at <= OWN_WINDOW_MS) return true;
    if (!isOwnEntry(entry)) return false;
    if (!Number.isFinite(entry.addedAt) || entry.addedAt <= 0) return false;
    return Date.now() / 1000 - entry.addedAt <= OWN_WINDOW_MS / 1000 + 2;
  }

  function stopPreview(): void {
    if (previewAudio !== null) {
      previewAudio.pause();
      previewAudio = null;
    }
    if (previewButton !== null) {
      previewButton.classList.remove("is-playing");
      previewButton.textContent = "Extrait";
      previewButton.setAttribute("aria-pressed", "false");
      const idleLabel = previewButton.dataset.idleLabel;
      if (idleLabel !== undefined) previewButton.setAttribute("aria-label", idleLabel);
      previewButton = null;
    }
  }

  function togglePreview(url: string, button: HTMLButtonElement): void {
    if (previewButton === button && previewAudio !== null) {
      stopPreview();
      return;
    }
    stopPreview();
    const audio = new Audio(url);
    previewAudio = audio;
    previewButton = button;
    button.classList.add("is-playing");
    button.textContent = "Arrêter";
    button.setAttribute("aria-pressed", "true");
    const playingLabel = button.dataset.playingLabel;
    if (playingLabel !== undefined) button.setAttribute("aria-label", playingLabel);
    audio.addEventListener("ended", () => {
      if (previewAudio === audio) stopPreview();
    });
    audio.addEventListener("error", () => {
      if (previewAudio === audio) stopPreview();
    });
    void audio.play().catch(() => {
      if (previewAudio === audio) stopPreview();
    });
  }

  const NICKNAME_KEY = "night-light-nickname";

  function nickname(): string {
    return nicknameInput.value.trim().slice(0, 24);
  }

  function isMine(addedBy: string): boolean {
    const name = nickname().toLowerCase();
    return name !== "" && addedBy.trim().toLowerCase() === name;
  }

  /** Propriété réelle d'un morceau : identifiant serveur, jamais le prénom. */
  function isOwnEntry(entry: QueueEntry): boolean {
    return isOwnQueueEntry(entry, ownerTag, nickname());
  }

  function currentRemainingSec(current: QueueState): number {
    if (current.current === null) return 0;
    return Math.max(0, current.current.durationSec - current.playback.positionSec);
  }

  function waitText(seconds: number): string {
    if (seconds <= 5) return "maintenant";
    return `~${Math.max(1, Math.round(seconds / 60))} min`;
  }

  function waitLabel(current: QueueState, entries: QueueEntry[], index: number): string {
    let seconds = currentRemainingSec(current);
    for (let i = 0; i < index; i += 1) {
      const duration = entries[i]?.durationSec ?? 0;
      seconds += duration > 0 ? duration : 180;
    }
    return waitText(seconds);
  }

  function placementLabel(current: QueueState, identity: string): string {
    const index = current.queue.findIndex((entry) => entryIdentity(entry) === identity);
    if (index >= 0) {
      return `position ${index + 1}, dans ${waitLabel(current, current.queue, index)}`;
    }
    if (current.current !== null && entryIdentity(current.current) === identity) {
      return "en cours de lecture";
    }
    return "";
  }

  /* ----------------------------------------------------------------- onglets */
  type TabName = "listen" | "queue" | "add" | "light";
  const tabNames: TabName[] = isGuest ? ["listen", "queue", "add"] : ["listen", "queue", "add", "light"];
  const tabs = tabNames.map((name) => ({
    name,
    tab: el<HTMLButtonElement>(`rm-tab-${name}`),
    panel: el<HTMLElement>(`rm-panel-${name}`),
  }));

  function activateTab(name: TabName): void {
    const index = tabNames.indexOf(name);
    stopPreview();
    document.body.dataset.tab = name;
    for (const item of tabs) {
      const active = item.name === name;
      item.tab.setAttribute("aria-selected", String(active));
      item.tab.tabIndex = active ? 0 : -1;
      item.panel.hidden = !active;
      item.panel.classList.toggle("is-active", active);
    }
    navIndicator.style.transform = `translateX(${Math.max(0, index) * 100}%)`;
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  tabs.forEach(({ tab, name }, index) => {
    tab.addEventListener("click", () => {
      activateTab(name);
      vibrate(6);
    });
    tab.addEventListener("keydown", (event) => {
      let targetIndex = -1;
      if (event.key === "ArrowRight") targetIndex = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft") targetIndex = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") targetIndex = 0;
      else if (event.key === "End") targetIndex = tabs.length - 1;
      if (targetIndex < 0) return;
      event.preventDefault();
      const next = tabs[targetIndex];
      if (next === undefined) return;
      activateTab(next.name);
      next.tab.focus();
    });
  });

  miniOpen.addEventListener("click", () => activateTab("listen"));
  upnextOpen.addEventListener("click", () => activateTab("queue"));
  queueEmptyAdd.addEventListener("click", () => {
    activateTab("add");
    if (isGuest) {
      searchQuery.focus({ preventScroll: true });
    }
  });

  /* ------------------------------------------------------------------ toast */
  function showToast(text: string, actionLabel?: string, onAction?: () => void): void {
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastText.textContent = text;
    toastHandler = onAction ?? null;
    if (actionLabel !== undefined && onAction !== undefined) {
      toastAction.textContent = actionLabel;
      toastAction.hidden = false;
    } else {
      toastAction.hidden = true;
    }
    toast.hidden = false;
    // Relance l'animation d'entrée à chaque message.
    toast.style.animation = "none";
    void toast.offsetWidth;
    toast.style.animation = "";
    toastTimer = window.setTimeout(
      () => {
        toast.hidden = true;
        toastHandler = null;
      },
      actionLabel === undefined ? TOAST_MS : TOAST_UNDO_MS,
    );
  }

  toastAction.addEventListener("click", () => {
    const handler = toastHandler;
    toast.hidden = true;
    toastHandler = null;
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    handler?.();
  });

  /* ------------------------------------------------------------- mutations */
  async function mutate(action: () => Promise<QueueState>): Promise<QueueState | null> {
    try {
      const next = await action();
      applyState(next);
      void refreshGuests();
      return next;
    } catch (error) {
      if (isAuthFailure(error)) {
        onAuthError?.("forbidden");
        return null;
      }
      showToast(errorMessage(error));
      return null;
    }
  }

  function togglePause(): void {
    if (state === null || state.current === null) return;
    const paused = state.playback.status !== "paused";
    vibrate(8);
    void mutate(() => setQueuePaused(paused, token));
  }

  function skipNext(): void {
    vibrate(8);
    void mutate(() => nextQueue(token));
  }

  pauseButton.addEventListener("click", togglePause);
  miniPause.addEventListener("click", togglePause);
  nextButton.addEventListener("click", skipNext);
  miniNext.addEventListener("click", skipNext);

  /* ------------------------------------------------------------- progression */
  function paintProgress(): void {
    const elapsed = progressPlaying ? (performance.now() - progressAt) / 1000 : 0;
    const position = Math.max(0, progressBase + elapsed);
    const duration = progressDuration;
    const clamped = duration > 0 ? Math.min(position, duration) : position;
    const percent = duration > 0 ? Math.max(0, Math.min(100, (clamped / duration) * 100)) : 0;
    const width = `${percent.toFixed(1)}%`;
    progressFill.style.width = width;
    miniProgressFill.style.width = width;
    progress.setAttribute("aria-valuenow", String(Math.round(percent)));
    positionLabel.textContent = formatTime(clamped);
    durationLabel.textContent = duration > 0 ? formatTime(duration) : "0:00";
  }

  window.setInterval(paintProgress, 250);

  /* ------------------------------------------------------------------ rendu */
  function swapAnimation(): void {
    mini.classList.remove("is-swapping");
    nowPanel.classList.remove("is-swapping");
    void mini.offsetWidth;
    mini.classList.add("is-swapping");
    nowPanel.classList.add("is-swapping");
    window.setTimeout(() => {
      mini.classList.remove("is-swapping");
      nowPanel.classList.remove("is-swapping");
    }, 600);
  }

  function paintNow(current: QueueState): void {
    const entry = current.current;
    if (entry === null) {
      ownedBanner.hidden = true;
      if (lastNowSignature !== "") {
        lastNowSignature = "";
        miniTitle.textContent = "Rien en cours";
        miniArtist.textContent = "Aucun morceau";
        nowTitle.textContent = "Rien en cours";
        nowArtist.textContent = "Aucun morceau dans le lecteur.";
        paintArt(miniArt, "Night Light", "");
        paintArt(nowArt, "Night Light", "");
      }
      pauseButton.textContent = "Pause";
      pauseButton.disabled = true;
      miniPause.disabled = true;
      nextButton.disabled = true;
      miniNext.disabled = true;
      if (lastCurrentId !== null) {
        lastCurrentId = null;
        swapAnimation();
      }
      return;
    }

    const coverUrl = entryCoverSource(entry);
    const signature = `${entry.id}|${entry.title}|${entry.artist}|${coverUrl ?? ""}|${current.currentAuto}`;
    if (signature !== lastNowSignature) {
      lastNowSignature = signature;
      if (
        lastCurrentId !== null &&
        entry.id !== lastCurrentId &&
        !current.currentAuto &&
        isOwnEntry(entry)
      ) {
        vibrate(14);
        showToast(`C'est ton morceau : ${entry.title}`);
      }
      const artist = entry.artist.trim() === "" ? "Artiste inconnu" : entry.artist;
      miniTitle.textContent = entry.title;
      miniArtist.textContent = current.currentAuto ? `${artist} · radio auto` : artist;
      nowTitle.textContent = entry.title;
      nowArtist.textContent = artist;
      paintArt(miniArt, entry.title, entry.artist, coverUrl);
      paintArt(nowArt, entry.title, entry.artist, coverUrl);
    }

    const mineNow =
      !current.currentAuto && (isOwnEntry(entry) || isOwnRecent(entry));
    ownedBanner.hidden = !mineNow;
    if (mineNow) ownedText.textContent = `Ton morceau passe maintenant : ${entry.title}`;

    const paused = current.playback.status === "paused";
    pauseButton.textContent = paused ? "Reprendre" : "Pause";
    pauseButton.disabled = false;
    miniPause.disabled = false;
    miniPause.classList.toggle("is-paused", paused);
    miniPause.setAttribute("aria-label", paused ? "Reprendre" : "Pause");
    nextButton.disabled = false;
    miniNext.disabled = false;

    if (lastCurrentId !== entry.id) {
      lastCurrentId = entry.id;
      swapAnimation();
    }
  }

  function paintUpnext(current: QueueState): void {
    const manual = current.queue.length > 0;
    const entries = (manual ? current.queue : current.autoQueue).slice(0, 3);
    const signature = `${manual ? "m" : "a"}|${entries
      .map((entry) => `${entry.id}|${entry.title}|${entry.artist}|${entryCoverSource(entry) ?? ""}`)
      .join("~")}`;
    if (signature === lastUpnextSignature) return;
    lastUpnextSignature = signature;
    upnextLabel.textContent = "À suivre";
    upnextList.replaceChildren();
    upnextEmpty.hidden = entries.length > 0;
    entries.forEach((entry, index) => {
      const item = document.createElement("li");
      item.className = "rm-upnext-item";
      item.style.animationDelay = `${index * 45}ms`;
      const art = document.createElement("span");
      art.className = "rm-art rm-art-mini";
      art.setAttribute("aria-hidden", "true");
      paintArt(art, entry.title, entry.artist, entryCoverSource(entry));
      const info = document.createElement("span");
      info.className = "rm-upnext-info";
      const title = document.createElement("span");
      title.className = "rm-upnext-title";
      title.textContent = entry.title;
      const artist = document.createElement("span");
      artist.className = "rm-upnext-artist";
      artist.textContent = entry.artist.trim() === "" ? "Artiste inconnu" : entry.artist;
      info.append(title, artist);
      item.append(art, info);
      upnextList.append(item);
    });
  }

  /* ------------------------------------------------------------------- swipe */
  interface SwipeCallbacks {
    rightLabel: string;
    leftLabel: string;
    onRight: () => void;
    onLeft: () => void;
    playStyle?: boolean;
  }

  function attachSwipe(shell: HTMLElement, row: HTMLElement, callbacks: SwipeCallbacks): void {
    const under = document.createElement("div");
    under.className = `rm-swipe-under${callbacks.playStyle === true ? " is-play" : ""}`;
    const left = document.createElement("span");
    left.className = "rm-swipe-right";
    left.textContent = callbacks.rightLabel;
    const right = document.createElement("span");
    right.className = "rm-swipe-left";
    right.textContent = callbacks.leftLabel;
    under.append(left, right);
    shell.insertBefore(under, row);

    let pointerId = -1;
    let startX = 0;
    let startY = 0;
    let dx = 0;
    let axis: "x" | "y" | null = null;
    let crossed = false;

    const reset = (): void => {
      shell.dataset.dir = "";
      row.style.transform = "";
      row.style.transition = "";
      pointerId = -1;
      axis = null;
      dx = 0;
      crossed = false;
    };

    row.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 && event.pointerType === "mouse") return;
      const target = event.target as Element | null;
      if (target !== null && target.closest("button") !== null) return;
      pointerId = event.pointerId;
      startX = event.clientX;
      startY = event.clientY;
      dx = 0;
      axis = null;
      crossed = false;
    });

    row.addEventListener("pointermove", (event) => {
      if (event.pointerId !== pointerId) return;
      const moveX = event.clientX - startX;
      const moveY = event.clientY - startY;
      if (axis === null) {
        if (Math.abs(moveX) < 8 && Math.abs(moveY) < 8) return;
        axis = Math.abs(moveX) > Math.abs(moveY) ? "x" : "y";
        if (axis === "x") {
          try {
            row.setPointerCapture(event.pointerId);
          } catch {
            // Capture indisponible : les événements restent sur la ligne.
          }
          row.style.transition = "none";
        }
      }
      if (axis !== "x") return;
      event.preventDefault();
      dx = moveX;
      const limit = shell.clientWidth * 0.72;
      const damped = Math.sign(dx) * Math.min(Math.abs(dx), limit);
      row.style.transform = `translateX(${damped}px)`;
      shell.dataset.dir = dx > 0 ? "right" : "left";
      if (!crossed && Math.abs(dx) >= SWIPE_THRESHOLD) {
        crossed = true;
        vibrate(10);
      }
    });

    const finish = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return;
      const shouldRight = dx >= SWIPE_THRESHOLD;
      const shouldLeft = dx <= -SWIPE_THRESHOLD;
      const wasAxis = axis;
      reset();
      if (wasAxis !== "x") return;
      if (shouldRight) callbacks.onRight();
      else if (shouldLeft) callbacks.onLeft();
    };

    row.addEventListener("pointerup", finish);
    row.addEventListener("pointercancel", (event) => {
      if (event.pointerId === pointerId) reset();
    });
  }

  /* ------------------------------------------------------------- file */
  function queueRow(
    entry: QueueEntry,
    animIndex: number,
    realIndex: number,
    total: number,
    wait: string,
  ): HTMLLIElement {
    const shell = document.createElement("li");
    shell.className = "rm-swipe";
    shell.style.setProperty("--i", String(animIndex));

    const row = document.createElement("div");
    row.className = "rm-row";

    const position = document.createElement("span");
    position.className = "rm-row-pos";
    position.textContent = String(realIndex + 1);
    position.setAttribute("aria-hidden", "true");

    const art = document.createElement("span");
    art.className = "rm-art";
    art.setAttribute("aria-hidden", "true");
    paintArt(art, entry.title, entry.artist, entryCoverSource(entry));

    const info = document.createElement("div");
    info.className = "rm-row-info";
    const title = document.createElement("span");
    title.className = "rm-row-title";
    title.textContent = entry.title;
    const artist = document.createElement("span");
    artist.className = "rm-row-artist";
    const artistName = entry.artist.trim() === "" ? "Artiste inconnu" : entry.artist;
    const addedBy = (entry.addedBy ?? "").trim();
    const ownRecent = isOwnRecent(entry);
    const owner =
      addedBy === ""
        ? ownRecent
          ? " · ajouté par toi"
          : ""
        : ` · ajouté par ${addedBy}${isMine(addedBy) || ownRecent ? " (toi)" : ""}`;
    artist.textContent = `${artistName}${owner}`;
    const waitLine = document.createElement("span");
    waitLine.className = "rm-row-meta rm-row-wait";
    waitLine.textContent = `dans ${wait}`;
    const badge = document.createElement("span");
    badge.className = `rm-badge rm-badge-${entry.preparation}`;
    badge.textContent = PREPARATION_LABELS[entry.preparation];
    if (entry.preparation === "error" && entry.preparationError !== "") {
      badge.title = entry.preparationError;
    }
    const metaRow = document.createElement("span");
    metaRow.className = "rm-row-metameta";
    metaRow.append(waitLine, badge);
    info.append(title, artist, metaRow);

    const actions = document.createElement("div");
    actions.className = "rm-row-actions";

    const playButton = makeIconButton("Lire", `Lire ${entry.title} maintenant`, "play", "is-accent");
    playButton.addEventListener("click", () => {
      vibrate(8);
      void mutate(() => playQueueEntry(entry.id, token));
    });

    const removeButton = makeIconButton(
      "Retirer",
      `Retirer ${entry.title} de la file`,
      "remove",
      "is-danger",
    );
    removeButton.addEventListener("click", () => void removeWithUndo(entry, realIndex, shell, row));

    const handle = makeIconButton(
      "Réordonner",
      `Réordonner ${entry.title}`,
      "handle",
      "rm-handle",
    );

    row.append(position, art, info);
    if (!isGuest) {
      actions.append(playButton, removeButton, handle);
    } else if (ownRecent) {
      const ownRemove = makeIconButton(
        "Retirer",
        `Retirer mon morceau ${entry.title} de la file`,
        "remove",
        "is-danger",
      );
      ownRemove.addEventListener("click", () => void removeOwnEntry(entry, shell, row));
      actions.append(ownRemove);
    }
    if (actions.childElementCount > 0) row.append(actions);
    shell.append(row);
    if (!isGuest) {
      attachSwipe(shell, row, {
        rightLabel: "Lire maintenant",
        leftLabel: "Retirer",
        playStyle: true,
        onRight: () => {
          void mutate(() => playQueueEntry(entry.id, token));
        },
        onLeft: () => void removeWithUndo(entry, realIndex, shell, row),
      });
      attachReorder(handle, row, entry, realIndex, total);
    }
    return shell;
  }

  async function removeOwnEntry(
    entry: QueueEntry,
    shell: HTMLElement,
    row: HTMLElement,
  ): Promise<void> {
    shell.classList.add("is-removing");
    row.style.transform = "translateX(-110%)";
    try {
      const next = await removeOwnQueueEntry(entry.id, token);
      forgetOwnEntry(entry.id);
      applyState(next);
      showToast("Morceau retiré de la file.");
    } catch (error) {
      shell.classList.remove("is-removing");
      row.style.transform = "";
      if (error instanceof QueueRequestError && error.status === 403) forgetOwnEntry(entry.id);
      if (isAuthFailure(error)) {
        onAuthError?.("forbidden");
        return;
      }
      showToast(errorMessage(error));
    }
  }

  async function removeWithUndo(
    entry: QueueEntry,
    index: number,
    shell: HTMLElement,
    row: HTMLElement,
  ): Promise<void> {
    shell.classList.add("is-removing");
    row.style.transform = "translateX(-110%)";
    try {
      const next = await removeQueueEntry(entry.id, token);
      applyState(next);
      showToast("Retiré de la file", "Annuler", () => {
        void (async () => {
          try {
            const restored = await addQueueEntry(inputForEntry(entry, isGuest), token);
            const identity = entryIdentity(entry);
            const match = restored.queue.find((candidate) => entryIdentity(candidate) === identity);
            if (match !== undefined && match.id !== undefined) {
              const bounded = Math.max(0, Math.min(index, restored.queue.length - 1));
              const position = restored.queue.findIndex((candidate) => candidate.id === match.id);
              if (position !== bounded) {
                const moved = await moveQueueEntry(match.id, bounded, token);
                applyState(moved);
              } else {
                applyState(restored);
              }
            } else {
              applyState(restored);
            }
            showToast("Morceau remis dans la file.");
          } catch (error) {
            showToast(errorMessage(error));
          }
        })();
      });
    } catch (error) {
      shell.classList.remove("is-removing");
      row.style.transform = "";
      showToast(errorMessage(error));
    }
  }

  function attachReorder(
    handle: HTMLElement,
    row: HTMLElement,
    entry: QueueEntry,
    index: number,
    total: number,
  ): void {
    let pointerId = -1;
    let startY = 0;
    let dy = 0;
    let active = false;

    const finish = (): void => {
      if (!active) return;
      active = false;
      queueDragging = false;
      row.classList.remove("is-dragging");
      row.style.transform = "";
      const rowHeight = Math.max(1, row.getBoundingClientRect().height + 8);
      const step = Math.round(dy / rowHeight);
      const target = Math.max(0, Math.min(total - 1, index + step));
      pointerId = -1;
      if (target !== index) {
        vibrate(8);
        void mutate(() => moveQueueEntry(entry.id, target, token));
      }
      if (queueRefreshPending) {
        queueRefreshPending = false;
        lastQueueSignature = "";
        if (state !== null) paintQueue(state);
      }
    };

    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 && event.pointerType === "mouse") return;
      event.preventDefault();
      event.stopPropagation();
      pointerId = event.pointerId;
      startY = event.clientY;
      dy = 0;
      active = true;
      queueDragging = true;
      try {
        handle.setPointerCapture(event.pointerId);
      } catch {
        // Sans capture, le relâchement hors de la poignée est ignoré.
      }
      row.classList.add("is-dragging");
      vibrate(6);
    });

    handle.addEventListener("pointermove", (event) => {
      if (!active || event.pointerId !== pointerId) return;
      dy = event.clientY - startY;
      row.style.transform = `translateY(${dy}px)`;
    });

    handle.addEventListener("pointerup", (event) => {
      if (event.pointerId === pointerId) finish();
    });
    handle.addEventListener("pointercancel", (event) => {
      if (event.pointerId === pointerId) {
        active = false;
        queueDragging = false;
        row.classList.remove("is-dragging");
        row.style.transform = "";
        pointerId = -1;
        if (queueRefreshPending) {
          queueRefreshPending = false;
          lastQueueSignature = "";
          if (state !== null) paintQueue(state);
        }
      }
    });
    handle.addEventListener("lostpointercapture", () => finish());
  }

  function autoRow(entry: QueueEntry, index: number): HTMLLIElement {
    const item = document.createElement("li");
    item.className = "rm-playlist-row";
    item.style.setProperty("--i", String(index));
    const row = document.createElement("div");
    row.className = "rm-row";
    const art = document.createElement("span");
    art.className = "rm-art";
    art.setAttribute("aria-hidden", "true");
    paintArt(art, entry.title, entry.artist, entryCoverSource(entry));
    const info = document.createElement("div");
    info.className = "rm-row-info";
    const title = document.createElement("span");
    title.className = "rm-row-title";
    title.textContent = entry.title;
    const artist = document.createElement("span");
    artist.className = "rm-row-artist";
    artist.textContent = entry.artist.trim() === "" ? "Artiste inconnu" : entry.artist;
    info.append(title, artist);
    const actions = document.createElement("div");
    actions.className = "rm-row-actions";
    const playButton = makeIconButton("Lire", `Lire ${entry.title} maintenant`, "play", "is-accent");
    playButton.addEventListener("click", () => {
      vibrate(8);
      void mutate(() => playQueueEntry(entry.id, token));
    });
    const removeButton = makeIconButton("Retirer", `Retirer ${entry.title} de la radio`, "remove", "is-danger");
    removeButton.addEventListener("click", () => {
      void mutate(() => removeQueueEntry(entry.id, token));
    });
    if (!isGuest) {
      actions.append(playButton, removeButton);
      row.append(art, info, actions);
    } else {
      row.append(art, info);
    }
    item.append(row);
    return item;
  }

  function paintQueue(current: QueueState): void {
    const entries = current.queue;
    const auto = current.autoQueue;
    const ownRecentFlags = entries.map((entry) => isOwnRecent(entry));
    const signature = `${entries
      .map(
        (entry, index) =>
          `${entry.id}|${entry.preparation}|${entry.preparationError}|${entry.addedBy ?? ""}|${entry.durationSec}|${entry.coverUrl ?? ""}|${ownRecentFlags[index] ? "own" : ""}`,
      )
      .join("|")}#${showMine ? "mine" : "all"}|${isGuest ? "g" : "o"}|${nickname().toLowerCase()}|${Math.floor((current.playback.positionSec ?? 0) / 15)}#${auto
      .map((entry) => `${entry.id}|${entry.preparation}|${entry.title}|${entry.artist}`)
      .join("|")}#${current.autoPlay ? "1" : "0"}`;
    if (signature === lastQueueSignature) return;
    if (queueDragging) {
      queueRefreshPending = true;
      return;
    }
    lastQueueSignature = signature;
    const mineOnly = isGuest && showMine;
    const visibleEntries = mineOnly
      ? entries.filter((entry, index) => isOwnEntry(entry) || ownRecentFlags[index])
      : entries;
    queueMineButton.setAttribute("aria-pressed", String(mineOnly));
    const totalWaitSec =
      currentRemainingSec(current) +
      visibleEntries.reduce((sum, entry) => sum + entry.durationSec, 0);
    const waitTotal = totalWaitSec <= 5 ? "" : ` · ~${Math.max(1, Math.round(totalWaitSec / 60))} min`;
    const countLabel =
      visibleEntries.length === 1 ? "1 morceau en attente" : `${visibleEntries.length} morceaux en attente`;
    queueCount.textContent = `${mineOnly ? "Mes morceaux · " : ""}${countLabel}${waitTotal}`;
    clearButton.disabled = entries.length === 0;
    queueEmpty.hidden = visibleEntries.length > 0;
    queueEmptyWrap.hidden = visibleEntries.length > 0;
    queueEmptyAdd.hidden = mineOnly;
    queueEmpty.textContent =
      mineOnly && entries.length > 0
        ? "Tu n'as aucun morceau en attente."
        : isGuest
          ? "Ta file est vide. Ouvre l'onglet Ajouter pour lancer la soirée."
          : "Ta file est vide.";
    const waitPrefix = new Float64Array(entries.length);
    let waitAcc = currentRemainingSec(current);
    for (let index = 0; index < entries.length; index += 1) {
      waitPrefix[index] = waitAcc;
      const duration = entries[index]?.durationSec ?? 0;
      waitAcc += duration > 0 ? duration : 180;
    }
    const realIndexById = new Map<string, number>();
    if (mineOnly) {
      entries.forEach((entry, index) => realIndexById.set(entry.id, index));
    }
    queueList.replaceChildren();
    const rendered = Math.min(visibleEntries.length, queueRenderLimit);
    const fragment = document.createDocumentFragment();
    for (let index = 0; index < rendered; index += 1) {
      const entry = visibleEntries[index]!;
      const realIndex = mineOnly ? (realIndexById.get(entry.id) ?? index) : index;
      const wait = waitText(waitPrefix[realIndex] ?? 0);
      fragment.append(queueRow(entry, index, realIndex, entries.length, wait));
    }
    const remaining = visibleEntries.length - rendered;
    queueMoreObserver?.disconnect();
    queueMoreObserver = null;
    if (remaining > 0) {
      const moreRow = document.createElement("li");
      const moreButton = document.createElement("button");
      moreButton.type = "button";
      moreButton.className = "rm-btn rm-btn-subtle rm-playlist-more";
      moreButton.textContent = `Afficher plus (${remaining} restant${remaining > 1 ? "s" : ""})`;
      const loadMore = () => {
        queueRenderLimit += 200;
        lastQueueSignature = "";
        if (state !== null) paintQueue(state);
      };
      moreButton.addEventListener("click", loadMore);
      moreRow.append(moreButton);
      fragment.append(moreRow);
      if (typeof IntersectionObserver !== "undefined") {
        const observer = new IntersectionObserver(
          (entries) => {
            if (!entries.some((entry) => entry.isIntersecting)) return;
            observer.disconnect();
            if (queueMoreObserver === observer) queueMoreObserver = null;
            loadMore();
          },
          { rootMargin: "600px 0px" },
        );
        queueMoreObserver = observer;
        observer.observe(moreRow);
      }
    }
    queueList.append(fragment);
    autoList.replaceChildren();
    autoEmpty.hidden = auto.length > 0;
    auto.forEach((entry, index) => {
      autoList.append(autoRow(entry, index));
    });
    autoToggle.textContent = current.autoPlay ? "Activée" : "Désactivée";
    autoToggle.setAttribute("aria-pressed", String(current.autoPlay));
    autoClear.disabled = auto.length === 0;
  }

  clearButton.addEventListener("click", () => {
    void (async () => {
      const next = await mutate(() => clearQueue(token));
      if (next !== null) showToast("File vidée.");
    })();
  });

  autoToggle.addEventListener("click", () => {
    const enabled = !(state?.autoPlay ?? true);
    vibrate(8);
    void (async () => {
      const next = await mutate(() => setAutoPlay(enabled, token));
      if (next !== null) showToast(enabled ? "Radio auto activée." : "Radio auto désactivée.");
    })();
  });

  autoClear.addEventListener("click", () => {
    void (async () => {
      const next = await mutate(() => clearAutoQueue(token));
      if (next !== null) showToast("Radio auto vidée.");
    })();
  });

  /* ----------------------------------------------------------- résultats */
  function buildResultRow(item: ResultItem, index: number): HTMLLIElement {
    const shell = document.createElement("li");
    shell.className = "rm-swipe";
    if (item.kind === "deezer" && item.track.explicit === true) {
      shell.classList.add("rm-row-explicit");
    }
    shell.style.setProperty("--i", String(index));

    const row = document.createElement("div");
    row.className = "rm-row";

    const art = document.createElement("span");
    art.className = "rm-art";
    art.setAttribute("aria-hidden", "true");
    paintArt(art, item.track.title, item.track.artist, item.track.coverUrl);

    const info = document.createElement("div");
    info.className = "rm-row-info";
    const title = document.createElement("span");
    title.className = "rm-row-title";
    title.textContent = item.track.title;
    const meta = document.createElement("span");
    meta.className = "rm-row-meta";
    const parts = [item.track.artist.trim() === "" ? "Artiste inconnu" : item.track.artist];
    if (item.track.album.trim() !== "") parts.push(item.track.album);
    if (item.track.durationSec > 0) parts.push(formatTime(item.track.durationSec));
    meta.textContent = parts.join(" · ");
    info.append(title, meta);

    const actions = document.createElement("div");
    actions.className = "rm-row-actions";

    const previewUrl =
      item.kind === "deezer" && typeof item.track.previewUrl === "string"
        ? item.track.previewUrl
        : "";
    if (previewUrl !== "") {
      const preview = document.createElement("button");
      preview.type = "button";
      preview.className = "rm-icon-btn rm-preview-btn";
      preview.textContent = "Extrait";
      const idleLabel = `Écouter un extrait de ${item.track.title}`;
      const playingLabel = `Arrêter l'extrait de ${item.track.title}`;
      preview.dataset.idleLabel = idleLabel;
      preview.dataset.playingLabel = playingLabel;
      preview.setAttribute("aria-label", idleLabel);
      preview.setAttribute("aria-pressed", "false");
      preview.title = "Extrait audio";
      preview.addEventListener("click", (event) => {
        event.stopPropagation();
        togglePreview(previewUrl, preview);
      });
      actions.append(preview);
    }
    const addButton = makeIconButton("Ajouter", `Ajouter ${item.track.title} à la file`, "add", "is-accent");
    addButton.addEventListener("click", () => void addResult(item, false, shell));

    const nextButton = makeIconButton(
      "Ensuite",
      `Lire ${item.track.title} juste après`,
      "next",
      "is-accent",
    );
    nextButton.addEventListener("click", () => void addResult(item, false, shell, true));

    const playButton = makeIconButton(
      "Lire",
      `Lire ${item.track.title} maintenant`,
      "play",
    );
    playButton.addEventListener("click", () => void addResult(item, true, shell));

    if (!isGuest) {
      actions.append(addButton, nextButton, playButton);
      row.append(art, info, actions);
    } else {
      actions.append(addButton);
      row.append(art, info, actions);
    }
    shell.append(row);
    attachSwipe(shell, row, {
      rightLabel: "Ajouter",
      leftLabel: isGuest ? "Ajouter" : "Lire maintenant",
      onRight: () => void addResult(item, false, shell),
      onLeft: () => void addResult(item, isGuest ? false : true, shell),
    });
    if (isGuest) {
      row.classList.add("is-clickable");
      row.addEventListener("click", (event) => {
        if (event.target instanceof Element && event.target.closest("button") !== null) return;
        void addResult(item, false, shell);
      });
    }
    return shell;
  }

  function findEntryInState(
    current: QueueState,
    identity: string,
  ): QueueEntry | undefined {
    if (current.current !== null && entryIdentity(current.current) === identity) {
      return current.current;
    }
    const manual = current.queue.find((entry) => entryIdentity(entry) === identity);
    if (manual !== undefined) return manual;
    return current.autoQueue.find((entry) => entryIdentity(entry) === identity);
  }

  async function undoAdd(entryId: string): Promise<void> {
    try {
      const next = await removeOwnQueueEntry(entryId, token);
      forgetOwnEntry(entryId);
      applyState(next);
      showToast("Ajout annulé.");
    } catch (error) {
      if (isAuthFailure(error)) {
        onAuthError?.("forbidden");
        return;
      }
      showToast(errorMessage(error));
    }
  }

  async function addResult(
    item: ResultItem,
    playNow: boolean,
    shell: HTMLElement,
    insertNext = false,
  ): Promise<void> {
    // Un extrait encore en cours ne doit pas se superposer au morceau qui
    // démarre sur l'écran de projection.
    stopPreview();
    if (searchQueryText.trim() !== "") rememberSearch(searchQueryText);
    const identity = resultIdentity(item);
    if (pendingAdds.has(identity)) return;
    const wantNext = insertNext && !isGuest;
    const existing = state === null ? undefined : findEntryInState(state, identity);
    if (existing !== undefined && !playNow) {
      if (wantNext && state !== null) {
        const queued = state.queue.find((entry) => entryIdentity(entry) === identity);
        if (queued !== undefined) {
          if (state.queue.indexOf(queued) === 0) {
            showToast("Déjà juste après.");
            return;
          }
          pendingAdds.add(identity);
          try {
            const moved = await moveQueueEntry(queued.id, 0, token);
            applyState(moved);
            vibrate(8);
            showToast(`Juste après : ${item.track.title}`);
          } catch (error) {
            if (isAuthFailure(error)) {
              onAuthError?.("forbidden");
              return;
            }
            showToast(errorMessage(error));
          } finally {
            pendingAdds.delete(identity);
          }
          return;
        }
      }
      const placement = state === null ? "" : placementLabel(state, identity);
      showToast(
        state?.current?.id === existing.id
          ? "Déjà en cours de lecture."
          : placement === ""
            ? "Déjà dans la file."
            : `Déjà dans la file, ${placement}.`,
      );
      return;
    }
    pendingAdds.add(identity);
    try {
      if (playNow && existing !== undefined) {
        // Même déjà présente dans la file, « Lire maintenant » la lance.
        vibrate(10);
        const played = await playQueueEntry(existing.id, token);
        applyState(played);
        showToast(`Lecture : ${item.track.title}`);
      } else {
        showToast("Ajout en cours…");
        const before = state?.revision ?? 0;
        const input = inputForResult(item, nickname(), isGuest);
        if (wantNext) input.next = true;
        if (!playNow && (state === null || state.current === null)) input.autostart = true;
        const next = await addQueueEntry(input, token);
        const entry = findEntryInState(next, identity);
        if (isGuest && entry !== undefined && next.revision !== before) {
          rememberOwnEntry(entry.id);
        }
        applyState(next);
        const added = next.revision !== before;
        if (playNow && entry !== undefined) {
          vibrate(10);
          const played = await playQueueEntry(entry.id, token);
          applyState(played);
          showToast(`Lecture : ${item.track.title}`);
        } else if (!added) {
          const placement = placementLabel(next, identity);
          showToast(placement === "" ? "Déjà dans la file." : `Déjà dans la file, ${placement}.`);
        } else if (entry !== undefined) {
          vibrate(8);
          if (next.current !== null && next.current.id === entry.id) {
            showToast(`Lecture : ${item.track.title}`);
          } else if (wantNext) {
            showToast(`Juste après : ${item.track.title}`);
          } else {
            const placement = placementLabel(next, identity);
            if (isGuest) {
              showToast(
                placement === "" ? "Ajouté à la file." : `Ajouté · ${placement}.`,
                "Annuler",
                () => void undoAdd(entry.id),
              );
            } else {
              showToast(placement === "" ? "Ajouté à la file." : `Ajouté · ${placement}.`);
            }
          }
        } else {
          vibrate(8);
          showToast("Ajouté à la file.");
        }
      }
      shell.classList.add("is-confirming");
      window.setTimeout(() => shell.classList.remove("is-confirming"), 500);
    } catch (error) {
      if (isAuthFailure(error)) {
        onAuthError?.("forbidden");
        return;
      }
      showToast(errorMessage(error));
    } finally {
      pendingAdds.delete(identity);
    }
  }

  /* -------------------------------------------------------------- recherche */
  const RECENT_KEY = "night-light-recent-searches";
  let searchTimer: number | null = null;
  let searchGeneration = 0;
  let searchController: AbortController | null = null;
  let searchMoreController: AbortController | null = null;
  let searchLoadingMore = false;
  let searchQueryText = "";
  let searchLibraryItems: ResultItem[] = [];
  let searchDeezerItems: ResultItem[] = [];
  let searchLibraryTotal = 0;
  let searchDeezerTotal = 0;
  let searchAlbums: CollectionCard[] = [];
  let searchArtists: CollectionCard[] = [];
  let searchPlaylists: CollectionCard[] = [];
  let searchAlbumsTotal = 0;
  let searchArtistsTotal = 0;
  let searchPlaylistsTotal = 0;
  const searchSectionLoading = new Set<string>();

  interface SearchPage {
    items: ResultItem[];
    total: number;
  }

  function readRecentSearches(): string[] {
    try {
      const raw = localStorage.getItem(RECENT_KEY);
      if (raw === null) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is string => typeof item === "string" && item !== "").slice(0, 8);
    } catch {
      return [];
    }
  }

  function rememberSearch(query: string): void {
    const cleaned = query.trim();
    if (cleaned.length < 2) return;
    const next = [cleaned, ...readRecentSearches().filter((item) => item.toLowerCase() !== cleaned.toLowerCase())].slice(0, 8);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
      // Stockage indisponible : les récents restent absents sans casser la recherche.
    }
    renderRecentSearches();
  }

  function renderRecentSearches(): void {
    const recent = readRecentSearches();
    recentChips.replaceChildren();
    recentSection.hidden = recent.length === 0;
    for (const query of recent) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "rm-chip";
      chip.textContent = query;
      chip.addEventListener("click", () => {
        searchQuery.value = query;
        if (searchTimer !== null) window.clearTimeout(searchTimer);
        void runSearch(query);
        searchQuery.blur();
      });
      recentChips.append(chip);
    }
  }

  recentClear.addEventListener("click", () => {
    try {
      localStorage.removeItem(RECENT_KEY);
    } catch {
      // Rien à effacer si le stockage est indisponible.
    }
    renderRecentSearches();
  });

  function deezerResultItem(track: DeezerTrack): ResultItem {
    return {
      kind: "deezer",
      key: `deezer:${track.deezerId}`,
      track,
    };
  }

  async function fetchLibrary(
    query: string,
    offset: number,
    signal: AbortSignal,
  ): Promise<SearchPage> {
    const params = new URLSearchParams();
    if (query !== "") params.set("q", query);
    params.set("limit", String(SEARCH_PAGE_SIZE));
    params.set("offset", String(offset));
    const response = await fetch(apiUrl(`/api/library?${params.toString()}`), {
      cache: "no-store",
      headers: authHeaders(token),
      signal,
    });
    if (!response.ok) {
      const detail = await responseDetail(response);
      if (response.status === 400) throw new LibraryUnavailableError();
      if (response.status === 403 && detail === "Accès refusé.") {
        throw new QueueRequestError(detail, response.status);
      }
      throw new Error(
        detail !== "" ? detail : "La bibliothèque n'est pas disponible pour le moment.",
      );
    }
    const payload = (await response.json()) as { items?: unknown; count?: unknown };
    if (!Array.isArray(payload.items)) return { items: [], total: 0 };
    const items = payload.items.filter(isLibraryTrack).map((track) => ({
      kind: "library" as const,
      key: `library:${track.path}`,
      track: {
        path: track.path,
        title: track.title,
        artist: track.artist,
        album: typeof track.album === "string" ? track.album : "",
        durationSec: typeof track.durationSec === "number" ? track.durationSec : 0,
        coverUrl: libraryCoverPath(track.path),
      },
    }));
    const total =
      typeof payload.count === "number" && payload.count >= offset + items.length
        ? payload.count
        : offset + items.length;
    return { items, total };
  }

  async function fetchDeezer(
    query: string,
    offset: number,
    signal: AbortSignal,
  ): Promise<SearchPage> {
    const params = new URLSearchParams({
      q: query,
      limit: String(SEARCH_PAGE_SIZE),
      offset: String(offset),
    });
    const response = await fetch(apiUrl(`/api/player/search/deezer?${params.toString()}`), {
      cache: "no-store",
      headers: authHeaders(token),
      signal,
    });
    if (!response.ok) throw new Error(`Recherche Deezer impossible (${response.status}).`);
    const payload = (await response.json()) as { items?: unknown; total?: unknown };
    if (!Array.isArray(payload.items)) return { items: [], total: offset };
    const items = payload.items.filter(isDeezerTrack).map((track) => ({
      deezerId: track.deezerId,
      title: track.title,
      artist: typeof track.artist === "string" ? track.artist : "",
      album: typeof track.album === "string" ? track.album : "",
      durationSec: typeof track.durationSec === "number" ? track.durationSec : 0,
      coverUrl: typeof track.coverUrl === "string" ? track.coverUrl : null,
      previewUrl: typeof track.previewUrl === "string" ? track.previewUrl : null,
      explicit: track.explicit === true,
    }));
    const total =
      typeof payload.total === "number" && payload.total >= offset + items.length
        ? payload.total
        : offset + items.length;
    return { items: items.map(deezerResultItem), total };
  }

  function isCollectionCard(raw: unknown, kind: CollectionCard["kind"]): raw is CollectionCard {
    if (typeof raw !== "object" || raw === null) return false;
    const item = raw as Record<string, unknown>;
    if (item.kind !== kind || typeof item.id !== "string" || item.id === "") return false;
    if (kind === "artist") return typeof item.name === "string";
    return typeof item.title === "string";
  }

  async function fetchCollectionCards(
    kind: "album" | "artist" | "playlist",
    query: string,
    signal: AbortSignal,
    offset = 0,
  ): Promise<{ items: CollectionCard[]; total: number }> {
    const params = new URLSearchParams({
      q: query,
      kind,
      limit: "6",
      offset: String(offset),
    });
    const response = await fetch(apiUrl(`/api/player/search/deezer?${params.toString()}`), {
      cache: "no-store",
      headers: authHeaders(token),
      signal,
    });
    if (!response.ok) return { items: [], total: offset };
    const payload = (await response.json()) as { items?: unknown; total?: unknown };
    if (!Array.isArray(payload.items)) return { items: [], total: offset };
    const items = payload.items.filter((item) => isCollectionCard(item, kind));
    const total =
      typeof payload.total === "number" && payload.total >= offset + items.length
        ? payload.total
        : offset + items.length;
    return { items, total };
  }

  interface DiscoverPayload {
    tracks: ResultItem[];
    albums: CollectionCard[];
    artists: CollectionCard[];
    playlists: CollectionCard[];
    theme: { label: string } | null;
  }

  async function fetchDiscover(signal: AbortSignal): Promise<DiscoverPayload> {
    const response = await fetch(apiUrl("/api/player/discover"), {
      cache: "no-store",
      headers: authHeaders(token),
      signal,
    });
    if (!response.ok) {
      return { tracks: [], albums: [], artists: [], playlists: [], theme: null };
    }
    const payload = (await response.json()) as Record<string, unknown>;
    const rawTheme = payload.theme;
    const theme =
      rawTheme !== null &&
      typeof rawTheme === "object" &&
      typeof (rawTheme as { label?: unknown }).label === "string"
        ? { label: (rawTheme as { label: string }).label }
        : null;
    const tracksRaw = Array.isArray(payload.tracks) ? payload.tracks : [];
    const tracks = tracksRaw
      .filter(isDeezerTrack)
      .map((track) =>
        deezerResultItem({
          deezerId: track.deezerId,
          title: track.title,
          artist: typeof track.artist === "string" ? track.artist : "",
          album: typeof track.album === "string" ? track.album : "",
          durationSec: typeof track.durationSec === "number" ? track.durationSec : 0,
          coverUrl: typeof track.coverUrl === "string" ? track.coverUrl : null,
          previewUrl: typeof track.previewUrl === "string" ? track.previewUrl : null,
          explicit: track.explicit === true,
        }),
      );
    const pick = (key: string, kind: CollectionCard["kind"]): CollectionCard[] =>
      (Array.isArray(payload[key]) ? payload[key] : []).filter((item: unknown) =>
        isCollectionCard(item, kind),
      );
    return {
      tracks,
      albums: pick("albums", "album"),
      artists: pick("artists", "artist"),
      playlists: pick("playlists", "playlist"),
      theme,
    };
  }

  function appendResults(
    container: HTMLUListElement,
    items: ResultItem[],
    startIndex: number,
  ): void {
    items.forEach((item, offset) => {
      container.append(buildResultRow(item, startIndex + offset));
    });
  }

  function cardTitle(card: CollectionCard): string {
    return card.kind === "artist" ? card.name : card.title;
  }

  function cardSubtitle(card: CollectionCard): string {
    if (card.kind === "album") return card.artist === "" ? "Album" : card.artist;
    if (card.kind === "artist") return "Artiste";
    return card.owner === "" ? "Deezer" : card.owner;
  }

  function cardMeta(card: CollectionCard): string {
    const parts = [cardSubtitle(card)];
    if (card.kind !== "artist" && card.trackCount > 0) {
      parts.push(`${card.trackCount} morceau${card.trackCount > 1 ? "x" : ""}`);
    }
    return parts.join(" · ");
  }

  function buildCardRow(card: CollectionCard, index: number): HTMLLIElement {
    const row = document.createElement("li");
    row.className = "rm-playlist-row";
    row.style.setProperty("--i", String(index));
    const button = document.createElement("button");
    button.type = "button";
    button.className = "rm-row rm-row-button";
    const art = document.createElement("span");
    art.className = "rm-art";
    art.setAttribute("aria-hidden", "true");
    paintArt(art, cardTitle(card), cardSubtitle(card), card.coverUrl);
    const info = document.createElement("span");
    info.className = "rm-row-info";
    const title = document.createElement("span");
    title.className = "rm-row-title";
    title.textContent = cardTitle(card);
    const meta = document.createElement("span");
    meta.className = "rm-row-meta";
    meta.textContent = cardMeta(card);
    info.append(title, meta);
    const chevron = document.createElement("span");
    chevron.className = "rm-row-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.textContent = "›";
    button.append(art, info, chevron);
    button.addEventListener("click", () => {
      rememberSearch(searchQueryText);
      openCollectionCard(card, "search");
    });
    row.append(button);
    return row;
  }

  function paintCardSection(
    section: HTMLElement,
    container: HTMLUListElement,
    cards: CollectionCard[],
  ): void {
    container.replaceChildren();
    section.hidden = cards.length === 0;
    cards.forEach((card, index) => {
      container.append(buildCardRow(card, index));
    });
  }

  function hasMoreLibrary(): boolean {
    return libraryAvailable && searchLibraryItems.length < searchLibraryTotal;
  }

  function hasMoreDeezer(): boolean {
    return searchQueryText.length >= 2 && searchDeezerItems.length < searchDeezerTotal;
  }

  function updateSearchMore(): void {
    const more = hasMoreLibrary() || hasMoreDeezer();
    searchMore.hidden = !more;
    searchMore.disabled = searchLoadingMore;
    searchMore.textContent = searchLoadingMore ? "Chargement…" : "Charger plus";
    deezerSection.hidden = searchDeezerItems.length === 0;
  }

  function updateSearchSectionButtons(): void {
    const query = searchQueryText;
    const deezerMoreAvailable =
      query.length >= 2 && searchDeezerItems.length < searchDeezerTotal;
    deezerMore.hidden = !deezerMoreAvailable;
    deezerMore.disabled = searchSectionLoading.has("deezer");
    deezerMore.textContent = searchSectionLoading.has("deezer")
      ? "Chargement…"
      : "Voir plus de morceaux";
    const libMoreAvailable =
      libraryAvailable && searchLibraryItems.length < searchLibraryTotal;
    libMore.hidden = !libMoreAvailable;
    libMore.disabled = searchSectionLoading.has("library");
    libMore.textContent = searchSectionLoading.has("library")
      ? "Chargement…"
      : "Voir plus de morceaux";
    albumsMore.hidden = !(
      query.length >= 2 && searchAlbums.length < searchAlbumsTotal
    );
    albumsMore.disabled = searchSectionLoading.has("album");
    albumsMore.textContent = searchSectionLoading.has("album")
      ? "Chargement…"
      : "Voir plus d'albums";
    artistsMore.hidden = !(
      query.length >= 2 && searchArtists.length < searchArtistsTotal
    );
    artistsMore.disabled = searchSectionLoading.has("artist");
    artistsMore.textContent = searchSectionLoading.has("artist")
      ? "Chargement…"
      : "Voir plus d'artistes";
    playlistsSearchMore.hidden = !(
      query.length >= 2 && searchPlaylists.length < searchPlaylistsTotal
    );
    playlistsSearchMore.disabled = searchSectionLoading.has("playlist");
    playlistsSearchMore.textContent = searchSectionLoading.has("playlist")
      ? "Chargement…"
      : "Voir plus de playlists";
  }

  async function loadMoreDeezerTracks(): Promise<void> {
    const query = searchQueryText;
    if (
      query.length < 2 ||
      searchSectionLoading.has("deezer") ||
      searchDeezerItems.length >= searchDeezerTotal
    ) {
      return;
    }
    const generation = searchGeneration;
    searchSectionLoading.add("deezer");
    updateSearchSectionButtons();
    try {
      const controller = new AbortController();
      const page = await fetchDeezer(query, searchDeezerItems.length, controller.signal);
      if (generation !== searchGeneration) return;
      const known = new Set(searchDeezerItems.map((item) => item.key));
      const fresh = page.items.filter((item) => !known.has(item.key));
      searchDeezerItems = [...searchDeezerItems, ...fresh];
      searchDeezerTotal = Math.max(page.total, searchDeezerItems.length);
      appendResults(deezerResults, fresh, searchDeezerItems.length - fresh.length);
    } catch (error) {
      if (generation === searchGeneration && !isAuthFailure(error)) {
        searchMessage.textContent = errorMessage(error);
      }
    } finally {
      if (generation === searchGeneration) {
        searchSectionLoading.delete("deezer");
        updateSearchSectionButtons();
      }
    }
  }

  async function loadMoreLibraryTracks(): Promise<void> {
    const query = searchQueryText;
    if (
      !libraryAvailable ||
      searchSectionLoading.has("library") ||
      searchLibraryItems.length >= searchLibraryTotal
    ) {
      return;
    }
    const generation = searchGeneration;
    searchSectionLoading.add("library");
    updateSearchSectionButtons();
    try {
      const controller = new AbortController();
      const page = await fetchLibrary(query, searchLibraryItems.length, controller.signal);
      if (generation !== searchGeneration) return;
      const known = new Set(searchLibraryItems.map((item) => item.key));
      const fresh = page.items.filter((item) => !known.has(item.key));
      searchLibraryItems = [...searchLibraryItems, ...fresh];
      searchLibraryTotal = Math.max(page.total, searchLibraryItems.length);
      appendResults(libraryResults, fresh, searchLibraryItems.length - fresh.length);
    } catch (error) {
      if (generation === searchGeneration) {
        if (error instanceof LibraryUnavailableError) {
          libraryAvailable = false;
          librarySection.hidden = true;
        } else if (isAuthFailure(error)) {
          onAuthError?.("forbidden");
          return;
        } else {
          searchMessage.textContent = errorMessage(error);
        }
      }
    } finally {
      if (generation === searchGeneration) {
        searchSectionLoading.delete("library");
        updateSearchSectionButtons();
      }
    }
  }

  async function loadMoreCollectionCards(kind: "album" | "artist" | "playlist"): Promise<void> {
    const query = searchQueryText;
    if (query.length < 2 || searchSectionLoading.has(kind)) return;
    const items =
      kind === "album" ? searchAlbums : kind === "artist" ? searchArtists : searchPlaylists;
    const total =
      kind === "album"
        ? searchAlbumsTotal
        : kind === "artist"
          ? searchArtistsTotal
          : searchPlaylistsTotal;
    if (items.length >= total) return;
    const generation = searchGeneration;
    searchSectionLoading.add(kind);
    updateSearchSectionButtons();
    try {
      const controller = new AbortController();
      const page = await fetchCollectionCards(kind, query, controller.signal, items.length);
      if (generation !== searchGeneration) return;
      const known = new Set(items.map((card) => card.id));
      const fresh = page.items.filter((card) => !known.has(card.id));
      const next = [...items, ...fresh];
      const nextTotal = Math.max(page.total, next.length);
      if (kind === "album") {
        searchAlbums = next;
        searchAlbumsTotal = nextTotal;
        paintCardSection(albumsSection, albumsResults, next);
      } else if (kind === "artist") {
        searchArtists = next;
        searchArtistsTotal = nextTotal;
        paintCardSection(artistsSection, artistsResults, next);
      } else {
        searchPlaylists = next;
        searchPlaylistsTotal = nextTotal;
        paintCardSection(playlistsSearchSection, playlistsSearchResults, next);
      }
    } catch (error) {
      if (generation === searchGeneration && !isAuthFailure(error)) {
        searchMessage.textContent = errorMessage(error);
      }
    } finally {
      if (generation === searchGeneration) {
        searchSectionLoading.delete(kind);
        updateSearchSectionButtons();
      }
    }
  }

  function paintSearchEmpty(): void {
    librarySection.hidden = !libraryAvailable || searchLibraryItems.length === 0;
    libraryEmpty.hidden = true;
  }

  async function runSearch(rawQuery: string): Promise<void> {
    stopPreview();
    const query = rawQuery.trim();
    const generation = ++searchGeneration;
    searchController?.abort();
    searchMoreController?.abort();
    searchLoadingMore = false;
    const controller = new AbortController();
    searchController = controller;
    searchQueryText = query;
    const discover = query === "";
    searchLibraryItems = [];
    searchDeezerItems = [];
    searchLibraryTotal = 0;
    searchDeezerTotal = 0;
    searchAlbums = [];
    searchArtists = [];
    searchPlaylists = [];
    searchAlbumsTotal = 0;
    searchArtistsTotal = 0;
    searchPlaylistsTotal = 0;
    searchSectionLoading.clear();
    libraryResults.replaceChildren();
    deezerResults.replaceChildren();
    deezerSection.hidden = true;
    libraryEmpty.hidden = true;
    searchMore.hidden = true;
    updateSearchSectionButtons();
    searchClear.hidden = rawQuery === "";
    searchSpinner.hidden = false;
    searchMessage.textContent = "";
    paintCardSection(albumsSection, albumsResults, []);
    paintCardSection(artistsSection, artistsResults, []);
    paintCardSection(playlistsSearchSection, playlistsSearchResults, []);
    recentSection.hidden = true;
    if (discover) renderRecentSearches();

    const libraryPromise = libraryAvailable
      ? fetchLibrary(query, 0, controller.signal)
      : Promise.resolve<SearchPage>({ items: [], total: 0 });
    const deezerPromise =
      query.length >= 2
        ? fetchDeezer(query, 0, controller.signal)
        : Promise.resolve<SearchPage>({ items: [], total: 0 });
    const albumsPromise =
      query.length >= 2
        ? fetchCollectionCards("album", query, controller.signal)
        : Promise.resolve({ items: [] as CollectionCard[], total: 0 });
    const artistsPromise =
      query.length >= 2
        ? fetchCollectionCards("artist", query, controller.signal)
        : Promise.resolve({ items: [] as CollectionCard[], total: 0 });
    const playlistsPromise =
      query.length >= 2
        ? fetchCollectionCards("playlist", query, controller.signal)
        : Promise.resolve({ items: [] as CollectionCard[], total: 0 });
    const discoverPromise = discover
      ? fetchDiscover(controller.signal)
      : Promise.resolve<DiscoverPayload | null>(null);
    const [libraryOutcome, deezerOutcome, albumsOutcome, artistsOutcome, playlistsOutcome, discoverOutcome] =
      await Promise.allSettled([
        libraryPromise,
        deezerPromise,
        albumsPromise,
        artistsPromise,
        playlistsPromise,
        discoverPromise,
      ]);
    if (generation !== searchGeneration || controller.signal.aborted) return;
    searchSpinner.hidden = true;

    const messages: string[] = [];
    if (libraryOutcome.status === "fulfilled") {
      searchLibraryItems = libraryOutcome.value.items;
      searchLibraryTotal = libraryOutcome.value.total;
      appendResults(libraryResults, searchLibraryItems, 0);
    } else if (libraryOutcome.reason instanceof LibraryUnavailableError) {
      // Aucun dossier musique configuré : on masque la section sans erreur.
      libraryAvailable = false;
      searchLibraryItems = [];
      searchLibraryTotal = 0;
      libraryResults.replaceChildren();
      librarySection.hidden = true;
      libraryEmpty.hidden = true;
    } else if (isAuthFailure(libraryOutcome.reason)) {
      onAuthError?.("forbidden");
      return;
    } else {
      messages.push(errorMessage(libraryOutcome.reason));
    }

    if (discover) {
      deezerLabel.textContent = "Suggestions";
      if (discoverOutcome.status === "fulfilled" && discoverOutcome.value !== null) {
        searchDeezerItems = discoverOutcome.value.tracks;
        searchDeezerTotal = searchDeezerItems.length;
        searchAlbums = discoverOutcome.value.albums;
        searchArtists = discoverOutcome.value.artists;
        searchPlaylists = discoverOutcome.value.playlists;
        searchAlbumsTotal = searchAlbums.length;
        searchArtistsTotal = searchArtists.length;
        searchPlaylistsTotal = searchPlaylists.length;
        deezerLabel.textContent = discoverOutcome.value.theme?.label ?? "Suggestions";
      } else if (discoverOutcome.status === "rejected") {
        messages.push(errorMessage(discoverOutcome.reason));
      }
    } else {
      deezerLabel.textContent = "Deezer";
      if (deezerOutcome.status === "fulfilled") {
        searchDeezerItems = deezerOutcome.value.items;
        searchDeezerTotal = deezerOutcome.value.total;
      }
      if (albumsOutcome.status === "fulfilled") {
        searchAlbums = albumsOutcome.value.items;
        searchAlbumsTotal = albumsOutcome.value.total;
      }
      if (artistsOutcome.status === "fulfilled") {
        searchArtists = artistsOutcome.value.items;
        searchArtistsTotal = artistsOutcome.value.total;
      }
      if (playlistsOutcome.status === "fulfilled") {
        searchPlaylists = playlistsOutcome.value.items;
        searchPlaylistsTotal = playlistsOutcome.value.total;
      }
    }
    if (searchDeezerItems.length > 0) appendResults(deezerResults, searchDeezerItems, 0);
    paintCardSection(albumsSection, albumsResults, searchAlbums);
    paintCardSection(artistsSection, artistsResults, searchArtists);
    paintCardSection(playlistsSearchSection, playlistsSearchResults, searchPlaylists);
    paintSearchEmpty();
    updateSearchMore();
    updateSearchSectionButtons();
    const hasAnyResult =
      searchLibraryItems.length > 0 ||
      searchDeezerItems.length > 0 ||
      searchAlbums.length > 0 ||
      searchArtists.length > 0 ||
      searchPlaylists.length > 0;
    if (query !== "" && !hasAnyResult && messages.length === 0) {
      messages.push("Aucun résultat.");
    }
    searchMessage.textContent = messages.join(" ");
    window.setTimeout(maybeLoadMoreSearch, 120);
  }

  async function loadMoreSearch(): Promise<void> {
    if (searchLoadingMore) return;
    const wantLibrary = hasMoreLibrary();
    const wantDeezer = hasMoreDeezer();
    if (!wantLibrary && !wantDeezer) return;
    const generation = searchGeneration;
    searchLoadingMore = true;
    updateSearchMore();
    searchMoreController?.abort();
    const controller = new AbortController();
    searchMoreController = controller;
    const query = searchQueryText;
    const libraryOffset = searchLibraryItems.length;
    const deezerOffset = searchDeezerItems.length;

    const libraryPromise = wantLibrary
      ? fetchLibrary(query, libraryOffset, controller.signal)
      : Promise.resolve<SearchPage | null>(null);
    const deezerPromise = wantDeezer
      ? fetchDeezer(query, deezerOffset, controller.signal)
      : Promise.resolve<SearchPage | null>(null);
    const [libraryOutcome, deezerOutcome] = await Promise.allSettled([
      libraryPromise,
      deezerPromise,
    ]);
    if (generation !== searchGeneration || controller.signal.aborted) return;
    searchLoadingMore = false;

    const messages: string[] = [];
    if (libraryOutcome.status === "fulfilled" && libraryOutcome.value !== null) {
      const known = new Set(searchLibraryItems.map((item) => item.key));
      const fresh = libraryOutcome.value.items.filter((item) => !known.has(item.key));
      searchLibraryItems = [...searchLibraryItems, ...fresh];
      searchLibraryTotal = Math.max(libraryOutcome.value.total, searchLibraryItems.length);
      appendResults(libraryResults, fresh, searchLibraryItems.length - fresh.length);
    } else if (
      libraryOutcome.status === "rejected" &&
      libraryOutcome.reason instanceof LibraryUnavailableError
    ) {
      libraryAvailable = false;
      librarySection.hidden = true;
    } else if (libraryOutcome.status === "rejected") {
      messages.push(errorMessage(libraryOutcome.reason));
    }
    if (deezerOutcome.status === "fulfilled" && deezerOutcome.value !== null) {
      const known = new Set(searchDeezerItems.map((item) => item.key));
      const fresh = deezerOutcome.value.items.filter((item) => !known.has(item.key));
      searchDeezerItems = [...searchDeezerItems, ...fresh];
      searchDeezerTotal = Math.max(deezerOutcome.value.total, searchDeezerItems.length);
      appendResults(deezerResults, fresh, searchDeezerItems.length - fresh.length);
    } else if (deezerOutcome.status === "rejected") {
      messages.push(errorMessage(deezerOutcome.reason));
    }
    paintSearchEmpty();
    updateSearchMore();
    updateSearchSectionButtons();
    searchMessage.textContent = messages.join(" ");
    window.setTimeout(maybeLoadMoreSearch, 120);
  }

  function maybeLoadMoreSearch(): void {
    if (searchLoadingMore || searchMore.hidden) return;
    if (searchView.hidden || playlistsView.hidden === false) return;
    const rect = searchMore.getBoundingClientRect();
    if (rect.top <= window.innerHeight + 420) {
      void loadMoreSearch();
    }
  }

  window.addEventListener("scroll", maybeLoadMoreSearch, { passive: true });
  searchMore.addEventListener("click", () => void loadMoreSearch());
  deezerMore.addEventListener("click", () => void loadMoreDeezerTracks());
  libMore.addEventListener("click", () => void loadMoreLibraryTracks());
  albumsMore.addEventListener("click", () => void loadMoreCollectionCards("album"));
  artistsMore.addEventListener("click", () => void loadMoreCollectionCards("artist"));
  playlistsSearchMore.addEventListener("click", () => void loadMoreCollectionCards("playlist"));

  function scheduleSearch(): void {
    if (searchTimer !== null) window.clearTimeout(searchTimer);
    searchClear.hidden = searchQuery.value === "";
    searchTimer = window.setTimeout(() => {
      searchTimer = null;
      void runSearch(searchQuery.value);
    }, SEARCH_DEBOUNCE_MS);
  }

  searchQuery.addEventListener("input", scheduleSearch);
  searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (searchTimer !== null) window.clearTimeout(searchTimer);
    rememberSearch(searchQuery.value);
    void runSearch(searchQuery.value);
    searchQuery.blur();
  });
  searchClear.addEventListener("click", () => {
    searchQuery.value = "";
    searchClear.hidden = true;
    if (searchTimer !== null) window.clearTimeout(searchTimer);
    void runSearch("");
    searchQuery.focus({ preventScroll: true });
  });

  /* ------------------------------------------------------- playlists et collections */
  const PLAYLIST_PAGE_SIZE = 100;
  const PLAYLIST_BULK_LIMIT = 5000;

  interface ActiveCollection {
    kind: "playlist" | "album" | "artist";
    id: string;
    title: string;
    subtitle: string;
    coverUrl: string | null;
    trackCount: number;
    account: boolean;
    origin: "playlists" | "search";
  }

  let playlistsLoaded = false;
  let playlists: DeezerPlaylist[] = [];
  let activeCollection: ActiveCollection | null = null;
  let activeCollectionTracks: DeezerPlaylistTrack[] = [];
  let activeCollectionTotal = 0;
  const COLLECTION_CACHE_MS = 300_000;
  const collectionPageCache = new Map<
    string,
    { at: number; items: DeezerPlaylistTrack[]; total: number }
  >();
  const collectionCacheKey = (collection: ActiveCollection): string =>
    `${collection.kind}:${collection.id}:${collection.account ? "account" : "public"}`;

  function switchAddView(view: "search" | "playlists"): void {
    stopPreview();
    const searchActive = view === "search";
    addTabSearch.setAttribute("aria-selected", String(searchActive));
    addTabPlaylists.setAttribute("aria-selected", String(!searchActive));
    searchView.hidden = !searchActive;
    playlistsView.hidden = searchActive;
    if (searchActive) {
      playlistDetail.hidden = true;
      playlistListSection.hidden = false;
      return;
    }
    if (activeCollection?.origin === "search") {
      playlistDetail.hidden = false;
      playlistListSection.hidden = true;
      return;
    }
    if (!playlistsLoaded) void loadPlaylists();
  }

  addTabSearch.addEventListener("click", () => switchAddView("search"));
  addTabPlaylists.addEventListener("click", () => {
    if (activeCollection?.origin === "search") {
      activeCollection = null;
      activeCollectionTracks = [];
      activeCollectionTotal = 0;
      playlistDetail.hidden = true;
      playlistListSection.hidden = false;
    }
    switchAddView("playlists");
  });
  for (const [tab, other, view] of [
    [addTabSearch, addTabPlaylists, "search"],
    [addTabPlaylists, addTabSearch, "playlists"],
  ] as const) {
    tab.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      switchAddView(view);
      other.focus();
    });
  }

  function playlistTrackResult(track: DeezerPlaylistTrack): ResultItem {
    return {
      kind: "deezer",
      key: `deezer:${track.deezerId}`,
      track: {
        deezerId: track.deezerId,
        title: track.title,
        artist: track.artist,
        album: track.album,
        durationSec: track.durationSec,
        coverUrl: track.coverUrl,
        previewUrl: track.previewUrl ?? null,
        explicit: track.explicit === true,
      },
    };
  }

  function renderPlaylists(): void {
    playlistList.replaceChildren();
    playlistsEmpty.hidden = playlists.length > 0;
    playlists.forEach((playlist, index) => {
      const row = document.createElement("li");
      row.className = "rm-playlist-row";
      row.style.setProperty("--i", String(index));
      const button = document.createElement("button");
      button.type = "button";
      button.className = "rm-row rm-row-button";
      const art = document.createElement("span");
      art.className = "rm-art";
      art.setAttribute("aria-hidden", "true");
      paintArt(art, playlist.title, playlist.owner, playlist.coverUrl);
      const info = document.createElement("span");
      info.className = "rm-row-info";
      const title = document.createElement("span");
      title.className = "rm-row-title";
      title.textContent = playlist.title;
      const meta = document.createElement("span");
      meta.className = "rm-row-meta";
      const parts = [playlist.owner === "" ? "Deezer" : playlist.owner];
      parts.push(`${playlist.trackCount} morceau${playlist.trackCount > 1 ? "x" : ""}`);
      if (playlist.owned) parts.push("à toi");
      meta.textContent = parts.join(" · ");
      info.append(title, meta);
      const chevron = document.createElement("span");
      chevron.className = "rm-row-chevron";
      chevron.setAttribute("aria-hidden", "true");
      chevron.textContent = "›";
      button.append(art, info, chevron);
      button.addEventListener("click", () => void openPlaylist(playlist));
      row.append(button);
      playlistList.append(row);
    });
  }

  async function loadPlaylists(force = false): Promise<void> {
    if (playlistsLoaded && !force) return;
    playlistsMessage.textContent = "Chargement des playlists…";
    playlistsEmpty.hidden = true;
    playlistsRefresh.disabled = true;
    try {
      playlists = await fetchPlaylists(token, force);
      playlistsLoaded = true;
      playlistsMessage.textContent = "";
      renderPlaylists();
    } catch (error) {
      playlists = [];
      playlistList.replaceChildren();
      playlistsMessage.textContent = errorMessage(error);
    } finally {
      playlistsRefresh.disabled = false;
    }
  }

  function showPlaylistList(): void {
    stopPreview();
    activeCollection = null;
    activeCollectionTracks = [];
    activeCollectionTotal = 0;
    playlistDetail.hidden = true;
    playlistListSection.hidden = false;
  }

  function setPlaylistLoading(loading: boolean, text = "Chargement des morceaux…"): void {
    playlistLoading.hidden = !loading;
    playlistLoadingText.textContent = text;
    playlistDetail.setAttribute("aria-busy", String(loading));
    playlistAddAll.textContent = loading ? "Chargement…" : "Tout ajouter";
    playlistShuffle.textContent = loading ? "Chargement…" : "Aléatoire";
  }

  function paintCollectionMeta(): void {
    if (activeCollection === null) return;
    const loaded = activeCollectionTracks.length;
    const total = Math.max(activeCollectionTotal, activeCollection.trackCount, loaded);
    const parts = [activeCollection.subtitle];
    if (total > 0) parts.push(`${total} morceau${total > 1 ? "x" : ""}`);
    if (loaded < total) parts.push(`${loaded} affichés`);
    playlistMeta.textContent = parts.filter((part) => part !== "").join(" · ");
    playlistMore.hidden = loaded >= total || loaded >= PLAYLIST_BULK_LIMIT;
    playlistMore.disabled = false;
    const remaining = Math.max(0, total - loaded);
    playlistMore.textContent = `Charger plus (${Math.min(PLAYLIST_PAGE_SIZE, remaining)})`;
  }

  function appendCollectionTracks(tracks: DeezerPlaylistTrack[]): void {
    const startIndex = activeCollectionTracks.length;
    tracks.forEach((track, offset) => {
      playlistTracksEl.append(buildResultRow(playlistTrackResult(track), startIndex + offset));
    });
  }

  function isCollectionTrack(raw: unknown): raw is DeezerPlaylistTrack {
    if (typeof raw !== "object" || raw === null) return false;
    const item = raw as Record<string, unknown>;
    return typeof item.deezerId === "string" && typeof item.title === "string";
  }

  async function fetchCollectionTracks(
    collection: ActiveCollection,
    limit: number,
    offset: number,
  ): Promise<{ items: DeezerPlaylistTrack[]; total: number }> {
    if (collection.account) {
      const page = await fetchPlaylistTracks(collection.id, limit, offset, token);
      return { items: page.items, total: page.total };
    }
    const params = new URLSearchParams({
      kind: collection.kind,
      id: collection.id,
      limit: String(limit),
      offset: String(offset),
    });
    const response = await fetch(apiUrl(`/api/player/deezer/tracks?${params.toString()}`), {
      cache: "no-store",
      headers: authHeaders(token),
    });
    if (!response.ok) throw new Error(`Chargement impossible (${response.status}).`);
    const payload = (await response.json()) as { items?: unknown; total?: unknown };
    const items = Array.isArray(payload.items) ? payload.items.filter(isCollectionTrack) : [];
    const total =
      typeof payload.total === "number" && payload.total >= offset + items.length
        ? payload.total
        : offset + items.length;
    return { items, total };
  }

  async function openCollection(collection: ActiveCollection): Promise<void> {
    stopPreview();
    activeCollection = collection;
    activeCollectionTracks = [];
    activeCollectionTotal = collection.trackCount;
    playlistListSection.hidden = true;
    playlistDetail.hidden = false;
    searchView.hidden = true;
    playlistsView.hidden = false;
    addTabSearch.setAttribute("aria-selected", "false");
    addTabPlaylists.setAttribute("aria-selected", "true");
    collectionArt.hidden = false;
    paintArt(collectionArt, collection.title, collection.subtitle, collection.coverUrl);
    playlistTitle.textContent = collection.title;
    playlistMeta.textContent = collection.subtitle;
    playlistMessage.textContent = "";
    playlistTracksEl.replaceChildren();
    playlistAddAll.disabled = true;
    playlistShuffle.disabled = true;
    playlistMore.hidden = true;
    const cached = collectionPageCache.get(collectionCacheKey(collection));
    if (cached !== undefined && Date.now() - cached.at < COLLECTION_CACHE_MS) {
      setPlaylistLoading(false);
      activeCollectionTracks = cached.items;
      activeCollectionTotal = Math.max(cached.total, cached.items.length);
      playlistMessage.textContent = cached.items.length === 0 ? "Aucun morceau ici." : "";
      playlistAddAll.disabled = cached.items.length === 0;
      playlistShuffle.disabled = cached.items.length === 0;
      appendCollectionTracks(cached.items);
      paintCollectionMeta();
      return;
    }
    setPlaylistLoading(true);
    try {
      const page = await fetchCollectionTracks(collection, PLAYLIST_PAGE_SIZE, 0);
      if (activeCollection !== collection) return;
      setPlaylistLoading(false);
      activeCollectionTracks = page.items;
      activeCollectionTotal = Math.max(page.total, page.items.length);
      collectionPageCache.set(collectionCacheKey(collection), {
        at: Date.now(),
        items: page.items,
        total: activeCollectionTotal,
      });
      playlistMessage.textContent = page.items.length === 0 ? "Aucun morceau ici." : "";
      playlistAddAll.disabled = page.items.length === 0;
      playlistShuffle.disabled = page.items.length === 0;
      appendCollectionTracks(page.items);
      paintCollectionMeta();
    } catch (error) {
      if (activeCollection !== collection) return;
      setPlaylistLoading(false);
      playlistMessage.textContent = errorMessage(error);
    }
  }

  function openCollectionCard(card: CollectionCard, origin: "search" | "playlists"): void {
    void openCollection({
      kind: card.kind,
      id: card.id,
      title: cardTitle(card),
      subtitle: cardSubtitle(card),
      coverUrl: card.coverUrl,
      trackCount: card.kind === "artist" ? 0 : card.trackCount,
      account: false,
      origin,
    });
  }

  function openPlaylist(playlist: DeezerPlaylist): void {
    void openCollection({
      kind: "playlist",
      id: playlist.id,
      title: playlist.title,
      subtitle: playlist.owner === "" ? "Deezer" : playlist.owner,
      coverUrl: playlist.coverUrl,
      trackCount: playlist.trackCount,
      account: true,
      origin: "playlists",
    });
  }

  async function loadMoreCollection(): Promise<void> {
    const collection = activeCollection;
    if (collection === null) return;
    if (activeCollectionTracks.length >= activeCollectionTotal) return;
    playlistMore.disabled = true;
    playlistMessage.textContent = "Chargement de la suite…";
    try {
      const page = await fetchCollectionTracks(
        collection,
        PLAYLIST_PAGE_SIZE,
        activeCollectionTracks.length,
      );
      if (activeCollection !== collection) return;
      const known = new Set(activeCollectionTracks.map((track) => track.deezerId));
      const fresh = page.items.filter((track) => !known.has(track.deezerId));
      activeCollectionTracks = [...activeCollectionTracks, ...fresh];
      activeCollectionTotal = Math.max(page.total, activeCollectionTracks.length);
      collectionPageCache.set(collectionCacheKey(collection), {
        at: Date.now(),
        items: activeCollectionTracks,
        total: activeCollectionTotal,
      });
      playlistMessage.textContent =
        fresh.length === 0 && page.items.length === 0 ? "Fin de la liste." : "";
      appendCollectionTracks(fresh);
      paintCollectionMeta();
    } catch (error) {
      if (activeCollection !== collection) return;
      playlistMessage.textContent = errorMessage(error);
      playlistMore.disabled = false;
    }
  }

  async function fetchAllCollectionTracks(
    collection: ActiveCollection,
  ): Promise<DeezerPlaylistTrack[]> {
    if (collection.account) {
      const page = await fetchPlaylistAllTracks(collection.id, PLAYLIST_BULK_LIMIT, token);
      return activeCollection === collection ? page.items.slice(0, PLAYLIST_BULK_LIMIT) : [];
    }
    const collected: DeezerPlaylistTrack[] = [];
    const seen = new Set<string>();
    const append = (items: DeezerPlaylistTrack[]) => {
      for (const track of items) {
        if (seen.has(track.deezerId)) continue;
        seen.add(track.deezerId);
        collected.push(track);
        if (collected.length >= PLAYLIST_BULK_LIMIT) return;
      }
    };
    const first = await fetchCollectionTracks(collection, 500, 0);
    if (activeCollection !== collection) return [];
    append(first.items);
    const total = Math.min(
      Math.max(first.total, first.items.length, collection.trackCount),
      PLAYLIST_BULK_LIMIT,
    );
    const offsets: number[] = [];
    for (let offset = first.items.length; offset < total; offset += 500) offsets.push(offset);
    if (offsets.length === 0 || collected.length >= PLAYLIST_BULK_LIMIT) {
      return collected.slice(0, PLAYLIST_BULK_LIMIT);
    }
    // Quatre pages en parallèle : divise le temps d'attente sans saturer Deezer.
    const pages: Array<DeezerPlaylistTrack[] | null> = Array.from(
      { length: offsets.length },
      () => null,
    );
    let nextPage = 0;
    const worker = async () => {
      while (nextPage < offsets.length) {
        const pageIndex = nextPage;
        nextPage += 1;
        const page = await fetchCollectionTracks(collection, 500, offsets[pageIndex]!);
        if (activeCollection !== collection) return;
        pages[pageIndex] = page.items;
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(4, offsets.length) }, () => worker()),
    );
    if (activeCollection !== collection) return [];
    for (const page of pages) {
      if (page !== null) append(page);
      if (collected.length >= PLAYLIST_BULK_LIMIT) break;
    }
    return collected.slice(0, PLAYLIST_BULK_LIMIT);
  }

  async function runCollectionBulk(shuffle: boolean): Promise<void> {
    const collection = activeCollection;
    if (collection === null) return;
    playlistAddAll.disabled = true;
    playlistShuffle.disabled = true;
    playlistMore.disabled = true;
    playlistAddAll.textContent = shuffle ? "Tout ajouter" : "Ajout…";
    playlistShuffle.textContent = shuffle ? "Mélange…" : "Aléatoire";
    playlistMessage.textContent = "Préparation de la liste…";
    try {
      const allTracks = await fetchAllCollectionTracks(collection);
      if (activeCollection !== collection) return;
      if (allTracks.length === 0) {
        playlistMessage.textContent = "Aucun morceau à ajouter.";
        return;
      }
      const tracks = hideExplicit ? allTracks.filter((track) => track.explicit !== true) : allTracks;
      if (tracks.length === 0) {
        playlistMessage.textContent = "Aucun morceau non explicite à ajouter.";
        return;
      }
      const beforeState = state;
      const beforeTotal =
        (state?.queue.length ?? 0) + (state?.current !== null && state !== null ? 1 : 0);
      playlistMessage.textContent = shuffle
        ? `Mélange de ${tracks.length} morceaux…`
        : `Ajout de ${tracks.length} morceaux…`;
      const next = await addQueueEntriesBulk(
        {
          entries: tracks.map((track) =>
            inputForResult(playlistTrackResult(track), nickname(), isGuest),
          ),
          shuffle,
          play: shuffle,
          replace: shuffle,
          autostart: !shuffle && (state === null || state.current === null),
        },
        token,
      );
      rememberNewOwnEntries(beforeState, next);
      queueRenderLimit = 200;
      applyState(next);
      playlistMessage.textContent = "";
      vibrate(10);
      if (shuffle) {
        showToast(`Lecture aléatoire : ${tracks.length} morceaux.`);
        activateTab("listen");
      } else {
        const afterTotal = next.queue.length + (next.current !== null ? 1 : 0);
        const added = Math.max(0, afterTotal - beforeTotal);
        showToast(
          added === 0
            ? "Déjà dans la file."
            : `${added} morceau${added > 1 ? "x" : ""} ajouté${added > 1 ? "s" : ""}.`,
        );
      }
    } catch (error) {
      if (isAuthFailure(error)) {
        onAuthError?.("forbidden");
        return;
      }
      playlistMessage.textContent = errorMessage(error);
    } finally {
      playlistAddAll.textContent = "Tout ajouter";
      playlistShuffle.textContent = "Aléatoire";
      playlistAddAll.disabled = activeCollectionTracks.length === 0;
      playlistShuffle.disabled = activeCollectionTracks.length === 0;
      playlistMore.disabled = false;
    }
  }

  playlistsRefresh.addEventListener("click", () => {
    showPlaylistList();
    playlistsLoaded = false;
    void loadPlaylists(true);
  });
  playlistBack.addEventListener("click", () => {
    stopPreview();
    const origin = activeCollection?.origin ?? "playlists";
    activeCollection = null;
    activeCollectionTracks = [];
    activeCollectionTotal = 0;
    playlistDetail.hidden = true;
    setPlaylistLoading(false);
    if (origin === "search") {
      switchAddView("search");
    } else {
      playlistListSection.hidden = false;
    }
  });
  playlistAddAll.addEventListener("click", () => void runCollectionBulk(false));
  playlistShuffle.addEventListener("click", () => void runCollectionBulk(true));
  playlistMore.addEventListener("click", () => void loadMoreCollection());

  /* -------------------------------------------------------------- état global */
  function applyState(next: QueueState): void {
    // Une réponse REST plus ancienne ne doit jamais écraser un état plus récent
    // arrivé par le WebSocket ou par une autre action lancée en parallèle.
    if (state !== null && next.revision < state.revision) return;
    if (isGuest) pruneOwnEntries();
    state = next;
    progressBase = Math.max(0, next.playback.positionSec);
    progressAt = performance.now();
    progressPlaying = next.playback.status === "playing" && next.current !== null;
    progressDuration = next.current?.durationSec ?? 0;
    paintNow(next);
    paintUpnext(next);
    paintQueue(next);
    paintProgress();
  }

  const link = new QueueLink({
    ...(token === undefined ? {} : { token }),
    onAuthError: (code) => {
      if (code === 1008) onAuthError?.("expired");
    },
  });
  link.onStatus(onStatus);
  link.onState(applyState);

  void fetchQueueState(token)
    .then(applyState)
    .catch((error: unknown) => {
      if (isAuthFailure(error)) {
        onAuthError?.("forbidden");
        return;
      }
      // Le WebSocket prendra le relais dès qu'une connexion aboutit.
    });

  window.setInterval(() => {
    if (!isGuest || ownEntries.size === 0) return;
    if (!pruneOwnEntries()) return;
    lastQueueSignature = "";
    if (state !== null) paintQueue(state);
  }, 1000);

  // Invité : atterrit directement sur l'ajout, avec le prénom facultatif pour
  // signer ses morceaux et savoir quand ils passent.
  onboard.hidden = !isGuest;
  try {
    nicknameInput.value = localStorage.getItem(NICKNAME_KEY) ?? "";
  } catch {
    nicknameInput.value = "";
  }
  if (isGuest && nickname() !== "") onboard.classList.add("is-compact");
  nicknameInput.addEventListener("input", () => {
    try {
      localStorage.setItem(NICKNAME_KEY, nickname());
    } catch {
      // Stockage indisponible : le prénom reste valable pour la session.
    }
    onboard.classList.toggle("is-compact", nickname() !== "");
    if (state !== null) paintQueue(state);
  });

  applyExplicitFilter();
  explicitToggle.addEventListener("click", () => {
    hideExplicit = !hideExplicit;
    try {
      localStorage.setItem("night-light-hide-explicit", hideExplicit ? "1" : "0");
    } catch {
      // Stockage indisponible : le filtre reste actif pour la session.
    }
    applyExplicitFilter();
  });

  queueMineButton.hidden = !isGuest;
  queueMineButton.setAttribute("aria-pressed", String(isGuest && showMine));
  queueMineButton.addEventListener("click", () => {
    if (!isGuest) return;
    showMine = !showMine;
    try {
      localStorage.setItem("night-light-show-mine", showMine ? "1" : "0");
    } catch {
      // Stockage indisponible : le filtre reste actif pour la session.
    }
    lastQueueSignature = "";
    if (state !== null) paintQueue(state);
  });

  function legacyCopy(text: string): boolean {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.setAttribute("aria-hidden", "true");
    area.style.position = "fixed";
    area.style.left = "-9999px";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    area.setSelectionRange(0, text.length);
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }

  copyLinkButton.addEventListener("click", () => {
    const prefix = location.pathname.startsWith("/nightlight") ? "/nightlight" : "";
    const shareLink = `${location.origin}${prefix}/remote${token === undefined ? "" : `#g=${encodeURIComponent(token)}`}`;
    const finish = (ok: boolean): void => {
      if (ok) {
        showToast("Lien invité copié.");
        return;
      }
      // Jamais l'URL complète avec le jeton à l'écran : on masque l'action.
      copyLinkButton.hidden = true;
      showToast("Copie impossible : scanne le QR affiché par l'hôte.");
    };
    if (window.isSecureContext && navigator.clipboard !== undefined) {
      void navigator.clipboard
        .writeText(shareLink)
        .then(() => finish(true))
        .catch(() => finish(legacyCopy(shareLink)));
      return;
    }
    finish(legacyCopy(shareLink));
  });

  /** Carte d'invitation de l'hôte : QR et lien invité copiable. */
  function setupInviteCard(): void {
    const card = document.getElementById("rm-invite");
    const image = document.getElementById("rm-invite-qr");
    const label = document.getElementById("rm-invite-url");
    const button = document.getElementById("rm-invite-copy");
    if (
      card === null ||
      !(image instanceof HTMLImageElement) ||
      label === null ||
      !(button instanceof HTMLButtonElement)
    ) {
      return;
    }
    void fetchGuestTicket(token).then(async (ticket) => {
      if (ticket === null || !ticket.available || ticket.url === null) return;
      const inviteUrl = ticket.url;
      label.textContent = displayRemoteUrl(inviteUrl);
      card.hidden = false;
      const qrUrl = await fetchGuestQrUrl(token);
      if (qrUrl !== null) image.src = qrUrl;
      button.addEventListener("click", () => {
        const finish = (ok: boolean): void => {
          showToast(ok ? "Lien invité copié." : "Copie impossible.");
        };
        if (window.isSecureContext && navigator.clipboard !== undefined) {
          void navigator.clipboard
            .writeText(inviteUrl)
            .then(() => finish(true))
            .catch(() => finish(legacyCopy(inviteUrl)));
          return;
        }
        finish(legacyCopy(inviteUrl));
      });
    });
  }
  if (!isGuest) setupInviteCard();

  let guestsList: HTMLUListElement | null = null;

  async function refreshGuests(): Promise<void> {
    if (isGuest || guestsList === null) return;
    let guests: Awaited<ReturnType<typeof fetchGuests>> = [];
    try {
      guests = await fetchGuests(token);
    } catch {
      return;
    }
    guestsList.replaceChildren();
    if (guests.length === 0) {
      const empty = document.createElement("li");
      empty.className = "rm-empty";
      empty.textContent = "Aucun invité n'a de morceau en attente.";
      guestsList.append(empty);
      return;
    }
    for (const guest of guests) {
      const item = document.createElement("li");
      item.className = "rm-row rm-guest-row";
      const info = document.createElement("span");
      info.className = "rm-row-info";
      const name = document.createElement("span");
      name.className = "rm-row-title";
      name.textContent = `${guest.name === "" ? "Invité anonyme" : guest.name}${guest.blocked ? " (bloqué)" : ""}`;
      const meta = document.createElement("span");
      meta.className = "rm-row-meta";
      meta.textContent = `${guest.count} morceau${guest.count > 1 ? "x" : ""} en attente`;
      info.append(name, meta);
      const actions = document.createElement("span");
      actions.className = "rm-row-actions";
      const removeAll = makeIconButton("Retirer", `Retirer tous les morceaux de ${guest.name || "cet invité"}`, "remove", "is-danger");
      removeAll.addEventListener("click", () => void mutate(() => clearGuestQueue(guest.owner, token)));
      const block = document.createElement("button");
      block.type = "button";
      block.className = "rm-btn rm-btn-subtle rm-btn-small";
      block.textContent = guest.blocked ? "Débloquer" : "Bloquer";
      block.addEventListener("click", () => {
        void blockGuest(guest.owner, !guest.blocked, token)
          .then(() => showToast(guest.blocked ? "Invité débloqué." : "Invité bloqué."))
          .catch((error) => showToast(errorMessage(error)))
          .finally(() => void refreshGuests());
      });
      actions.append(removeAll, block);
      item.append(info, actions);
      guestsList.append(item);
    }
  }

  if (!isGuest) {
    const section = document.createElement("section");
    section.className = "rm-card rm-guests";
    const title = document.createElement("h2");
    title.className = "rm-card-title";
    title.textContent = "Invités";
    guestsList = document.createElement("ul");
    guestsList.className = "rm-results";
    section.append(title, guestsList);
    queuePanel.append(section);
    void refreshGuests();
  }

  // Liste initiale de la bibliothèque et suggestions, pour ne pas ouvrir un écran vide.
  renderRecentSearches();
  void runSearch("");
  if (isGuest) {
    activateTab("add");
  }
}
