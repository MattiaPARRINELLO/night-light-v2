/**
 * Schéma de l'analyse produite par le serveur (`POST /api/analyze`).
 *
 * Version 2, étendue sans rupture :
 * - `meter` (3 ou 4, optionnel) : métrique dominante estimée, 4 par défaut.
 * - `grid` (optionnel) : grille de mesures, downbeat et phrases 4/8/16 avec
 *   indice de confiance. Absent sur une analyse ancienne ou fenêtrée.
 * - `midLow` / `midHigh` (optionnels) : subdivision du médium (150–600 Hz et
 *   600–2500 Hz) ; `mid` reste la bande 150–2000 Hz pour la rétrocompatibilité.
 * Un client qui ignore ces champs continue de fonctionner tel quel.
 */
export const ANALYSIS_SCHEMA = 2 as const;

export type SectionLabel = "calme" | "montee" | "intense" | "descente" | "silence";

/**
 * Rôle d'une section dans la structure du morceau. Le découpage automatique
 * (couplet/refrain) n'existe plus : l'analyse ne produit qu'une section
 * `section`, et seuls les rôles hérités restent dans le schéma.
 */
export type SectionKind =
  | "intro"
  | "couplet"
  | "refrain"
  | "pont"
  | "outro"
  | "exposition"
  | "developpement"
  | "climax"
  | "resolution"
  | "section";

/** Point d'une courbe : `[secondes, valeur 0..1]`. */
export type Point = [number, number];

export interface Section {
  start: number;
  end: number;
  label: SectionLabel;
  /** Énergie moyenne normalisée de la section, 0..1. */
  energy: number;
  /**
   * Groupe de matériau musical (« A », « B »…) : deux sections de même groupe
   * jouent le même passage. Vide si la structure n'a pas pu être établie.
   */
  group?: string;
  /** Rôle de la section dans le morceau. */
  kind?: SectionKind;
  /** Rang de cette occurrence dans son groupe (1 = première). 0 si sans groupe. */
  occurrence?: number;
}

export interface Build {
  /** Début de la montée. */
  start: number;
  /** Fin de la montée (l'impact attendu). */
  end: number;
  /** Force de l'impact attendu, 0..1. */
  strength: number;
}

/** Reprise de production détectée par l'analyseur. */
export interface DropEvent {
  /** Premier temps fort de la reprise, en secondes. */
  time: number;
  /** Force de la reprise, 0..1 : un drop léger reste léger. */
  strength: number;
  /** Origine de la détection (`return`, `beat-switch`…). */
  source?: string;
}

/** Un mot (ou fragment) daté, en millisecondes depuis le début du morceau. */
export interface LyricWord {
  text: string;
  startMs: number;
  endMs: number;
}

/** Une ligne de paroles, éventuellement découpée en mots. */
export interface LyricLine {
  text: string;
  startMs: number;
  endMs: number;
  words: LyricWord[];
}

export type KeywordKind = "image" | "action" | "emotion" | "lieu" | "nom" | "titre";

/** Mot marquant choisi par le modèle, remappé sur les timings réels. */
export interface KeywordCue {
  text: string;
  /** Index dans `LyricsCues.lines`. */
  lineIndex: number;
  startMs: number;
  endMs: number;
  /** Force visuelle voulue, 0..1. */
  impact: number;
  kind: KeywordKind;
}

/**
 * Paroles prêtes à afficher, calculées côté serveur.
 *
 * `chorusLines` contient les index de `lines` qui appartiennent au refrain :
 * le rendu y montre un mot seul, et une ligne surlignée ailleurs.
 */
export interface LyricsCues {
  recordId: number;
  wordSynced: boolean;
  keywords: KeywordCue[];
  chorusLines: number[];
  /** Lignes que le public crie en concert, au-delà du refrain. */
  shoutLines?: number[];
  lines: LyricLine[];
  source: "llm" | "heuristic" | "empty";
  model?: string;
}

/**
 * Queue de fin détectée par une analyse complète.
 *
 * `abrupt` signale une fin qui garde son énergie jusqu'au bout (ou s'arrête net
 * avant un silence) : le show coupe court sans inventer de longue queue.
 * `decay` signale une décroissance finale ou un silence après la musique : le
 * show tient un court instant puis s'éteint sur deux à quatre secondes.
 */
export interface EndingDetection {
  /** Dernier temps fort musical, en secondes. */
  lastBeat: number;
  /** Dernier onset musical, en secondes. */
  lastOnset: number;
  /** Dernier coup grave, en secondes (optionnel pour les analyses anciennes). */
  lastPulse?: number;
  /** Début de la décroissance finale, ou fin de la matière si la fin est abrupte. */
  decayStart: number;
  /** Fin effective de la matière musicale, avant un éventuel silence. */
  musicEnd: number;
  /** Nature de la fin de morceau. */
  kind: "decay" | "abrupt";
  /** Début du silence final, absent s'il n'y en a pas. */
  silenceStart?: number;
}

/** Niveaux de phrase produits par la grille de mesure. */
export type PhraseMeasures = "4" | "8" | "16";

/**
 * Grille musicale estimée par le serveur : phase de mesure (downbeat),
 * mesures et phrases de 4, 8 et 16 mesures.
 *
 * `stable` dit si le tempo tient ; `confidence` combine stabilité, contraste
 * d'accentuation et alignement des débuts de section. Le plan du spectacle ne
 * s'ancre sur cette grille qu'au-dessus d'un seuil de confiance.
 */
export interface AnalysisGrid {
  /** Confiance globale 0..1 dans la phase de mesure. */
  confidence: number;
  /** Vrai si les temps forts sont réguliers et cohérents avec le tempo. */
  stable: boolean;
  /** Time du premier temps fort de mesure, en secondes. */
  downbeat: number;
  /** Index du premier temps fort de mesure dans `beats`. */
  downbeatIndex: number;
  /** Durée d'une mesure, en secondes. */
  barPeriod: number;
  /** Métrique de la grille : 3 ou 4 temps par mesure. */
  meter: 3 | 4;
  /** Débuts de mesures, en secondes, triés. */
  bars: number[];
  /** Débuts des phrases de 4, 8 et 16 mesures, en secondes. */
  phrases: Record<PhraseMeasures, number[]>;
  /** Confiance de chaque niveau de phrase, 0..1. */
  phraseConfidence: Record<PhraseMeasures, number>;
}

export interface Analysis {
  schema: typeof ANALYSIS_SCHEMA;
  /** Durée du morceau, en secondes. */
  duration: number;
  /** Tempo estimé en BPM. */
  tempo: number;
  /**
   * Métrique dominante estimée : 3 (ternaire) ou 4 (binaire). Optionnel pour
   * rester compatible avec un serveur antérieur ; absent = 4.
   */
  meter?: 3 | 4;
  /** Nombre de temps détectés. */
  beatCount: number;
  /** Seconds per beat, dérivé du tempo. */
  beatPeriod: number;
  /** Temps forts détectés, en secondes, triés. */
  beats: number[];
  /** Attaques détectées, en secondes, triées. */
  onsets: number[];
  /**
   * Coups qui portent réellement des basses (kick), en secondes, triés.
   *
   * Optionnel : un serveur antérieur n'en fournit pas. C'est cette liste, et
   * non `onsets`, qui doit battre la lumière, sinon une voix ou un piano
   * allument la salle.
   */
  pulses?: number[];
  /** Courbe d'énergie globale, 0..1. */
  energy: Point[];
  /** Courbe des basses (30-150 Hz), 0..1. */
  bass: Point[];
  /** Courbe des médiums (150-2000 Hz), 0..1 — conservée pour la compatibilité. */
  mid: Point[];
  /** Bas-médium (150-600 Hz), 0..1. Subdivision optionnelle de `mid`. */
  midLow?: Point[];
  /** Haut-médium (600-2500 Hz), 0..1. Subdivision optionnelle de `mid`. */
  midHigh?: Point[];
  /** Courbe des aigus (2000-10000 Hz), 0..1. */
  high: Point[];
  /** Sections musicales détectées. */
  sections: Section[];
  /** Montées d'énergie détectées, avec l'impact qui les conclut. */
  builds: Build[];
  /** Reprises de production détectées (drops), optionnelles. */
  drops?: DropEvent[];
  /**
   * Queue de fin détectée sur une analyse complète. Absente sur une analyse
   * fenêtrée ou une analyse antérieure : le plan retombe alors sur un repli
   * borné en fin de morceau.
   */
  ending?: EndingDetection;
  /**
   * Paroles et mots marquants, optionnels : un serveur sans LyricsService ou
   * un morceau sans paroles renvoie simplement ce champ absent.
   */
  lyrics?: LyricsCues;
  /**
   * Fenêtre réellement analysée pour une analyse rapide, en secondes.
   * Absent = analyse complète.
   */
  coverage?: [number, number];
  /**
   * Grille de mesures et de phrases. Absente sur une analyse antérieure ou
   * fenêtrée : le plan retombe alors sur l'ancienne grille de 4 temps.
   */
  grid?: AnalysisGrid;
}

/**
 * Déclenchement du profil de spectacle.
 *
 * `auto` laisse l'analyse décider (standard ou hard), `dynamic` force le profil
 * concert (entre les deux : plus d'énergie que le standard, sans la noirceur du
 * hard), `on` force le profil hard et `off` l'interdit. Le forçage est utile
 * quand un morceau est musicalement hard mais que ses courbes ne suffisent pas à
 * le prouver (mix très compressé, hats nombreux).
 */
export type HardMode = "auto" | "dynamic" | "on" | "off";

export interface RenderSettings {
  /** Intensité visuelle générale, 0.2 à 1.5. */
  intensity: number;
  /** Intensité des flashs, 0 à 1.5 (0 = aucun flash). */
  flashes: number;
  /** Mode confort : moins d'éléments, mouvements ralentis, jamais de flash. */
  reduced: boolean;
  /** Profil : automatique, concert dynamique, hard forcé ou désactivé. */
  hard: HardMode;
  /** Coupe instantanément toute la lumière : écran noir tant que c'est actif. */
  blackout: boolean;
  /**
   * Graine de soirée optionnelle (#281) : absente, le show est strictement
   * déterministe. Fournie, elle est normalisée par le cœur (`normalizeEveningSeed`)
   * et ne change que motifs, strobes et variations.
   */
  eveningSeed?: number;
}

export const DEFAULT_SETTINGS: RenderSettings = {
  intensity: 1,
  flashes: 0.9,
  reduced: false,
  hard: "auto",
  blackout: false,
};
