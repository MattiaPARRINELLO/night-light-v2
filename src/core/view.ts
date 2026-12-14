import type { Analysis, Build, PhraseMeasures, Point, Section } from "../types";
import { usableGrid } from "./grid";
import { clamp01, lowerBound, lowerBoundNumbers, sampleAt } from "./series";

const BEAT_TAU = 0.11;

/**
 * Aire cumulée sous une courbe `[temps, valeur]`, point par point.
 *
 * Sert à intégrer une vitesse qui dépend de l'énergie : la phase d'une onde est
 * l'intégrale de sa vitesse, jamais `temps × vitesse`. Cette seconde forme fait
 * sauter la phase d'autant plus que le morceau avance — la moindre variation
 * d'énergie emballe alors l'effet. Les courbes sont linéaires entre deux points,
 * donc chaque segment se mesure exactement, comme un trapèze.
 */
function cumulativeArea(points: Point[]): number[] {
  const area: number[] = points.map(() => 0);
  for (let index = 1; index < points.length; index += 1) {
    const before = points[index - 1];
    const current = points[index];
    if (before === undefined || current === undefined) continue;
    const span = current[0] - before[0];
    area[index] = (area[index - 1] ?? 0) + (span > 0 ? (before[1] + current[1]) * 0.5 * span : 0);
  }
  return area;
}

/**
 * Vue de lecture d'une analyse : accès O(log n) à l'état musical à un instant
 * donné. Le rendu ne dépend que de cette vue et du temps, ce qui garantit une
 * image identique après une pause, une reprise ou un retour en arrière.
 */
export class TrackView {
  readonly analysis: Analysis;
  readonly duration: number;
  readonly tempo: number;
  readonly beatPeriod: number;
  readonly beats: number[];
  readonly onsets: number[];
  /**
   * Déclencheurs du rythme lumineux : les coups réels, jamais la grille.
   *
   * `beats` sort de `beat_track`, qui lisse le morceau sur une grille de tempo :
   * sur un rythme syncopé (tac-tac-tac-tata), la grille reste régulière alors
   * que la musique frappe à contretemps. `onsets`, lui, marque chaque attaque,
   * y compris une voix, un piano ou une charley : utilisé tel quel, il allume la
   * salle sur tout ce qui bouge. `pulses` ne garde que les attaques qui portent
   * des basses, donc les coups audibles. On s'en sert en priorité, puis on
   * retombe sur `onsets` puis sur `beats` pour les analyses plus anciennes.
   */
  readonly attacks: number[];

  /** Montées triées par début, pour trouver la montée courante en binaire. */
  private readonly buildsByStart: Build[];
  private readonly buildStarts: number[];
  /** Montées triées par fin, pour ne balayer que la fenêtre utile. */
  private readonly buildsByEnd: Build[];
  private readonly buildEnds: number[];
  /** Aire cumulée sous la courbe d'énergie, pour l'intégrer en O(log n). */
  private readonly energyArea: number[];

  constructor(analysis: Analysis) {
    this.analysis = analysis;
    this.duration = analysis.duration;
    this.tempo = analysis.tempo;
    this.beatPeriod = analysis.beatPeriod;
    this.beats = analysis.beats;
    this.onsets = analysis.onsets;
    // Coups graves d'abord : c'est eux qui doivent battre la lumière. Les
    // analyses antérieures à ce champ retombent sur les attaques puis la grille.
    const pulses = analysis.pulses ?? [];
    this.attacks = pulses.length > 0 ? pulses : analysis.onsets.length > 0 ? analysis.onsets : analysis.beats;

    // Les reprises de production sont des impacts pour le rendu : sans elles,
    // un drop détecté par la structure ne déclencherait ni la courbe `drop`
    // (buildIntensity / dropImpact) ni le lavage blanc, qui exige > 0,35.
    const impacts: Build[] = [
      ...analysis.builds,
      ...(analysis.drops ?? []).map((drop) => ({
        start: Math.max(0, drop.time - 0.5),
        end: drop.time,
        strength: drop.strength,
      })),
    ];
    this.buildsByStart = impacts.sort((left, right) => left.start - right.start);
    this.buildStarts = this.buildsByStart.map((build) => build.start);
    this.buildsByEnd = [...impacts].sort((left, right) => left.end - right.end);
    this.buildEnds = this.buildsByEnd.map((build) => build.end);
    this.energyArea = cumulativeArea(analysis.energy);
  }

  energyAt(t: number): number {
    return sampleAt(this.analysis.energy, t);
  }

  /**
   * Intégrale de l'énergie de 0 à `t`, en valeur·seconde.
   *
   * Permet de faire dépendre une vitesse de l'énergie sans que la phase
   * résultante s'emballe : la vitesse instantanée vaut alors exactement
   * `énergie(t)`, quelle que soit la position dans le morceau.
   */
  energyIntegralAt(t: number): number {
    const points = this.analysis.energy;
    if (points.length === 0 || t <= 0) return 0;
    const index = lowerBound(points, t);
    if (index < 0) return 0;
    const base = this.energyArea[index] ?? 0;
    const current = points[index];
    const next = points[index + 1];
    if (current === undefined || next === undefined || next[0] <= current[0] || t <= current[0]) {
      return base;
    }
    const ratio = (t - current[0]) / (next[0] - current[0]);
    const value = current[1] + (next[1] - current[1]) * ratio;
    return base + (current[1] + value) * 0.5 * (t - current[0]);
  }

  bassAt(t: number): number {
    return sampleAt(this.analysis.bass, t);
  }

  midAt(t: number): number {
    return sampleAt(this.analysis.mid, t);
  }

  highAt(t: number): number {
    return sampleAt(this.analysis.high, t);
  }

  /** Proportion d'aigus dans le spectre courant, 0..1 (facies sonore). */
  brightnessAt(t: number): number {
    const bass = this.bassAt(t);
    const mid = this.midAt(t);
    const high = this.highAt(t);
    const total = bass + mid + high;
    if (total <= 1e-6) return 0.33;
    return clamp01(0.15 + 0.7 * (high / total));
  }

  sectionAt(t: number): Section {
    const sections = this.analysis.sections;
    if (sections.length === 0) {
      return { start: 0, end: Math.max(this.duration, 0.001), label: "intense", energy: 0.5 };
    }
    let low = 0;
    let high = sections.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      const section = sections[mid];
      if (section !== undefined && section.start <= t) low = mid;
      else high = mid - 1;
    }
    const section = sections[low];
    if (section !== undefined && t <= section.end) return section;
    const first = sections[0];
    if (first !== undefined && t < first.start) return first;
    const last = sections[sections.length - 1] ?? section;
    return last ?? { start: 0, end: Math.max(this.duration, 0.001), label: "intense", energy: 0.5 };
  }

  /** Temps forts compris dans `[from, to]`. */
  beatsIn(from: number, to: number): number[] {
    const out: number[] = [];
    if (this.beats.length === 0) return out;
    let index = lowerBoundNumbers(this.beats, from) + 1;
    if (index < 0) index = 0;
    while (index < this.beats.length) {
      const beat = this.beats[index];
      if (beat === undefined || beat > to) break;
      out.push(beat);
      index += 1;
    }
    return out;
  }

  /** Attaques comprises dans `[from, to]`. */
  onsetsIn(from: number, to: number): number[] {
    const out: number[] = [];
    let index = lowerBoundNumbers(this.onsets, from) + 1;
    if (index < 0) index = 0;
    while (index < this.onsets.length) {
      const onset = this.onsets[index];
      if (onset === undefined || onset > to) break;
      out.push(onset);
      index += 1;
    }
    return out;
  }

  /**
   * Coups retenus (ou onsets/temps forts en repli) compris dans `[from, to]`.
   *
   * Contrairement à `onsetsIn`, la borne gauche est inclusive : le premier
   * coup d'une phrase doit compter, sinon un flash pile sur le temps serait
   * oublié.
   */
  attacksIn(from: number, to: number): number[] {
    const out: number[] = [];
    let index = lowerBoundNumbers(this.attacks, from);
    if (index < 0) index = 0;
    else if ((this.attacks[index] ?? Infinity) < from) index += 1;
    while (index < this.attacks.length) {
      const attack = this.attacks[index];
      if (attack === undefined || attack > to) break;
      out.push(attack);
      index += 1;
    }
    return out;
  }

  /**
   * Impulsion de temps fort : 1 immédiatement après un temps, décroissance
   * exponentielle sur `window` secondes, 0 en dehors.
   */
  beatPulse(t: number, window = 0.45): number {
    const beats = this.beatsIn(t - window, t);
    let peak = 0;
    for (const beat of beats) {
      const age = t - beat;
      const value = Math.exp(-age / BEAT_TAU);
      if (value > peak) peak = value;
    }
    return peak;
  }

  /** Dernier temps fort à ou avant `t`, `-Infinity` s'il n'y en a aucun. */
  lastBeatAt(t: number): number {
    const beats = this.beatsIn(t - 10, t);
    return beats.length > 0 ? (beats[beats.length - 1] ?? -Infinity) : -Infinity;
  }

  /**
   * Impulsion de coup : 1 immédiatement après un coup réel, décroissance
   * exponentielle sur `window` secondes, 0 en dehors.
   *
   * C'est ce qui fait vivre la lumière sur ce qui frappe, pas sur le métronome.
   * Sur un rythme syncopé, la grille de tempo reste régulière : le pulse de
   * `beatPulse` tombe alors à côté des coups. Ici il naît sur chaque attaque
   * retenue (les coups graves quand l'analyse les fournit).
   */
  attackPulse(t: number, window = 0.45): number {
    const attacks = this.attacksIn(t - window, t);
    let peak = 0;
    for (const attack of attacks) {
      const age = t - attack;
      const value = Math.exp(-age / BEAT_TAU);
      if (value > peak) peak = value;
    }
    return peak;
  }

  /** Dernier coup retenu à ou avant `t`, `-Infinity` s'il n'y en a aucun. */
  lastAttackAt(t: number): number {
    const attacks = this.attacksIn(t - 10, t);
    return attacks.length > 0 ? (attacks[attacks.length - 1] ?? -Infinity) : -Infinity;
  }

  /**
   * Écart entre les deux derniers coups à ou avant `t`, en secondes.
   *
   * Zéro tant que l'historique ne contient pas deux coups : sans référence, un
   * doublé ne peut pas être distingué d'un temps normal.
   */
  beatGapAt(t: number): number {
    const attacks = this.attacksIn(t - 6, t);
    if (attacks.length < 2) return 0;
    const last = attacks[attacks.length - 1]!;
    const previous = attacks[attacks.length - 2]!;
    return last - previous;
  }

  /**
   * Écart moyen des derniers coups, en secondes.
   *
   * Sert de référence au doublé : un coup deux fois plus rapproché que
   * d'habitude est une frappe doublée, pas le tempo du morceau.
   */
  beatGapAverageAt(t: number, count = 8): number {
    const attacks = this.attacksIn(t - 12, t);
    if (attacks.length < 3) return 0;
    const start = Math.max(1, attacks.length - Math.max(1, count));
    let total = 0;
    let gaps = 0;
    for (let index = start; index < attacks.length; index += 1) {
      total += attacks[index]! - attacks[index - 1]!;
      gaps += 1;
    }
    return gaps === 0 ? 0 : total / gaps;
  }

  /**
   * Début de la phrase (mesure de `lengthBeats` temps) qui contient `t`, en
   * secondes. `null` sans grille de tempo.
   *
   * Sert à espacer les flashs ordinaires : un seul par phrase, mais posé sur
   * une vraie attaque. La grille ne décide que de la frontière de phrase, jamais
   * de l'instant du flash.
   */
  phraseStartAt(t: number, lengthBeats: number): number | null {
    if (this.beats.length === 0) return null;
    const span = Math.max(1, Math.round(lengthBeats));
    const grid = usableGrid(this.analysis);
    if (grid !== null && span % grid.meter === 0) {
      const measures = span / grid.meter;
      if (measures === 4 || measures === 8 || measures === 16) {
        const key = String(measures) as PhraseMeasures;
        const starts = grid.phrases?.[key] ?? [];
        let anchor: number | null = null;
        for (const start of starts) {
          if (Number.isFinite(start) && start <= t + 1e-6) anchor = start;
          else break;
        }
        if (anchor !== null) return anchor;
      }
    }
    const index = lowerBoundNumbers(this.beats, t);
    if (index < 0) return this.beats[0] ?? null;
    const block = Math.floor(index / span);
    return this.beats[block * span] ?? null;
  }

  /** Battement du morceau (phase 0..1 dans la mesure), utile pour les motifs. */
  beatPhase(t: number): number {
    if (this.beats.length > 0) {
      const index = Math.max(lowerBoundNumbers(this.beats, t), 0);
      const current = this.beats[index];
      const next = this.beats[index + 1];
      if (current === undefined || next === undefined || next <= current) return 0;
      return clamp01((t - current) / (next - current));
    }
    if (this.beatPeriod <= 0) return 0;
    return clamp01(((t % this.beatPeriod) + this.beatPeriod) / this.beatPeriod);
  }

  /** Numéro du temps fort courant (0 si inconnu). */
  beatIndexAt(t: number): number {
    return Math.max(lowerBoundNumbers(this.beats, t), 0);
  }

  /**
   * Montée courante à l'instant `t`, sinon `null`.
   *
   * Recherche binaire sur les débuts : le rendu appelle cette méthode plusieurs
   * fois par image, un balayage linéaire de toutes les montées coûterait cher
   * sur un morceau long. Les montées ne se chevauchent pas, donc la dernière
   * commencée avant `t` est la seule candidate.
   */
  buildAt(t: number): Build | null {
    const index = lowerBoundNumbers(this.buildStarts, t);
    if (index < 0) return null;
    const build = this.buildsByStart[index];
    return build !== undefined && t < build.end ? build : null;
  }

  /** Progression 0..1 dans la montée courante (0 si aucune). */
  buildProgress(t: number): number {
    const build = this.buildAt(t);
    if (build === null) return 0;
    const span = build.end - build.start;
    if (span <= 0) return 1;
    return clamp01((t - build.start) / span);
  }

  /** Pente d'énergie sur `window` secondes, -1..1. */
  energyTrend(t: number, window = 1.5): number {
    const now = this.energyAt(t);
    const before = this.energyAt(Math.max(t - window, 0));
    return clamp01((now - before) * 1.6);
  }

  /**
   * Intensité d'un « drop » : le moment où une montée retombe sur l'impact.
   * 1 au point d'impact, décroissance rapide sur ~1,5 s, et une courte
   * anticipation juste avant (le spectacle se tend avant la reprise).
   */
  buildIntensity(t: number): number {
    let peak = 0;
    for (const build of this.buildsEndingIn(t - DROP_SPAN_SEC, t + DROP_ANTICIPATION_SEC)) {
      const age = t - build.end;
      const anticipation = age < 0 ? 0.35 * (1 + age / DROP_ANTICIPATION_SEC) : 1;
      const value = (age < 0 ? anticipation : Math.exp(-age / 0.42) * anticipation) * build.strength;
      if (value > peak) peak = value;
    }
    return clamp01(peak);
  }

  /**
   * Intensité de l'impact d'une montée **après** sa retombée, 0 avant l'impact.
   *
   * `buildIntensity` anticipe de 0,3 s (le spectacle se tend avant la reprise) ;
   * pour le flash global, la latence doit rester nulle : il naît sur l'impact,
   * pas avant. Cette variante ne regarde que les montées déjà terminées.
   */
  dropImpact(t: number): number {
    let peak = 0;
    for (const build of this.buildsEndingIn(t - DROP_SPAN_SEC, t)) {
      const value = Math.exp(-(t - build.end) / 0.42) * build.strength;
      if (value > peak) peak = value;
    }
    return clamp01(peak);
  }

  /**
   * Montées dont la fin tombe dans `[from, to]`, triées par fin croissante.
   * En binaire : le rendu n'a jamais besoin de toutes les montées du morceau,
   * seulement de celles qui sont actives à l'instant courant.
   */
  buildsEndingIn(from: number, to: number): Build[] {
    const out: Build[] = [];
    let index = lowerBoundNumbers(this.buildEnds, from);
    if (index < 0) index = 0;
    while (index < this.buildEnds.length) {
      const build = this.buildsByEnd[index];
      if (build === undefined || build.end > to) break;
      if (build.end >= from) out.push(build);
      index += 1;
    }
    return out;
  }

  /** Fin de la dernière montée terminée, `-Infinity` si aucune. */
  lastBuildEnd(t: number): number {
    const index = lowerBoundNumbers(this.buildEnds, t);
    return index < 0 ? -Infinity : this.buildEnds[index] ?? -Infinity;
  }
}

const DROP_ANTICIPATION_SEC = 0.3;
export const DROP_SPAN_SEC = 2.6;

export function createTrackView(analysis: Analysis): TrackView {
  return new TrackView(analysis);
}
