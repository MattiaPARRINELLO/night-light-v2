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
  degreesToDmx,
  dmxToDegrees,
  limitAngleStep,
  smoothAngle,
} from "../core/dmx/aim";
import { loadPatch, PATCH_STORAGE_KEY } from "../core/dmx/patch";
import {
  loadActivePreset,
  loadPresets,
  presetUniverse,
  saveActivePreset,
  type ActivePreset,
  type Preset,
} from "../core/dmx/presets";
import { TUNING } from "../core/dmx/tuning";
import { DmxTransport } from "../core/dmx/transport";
import type { ChannelFunction, Patch, TransportConfig } from "../core/dmx/types";

/** Cadence de calcul du directeur : 40 Hz, comme le transport. */
const COMPUTE_INTERVAL_MS = 25;
/** Au-delà, un à-coup du navigateur ne doit pas faire sauter les faisceaux. */
const MAX_STEP_SEC = 0.1;

/** Canaux mécaniques à lisser : le moteur a une inertie, pas le calcul. */
const SMOOTHED_FUNCTIONS: readonly ChannelFunction[] = ["pan", "pan-fin", "tilt", "tilt-fin"];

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
  private patch: Patch | null = null;
  private lastComputeAt = -Infinity;
  /** Dernier angle lissé de chaque canal de mouvement, par adresse. */
  private readonly smoothed = new Map<number, number>();
  /** Dernier numéro de déclenchement vu, pour ne pas reconstruire l'univers. */
  private activeSerial = -1;
  private activePreset: Preset | null = null;
  /** Instant de rendu du déclenchement, pour compter le délai de libération. */
  private triggeredAt = 0;
  /** Univers imposé par l'effet actif, ou `null` quand le directeur reprend. */
  private override: Uint8Array | null = null;
  private readonly onStorage = (event: StorageEvent): void => {
    // Un autre onglet (ou la page de setup) a changé le patch : on le relit au
    // prochain calcul, sans toucher à l'univers en cours.
    if (event.key === PATCH_STORAGE_KEY || event.key === null) this.patch = null;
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
    this.lastComputeAt = -Infinity;
    this.activeSerial = -1;
    this.activePreset = null;
    this.override = null;
  }

  private onFrame(frame: FrameState): void {
    try {
      // Patch absent en mémoire : premier démarrage ou changement signalé par
      // un autre onglet. Le rendu, lui, n'attend jamais ce chargement.
      if (this.patch === null) this.patch = this.load();
      const patch = this.patch;
      if (patch.fixtures.length === 0) return;

      const now = this.now();
      if (now - this.lastComputeAt < COMPUTE_INTERVAL_MS) return;
      const dt = Math.min(MAX_STEP_SEC, (now - this.lastComputeAt) / 1000);
      this.lastComputeAt = now;

      const univers = direct({
        frame,
        settings: this.readSettings(),
        patch,
        override: this.overrideForFrame(now, patch),
      });
      this.smoothMovement(univers, patch, dt);
      this.transport.send(univers);
    } catch {
      // Un patch incohérent ou une mesure aberrante ne doit jamais interrompre
      // le spectacle : le DMX est optionnel, le rendu ne l'est pas.
    }
  }

  /**
   * Univers manuel à appliquer, ou `null` pour laisser le directeur décider.
   *
   * Le preset actif est relu à chaque calcul : un déclenchement depuis la page
   * de setup arrive donc sans message à raccorder. Le délai de libération est
   * compté avec l'horloge de rendu, pas dans le module pur.
   */
  private overrideForFrame(now: number, patch: Patch): Uint8Array | null {
    const active = this.readActivePreset();

    if (active === null) {
      this.activeSerial = -1;
      this.activePreset = null;
      this.override = null;
      return null;
    }

    // Recharger la liste au déclenchement, et pas à chaque image : un effet
    // créé pendant que le show tourne est tout de suite disponible, sans
    // relire le stockage quarante fois par seconde.
    if (active.serial !== this.activeSerial) {
      this.activeSerial = active.serial;
      this.triggeredAt = now;
      const preset = this.loadPresetList().find((entry) => entry.id === active.id) ?? null;
      this.activePreset = preset;
      this.override = preset === null ? null : presetUniverse(preset, patch);
    }

    if (
      this.activePreset !== null &&
      !this.activePreset.hold &&
      now - this.triggeredAt >= TUNING.manualReleaseSec * 1000
    ) {
      this.override = null;
      this.activePreset = null;
      // Effacer le déclenchement évite qu'un rechargement de page relance un
      // effet déjà terminé.
      this.releasePreset();
      return null;
    }

    return this.override;
  }

  /**
   * Lisse pan et tilt dans le domaine angulaire.
   *
   * Le directeur convertit déjà en valeurs de canal, mais une valeur DMX ne
   * contient pas le tour : un pan qui passe de 358° à 2° sauterait de 255 à 0.
   * On décode donc l'angle, on le lisse en prenant le delta le plus court, puis
   * on réencode. Le moteur suit un chemin voisin au lieu de traverser la salle.
   */
  private smoothMovement(univers: Uint8Array, patch: Patch, dt: number): void {
    for (const fixture of patch.fixtures) {
      for (const fn of SMOOTHED_FUNCTIONS) {
        const channel = fixture.channels.find((candidate) => candidate.fn === fn);
        if (channel === undefined) continue;

        const index = channel.address - 1;
        const target = univers[index];
        if (target === undefined) continue;

        const isPan = fn === "pan" || fn === "pan-fin";
        const { panRangeDeg, tiltRangeDeg, panZeroDeg, tiltZeroDeg } =
          fixture.placement.orientation;
        const rangeDeg = isPan ? panRangeDeg : tiltRangeDeg;
        const zeroDeg = isPan ? panZeroDeg : tiltZeroDeg;
        const invert = isPan ? fixture.placement.invert.pan : fixture.placement.invert.tilt;

        const targetDeg = dmxToDegrees(target, zeroDeg, rangeDeg, invert);
        const previous = this.smoothed.get(channel.address);
        if (previous === undefined) {
          // Première image : on part de la position calculée, sinon le faisceau
          // balaierait la salle depuis une position arbitraire.
          this.smoothed.set(channel.address, targetDeg);
          continue;
        }

        const eased = smoothAngle(previous, targetDeg, dt, TUNING.smoothTauSec);
        // Le filtre seul rejoindrait trop vite une cible lointaine : la limite
        // de vitesse garde une allure de moteur sur les sauts de preset.
        const next = limitAngleStep(
          previous,
          eased,
          isPan ? TUNING.panMaxSpeedDegPerSec : TUNING.tiltMaxSpeedDegPerSec,
          dt,
        );
        univers[index] = clampByte(degreesToDmx(next, zeroDeg, rangeDeg, invert));
        this.smoothed.set(channel.address, next);
      }
    }
  }
}

function clampByte(value: number): number {
  return Math.min(255, Math.max(0, value));
}
