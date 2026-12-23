/**
 * Show synchronisé sur un lecteur externe : appariement, boucle de resync et
 * rattrapage progressif de la dérive. Méthodes greffées sur `App` (voir le
 * commentaire d'en-tête de `app.ts`).
 */

import { cancelStageFrame, requestStageFrame } from "./frameScheduler";
import type { App } from "./app";
import { fetchPlaybackPosition, type PlaybackPositionResponse } from "../core/api";
import { dbgThrottled, msText } from "../core/debug";
import {
  estimatePlayerPositionMs,
  isDifferentTrack,
  syncCorrection,
  syncRamp,
  syncRampDuration,
} from "../core/playback";
import { detectedTrackKey } from "../core/nowPlaying";
import { renderFrame } from "../core/render";
import { sceneAt, trackColorKey } from "../core/show";
import {
  CACHED_CHAIN_TIMEOUT_MS,
  canChainFromCache,
  holdForCachedTrack,
  startTrackGap,
  trackGapExpired,
} from "../core/trackGap";
import { handoffForTrackEnd, veilleuseAt } from "../core/trackTransition";
import { TrackView } from "../core/view";
import { setStatus, showScreen } from "./ui";
import type { Analysis } from "../types";

declare module "./app" {
  interface App {
    tryAutoSynced(title: string, artist: string, duration: number, analysis: Analysis): Promise<void>;
    startSyncedShow(
      analysis: Analysis,
      initialMs: number,
      title: string,
      state?: PlaybackPositionResponse,
      colorKey?: string,
    ): Promise<void>;
    abandonSyncedShowForTrackChange(playerTitle: string): boolean;
    updateSyncedAnalysis(analysis: Analysis): boolean;
    startCrossfade(analysis: Analysis, initialMs: number): void;
    crossfadeDelayMs(analysis: Analysis, initialMs: number): number;
    startSyncedLoop(): void;
    stopSyncedMode(): void;
    foldSyncCorrection(nowEpochMs: number): void;
    showTimeMs(nowEpochMs: number): number;
    renderSynced(): void;
    resyncSynced(duration: number): Promise<void>;
    calibrateLatency(): void;
  }
}

export function installSync(Target: { prototype: App }): void {
  Target.prototype.tryAutoSynced = async function (
    this: App,
    title: string,
    artist: string,
    duration: number,
    analysis: Analysis,
  ): Promise<void> {
    const startedAt = performance.now();
    // La clé de couleur est figée ici, avant toute attente : une résolution
    // manuelle lancée pendant la recherche de position ne doit pas donner sa
    // palette au morceau en cours de calage.
    const colorKey = trackColorKey(title, artist);
    const attemptSeq = (this.syncAttemptSeq += 1);
    const finish = (verdict: string): void => {
      this.debug("sync", "tryAutoSynced terminé", {
        titre: title,
        verdict,
        dureeMs: Math.round(performance.now() - startedAt),
      });
    };
    // Une analyse qui arrive pendant un show doit d'abord l'arrêter. Sans ça, le
    // deuxième morceau restait bloqué par la garde ci-dessous (`syncedMode` du
    // show précédent) et l'écran continuait d'afficher l'ancien.
    // Un show local forcé pendant la résolution reste prioritaire : on ne
    // coupe pas sa vue, son audio ni sa boucle avant de vérifier.
    if (this.view !== null || !this.pendingAnalysis) {
      return finish("show local prioritaire");
    }
    this.stopSyncedMode();
    this.stopLoop();
    this.audio.pause();
    this.view = null;
    this.plan = null;

    this.debugSync.phase = "SYNCING";
    this.debugSync.expectedTitle = title;
    this.debugSync.attempts = 0;
    this.debug("sync", "attente d'une lecture externe correspondante", {
      titre: title,
      artiste: artist || "—",
      dureeSec: Number(duration.toFixed(1)),
    });
    // Premier essai immédiat, puis des intervalles croissants : la détection
    // MPRIS arrive en SSE, donc attendre 2 s fixe ne fait que perdre du temps
    // quand le morceau est déjà disponible.
    const delaysMs = [0, 250, 500, 1000, 1500, 2000, 2500, 3000, 3000, 4000];
    for (let attempt = 0; attempt < delaysMs.length; attempt += 1) {
      if (attemptSeq !== this.syncAttemptSeq) return finish("remplacé par une analyse plus récente");
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]));
      if (attemptSeq !== this.syncAttemptSeq) return finish("remplacé par une analyse plus récente");
      // `view !== null` : un show local a été forcé entre-temps, on ne le remplace pas.
      if (!this.pendingAnalysis || this.view !== null) return finish("show local prioritaire");
      this.debugSync.attempts = attempt + 1;
      try {
        const state = await fetchPlaybackPosition(title, artist, duration);
        this.debugLastPlayer = {
          source: state.source,
          status: state.status,
          title: state.title,
          artist: state.artist,
          positionMs: state.positionMs,
          capturedAtMs: state.capturedAtMs,
        };
        this.debugSync.source = state.source;
        this.debugSync.playerTitle = state.title;
        this.debugSync.playerMs = state.positionMs;
        this.debugSync.showMs = state.positionMs + this.syncedLatencyMs;
        const match = state.match?.accepted === true;
        const durationDelta = state.match?.durationDeltaSec ?? null;
        const formatOk = durationDelta === null || durationDelta <= 3;
        const reasons = state.match?.reasons ?? [];
        this.debugSync.match = [
          match ? "correspondance OK" : "pas de correspondance",
          reasons.length > 0 ? `motifs=${reasons.join(",")}` : "motifs=aucun",
          durationDelta === null ? "durée non comparée" : `écart durée ${durationDelta.toFixed(2)}s`,
          `statut=${state.status}`,
        ].join(" · ");
        dbgThrottled(
          "sync-attempt",
          "sync",
          `tentative de synchronisation ${attempt + 1}/${delaysMs.length}`,
          {
            lecteur: state.title || "—",
            application: state.source,
            position: `${(state.positionMs / 1000).toFixed(2)} s`,
            statut: state.status,
            correspondance: match ? "oui" : "non",
            motifs: reasons.join(", ") || "aucun",
            ecartDuree:
              durationDelta === null ? undefined : `${durationDelta.toFixed(2)} s`,
          },
          1500,
        );
        if (match && formatOk && state.status === "playing") {
          // Position ramenée à l'instant présent : la mesure date du sous-processus
          // playerctl, pas de la réponse HTTP.
          const initialMs = estimatePlayerPositionMs(
            {
              source: state.source,
              status: state.status,
              title: state.title,
              artist: state.artist,
              positionMs: state.positionMs,
              capturedAtMs: state.capturedAtMs,
            },
            Date.now(),
          );
          await this.startSyncedShow(analysis, initialMs, title, state, colorKey);
          return finish("calé");
        }
      } catch (error) {
        this.debugSync.match = "position injoignable";
        this.debug("erreur", "lecture de position impossible", error instanceof Error ? error.message : String(error));
      }
    }
    // Aucune lecture correspondante pendant ~17 s : on renonce proprement.
    this.fallbackToLive(title, "Aucune position MPRIS/Spotify correspondante pendant ~17 s.");
    finish("repli en direct");
  };

  Target.prototype.startSyncedShow = async function (
    this: App,
    analysis: Analysis,
    initialMs: number,
    title: string,
    state?: PlaybackPositionResponse,
    colorKey?: string,
  ): Promise<void> {
    // Raccord de playlist : la piste suivante était déjà en cache et l'écran
    // tenait encore la dernière image (ou sa veilleuse). On capture cette image
    // avant d'arrêter le show précédent pour enchaîner directement dessus, sans
    // passer par le direct ni par un noir complet.
    const cachedChain = this.gapHold !== null && this.gapHold.key !== "";
    const chainFrame = cachedChain ? this.snapshot() : null;
    const previousEnding = this.syncedPlan?.ending;
    const handoff = handoffForTrackEnd({
      cached: cachedChain && chainFrame !== null,
      gapActive: cachedChain,
      ...(previousEnding !== undefined ? { ending: previousEnding } : {}),
    });
    const useChain = handoff.mode === "enchainement" && chainFrame !== null;
    // Un show déjà en cours (calé ou local) doit s'arrêter net : sinon son
    // minuteur et sa boucle de rendu survivent au nouveau show.
    this.stopSyncedMode();
    this.stopLoop();
    this.audio.pause();
    this.view = null;
    this.plan = null;
    this.gapHold = null;

    const useCrossfade = this.transitionMode === "crossfade" && !useChain;
    if (useChain) {
      // Enchaînement direct : le direct ne fournit aucune couche, tout le fondu
      // se joue entre l'image figée du morceau précédent et le nouveau show.
      this.stopLiveMode();
      this.stopLiveRender();
      this.liveMode = false;
    } else if (useCrossfade) {
      // Le live continue de tourner : il fournit la première moitié du fondu.
      // On ne l'arrête qu'à la fin (voir `finishCrossfade`).
      this.liveMode = true;
    } else {
      this.stopLiveMode();
      // On coupe le visualiseur en barres, PAS la capture : l'audio vient du
      // lecteur externe (aucun risque de boucle), et le tableau de bord continue
      // ainsi d'afficher le son en direct pendant tout le show.
      this.stopLiveRender();
      this.liveMode = false;
    }
    this.syncedMode = true;
    this.debugSync.phase = "SHOW_SYNCED";
    if (state !== undefined) {
      this.debugSync.source = state.source;
      this.debugSync.playerTitle = state.title;
    }
    // Le show affiche désormais ce morceau : c'est cette référence — et non
    // `pendingTitle`, qui peut déjà désigner le suivant — que la boucle de
    // resynchronisation comparera au lecteur.
    this.syncedTitle = title;
    this.debugSync.expectedTitle = title;
    this.debugSync.latencyMs = this.syncedLatencyMs;
    this.debugSync.match = "show lancé à la position du lecteur";

    this.syncedView = new TrackView(analysis);
    if (analysis.lyrics !== undefined && analysis.lyrics.recordId > 0) {
      this.watchLyricsAlignment(analysis.lyrics.recordId);
    }
    this.pendingPlanAt = null;
    this.syncedPlan = this.buildPlan(analysis, undefined, colorKey ?? this.pendingAnalysisKey);
    this.pendingSynced = null;
    // La fenêtre de mesure appartient au morceau précédent : on ne compare pas
    // son énergie au son du nouveau.
    this.syncProbe.reset();
    this.debugSync.correlation = null;
    this.debugSync.audioOffsetMs = null;
    this.syncedStartMs = initialMs + this.syncedLatencyMs;
    this.syncedStartedAtEpoch = Date.now();
    this.syncedPaused = false;
    this.syncDriftMs = 0;
    if (this.syncedTimer !== null) window.clearInterval(this.syncedTimer);
    this.syncedTimer = window.setInterval(() => void this.resyncSynced(analysis.duration), 2500);
    // Un show calé occupe l'écran de spectacle : sans ce basculement, l'écran
    // de dépôt restait « actif » et le dashboard annonçait « Écran affiché :
    // Dépôt » pendant tout le show.
    showScreen("show");
    this.resize();
    if (useChain) {
      const fondu = this.createCrossfade("snapshot", "show", handoff.crossfadeMs, {
        source: chainFrame,
      });
      // Aucun voile noir ne doit s'interposer : le fondu enchaîné remplace
      // l'ouverture depuis le noir.
      this.transitionStart = 0;
      if (fondu === null) this.beginTransition();
      this.debug("sync", "enchaînement direct depuis la piste en cache", {
        titre: title,
        fonduMs: handoff.crossfadeMs,
      });
    } else if (useCrossfade) {
      this.startCrossfade(analysis, initialMs);
    } else {
      // Le show s'ouvre depuis le noir au lieu d'apparaître d'un coup.
      this.beginTransition();
    }
    this.startSyncedLoop();
    this.markSynced();
    setStatus(`Show synchronisé lancé : ${title}.`);
    this.debug("sync", "show synchronisé démarré", {
      titre: title,
      source: state?.source ?? "?",
      positionLecteurSec: Number((initialMs / 1000).toFixed(2)),
      latenceMs: this.syncedLatencyMs,
      positionShowSec: Number((this.syncedStartMs / 1000).toFixed(2)),
      dureeSec: Number(analysis.duration.toFixed(1)),
    });
  };

  /**
   * Reçoit l'analyse complète alors qu'un show partiel tourne déjà.
   *
   * Le nouveau plan garde la graine du plan partiel (mêmes palettes) et n'est
   * appliqué qu'à la fin de la scène courante : aucun saut visible, aucune
   * frame noir. Si le tempo différait d'un facteur 2, le nouveau plan aligne la
   * grille sur le tempo final dès cette bascule.
   */
  Target.prototype.updateSyncedAnalysis = function (this: App, analysis: Analysis): boolean {
    if (!this.syncedMode || this.syncedPlan === null) return false;
    const seed = this.syncedPlan.seed;
    const plan = this.buildPlan(analysis, seed, this.syncedPlan.colorKey);
    const view = new TrackView(analysis);
    const nowSec = Math.max(0, this.showTimeMs(Date.now()) / 1000);
    const currentScene = sceneAt(this.syncedPlan, Math.min(nowSec, this.syncedPlan.duration));
    const switchAt = Math.max(nowSec + 0.05, currentScene.end);
    const previousTempo = this.syncedView?.tempo ?? analysis.tempo;
    const ratio = previousTempo > 0 ? analysis.tempo / previousTempo : 1;
    this.pendingSynced = { view, plan, switchAt };
    this.debug("sync", "analyse finale reçue · bascule à la fin de la scène", {
      dansSec: Number((switchAt - nowSec).toFixed(2)),
      tempoPartiel: Number(previousTempo.toFixed(1)),
      tempoFinal: Number(analysis.tempo.toFixed(1)),
      facteur: Number(ratio.toFixed(2)),
      aligneTempoFinal: ratio > 1.8 || ratio < 0.55,
    });
    return true;
  };

  /**
   * Attente avant le fondu : prochain temps fort (au plus un temps), ou l'impact
   * d'une montée s'il tombe dans les 4 s. Un impact est un meilleur point de
   * bascule qu'un temps ordinaire, même s'il est un peu plus loin.
   */
  Target.prototype.crossfadeDelayMs = function (this: App, analysis: Analysis, initialMs: number): number {
    const now = (initialMs + this.syncedLatencyMs) / 1000;
    let beatDelay = analysis.beatPeriod > 0 ? analysis.beatPeriod : 0.5;
    for (const beat of analysis.beats) {
      if (beat > now) {
        beatDelay = Math.min(beatDelay, beat - now);
        break;
      }
    }
    let dropDelay: number | null = null;
    for (const build of analysis.builds) {
      const delta = build.end - now;
      if (delta >= 0 && delta <= 4 && (dropDelay === null || delta < dropDelay)) {
        dropDelay = delta;
      }
    }
    return Math.max(0, Math.round((dropDelay ?? beatDelay) * 1000));
  };

  Target.prototype.startCrossfade = function (this: App, analysis: Analysis, initialMs: number): void {
    // Un fondu déjà en cours — typiquement la sortie du morceau précédent vers
    // le direct — ne doit pas être coupé : on repart de l'image affichée à cet
    // instant et on la dissout directement dans le nouveau show. Comme on est
    // déjà en pleine transition, l'attente du temps fort n'a plus de sens.
    const enCours = this.crossfade !== null && this.crossfade.active;
    const base = enCours ? this.snapshot() : null;
    this.cancelCrossfade();
    const delayMs = base === null ? this.crossfadeDelayMs(analysis, initialMs) : 0;
    const state = this.createCrossfade(base === null ? "live" : "snapshot", "show", 1500, {
      delayMs,
      source: base,
    });
    if (state === null) {
      // Pas de canvas hors écran : on retombe sur l'ouverture historique.
      this.liveMode = false;
      this.stopLiveMode();
      this.stopLiveRender();
      this.beginTransition();
      return;
    }
    // Aucun voile noir ne doit s'interposer : le fondu enchaîné remplace la
    // transition depuis le noir.
    this.transitionStart = 0;
    // Image sortante figée : le direct n'a plus à peindre sur la toile
    // principale, il alternerait avec la composition du fondu.
    if (base !== null) this.stopLiveMode();
    this.debug("sync", "fondu enchaîné armé", {
      attenteMs: delayMs,
      positionSec: Number((initialMs / 1000).toFixed(2)),
      repriseEnCours: base !== null,
    });
  };

  Target.prototype.startSyncedLoop = function (this: App): void {
    if (this.syncedRaf !== 0) return;
    let lastTs = 0;
    const loop = (timestamp: number): void => {
      this.syncedRaf = requestStageFrame(loop);
      if (!this.syncedMode || this.syncedView === null || this.syncedPlan === null) return;
      // Sans ce suivi, la qualité restait au maximum pendant tout le show : une
      // scène chargée (wash complet plus une famille à faisceaux) dessinait tout
      // en pleine résolution avec du flou partout, et l'image saccadait.
      if (lastTs !== 0) {
        const delta = timestamp - lastTs;
        if (delta > 0 && this.crossfade === null) {
          // Moyenne rapide : à cinq images par seconde, une moyenne lente
          // mettrait dix secondes à voir que la machine souffre. Pendant un
          // fondu, on s'abstient : la double rendu est une charge passagère et
          // ne doit pas coûter un palier au show qui entre.
          this.fps += (1000 / delta - this.fps) * 0.2;
          this.updateQuality();
        }
      }
      lastTs = timestamp;
      this.renderSynced();
    };
    this.syncedRaf = requestStageFrame(loop);
  };

  Target.prototype.stopSyncedMode = function (this: App): void {
    if (this.syncedRaf !== 0) cancelStageFrame(this.syncedRaf);
    this.syncedRaf = 0;
    if (this.syncedTimer !== null) {
      window.clearInterval(this.syncedTimer);
      this.syncedTimer = null;
    }
    this.syncedPaused = false;
    this.pendingSynced = null;
    this.syncedTitle = "";
    this.syncProbe.reset();
    this.debugSync.correlation = null;
    this.debugSync.audioOffsetMs = null;
    // Un fondu qui fait ENTRER un show n'a plus de sens quand ce show s'arrête ;
    // celui qui fait SORTIR vers le direct, si : il porte la transition en cours
    // et c'est le retour au live qui doit rester lisse.
    if (this.crossfade !== null && this.crossfade.to === "show") this.cancelCrossfade();
    this.syncedMode = false;
  };

  /**
   * Le lecteur est passé à un autre morceau que celui du show.
   *
   * On rend l'écran au direct plutôt que de laisser la resynchronisation
   * recaler l'ancien spectacle sur la position du nouveau morceau — ce qui le
   * faisait repartir de son début. Renvoie `true` si un show a été abandonné.
   */
  Target.prototype.abandonSyncedShowForTrackChange = function (this: App, playerTitle: string): boolean {
    if (!this.syncedMode || !isDifferentTrack(this.syncedTitle, playerTitle)) return false;
    // Le dashboard doit suivre la piste annoncée, pas rester sur l'ancien
    // morceau : on lui donne tout de suite la nouvelle référence, et on efface
    // les positions du show abandonné (elles n'ont plus de sens hors
    // synchronisation).
    this.debugSync.expectedTitle = playerTitle;
    this.debugSync.playerTitle = playerTitle;
    this.debugSync.playerMs = 0;
    this.debugSync.showMs = 0;
    this.debugSync.driftMs = 0;
    this.debugSync.correlation = null;
    const next = this.nowPlaying;
    if (next !== null && canChainFromCache(next)) {
      // La piste suivante est déjà sur disque : on garde la dernière image et
      // on résout tout de suite. Le direct et l'écran de dépôt n'ont rien à
      // faire entre deux morceaux d'une playlist.
      const key = detectedTrackKey(next);
      // Une attente déjà armée pour ce morceau ne doit pas relancer la
      // résolution : chaque relance annulerait la précédente.
      if (this.gapHold !== null && this.gapHold.key === key) return true;
      this.gapHold = holdForCachedTrack(Date.now(), key);
      this.debugSync.phase = "SYNCING";
      this.debug("sync", "piste suivante en cache · enchaînement direct", {
        titre: playerTitle,
        attenteMaxMs: CACHED_CHAIN_TIMEOUT_MS,
      });
      this.scheduleAutoResolve(0);
      return true;
    }
    this.gapHold = null;
    this.debug("sync", "changement de morceau détecté · retour en Live en fondu", {
      attendu: this.syncedTitle,
      lecteur: playerTitle,
    });
    this.backToDrop({ fade: true, reason: `changement de morceau · ${playerTitle}` });
    return true;
  };

  /**
   * Intègre à l'origine la part déjà rattrapée, et termine le rattrapage.
   *
   * Indispensable avant d'en démarrer un nouveau : repartir de zéro ferait
   * reculer le show de tout ce qui avait déjà été corrigé — un saut en arrière,
   * exactement ce qu'on veut éviter.
   */
  Target.prototype.foldSyncCorrection = function (this: App, nowEpochMs: number): void {
    if (this.syncDriftMs === 0) return;
    this.syncedStartMs += syncRamp(this.syncDriftMs, nowEpochMs - this.syncCorrectionStart, this.syncCorrectionDur);
    this.syncDriftMs = 0;
  };

  /**
   * Temps du show à l'instant `nowEpochMs`, rattrapage en cours compris.
   *
   * Le temps du show est l'entrée de tous les mouvements : le déplacer d'un
   * coup faisait sauter les projecteurs (les wash surtout, dont le balayage est
   * calé sur le tempo). Un écart se rattrape donc progressivement, à vitesse
   * légèrement différente, et n'est intégré à l'origine qu'une fois rejoint.
   */
  Target.prototype.showTimeMs = function (this: App, nowEpochMs: number): number {
    // En pause, le temps du show est gelé : il ne doit pas avancer entre deux
    // resynchronisations, sinon chaque resync le ramènerait en arrière.
    if (this.syncedPaused) return this.syncedStartMs;
    if (this.syncDriftMs === 0) return this.syncedStartMs + (nowEpochMs - this.syncedStartedAtEpoch);
    const ecoule = nowEpochMs - this.syncCorrectionStart;
    if (ecoule >= this.syncCorrectionDur) {
      // Rattrapage terminé : on l'intègre à l'origine. La valeur est la même de
      // part et d'autre, donc aucun saut.
      this.foldSyncCorrection(nowEpochMs);
      return this.syncedStartMs + (nowEpochMs - this.syncedStartedAtEpoch);
    }
    const base = this.syncedStartMs + (nowEpochMs - this.syncedStartedAtEpoch);
    return base + syncRamp(this.syncDriftMs, ecoule, this.syncCorrectionDur);
  };

  Target.prototype.renderSynced = function (this: App): void {
    const startedAt = performance.now();
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (this.renderEffectOverride(this.quality, width, height, this.hazeFor(this.quality, width, height))) {
      this.frame += 1;
      this.recordFrameCost(performance.now() - startedAt);
      return;
    }
    const nowEpoch = Date.now();
    const time = Math.max(0, this.showTimeMs(nowEpoch) / 1000);
    this.applyPendingPlanIfDue(time);
    const pending = this.pendingSynced;
    if (pending !== null && time >= pending.switchAt) {
      this.syncedView = pending.view;
      this.syncedPlan = pending.plan;
      this.pendingSynced = null;
      const lyrics = pending.view.analysis.lyrics;
      if (lyrics !== undefined && lyrics.recordId > 0) {
        this.watchLyricsAlignment(lyrics.recordId);
      }
      this.debug("sync", "plan final appliqué · fin de la scène partielle");
    }
    const view = this.syncedView;
    const plan = this.syncedPlan;
    if (view === null || plan === null) return;
    // Le morceau est terminé. La file Deezer n'étant pas lisible, la piste
    // suivante n'est connue qu'au moment où le lecteur la démarre : on garde la
    // dernière image un court instant pour lui laisser le temps de l'annoncer.
    // Si elle est déjà en cache, l'attente est prolongée jusqu'à son analyse et
    // l'écran de dépôt n'apparaît jamais.
    if (time >= view.duration) {
      const now = Date.now();
      if (this.gapHold === null) {
        this.gapHold = startTrackGap(now);
        this.debug("sync", "fin de morceau · attente de la piste suivante");
      } else if (trackGapExpired(this.gapHold, now)) {
        this.gapHold = null;
        this.debug("sync", "fin de morceau · retour au direct en fondu");
        this.backToDrop({ fade: true, reason: "fin de morceau" });
        return;
      }
      // L'image finale est redessinée à la fin exacte du morceau : elle porte
      // le noir de sortie, y compris pendant l'attente avant la piste suivante
      // ou l'enchaînement direct, au lieu de figer la dernière image allumée.
    }
    const handoff = handoffForTrackEnd({
      cached: this.gapHold !== null && this.gapHold.key !== "",
      gapActive: this.gapHold !== null,
      ending: plan.ending,
    });
    const coverage = plan.coverage;
    const outside = coverage !== undefined && (time < coverage[0] || time > coverage[1]);
    const fade = this.crossfade;
    const target = this.fadeTarget("show");
    const renderTime = Math.min(time, view.duration);
    // Sonde de synchronisation : le niveau réellement capturé, face à l'énergie
    // que cette image est en train de dessiner. C'est la seule mesure qui dit si
    // le show colle au son, indépendamment de la position MPRIS.
    this.refreshLiveAudio();
    this.syncProbe.push(nowEpoch, this.liveAudio.rms, view.energyAt(renderTime));
    try {
      if (fade !== null && fade.active && fade.fromPlan !== null && fade.from === "live") {
        fade.fromCtx.setTransform(1, 0, 0, 1, 0, 0);
        renderFrame({
          ctx: fade.fromCtx,
          width: this.canvas.clientWidth,
          height: this.canvas.clientHeight,
          dpr: this.canvas.width / Math.max(1, this.canvas.clientWidth),
          time: renderTime,
          view,
          plan: fade.fromPlan,
          settings: this.settings,
          reducedMotion: this.reducedMotion,
          quality: this.quality,
          frame: this.frame,
          haze: this.hazeFor(this.quality, this.canvas.clientWidth, this.canvas.clientHeight),
          liveAudio: outside ? this.liveAudio : undefined,
          liveMusic: outside ? this.liveMusic : undefined,
        });
      }
      target.setTransform(1, 0, 0, 1, 0, 0);
      renderFrame({
        ctx: target,
        width: this.canvas.clientWidth,
        height: this.canvas.clientHeight,
        dpr: this.canvas.width / Math.max(1, this.canvas.clientWidth),
        time: renderTime,
        view,
        plan,
        settings: this.settings,
        reducedMotion: this.reducedMotion,
        quality: this.quality,
        frame: this.frame,
        haze: this.hazeFor(this.quality, this.canvas.clientWidth, this.canvas.clientHeight),
        liveAudio: outside ? this.liveAudio : undefined,
        liveMusic: outside ? this.liveMusic : undefined,
        veilleuse:
          time > view.duration && handoff.mode !== "direct"
            ? veilleuseAt((time - view.duration) * 1000, handoff.veil)
            : 0,
      });
      this.frame += 1;
      if (fade === null) {
        this.drawTransitionIfNeeded(renderTime, plan);
      } else if (fade.active) {
        this.composeCrossfade();
      }
      this.applyBlackout();
      this.markFirstFrame();
    } catch (error) {
      this.debug("erreur", "rendu synchronisé interrompu", error instanceof Error ? error.message : String(error));
      console.error("Rendu synchronisé interrompu", error);
    } finally {
      this.recordFrameCost(performance.now() - startedAt);
    }
  };

  Target.prototype.resyncSynced = async function (this: App, duration: number): Promise<void> {
    if (!this.syncedMode || this.syncedView === null) return;
    // Même horloge que le serveur (epoch) : la comparaison avec la position du
    // lecteur n'a de sens qu'à cette condition.
    const nowMs = Date.now();
    try {
      // On interroge le lecteur sur le morceau du show, pas sur le morceau en
      // cours de résolution : c'est le seul écart qui dit si le spectacle doit
      // s'arrêter.
      const showTitle = this.syncedTitle;
      const state = await fetchPlaybackPosition(showTitle, "", duration);
      // Réponse périmée : le show a changé ou s'est arrêté pendant l'attente.
      if (!this.syncedMode || this.syncedTitle !== showTitle) return;
      this.debugSync.resyncAt = nowMs;
      this.debugSync.source = state.source;
      this.debugSync.playerTitle = state.title;
      this.debugSync.expectedTitle = showTitle;
      this.debugSync.latencyMs = this.syncedLatencyMs;

      if (this.abandonSyncedShowForTrackChange(state.title)) return;

      if (state.status === "stopped") {
        // Pendant l'attente d'une piste en cache, l'arrêt bref entre deux
        // morceaux ne doit pas rendre l'écran au direct : la piste suivante
        // arrive et enchaînera directement.
        if (this.gapHold !== null && !trackGapExpired(this.gapHold, Date.now())) {
          this.debug("sync", "lecteur arrêté · attente de la piste suivante");
          return;
        }
        // Le lecteur s'est arrêté (fin de morceau ou stop manuel) : on rend
        // l'écran au direct en fondu plutôt que de laisser la dernière image.
        this.debugSync.phase = "LIVE";
        this.debugSync.match = "lecteur arrêté · retour au direct";
        this.debug("sync", "lecteur arrêté · retour au direct en fondu", {
          titre: showTitle,
          positionSec: Number((state.positionMs / 1000).toFixed(2)),
        });
        this.backToDrop({ fade: true, reason: "lecteur arrêté" });
        return;
      }

      const player = {
        source: state.source,
        status: state.status,
        title: state.title,
        artist: state.artist,
        positionMs: state.positionMs,
        capturedAtMs: state.capturedAtMs,
      };
      this.debugLastPlayer = player;
      // La requête de position a pris quelques centaines de millisecondes :
      // l'instant d'`nowMs` est périmé pour comparer les deux positions, et
      // replier un rattrapage avec un horodatage périmé faisait reculer le show
      // de ce qui avait déjà été rattrapé.
      const maintenant = Date.now();
      // Position réelle du lecteur, puis cible du show : le réglage de latence
      // place volontairement le show en avance sur le son (Bluetooth, HDMI…).
      const playerMs = estimatePlayerPositionMs(player, maintenant);
      const targetShowMs = playerMs + this.syncedLatencyMs;
      // Contre le temps réellement dessiné, rattrapage en cours compris : sans
      // ça, une correction en cours serait comptée comme une dérive à corriger,
      // et les deux corrections se combattraient.
      const showMs = this.showTimeMs(maintenant);
      const drift = targetShowMs - showMs;
      // L'écart mesuré avant correction sert à décider, pas à s'afficher : ce qui
      // compte pour l'utilisateur est l'écart résiduel une fois recadré.
      const driftAvantCorrection = drift;
      // Mesure indépendante de la position MPRIS : le son réellement capturé
      // face à l'énergie que le show dessine. Elle ne corrige rien, elle dit si
      // le show colle au son, et de combien il en est écarté.
      const probe = this.syncProbe.estimate();
      this.debugSync.correlation = probe === null ? null : probe.score;
      this.debugSync.audioOffsetMs = probe === null ? null : probe.offsetMs;

      if (state.status === "paused") {
        this.debugSync.phase = "PAUSED";
        this.debugSync.match = "lecture en pause · show figé";
        // On se fige une seule fois, à la position du lecteur (avec la latence,
        // comme le show) : les resyncs suivants ne doivent plus toucher à
        // l'origine, sinon le temps du show reculerait à chaque contrôle.
        if (!this.syncedPaused) {
          this.syncedPaused = true;
          this.syncedStartMs = targetShowMs;
          this.syncedStartedAtEpoch = maintenant;
          this.debug("sync", "lecture en pause · show figé sur place", {
            positionSec: Number((this.syncedStartMs / 1000).toFixed(2)),
            positionLecteurSec: Number((playerMs / 1000).toFixed(2)),
          });
        }
        // L'origine est réécrite : le rattrapage en cours n'a plus lieu d'être.
        this.syncDriftMs = 0;
        return;
      }

      if (state.status !== "playing") {
        this.debugSync.phase = "LOST";
        this.debugSync.match = `lecteur statut=${state.status}`;
        this.debug("sync", `statut de lecture inattendu (${state.status}) · show laissé en l'état`);
        return;
      }

      // Reprise : le temps repart de la position figée sans saut, puis la
      // correction éventuelle (lecteur déplacé pendant la pause) s'applique.
      if (this.syncedPaused) {
        this.syncedPaused = false;
        this.syncedStartMs = showMs;
        this.syncedStartedAtEpoch = maintenant;
      }

      this.debugSync.phase = "SHOW_SYNCED";
      const correction = syncCorrection(drift);
      if (correction === "hard") {
        this.debugSync.match = "écart ≥ 1,5 s · recalage direct";
        this.syncedStartMs = targetShowMs;
        this.syncedStartedAtEpoch = maintenant;
        // Recalage volontaire : le rattrapage en cours est écrasé.
        this.syncDriftMs = 0;
        this.debug("sync", "écart important · recalage direct du show", {
          ecartMs: Math.round(driftAvantCorrection),
          nouvellePositionSec: Number((this.syncedStartMs / 1000).toFixed(2)),
          positionLecteurSec: Number((playerMs / 1000).toFixed(2)),
        });
      } else if (correction === "soft") {
        // Rattrapage progressif : le show se recale à vitesse légèrement
        // différente au lieu de sauter à la nouvelle position. On intègre
        // d'abord la part déjà rattrapée, sinon ce nouveau départ ferait
        // reculer le show.
        this.foldSyncCorrection(maintenant);
        this.syncDriftMs = drift;
        this.syncCorrectionStart = maintenant;
        this.syncCorrectionDur = syncRampDuration(drift);
        this.debugSync.match = "écart > 150 ms · rattrapage progressif";
        this.debug("sync", "dérive détectée · rattrapage progressif", {
          ecart: msText(Math.round(driftAvantCorrection)),
          rattrapage: msText(this.syncCorrectionDur),
          positionLecteur: `${(playerMs / 1000).toFixed(2)} s`,
        });
      } else {
        this.debugSync.match = "synchronisé (≤ 150 ms)";
        dbgThrottled(
          "resync",
          "sync",
          "synchronisé",
          {
            ecart: msText(Math.round(drift)),
            lecteur: `${(playerMs / 1000).toFixed(2)} s`,
            show: `${((this.syncedStartMs + (Date.now() - this.syncedStartedAtEpoch)) / 1000).toFixed(2)} s`,
            latence: msText(this.syncedLatencyMs),
          },
          5000,
        );
      }

      // Affichage de l'état APRÈS correction : l'écart résiduel est la seule
      // valeur qui décrit ce que voit l'utilisateur.
      const affichage = Date.now();
      const lecteurAffiche = estimatePlayerPositionMs(player, affichage);
      const showAffiche = this.showTimeMs(affichage);
      this.debugSync.playerMs = lecteurAffiche;
      this.debugSync.showMs = showAffiche;
      this.debugSync.driftMs = lecteurAffiche + this.syncedLatencyMs - showAffiche;
    } catch (error) {
      this.debugSync.phase = "LOST";
      this.debugSync.match = "position de lecture injoignable";
      this.debug("erreur", "position de lecture injoignable pendant la resynchronisation", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  Target.prototype.calibrateLatency = function (this: App): void {
    if (!this.syncedMode || this.syncedView === null) return;
    const time = (this.syncedStartMs + (Date.now() - this.syncedStartedAtEpoch)) / 1000;
    const beats = this.syncedView.beats;
    let nearestMs = Math.round(time * 1000);
    let diffMs = Number.POSITIVE_INFINITY;
    for (const beat of beats) {
      const d = Math.abs(beat * 1000 - Math.round(time * 1000));
      if (d < diffMs) {
        diffMs = d;
        nearestMs = Math.round(beat * 1000);
      }
    }
    this.syncedLatencyMs = Math.max(-500, Math.min(1000, nearestMs - Math.round(time * 1000)));
    const input = document.getElementById("latency-offset") as HTMLInputElement | null;
    if (input !== null) input.value = String(this.syncedLatencyMs);
    localStorage.setItem("night-light-latency", String(this.syncedLatencyMs));
  };
}
