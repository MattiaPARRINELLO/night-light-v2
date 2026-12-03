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
  degreesToDmx16,
  dmxToDegrees,
  dmxToDegrees16,
  leadAngleDeg,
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
import type { Fixture, Patch, TransportConfig } from "../core/dmx/types";

/** Cadence de calcul du directeur : 40 Hz, comme le transport. */
const COMPUTE_INTERVAL_MS = 25;
/** Au-delà, un à-coup du navigateur ne doit pas faire sauter les faisceaux. */
const MAX_STEP_SEC = 0.1;

/** Axes mécaniques à lisser : le moteur a une inertie, pas le calcul. */
type MoveAxis = "pan" | "tilt";

const SMOOTHED_AXES: readonly MoveAxis[] = ["pan", "tilt"];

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
  /** Dernier angle lissé de chaque axe, par appareil. */
  private readonly smoothed = new Map<string, number>();
  /** Dernière cible de chaque axe, pour calculer l'avance de latence. */
  private readonly lastTarget = new Map<string, number>();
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
    this.lastTarget.clear();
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
      for (const axis of SMOOTHED_AXES) {
        this.smoothAxis(univers, fixture, axis, dt);
      }
    }
  }

  /** Lissage d'un axe, avec avance de latence et écriture 8 ou 16 bits. */
  private smoothAxis(univers: Uint8Array, fixture: Fixture, axis: MoveAxis, dt: number): void {
    const coarse = fixture.channels.find((channel) => channel.fn === axis);
    if (coarse === undefined) return;
    const fine = fixture.channels.find(
      (channel) => channel.fn === (axis === "pan" ? "pan-fin" : "tilt-fin"),
    );

    const { panRangeDeg, tiltRangeDeg, panZeroDeg, tiltZeroDeg } =
      fixture.placement.orientation;
    const rangeDeg = axis === "pan" ? panRangeDeg : tiltRangeDeg;
    const zeroDeg = axis === "pan" ? panZeroDeg : tiltZeroDeg;
    const invert = axis === "pan" ? fixture.placement.invert.pan : fixture.placement.invert.tilt;
    const maxSpeed =
      axis === "pan" ? TUNING.panMaxSpeedDegPerSec : TUNING.tiltMaxSpeedDegPerSec;

    const index = coarse.address - 1;
    const targetDeg =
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
    this.lastTarget.set(key, targetDeg);

    if (previous === undefined) {
      // Première image : on part de la position calculée, sinon le faisceau
      // balaierait la salle depuis une position arbitraire. Le directeur a déjà
      // écrit les deux canaux, rien à corriger.
      this.smoothed.set(key, targetDeg);
      return;
    }

    const lead = leadAngleDeg(targetDeg, previousTarget, dt, TUNING.smoothTauSec, maxSpeed);
    const eased = smoothAngle(previous, lead, dt, TUNING.smoothTauSec);
    // Le filtre seul rejoindrait trop vite une cible lointaine : la limite de
    // vitesse garde une allure de moteur sur les sauts de preset.
    const next = limitAngleStep(previous, eased, maxSpeed, dt);
    this.smoothed.set(key, next);

    if (fine === undefined) {
      univers[index] = clampByte(degreesToDmx(next, zeroDeg, rangeDeg, invert));
      return;
    }

    // Lisser en degrés puis encoder les deux canaux : lisser le fin séparément
    // le ramènerait vers zéro et casserait le couple.
    const pair = degreesToDmx16(next, zeroDeg, rangeDeg, invert);
    univers[index] = clampByte(pair.coarse);
    univers[fine.address - 1] = clampByte(pair.fine);
  }
}

function clampByte(value: number): number {
  return Math.min(255, Math.max(0, value));
}
