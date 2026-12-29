/**
 * Orientation 3D vers pan/tilt, et lissage des mouvements.
 *
 * Le directeur connaît la position des appareils et le point à éclairer, mais
 * les moteurs ne comprennent que deux angles et des valeurs DMX. Ce module fait
 * la traduction, sans accéder au patch ni écrire sur le bus : il reste une
 * fonction pure, testable sans matériel.
 *
 * Repère de l'epic #141 : `x` vers la droite, `y` vers le haut, `z` vers le
 * public, origine au sol au centre de la salle, tout en mètres.
 */

import type { Room } from "./types";

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

export interface AimAngles {
  panDeg: number;
  tiltDeg: number;
}

/** Orientation mécanique minimale d'un appareil, lue dans le patch. */
export interface AxisOrientation {
  panZeroDeg: number;
  panRangeDeg: number;
  tiltZeroDeg: number;
  tiltRangeDeg: number;
}

/** Bornes angulaires d'un axe moteur dans le repère de la salle. */
export interface AxisBounds {
  /** Angle correspondant à la valeur DMX 0. */
  minDeg: number;
  /** Angle correspondant à la valeur DMX 255. */
  maxDeg: number;
  /** Course totale entre les deux butées, en degrés. */
  spanDeg: number;
}

/**
 * Bornes physiques d'un axe mécanique.
 *
 * Le pan part de son zéro vers le positif, comme avant. Le tilt est une plage
 * signée centrée sur son zéro : `tiltZeroDeg` est la visée médiane et la course
 * s'étend de `-range/2` à `+range/2` autour d'elle. Le DMX 0 tombe donc sur la
 * butée basse et le milieu de canal sur le zéro, ce qui utilise toute la
 * course d'un côté comme de l'autre de la ligne de visée.
 */
export function axisMotorBounds(orientation: AxisOrientation, axis: "pan" | "tilt"): AxisBounds {
  if (axis === "pan") {
    const minDeg = orientation.panZeroDeg;
    const spanDeg = orientation.panRangeDeg;
    return { minDeg, maxDeg: minDeg + spanDeg, spanDeg };
  }
  const spanDeg = orientation.tiltRangeDeg;
  const half = spanDeg / 2;
  return {
    minDeg: orientation.tiltZeroDeg - half,
    maxDeg: orientation.tiltZeroDeg + half,
    spanDeg,
  };
}

/** Direction du regard depuis `from` vers `target`. */
export function aimAngles(from: Point3, target: Point3): AimAngles {
  const dx = target.x - from.x;
  const dy = target.y - from.y;
  const dz = target.z - from.z;

  // Deux points confondus n'ont pas de direction : renvoyer zéro évite un
  // atan2(0, 0) qui vaut 0 mais laisserait croire à une orientation choisie.
  if (dx === 0 && dy === 0 && dz === 0) return { panDeg: 0, tiltDeg: 0 };

  const panDeg = normalizeDeg((Math.atan2(dx, dz) * 180) / Math.PI);
  const tiltDeg = (Math.atan2(dy, Math.hypot(dx, dz)) * 180) / Math.PI;
  return { panDeg, tiltDeg };
}

/**
 * Coordonnée moteur équivalente d'un angle, dans la plage physique autorisée.
 *
 * Sur une course d'au moins un tour, une même direction physique possède
 * plusieurs coordonnées moteur séparées de 360°. On retient celle la plus
 * proche de `referenceDeg` (par défaut le milieu décalé de la course, ce qui
 * place la couture à l'opposé du zéro) pour ne jamais sauter de joint. Une
 * course plus courte qu'un tour borne simplement l'angle.
 */
export function equivalentMotorDeg(
  deg: number,
  zeroDeg: number,
  rangeDeg: number,
  referenceDeg: number = zeroDeg + rangeDeg - 180,
): number {
  if (!(rangeDeg > 0)) return zeroDeg;
  if (rangeDeg < 360) return clamp(deg, zeroDeg, zeroDeg + rangeDeg);

  const maxDeg = zeroDeg + rangeDeg;
  const base = zeroDeg + wrapPositive(deg - zeroDeg, 360);
  let best = base;
  let bestDistance = Math.abs(base - referenceDeg);
  for (let candidate = base + 360; candidate <= maxDeg + 1e-9; candidate += 360) {
    const distance = Math.abs(candidate - referenceDeg);
    if (distance < bestDistance - 1e-9) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

/** Conversion angle vers valeur DMX, avec zéro mécanique, amplitude et inversion. */
export function degreesToDmx(
  deg: number,
  zeroDeg: number,
  rangeDeg: number,
  invert: boolean,
  referenceDeg?: number,
): number {
  if (rangeDeg <= 0) throw new Error("rangeDeg doit être strictement positif");

  // Une course d'au moins un tour peut atteindre n'importe quelle direction :
  // on ramène l'angle dans le tour, sinon un pan négatif (viser à gauche du
  // zéro) serait borné à 0 et le faisceau partirait du mauvais côté. Avec une
  // référence de position précédente, on choisit l'équivalent le plus proche
  // dans la plage pour rester continu autour du zéro.
  const relative =
    rangeDeg >= 360
      ? referenceDeg === undefined
        ? wrapPositive(deg - zeroDeg, 360)
        : equivalentMotorDeg(deg, zeroDeg, rangeDeg, referenceDeg) - zeroDeg
      : clamp(deg - zeroDeg, 0, rangeDeg);
  const raw = (relative / rangeDeg) * 255;
  const value = Math.round(clamp(raw, 0, 255));
  return invert ? 255 - value : value;
}

/** Angle d'un canal DMX, inverse exact de `degreesToDmx`. */
export function dmxToDegrees(
  value: number,
  zeroDeg: number,
  rangeDeg: number,
  invert: boolean,
): number {
  const ratio = invert ? 1 - value / 255 : value / 255;
  return zeroDeg + ratio * rangeDeg;
}

/** Couple gros canal / canal fin d'un axe 16 bits. */
export interface DmxPair {
  coarse: number;
  fine: number;
}

/**
 * Conversion angle vers un couple 16 bits.
 *
 * Le canal gros seul découpe la course en 256 pas : sur un mur, le faisceau
 * avance par sauts visibles. Le canal fin ajoute les 8 bits bas, soit environ
 * 0,008° sur 540°. Les deux octets forment une seule valeur : ils doivent être
 * calculés ensemble, jamais lissés séparément.
 */
export function degreesToDmx16(
  deg: number,
  zeroDeg: number,
  rangeDeg: number,
  invert: boolean,
  referenceDeg?: number,
): DmxPair {
  if (rangeDeg <= 0) throw new Error("rangeDeg doit être strictement positif");

  const relative =
    rangeDeg >= 360
      ? referenceDeg === undefined
        ? wrapPositive(deg - zeroDeg, 360)
        : equivalentMotorDeg(deg, zeroDeg, rangeDeg, referenceDeg) - zeroDeg
      : clamp(deg - zeroDeg, 0, rangeDeg);
  const raw = Math.round(clamp((relative / rangeDeg) * 65535, 0, 65535));
  const value = invert ? 65535 - raw : raw;
  return { coarse: value >> 8, fine: value & 255 };
}

/** Angle d'un axe 16 bits, inverse exact de `degreesToDmx16`. */
export function dmxToDegrees16(
  coarse: number,
  fine: number,
  zeroDeg: number,
  rangeDeg: number,
  invert: boolean,
): number {
  const raw = clamp(Math.round(coarse), 0, 255) * 256 + clamp(Math.round(fine), 0, 255);
  const ratio = invert ? 1 - raw / 65535 : raw / 65535;
  return zeroDeg + ratio * rangeDeg;
}

/** Coordonnée moteur déjà bornée, encodée sans repli de tour. */
function motorRelative(deg: number, zeroDeg: number, rangeDeg: number): number {
  return clamp(deg - zeroDeg, 0, rangeDeg);
}

/**
 * Conversion d'une coordonnée moteur en couple 16 bits, sans repli de tour.
 *
 * `degreesToDmx16` ramène une direction dans un tour : sur une course de 540°,
 * une position moteur de 540° redeviendrait 180° et le preset perdrait sa
 * position. Ici la coordonnée est déjà bornée à la course, donc 540° reste
 * 540° et le lissage peut traverser 360° sans sauter.
 */
export function motorDegreesToDmx16(
  deg: number,
  zeroDeg: number,
  rangeDeg: number,
  invert: boolean,
): DmxPair {
  if (rangeDeg <= 0) throw new Error("rangeDeg doit être strictement positif");

  const relative = motorRelative(deg, zeroDeg, rangeDeg);
  const raw = Math.round((relative / rangeDeg) * 65535);
  const value = invert ? 65535 - raw : raw;
  return { coarse: value >> 8, fine: value & 255 };
}

/** Même conversion en 8 bits, sans repli de tour. */
export function motorDegreesToDmx(
  deg: number,
  zeroDeg: number,
  rangeDeg: number,
  invert: boolean,
): number {
  if (rangeDeg <= 0) throw new Error("rangeDeg doit être strictement positif");

  const relative = motorRelative(deg, zeroDeg, rangeDeg);
  const value = Math.round((relative / rangeDeg) * 255);
  return invert ? 255 - value : value;
}

/**
 * Course utilisable autour d'un angle de repos.
 *
 * Une course d'au moins un tour laisse tout le tour disponible. Sinon, le
 * moteur ne peut s'écarter du repos que de la plus courte distance aux deux
 * butées : c'est cette marge symétrique que la figure peut utiliser sans se
 * coller en butée.
 */
export function usableSpanDeg(
  angleDeg: number,
  zeroDeg: number,
  rangeDeg: number,
  centered = false,
): number {
  if (!(rangeDeg > 0)) return 0;
  if (rangeDeg >= 360) return 360;

  if (centered) {
    const half = rangeDeg / 2;
    const relative = angleDeg - zeroDeg;
    if (Math.abs(relative) > half) return 0;
    return 2 * Math.min(half + relative, half - relative);
  }

  const relative = wrapPositive(angleDeg - zeroDeg, 360);
  if (relative > rangeDeg) return 0;
  return 2 * Math.min(relative, rangeDeg - relative);
}

/** Demi-angle horizontal couvert par un décalage latéral, en degrés. */
export function offsetAngleDeg(offsetM: number, distanceM: number): number {
  return (Math.atan2(Math.abs(offsetM), Math.max(0.01, distanceM)) * 180) / Math.PI;
}

/**
 * Demi-amplitude de tilt couverte par le même décalage.
 *
 * Une cible qui s'éloigne ou se rapproche change l'angle vertical, même sans
 * monter : c'est cette variation, et non la hauteur, que la figure demande au
 * moteur de tilt.
 */
export function tiltOffsetAngleDeg(
  offsetM: number,
  distanceM: number,
  verticalM: number,
): number {
  const vertical = Math.abs(verticalM);
  if (vertical < 1e-6) return 0;

  const offset = Math.abs(offsetM);
  const near = Math.max(0.01, distanceM - offset);
  const far = distanceM + offset;
  const nearDeg = (Math.atan2(vertical, near) * 180) / Math.PI;
  const farDeg = (Math.atan2(vertical, far) * 180) / Math.PI;
  return Math.abs(nearDeg - farDeg) / 2;
}

/** Delta angulaire le plus court, dans [-180, 180). */
export function angularDeltaDeg(fromDeg: number, toDeg: number): number {
  return ((toDeg - fromDeg + 540) % 360) - 180;
}

/**
 * Lissage exponentiel, indépendant de la fréquence d'image.
 *
 * Le facteur dépend du temps écoulé et non du nombre d'images : la même durée
 * totale donne le même mouvement à 30 ou 60 images par seconde. Sans cela, les
 * moteurs fileraient deux fois plus vite sur un écran plus fluide.
 */
export function smoothAngle(
  currentDeg: number,
  targetDeg: number,
  dtSec: number,
  tauSec: number,
): number {
  // Un delta de temps aberrant (onglet en arrière-plan, pause) ferait sauter
  // les moteurs ; on borne l'intervalle pris en compte.
  const dt = clamp(dtSec, 0, 0.1);
  if (tauSec <= 0) return targetDeg;

  const factor = 1 - Math.exp(-dt / tauSec);
  const delta = angularDeltaDeg(currentDeg, targetDeg);
  return currentDeg + delta * factor;
}

/**
 * Borne le pas d'un moteur dans le domaine angulaire.
 *
 * Le lissage raisonne en degrés, mais une cible peut passer de l'autre côté du
 * tour. Borner le pas sur l'angle, en prenant le delta le plus court, évite que
 * le moteur traverse toute la salle pour revenir à une position voisine.
 */
export function limitAngleStep(
  previousDeg: number,
  targetDeg: number,
  maxSpeedDegPerSec: number,
  dtSec: number,
): number {
  if (dtSec <= 0 || maxSpeedDegPerSec <= 0) return previousDeg;

  const maxStep = maxSpeedDegPerSec * dtSec;
  const delta = angularDeltaDeg(previousDeg, targetDeg);
  if (Math.abs(delta) <= maxStep) return targetDeg;
  return previousDeg + Math.sign(delta) * maxStep;
}

/**
 * Avance une cible angulaire pour compenser le retard du lissage.
 *
 * Un filtre exponentiel de constante `tauSec` suit une rampe avec un retard de
 * `tauSec * vitesse`. Viser cette distance devant annule le retard en régime
 * établi : le faisceau atterrit sur le temps au lieu de le suivre. L'avance est
 * bornée à ce que le moteur peut parcourir pendant `tauSec`, pour qu'un saut de
 * preset n'envoie pas la cible à l'autre bout de la salle.
 */
export function leadAngleDeg(
  currentDeg: number,
  previousDeg: number | undefined,
  dtSec: number,
  tauSec: number,
  maxSpeedDegPerSec: number,
): number {
  if (previousDeg === undefined || dtSec <= 0 || tauSec <= 0) return currentDeg;

  const velocity = angularDeltaDeg(previousDeg, currentDeg) / dtSec;
  const limit = Math.abs(maxSpeedDegPerSec) * tauSec;
  const lead = clamp(velocity * tauSec, -limit, limit);
  return currentDeg + lead;
}

/**
 * Lissage d'une coordonnée moteur bornée.
 *
 * Un axe à course finie n'est pas un cercle : passer de 540° à 180° est un
 * déplacement de 360°, pas un saut de l'autre côté du tour. On interpole donc
 * la coordonnée elle-même, sans delta angulaire modulo 360.
 */
export function smoothCoordinate(
  currentDeg: number,
  targetDeg: number,
  dtSec: number,
  tauSec: number,
): number {
  const dt = clamp(dtSec, 0, 0.1);
  if (tauSec <= 0) return targetDeg;

  const factor = 1 - Math.exp(-dt / tauSec);
  return currentDeg + (targetDeg - currentDeg) * factor;
}

/** Borne le pas linéaire d'un moteur à course finie. */
export function limitCoordinateStep(
  previousDeg: number,
  targetDeg: number,
  maxSpeedDegPerSec: number,
  dtSec: number,
): number {
  if (dtSec <= 0 || maxSpeedDegPerSec <= 0) return previousDeg;

  const maxStep = maxSpeedDegPerSec * dtSec;
  const delta = targetDeg - previousDeg;
  if (Math.abs(delta) <= maxStep) return targetDeg;
  return previousDeg + Math.sign(delta) * maxStep;
}

/**
 * Avance linéaire d'une cible moteur pour compenser le retard du lissage.
 *
 * L'avance reste dans la course mécanique : un preset ou un saut de scène ne
 * peut pas demander au moteur de sortir de ses butées.
 */
export function leadCoordinateDeg(
  targetDeg: number,
  previousTargetDeg: number | undefined,
  dtSec: number,
  tauSec: number,
  maxSpeedDegPerSec: number,
  minDeg: number,
  maxDeg: number,
): number {
  if (
    previousTargetDeg === undefined ||
    !Number.isFinite(previousTargetDeg) ||
    dtSec <= 0 ||
    tauSec <= 0
  ) {
    return clamp(targetDeg, minDeg, maxDeg);
  }

  const velocity = (targetDeg - previousTargetDeg) / dtSec;
  const limited = clamp(velocity, -maxSpeedDegPerSec, maxSpeedDegPerSec);
  return clamp(targetDeg + limited * tauSec, minDeg, maxDeg);
}

/** État continu d'un axe lissé, pour dérouler les courses d'un tour et plus. */
export interface AxisSmoothingState {
  /** Coordonnée continue suivie par le filtre. */
  phaseDeg: number;
  /** Dernière cible continue, utilisée comme référence au tour suivant. */
  targetPhaseDeg: number;
}

/** Résultat d'un pas de lissage : phase conservée et coordonnée physique émise. */
export interface SmoothedAxis extends AxisSmoothingState {
  /** Coordonnée dans la plage physique, prête à être encodée en DMX. */
  motorDeg: number;
}

/**
 * Fait avancer le lissage d'un axe mécanique d'une image.
 *
 * Une course d'un tour exact est périodique : on déroule la cible par le plus
 * court chemin puis on replie la phase seulement à l'encodage, pour ne jamais
 * bloquer le moteur sur la borne haute. Une course de plus d'un tour laisse
 * plusieurs coordonnées valables pour une même direction : on retient la plus
 * proche de la cible précédente dans la plage physique. Une course plus courte
 * reste un segment borné classique.
 */
export function smoothMotorAxis(
  targetDeg: number,
  previous: AxisSmoothingState | undefined,
  dtSec: number,
  tauSec: number,
  maxSpeedDegPerSec: number,
  zeroDeg: number,
  rangeDeg: number,
): SmoothedAxis {
  const minDeg = zeroDeg;
  const maxDeg = zeroDeg + rangeDeg;
  const reference = previous?.targetPhaseDeg ?? previous?.phaseDeg ?? targetDeg;

  if (Math.abs(rangeDeg - 360) <= 1e-6) {
    let delta = angularDeltaDeg(reference, targetDeg);
    // Une cible exactement à la borne haute (preset 16 bits max) et égale à la
    // référence modulo 360 doit viser le tour complet, pas rester au zéro.
    if (
      Math.abs(delta) <= 1e-9 &&
      Math.abs(targetDeg - maxDeg) <= 1e-6 &&
      Math.abs(reference - maxDeg) > 1e-6
    ) {
      delta = 360;
    }
    const targetPhase = reference + delta;
    const motorOf = (phase: number): number =>
      Math.abs(phase - maxDeg) <= 0.02 ? maxDeg : zeroDeg + wrapPositive(phase - zeroDeg, 360);
    if (previous === undefined) {
      return {
        phaseDeg: targetPhase,
        targetPhaseDeg: targetPhase,
        motorDeg: motorOf(targetPhase),
      };
    }
    const lead = advancePhaseTarget(
      targetPhase,
      previous.targetPhaseDeg,
      dtSec,
      tauSec,
      maxSpeedDegPerSec,
    );
    const next = stepSmoothedCoordinate(
      previous.phaseDeg,
      lead,
      dtSec,
      tauSec,
      maxSpeedDegPerSec,
    );
    return {
      phaseDeg: next,
      targetPhaseDeg: targetPhase,
      motorDeg: motorOf(next),
    };
  }

  const targetPhase =
    rangeDeg > 360
      ? equivalentMotorDeg(targetDeg, zeroDeg, rangeDeg, reference)
      : clamp(targetDeg, minDeg, maxDeg);
  if (previous === undefined) {
    return { phaseDeg: targetPhase, targetPhaseDeg: targetPhase, motorDeg: targetPhase };
  }
  const lead = leadCoordinateDeg(
    targetPhase,
    previous.targetPhaseDeg,
    dtSec,
    tauSec,
    maxSpeedDegPerSec,
    minDeg,
    maxDeg,
  );
  const next = clamp(
    stepSmoothedCoordinate(previous.phaseDeg, lead, dtSec, tauSec, maxSpeedDegPerSec),
    minDeg,
    maxDeg,
  );
  return { phaseDeg: next, targetPhaseDeg: targetPhase, motorDeg: next };
}

/** Avance une cible linéaire de la distance parcourue pendant la constante de temps. */
function advancePhaseTarget(
  targetDeg: number,
  previousTargetDeg: number,
  dtSec: number,
  tauSec: number,
  maxSpeedDegPerSec: number,
): number {
  if (!Number.isFinite(previousTargetDeg) || dtSec <= 0 || tauSec <= 0) return targetDeg;
  const velocity = (targetDeg - previousTargetDeg) / dtSec;
  const limited = clamp(velocity, -maxSpeedDegPerSec, maxSpeedDegPerSec);
  return targetDeg + limited * tauSec;
}

/** Filtre exponentiel puis limite de vitesse d'une coordonnée continue. */
function stepSmoothedCoordinate(
  previousDeg: number,
  targetDeg: number,
  dtSec: number,
  tauSec: number,
  maxSpeedDegPerSec: number,
): number {
  const eased = smoothCoordinate(previousDeg, targetDeg, dtSec, tauSec);
  return limitCoordinateStep(previousDeg, eased, maxSpeedDegPerSec, dtSec);
}

/**
 * Borne le pas d'un canal mécanique à la vitesse d'un vrai moteur.
 *
 * Le lissage exponentiel rapproche vite une cible lointaine : un saut de
 * preset ferait traverser la salle en quelques images. Cette limite traduit
 * une vitesse en degrés par seconde dans l'échelle du canal, 8 bits sur
 * `rangeDeg`, pour que les appareils gardent une allure crédible.
 */
export function limitStep(
  previous: number,
  target: number,
  maxSpeedDegPerSec: number,
  rangeDeg: number,
  dtSec: number,
): number {
  if (dtSec <= 0 || maxSpeedDegPerSec <= 0) return previous;

  const span = Math.max(1, rangeDeg);
  const maxStep = (maxSpeedDegPerSec * dtSec * 255) / span;
  const delta = target - previous;
  if (Math.abs(delta) <= maxStep) return target;
  return previous + Math.sign(delta) * maxStep;
}

/** Point visé par défaut : centre de la salle, à 1,5 m du sol. */
export function aimTarget(room: Room): Point3 {
  // Une salle basse ne doit pas faire viser au-dessus du plafond.
  return { x: 0, y: Math.min(1.5, room.height), z: 0 };
}

/** Ramène un angle dans [-180, 180), 180 devenant -180. */
function normalizeDeg(deg: number): number {
  return ((deg + 180) % 360 + 360) % 360 - 180;
}

/** Ramène un angle dans [0, period). */
function wrapPositive(deg: number, period: number): number {
  return ((deg % period) + period) % period;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
