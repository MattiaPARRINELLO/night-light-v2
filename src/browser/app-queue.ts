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
    /** Vrai quand le morceau courant a effectivement été confié au show. */
    queueReady: boolean;
    /** Le son jouait-il localement quand la liaison serveur s'est coupée ? */
    queuePlaybackIntent: boolean;
    /** Vrai dès que le WebSocket se rouvre après une coupure. */
    queueReconnectResume: boolean;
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
    startQueueEntry(entry: QueueEntry, resumeAt?: number): void;
    scheduleQueuePrefetch(state: QueueState): void;
    reportPlayback(status: PlaybackReport["status"], positionSec: number): void;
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
): QueuePlaybackAction {
  if (status === "paused") return audioPaused ? "none" : "pause";
  if (status === "playing") return audioPaused && hasView ? "play" : "none";
  return "none";
}

/** Une fin de morceau ne se rapporte qu'une fois, et seulement pour une entrée chargée. */
export function shouldReportEnded(entryId: string | null, alreadyReported: boolean): boolean {
  return entryId !== null && !alreadyReported;
}

export function installPlayerQueue(Target: { prototype: App }): void {
  Target.prototype.bindPlayerQueue = function (this: App): void {
    this.queueToken = takeQueueToken();
    this.queueEntryId = null;
    this.queueLoadController = null;
    this.queueEndedReported = false;
    this.queueReady = false;
    this.queuePlaybackIntent = false;
    this.queueReconnectResume = false;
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
        if (linkOpened && this.queueEntryId !== null) {
          this.queueReconnectResume = true;
        }
        linkOpened = true;
      }
    });
    link.onState((state) => {
      if (this.queueLink !== link) return;
      this.applyPlayerState(state);
    });
    this.audio.onEnded(() => {
      if (!shouldReportEnded(this.queueEntryId ?? null, this.queueEndedReported)) return;
      this.queueEndedReported = true;
      this.reportPlayback("ended", this.audio.element.currentTime);
    });
    if (this.queueProgressTimer !== null) window.clearInterval(this.queueProgressTimer);
    this.queueProgressTimer = window.setInterval(() => {
      if (this.queueEntryId === null || this.queueEntryId === undefined) return;
      if (this.audio.paused) return;
      this.reportPlayback("playing", this.audio.element.currentTime);
    }, 1000);
  };

  Target.prototype.scheduleQueuePrefetch = function (this: App, state: QueueState): void {
    const next = state.queue[0] ?? state.autoQueue[0] ?? null;
    if (next === null || next.id === state.current?.id) {
      this.queuePrefetch?.controller.abort();
      this.queuePrefetch = null;
      return;
    }
    if (next.preparation === "error") return;
    if (this.queuePrefetch !== null && this.queuePrefetch.entryId === next.id) return;
    this.queuePrefetch?.controller.abort();
    const prefetch = {
      entryId: next.id,
      controller: new AbortController(),
      jobId: null as string | null,
      analysis: null as Analysis | null,
      timings: undefined as JobTimings | undefined,
    };
    this.queuePrefetch = prefetch;
    const handlers = { signal: prefetch.controller.signal };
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
      .then(({ jobId, analysis, timings }) => {
        if (this.queuePrefetch !== prefetch) return;
        prefetch.jobId = jobId;
        prefetch.analysis = analysis;
        prefetch.timings = timings;
        void this.audio.prepare(audioUrl(jobId));
      })
      .catch(() => {
        if (this.queuePrefetch === prefetch) this.queuePrefetch = null;
      });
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
      this.audio.pause();
      this.backToDrop();
      this.queueEntryId = null;
      this.queueEndedReported = false;
      this.queueReady = false;
      this.queuePrefetch?.controller.abort();
      this.queuePrefetch = null;
      return;
    }
    if (transition === "load") {
      this.queueLoadController?.abort();
      this.queueLoadController = null;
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
      this.startQueueEntry(current, resumeAt);
      return;
    }
    if (this.queueReconnectResume) {
      this.queueReconnectResume = false;
      const wanted = this.queuePlaybackIntent;
      this.queuePlaybackIntent = false;
      if (wanted) {
        const saved = Number.isFinite(state.playback.positionSec)
          ? state.playback.positionSec
          : 0;
        const element = this.audio.element;
        // Le flux audio a pu être coupé avec le serveur : on recharge le
        // morceau et on reprend à la position sauvegardée par le serveur.
        if (element.error !== null || this.audio.paused) {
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
        }
        this.reportPlayback("playing", this.audio.paused ? saved : this.audio.currentTime);
        return;
      }
    }
    const action = queuePlaybackAction(
      state.playback.status,
      this.audio.paused,
      this.queueReady && this.view !== null,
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
  ): void {
    const prefetched = this.queuePrefetch;
    if (prefetched !== null && prefetched.entryId === entry.id && prefetched.analysis !== null) {
      this.queueLoadController?.abort();
      this.queueLoadController = null;
      this.queuePrefetch = null;
      this.queueReady = true;
      this.queueEndedReported = false;
      this.receiveAnalysis({
        type: "analysis-ready",
        jobId: prefetched.jobId ?? this.jobId,
        title: entry.title,
        artist: entry.artist,
        analysis: prefetched.analysis,
        timings: prefetched.timings,
        local: true,
        ...(resumeAt > 0.5 ? { startAtSec: resumeAt } : {}),
      });
      return;
    }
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
        });
      })
      .catch((error) => {
        if (!isCurrent() || controller.signal.aborted) return;
        this.debug("erreur", "échec du chargement de l'entrée de la file", {
          id: entry.id,
          titre: entry.title,
          message: error instanceof Error ? error.message : String(error),
        });
        this.queueEndedReported = true;
        this.reportPlayback("ended", 0);
      });
  };

  Target.prototype.reportPlayback = function (
    this: App,
    status: PlaybackReport["status"],
    positionSec: number,
  ): void {
    const entryId = this.queueEntryId ?? null;
    if (entryId === null) return;
    void sendPlaybackReport({ entryId, positionSec, status }, this.queueToken).catch((error) => {
      this.debug("attention", "rapport de lecture non transmis", {
        statut: status,
        message: error instanceof Error ? error.message : String(error),
      });
    });
  };
}
