/**
 * Boucle de rendu du show local, qualité adaptative, nappes de fumée,
 * transitions et HUD. Méthodes greffées sur `App` (voir le commentaire
 * d'en-tête de `app.ts`).
 */

import { cancelStageFrame, requestStageFrame } from "./frameScheduler";
import type { App } from "./app";
import type { HazeLayer, HazeTarget } from "../core/families";
import { drawTransition, renderFrame, sceneHue, variationStrength } from "../core/render";
import { cueAt } from "../core/score";
import { clamp, formatTime, quantizeQuality } from "../core/series";
import { FAMILY_LABELS, MOOD_LABELS, SCENE_REASON_LABELS, sceneAt, type ShowPlan } from "../core/show";
import { renderIntervalMs, shouldRenderFrame } from "../core/frameGate";
import { el } from "./ui";
import { windowFocused } from "./windowFocus";

/**
 * Nombre d'images pendant lesquelles un palier de qualité doit être demandé
 * avant d'être adopté. Sans ce délai, un fps qui oscille autour d'une frontière
 * fait basculer le rendu d'un palier à l'autre en permanence.
 */
const QUALITY_HOLD_FRAMES = 24;
const SECTION_LABELS: Record<string, string> = {
  calme: "Passage calme",
  montee: "Montée",
  intense: "Impact",
  descente: "Descente",
  silence: "Silence",
};
/** Rôle structurel d'une section, quand il est plus parlant que l'énergie. */
const SECTION_KIND_LABELS: Record<string, string> = {
  intro: "Intro",
  couplet: "Couplet",
  refrain: "Refrain",
  pont: "Pont",
  outro: "Outro",
  exposition: "Exposition",
  developpement: "Développement",
  climax: "Climax",
  resolution: "Résolution",
  section: "Passage",
};

/** Prépare une nappe de fumée à partir de ses deux surfaces de travail. */
function preparerNappe(canvases: readonly [HTMLCanvasElement, HTMLCanvasElement]): HazeLayer | undefined {
  const ctx = canvases[0].getContext("2d");
  const blurPass = canvases[1].getContext("2d");
  if (ctx === null || blurPass === null) return undefined;
  return { ctx, blurPass, scale: 1, used: false };
}

/**
 * Donne à une nappe sa résolution, sans la recréer si elle est déjà bonne.
 *
 * Redimensionner une toile efface tout et réalloue : on ne le fait donc que
 * lorsque la fenêtre ou le palier de qualité change.
 */
function dimensionnerNappe(nappe: HazeLayer, scale: number, width: number, height: number): void {
  nappe.scale = scale;
  const largeur = Math.max(1, Math.round(width * scale));
  const hauteur = Math.max(1, Math.round(height * scale));
  if (nappe.ctx.canvas.width === largeur && nappe.ctx.canvas.height === hauteur) return;
  nappe.ctx.canvas.width = largeur;
  nappe.ctx.canvas.height = hauteur;
  nappe.blurPass.canvas.width = largeur;
  nappe.blurPass.canvas.height = hauteur;
}

declare module "./app" {
  interface App {
    hazeFor(quality: number, width: number, height: number): HazeTarget | undefined;
    startLoop(): void;
    updateQuality(): void;
    stopLoop(): void;
    tick(): void;
    beginTransition(durationMs?: number): void;
    drawTransitionIfNeeded(time: number, plan: ShowPlan): void;
    renderAt(time: number): void;
    updateHud(): void;
    syncTrackLabels(): void;
    /** Couvre la toile de noir quand le blackout est actif, après composition. */
    applyBlackout(): void;
  }
}

export function installLoop(Target: { prototype: App }): void {
  /**
   * Nappes de fumée, créées une fois et conservées.
   *
   * Elles sont en basse résolution — c'est tout leur intérêt — et leurs
   * dimensions suivent donc le palier de qualité et la taille de la fenêtre.
   * Elles ne sont redimensionnées que lorsque l'un des deux change.
   */
  Target.prototype.hazeFor = function (this: App, quality: number, width: number, height: number): HazeTarget | undefined {
    if (this.haze === undefined) {
      const fine = preparerNappe(this.hazeCanvases.fine);
      const large = preparerNappe(this.hazeCanvases.large);
      if (fine === undefined || large === undefined) return undefined;
      this.haze = { fine, large };
    }
    // La nappe fine garde plus de résolution : un trait de sept pixels au
    // dixième de sa taille n'existe plus. La nappe large, elle, ne porte que la
    // diffusion des gros faisceaux : une résolution plus basse y est invisible
    // (elle est floutée plus loin) et divise le coût de remplissage.
    dimensionnerNappe(this.haze.fine, quality >= 0.6 ? 0.5 : 0.4, width, height);
    dimensionnerNappe(this.haze.large, quality >= 0.9 ? 0.42 : quality >= 0.6 ? 0.36 : 0.3, width, height);
    return this.haze;
  };

  Target.prototype.applyBlackout = function (this: App): void {
    if (!this.settings.blackout) return;
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
  };

  Target.prototype.startLoop = function (this: App): void {    if (this.rafId !== 0) return;
    this.lastTs = 0;
    const loop = (timestamp: number) => {
      this.rafId = requestStageFrame(loop);
      if (this.lastTs === 0) {
        this.lastTs = timestamp;
        return;
      }
      const delta = timestamp - this.lastTs;
      this.lastTs = timestamp;
      // Pendant un fondu, deux spectacles sont rendus par image : le fps mesuré
      // s'effondre pour une raison passagère. Le laisser piloter la qualité
      // faisait perdre un palier au show qui venait d'entrer — et il restait
      // plus sombre après la transition, alors que la charge, elle, était
      // retombée.
      if (delta > 0 && this.crossfade === null) {
        const instant = 1000 / delta;
        this.fps += (instant - this.fps) * 0.06;
        this.updateQuality();
      }
      // Le fps se mesure sur les rafraîchissements, pas sur les images peintes :
      // le bridage hors focus ne doit pas faire croire à une machine à la peine
      // et coûter un palier de qualité. Tout show en cours de lecture garde
      // toute sa cadence, qu'il soit calé sur un lecteur externe ou sur l'audio
      // locale : la projection reste sur le mur même sans focus. Les autres cas
      // passent à une image sur deux.
      const showEnCours = this.syncedMode || (this.view !== null && !this.audio.paused);
      const interval = showEnCours ? 0 : renderIntervalMs(windowFocused());
      if (!shouldRenderFrame(timestamp, this.lastRenderAt, interval)) return;
      this.lastRenderAt = timestamp;
      this.tick();
    };
    this.rafId = requestStageFrame(loop);
  };

  /**
   * Qualité réduite à des paliers, avec hystérésis.
   *
   * Le fps varie en continu ; en le passant tel quel au rendu, chaque
   * variation changeait le nombre d'éléments dessinés de 1 à 3 unités. Les
   * familles calculant leurs positions par `i / n`, tout se décalait d'un coup :
   * le spectacle « sautait » d'une image à l'autre, sur tous les types de scène.
   * Un palier n'est adopté que s'il est demandé sans interruption pendant
   * `QUALITY_HOLD_FRAMES`, ce qui supprime les bascules intempestives.
   */
  Target.prototype.updateQuality = function (this: App): void {
    const wanted = quantizeQuality(this.fps / 52);
    if (wanted === this.quality) {
      this.qualityHold = 0;
      return;
    }
    // Urgence : sous trente images par seconde, on descend tout de suite. Le
    // délai de garde évite d'osciller entre deux paliers au repos, mais à cinq
    // images par seconde il représenterait huit secondes de saccade.
    if (wanted < this.quality && this.fps < 30) {
      this.quality = wanted;
      this.qualityHold = 0;
      this.resize();
      return;
    }
    this.qualityHold += 1;
    if (this.qualityHold < QUALITY_HOLD_FRAMES) return;
    this.quality = wanted;
    this.qualityHold = 0;
    // La résolution suit désormais chaque palier (pas seulement le passage sous
    // 0,5) : c'est ce couplage qui évite de rendre en pleine résolution alors
    // que la machine vient de descendre d'un cran.
    this.resize();
  };

  Target.prototype.stopLoop = function (this: App): void {
    if (this.rafId !== 0) cancelStageFrame(this.rafId);
    this.rafId = 0;
  };

  Target.prototype.tick = function (this: App): void {
    const view = this.view;
    const plan = this.plan;
    if (view === null || plan === null) return;
    this.renderAt(this.audio.currentTime);
    this.updateHud();
  };

  /**
   * Déclenche une ouverture depuis le noir. Utilisée à chaque changement de
   * nature du spectacle : entrée dans le show programmé, retour au direct,
   * lancement du show local.
   */
  Target.prototype.beginTransition = function (this: App, durationMs = 1500): void {
    this.transitionStart = performance.now();
    this.transitionDuration = Math.max(200, durationMs);
  };

  /**
   * Ouvre l'image : voile noir qui se lève, avec un front lumineux qui balaie.
   * Appelée après chaque rendu, pendant la transition uniquement.
   */
  Target.prototype.drawTransitionIfNeeded = function (this: App, time: number, plan: ShowPlan): void {
    if (this.transitionStart === 0) return;
    const progress = (performance.now() - this.transitionStart) / this.transitionDuration;
    if (progress >= 1) {
      this.transitionStart = 0;
      return;
    }
    const scene = sceneAt(plan, Math.max(0, time));
    drawTransition(this.ctx, this.canvas.clientWidth, this.canvas.clientHeight, progress, scene.palette.hue);
  };

  Target.prototype.renderAt = function (this: App, time: number): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (this.renderEffectOverride(this.quality, width, height, this.hazeFor(this.quality, width, height))) {
      this.frame += 1;
      return;
    }
    const view = this.view;
    if (view === null) return;
    const clamped = clamp(time, 0, view.duration);
    this.applyPendingPlanIfDue(clamped);
    const plan = this.plan;
    if (plan === null) return;
    const target = this.fadeTarget("show");
    try {
      // Bascule standard ↔ rave : l'ancien plan continue de vivre dans la couche
      // sortante pendant que le nouveau se rend dans la couche entrante.
      const fade = this.crossfade;
      if (fade !== null && fade.active && fade.fromPlan !== null && fade.from === "live") {
        fade.fromCtx.setTransform(1, 0, 0, 1, 0, 0);
        renderFrame({
          ctx: fade.fromCtx,
          width: this.canvas.clientWidth,
          height: this.canvas.clientHeight,
          dpr: this.canvas.width / Math.max(1, this.canvas.clientWidth),
          time: clamped,
          view,
          plan: fade.fromPlan,
          settings: this.settings,
          reducedMotion: this.reducedMotion,
          quality: this.quality,
          frame: this.frame,
          haze: this.hazeFor(this.quality, this.canvas.clientWidth, this.canvas.clientHeight),
        });
      }
      target.setTransform(1, 0, 0, 1, 0, 0);
      renderFrame({
        ctx: target,
        width: this.canvas.clientWidth,
        height: this.canvas.clientHeight,
        dpr: this.canvas.width / Math.max(1, this.canvas.clientWidth),
        time: clamped,
        view,
        plan,
        settings: this.settings,
        reducedMotion: this.reducedMotion,
        quality: this.quality,
        frame: this.frame,
        haze: this.hazeFor(this.quality, this.canvas.clientWidth, this.canvas.clientHeight),
      });
      this.frame += 1;
      this.drawTransitionIfNeeded(clamped, plan);
      this.composeCrossfade();
      this.applyBlackout();
      this.markFirstFrame();
    } catch (error) {
      // Le rendu a échoué : on descend d'un palier. La valeur reste quantifiée,
      // sinon le nombre d'éléments recommencerait à varier à chaque image.
      this.quality = quantizeQuality(this.quality * 0.7);
      console.error("Rendu interrompu", error);
    }
  };

  Target.prototype.updateHud = function (this: App): void {
    const now = performance.now();
    if (now - this.lastHudUpdate < 90) return;
    this.lastHudUpdate = now;
    const view = this.view;
    if (view === null) return;
    const t = this.audio.currentTime;
    if (!this.seeking) {
      const ratio = view.duration > 0 ? clamp(t / view.duration, 0, 1) : 0;
      el<HTMLInputElement>("seek").value = String(Math.round(ratio * 1000));
    }
    el<HTMLElement>("time-current").textContent = formatTime(t);
    const section = view.sectionAt(t);
    const scene = sceneAt(this.plan ?? this.buildPlan(view.analysis, undefined, this.pendingAnalysisKey), t);
    // Le rôle structurel (Couplet, Refrain…) est plus parlant que l'énergie
    // quand il est connu ; sinon on retombe sur l'étiquette d'énergie.
    const kind = section.kind !== undefined && section.kind !== "section" ? section.kind : undefined;
    const label =
      kind !== undefined
        ? SECTION_KIND_LABELS[kind] ?? kind
        : SECTION_LABELS[section.label] ?? section.label;
    // La teinte affichée est celle réellement dessinée (même fonction, mêmes
    // entrées) : avant, le HUD recalculait sa propre dérive et annonçait une
    // couleur qui n'était pas à l'écran.
    const drop = view.buildIntensity(t);
    const scoreCue = this.plan?.score !== undefined ? cueAt(this.plan.score, t) : undefined;
    const variation = this.effectiveReduced()
      ? 0
      : variationStrength(scene, t, scoreCue !== undefined ? scoreCue.variation : undefined);
    const hue = sceneHue(scene, t, drop, variation, this.effectiveReduced());
    const moment = drop > 0.5 ? "impact" : variation > 0.4 ? "variation" : MOOD_LABELS[scene.mood];
    el<HTMLElement>("section-label").textContent =
      `${label} · ${SCENE_REASON_LABELS[scene.reason]} · ${moment} · ` +
      `${FAMILY_LABELS[scene.family]} · ${Math.round(hue)}°`;
    el<HTMLElement>("hud-stats").textContent =
      `${view.tempo.toFixed(1)} BPM · énergie ${(view.energyAt(t) * 100).toFixed(0)} % · ` +
      `basses ${(view.bassAt(t) * 100).toFixed(0)} % · aigus ${(view.highAt(t) * 100).toFixed(0)} % · ` +
      `${this.fps.toFixed(0)} fps`;
  };

  Target.prototype.syncTrackLabels = function (this: App): void {
    const view = this.view;
    if (view === null) return;
    const duration = this.audio.duration || view.duration;
    el<HTMLElement>("time-total").textContent = formatTime(duration);
  };
}
