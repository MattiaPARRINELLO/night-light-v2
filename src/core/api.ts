import type { Analysis } from "../types";

export interface JobTimings {
  /** Horodatage de détection, en millisecondes epoch. */
  detectedAt?: number;
  queueMs?: number;
  foundMs?: number;
  downloadedMs?: number;
  resolvedMs?: number;
  analysisMs?: number;
  analyzedMs?: number;
  partialMs?: number;
  quickAnalysisMs?: number;
  totalMs?: number;
  audioCache?: boolean;
  analysisCache?: boolean;
  analysisPhases?: Record<string, number>;
  loadavg?: number[];
  activeJobs?: number;
  analysisError?: string;
  retrieval?: {
    searchMs: number;
    validationMs: number;
    downloadMs: number;
    cacheMs: number;
    totalMs: number;
  };
}

export interface JobResponse {
  jobId: string;
  status: JobStatus;
  progress: number;
  phase: string;
  message?: string;
  filename?: string;
  sizeBytes?: number;
  duration?: number;
  result?: { analysis: Analysis; partial?: boolean };
  timings?: JobTimings;
  error?: { code: string; message: string; detail?: string };
}

export type JobStatus = "queued" | "running" | "done" | "error";

export interface Limits {
  maxFileBytes: number;
  maxDurationSec: number;
}

export interface HealthResponse {
  status: "ok";
  limits: Limits;
  formats: string[];
  tools: { librosa: string; soundfile: string; ffmpeg: boolean };
  audioRetention?: string;
  demo?: { available: boolean };
  library?: LibraryStatus;
}

export class ApiError extends Error {
  readonly code: string;
  readonly detail?: string;
  readonly status?: number;

  constructor(message: string, code = "api_error", detail?: string, status?: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.detail = detail;
    this.status = status;
  }
}

async function parseJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { error: { code: "bad_response", message: text.slice(0, 400) || "Réponse illisible du serveur." } };
  }
}

function toApiError(payload: unknown, status?: number): ApiError {
  const record = payload as { error?: { code?: string; message?: string; detail?: string }; detail?: string } | null;
  const code = record?.error?.code ?? "error";
  const message = record?.error?.message ?? record?.detail ?? `Le serveur a refusé la requête (${status ?? "?"}).`;
  return new ApiError(message, code, record?.error?.detail, status);
}

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  const response = await fetch("/api/health", { signal });
  if (!response.ok) {
    throw new ApiError("Serveur d'analyse indisponible.", "server_unavailable", undefined, response.status);
  }
  return (await parseJson(response)) as HealthResponse;
}

export type PlaybackMode = "local" | "player" | "both";

export interface ServerPreferences {
  musicDir: string;
  playbackMode: PlaybackMode;
  onboardingCompleted: boolean;
  reduceFlashes: boolean;
  language: string;
}

export interface SecretState {
  configured: boolean;
  /** Origine du secret : environnement du serveur ou fichier écrit par l'interface. */
  source: "env" | "file" | null;
}

export interface SettingsResponse {
  values: ServerPreferences & Record<string, unknown>;
  restartRequired?: string[];
  secrets?: {
    deezerArl?: SecretState;
    groqApiKey?: SecretState;
  };
}

export async function fetchSettings(signal?: AbortSignal): Promise<SettingsResponse> {
  const response = await fetch("/api/settings", { signal });
  if (!response.ok) throw toApiError(await parseJson(response), response.status);
  return (await parseJson(response)) as SettingsResponse;
}

/**
 * Enregistre ou efface (chaîne vide) le cookie ARL Deezer.
 *
 * Le serveur l'écrit dans `secrets.json` (0600) et ne le renvoie jamais : la
 * réponse ne porte que l'état `configured` et son origine.
 */
export async function saveDeezerArl(arl: string): Promise<SettingsResponse> {
  const response = await fetch("/api/settings/deezer-arl", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ arl }),
  });
  if (!response.ok) throw toApiError(await parseJson(response), response.status);
  return (await parseJson(response)) as SettingsResponse;
}

/**
 * Enregistre ou efface (chaîne vide) la clé Groq des mots marquants.
 *
 * Même contrat que le cookie Deezer : `secrets.json` en 0600, valeur jamais
 * renvoyée, `GROQ_API_KEY` en environnement prioritaire.
 */
export async function saveGroqKey(key: string): Promise<SettingsResponse> {
  const response = await fetch("/api/settings/groq-key", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key }),
  });
  if (!response.ok) throw toApiError(await parseJson(response), response.status);
  return (await parseJson(response)) as SettingsResponse;
}

export async function patchSettings(
  patch: Partial<ServerPreferences> & Record<string, unknown>,
): Promise<SettingsResponse> {
  const response = await fetch("/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!response.ok) throw toApiError(await parseJson(response), response.status);
  return (await parseJson(response)) as SettingsResponse;
}

export interface LibraryStatus {
  configured: boolean;
  ok: boolean;
  path: string;
  defaultPath: string;
  exists: boolean;
  count: number;
  truncated: boolean;
  formats: string[];
}

export async function fetchLibraryStatus(path: string, signal?: AbortSignal): Promise<LibraryStatus> {
  const params = new URLSearchParams();
  if (path !== "") params.set("path", path);
  const query = params.toString();
  const response = await fetch(`/api/library/status${query ? `?${query}` : ""}`, { signal });
  if (!response.ok) throw toApiError(await parseJson(response), response.status);
  return (await parseJson(response)) as LibraryStatus;
}

export interface LibraryTrack {
  key: string;
  path: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  format: string;
  sizeBytes: number;
  modifiedAt: number;
}

export interface LibraryResponse {
  root: string;
  count: number;
  total: number;
  truncated: boolean;
  formats: string[];
  items: LibraryTrack[];
}

export async function fetchLibrary(
  query = "",
  limit = 200,
  signal?: AbortSignal,
): Promise<LibraryResponse> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (query !== "") params.set("q", query);
  const response = await fetch(`/api/library?${params.toString()}`, { signal });
  if (!response.ok) throw toApiError(await parseJson(response), response.status);
  return (await parseJson(response)) as LibraryResponse;
}

export interface LibraryProgress {
  running: boolean;
  scanned: number;
  total: number;
  root: string;
}

/** Avancement du scan en cours, lisible pendant que la liste se charge. */
export async function fetchLibraryProgress(signal?: AbortSignal): Promise<LibraryProgress> {
  const response = await fetch("/api/library/progress", { signal });
  if (!response.ok) throw toApiError(await parseJson(response), response.status);
  return (await parseJson(response)) as LibraryProgress;
}

/** Corrige les métadonnées affichées d'un morceau, sans réécrire son fichier. */
export async function updateLibraryMetadata(
  path: string,
  metadata: { title: string; artist: string; album: string },
): Promise<void> {
  const response = await fetch("/api/library/metadata", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, ...metadata }),
  });
  if (!response.ok) throw toApiError(await parseJson(response), response.status);
}

/** Analyse un fichier de la bibliothèque, sans le renvoyer au serveur. */
export function playLibraryTrack(
  path: string,
  handlers: {
    onPhase?: (state: { progress: number; phase: string; detail: string }) => void;
    onPartial?: (analysis: Analysis, timings?: JobTimings, jobId?: string) => void;
    signal?: AbortSignal;
  } = {},
): Promise<{ jobId: string; analysis: Analysis; timings?: JobTimings }> {
  const { onPhase, onPartial, signal } = handlers;
  return fetch("/api/library/play", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
    signal,
  })
    .then(async (response) => {
      if (!response.ok) throw toApiError(await parseJson(response), response.status);
      const job = (await parseJson(response)) as JobResponse;
      const { analysis, timings } = await pollJob(job.jobId, onPhase, signal, onPartial);
      return { jobId: job.jobId, analysis, timings };
    })
    .catch((error) => {
      if (signal?.aborted === true || (error instanceof DOMException && error.name === "AbortError")) {
        throw new ApiError("Lecture annulée.", "aborted");
      }
      throw error;
    });
}

export interface HistoryEntry {
  key: string;
  path: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  jobId: string;
  playedAt: number;
}

export async function fetchHistory(limit = 50, signal?: AbortSignal): Promise<HistoryEntry[]> {
  const response = await fetch(`/api/history?limit=${limit}`, { signal });
  if (!response.ok) throw toApiError(await parseJson(response), response.status);
  const payload = (await parseJson(response)) as { items?: HistoryEntry[] };
  return Array.isArray(payload.items) ? payload.items : [];
}

export async function clearHistory(): Promise<void> {
  const response = await fetch("/api/history", { method: "DELETE" });
  if (!response.ok) throw toApiError(await parseJson(response), response.status);
}

export interface CacheCategory {
  id: string;
  label: string;
  bytes: number;
  entries: number;
  files: number;
}

export interface CacheReport {
  totalBytes: number;
  categories: CacheCategory[];
}

export async function fetchCache(signal?: AbortSignal): Promise<CacheReport> {
  const response = await fetch("/api/cache", { signal });
  if (!response.ok) throw toApiError(await parseJson(response), response.status);
  return (await parseJson(response)) as CacheReport;
}

export async function purgeCache(target: string): Promise<CacheReport> {
  const response = await fetch("/api/cache/purge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target, confirm: true }),
  });
  if (!response.ok) throw toApiError(await parseJson(response), response.status);
  return (await parseJson(response)) as CacheReport;
}

/** Envoie le fichier avec la progression réelle de l'upload (0..1). */
function uploadFile(file: File, onUploadProgress: (ratio: number) => void, signal?: AbortSignal): Promise<JobResponse> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", "/api/analyze");
    request.responseType = "text";
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onUploadProgress(clampRatio(event.loaded / event.total));
    };
    request.upload.onload = () => onUploadProgress(1);
    request.onload = () => {
      let payload: unknown;
      try {
        payload = JSON.parse(request.responseText) as unknown;
      } catch {
        reject(
          new ApiError(
            "Réponse illisible du serveur pendant l'envoi.",
            "bad_response",
            request.responseText.slice(0, 400),
          ),
        );
        return;
      }
      if (request.status >= 200 && request.status < 300) {
        resolve(payload as JobResponse);
        return;
      }
      reject(toApiError(payload, request.status));
    };
    request.onerror = () => reject(new ApiError("L'envoi a échoué : le serveur est injoignable.", "network"));
    request.ontimeout = () => reject(new ApiError("L'envoi a expiré.", "timeout"));
    request.onabort = () => reject(new ApiError("Envoi annulé.", "aborted"));
    if (signal !== undefined) {
      signal.addEventListener("abort", () => request.abort(), { once: true });
    }
    const body = new FormData();
    body.append("file", file, file.name);
    request.send(body);
  });
}

export async function fetchJob(jobId: string, signal?: AbortSignal): Promise<JobResponse> {
  const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, { signal });
  if (response.status === 404) {
    throw new ApiError("Analyse introuvable ou expirée.", "job_not_found", undefined, 404);
  }
  if (!response.ok) throw toApiError(await parseJson(response), response.status);
  return (await parseJson(response)) as JobResponse;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new ApiError("Analyse annulée.", "aborted"));
      },
      { once: true },
    );
  });
}

/**
 * Envoie le fichier puis suit l'analyse jusqu'à son terme.
 * `onPhase` reçoit la progression réelle (upload puis phases d'analyse).
 */
export function uploadAndAnalyze(
  file: File,
  handlers: {
    onUploadProgress?: (ratio: number) => void;
    onPhase?: (state: { progress: number; phase: string; detail: string }) => void;
    onPartial?: (analysis: Analysis, timings?: JobTimings, jobId?: string) => void;
    signal?: AbortSignal;
  } = {},
): Promise<{ jobId: string; analysis: Analysis; timings?: JobTimings }> {
  const { onUploadProgress, onPhase, onPartial, signal } = handlers;
  return new Promise((resolve, reject) => {
    uploadFile(file, (ratio) => onUploadProgress?.(ratio), signal)
      .then(async (job) => {
        try {
          const { analysis, timings } = await pollJob(job.jobId, onPhase, signal, onPartial);
          resolve({ jobId: job.jobId, analysis, timings });
        } catch (error) {
          reject(error);
        }
      })
      .catch(reject);
  });
}

async function pollJob(
  jobId: string,
  onPhase: ((state: { progress: number; phase: string; detail: string }) => void) | undefined,
  signal?: AbortSignal,
  onPartial?: (analysis: Analysis, timings?: JobTimings, jobId?: string) => void,
): Promise<{ analysis: Analysis; timings?: JobTimings }> {
  const started = Date.now();
  const timeoutMs = 12 * 60 * 1000;
  return new Promise((resolve, reject) => {
    let done = false;
    let lastPartial = "";
    let source: EventSource | null = null;
    let watchdog = 0;
    let lastEvent = Date.now();
    let fallbackStarted = false;

    const cleanup = (): void => {
      if (source !== null) {
        source.close();
        source = null;
      }
      if (watchdog !== 0) {
        window.clearInterval(watchdog);
        watchdog = 0;
      }
      signal?.removeEventListener("abort", onAbort);
    };
    const fail = (error: unknown): void => {
      if (done) return;
      done = true;
      cleanup();
      reject(error);
    };
    const consume = (job: JobResponse): void => {
      if (done) return;
      if (job.status === "done") {
        const analysis = job.result?.analysis;
        if (analysis === undefined) {
          fail(new ApiError("Analyse terminée mais données absentes.", "empty_result"));
          return;
        }
        done = true;
        cleanup();
        onPhase?.({ progress: 1, phase: "Terminé", detail: "Spectacle prêt." });
        resolve({ analysis, timings: job.timings });
        return;
      }
      if (job.result?.partial === true && job.result.analysis !== undefined) {
        const partial = job.result.analysis;
        const signature = `${partial.coverage?.join(",") ?? ""}|${partial.tempo}`;
        if (signature !== lastPartial) {
          lastPartial = signature;
          onPartial?.(partial, job.timings, jobId);
        }
      }
      if (job.status === "error") {
        fail(
          new ApiError(
            job.error?.message ?? "L'analyse a échoué.",
            job.error?.code ?? "analysis_error",
            job.error?.detail,
          ),
        );
        return;
      }
      onPhase?.({ progress: job.progress, phase: job.phase, detail: job.message ?? "" });
      if (Date.now() - started > timeoutMs) {
        fail(new ApiError("L'analyse prend trop de temps, essaie un morceau plus court.", "timeout"));
      }
    };

    const fallbackLoop = async (): Promise<void> => {
      while (!done) {
        if (signal?.aborted === true) {
          fail(new ApiError("Analyse annulée.", "aborted"));
          return;
        }
        try {
          const job = await fetchJob(jobId, signal);
          consume(job);
        } catch (error) {
          fail(error);
          return;
        }
        if (done) return;
        await delay(400, signal);
      }
    };
    const startFallback = (): void => {
      if (done || fallbackStarted) return;
      fallbackStarted = true;
      if (source !== null) {
        source.close();
        source = null;
      }
      void fallbackLoop();
    };
    const onAbort = (): void => fail(new ApiError("Analyse annulée.", "aborted"));
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted === true) {
      onAbort();
      return;
    }
    if (typeof EventSource === "undefined") {
      startFallback();
      return;
    }
    // SSE d'abord ; le polling ne prend le relais que si le flux est coupé ou
    // silencieux pendant plus de 5 s.
    source = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/stream`);
    source.onmessage = (event) => {
      lastEvent = Date.now();
      try {
        consume(JSON.parse(event.data) as JobResponse);
      } catch {
        // Une ligne illisible ne doit pas couper le flux.
      }
    };
    source.onerror = () => startFallback();
    watchdog = window.setInterval(() => {
      if (Date.now() - lastEvent > 5000) startFallback();
    }, 1000);
  });
}

export function audioUrl(jobId: string): string {
  return `/api/track/${encodeURIComponent(jobId)}`;
}

/** Récupère une analyse déjà faite (rejeu sans nouvelle analyse). */
export async function fetchAnalysis(jobId: string, signal?: AbortSignal): Promise<Analysis> {
  const job = await fetchJob(jobId, signal);
  const analysis = job.result?.analysis;
  if (analysis === undefined || job.status !== "done") {
    throw new ApiError("Analyse indisponible.", "job_not_found");
  }
  return analysis;
}

export function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export interface ResolveRequest {
  title: string;
  artist?: string;
  durationSec?: number;
  trackKey?: string;
  /** Identifiant Deezer exact, quand le lecteur l'expose. */
  deezerId?: string;
  /** Résolution de fond (préchargement) qui ne remplace pas le morceau courant. */
  background?: boolean;
}

export async function submitResolve(
  request: ResolveRequest,
  signal?: AbortSignal,
): Promise<JobResponse> {
  let response: Response;
  try {
    response = await fetch("/api/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: request.title,
        artist: request.artist ?? "",
        duration_sec: request.durationSec,
        track_key: request.trackKey,
        deezer_id: request.deezerId,
        background: request.background === true,
      }),
      signal,
    });
  } catch (error) {
    // `fetch` rejette avec un DOMException `AbortError`, pas avec notre
    // ApiError : sans cette conversion, une résolution remplacée par un autre
    // morceau était journalisée comme un échec de récupération.
    if (signal?.aborted === true || (error instanceof DOMException && error.name === "AbortError")) {
      throw new ApiError("Recherche annulée.", "aborted");
    }
    throw new ApiError(
      "Serveur d'analyse injoignable.",
      "server_unavailable",
      error instanceof Error ? error.message : String(error),
    );
  }
  if (!response.ok) {
    throw toApiError(await parseJson(response), response.status);
  }
  return (await parseJson(response)) as JobResponse;
}

/**
 * Une erreur passagère mérite une relance automatique : serveur momentanément
 * indisponible, 5xx, réponse illisible. Les refus définitifs (morceau absent,
 * Deezer non configuré, morceau devenu périmé) n'en méritent pas.
 */
export function isTransientResolveError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  if (error.code === "aborted") return false;
  if (error.status !== undefined && error.status >= 500) return true;
  return error.code === "server_unavailable" || error.code === "bad_response" || error.code === "timeout";
}

/** Délai avant la n-ième relance (0 = première relance), ou `null` si on arrête. */
export function resolveRetryDelayMs(attempt: number): number | null {
  const delays = [2000, 5000, 15000];
  return delays[attempt] ?? null;
}

/**
 * Le serveur n'a trouvé aucun candidat pour les métadonnées annoncées.
 *
 * Le lecteur publie parfois un titre avant que l'artiste ou la durée ne soient
 * stabilisés : une relance courte vaut mieux qu'un échec définitif pour ce
 * morceau.
 */
export function isUnrecognizedTrackError(error: unknown): boolean {
  return error instanceof ApiError && error.code === "no_match";
}

/**
 * Délai avant la n-ième relance d'un morceau non reconnu (1 à 2 s), ou `null`
 * si on arrête. Volontairement plus court que la relance d'une panne serveur :
 * la métadonnée du lecteur se corrige en quelques secondes, pas en quinze.
 */
export function resolveUnrecognizedRetryDelayMs(attempt: number): number | null {
  const delays = [1500, 2000];
  return delays[attempt] ?? null;
}

export function resolveAndAnalyze(
  title: string,
  artist: string,
  durationSec: number | undefined,
  handlers: {
    onPhase?: (state: { progress: number; phase: string; detail: string }) => void;
    onPartial?: (analysis: Analysis, timings?: JobTimings, jobId?: string) => void;
    signal?: AbortSignal;
    background?: boolean;
  } = {},
  trackKey?: string,
  deezerId?: string,
): Promise<{ jobId: string; analysis: Analysis; timings?: JobTimings }> {
  const { onPhase, onPartial, signal, background } = handlers;
  return new Promise((resolve, reject) => {
    submitResolve(
      { title, artist, durationSec, trackKey, deezerId, background: background === true },
      signal,
    )
      .then(async (job) => {
        try {
          const { analysis, timings } = await pollJob(job.jobId, onPhase, signal, onPartial);
          resolve({ jobId: job.jobId, analysis, timings });
        } catch (error) {
          reject(error);
        }
      })
      .catch(reject);
  });
}


export interface NowPlayingResponse {
  available: boolean;
  player: string;
  status: string;
  title: string;
  artist: string;
  album: string;
  durationSec?: number | null;
  positionSec?: number | null;
  updatedAt: number;
  ambiguous: boolean;
  error?: string;
  /** Piste Deezer exacte, quand le lecteur l'expose. */
  deezerId?: string;
  /** Audio de la piste déjà sur disque, vérifié côté serveur. */
  audioCached?: boolean;
  /** Analyse de la piste déjà sur disque, vérifiée côté serveur. */
  analysisCached?: boolean;
}

/**
 * Convertit la charge utile serveur (snake_case) vers le type de l'interface.
 * Sans ce passage, `positionSec`, `durationSec` et `updatedAt` restent
 * indéfinis : le show ne reprend jamais à la position du lecteur et la durée du
 * morceau n'est pas transmise à la résolution.
 */
export function normalizeNowPlaying(raw: Record<string, unknown>): NowPlayingResponse {
  const numberOrNull = (value: unknown): number | null => {
    if (value === null || value === undefined) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  return {
    available: Boolean(raw.available),
    player: String(raw.player ?? ""),
    status: String(raw.status ?? "unknown"),
    title: String(raw.title ?? ""),
    artist: String(raw.artist ?? ""),
    album: String(raw.album ?? ""),
    durationSec: numberOrNull(raw.duration_sec),
    positionSec: numberOrNull(raw.position_sec),
    updatedAt: numberOrNull(raw.updated_at) ?? 0,
    ambiguous: Boolean(raw.ambiguous),
    error: typeof raw.error === "string" ? raw.error : undefined,
    deezerId: typeof raw.deezer_id === "string" ? raw.deezer_id : undefined,
    audioCached: Boolean(raw.audio_cached),
    analysisCached: Boolean(raw.analysis_cached),
  };
}

export async function fetchNowPlaying(signal?: AbortSignal): Promise<NowPlayingResponse> {
  const response = await fetch("/api/now-playing", { signal });
  if (!response.ok) {
    throw new ApiError("Lecteur indisponible.", "now_playing_unavailable", undefined, response.status);
  }
  return normalizeNowPlaying((await parseJson(response)) as Record<string, unknown>);
}

export interface PlaybackPositionResponse {
  source: string;
  available: boolean;
  title: string;
  artist: string;
  album: string;
  status: string;
  positionMs: number;
  durationMs?: number | null;
  capturedAtMs: number;
  error?: string;
  match?: {
    accepted: boolean;
    titleSimilarity: number;
    artistSimilarity: number;
    durationDeltaSec: number | null;
    reasons: string[];
  } | null;
}

export async function fetchPlaybackPosition(
  title?: string,
  artist?: string,
  durationSec?: number,
  signal?: AbortSignal,
): Promise<PlaybackPositionResponse> {
  const params = new URLSearchParams();
  if (title !== undefined) params.set("title", title);
  if (artist !== undefined) params.set("artist", artist);
  if (durationSec !== undefined) params.set("duration_sec", String(durationSec));
  const query = params.toString();
  const response = await fetch(`/api/playback-position${query ? `?${query}` : ""}`, { signal });
  if (! response.ok) throw toApiError(await parseJson(response), response.status);
  const result = (await parseJson(response)) as unknown as Record<string, unknown>;
  const match = result.match as Record<string, unknown> | undefined;
  return {
    source: String(result.source ?? "none"),
    available: Boolean(result.available),
    title: String(result.title ?? ""),
    artist: String(result.artist ?? ""),
    album: String(result.album ?? ""),
    status: String(result.status ?? "stopped"),
    positionMs: Number(result.position_ms ?? 0),
    durationMs: result.duration_ms === null ? null : Number(result.duration_ms ?? 0),
    capturedAtMs: Math.round(Number(result.captured_at ?? 0) * 1000),
    error: typeof result.error === "string" ? result.error : undefined,
    match:
      match === undefined || match === null
        ? null
        : {
            accepted: Boolean(match.accepted),
            titleSimilarity: Number(match.title_similarity ?? 0),
            artistSimilarity: Number(match.artist_similarity ?? 0),
            durationDeltaSec: match.duration_delta_sec === null ? null : Number(match.duration_delta_sec ?? 0),
            reasons: Array.isArray(match.reasons) ? (match.reasons as string[]) : [],
          },
  };
}
