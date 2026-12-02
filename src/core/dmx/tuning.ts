/**
 * Constantes artistiques du directeur DMX (issue #146).
 *
 * Toutes les valeurs qui décident du rendu lumineux vivent ici : aucun gain ni
 * seuil ne doit apparaître dans le calcul. Régler la salle revient donc à
 * modifier ce seul fichier, sans chercher des nombres dispersés dans le code.
 * Les constantes de strobe appartiennent à #147 et non à ce module.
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
  /** Valeur DMX d'un canal d'appareil absent. */
  absent: 0,
} as const;
