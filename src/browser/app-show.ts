/**
 * Show analysé local : lecture audio, commandes (lecture, relance, plein
 * écran), clavier et réglages qui recalculent le plan. Méthodes greffées sur
 * `App` (voir le commentaire d'en-tête de `app.ts`).
 */

import type { App } from "./app";
import { audioUrl } from "../core/api";
import { isAutoplayRefusal } from "../core/playback";
import { clamp, formatTime } from "../core/series";
import { buildShowPlan, normalizeEveningSeed, type ShowPlan } from "../core/show";
import { TrackView } from "../core/view";
import { el, setPlaying, setShowError, setStatus, showScreen } from "./ui";
import {
  effectiveFlashes,
  startStrobeBoost,
  strobeBoostActive,
  type StrobeBoostState,
} from "../shared/control";
import type { Analysis, HardMode } from "../types";

/**
 * Boost de strobe en cours sur la page de show.
 *
 * L'état vit ici et non dans le téléphone : l'échéance est absolue, donc le
 * boost s'éteint même si la télécommande se déconnecte.
 */
let strobeBoost: StrobeBoostState | null = null;
let strobeBoostTimer: number | null = null;

declare module "./app" {
  interface App {
    bindShow(): void;
    setStrobeBoost(active: boolean, durationSec?: number): void;
    syncFlashes(now?: number): void;
    currentStrobeBoost(now?: number): StrobeBoostState | null;
    startShow(analysis: Analysis, startAtZero?: boolean, startAtSec?: number, startPaused?: boolean): Promise<void>;
    startShowCrossfade(): void;
    buildPlan(analysis: Analysis, seed?: number, colorKey?: string): ShowPlan;
    effectiveReduced(): boolean;
    rebuildPlan(transition: boolean): void;
    paintLyricsBadge(analysis: Analysis): void;
    watchLyricsAlignment(recordId: number): void;
    stopLyricsAlignment(): void;
    refreshPlan(transition?: boolean): void;
    applyPendingPlanIfDue(time: number): void;
    togglePlay(): Promise<void>;
    restart(): Promise<void>;
    toggleFullscreen(): Promise<void>;
    bindKeyboard(): void;
    bumpVolume(delta: number): void;
  }
}

/** Graine de soirée saisie dans l'interface : vide ou invalide = mode par défaut. */
function parseEveningSeed(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  return normalizeEveningSeed(Number(trimmed));
}

/**
 * Instant musical de la prochaine bascule de plan.
 *
 * On vise un impact s'il tombe dans les 1,4 s, sinon le temps fort suivant :
 * le fondu démarre ainsi sur la musique, jamais au milieu d'un temps.
 */
function nextRaveSwitchTime(view: TrackView, now: number): number {
  const impacts = [
    ...(view.analysis.drops ?? []).map((drop) => drop.time),
    ...view.analysis.builds.map((build) => build.end),
  ]
    .filter((time) => time > now + 0.03)
    .sort((left, right) => left - right);
  const nearest = impacts[0];
  if (nearest !== undefined && nearest - now <= 1.4) return nearest;
  const beat = view.beats.find((time) => time > now + 0.03);
  return beat ?? now + 0.12;
}

export function installShow(Target: { prototype: App }): void {
  /** Construit le plan en mesurant le temps réellement passé dans `buildShowPlan`. */
  Target.prototype.buildPlan = function (
    this: App,
    analysis: Analysis,
    seed?: number,
    colorKey?: string,
  ): ShowPlan {
    const startedAt = performance.now();
    const plan = buildShowPlan(analysis, this.effectiveReduced(), seed, {
      dramaturgy: true,
      hard: this.settings.hard,
      colorKey,
      eveningSeed: this.settings.eveningSeed,
    });
    const durationMs = performance.now() - startedAt;
    this.debug("show", "plan de spectacle construit", {
      dureeMs: Number(durationMs.toFixed(2)),
      scenes: plan.scenes.length,
    });
    if (this.trackTimings !== null) this.trackTimings.planMs = Math.round(durationMs);
    return plan;
  };

  Target.prototype.bindShow = function (this: App): void {
    el<HTMLButtonElement>("btn-play").addEventListener("click", () => void this.togglePlay());
    el<HTMLButtonElement>("btn-restart").addEventListener("click", () => void this.restart());
    el<HTMLButtonElement>("btn-change-track").addEventListener("click", () => {
      this.backToDrop();
    });
    el<HTMLButtonElement>("btn-fullscreen").addEventListener("click", () => void this.toggleFullscreen());

    el<HTMLInputElement>("volume").addEventListener("input", () => {
      this.audio.setVolume(Number(el<HTMLInputElement>("volume").value) / 100);
    });
    this.audio.setVolume(0.8);

    this.settings.intensity = Number(el<HTMLInputElement>("intensity").value) / 100;
    this.flashSlider = Number(el<HTMLInputElement>("flashes").value) / 100;
    this.noflash = el<HTMLInputElement>("chk-noflash").checked;
    this.syncFlashes();

    el<HTMLInputElement>("intensity").addEventListener("input", () => {
      this.settings.intensity = Number(el<HTMLInputElement>("intensity").value) / 100;
    });
    el<HTMLInputElement>("flashes").addEventListener("input", () => {
      this.flashSlider = Number(el<HTMLInputElement>("flashes").value) / 100;
      this.syncFlashes();
    });
    el<HTMLInputElement>("chk-reduced").addEventListener("change", () => {
      this.settings.reduced = el<HTMLInputElement>("chk-reduced").checked;
      if (this.settings.reduced) this.setStrobeBoost(false);
      else this.syncFlashes();
      this.refreshPlan(true);
    });
    const hardMode = el<HTMLSelectElement>("hard-mode");
    hardMode.value = this.settings.hard;
    hardMode.addEventListener("change", () => {
      this.settings.hard = hardMode.value as HardMode;
      // Rend le clavier au show : sans ça, la touche H restait avalée par le
      // menu qui gardait le focus après le choix.
      hardMode.blur();
      this.refreshPlan(true);
    });
    const eveningSeed = el<HTMLInputElement>("evening-seed");
    this.settings.eveningSeed = parseEveningSeed(eveningSeed.value);
    eveningSeed.addEventListener("change", () => {
      this.settings.eveningSeed = parseEveningSeed(eveningSeed.value);
      this.refreshPlan(true);
    });
    el<HTMLInputElement>("chk-noflash").addEventListener("change", () => {
      this.noflash = el<HTMLInputElement>("chk-noflash").checked;
      // Sans flashs est un garde-fou d'accessibilité : il annule un boost en
      // cours et ne peut jamais être contourné par la télécommande.
      if (this.noflash) this.setStrobeBoost(false);
      else this.syncFlashes();
    });
    el<HTMLInputElement>("chk-blackout").addEventListener("change", () => {
      this.settings.blackout = el<HTMLInputElement>("chk-blackout").checked;
    });

    const seek = el<HTMLInputElement>("seek");
    seek.addEventListener("input", () => {
      this.seeking = true;
      const duration = this.view?.duration ?? 0;
      el<HTMLElement>("time-current").textContent = formatTime((Number(seek.value) / 1000) * duration);
    });
    seek.addEventListener("change", () => {
      const duration = this.view?.duration ?? 0;
      this.audio.seek((Number(seek.value) / 1000) * duration);
      this.seeking = false;
    });

    el<HTMLButtonElement>("hud-toggle").addEventListener("click", () => {
      const hud = el<HTMLElement>("hud");
      const collapsed = hud.classList.toggle("is-collapsed");
      el<HTMLButtonElement>("hud-toggle").setAttribute("aria-expanded", String(!collapsed));
    });

    this.audio.on("error", () => {
      if (this.queueEntryId !== null && this.queueEntryId !== undefined) {
        this.queueAudioFailed();
      }
      const code = this.audio.element.error?.code ?? 0;
      setShowError(
        "Lecture impossible",
        "Le navigateur n'a pas réussi à lire ce morceau. Essaie un autre format (WAV ou MP3 sont les plus sûrs).",
        `MediaError code ${code}`,
      );
      showScreen("error");
      this.stopLoop();
    });

    this.audio.on("loadedmetadata", () => {
      if (this.view !== null) this.syncTrackLabels();
    });

    this.audio.onEnded(() => {
      setPlaying(false);
      this.stopLoop();
      this.renderAt(this.view?.duration ?? this.audio.duration);
      setStatus("Spectacle terminé. Tu peux le relancer ou changer de morceau.");
    });
  };

  Target.prototype.startShow = async function (
    this: App,
    analysis: Analysis,
    startAtZero = false,
    startAtSec?: number,
    startPaused = false,
  ): Promise<void> {
    // Les deux modes de show sont exclusifs : sans ça, le minuteur de
    // resynchronisation continue de tourner et finit par voir un « changement
    // de morceau » face au lecteur, ce qui coupait le show local net.
    this.stopSyncedMode();

    const useCrossfade = this.transitionMode === "crossfade";
    if (useCrossfade) {
      // Le direct reste affiché le temps du fondu : il fournit l'image sortante.
      // Il n'est arrêté qu'à la fin (voir `finishCrossfade`).
      this.liveMode = true;
    } else {
      this.stopLiveMode();
      this.liveMode = false;
    }
    // L'audio vient du navigateur : garder la capture ouverte ferait réagir le
    // direct à sa propre lecture.
    this.closeExternalCapture();
    const title = this.pendingTitle;
    this.debugSync.phase = "SHOW_LOCAL";
    this.debugSync.expectedTitle = title;
    this.debugSync.match = "show analysé local (touche S)";
    this.session = {
      jobId: this.jobId,
      title,
      duration: analysis.duration,
      startedAt: Date.now(),
    };
    this.view = new TrackView(analysis);
    this.stopLyricsAlignment();
    if (analysis.lyrics !== undefined && analysis.lyrics.recordId > 0) {
      this.watchLyricsAlignment(analysis.lyrics.recordId);
    }
    this.pendingPlanAt = null;
    this.plan = this.buildPlan(analysis, undefined, this.pendingAnalysisKey);
    if (useCrossfade) this.startShowCrossfade();
    else this.beginTransition();
    // Un seek en attente appartient au morceau précédent : il ne doit pas
    // déplacer le fichier local qui commence à zéro.
    if (this.pendingSeekHandler !== null) {
      this.audio.element.removeEventListener("loadedmetadata", this.pendingSeekHandler);
      this.pendingSeekHandler = null;
    }
    this.audio.stop();
    await this.audio.loadResilient(audioUrl(this.jobId));
    const resumeAt = startAtSec ?? 0;
    if (resumeAt > 0.5) {
      // Reprise après coupure du serveur ou rechargement de la page : on se
      // replace à la position sauvegardée avant de relancer la lecture.
      this.audio.element.addEventListener(
        "loadedmetadata",
        () => {
          try {
            this.audio.element.currentTime = Math.min(
              resumeAt,
              this.audio.duration || resumeAt,
            );
          } catch {
            // Position non applicable : lecture depuis le début.
          }
        },
        { once: true },
      );
    }
    const detectedPosition = startAtZero ? undefined : this.nowPlaying?.positionSec;
    if (!startAtZero && this.nowPlaying?.status === "playing" && Number.isFinite(detectedPosition)) {
      const offset = detectedPosition as number;
      const handler = (): void => {
        this.pendingSeekHandler = null;
        try {
          (this.audio.element as HTMLAudioElement).currentTime = Math.max(
            0,
            Math.min(this.audio.duration || offset, offset),
          );
        } catch {
          /* ignore */
        }
      };
      this.pendingSeekHandler = handler;
      this.audio.element.addEventListener("loadedmetadata", handler, { once: true });
    }
    this.audio.setVolume(Number(el<HTMLInputElement>("volume").value) / 100);

    el<HTMLElement>("np-title").textContent = title;
    el<HTMLElement>("np-info").textContent = `${formatTime(analysis.duration)} · ${analysis.tempo.toFixed(1)} BPM`;
    el<HTMLElement>("hud-track").textContent = title;
    this.paintLyricsBadge(analysis);
    el<HTMLElement>("time-total").textContent = formatTime(analysis.duration);

    showScreen("show");
    this.markSynced();
    this.quality = 1;
    this.fps = 60;
    this.frame = 0;
    this.resize();

    if (startPaused) {
      setPlaying(false);
      this.startLoop();
      setStatus(`Spectacle en pause : ${title}.`);
      return;
    }

    try {
      await this.audio.play();
      setPlaying(true);
      this.startLoop();
      setStatus(`Spectacle lancé : ${title}.`);
    } catch (error) {
      if (isAutoplayRefusal(error)) {
        setPlaying(false);
        this.startLoop();
        if (this.queueEntryId !== null && this.queueEntryId !== undefined) {
          this.queuePausedLocally = true;
        }
        setStatus(`Lecture en pause : ${title}. Appuie sur lecture pour reprendre.`);
        return;
      }
      setShowError(
        "Lecture bloquée",
        "Le navigateur a refusé la lecture automatique. Appuie une nouvelle fois sur lecture.",
        error instanceof Error ? error.message : String(error),
      );
      showScreen("error");
    }
  };

  /**
   * Entrée dans le show local en fondu depuis le direct.
   *
   * Le show local n'est pas calé sur un lecteur : il n'y a donc pas de temps
   * fort à attendre, le fondu part de l'image affichée. Si un fondu est déjà en
   * cours (retour au direct d'un morceau précédent), on repart de la
   * composition visible pour ne pas le couper.
   */
  Target.prototype.startShowCrossfade = function (this: App): void {
    const enCours = this.crossfade !== null && this.crossfade.active;
    const base = enCours ? this.snapshot() : null;
    this.cancelCrossfade();
    const state = this.createCrossfade(base === null ? "live" : "snapshot", "show", 1500, { source: base });
    if (state === null) {
      // Pas de canvas hors écran : ouverture historique depuis le noir.
      this.liveMode = false;
      this.stopLiveMode();
      this.beginTransition();
      return;
    }
    this.transitionStart = 0;
    // Même raison que pour le show calé : l'image de départ est figée, le
    // direct ne doit plus dessiner par-dessus la composition.
    if (base !== null) this.stopLiveMode();
    this.debug("show", "fondu d'entrée du show local armé", { repriseEnCours: base !== null });
  };

  Target.prototype.effectiveReduced = function (this: App): boolean {
    return this.settings.reduced || this.reducedMotion;
  };

  Target.prototype.refreshPlan = function (this: App, transition = false): void {
    const activeLayer: "show" | "live" | null =
      this.syncedMode || this.view !== null ? "show" : this.liveMode ? "live" : null;
    // En show analysé, on attend le prochain temps fort (ou un impact proche)
    // pour basculer : le changement tombe sur la musique, pas au milieu d'un temps.
    if (transition && activeLayer === "show") {
      const view = this.syncedMode ? this.syncedView : this.view;
      if (view !== null) {
        const now = this.syncedMode
          ? this.showTimeMs(Date.now()) / 1000
          : this.audio.currentTime;
        this.pendingPlanAt = nextRaveSwitchTime(view, now);
        return;
      }
    }
    this.pendingPlanAt = null;
    this.rebuildPlan(transition);
  };

  /** Construit les nouveaux plans, avec un fondu animé depuis les anciens. */
  Target.prototype.rebuildPlan = function (this: App, transition = false): void {
    const activeLayer: "show" | "live" | null =
      this.syncedMode || this.view !== null ? "show" : this.liveMode ? "live" : null;
    const oldPlan =
      activeLayer === "show" ? (this.syncedMode ? this.syncedPlan : this.plan) : this.livePlan;
    if (transition && activeLayer !== null && oldPlan !== null) {
      this.cancelCrossfade();
      // L'ancien plan continue d'être rendu dans la couche sortante : le fondu
      // ne fige rien, les deux spectacles restent animés pendant la bascule.
      const fade =
        activeLayer === "show"
          ? this.createCrossfade("live", "show", 900, { source: this.canvas })
          : this.createCrossfade("show", "live", 900, { source: this.canvas });
      if (fade !== null) fade.fromPlan = oldPlan;
    }
    // Show local : le plan porte `this.plan`. Show calé sur le lecteur : il vit
    // dans `syncedPlan`. Les deux doivent être reconstruits, sinon un réglage
    // comme le mode rave ne change rien pendant un morceau synchronisé.
    const analysis = this.view?.analysis;
    if (analysis !== undefined) this.plan = this.buildPlan(analysis, this.plan?.seed, this.plan?.colorKey);
    const syncedAnalysis = this.syncedView?.analysis;
    if (syncedAnalysis !== undefined) {
      this.syncedPlan = this.buildPlan(syncedAnalysis, this.syncedPlan?.seed, this.syncedPlan?.colorKey);
    }
    // Direct : pas d'analyse pour détecter, mais un forçage manuel doit quand
    // même allumer la scène de rave sur le son en cours.
    if (this.livePlan !== null) {
      // En direct, il n'y a pas d'analyse pour choisir le profil. Le concert
      // dynamique est le bon défaut : plateau habité, strobes sur les impacts
      // réels. L'utilisateur peut forcer la rave (`on`) ou le standard (`off`).
      this.livePlan = {
        ...this.livePlan,
        profile:
          this.settings.hard === "on"
            ? "hard"
            : this.settings.hard === "off"
              ? "standard"
              : "dynamic",
      };
    }
  };

  /** Applique la bascule de plan si son temps musical est arrivé. */
  Target.prototype.applyPendingPlanIfDue = function (this: App, time: number): void {
    if (this.pendingPlanAt === null || time + 0.02 < this.pendingPlanAt) return;
    this.pendingPlanAt = null;
    this.rebuildPlan(true);
  };

  Target.prototype.togglePlay = async function (this: App): Promise<void> {
    if (this.view === null) return;
    const inQueue = this.queueEntryId !== null && this.queueEntryId !== undefined;
    if (this.audio.paused) {
      if (this.audio.currentTime >= this.view.duration - 0.05) this.audio.seek(0);
      await this.audio.play();
      setPlaying(true);
      this.startLoop();
      if (inQueue) {
        this.queuePausedLocally = false;
        void this.reportPlayback("playing", this.audio.currentTime);
      }
    } else {
      this.audio.pause();
      setPlaying(false);
      this.stopLoop();
      if (inQueue) {
        this.queuePausedLocally = true;
        this.queuePlaybackIntent = false;
        void this.reportPlayback("paused", this.audio.currentTime);
      }
    }
  };

  Target.prototype.restart = async function (this: App): Promise<void> {
    if (this.view === null) return;
    this.audio.seek(0);
    await this.audio.play();
    setPlaying(true);
    this.startLoop();
    setStatus("Spectacle rejoué depuis le début.");
  };

  Target.prototype.toggleFullscreen = async function (this: App): Promise<void> {
    try {
      if (document.fullscreenElement === null) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      setStatus("Plein écran refusé par le navigateur.");
      // Le dashboard ne peut pas voir l'écran de show : la raison doit remonter
      // là où l'utilisateur a cliqué sur « Plein écran ».
      this.setNotice("Plein écran refusé par le navigateur : appuie sur F dans la fenêtre du show.");
    }
  };

  Target.prototype.bindKeyboard = function (this: App): void {
    window.addEventListener("keydown", (event) => {
      const target = event.target as HTMLElement | null;
      // On ne vole jamais une frappe dans un champ de texte. Les curseurs, cases
      // et menus laissent passer H et B.
      const textField =
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLInputElement &&
          !["checkbox", "radio", "range", "button", "submit"].includes(target.type)) ||
        (target !== null && target.isContentEditable);
      if (textField) return;
      const key = event.key.toLowerCase();
      const formControl =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement;
      if (formControl && key !== "h" && key !== "b") return;
      switch (event.key) {
        case "s":
        case "S": {
          // Échappatoire discret : show analysé en local si la synchro est impossible.
          const analysis = this.pendingAnalysis;
          this.debug("show", "show analysé local forcé au clavier (S)", { titre: this.pendingTitle });
          if (analysis !== null) void this.startShow(analysis);
          break;
        }
        case " ":
          event.preventDefault();
          void this.togglePlay();
          break;
        case "r":
        case "R":
          void this.restart();
          break;
        case "h":
        case "H":
          this.settings.hard = this.settings.hard === "on" ? "off" : "on";
          this.refreshPlan(true);
          setStatus(
            this.settings.hard === "on"
              ? "Mode rave activé (touche H pour revenir)."
              : "Profil standard (touche H pour activer le mode rave).",
          );
          break;
        case "c":
        case "C":
          this.settings.hard = this.settings.hard === "dynamic" ? "off" : "dynamic";
          this.refreshPlan(true);
          setStatus(
            this.settings.hard === "dynamic"
              ? "Mode concert activé (touche C pour revenir)."
              : "Profil standard (touche C pour activer le mode concert).",
          );
          break;
        case "b":
        case "B": {
          this.settings.blackout = !this.settings.blackout;
          const blackout = document.getElementById("chk-blackout");
          if (blackout instanceof HTMLInputElement) blackout.checked = this.settings.blackout;
          setStatus(this.settings.blackout ? "Blackout." : "Lumière rétablie.");
          break;
        }
        case "f":
        case "F":
          void this.toggleFullscreen();
          break;
        case "ArrowLeft":
          this.audio.seek(this.audio.currentTime - 5);
          break;
        case "ArrowRight":
          this.audio.seek(this.audio.currentTime + 5);
          break;
        case "ArrowUp":
          event.preventDefault();
          this.bumpVolume(0.05);
          break;
        case "ArrowDown":
          event.preventDefault();
          this.bumpVolume(-0.05);
          break;
        default:
          break;
      }
    });
  };

  Target.prototype.stopLyricsAlignment = function (this: App): void {
    if (this.lyricsAlignTimer !== null) {
      window.clearTimeout(this.lyricsAlignTimer);
      this.lyricsAlignTimer = null;
    }
    this.lyricsAlignRecord = 0;
  };

  /**
   * Suit l'alignement mot à mot calculé côté serveur.
   *
   * Le show démarre avec les timings LRCLIB. Toutes les deux secondes, le
   * serveur renvoie les lignes déjà alignées ; on remplace leurs mots au fur
   * et à mesure, sans toucher aux lignes pas encore prêtes.
   */
  Target.prototype.watchLyricsAlignment = function (this: App, recordId: number): void {
    this.stopLyricsAlignment();
    if (recordId <= 0) return;
    this.lyricsAlignRecord = recordId;

    const poll = async (): Promise<void> => {
      if (this.lyricsAlignRecord !== recordId) return;
      let delay = 2_000;
      try {
        // Le show sait où en est la lecture, y compris pour un fichier lu dans
        // la page : le serveur saute les lots déjà dépassés au lieu de courir
        // après la musique.
        const positionMs = Math.max(
          0,
          Math.round(this.syncedMode ? this.showTimeMs(Date.now()) : this.audio.currentTime * 1000),
        );
        const response = await fetch(
          `/api/lyrics/alignment/${recordId}?positionMs=${positionMs}`,
        );
        if (response.ok) {
          const data = (await response.json()) as {
            available?: boolean;
            done?: boolean;
            error?: string;
            lines?: Array<{ index: number; words: Array<{ text: string; startMs: number; endMs: number }> }>;
          };
          if (this.lyricsAlignRecord !== recordId) return;
          if (data.available === false) {
            this.stopLyricsAlignment();
            return;
          }
          if (typeof data.error === "string" && data.error !== "") {
            this.debug("analyse", "alignement des paroles en échec", data.error);
            this.stopLyricsAlignment();
            return;
          }
          if (Array.isArray(data.lines)) {
            let changed = false;
            for (const view of [this.view, this.syncedView]) {
              if (view === null) continue;
              const lyrics = view.analysis.lyrics;
              if (lyrics === undefined || lyrics.recordId !== recordId) continue;
              for (const entry of data.lines) {
                const line = lyrics.lines[entry.index];
                if (line === undefined || !Array.isArray(entry.words) || entry.words.length === 0) {
                  continue;
                }
                line.words = entry.words;
                changed = true;
              }
              if (changed) {
                lyrics.wordSynced = true;
                this.paintLyricsBadge(view.analysis);
              }
            }
          }
          if (data.done === true) {
            this.stopLyricsAlignment();
            return;
          }
        }
      } catch {
        delay = 3_000;
      }
      if (this.lyricsAlignRecord === recordId) {
        this.lyricsAlignTimer = window.setTimeout(() => void poll(), delay);
      }
    };
    this.lyricsAlignTimer = window.setTimeout(() => void poll(), 900);
  };

  Target.prototype.paintLyricsBadge = function (this: App, analysis: Analysis): void {
    const badge = el<HTMLElement>("np-lyrics");
    const lyrics = analysis.lyrics;
    badge.hidden = false;
    if (lyrics === undefined || lyrics.lines.length === 0) {
      badge.textContent = "paroles : non trouvées";
      badge.className = "np-lyrics is-none";
      return;
    }
    const wordSynced = lyrics.wordSynced;
    badge.textContent = wordSynced ? "paroles : mot à mot" : "paroles : ligne à ligne";
    badge.className = `np-lyrics ${wordSynced ? "is-words" : "is-lines"}`;
  };

  /**
   * Compose le réglage utilisateur de flashs avec le boost momentané.
   *
   * `this.settings.flashes` est la valeur réellement rendue. `flashSlider`
   * reste la valeur choisie par l'utilisateur : le boost ne l'écrase jamais.
   */
  Target.prototype.syncFlashes = function (this: App, now = Date.now()): void {
    if (strobeBoost !== null && !strobeBoostActive(strobeBoost, now)) strobeBoost = null;
    this.settings.flashes = effectiveFlashes(
      this.flashSlider,
      { noflash: this.noflash, reduced: this.effectiveReduced() },
      strobeBoost,
      now,
    );
  };

  /** Boost courant, déjà purgé de son échéance. */
  Target.prototype.currentStrobeBoost = function (
    this: App,
    now = Date.now(),
  ): StrobeBoostState | null {
    if (strobeBoost !== null && !strobeBoostActive(strobeBoost, now)) strobeBoost = null;
    return strobeBoost === null ? null : { ...strobeBoost };
  };

  /**
   * Arme ou libère un boost de strobe.
   *
   * Le téléphone envoie des impulsions courtes tant que le bouton est tenu.
   * La libération est portée par un minuteur local et par l'échéance absolue :
   * une déconnexion ne peut donc pas laisser la salle en strobe.
   */
  Target.prototype.setStrobeBoost = function (
    this: App,
    active: boolean,
    durationSec?: number,
  ): void {
    if (strobeBoostTimer !== null) {
      window.clearTimeout(strobeBoostTimer);
      strobeBoostTimer = null;
    }
    if (!active) {
      strobeBoost = null;
      this.syncFlashes();
      this.publishState();
      return;
    }
    const boost = startStrobeBoost(Date.now(), durationSec);
    strobeBoost = boost;
    this.syncFlashes();
    this.publishState();
    strobeBoostTimer = window.setTimeout(
      () => {
        strobeBoostTimer = null;
        if (strobeBoost !== boost) return;
        strobeBoost = null;
        this.syncFlashes();
        this.publishState();
      },
      Math.max(0, boost.until - Date.now()),
    );
  };

  Target.prototype.bumpVolume = function (this: App, delta: number): void {
    const slider = el<HTMLInputElement>("volume");
    const next = clamp(Number(slider.value) + delta * 100, 0, 100);
    slider.value = String(Math.round(next));
    this.audio.setVolume(next / 100);
  };
}
