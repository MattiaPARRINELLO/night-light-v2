/**
 * Résolution d'un morceau par titre/artiste, et suivi du lecteur externe.
 * Méthodes greffées sur `App` (voir le commentaire d'en-tête de `app.ts`).
 */

import type { App } from "./app";
import {
  ApiError,
  fetchNowPlaying,
  isTransientResolveError,
  isUnrecognizedTrackError,
  normalizeNowPlaying,
  resolveAndAnalyze,
  resolveRetryDelayMs,
  resolveUnrecognizedRetryDelayMs,
  type JobTimings,
} from "../core/api";
import { msText } from "../core/debug";
import { detectedTrackKey, detectedTrackLabel, hasDetectedTrack, shouldAutoResolve, shouldFallbackToPolling, shouldRetryAfterDurationChange } from "../core/nowPlaying";
import { trackColorKey } from "../core/show";
import { el, setShowError, setUploadState, showScreen } from "./ui";

declare module "./app" {
  interface App {
    bindResolve(): void;
    handleResolve(
      title: string,
      artist: string,
      duration: number | undefined,
      trackKey?: string,
      auto?: boolean,
      deezerId?: string,
    ): Promise<void>;
    pollNowPlaying(): Promise<void>;
    updateNowPlayingUI(): void;
    maybeAutoResolve(): Promise<void>;
    scheduleAutoResolve(delayMs?: number): void;
    cancelScheduledAutoResolve(): void;
    scheduleAutoRetry(
      title: string,
      artist: string,
      duration: number | undefined,
      trackKey: string,
      deezerId?: string,
      unrecognized?: boolean,
    ): boolean;
    cancelAutoRetry(): void;
    bindNowPlayingStream(): void;
    receiveNowPlaying(raw: Record<string, unknown>): void;
    startNowPlayingPolling(): void;
    stopNowPlayingPolling(): void;
    beginTrackTimings(): void;
    applyJobTimings(timings: JobTimings | undefined): void;
    markSynced(): void;
    markFirstFrame(): void;
  }
}

export function installResolve(Target: { prototype: App }): void {
  /** Ouvre une nouvelle chronologie au moment où le morceau est détecté. */
  Target.prototype.beginTrackTimings = function (this: App): void {
    this.trackTimings = {
      detectedAt: Date.now(),
      foundMs: null,
      downloadedMs: null,
      analyzedMs: null,
      partialMs: null,
      syncedMs: null,
      firstFrameMs: null,
      planMs: null,
      audioCache: false,
      analysisCache: false,
      phases: null,
    };
  };

  /** Reporte les mesures serveur sur la chronologie affichée par le dashboard. */
  Target.prototype.applyJobTimings = function (this: App, timings: JobTimings | undefined): void {
    if (this.trackTimings === null) this.beginTrackTimings();
    const current = this.trackTimings;
    if (current === null || timings === undefined) return;
    // La chronologie front commence à la détection (SSE) ; le serveur compte à
    // partir de la création du job, un peu plus tard. On garde la plus ancienne
    // origine et on décale les étapes serveur de cet écart.
    const serverBase =
      typeof timings.detectedAt === "number" && timings.detectedAt > 0
        ? timings.detectedAt
        : current.detectedAt;
    const base = Math.min(current.detectedAt, serverBase);
    const offset = Math.max(0, serverBase - base);
    current.detectedAt = base;
    if (timings.foundMs !== undefined) current.foundMs = Math.round(offset + timings.foundMs);
    if (timings.downloadedMs !== undefined) {
      current.downloadedMs = Math.round(offset + timings.downloadedMs);
    }
    if (timings.analyzedMs !== undefined) current.analyzedMs = Math.round(offset + timings.analyzedMs);
    if (timings.partialMs !== undefined) current.partialMs = Math.round(offset + timings.partialMs);
    current.audioCache = timings.audioCache === true;
    current.analysisCache = timings.analysisCache === true;
    if (timings.analysisPhases !== undefined) current.phases = { ...timings.analysisPhases };
  };

  /** Marque le moment où le show est calé sur le lecteur. */
  Target.prototype.markSynced = function (this: App): void {
    if (this.trackTimings === null) return;
    this.trackTimings.syncedMs = Math.max(0, Date.now() - this.trackTimings.detectedAt);
  };

  /** Marque la première image réellement dessinée après le calage. */
  Target.prototype.markFirstFrame = function (this: App): void {
    const timings = this.trackTimings;
    if (timings === null || timings.syncedMs === null || timings.firstFrameMs !== null) return;
    timings.firstFrameMs = Math.max(timings.syncedMs, Date.now() - timings.detectedAt);
  };

  /** Annule la relance programmée, quel qu'en soit le motif. */
  Target.prototype.cancelAutoRetry = function (this: App): void {
    if (this.autoRetryTimer !== null) {
      window.clearTimeout(this.autoRetryTimer);
      this.autoRetryTimer = null;
    }
    this.autoRetryKey = "";
    this.autoRetryAttempt = 0;
    this.autoRetryUnrecognized = false;
  };

  /**
   * Programme une nouvelle tentative après un échec passager (serveur
   * redémarré, 5xx, réseau) ou un morceau non reconnu. Une seule relance à la
   * fois, et uniquement si le lecteur joue toujours le même morceau : sinon le
   * morceau suivant a déjà pris la main.
   */
  Target.prototype.scheduleAutoRetry = function (
    this: App,
    title: string,
    artist: string,
    duration: number | undefined,
    trackKey: string,
    deezerId?: string,
    unrecognized = false,
  ): boolean {
    // Les deux motifs n'ont pas la même urgence : un morceau non reconnu se
    // retente en 1 à 2 s, une panne serveur s'espace. Le compteur repart de
    // zéro quand le motif change pour ne pas mélanger les deux séquences.
    if (this.autoRetryUnrecognized !== unrecognized) {
      this.autoRetryUnrecognized = unrecognized;
      this.autoRetryAttempt = 0;
    }
    const delay = unrecognized
      ? resolveUnrecognizedRetryDelayMs(this.autoRetryAttempt)
      : resolveRetryDelayMs(this.autoRetryAttempt);
    if (delay === null) return false;
    if (this.nowPlaying === null || detectedTrackKey(this.nowPlaying) !== trackKey) return false;
    if (!shouldAutoResolve(this.nowPlaying)) return false;
    if (this.autoRetryTimer !== null) window.clearTimeout(this.autoRetryTimer);
    this.autoRetryKey = trackKey;
    this.autoRetryAttempt += 1;
    this.debug("analyse", "nouvelle tentative de récupération programmée", {
      dansMs: delay,
      essai: this.autoRetryAttempt,
    });
    this.autoRetryTimer = window.setTimeout(() => {
      this.autoRetryTimer = null;
      if (this.nowPlaying === null || detectedTrackKey(this.nowPlaying) !== trackKey) return;
      if (!shouldAutoResolve(this.nowPlaying)) return;
      // Une action manuelle a repris la main : elle ne doit pas être doublée.
      if (this.analysisController !== null) return;
      void this.handleResolve(title, artist, duration, trackKey, true, deezerId);
    }, delay);
    return true;
  };

  /** Annule la résolution automatique différée, si elle attend encore. */
  Target.prototype.cancelScheduledAutoResolve = function (this: App): void {
    if (this.autoResolveTimer !== null) {
      window.clearTimeout(this.autoResolveTimer);
      this.autoResolveTimer = null;
    }
  };

  /**
   * Diffère la résolution automatique de quelques centaines de millisecondes.
   *
   * Un lecteur annonce souvent le nouveau titre puis, un instant plus tard, sa
   * durée. Résoudre sur la première trame partait avec la durée du morceau
   * précédent : tous les candidats étaient écartés (« durée incompatible »).
   * Chaque nouvelle trame repousse l'échéance jusqu'à ce que l'état se stabilise.
   */
  Target.prototype.scheduleAutoResolve = function (this: App, delayMs = 300): void {
    this.cancelScheduledAutoResolve();
    this.autoResolveTimer = window.setTimeout(() => {
      this.autoResolveTimer = null;
      void this.maybeAutoResolve();
    }, delayMs);
  };

  Target.prototype.bindResolve = function (this: App): void {
    const form = el<HTMLFormElement>("resolve-form");
    const status = el<HTMLElement>("resolve-status");
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const title = el<HTMLInputElement>("resolve-title").value.trim();
      const artist = el<HTMLInputElement>("resolve-artist").value.trim();
      const rawDuration = el<HTMLInputElement>("resolve-duration").value.trim();
      const duration = rawDuration === "" ? undefined : Number(rawDuration);
      if (title === "" || artist === "") {
        status.hidden = false;
        status.classList.add("is-error");
        status.textContent = "Le titre et l'artiste sont requis.";
        return;
      }
      if (duration !== undefined && (!Number.isFinite(duration) || duration <= 0)) {
        status.hidden = false;
        status.classList.add("is-error");
        status.textContent = "La durée doit être un nombre positif.";
        return;
      }
      status.hidden = false;
      status.classList.remove("is-error");
      status.textContent = "Recherche en cours…";
      void this.handleResolve(title, artist, duration);
    });
  };

  Target.prototype.handleResolve = async function (
    this: App,
    title: string,
    artist: string,
    duration: number | undefined,
    trackKey?: string,
    auto = false,
    deezerId?: string,
  ): Promise<void> {
    const status = el<HTMLElement>("resolve-status");
    // Une action manuelle prend la main : elle annule toute relance programmée.
    if (!auto) {
      this.cancelAutoRetry();
      this.cancelScheduledAutoResolve();
    }
    // Chaque tentative porte un numéro : une résolution remplacée par un morceau
    // plus récent s'arrête en silence, sans toucher à l'écran ni au show.
    const seq = (this.resolveSeq += 1);
    const startedAt = performance.now();
    if (!auto || this.trackTimings === null) this.beginTrackTimings();
    // Toute nouvelle résolution — manuelle comprise — annule la précédente :
    // elle ne doit ni continuer à télécharger pour rien, ni écraser son résultat.
    if (this.analysisController !== null) this.analysisController.abort();
    const controller = new AbortController();
    this.analysisController = controller;
    this.autoResolving = auto;
    this.pendingTitle = title;
    // La palette suit le morceau, pas les mesures. La clé est capturée ici et
    // rangée avec chaque analyse déposée dans `pendingAnalysis` : elle ne bouge
    // plus, même quand l'analyse rapide est remplacée par l'analyse finale.
    const colorKey = trackColorKey(title, artist);
    this.pendingAnalysis = null;
    this.pendingAnalysisKey = "";
    // Une nouvelle tentative efface l'échec précédent. Le dock ne se masque que
    // pour une action manuelle : une résolution automatique doit laisser
    // l'écran de dépôt intact si elle échoue.
    this.resolveFailure = null;
    this.lastAutoFailure = null;
    if (!auto) el<HTMLElement>("dock-panel").classList.add("is-hidden");
    this.debug(
      "analyse",
      `recherche · « ${title} »${artist.trim() ? ` — ${artist}` : ""}`,
      duration === undefined ? undefined : { duree: `${duration.toFixed(0)} s` },
    );
    setUploadState({
      phase: "Recherche",
      progress: 0,
      detail: "Recherche du morceau sur Deezer",
      title,
      meta: "Résolution automatique",
    });
    let partialShown = false;
    let lastPhaseLine = "";
    try {
      const { jobId, analysis, timings } = await resolveAndAnalyze(
        title,
        artist,
        duration,
        {
          signal: controller.signal,
          onPhase: ({ progress, phase, detail }) => {
            setUploadState({ phase, progress, detail: detail.length > 0 ? detail : phase, title });
            // Une ligne par vrai changement de phase : le détail raconte le
            // travail en cours (candidats, téléchargement, montées…), sans
            // répéter la même phase toutes les quatre secondes.
            const line = detail.length > 0 ? `${phase} · ${detail}` : phase;
            if (line === lastPhaseLine) return;
            lastPhaseLine = line;
            this.debug("analyse", line, { progression: `${Math.round(progress * 100)} %` });
          },
          onPartial: (partial, partialTimings, partialJobId) => {
            if (seq !== this.resolveSeq) return;
            if (partialJobId !== undefined) this.jobId = partialJobId;
            partialShown = true;
            this.pendingAnalysis = partial;
            this.pendingAnalysisKey = colorKey;
            this.applyJobTimings(partialTimings);
            document.body.dataset.analysisReady = "true";
            this.debug("analyse", "analyse rapide prête · le show démarre", {
              couverture: partial.coverage === undefined ? "—" : `${partial.coverage[0].toFixed(0)}–${partial.coverage[1].toFixed(0)} s`,
              tempo: Number(partial.tempo.toFixed(1)),
              temps: partial.beats.length,
              duree: msText(partialTimings?.quickAnalysisMs),
            });
            void this.tryAutoSynced(title, artist, partial.duration, partial);
          },
        },
        trackKey,
        deezerId,
      );
      if (seq !== this.resolveSeq) return;
      this.jobId = jobId;
      this.pendingAnalysis = analysis;
      this.pendingAnalysisKey = colorKey;
      this.applyJobTimings(timings);
      document.body.dataset.analysisReady = "true";
      this.debug(
        "analyse",
        `morceau prêt · « ${title} »${artist.trim() ? ` — ${artist}` : ""}`,
        {
          duree: `${analysis.duration.toFixed(1)} s`,
          tempo: Number(analysis.tempo.toFixed(1)),
          temps: analysis.beats.length,
          sections: analysis.sections.length,
          montees: analysis.builds.length,
          recherche: msText(timings?.retrieval?.searchMs),
          validation: msText(timings?.retrieval?.validationMs),
          telechargement: msText(timings?.retrieval?.downloadMs),
          analyse: msText(timings?.analysisMs),
          total: msText(Math.round(performance.now() - startedAt)),
          cacheAudio: timings?.audioCache === true,
          cacheAnalyse: timings?.analysisCache === true,
        },
      );
      if (analysis.lyrics !== undefined) {
        this.debug("analyse", "paroles prêtes", {
          source: analysis.lyrics.source,
          lignes: analysis.lyrics.lines.length,
          motsMarquants: analysis.lyrics.keywords.length,
          refrains: analysis.lyrics.chorusLines.length,
          motAMot: analysis.lyrics.wordSynced,
        });
      }
      // Si le show partiel tourne déjà, on remplace le plan sans le relancer ;
      // sinon (analyse en cache, ou aucun calage encore) on tente le calage final.
      if (!partialShown || !this.updateSyncedAnalysis(analysis)) {
        void this.tryAutoSynced(title, artist, analysis.duration, analysis);
      }
      if (auto) this.cancelAutoRetry();
      status.hidden = true;
    } catch (error) {
      if (seq !== this.resolveSeq) return;
      if (error instanceof ApiError && error.code === "aborted") {
        this.debug("analyse", "recherche annulée par l'utilisateur");
        // Une résolution automatique interrompue (morceau sauté) ne doit pas
        // renvoyer l'utilisateur à l'écran de dépôt : le show continue.
        if (!auto) this.backToDrop();
        return;
      }
      const message = error instanceof Error ? error.message : "Erreur inconnue pendant la résolution.";
      const detail =
        error instanceof ApiError ? `${error.code}${error.detail ? ` — ${error.detail}` : ""}` : String(error);
      // Une résolution automatique qui échoue n'est pas forcément définitive :
      // un serveur redémarré ou un 5xx momentané mérite une relance. Un morceau
      // non reconnu aussi : les métadonnées annoncées par le lecteur peuvent se
      // corriger juste après. On garde le show en direct dans tous les cas,
      // sans écran d'erreur.
      const retryable = auto && isTransientResolveError(error);
      const unrecognized = auto && !retryable && isUnrecognizedTrackError(error);
      this.debug(
        "attention",
        retryable
          ? `morceau non récupéré automatiquement · ${message} · nouvel essai programmé`
          : unrecognized
            ? `morceau non reconnu · ${message} · nouvel essai dans 1 à 2 s`
            : `morceau non récupéré automatiquement · ${message}`,
        { message, detail },
      );
      if (auto) {
        // Échec normal côté show : on reste en direct et le dock reste visible.
        // L'état est publié vers le dashboard uniquement, jamais sur l'écran.
        this.resolveFailure = {
          title,
          artist,
          detail: error instanceof ApiError ? error.code : "erreur",
          at: Date.now(),
        };
        // Même clé = même morceau : le suivi du lecteur ne doit pas relancer
        // une résolution qui vient d'échouer. On retient la durée annoncée :
        // si le lecteur la corrige, `maybeAutoResolve` réarme la résolution.
        if (trackKey !== undefined) {
          this.lastAutoTrackKey = trackKey;
          this.lastAutoFailure = { key: trackKey, durationSec: duration ?? null };
        }
        el<HTMLElement>("dock-panel").classList.remove("is-hidden");
        if (!retryable && !unrecognized) {
          this.cancelAutoRetry();
        } else if (trackKey !== undefined) {
          this.scheduleAutoRetry(title, artist, duration, trackKey, deezerId, unrecognized);
        }
        return;
      }
      setShowError("Le morceau n'a pas pu être récupéré", message, detail);
      showScreen("error");
      status.hidden = false;
      status.classList.add("is-error");
      status.textContent = message;
    } finally {
      // Une résolution remplacée ne doit pas éteindre le contrôleur de la suivante.
      if (this.analysisController === controller) {
        this.analysisController = null;
        this.autoResolving = false;
      }
    }
  };

  /** Reçoit un morceau depuis le SSE : même traitement que le polling. */
  Target.prototype.receiveNowPlaying = function (this: App, raw: Record<string, unknown>): void {
    const data = normalizeNowPlaying(raw);
    const key = data.title.trim() === "" ? "" : detectedTrackKey(data);
    // La chronologie démarre à la détection réelle, pas à l'ouverture du job.
    if (key !== "" && key !== this.lastDetectedKey) {
      this.lastDetectedKey = key;
      this.beginTrackTimings();
      this.debug(
        "sync",
        `lecteur · « ${data.title} »${data.artist.trim() ? ` — ${data.artist}` : ""}`,
        {
          statut: data.status,
          application: data.player || "inconnue",
          duree: data.durationSec === null || data.durationSec === undefined ? undefined : `${data.durationSec.toFixed(0)} s`,
          position: data.positionSec === null || data.positionSec === undefined ? undefined : `${data.positionSec.toFixed(0)} s`,
          ambigu: data.ambiguous,
        },
      );
    }
    this.nowPlaying = data;
    this.nowPlayingLastEventAt = Date.now();
    this.stopNowPlayingPolling();
    this.updateNowPlayingUI();
    // Le dashboard lit ces deux libellés : ils doivent décrire ce que le
    // lecteur annonce maintenant, même hors synchronisation (direct, résolution
    // du morceau suivant). Sans ça, il restait figé sur le morceau précédent.
    if (data.title.trim() !== "") this.debugSync.playerTitle = data.title;
    if (!data.ambiguous && data.title.trim() !== "") this.debugSync.expectedTitle = data.title;
    // Le lecteur annonce le morceau suivant bien avant que son analyse soit
    // prête : on quitte immédiatement l'ancien show au lieu de le laisser
    // tourner (et se recaler sur le début du nouveau morceau). Plusieurs
    // lecteurs à la fois donnent un titre qui va et vient : on s'abstient.
    // Seule une lecture réelle compte : un titre en pause ou à l'arrêt peut
    // être celui d'un onglet de navigateur, et il ne doit pas couper le show.
    if (!data.ambiguous && data.status === "playing" && hasDetectedTrack(data)) {
      this.abandonSyncedShowForTrackChange(data.title);
    }
    // Une piste en cache attend une résolution immédiate : le moindre délai
    // rallonge le figement de la dernière image.
    this.scheduleAutoResolve(this.gapHold !== null ? 0 : 300);
  };

  Target.prototype.startNowPlayingPolling = function (this: App): void {
    if (this.nowPlayingPollTimer !== null) return;
    this.debug("sync", "SSE morceau indisponible · polling de secours");
    this.nowPlayingPollTimer = window.setInterval(() => void this.pollNowPlaying(), 1500);
    void this.pollNowPlaying();
  };

  Target.prototype.stopNowPlayingPolling = function (this: App): void {
    if (this.nowPlayingPollTimer === null) return;
    window.clearInterval(this.nowPlayingPollTimer);
    this.nowPlayingPollTimer = null;
  };

  /**
   * Ouvre le flux SSE des changements de morceau. Le polling ne sert plus que
   * de secours : il démarre si le flux tombe ou reste silencieux.
   */
  Target.prototype.bindNowPlayingStream = function (this: App): void {
    if (typeof EventSource === "undefined") {
      this.startNowPlayingPolling();
      return;
    }
    const source = new EventSource("/api/now-playing/stream");
    this.nowPlayingStream = source;
    // Sans horodatage initial, le watchdog concluait au silence avant même la
    // première trame et lançait le polling pour rien.
    this.nowPlayingLastEventAt = Date.now();
    const markAlive = (): void => {
      if (this.nowPlayingStream !== source) return;
      this.nowPlayingLastEventAt = Date.now();
    };
    source.onopen = () => {
      if (this.nowPlayingStream !== source) return;
      markAlive();
      this.debug("sync", "flux SSE morceau ouvert");
      this.stopNowPlayingPolling();
    };
    // Le serveur bat le flux même sans changement de morceau : ces pings
    // distinguent un flux vivant et silencieux d'une vraie coupure.
    source.addEventListener("ping", markAlive);
    source.onmessage = (event) => {
      if (this.nowPlayingStream !== source) return;
      markAlive();
      try {
        const raw = JSON.parse(event.data) as Record<string, unknown>;
        this.receiveNowPlaying(raw);
      } catch {
        // Une ligne illisible ne doit pas couper le flux.
      }
    };
    source.onerror = () => {
      if (this.nowPlayingStream === source) this.startNowPlayingPolling();
    };
    this.nowPlayingWatchdog = window.setInterval(() => {
      if (this.nowPlayingStream === null) return;
      const dead = shouldFallbackToPolling({
        readyState: this.nowPlayingStream.readyState,
        lastEventAt: this.nowPlayingLastEventAt,
        now: Date.now(),
      });
      if (dead) this.startNowPlayingPolling();
    }, 1000);
  };

  Target.prototype.pollNowPlaying = async function (this: App): Promise<void> {
    try {
      const data = await fetchNowPlaying();
      this.nowPlaying = data;
      const key = data.title.trim() === "" ? "" : detectedTrackKey(data);
      if (key !== "" && key !== this.lastDetectedKey) {
        this.lastDetectedKey = key;
        this.beginTrackTimings();
      }
      this.updateNowPlayingUI();
      if (data.title.trim() !== "") this.debugSync.playerTitle = data.title;
      if (!data.ambiguous && data.title.trim() !== "") this.debugSync.expectedTitle = data.title;
      if (!data.ambiguous && data.status === "playing" && hasDetectedTrack(data)) {
        this.abandonSyncedShowForTrackChange(data.title);
      }
      // Une piste en cache attend une résolution immédiate : le moindre délai
    // rallonge le figement de la dernière image.
    this.scheduleAutoResolve(this.gapHold !== null ? 0 : 300);
    } catch {
      // Service indisponible : on masque simplement l'indication.
      this.nowPlaying = null;
      const status = document.getElementById("resolve-detected");
      if (status !== null) status.hidden = true;
    }
  };

  Target.prototype.updateNowPlayingUI = function (this: App): void {
    const status = document.getElementById("resolve-detected");
    if (status === null) return;
    const label = detectedTrackLabel(this.nowPlaying);
    if (label === null) {
      status.hidden = true;
      return;
    }
    status.hidden = false;
    status.classList.remove("is-error");
    status.textContent = label;
  };

  Target.prototype.maybeAutoResolve = async function (this: App): Promise<void> {
    const data = this.nowPlaying;
    if (data === null || !shouldAutoResolve(data)) return;
    const key = detectedTrackKey(data);
    if (key === this.lastAutoTrackKey) {
      // Le même morceau peut d'abord être annoncé avec la durée du précédent,
      // puis avec la sienne : sans ce réarmement, l'échec de la première
      // tentative restait définitif jusqu'au morceau suivant.
      if (!shouldRetryAfterDurationChange(this.lastAutoFailure, key, data.durationSec)) return;
      this.lastAutoTrackKey = "";
      this.debug("analyse", "durée annoncée corrigée · nouvelle tentative", {
        titre: data.title,
        dureeSec: data.durationSec ?? "inconnue",
      });
    }
    // Nouveau morceau : la relance éventuellement programmée pour le précédent
    // n'a plus lieu d'être, et le compteur d'essais repart de zéro.
    if (this.autoRetryTimer !== null || this.autoRetryKey !== "") this.cancelAutoRetry();
    // Le morceau a changé. Si une résolution automatique tournait encore pour le
    // morceau précédent — qu'on vient de sauter —, on l'abandonne : c'est le
    // morceau écouté maintenant qui doit être prêt en premier, comme une pile.
    // Le serveur, lui, finira de télécharger le morceau sauté pour le garder en
    // stock, mais sans l'analyser ni l'afficher. Une action manuelle (dépôt ou
    // saisie) n'est jamais interrompue par le suivi du lecteur.
    if (this.analysisController !== null) {
      if (!this.autoResolving) return;
      this.analysisController.abort();
    }
    this.lastAutoTrackKey = key;
    el<HTMLInputElement>("resolve-title").value = data.title;
    el<HTMLInputElement>("resolve-artist").value = data.artist;
    if (data.durationSec !== null && data.durationSec !== undefined && data.durationSec > 0) {
      el<HTMLInputElement>("resolve-duration").value = String(Math.round(data.durationSec));
    }
    await this.handleResolve(
      data.title,
      data.artist,
      data.durationSec ?? undefined,
      key,
      true,
      data.deezerId,
    );
  };
}
