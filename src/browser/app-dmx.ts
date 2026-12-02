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
import { loadPatch, PATCH_STORAGE_KEY } from "../core/dmx/patch";
import { TUNING } from "../core/dmx/tuning";
import { DmxTransport } from "../core/dmx/transport";
import type { ChannelFunction, Patch } from "../core/dmx/types";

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

export interface AppDmxOptions {
  /** Réglages courants du show, relus à chaque image. */
  settings?: () => RenderSettings;
  /** Horloge injectable, pour les tests. */
  now?: () => number;
  /** Transport injectable, pour les tests. */
  transport?: DmxTransport;
  /** Chargement du patch injectable, pour les tests. */
  loadPatch?: () => Patch;
}

export class AppDmx {
  private readonly render: AppDmxRender;
  private readonly readSettings: () => RenderSettings;
  private readonly now: () => number;
  private readonly transport: DmxTransport;
  private readonly load: () => Patch;
  private patch: Patch | null = null;
  private lastComputeAt = -Infinity;
  /** Dernière valeur lissée de chaque canal de mouvement, par adresse. */
  private readonly smoothed = new Map<number, number>();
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
        override: null,
      });
      this.smoothMovement(univers, patch, dt);
      this.transport.send(univers);
    } catch {
      // Un patch incohérent ou une mesure aberrante ne doit jamais interrompre
      // le spectacle : le DMX est optionnel, le rendu ne l'est pas.
    }
  }

  /**
   * Lisse pan et tilt en valeur DMX.
   *
   * `smoothAngle` raisonne en degrés, mais le directeur a déjà converti en
   * valeurs de canal. On applique donc la même constante de temps à la valeur
   * DMX : visuellement identique, et sans rejouer la géométrie de la salle.
   */
  private smoothMovement(univers: Uint8Array, patch: Patch, dt: number): void {
    const factor = 1 - Math.exp(-dt / TUNING.smoothTauSec);

    for (const fixture of patch.fixtures) {
      for (const fn of SMOOTHED_FUNCTIONS) {
        const channel = fixture.channels.find((candidate) => candidate.fn === fn);
        if (channel === undefined) continue;

        const index = channel.address - 1;
        const target = univers[index];
        if (target === undefined) continue;

        const previous = this.smoothed.get(channel.address);
        if (previous === undefined) {
          // Première image : on part de la valeur calculée, sinon le faisceau
          // balaierait la salle depuis une position arbitraire.
          this.smoothed.set(channel.address, target);
          continue;
        }

        const eased = previous + (target - previous) * factor;
        univers[index] = clampByte(Math.round(eased));
        this.smoothed.set(channel.address, eased);
      }
    }
  }
}

function clampByte(value: number): number {
  return Math.min(255, Math.max(0, value));
}
