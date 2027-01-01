/**
 * Lien avec le tableau de bord (canal de contrôle), réglages poussés depuis le
 * dashboard, latence, et overlay de debug. Méthodes greffées sur `App` (voir le
 * commentaire d'en-tête de `app.ts`).
 */

import type { App } from "./app";
import type { Analysis } from "../types";
import { TrackView } from "../core/view";
import { dbgLog, debugLog } from "../core/debug";
import { loadActivePreset, loadPresets, saveActivePreset } from "../core/dmx/presets";
import { isHouseLightPresetId } from "../core/dmx/houseLight";
import { estimatePlayerPositionMs } from "../core/playback";
import { FAMILY_LABELS, normalizeEveningSeed, trackColorKey } from "../core/show";
import { ControlLink, type DashboardCommand, type ShowMode, type ShowState } from "../shared/control";
import { num, seconds } from "./format";

/**
 * Dernier numéro de déclenchement écrit par cet écran.
 *
 * Un clic sur le même pad doit compter comme un nouvel évènement : le serial
 * doit donc strictement croître, même si deux déclenchements tombent dans la
 * même milliseconde.
 */
const presetSerials = new WeakMap<App, number>();

declare module "./app" {
  interface App {
    bindControl(): void;
    handleCommand(command: DashboardCommand): void;
    receiveAnalysis(command: Extract<DashboardCommand, { type: "analysis-ready" }>): void;
    updateLocalAnalysis(analysis: Analysis): boolean;
    setLatency(ms: number): void;
    applySettings(patch: Partial<ShowState["settings"]>): void;
    applyDmxPreset(id: string): void;
    releaseDmxPreset(): void;
    syncHudDmxPresets(): void;
    setDebugOverlay(on: boolean): void;
    showMode(): ShowMode;
    publishState(): void;
    bindLatencyControls(): void;
    updateDebugOverlay(): void;
    bindDebugToggle(): void;
  }
}

export function installControl(Target: { prototype: App }): void {
  /**
   * Ouvre le canal de contrôle. L'écran de show reste une application normale
   * quand il est ouvert seul (utile pour les tests et l'usage à un seul écran) :
   * il passe en mode « kiosk » — aucune interface, que la toile — dès qu'un
   * dashboard lui parle, et il y revient si le dashboard disparaît.
   */
  Target.prototype.bindControl = function (this: App): void {
    this.control = new ControlLink();
    this.control.onMessage((message) => {
      const command = message.command;
      if (command === undefined) return;
      this.controllerAt = Date.now();
      this.handleCommand(command);
    });
    this.controlTimer = window.setInterval(() => this.publishState(), 200);
    this.publishState();
  };

  Target.prototype.handleCommand = function (this: App, command: DashboardCommand): void {
    switch (command.type) {
      case "hello":
        break;
      case "set-latency":
        this.setLatency(command.ms);
        break;
      case "set-settings":
        this.applySettings(command.patch);
        break;
      case "capture":
        if (command.on) this.startExternalCapture(true);
        else this.closeExternalCapture();
        break;
      case "force-live":
        this.backToDrop();
        break;
      case "force-show": {
        const analysis = this.pendingAnalysis;
        if (analysis !== null) {
          this.debug("show", "show analysé local demandé depuis le dashboard");
          void this.startShow(analysis);
        }
        break;
      }
      case "cancel-analysis":
        this.analysisController?.abort();
        this.backToDrop();
        break;
      case "fullscreen":
        void this.toggleFullscreen();
        break;
      case "request-analysis": {
        // Le dashboard ne voit du morceau qu'un résumé (compteurs) dans l'état
        // publié 5 fois par seconde : il réclame ici l'analyse complète pour
        // tracer les courbes, une seule fois à la demande.
        // L'analyse finale attend la fin de la scène partielle avant d'être
        // appliquée : sans la servir en priorité, le dashboard resterait sur les
        // courbes rapides jusqu'à la bascule.
        const analysis = this.pendingSynced?.view.analysis ?? this.view?.analysis ?? this.pendingAnalysis;
        if (analysis !== null) {
          this.control?.publishAnalysis({
            title: this.pendingTitle || this.debugSync.expectedTitle,
            artist: "",
            analysis,
          });
        }
        break;
      }
      case "debug-overlay":
        this.setDebugOverlay(command.on);
        break;
      case "set-effect":
        this.applyEffectOverride(command.effect);
        break;
      case "strobe-boost":
        this.setStrobeBoost(command.active, command.durationSec);
        break;
      case "dmx-preset":
        if (command.id === null) this.releaseDmxPreset();
        else this.applyDmxPreset(command.id);
        break;
      case "analysis-ready":
        this.receiveAnalysis(command);
        break;
    }
    // Une commande change presque toujours quelque chose de visible.
    this.publishState();
  };

  /** Analyse faite par le dashboard : le show prend le relais et se cale. */
  Target.prototype.receiveAnalysis = function (
    this: App,
    command: Extract<DashboardCommand, { type: "analysis-ready" }>,
  ): void {
    const previousJobId = this.jobId;
    this.jobId = command.jobId;
    this.pendingTitle = command.title;
    this.pendingAnalysisKey = trackColorKey(command.title, command.artist);
    this.pendingAnalysis = command.analysis;
    this.lastError = null;
    this.clearNotice();
    this.beginTrackTimings();
    this.applyJobTimings(command.timings);
    this.debug("analyse", "analyse reçue du dashboard", {
      titre: command.title,
      dureeSec: Number(command.analysis.duration.toFixed(1)),
      temps: command.analysis.beats.length,
      montees: command.analysis.builds.length,
    });
    if (command.local === true) {
      // Fichier de la bibliothèque : le navigateur porte l'audio, aucun lecteur
      // externe à chercher. Une analyse rapide démarre le show tout de suite ;
      // l'analyse complète remplace ensuite le plan sans relancer l'audio.
      if (command.partial === true) {
        if (this.view === null || previousJobId !== command.jobId) {
          void this.startShow(command.analysis, true, command.startAtSec, command.startPaused === true);
        }
        return;
      }
      if (!this.syncedMode && this.view !== null && previousJobId === command.jobId) {
        this.updateLocalAnalysis(command.analysis);
        return;
      }
      void this.startShow(command.analysis, true, command.startAtSec, command.startPaused === true);
      return;
    }
    if (command.partial === true) {
      void this.tryAutoSynced(command.title, command.artist, command.analysis.duration, command.analysis);
      return;
    }
    if (this.syncedMode && this.syncedTitle === command.title) {
      this.updateSyncedAnalysis(command.analysis);
    } else {
      void this.tryAutoSynced(command.title, command.artist, command.analysis.duration, command.analysis);
    }
  };

  Target.prototype.setLatency = function (this: App, ms: number): void {
    this.syncedLatencyMs = Math.max(-500, Math.min(1000, Math.round(ms)));
    localStorage.setItem("night-light-latency", String(this.syncedLatencyMs));
    // Sans ça, le dashboard continue d'afficher l'ancienne valeur : il ne peut
    // pas vérifier que son réglage est bien arrivé.
    this.debugSync.latencyMs = this.syncedLatencyMs;
    const input = document.getElementById("latency-offset") as HTMLInputElement | null;
    if (input !== null) input.value = String(this.syncedLatencyMs);
  };

  Target.prototype.applySettings = function (this: App, patch: Partial<ShowState["settings"]>): void {
    if (patch.intensity !== undefined) this.settings.intensity = Math.max(0, Math.min(2, patch.intensity));
    if (patch.flashes !== undefined) this.flashSlider = Math.max(0, Math.min(2, patch.flashes));
    if (patch.volume !== undefined) {
      const volume = Math.max(0, Math.min(1, patch.volume));
      const slider = document.getElementById("volume");
      if (slider instanceof HTMLInputElement) slider.value = String(Math.round(volume * 100));
      this.audio.setVolume(volume);
    }
    if (patch.reduced !== undefined) {
      this.settings.reduced = patch.reduced;
      // Le mode réduit est un garde-fou : il coupe aussi le boost.
      if (this.settings.reduced) this.setStrobeBoost(false);
    }
    if (patch.hard !== undefined) this.settings.hard = patch.hard;
    if (patch.blackout !== undefined) this.settings.blackout = patch.blackout;
    if (patch.eveningSeed !== undefined) {
      const normalized = normalizeEveningSeed(patch.eveningSeed);
      if (normalized === undefined) delete this.settings.eveningSeed;
      else this.settings.eveningSeed = normalized;
    }
    if (patch.noflash !== undefined) {
      this.noflash = patch.noflash;
      // Le garde-fou « sans flashs » gagne sur toute télécommande : il coupe
      // aussi un boost en cours.
      if (this.noflash) this.setStrobeBoost(false);
    }
    const blackoutBox = document.getElementById("chk-blackout");
    if (blackoutBox instanceof HTMLInputElement) blackoutBox.checked = this.settings.blackout;
    const eveningInput = document.getElementById("evening-seed");
    if (eveningInput instanceof HTMLInputElement && document.activeElement !== eveningInput) {
      eveningInput.value =
        this.settings.eveningSeed === undefined ? "" : String(this.settings.eveningSeed);
    }
    if (patch.transition !== undefined) {
      this.transitionMode = patch.transition === "black" ? "black" : "crossfade";
      localStorage.setItem("night-light-transition", this.transitionMode);
    }
    this.syncFlashes();
    this.refreshPlan(
      patch.hard !== undefined || patch.reduced !== undefined || patch.eveningSeed !== undefined,
    );
  };

  /**
   * Déclenche un effet manuel DMX venu de la télécommande.
   *
   * `AppDmx` guette le preset actif dans `localStorage` : écrire un serial
   * strictement croissant suffit à relancer le fondu, y compris pour le même
   * preset. Un identifiant inconnu est ignoré sans bruit.
   */
  Target.prototype.applyDmxPreset = function (this: App, id: string): void {
    const preset = loadPresets().find((entry) => entry.id === id);
    if (preset === undefined && !isHouseLightPresetId(id)) return;
    const active = loadActivePreset();
    // Une autre fenêtre (page de setup) peut avoir avancé le compteur : le
    // nôtre repart toujours au-dessus pour rester strictement croissant.
    const previous = Math.max(presetSerials.get(this) ?? 0, active?.serial ?? 0);
    const serial = previous + 1;
    presetSerials.set(this, serial);
    saveActivePreset({ id: preset?.id ?? id, serial, at: Date.now() });
  };

  /** Libère l'effet manuel DMX actif, depuis le dashboard ou l'écran de show. */
  Target.prototype.releaseDmxPreset = function (this: App): void {
    saveActivePreset(null);
  };

  Target.prototype.setDebugOverlay = function (this: App, on: boolean): void {
    if (this.debugOverlayActive === on) return;
    this.debugOverlayActive = on;
    const overlay = document.getElementById("debug-overlay");
    if (overlay !== null) overlay.toggleAttribute("hidden", !on);
  };

  Target.prototype.showMode = function (this: App): ShowMode {
    if (this.syncedMode && this.debugSync.phase === "SHOW_SYNCED") return "show-synced";
    if (this.syncedMode && this.debugSync.phase === "PAUSED") return "paused";
    if (this.syncedMode && this.debugSync.phase === "LOST") return "lost";
    if (this.syncedMode) return "syncing";
    if (this.view !== null) return "show-local";
    return "live";
  };

  /** État complet publié vers le dashboard, ~5 fois par seconde. */
  Target.prototype.publishState = function (this: App): void {
    const link = this.control;
    if (link === null) return;
    // Filet de sécurité : si le minuteur du boost a été retardé (onglet en
    // arrière-plan), la publication suivante restaure le réglage utilisateur.
    this.syncFlashes();
    const controlled = Date.now() - this.controllerAt < 3000;
    const etaitKiosk = document.body.classList.contains("kiosk");
    document.body.classList.toggle("kiosk", controlled);
    // Le passage en kiosk change la taille CSS du canvas (100vw x 100vh) : sans
    // nouveau calibrage, le tampon de dessin ne correspond plus à l'affichage.
    if (etaitKiosk !== controlled) {
      this.resize();
      dbgLog(
        "boot",
        `écran de show ${controlled ? "piloté par le dashboard (interface masquée)" : "rendu à son interface"}`,
      );
    }
    const state: ShowState = {
      version: 1,
      at: Date.now(),
      page: "show",
      screen:
        (document.querySelector(".screen.is-active")?.id?.replace("screen-", "") as ShowState["screen"]) ?? "drop",
      mode: this.showMode(),
      // Les looks DMX sont toujours choisis par le directeur, jamais à la main.
      autoLooks: true,
      profile: (this.plan ?? this.syncedPlan ?? this.livePlan)?.profile ?? null,
      controlled,
      capture: {
        open: this.liveCapture !== null,
        state: this.debugCapture.state,
        source: this.debugCapture.source,
        error: this.debugCapture.error,
        rate: this.debugCapture.rate,
        messages: this.debugCapture.messages,
        lastAt: this.debugCapture.lastAt,
      },
      audio: { ...this.liveAudioRaw },
      smooth: { ...this.liveAudio },
      render: {
        liveFps: this.liveFps,
        liveQuality: this.liveQuality,
        liveFrame: this.liveFrame,
        showFps: this.fps,
        quality: this.quality,
        frame: this.frame,
      },
      sync: { ...this.debugSync },
      analysis:
        this.pendingAnalysis === null
          ? null
          : {
              title: this.pendingTitle,
              artist: "",
              durationSec: this.pendingAnalysis.duration,
              tempo: this.pendingAnalysis.tempo,
              beats: this.pendingAnalysis.beats.length,
              builds: this.pendingAnalysis.builds.length,
              sections: this.pendingAnalysis.sections.length,
              coverage: this.pendingAnalysis.coverage ?? null,
            },
      settings: {
        intensity: this.settings.intensity,
        flashes: this.flashSlider,
        volume:
          Number(
            (document.getElementById("volume") as HTMLInputElement | null)?.value ?? 80,
          ) / 100,
        reduced: this.settings.reduced,
        noflash: this.noflash,
        hard: this.settings.hard,
        blackout: this.settings.blackout,
        transition: this.transitionMode,
        eveningSeed: this.settings.eveningSeed ?? null,
      },
      strobeBoost: this.currentStrobeBoost(),
      limits: this.limits === null ? null : { ...this.limits },
      debugOverlay: this.debugOverlayActive,
      error: this.lastError,
      notice: this.notice,
      resolve: this.resolveFailure === null ? null : { ...this.resolveFailure },
      timings: this.trackTimings === null ? null : { ...this.trackTimings },
      effect:
        this.effectOverride === null
          ? null
          : { family: this.effectOverride.family, label: FAMILY_LABELS[this.effectOverride.family] },
      dmxPresets: loadPresets().map((preset) => ({
        id: preset.id,
        name: preset.name,
        hold: preset.hold,
      })),
      activeDmxPreset: loadActivePreset()?.id ?? null,
      log: debugLog.lines(10),
    };
    link.publishState(state);
    this.syncHudDmxPresets();
  };

  /**
   * Rend les effets manuels DMX disponibles dans le HUD de l'écran de show.
   *
   * Un bouton suffit à déclencher, un second clic sur le même effet le libère.
   * La liste et l'effet actif sont relus au plus toutes les 200 ms : un effet
   * créé sur la page de setup apparaît sans recharger l'écran de show.
   */
  Target.prototype.syncHudDmxPresets = function (this: App): void {
    const block = document.getElementById("hud-dmx");
    const container = document.getElementById("hud-dmx-presets");
    if (block === null || container === null) return;
    const presets = loadPresets();
    const activeId = loadActivePreset()?.id ?? null;
    const signature = JSON.stringify([
      presets.map((preset) => [preset.id, preset.name, preset.hold]),
      activeId,
    ]);
    if (container.dataset.signature === signature) return;
    container.dataset.signature = signature;
    block.hidden = presets.length === 0;
    container.replaceChildren();
    for (const preset of presets) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn btn-ghost hud-dmx-preset";
      button.textContent = preset.name;
      const active = activeId === preset.id;
      button.setAttribute("aria-pressed", String(active));
      if (active) button.classList.add("is-active");
      button.addEventListener("click", () => {
        if ((loadActivePreset()?.id ?? null) === preset.id) this.releaseDmxPreset();
        else this.applyDmxPreset(preset.id);
        this.publishState();
      });
      container.append(button);
    }
  };

  Target.prototype.bindLatencyControls = function (this: App): void {
    const input = document.getElementById("latency-offset") as HTMLInputElement | null;
    if (input === null) return;
    input.value = String(this.syncedLatencyMs);
    input.addEventListener("change", () => {
      const value = Number(input.value);
      if (Number.isFinite(value)) {
        this.syncedLatencyMs = Math.max(-500, Math.min(1000, value));
        localStorage.setItem("night-light-latency", String(this.syncedLatencyMs));
      }
    });
    document.getElementById("latency-preset-wired")?.addEventListener("click", () => {
      this.syncedLatencyMs = 0;
      input.value = "0";
      localStorage.setItem("night-light-latency", "0");
    });
    document.getElementById("latency-calibrate")?.addEventListener("click", () => {
      this.calibrateLatency();
    });
    document.getElementById("latency-preset-bt")?.addEventListener("click", () => {
      this.syncedLatencyMs = 200;
      input.value = "200";
      localStorage.setItem("night-light-latency", "200");
    });
  };

  Target.prototype.bindDebugToggle = function (this: App): void {
    window.addEventListener("keydown", (event) => {
      if (
        event.key.toLowerCase() === "d" &&
        !(event.target instanceof HTMLInputElement) &&
        !(event.target instanceof HTMLTextAreaElement)
      ) {
        this.debugOverlayActive = !this.debugOverlayActive;
        const overlay = document.getElementById("debug-overlay");
        if (overlay !== null) overlay.toggleAttribute("hidden", !this.debugOverlayActive);
        this.debug("boot", `overlay de debug ${this.debugOverlayActive ? "affiché" : "masqué"}`);
      }
    });
  };

  /**
   * Concentre tout ce qui se passe en direct : mode courant, état de la capture
   * système, valeurs audio brutes et lissées, position du lecteur face à celle
   * du show, puis la fin du journal. Rafraîchi deux fois par seconde.
   */
  Target.prototype.updateDebugOverlay = function (this: App): void {
    const overlay = document.getElementById("debug-overlay");
    if (overlay === null || !this.debugOverlayActive) return;

    const cap = this.debugCapture;
    const sync = this.debugSync;
    const age = cap.lastAt === 0 ? "jamais" : `${Math.max(0, Math.round(Date.now() - cap.lastAt))} ms`;
    const raw = this.liveAudioRaw;
    const smooth = this.liveAudio;

    const lines: string[] = [
      "── Night Light · debug (touche D pour masquer) ──",
      `mode            ${sync.phase} · live=${this.liveMode ? "oui" : "non"} · show=${this.syncedMode ? "sync" : this.view === null ? "—" : "local"}`,
      `capture         SSE ${cap.link} · ${cap.messages} messages · ${cap.rate.toFixed(1)}/s · dernier il y a ${age}`,
      `capture état    ${cap.state}${cap.active === "?" ? "" : ` · active=${cap.active}`}${cap.source === "" ? "" : ` · source=${cap.source}`}${cap.error === "" ? "" : ` · erreur=${cap.error}`}`,
      `audio brut      rms=${num(raw.rms)} én=${num(raw.energy)} basses=${num(raw.bass)} méd=${num(raw.mid)} aigus=${num(raw.high)} transitoire=${num(raw.transient)}`,
      `audio lissé     rms=${num(smooth.rms)} én=${num(smooth.energy)} basses=${num(smooth.bass)} méd=${num(smooth.mid)} aigus=${num(smooth.high)} transitoire=${num(smooth.transient)}`,
      `backend         ${this.renderBackend.kind} · ${this.renderBackend.detail}`,
      `surface         css=${this.canvas.clientWidth}x${this.canvas.clientHeight} · canvas=${this.canvas.width}x${this.canvas.height} · dpr=${(window.devicePixelRatio || 1).toFixed(2)} · ratio=${(this.canvas.width / Math.max(1, this.canvas.clientWidth)).toFixed(3)}x${(this.canvas.height / Math.max(1, this.canvas.clientHeight)).toFixed(3)}`,
      `rendu live      fps=${this.liveFps.toFixed(1)} · qualité=${this.liveQuality.toFixed(2)} · ${this.liveFrame} images`,
      `rendu show      fps=${this.fps.toFixed(1)} · qualité=${this.quality.toFixed(2)} · ${this.frame} images`,
      `rendu calcul    moyenne=${this.frameCostMs.toFixed(1)} ms · pic 5 s=${this.frameCostPeakMs.toFixed(1)} ms`,
    ];

    if (sync.phase !== "LIVE") {
      // Valeurs recalculées à l'instant de l'affichage : entre deux resyncs
      // (2,5 s), le show et le lecteur continuent d'avancer.
      const joueur = this.debugLastPlayer;
      const maintenant = Date.now();
      const lecteurMs = joueur === null ? sync.playerMs : estimatePlayerPositionMs(joueur, maintenant);
      const showMs = this.syncedMode ? this.showTimeMs(maintenant) : sync.showMs;
      const ecartMs = joueur === null ? sync.driftMs : lecteurMs + this.syncedLatencyMs - showMs;
      lines.push(
        `sync           source=${sync.source === "" ? "?" : sync.source} · attendu=${sync.expectedTitle === "" ? "—" : sync.expectedTitle}`,
        `sync morceau   lecteur=${sync.playerTitle === "" ? "—" : sync.playerTitle}`,
        `sync position  lecteur=${seconds(lecteurMs)} · show=${seconds(showMs)} · écart=${Math.round(ecartMs)} ms`,
        `sync réglages  latence=${sync.latencyMs} ms · tentatives=${sync.attempts} · corrélation=${sync.correlation === null ? "—" : sync.correlation.toFixed(2)}`,
        `sync audio     décalage mesuré=${sync.audioOffsetMs === null ? "—" : `${sync.audioOffsetMs} ms`} (positif = show en retard) · sonde=${this.syncProbe.size} points`,
        `sync verdict   ${sync.match === "" ? "—" : sync.match}${sync.resyncAt === 0 ? "" : ` · dernier contrôle il y a ${((performance.now() - sync.resyncAt) / 1000).toFixed(1)} s`}`,
      );
    }

    lines.push("── journal ──");
    for (const line of debugLog.lines(14, 6)) lines.push(line);
    overlay.textContent = lines.join("\n");
  };

  /** Remplace le plan d'un show local par l'analyse complète, sans toucher à l'audio. */
  Target.prototype.updateLocalAnalysis = function (this: App, analysis: Analysis): boolean {
    if (this.view === null || this.syncedMode) return false;
    this.pendingAnalysis = analysis;
    this.view = new TrackView(analysis);
    this.plan = this.buildPlan(analysis, undefined, this.pendingAnalysisKey);
    this.debug("show", "analyse complète reçue · plan local remplacé", {
      duree: `${analysis.duration.toFixed(1)} s`,
      tempo: Number(analysis.tempo.toFixed(1)),
    });
    return true;
  };

}
