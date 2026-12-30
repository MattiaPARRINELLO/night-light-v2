/**
 * Écran lecteur de la file d'attente serveur.
 *
 * L'écran de show est le seul lecteur audio : il consomme le `QueueState`
 * poussé par le serveur, charge le morceau courant par les mêmes chemins que
 * la bibliothèque locale ou la résolution Deezer, et rapporte sa position.
 * Méthodes greffées sur `App` (voir le commentaire d'en-tête de `app.ts`).
 */

import type { App } from "./app";
import { audioUrl, playLibraryTrack, resolveAndAnalyze, type JobTimings } from "../core/api";
import type { Analysis } from "../types";
import {
  QueueLink,
  reportPlayback as sendPlaybackReport,
  takeQueueToken,
  type PlaybackReport,
  type QueueEntry,
  type QueueState,
} from "../shared/queue";

interface PendingEndReport {
  entryId: string;
  positionSec: number;
}

declare module "./app" {
  interface App {
    /** Lien WebSocket vers la file serveur. */
    queueLink: QueueLink | null;
    /** Jeton de télécommande, si l'écran a été ouvert hors boucle locale. */
    queueToken: string | undefined;
    /** Identifiant de l'entrée actuellement portée par l'écran. */
    queueEntryId: string | null;
    /** Chargement en cours du morceau courant, annulé au changement d'entrée. */
    queueLoadController: AbortController | null;
    /** Vrai quand la fin du morceau a déjà été rapportée pour l'entrée courante. */
    queueEndedReported: boolean;
    /** Rapport de fin en attente de transmission (coupure API). */
    queuePendingEndReport: PendingEndReport | null;
    /** Minuteur de nouvelle tentative du rapport de fin. */
    queueEndedRetryTimer: ReturnType<typeof setTimeout> | null;
    /** Numéro de la tentative courante du rapport de fin. */
    queueEndedRetryAttempt: number;
    /** Vrai quand le morceau courant a effectivement été confié au show. */
    queueReady: boolean;
    /** Le son jouait-il localement quand la liaison serveur s'est coupée ? */
    queuePlaybackIntent: boolean;
    /** Vrai dès que le WebSocket se rouvre après une coupure. */
    queueReconnectResume: boolean;
    /** Vrai quand l'utilisateur a mis en pause depuis l'écran du show. */
    queuePausedLocally: boolean;
    queuePrefetch: {
      entryId: string;
      controller: AbortController;
      jobId: string | null;
      analysis: Analysis | null;
      timings?: JobTimings;
    } | null;
    /** Minuteur du rapport de progression (une seconde). */
    queueProgressTimer: number | null;
    bindPlayerQueue(): void;
    applyPlayerState(state: QueueState): void;
    startQueueEntry(entry: QueueEntry, resumeAt?: number, startPaused?: boolean): void;
    scheduleQueuePrefetch(state: QueueState): void;
    beginQueuePrefetch(entry: QueueEntry, retry?: number): void;
    queueAudioFailed(): void;
    reportPlayback(
      status: PlaybackReport["status"],
      positionSec: number,
      entryId?: string | null,
    ): Promise<boolean>;
  }
}

/** Décision de l'écran face à un état reçu : arrêter, charger ou synchroniser. */
export type QueueTransition = "stop" | "load" | "sync";

export function queueTransition(entryId: string | null, current: QueueEntry | null): QueueTransition {
  if (current === null) return "stop";
  if (current.id !== entryId) return "load";
  return "sync";
}

/** Action audio à appliquer quand l'entrée courante est déjà chargée. */
export type QueuePlaybackAction = "none" | "pause" | "play";

export function queuePlaybackAction(
  status: QueueState["playback"]["status"],
  audioPaused: boolean,
  hasView: boolean,
  ending = false,
): QueuePlaybackAction {
  if (status === "paused") return audioPaused ? "none" : "pause";
  if (status === "playing") return audioPaused && hasView && !ending ? "play" : "none";
  return "none";
}

/** Une fin de morceau ne se rapporte qu'une fois, et seulement pour une entrée chargée. */
export function shouldReportEnded(entryId: string | null, alreadyReported: boolean): boolean {
  return entryId !== null && !alreadyReported;
}

/** Délai de repli exponentiel du rapport de fin, plafonné à 30 s. */
export function endedRetryDelay(attempt: number): number {
  return Math.min(30_000, 1_000 * 2 ** Math.min(Math.max(0, attempt - 1), 5));
}

function clearPrefetch(app: App): void {
  const prefetch = app.queuePrefetch ?? null;
  if (prefetch === null) return;
  prefetch.controller.abort();
  app.queuePrefetch = null;
}

function stopAudio(app: App): void {
  const audio = app.audio as { stop?: () => void; pause?: () => void } | undefined;
  if (audio === undefined) return;
  if (typeof audio.stop === "function") {
    audio.stop();
    return;
  }
  audio.pause?.();
}

/** Annule toute fin de morceau en attente d'envoi (changement d'entrée ou arrêt). */
export function cancelEndedReport(app: App): void {
  const timer = app.queueEndedRetryTimer ?? null;
  if (timer !== null) clearTimeout(timer);
  app.queueEndedRetryTimer = null;
  app.queuePendingEndReport = null;
  app.queueEndedRetryAttempt = 0;
}

/** Envoie le rapport de fin, avec nouvelle tentative tant que l'API ne répond pas. */
export function flushEndedReport(app: App): void {
  const pending = app.queuePendingEndReport ?? null;
  if (pending === null) return;
  if ((app.queueEntryId ?? null) !== pending.entryId) {
    cancelEndedReport(app);
    return;
  }
  const timer = app.queueEndedRetryTimer ?? null;
  if (timer !== null) {
    clearTimeout(timer);
    app.queueEndedRetryTimer = null;
  }
  void Promise.resolve(app.reportPlayback("ended", pending.positionSec, pending.entryId)).then(
    (sent) => {
      if ((app.queuePendingEndReport ?? null) !== pending) return;
      if (sent !== false) {
        app.queuePendingEndReport = null;
        app.queueEndedReported = true;
        app.queueEndedRetryAttempt = 0;
        return;
      }
      const attempt = (app.queueEndedRetryAttempt ?? 0) + 1;
      app.queueEndedRetryAttempt = attempt;
      app.queueEndedRetryTimer = setTimeout(() => {
        app.queueEndedRetryTimer = null;
        if ((app.queuePendingEndReport ?? null) === pending) flushEndedReport(app);
      }, endedRetryDelay(attempt));
    },
  );
}

/** Prépare l'envoi d'une fin de morceau pour une entrée précise. */
export function scheduleEndedReport(app: App, entryId: string, positionSec: number): void {
  app.queuePendingEndReport = { entryId, positionSec };
  app.queueEndedRetryAttempt = 0;
  flushEndedReport(app);
}

function audioMatchesCurrentJob(app: App): boolean {
  const source = (app.audio as { sourceUrl?: string | null }).sourceUrl;
  if (source === undefined || source === null) return true;
  if (typeof app.jobId !== "string" || app.jobId === "") return false;
  return source === audioUrl(app.jobId);
}

export function installPlayerQueue(Target: { prototype: App }): void {
  Target.prototype.bindPlayerQueue = function (this: App): void {
    this.queueToken = takeQueueToken();
    this.queueEntryId = null;
    this.queueLoadController = null;
    this.queueEndedReported = false;
    this.queuePendingEndReport = null;
    this.queueEndedRetryTimer = null;
    this.queueEndedRetryAttempt = 0;
    this.queueReady = false;
    this.queuePlaybackIntent = false;
    this.queueReconnectResume = false;
    this.queuePausedLocally = false;
    this.queuePrefetch = null;
    const token = this.queueToken;
    const link = new QueueLink({ ...(token === undefined ? {} : { token }), stageFrames: true });
    this.queueLink = link;
    let linkOpened = false;
    link.onStatus((status) => {
      if (this.queueLink !== link) return;
      if (status === "offline") {
        this.queuePlaybackIntent =
          this.queueEntryId !== null &&
          this.queueEntryId !== undefined &&
          !this.audio.paused;
        return;
      }
      if (status === "open") {
        if (linkOpened) {
          if (this.queueEntryId !== null) this.queueReconnectResume = true;
          // Un job préchargé avant la coupure peut avoir disparu au redémarrage
          // du serveur : on repart d'une résolution fraîche au prochain état.
          clearPrefetch(this);
          const audio = this.audio as { clearPrepared?: () => void };
          if (typeof audio.clearPrepared === "function") audio.clearPrepared();
        }
        linkOpened = true;
        if ((this.queuePendingEndReport ?? null) !== null) flushEndedReport(this);
      }
    });
    link.onState((state) => {
      if (this.queueLink !== link) return;
      this.applyPlayerState(state);
    });
    this.audio.onEnded(() => {
      const entryId = this.queueEntryId ?? null;
      const already =
        this.queueEndedReported || (this.queuePendingEndReport ?? null) !== null;
      if (!shouldReportEnded(entryId, already) || entryId === null) return;
      if (!audioMatchesCurrentJob(this)) return;
      scheduleEndedReport(this, entryId, this.audio.element.currentTime);
    });
    let recoveryTimer: number | null = null;
    let recoveryPosition = 0;
    let recovering = false;
    const clearRecovery = (): void => {
      if (recoveryTimer !== null) window.clearTimeout(recoveryTimer);
      recoveryTimer = null;
    };
    const scheduleRecovery = (): void => {
      if (recoveryTimer !== null || recovering) return;
      const element = this.audio.element;
      recoveryPosition = element.currentTime;
      recoveryTimer = window.setTimeout(() => {
        recoveryTimer = null;
        if (recovering) return;
        const entryId = this.queueEntryId ?? null;
        const jobId = this.jobId;
        const current = this.audio.element;
        if (
          entryId === null ||
          typeof jobId !== "string" ||
          jobId === "" ||
          this.audio.paused ||
          current.ended ||
          Math.abs(current.currentTime - recoveryPosition) > 0.05
        ) {
          return;
        }
        recovering = true;
        const resumeAt = current.currentTime;
        void this.audio
          .loadResilient(audioUrl(jobId))
          .then(() => {
            const resume = (): void => {
              try {
                this.audio.element.currentTime = Math.min(
                  resumeAt,
                  this.audio.duration || resumeAt,
                );
              } catch {
                // Position non applicable : on reprend au début.
              }
              void this.audio.play().catch(() => undefined);
              recovering = false;
            };
            if (this.audio.element.readyState >= 1) resume();
            else this.audio.element.addEventListener("loadedmetadata", resume, { once: true });
          })
          .catch(() => {
            recovering = false;
          });
      }, 1500);
    };
    this.audio.element.addEventListener("stalled", scheduleRecovery);
    this.audio.element.addEventListener("waiting", scheduleRecovery);
    this.audio.element.addEventListener("playing", clearRecovery);
    this.audio.element.addEventListener("timeupdate", clearRecovery);

    let fadeTimer: number | null = null;
    let fadeBase = 1;
    let fading = false;
    const clearFade = (restore: boolean): void => {
      if (fadeTimer !== null) window.clearInterval(fadeTimer);
      fadeTimer = null;
      if (restore && fading) this.audio.element.volume = fadeBase;
      fading = false;
    };
    this.audio.element.addEventListener("timeupdate", () => {
      const element = this.audio.element;
      const remaining = (element.duration || 0) - element.currentTime;
      if (
        fading ||
        element.paused ||
        !Number.isFinite(remaining) ||
        remaining <= 0 ||
        remaining > 0.25
      ) {
        return;
      }
      fading = true;
      fadeBase = element.volume;
      const startedAt = Date.now();
      fadeTimer = window.setInterval(() => {
        const progress = Math.min(1, (Date.now() - startedAt) / 250);
        element.volume = Math.max(0, fadeBase * (1 - progress));
        if (progress >= 1) clearFade(false);
      }, 20);
    });
    this.audio.element.addEventListener("ended", () => {
      const base = fadeBase;
      clearFade(false);
      this.audio.element.volume = base;
    });
    this.audio.element.addEventListener("seeked", () => clearFade(true));
    this.audio.element.addEventListener("pause", () => clearFade(true));
    this.audio.element.addEventListener("emptied", () => clearFade(true));

    const flushPendingOnHide = (): void => {
      const pending = this.queuePendingEndReport ?? null;
      if (pending === null) return;
      void this.reportPlayback("ended", pending.positionSec, pending.entryId);
    };
    window.addEventListener("pagehide", flushPendingOnHide);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushPendingOnHide();
    });

    if (this.queueProgressTimer !== null) window.clearInterval(this.queueProgressTimer);
    this.queueProgressTimer = window.setInterval(() => {
      if (this.queueEntryId === null || this.queueEntryId === undefined) return;
      if (this.audio.paused) return;
      if (this.queueEndedReported || (this.queuePendingEndReport ?? null) !== null) return;
      this.reportPlayback("playing", this.audio.element.currentTime);
    }, 4000);
  };

  Target.prototype.beginQueuePrefetch = function (
    this: App,
    next: QueueEntry,
    retry = 0,
  ): void {
    clearPrefetch(this);
    const prefetch = {
      entryId: next.id,
      controller: new AbortController(),
      jobId: null as string | null,
      analysis: null as Analysis | null,
      timings: undefined as JobTimings | undefined,
    };
    this.queuePrefetch = prefetch;
    const handlers = { signal: prefetch.controller.signal, background: true };
    const request =
      next.source === "library"
        ? playLibraryTrack(next.path ?? "", handlers)
        : resolveAndAnalyze(
            next.title,
            next.artist,
            next.durationSec || undefined,
            handlers,
            undefined,
            next.deezerId ?? undefined,
          );
    void request
      .then(async ({ jobId, analysis, timings }) => {
        if (this.queuePrefetch !== prefetch) return;
        const prepared = await this.audio.prepare(audioUrl(jobId));
        if (this.queuePrefetch !== prefetch) return;
        if (prepared === "expired") {
          // Ancien job après redémarrage du serveur : on jette ce prefetch et
          // on relance une résolution fraîche pour ne pas figer la file.
          this.queuePrefetch = null;
          prefetch.controller.abort();
          if (retry < 2) this.beginQueuePrefetch(next, retry + 1);
          return;
        }
        prefetch.jobId = jobId;
        prefetch.analysis = analysis;
        prefetch.timings = timings;
      })
      .catch(() => {
        if (this.queuePrefetch === prefetch) this.queuePrefetch = null;
      });
  };

  Target.prototype.scheduleQueuePrefetch = function (this: App, state: QueueState): void {
    const next = state.queue[0] ?? state.autoQueue[0] ?? null;
    if (next === null || next.id === state.current?.id) {
      clearPrefetch(this);
      return;
    }
    if (next.preparation === "error") {
      clearPrefetch(this);
      return;
    }
    const currentPrefetch = this.queuePrefetch ?? null;
    if (currentPrefetch !== null && currentPrefetch.entryId === next.id) return;
    clearPrefetch(this);
    this.beginQueuePrefetch(next, 0);
  };

  Target.prototype.applyPlayerState = function (this: App, state: QueueState): void {
    const known = this.queueEntryId ?? null;
    const current = state.current;
    const transition = queueTransition(known, current);
    if (transition === "stop" || current === null) {
      // Sans entrée connue de la file, l'écran n'est pas à nous : un morceau
      // local lancé hors file (upload, résolution) ne doit pas être coupé.
      if (known === null) return;
      this.queueLoadController?.abort();
      this.queueLoadController = null;
      cancelEndedReport(this);
      stopAudio(this);
      this.backToDrop();
      this.queueEntryId = null;
      this.queueEndedReported = false;
      this.queueReady = false;
      this.queuePausedLocally = false;
      clearPrefetch(this);
      return;
    }
    if (transition === "load") {
      this.queueLoadController?.abort();
      this.queueLoadController = null;
      cancelEndedReport(this);
      // Coupe l'ancien morceau avant de charger le nouveau, sinon les deux se
      // superposent et l'ancien peut rapporter sa fin pour la nouvelle entrée.
      stopAudio(this);
      const prefetched = this.queuePrefetch ?? null;
      if (prefetched !== null && prefetched.entryId !== current.id) clearPrefetch(this);
      this.queueEntryId = current.id;
      this.queueEndedReported = false;
      this.queueReady = false;
      const saved = Number.isFinite(state.playback.positionSec)
        ? state.playback.positionSec
        : 0;
      const resumeAt =
        (state.playback.status === "paused" || state.playback.status === "playing") &&
        saved > 0.5
          ? saved
          : 0;
      this.queueReconnectResume = false;
      this.queuePlaybackIntent = false;
      this.queuePausedLocally = false;
      const startPaused =
        state.playback.status === "paused" && state.playback.pausedByUser === true;
      this.startQueueEntry(current, resumeAt, startPaused);
      return;
    }
    if (this.queueReconnectResume) {
      this.queueReconnectResume = false;
      const wanted = this.queuePlaybackIntent;
      this.queuePlaybackIntent = false;
      if (wanted && state.playback.status === "playing") {
        const saved = Number.isFinite(state.playback.positionSec)
          ? state.playback.positionSec
          : 0;
        const element = this.audio.element;
        // Un simple pause passager ne justifie pas de recharger le média :
        // seule une vraie erreur du flux local relance le chargement.
        if (element.error !== null) {
          const target = Math.max(0, saved > 0.001 ? saved : this.audio.currentTime);
          void this.audio.loadResilient(audioUrl(this.jobId)).then(() => {
            const resume = (): void => {
              try {
                element.currentTime = Math.min(target, this.audio.duration || target);
              } catch {
                // Position non applicable : on reprend au début.
              }
              void this.audio.play().catch(() => undefined);
            };
            if (element.readyState >= 1) resume();
            else element.addEventListener("loadedmetadata", resume, { once: true });
          });
        } else if (this.audio.paused) {
          void this.audio.play().catch(() => undefined);
        }
        this.reportPlayback("playing", this.audio.paused ? saved : this.audio.currentTime);
        return;
      }
    }
    if (state.playback.status === "paused") this.queuePausedLocally = false;
    const ending =
      this.queuePausedLocally ||
      this.queueEndedReported ||
      (this.queuePendingEndReport ?? null) !== null ||
      this.audio.element.ended;
    const action = queuePlaybackAction(
      state.playback.status,
      this.audio.paused,
      this.queueReady && this.view !== null,
      ending,
    );
    if (action === "pause") this.audio.pause();
    if (action === "play") {
      void this.audio.play().catch(() => undefined);
    }
    this.scheduleQueuePrefetch(state);
  };

  Target.prototype.startQueueEntry = function (
    this: App,
    entry: QueueEntry,
    resumeAt = 0,
    startPaused = false,
  ): void {
    cancelEndedReport(this);
    const prefetched = this.queuePrefetch ?? null;
    if (
      prefetched !== null &&
      prefetched.entryId === entry.id &&
      prefetched.analysis !== null &&
      prefetched.jobId !== null
    ) {
      this.queueLoadController?.abort();
      this.queueLoadController = null;
      this.queuePrefetch = null;
      this.queueReady = true;
      this.queueEndedReported = false;
      this.receiveAnalysis({
        type: "analysis-ready",
        jobId: prefetched.jobId,
        title: entry.title,
        artist: entry.artist,
        analysis: prefetched.analysis,
        timings: prefetched.timings,
        local: true,
        ...(resumeAt > 0.5 ? { startAtSec: resumeAt } : {}),
        ...(startPaused ? { startPaused: true } : {}),
      });
      return;
    }
    if (prefetched !== null && prefetched.entryId === entry.id) clearPrefetch(this);
    const controller = new AbortController();
    this.queueLoadController = controller;
    this.queueEndedReported = false;
    const isCurrent = (): boolean =>
      this.queueEntryId === entry.id && this.queueLoadController === controller;
    const onPartial = (analysis: Analysis, timings?: JobTimings, jobId?: string): void => {
      if (jobId === undefined || !isCurrent()) return;
      this.queueReady = true;
      this.receiveAnalysis({
        type: "analysis-ready",
        jobId,
        title: entry.title,
        artist: entry.artist,
        analysis,
        timings,
        local: true,
        partial: true,
        ...(resumeAt > 0.5 ? { startAtSec: resumeAt } : {}),
      });
    };
    const handlers = { signal: controller.signal, onPartial };
    const request =
      entry.source === "library"
        ? playLibraryTrack(entry.path ?? "", handlers)
        : resolveAndAnalyze(
            entry.title,
            entry.artist,
            entry.durationSec || undefined,
            handlers,
            undefined,
            entry.deezerId ?? undefined,
          );
    void request
      .then(({ jobId, analysis, timings }) => {
        if (!isCurrent()) return;
        this.queueReady = true;
        this.receiveAnalysis({
          type: "analysis-ready",
          jobId,
          title: entry.title,
          artist: entry.artist,
          analysis,
          timings,
          local: true,
          ...(resumeAt > 0.5 ? { startAtSec: resumeAt } : {}),
          ...(startPaused ? { startPaused: true } : {}),
        });
      })
      .catch((error) => {
        if (!isCurrent() || controller.signal.aborted) return;
        this.debug("erreur", "échec du chargement de l'entrée de la file", {
          id: entry.id,
          titre: entry.title,
          message: error instanceof Error ? error.message : String(error),
        });
        scheduleEndedReport(this, entry.id, 0);
      });
  };

  Target.prototype.queueAudioFailed = function (this: App): void {
    const entryId = this.queueEntryId ?? null;
    if (entryId === null) return;
    if (!audioMatchesCurrentJob(this)) return;
    clearPrefetch(this);
    if (this.queueEndedReported || (this.queuePendingEndReport ?? null) !== null) return;
    scheduleEndedReport(this, entryId, this.audio.element.currentTime || 0);
  };

  Target.prototype.reportPlayback = function (
    this: App,
    status: PlaybackReport["status"],
    positionSec: number,
    entryId: string | null = this.queueEntryId ?? null,
  ): Promise<boolean> {
    if (entryId === null) return Promise.resolve(false);
    return sendPlaybackReport(
      { entryId, positionSec, status },
      this.queueToken,
      status === "ended",
    )
      .then(() => true)
      .catch((error) => {
        this.debug("attention", "rapport de lecture non transmis", {
          statut: status,
          message: error instanceof Error ? error.message : String(error),
        });
        return false;
      });
  };
}
