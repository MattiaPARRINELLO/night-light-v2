/**
 * Mode direct : capture du son du PC (SSE), visualiseur en barres et rendu live.
 * Méthodes greffées sur `App` (voir le commentaire d'en-tête de `app.ts`).
 */

import { cancelStageFrame, requestStageFrame } from "./frameScheduler";
import type { App } from "./app";
import { EMPTY_LIVE_AUDIO, normalizeLiveLevels, smoothLiveFeatures } from "../core/liveAudio";
import { EMPTY_LIVE_MUSIC } from "../core/liveDirector";
import { buildLivePlan } from "../core/livePlan";
import { renderFrame } from "../core/render";
import { quantizeQuality } from "../core/series";
import { renderIntervalMs, shouldRenderFrame } from "../core/frameGate";
import { TrackView } from "../core/view";
import { el } from "./ui";
import { windowFocused } from "./windowFocus";
import type { Analysis } from "../types";

declare module "./app" {
  interface App {
    bindLiveCapture(): void;
    openExternalCapture(): void;
    closeExternalCapture(): void;
    refreshLiveAudio(): void;
    stopLiveRender(): void;
    ensureLiveView(): Promise<void>;
    startLiveMode(): Promise<void>;
    startExternalCapture(force: boolean): void;
    startLiveLoop(): void;
    stopLiveMode(): void;
    tickLive(): void;
    renderLive(time: number): void;
  }
}

export function installLive(Target: { prototype: App }): void {
  /** Cadence de l'ambiance de l'écran de dépôt : 30 img/s, largement assez. */
  const AMBIENT_FRAME_MS = 1000 / 30;

  // Le visualiseur en barres qui peignait autrefois `#live-stage` a été retiré :
  // sa toile est peinte SOUS `#stage`, qu'un contexte opaque repeint
  // intégralement à chaque image. Il dessinait donc 48 barres et un dégradé
  // plein écran par image sans qu'un pixel n'atteigne l'écran — un second
  // spectacle invisible tournait pendant toute la capture.

  Target.prototype.stopLiveRender = function (this: App): void {
    if (this.liveRaf !== 0) cancelStageFrame(this.liveRaf);
    this.liveRaf = 0;
    const canvas = document.getElementById("live-stage");
    if (canvas instanceof HTMLCanvasElement) {
      const ctx = canvas.getContext("2d");
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      canvas.hidden = true;
    }
  };

  Target.prototype.bindLiveCapture = function (this: App): void {
    el<HTMLButtonElement>("btn-live-capture").addEventListener("click", () => {
      if (this.liveCapture !== null) this.closeExternalCapture();
      else this.openExternalCapture();
    });
  };

  Target.prototype.openExternalCapture = function (this: App): void {
    if (this.liveCapture !== null) return;
    const btn = el<HTMLButtonElement>("btn-live-capture");
    const level = el<HTMLElement>("live-level");
    const source = new EventSource("/api/audio-levels");
    this.debugCapture.link = "connexion…";
    this.debug("capture", "ouverture du flux SSE /api/audio-levels");
    source.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as Record<string, unknown>;
        this.liveLevels = data as Record<string, number>;
        const now = performance.now();
        this.debugCapture.messages += 1;
        this.debugCapture.lastAt = Date.now();
        this.debugRateWindowCount += 1;
        if (this.debugRateWindowAt === 0) this.debugRateWindowAt = now;
        if (now - this.debugRateWindowAt >= 1000) {
          this.debugCapture.rate = (this.debugRateWindowCount * 1000) / (now - this.debugRateWindowAt);
          this.debugRateWindowAt = now;
          this.debugRateWindowCount = 0;
        }
        this.debugCapture.link = "ouvert";
        this.debugCapture.state = String(data.state ?? "inactive");
        this.debugCapture.active = String(data.active ?? "?");
        this.debugCapture.source = String(data.source ?? "");
        this.debugCapture.error = String(data.error ?? "");
        if (this.debugCapture.error !== "") this.debug("erreur", "capture en erreur", this.debugCapture.error);
        if (this.debugCapture.state !== this.debugLastSseState) {
          this.debug("capture", `état de la capture → ${this.debugCapture.state}`, {
            source: this.debugCapture.source,
            rms: Number(data.rms ?? 0).toFixed(4),
          });
          this.debugLastSseState = this.debugCapture.state;
        }
        const next = normalizeLiveLevels(data);
        this.liveAudioRaw = next;
        this.liveAudioSeenAt = performance.now();
        if (data.error) {
          level.textContent = String(data.error);
          return;
        }
        const percent = Math.round((Number(data.rms ?? 0)) * 100);
        level.textContent = `Capture ${data.state ?? (data.active ? "active" : "inactive")} · niveau ${percent} %`;
      } catch {
        /* ignore malformed event */
      }
    };
    source.onerror = () => {
      level.textContent = "Erreur de capture audio";
      this.debugCapture.link = "erreur";
      this.debug("erreur", "flux SSE de capture interrompu (parec ou serveur)");
    };
    this.liveCapture = source;
    btn.textContent = "Arrêter la capture";
    level.textContent = "Capture en cours…";
    // Aucun visualiseur n'est ouvert ici : voir la note de `stopLiveRender`.
    // La capture doit vivre même pendant un show — l'audio vient du lecteur
    // externe, pas du navigateur, donc pas de boucle.
  };

  Target.prototype.closeExternalCapture = function (this: App): void {
    if (this.liveCapture === null) return;
    this.liveCapture.close();
    this.liveCapture = null;
    const btn = el<HTMLButtonElement>("btn-live-capture");
    const level = el<HTMLElement>("live-level");
    btn.textContent = "Écouter le son du PC";
    level.textContent = "Capture inactive";
    this.debug("capture", `flux SSE fermé · ${this.debugCapture.messages} messages reçus au total`);
    this.debugCapture.link = "fermé";
    this.debugCapture.state = "fermée";
    this.debugCapture.active = "?";
    this.debugCapture.error = "";
    this.debugLastSseState = "";
    this.liveAudioSeenAt = 0;
    this.liveAudioRaw = EMPTY_LIVE_AUDIO;
    this.liveDirector.reset();
    this.stopLiveRender();
  };

  Target.prototype.ensureLiveView = async function (this: App): Promise<void> {
    if (this.liveView !== null && this.livePlan !== null) return;
    const analysis: Analysis = {
      schema: 2,
      duration: 1_000_000,
      tempo: 120,
      beatCount: 0,
      beatPeriod: 0.5,
      beats: [],
      onsets: [],
      energy: [[0, 0]],
      bass: [[0, 1 / 3]],
      mid: [[0, 1 / 3]],
      high: [[0, 1 / 3]],
      sections: [{ start: 0, end: 1_000_000, label: "intense", energy: 0.5 }],
      builds: [],
    };
    this.liveView = new TrackView(analysis);
    // Plan long et varié : une scène toutes les 14 à 26 s, palettes par blocs,
    // familles brassées. La direction musicale frappe ce plan en temps réel.
    this.livePlan = buildLivePlan();
  };

  Target.prototype.startLiveMode = async function (this: App): Promise<void> {
    this.liveMode = true;
    this.stopLyricsAlignment();
    this.liveTimeStart = performance.now();
    // L'horloge du direct repart de zéro : la direction musicale aussi, sinon
    // elle comparerait les nouveaux échantillons à ses anciens horodatages.
    this.liveDirector.reset();
    this.liveMusic = EMPTY_LIVE_MUSIC;
    this.resize();
    this.debugSync.phase = "LIVE";
    this.debugSync.match = "";
    this.debugSync.attempts = 0;
    await this.ensureLiveView();
    this.startExternalCapture(true);
    this.startLiveLoop();
    // Un fondu en cours porte déjà l'entrée : un voile noir par-dessus le
    // couperait net.
    if (this.crossfade === null) this.beginTransition();
    this.debug("live", "mode live démarré · capture du son du PC ouverte");
  };

  Target.prototype.startExternalCapture = function (this: App, force: boolean): void {
    // `force` conservé pour l'interface future ; la capture est ouverte via le même flux.
    if (force && this.liveCapture === null) this.openExternalCapture();
  };

  Target.prototype.startLiveLoop = function (this: App): void {
    if (this.liveMainRaf !== 0) return;
    this.liveLastTs = 0;
    // L'écran de dépôt ne montre que l'ambiance derrière son panneau : le
    // spectacle y était rendu à pleine cadence pour rien, et c'était la première
    // cause de saccade perçue au démarrage.
    const dropScreen = document.getElementById("screen-drop");
    let lastDraw = 0;
    const loop = (timestamp: number): void => {
      this.liveMainRaf = requestStageFrame(loop);
      if (!this.liveMode) return;
      if (this.liveLastTs === 0) {
        this.liveLastTs = timestamp;
        return;
      }
      const delta = timestamp - this.liveLastTs;
      this.liveLastTs = timestamp;
      // Le fps se mesure sur les rafraîchissements, pas sur les images
      // effectivement dessinées : sinon le bridage de l'ambiance ferait croire à
      // une machine à la peine et la qualité s'effondrerait pour rien. Pendant un
      // fondu, on ne mesure pas non plus : les deux couches rendent à la fois et
      // la chute est passagère.
      if (delta > 0 && this.crossfade === null) {
        const instant = 1000 / delta;
        this.liveFps += (instant - this.liveFps) * 0.06;
        const wanted = quantizeQuality(this.liveFps / 52);
        if (wanted === this.liveQuality) this.liveQualityHold = 0;
        else {
          this.liveQualityHold += 1;
          if (this.liveQualityHold >= 24) {
            this.liveQuality = wanted;
            this.liveQualityHold = 0;
            this.resize();
          }
        }
      }
      if (document.hidden) return;
      const ambient = dropScreen?.classList.contains("is-active") ?? false;
      const base = ambient ? AMBIENT_FRAME_MS : 0;
      // Une fenêtre inactive se contente d'une image sur deux ; l'ambiance de
      // l'écran de dépôt garde son bridage à 30 img/s. Un show calé sur un
      // lecteur externe n'est pas bridé, il doit rester collé à l'audio.
      const interval = this.syncedMode ? base : renderIntervalMs(windowFocused(), base);
      if (!shouldRenderFrame(timestamp, lastDraw, interval)) return;
      lastDraw = timestamp;
      this.tickLive();
    };
    this.liveMainRaf = requestStageFrame(loop);
  };

  Target.prototype.stopLiveMode = function (this: App): void {
    if (this.liveMainRaf !== 0) cancelStageFrame(this.liveMainRaf);
    this.liveMainRaf = 0;
  };

  Target.prototype.refreshLiveAudio = function (this: App): void {
    const target = this.liveAudioRaw;
    if (target.updatedAt > this.liveAudio.updatedAt) {
      this.liveAudio = smoothLiveFeatures(this.liveAudio, target, 0.4);
    }
  };

  Target.prototype.tickLive = function (this: App): void {
    if (!this.liveMode || this.liveView === null || this.livePlan === null) return;
    this.refreshLiveAudio();
    const now = performance.now();
    const time = (now - this.liveTimeStart) / 1000;
    // Une capture muette ne doit pas figer la dernière image musicale : au-delà
    // d'une seconde sans message, la direction reçoit un état vide et retombe.
    const fresh = this.liveAudioSeenAt > 0 && now - this.liveAudioSeenAt < 1200;
    this.liveMusic = this.liveDirector.update(time, fresh ? this.liveAudioRaw : EMPTY_LIVE_AUDIO);
    this.renderLive(time);
  };

  Target.prototype.renderLive = function (this: App, time: number): void {
    const startedAt = performance.now();
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    // Un effet forcé depuis le studio prend la toile, même sans morceau.
    if (this.renderEffectOverride(this.liveQuality, width, height, this.hazeFor(this.liveQuality, width, height))) {
      this.liveFrame += 1;
      this.recordFrameCost(performance.now() - startedAt);
      return;
    }
    const view = this.liveView;
    const plan = this.livePlan;
    if (view === null || plan === null) return;
    // Entrée en show : la couche direct est sortante. La rendre encore pendant
    // le fondu doublait le coût par image au moment précis où le show démarre,
    // et faisait tomber la cadence sur ses premiers temps forts. Le fondu garde
    // l'image figée de cette couche, ce qui suffit pour la dissoudre.
    const fade = this.crossfade;
    if (fade !== null && fade.active && fade.to === "show") return;
    const target = this.fadeTarget("live");
    try {
      const fade = this.crossfade;
      if (fade !== null && fade.active && fade.fromPlan !== null && fade.from === "show") {
        fade.fromCtx.setTransform(1, 0, 0, 1, 0, 0);
        renderFrame({
          ctx: fade.fromCtx,
          width: this.canvas.clientWidth,
          height: this.canvas.clientHeight,
          dpr: this.canvas.width / Math.max(1, this.canvas.clientWidth),
          time,
          view,
          plan: fade.fromPlan,
          settings: this.settings,
          reducedMotion: this.reducedMotion,
          quality: this.liveQuality,
          frame: this.liveFrame,
          haze: this.hazeFor(this.liveQuality, this.canvas.clientWidth, this.canvas.clientHeight),
          liveAudio: this.liveAudio,
          liveMusic: this.liveMusic,
        });
      }
      target.setTransform(1, 0, 0, 1, 0, 0);
      renderFrame({
        ctx: target,
        width: this.canvas.clientWidth,
        height: this.canvas.clientHeight,
        dpr: this.canvas.width / Math.max(1, this.canvas.clientWidth),
        time,
        view,
        plan,
        settings: this.settings,
        reducedMotion: this.reducedMotion,
        quality: this.liveQuality,
        frame: this.liveFrame,
        haze: this.hazeFor(this.liveQuality, this.canvas.clientWidth, this.canvas.clientHeight),
        liveAudio: this.liveAudio,
        liveMusic: this.liveMusic,
      });
      this.liveFrame += 1;
      this.drawTransitionIfNeeded(time, plan);
      // Pendant une transition qui implique un show, c'est `renderSynced` qui
      // compose : composer ici aussi rejouait deux recopies plein écran par
      // image, pour un résultat identique.
      if (!this.syncedMode) this.composeCrossfade();
      this.applyBlackout();
    } catch (error) {
      this.liveQuality = quantizeQuality(this.liveQuality * 0.7);
      this.debug("erreur", "rendu live interrompu", error instanceof Error ? error.message : String(error));
      console.error("Rendu live interrompu", error);
    } finally {
      this.recordFrameCost(performance.now() - startedAt);
    }
  };
}
