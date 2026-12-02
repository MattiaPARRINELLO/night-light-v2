/**
 * Constantes artistiques du directeur DMX (issue #146).
 *
 * Toutes les valeurs qui décident du rendu lumineux vivent ici : aucun gain ni
 * seuil ne doit apparaître dans le calcul. Régler la salle revient donc à
 * modifier ce seul fichier, sans chercher des nombres dispersés dans le code.
 */

export const TUNING = {
  /** Échelle de l'intensité de scène vers le dimmer. */
  intensityScale: 1.6,
  /** Part fixe du dimmer, pour qu'un appareil reste allumé même à faible énergie. */
  dimmerFloor: 0.35,
  /** Part du dimmer pilotée par l'énergie. */
  dimmerGain: 0.65,
  /** Gain du dimmer pendant un refrain chanté. */
  chorusBoost: 0.2,
  /** Luminosité de base de la couleur. */
  baseLightness: 0.45,
  /** Gain de luminosité avec l'intensité. */
  lightnessGain: 0.25,
  /** Nombre de temps forts d'un balayage complet. */
  sweepBeats: 16,
  /** Amplitude du balayage pan, en degrés. */
  sweepAmplitudeDeg: 25,
  /** Élévation du tilt pendant une montée, en degrés. */
  tiltLiftDeg: 20,
  /** Abaissement du tilt pendant un impact, en degrés. */
  tiltDropDeg: 10,
  /** Constante de temps du lissage mécanique, en secondes. */
  smoothTauSec: 0.12,
  /** Vitesse maximale du pan, en degrés par seconde. */
  panMaxSpeedDegPerSec: 180,
  /** Vitesse maximale du tilt, en degrés par seconde. */
  tiltMaxSpeedDegPerSec: 120,
  /** Fenêtre après un impact pendant laquelle le strobe est actif, en secondes. */
  dropStrobeWindowSec: 0.5,
  /** Fenêtre après un temps fort pendant laquelle le strobe pulse, en secondes. */
  beatStrobeWindowSec: 0.12,
  /** Fréquence visée du strobe sur un impact, en hertz. */
  dropStrobeHz: 14,
  /** Fréquence visée du strobe sur un temps fort, en hertz. */
  beatStrobeHz: 6,
  /** Fréquence maximale acceptée par le matériel, en hertz. */
  strobeMaxHz: 25,
  /** Gain de flash sur le dimmer lors d'un impact. */
  dropFlashGain: 0.35,
  /** Gain de flash sur le dimmer lors d'un temps fort. */
  beatFlashGain: 0.12,
  /** Valeur DMX d'un canal d'appareil absent. */
  absent: 0,
  /**
   * Durée d'un effet manuel non maintenu, en secondes.
   *
   * Un pad non `hold` doit éclairer le temps qu'on le tient à l'œil, puis
   * rendre la main au directeur sans qu'on ait à recliquer.
   */
  manualReleaseSec: 4,
} as const;
