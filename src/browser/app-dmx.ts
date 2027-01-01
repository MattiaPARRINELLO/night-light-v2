/**
 * Branchement du DMX dans la boucle de rendu (issue #149).
 *
 * `AppDmx` écoute les images du spectacle, en déduit un univers et l'envoie au
 * serveur. Il ne dessine rien : le canvas reste la seule source de vérité, et
 * l'application fonctionne à l'identique quand aucun appareil n'est branché.
 */

import type { FrameState } from "../core/families/types";
import { DEFAULT_SETTINGS, type RenderSettings } from "../types";
import { direct } from "../core/dmx/director";
import {
  axisMotorBounds,
  dmxToDegrees,
  dmxToDegrees16,
  motorDegreesToDmx,
  motorDegreesToDmx16,
  smoothMotorAxis,
} from "../core/dmx/aim";
import { loadPatch, PATCH_STORAGE_KEY, UNIVERSE_SIZE } from "../core/dmx/patch";
import { isHouseLightPresetId, overlayHouseLight } from "../core/dmx/houseLight";
import { rigProfile } from "../core/dmx/rig";
import { strobeFor } from "../core/dmx/strobe";
import {
  loadActivePreset,
  loadPresets,
  overlayPreset,
  saveActivePreset,
  type ActivePreset,
  type Preset,
} from "../core/dmx/presets";
import { applyResetPulse, resetCooldownAllows, RESET_PULSE_MS } from "../core/dmx/reset";
import { TUNING } from "../core/dmx/tuning";
import { DmxTransport } from "../core/dmx/transport";
import type { ChannelSlot, Fixture, Patch, TransportConfig } from "../core/dmx/types";

/** Au-delà, un à-coup du navigateur ne doit pas faire sauter les faisceaux. */
const MAX_STEP_SEC = 0.1;
/** Fondu d'entrée d'un effet manuel, en secondes. */
const PRESET_FADE_IN_SEC = 0.25;
/** Fondu de sortie d'un effet manuel, en secondes. */
const PRESET_FADE_OUT_SEC = 0.4;

/** Axes mécaniques à lisser : le moteur a une inertie, pas le calcul. */
type MoveAxis = "pan" | "tilt";

const SMOOTHED_AXES: readonly MoveAxis[] = ["pan", "tilt"];

/**
 * Canaux de lumière à lisser : le niveau et la couleur.
 *
 * Le strobe a son propre canal et le mouvement son propre lissage : un fondu
 * sur le strobe logiciel le transformerait en vacillement.
 */
const SMOOTHED_LEVELS: ReadonlySet<ChannelSlot["fn"]> = new Set([
  "dimmer",
  "rouge",
  "vert",
  "bleu",
  "blanc",
]);

/** Univers noir, partagé : un patch vide doit éteindre la salle, pas la figer. */
const BLACKOUT_FRAME = new Uint8Array(UNIVERSE_SIZE);

/** Pont minimal vers le rendu : la seule chose dont `AppDmx` a besoin. */
export interface AppDmxRender {
  setFrameObserver(observer: ((frame: FrameState) => void) | null): void;
}

/**
 * Sortie DMX minimale.
 *
 * `DmxTransport` la remplit, mais une interface structurelle permet de tester
 * `AppDmx` sans WebSocket ni navigateur.
 */
export interface DmxSink {
  connect(config: TransportConfig): void;
  send(frame: Uint8Array): void;
  close(): void;
}

export interface AppDmxOptions {
  /** Réglages courants du show, relus à chaque image. */
  settings?: () => RenderSettings;
  /** Horloge injectable, pour les tests. */
  now?: () => number;
  /** Transport injectable, pour les tests. */
  transport?: DmxSink;
  /** Chargement du patch injectable, pour les tests. */
  loadPatch?: () => Patch;
  /** Liste des presets injectable, pour les tests. */
  loadPresets?: () => Preset[];
  /** Preset actif injectable, pour les tests. */
  loadActivePreset?: () => ActivePreset | null;
  /** Libération injectable, pour les tests. */
  releaseActivePreset?: () => void;
  /** Teinte mesurée sur le canvas de projection, ou `null` si illisible. */
  screenHue?: () => number | null;
}

export class AppDmx {
  private readonly render: AppDmxRender;
  private readonly readSettings: () => RenderSettings;
  private readonly now: () => number;
  private readonly transport: DmxSink;
  private readonly load: () => Patch;
  private readonly loadPresetList: () => Preset[];
  private readonly readActivePreset: () => ActivePreset | null;
  private readonly releasePreset: () => void;
  private readonly screenHue: () => number | null;
  private patch: Patch | null = null;
  private lastComputeAt = -Infinity;
  /** Dernier angle lissé de chaque axe, par appareil. */
  private readonly smoothed = new Map<string, number>();
  /** Dernière cible de chaque axe, pour calculer l'avance de latence. */
  private readonly lastTarget = new Map<string, number>();
  /** Dernier niveau écrit par adresse, pour le lissage de lumière. */
  private readonly levels = new Map<number, number>();
  /** Dernière teinte mesurée sur le mur, lissée, en degrés. */
  private smoothedScreenHue: number | null = null;
  /** Teinte fiable retenue pour la salle, en degrés. */
  private screenHueTarget: number | null = null;
  /** Teinte candidate en attente de stabilité, et sa durée confirmée. */
  private screenHueCandidate: number | null = null;
  private screenHueCandidateSec = 0;
  /** Temps écoulé depuis la dernière mesure valide du mur, en secondes. */
  private screenHueMissingSec = 0;
  /** Dernier numéro de déclenchement vu, pour ne pas reconstruire la couche. */
  private activeSerial = -1;
  private activePreset: Preset | null = null;
  /** Instant de rendu du déclenchement, pour compter le délai de libération. */
  private triggeredAt = 0;
  /** Instant de début du fondu de sortie, ou `null` tant que l'effet tient. */
  private releaseStartedAt: number | null = null;
  /** Instant du pulse de reset matériel entre deux morceaux, ou `null`. */
  private resetStartedAt: number | null = null;
  /** Instant du dernier reset matériel déclenché, pour le délai de 30 minutes. */
  private lastResetAt: number | null = null;
  /** Mode live de l'image précédente, pour repérer un retour entre morceaux. */
  private previousLive: boolean | null = null;
  /** Vrai dès qu'un show calé a été vu : le prochain retour au live marque la coupure. */
  private sawSyncedShow = false;
  private readonly onStorage = (event: StorageEvent): void => {
    if (event.key !== PATCH_STORAGE_KEY && event.key !== null) return;
    this.patch = null;
    this.smoothed.clear();
    this.lastTarget.clear();
    this.clearScreenHue();
    const patch = this.load();
    this.patch = patch;
    this.transport.connect(patch.transport);
  };

  constructor(render: AppDmxRender, options: AppDmxOptions = {}) {
    this.render = render;
    this.readSettings = options.settings ?? (() => DEFAULT_SETTINGS);
    this.now = options.now ?? (() => performance.now());
    this.transport = options.transport ?? new DmxTransport();
    this.load = options.loadPatch ?? loadPatch;
    this.loadPresetList = options.loadPresets ?? loadPresets;
    this.readActivePreset = options.loadActivePreset ?? loadActivePreset;
    this.releasePreset = options.releaseActivePreset ?? (() => saveActivePreset(null));
    this.screenHue = options.screenHue ?? (() => null);
  }

  /** Charge le patch, ouvre le transport et branche l'observateur d'image. */
  start(): void {
    this.patch = this.load();
    if (typeof window !== "undefined") {
      window.addEventListener("storage", this.onStorage);
    }
    this.transport.connect(this.patch.transport);
    this.render.setFrameObserver((frame) => this.onFrame(frame));
  }

  /** Débranche l'observateur et coupe la sortie (blackout). */
  stop(): void {
    this.render.setFrameObserver(null);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", this.onStorage);
    }
    this.transport.close();
    this.smoothed.clear();
    this.lastTarget.clear();
    this.levels.clear();
    this.clearScreenHue();
    this.lastResetAt = null;
    this.lastComputeAt = -Infinity;
    this.activeSerial = -1;
    this.activePreset = null;
    this.releaseStartedAt = null;
    this.resetStartedAt = null;
    this.previousLive = null;
    this.sawSyncedShow = false;
  }

  private onFrame(frame: FrameState): void {
    try {
      // Patch absent en mémoire : premier démarrage ou changement signalé par
      // un autre onglet. Le rendu, lui, n'attend jamais ce chargement.
      if (this.patch === null) {
        this.patch = this.load();
      }
      const patch = this.patch;
      if (patch.fixtures.length === 0) {
        // Patch vide : la salle doit s'éteindre. Sans trame, le serveur
        // maintiendrait l'ancien univers, donc les derniers projecteurs
        // resteraient allumés après la suppression du dernier appareil.
        this.transport.send(BLACKOUT_FRAME);
        return;
      }

      // Le directeur suit chaque image réellement rendue : on ne saute plus
      // une image sur une grille fixe de 25 ms, qui décalait les états du
      // strobe quand le navigateur rendait à 20 ou 30 Hz. Le transport garde
      // son propre plafond de 40 trames par seconde. Le pas de lissage est le
      // temps réel écoulé entre deux calculs, borné pour absorber un à-coup.
      const now = this.now();
      const elapsed = Math.max(0, now - this.lastComputeAt);
      const dt = Math.min(MAX_STEP_SEC, elapsed / 1000);
      this.lastComputeAt = now;

      const settings = this.readSettings();
      // Le directeur produit la salle vivante, puis l'effet manuel s'y
      // superpose : un pad n'éteint plus les appareils qu'il ne vise pas.
      const base = direct({
        frame,
        settings,
        patch,
        screenHue: this.smoothScreenHue(this.screenHue(), dt),
      });
      const livePreset = this.readActivePreset();
      const houseLight = livePreset !== null && isHouseLightPresetId(livePreset.id);
      const univers = this.applyPresetLayer(base, now, patch, settings.blackout);
      if (houseLight) {
        // Interrupteur de lumière : les têtes doivent être à leur place tout de
        // suite, sans traîner à travers la salle.
        this.smoothed.clear();
        this.lastTarget.clear();
      } else {
        this.smoothMovement(univers, patch, dt);
      }
      // Le strobe découpe le niveau à la cadence du transport : le lisser le
      // transformerait en vacillement. Il garde donc ses valeurs telles quelles,
      // comme le blackout et un effet manuel, qui doivent répondre au doigt.
      const strobe = strobeFor(frame, settings, rigProfile(patch).mode);
      const passThrough = settings.blackout || this.activePreset !== null || houseLight;
      this.smoothLevels(univers, patch, dt, passThrough, strobe.active);
      this.updateResetWindow(frame, now);
      if (this.resetStartedAt !== null) {
        if (now - this.resetStartedAt >= RESET_PULSE_MS) {
          this.resetStartedAt = null;
        } else {
          applyResetPulse(univers, patch);
        }
      }
      this.transport.send(univers);
    } catch {
      // Un patch incohérent ou une mesure aberrante ne doit jamais interrompre
      // le spectacle : le DMX est optionnel, le rendu ne l'est pas.
    }
  }

  /**
   * Ouvre un pulse de reset quand le show calé bascule vers le live entre deux
   * morceaux. Un enchaînement direct de piste en cache reste en mode calé et ne
   * déclenche donc pas de reset au milieu du morceau suivant.
   */
  private updateResetWindow(frame: FrameState, now: number): void {
    const live = frame.live === true;
    if (!live) {
      this.sawSyncedShow = true;
      this.previousLive = false;
      return;
    }
    if (
      this.previousLive === false &&
      this.sawSyncedShow &&
      resetCooldownAllows(this.lastResetAt, now)
    ) {
      this.sawSyncedShow = false;
      this.resetStartedAt = now;
      this.lastResetAt = now;
    }
    this.previousLive = true;
  }

  /**
   * Superpose l'effet manuel actif à l'univers du directeur.
   *
   * L'état de fondu vit ici, dans la couche navigateur : le cœur reste une
   * fonction pure du temps musical et du preset. Le blackout garde la priorité,
   * mais la machine à états continue d'avancer pour ne pas rallumer un effet
   * périmé en sortant du noir.
   */
  private applyPresetLayer(
    base: Uint8Array,
    now: number,
    patch: Patch,
    blackout: boolean,
  ): Uint8Array {
    const active = this.readActivePreset();

    // Recharger la liste au déclenchement, et pas à chaque image : un effet
    // créé pendant que le show tourne est tout de suite disponible, sans
    // relire le stockage quarante fois par seconde.
    if (active !== null && active.serial !== this.activeSerial) {
      this.activeSerial = active.serial;
      this.triggeredAt = now;
      this.releaseStartedAt = null;
      this.activePreset = isHouseLightPresetId(active.id)
        ? null
        : this.loadPresetList().find((entry) => entry.id === active.id) ?? null;
    }

    // L'éclairage salle est intégré et universel : pas de fondu, pas de preset
    // stocké à retrouver, la salle est éclairée dès la première image.
    if (active !== null && isHouseLightPresetId(active.id)) {
      return blackout ? base : overlayHouseLight(base, patch);
    }

    if (this.activePreset === null) return base;

    // Libération depuis une autre fenêtre (pad relâché en maintien) : on garde
    // le preset le temps du fondu de sortie au lieu de couper net.
    if (active === null && this.releaseStartedAt === null) {
      this.releaseStartedAt = now;
    }

    if (
      this.releaseStartedAt === null &&
      !this.activePreset.hold &&
      now - this.triggeredAt >= TUNING.manualReleaseSec * 1000
    ) {
      this.releaseStartedAt = now;
      // Effacer le déclenchement évite qu'un rechargement de page relance un
      // effet déjà terminé.
      this.releasePreset();
    }

    let amount = clamp01((now - this.triggeredAt) / (PRESET_FADE_IN_SEC * 1000));
    if (this.releaseStartedAt !== null) {
      const remaining = 1 - (now - this.releaseStartedAt) / (PRESET_FADE_OUT_SEC * 1000);
      amount = Math.min(amount, clamp01(remaining));
    }

    if (amount <= 0) {
      // Zéro au tout début est normal : le fondu d'entrée n'a pas commencé.
      // On ne libère l'état qu'une fois le fondu de sortie arrivé à zéro.
      if (this.releaseStartedAt !== null) this.clearPresetLayer();
      return base;
    }
    // Sécurité de salle : un effet ne doit jamais rallumer un blackout.
    if (blackout) return base;

    return overlayPreset(base, this.activePreset, patch, { amount });
  }

  private clearPresetLayer(): void {
    this.activeSerial = -1;
    this.activePreset = null;
    this.releaseStartedAt = null;
  }

  /**
   * Lisse la teinte mesurée sur le mur avant de la donner au directeur.
   *
   * Un mur qui affiche deux couleurs dominantes fait basculer la mesure d'un
   * bord à l'autre à chaque image. Le filtre des canaux (60 ms) est trop court
   * pour absorber ce saut : on lisse donc la teinte elle-même, sur le cercle.
   * Les frappes blanches et le strobe ne passent pas par cette mesure, ils ne
   * sont pas retardés.
   *
   * Une mesure absente ou aberrante laisse la main à la palette de la scène,
   * mais la dernière teinte valide est gardée un court instant : un éclair
   * blanc ne doit pas faire sauter la salle sur la palette puis revenir.
   * La première mesure valide est adoptée telle quelle, pour ne pas partir
   * d'une teinte arbitraire au démarrage.
   *
   * Une cible qui saute d'une image à l'autre n'est adoptée qu'après être
   * restée stable : une alternance rouge/vert ne fait plus traverser les
   * teintes intermédiaires. Le glissement est en plus plafonné en vitesse,
   * même quand le strobe court-circuite le lissage des canaux.
   */
  private smoothScreenHue(raw: number | null, dt: number): number | null {
    const target = this.trustScreenHue(raw, dt);
    if (target === null) return null;

    const previous = this.smoothedScreenHue;
    if (previous === null) {
      this.smoothedScreenHue = target;
      return target;
    }

    const delta = shortestHueDelta(previous, target);
    const ratio = 1 - Math.exp(-dt / Math.max(TUNING.screenHueSmoothTauSec, 0.001));
    const maxStep = TUNING.screenHueMaxSpeedDegPerSec * dt;
    const step = Math.min(maxStep, Math.max(-maxStep, delta * ratio));
    const next = wrapHue(previous + step);
    this.smoothedScreenHue = next;
    return next;
  }

  /** Filtre la mesure brute : stabilité exigée, maintien bref quand elle manque. */
  private trustScreenHue(raw: number | null, dt: number): number | null {
    if (raw === null || !Number.isFinite(raw)) {
      this.screenHueCandidate = null;
      this.screenHueCandidateSec = 0;
      this.screenHueMissingSec += dt;
      if (this.screenHueTarget === null) return null;
      if (this.screenHueMissingSec <= TUNING.screenHueHoldSec) return this.screenHueTarget;
      this.clearScreenHue();
      return null;
    }

    const hue = wrapHue(raw);
    this.screenHueMissingSec = 0;
    if (this.screenHueTarget === null) {
      this.adoptScreenHue(hue);
      return hue;
    }

    const tolerance = TUNING.screenHueStableToleranceDeg;
    const candidate = this.screenHueCandidate;
    if (candidate === null || hueGap(hue, candidate) > tolerance) {
      this.screenHueCandidate = hue;
      this.screenHueCandidateSec = 0;
      return this.screenHueTarget;
    }

    this.screenHueCandidateSec += dt;
    if (this.screenHueCandidateSec >= TUNING.screenHueStableSec) {
      this.screenHueTarget = hue;
      this.screenHueCandidateSec = 0;
    }
    return this.screenHueTarget;
  }

  /** Retient une nouvelle teinte fiable comme cible et repart de sa valeur. */
  private adoptScreenHue(hue: number): void {
    this.screenHueTarget = hue;
    this.screenHueCandidate = hue;
    this.screenHueCandidateSec = 0;
  }

  private clearScreenHue(): void {
    this.smoothedScreenHue = null;
    this.screenHueTarget = null;
    this.screenHueCandidate = null;
    this.screenHueCandidateSec = 0;
    this.screenHueMissingSec = 0;
  }

  /**
   * Lisse le niveau et la couleur de chaque appareil.
   *
   * Le directeur réécrit chaque canal à chaque image : un changement de scène,
   * de palette ou de figure sautait d'une valeur à l'autre. Un filtre
   * exponentiel à attaque courte et retombée plus longue laisse les flashes
   * claquer tout en adoucissant leur descente et les glissements de teinte.
   *
   * `passThrough` coupe le filtre quand une valeur doit obéir immédiatement :
   * blackout, effet manuel, strobe actif. On recale alors la mémoire sur la
   * valeur réelle, pour qu'un retour au show ne reparte pas de l'ancienne.
   */
  private smoothLevels(
    univers: Uint8Array,
    patch: Patch,
    dt: number,
    passThrough: boolean,
    strobeActive: boolean,
  ): void {
    for (const fixture of patch.fixtures) {
      const hardwareStrobe = fixture.channels.some((channel) => channel.fn === "strobe");
      // Seuls les appareils sans canal strobe matériel utilisent leur couleur ou
      // leur dimmer comme shutter : eux seuls doivent passer sans filtre.
      const blind = passThrough || (strobeActive && !hardwareStrobe);
      for (const channel of fixture.channels) {
        if (!SMOOTHED_LEVELS.has(channel.fn)) continue;
        const index = channel.address - 1;
        const raw = clampByte(univers[index] ?? 0);

        if (blind) {
          this.levels.set(index, raw);
          continue;
        }

        const previous = this.levels.get(index);
        if (previous === undefined) {
          this.levels.set(index, raw);
          continue;
        }

        // Deux pas d'écart ne se voient pas : on recolle à la cible pour que le
        // filtre ne reste pas bloqué à un ou deux crans d'elle.
        if (Math.abs(raw - previous) <= 2) {
          this.levels.set(index, raw);
          univers[index] = raw;
          continue;
        }

        const isColor = channel.fn === "rouge" || channel.fn === "vert" || channel.fn === "bleu" || channel.fn === "blanc";
        const tau =
          strobeActive && isColor
            ? Math.max(TUNING.colorSmoothTauSec, TUNING.strobeColorSmoothTauSec)
            : this.smoothingTau(channel.fn, raw > previous);
        const ratio = 1 - Math.exp(-dt / Math.max(tau, 0.001));
        const next = clampByte(Math.round(previous + (raw - previous) * ratio));
        this.levels.set(index, next);
        univers[index] = next;
      }
    }
  }

  /** Constante de temps d'un canal, selon qu'il monte ou qu'il descend. */
  private smoothingTau(fn: ChannelSlot["fn"], rising: boolean): number {
    // Une montée de couleur est une frappe : elle doit claquer. C'est la
    // retombée qui se pose, et c'est elle qui porte la douceur du changement de
    // teinte. Un flash et un glissement de palette se distinguent ainsi.
    if (rising) return TUNING.levelSmoothAttackSec;
    return fn === "dimmer" ? TUNING.levelSmoothReleaseSec : TUNING.colorSmoothTauSec;
  }

  /**
   * Lisse pan et tilt dans le domaine angulaire.
   *
   * Le directeur écrit déjà des valeurs de canal, mais une valeur DMX ne
   * contient pas le tour : un pan qui passe de 358° à 2° sauterait de 255 à 0.
   * On décode donc l'angle (les deux canaux ensemble sur un axe 16 bits), on le
   * lisse en prenant le delta le plus court, puis on réencode. Le moteur suit un
   * chemin voisin au lieu de traverser la salle.
   *
   * Le lissage retarde le faisceau : on vise la position future, calculée depuis
   * la vitesse angulaire et la constante de temps, pour que le faisceau
   * atterrisse sur le temps au lieu de le suivre.
   */
  private smoothMovement(univers: Uint8Array, patch: Patch, dt: number): void {
    for (const fixture of patch.fixtures) {
      const dark = fixtureIsDark(univers, fixture);
      for (const axis of SMOOTHED_AXES) {
        this.smoothAxis(univers, fixture, axis, dt, dark);
      }
    }
  }

  /** Lissage d'un axe, avec avance de latence et écriture 8 ou 16 bits. */
  private smoothAxis(
    univers: Uint8Array,
    fixture: Fixture,
    axis: MoveAxis,
    dt: number,
    dark = false,
  ): void {
    const coarse = fixture.channels.find((channel) => channel.fn === axis);
    if (coarse === undefined) return;
    const fine = fixture.channels.find(
      (channel) => channel.fn === (axis === "pan" ? "pan-fin" : "tilt-fin"),
    );

    const bounds = axisMotorBounds(fixture.placement.orientation, axis);
    const rangeDeg = bounds.spanDeg;
    const zeroDeg = bounds.minDeg;
    const invert = axis === "pan" ? fixture.placement.invert.pan : fixture.placement.invert.tilt;
    const maxSpeed =
      axis === "pan" ? TUNING.panMaxSpeedDegPerSec : TUNING.tiltMaxSpeedDegPerSec;

    const index = coarse.address - 1;
    let targetDeg =
      fine === undefined
        ? dmxToDegrees(univers[index] ?? 0, zeroDeg, rangeDeg, invert)
        : dmxToDegrees16(
            univers[index] ?? 0,
            univers[fine.address - 1] ?? 0,
            zeroDeg,
            rangeDeg,
            invert,
          );

    const key = `${fixture.id}:${axis}`;
    const previous = this.smoothed.get(key);
    const previousTarget = this.lastTarget.get(key);

    if (previous === undefined) {
      // Première image : on part de la position calculée, sinon le faisceau
      // balaierait la salle depuis une position arbitraire. Le directeur a déjà
      // écrit les deux canaux, rien à corriger.
      this.smoothed.set(key, targetDeg);
      this.lastTarget.set(key, targetDeg);
      return;
    }

    if (dark) {
      // Move-in-black : la tête peut sauter à sa nouvelle position pendant
      // qu'elle est éteinte, sans traverser la salle en pleine lumière.
      this.smoothed.set(key, targetDeg);
      this.lastTarget.set(key, targetDeg);
      return;
    }

    const step = smoothMotorAxis(
      targetDeg,
      { phaseDeg: previous, targetPhaseDeg: previousTarget ?? previous },
      dt,
      TUNING.smoothTauSec,
      maxSpeed,
      zeroDeg,
      rangeDeg,
    );
    this.smoothed.set(key, step.phaseDeg);
    this.lastTarget.set(key, step.targetPhaseDeg);
    const next = step.motorDeg;

    if (fine === undefined) {
      univers[index] = clampByte(motorDegreesToDmx(next, zeroDeg, rangeDeg, invert));
      return;
    }

    // Lisser en degrés puis encoder les deux canaux : lisser le fin séparément
    // le ramènerait vers zéro et casserait le couple. L'encodage moteur ne
    // ramène pas la position dans un tour, donc 540° reste 540°.
    const pair = motorDegreesToDmx16(next, zeroDeg, rangeDeg, invert);
    univers[index] = clampByte(pair.coarse);
    univers[fine.address - 1] = clampByte(pair.fine);
  }
}

/**
 * Vrai si l'appareil n'émet aucune lumière dans l'univers courant.
 *
 * Un appareil à dimmer est sombre quand son dimmer est éteint ; un appareil
 * sans dimmer l'est quand toutes ses composantes couleur sont éteintes.
 */
export function fixtureIsDark(univers: Uint8Array, fixture: Fixture): boolean {
  const threshold = TUNING.moveInBlackThreshold;
  const dimmer = fixture.channels.find((channel) => channel.fn === "dimmer");
  if (dimmer !== undefined) {
    return (univers[dimmer.address - 1] ?? 0) <= threshold;
  }
  const colorFns = ["rouge", "vert", "bleu", "blanc"] as const;
  let hasColor = false;
  for (const fn of colorFns) {
    const channel = fixture.channels.find((candidate) => candidate.fn === fn);
    if (channel === undefined) continue;
    hasColor = true;
    if ((univers[channel.address - 1] ?? 0) > threshold) return false;
  }
  return hasColor;
}

function clampByte(value: number): number {
  return Math.min(255, Math.max(0, value));
}

/** Ramène une teinte dans [0, 360). */
function wrapHue(hue: number): number {
  return ((hue % 360) + 360) % 360;
}

/** Écart le plus court entre deux teintes, de -180 à 180 degrés. */
function shortestHueDelta(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

/** Écart absolu entre deux teintes, de 0 à 180 degrés. */
function hueGap(a: number, b: number): number {
  return Math.abs(shortestHueDelta(a, b));
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
