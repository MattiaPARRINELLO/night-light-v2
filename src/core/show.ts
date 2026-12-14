import type { Analysis, HardMode, PhraseMeasures, Point, Section } from "../types";
import {
  GRID_CONFIDENCE_THRESHOLD,
  gridPhraseStarts,
  gridPositionAt,
  snapToGrid,
  usableGrid,
} from "./grid";
import { buildEndingPlan, chorusRanges, type EndingPlan } from "./lyrics";
import { clamp01, hash01, hashString, lowerBoundNumbers, sampleAt } from "./series";
import {
  detectRestWindows,
  detectWithdrawals,
  type RestWindow,
  type WithdrawalCue,
  type WithdrawalMoment,
} from "./rests";
import { buildShowScore, MIN_VARIATION_SPAN, type ShowScore } from "./score";

export {
  measureBoundaries,
  restCueAt,
  type RestCue,
  type RestSource,
  type RestWindow,
  type WithdrawalCue,
  type WithdrawalTarget,
} from "./rests";

export type FamilyId =
  | "beams"
  | "tunnel"
  | "particles"
  | "waves"
  | "grid"
  | "rings"
  | "shutters"
  | "bars"
  | "spiral"
  | "spots"
  | "mirror"
  | "parade"
  | "crossfire"
  | "curtain"
  | "burst"
  | "gobos"
  | "pendule"
  | "couronne"
  | "pluie"
  | "portique"
  | "etoile"
  | "vortex"
  | "lyre"
  | "mandala"
  | "treillis"
  | "rideaux"
  // Scénographie de concert : trois familles ajoutées ensemble, pour que le
  // pont, les lyres suspendues et les barres LED restent cohérents dans le
  // plan de spectacle. Toute nouvelle famille doit aussi figurer dans
  // FAMILY_LABELS et dans l'un des réservoirs ci-dessous.
  | "lyres-suspendues"
  | "barres-led"
  | "pont-concert"
  | "lyres-poursuite"
  | "lyres-duo"
  | "lyres-eventail"
  // Lyres cinématiques du mode concert : plusieurs étages de têtes, pour
  // remplir la scène sans lasers ni artifices de rave.
  | "lyres-cathedrale"
  | "lyres-orbitale"
  | "lyres-rideau"
  | "lyres-aurore"
  | "lyres-helice"
  | "lyres-tunnel"
  | "lyres-diagonale"
  | "lyres-respiration"
  | "lyres-zigzag"
  | "lyres-cascade"
  | "lyres-colisee"
  | "lyres-arena"
  // Autres dispositions de plateau : au sol, en échelles latérales, en arche
  // suspendue ou en traversées horizontales.
  | "lyres-sol"
  | "lyres-laterales"
  | "lyres-arche"
  | "lyres-traversees"
  // Autres lumières de scène du mode concert : PAR wash, découpes, tours,
  // rampe, barres de projecteurs et poursuites croisées.
  | "par-wash"
  | "decoupes"
  | "tours-lumiere"
  | "rampe-facade"
  | "barres-projecteurs"
  | "poursuites-croisees"
  | "croisements-lateraux";

/**
 * Rôle d'une scène dans la dramaturgie du concert.
 *
 * Il ne remplace pas l'humeur : il dit ce que fait la lumière. Une scène
 * `refrain` ouvre les lyres en ballyhoo, un `drop` les fait converger, une
 * `montee` déploie l'éventail et les barres LED en vague.
 */
export type SceneRole = "intro" | "couplet" | "refrain" | "montee" | "drop" | "finale";

/**
 * Configuration du plateau déployée par un drop.
 *
 * Chaque valeur correspond à une famille de concert complète (voir
 * `DROP_PLATEAU_FAMILIES`) : le drop ne réutilise plus le même pont d'un impact
 * à l'autre, il change de scène. C'est le premier axe de diversité, celui qui
 * se voit immédiatement.
 */
export type DropPlateau =
  | "pont"
  | "rideau"
  | "tunnel"
  | "diagonale"
  | "zigzag"
  | "helice"
  | "orbite"
  | "colisee"
  | "cascade";

/** Orientation des lyres pendant un drop. */
export type DropLyres =
  | "convergence"
  | "croisee"
  | "eventail"
  | "croix"
  | "helice"
  | "tunnel"
  | "diagonale"
  | "zigzag"
  | "respiration"
  | "pluie";
/** Comportement des barres LED pendant un drop. */
export type DropBarres = "onde" | "rideau" | "alterne";
/** Motif de la barre de blinders pendant un drop. */
export type DropBlinders = "tous" | "un-sur-deux" | "un-sur-quatre" | "chenillard";
/** Motif du stroboscope plein écran pendant un drop. */
export type DropStrobes = "aucun" | "simple" | "double" | "cascade";
/** Couleur de l'impact : pôle du morceau, blanc ou dégradé bicolore. */
export type DropHue = "accent" | "contraste" | "blanc" | "bicolore";

/**
 * Signature d'un drop : six choix tirés du morceau, pas du rôle seul.
 *
 * Deux drops ne doivent pas se ressembler, même quand ils tombent à quelques
 * secondes d'intervalle. La signature est calculée dans `buildShowPlan` à
 * partir de la graine, du rang du drop et de la force de la montée, puis
 * consommée par le rendu (`concert-rig.ts`, `render.ts`).
 *
 * 9 plateaux × 10 gestes de lyres × 3 barres × 4 blinders × 4 strobes ×
 * 4 teintes = 17 280 combinaisons.
 */
export interface DropSignature {
  /** Scène complète déployée par l'impact (famille de concert). */
  plateau: DropPlateau;
  lyres: DropLyres;
  barres: DropBarres;
  blinders: DropBlinders;
  strobes: DropStrobes;
  hue: DropHue;
  /** Rang de l'impact dans le morceau, 0 pour le premier. */
  rank?: number;
  /** Force de l'impact, 0..1. */
  strength?: number;
}

/** Origine d'un thème de refrain : structure musicale ou paroles. */
export type RefrainSource = "section" | "paroles";

/** Motif d'arrangement d'une occurrence de refrain. */
export type RefrainArrangement = "exposition" | "montee" | "dense" | "nue";

/**
 * Identité d'un refrain, tenue d'une occurrence à l'autre.
 *
 * Compromis assumé : la famille signature et la teinte restent identiques pour
 * que le public reconnaisse le refrain, tandis que l'arrangement (et la
 * variante et l'intensité qui en découlent) évolue à chaque occurrence. Deux
 * refrains se ressemblent donc sans être une copie figée.
 */
export interface RefrainTheme {
  /** Clé stable du matériau : groupe de sections ou refrain chanté. */
  key: string;
  /** Origine de la détection : section musicale ou paroles. */
  source: RefrainSource;
  /** Famille signature, commune à toutes les occurrences. */
  family: FamilyId;
  /** Teinte principale, commune à toutes les occurrences. */
  hue: number;
  /** Rang de l'occurrence dans le morceau (1 = exposition). */
  occurrence: number;
  /** Arrangement propre à cette occurrence. */
  arrangement: RefrainArrangement;
}

export const REFRAIN_ARRANGEMENT_LABELS: Record<RefrainArrangement, string> = {
  exposition: "exposition",
  montee: "montée",
  dense: "dense",
  nue: "nue",
};

/**
 * Arrangement d'une occurrence de refrain.
 *
 * L'exposition est sobre, la deuxième occurrence monte, puis on alterne une
 * version dense et une version plus nue. La règle ne dépend que du rang, donc
 * reste pure et lisible sans connaître les autres occurrences.
 */
export function refrainArrangementFor(occurrence: number): RefrainArrangement {
  if (!Number.isFinite(occurrence) || occurrence <= 1) return "exposition";
  if (occurrence === 2) return "montee";
  return occurrence % 2 === 1 ? "dense" : "nue";
}

/** Multiplicateur d'intensité appliqué à l'arrangement d'un refrain. */
const REFRAIN_ARRANGEMENT_INTENSITY: Record<RefrainArrangement, number> = {
  exposition: 0.94,
  montee: 1,
  dense: 1.06,
  nue: 0.86,
};

export const SCENE_ROLE_LABELS: Record<SceneRole, string> = {
  intro: "introduction",
  couplet: "couplet",
  refrain: "refrain",
  montee: "montée",
  drop: "impact",
  finale: "finale",
};

export interface Scene {
  index: number;
  start: number;
  end: number;
  family: FamilyId;
  /** Famille qui surgit au milieu de la phrase, pour casser la répétition. */
  variant: FamilyId;
  /** Couche de fond, toujours présente mais discrète. */
  backdrop: FamilyId;
  palette: Palette;
  /** Intensité propre de la scène, 0..1. */
  intensity: number;
  /** Durée du fondu d'entrée, en secondes. */
  fadeIn: number;
  /** Durée du fondu de sortie, en secondes. */
  fadeOut: number;
  /**
   * Intensité du voile lumineux de calme, 0..1 (0 hors humeur calme).
   *
   * C'est un paramètre de scène, pas une constante du rendu : le rendu se
   * contente de peindre le voile avec cette valeur. Le mode réduit reçoit une
   * valeur plus basse (plafond de luminance).
   */
  calmGlow?: number;
  /** Fondu d'entrée du voile calme, en secondes (au moins une mesure). */
  calmFadeSec?: number;
  /** Durée de la légère montée de voile avant la reprise, en secondes. */
  calmRiseSec?: number;
  /** Caractère de la scène qui pilote les réactions aux impacts. */
  mood: Mood;
  /** Rôle dramaturgique : pilote les cinématiques de concert. */
  role: SceneRole;
  /** Signature du drop ; absente sur les scènes qui n'en sont pas. */
  drop?: DropSignature;
  /** Thème et arrangement du refrain ; absent hors refrain. */
  refrain?: RefrainTheme;
  /** Clé du groupe musical répété, quand la section en porte un. */
  group?: string;
  /** Ce qui, dans le morceau, a déclenché ce changement d'ambiance. */
  reason: SceneReason;
}

/**
 * Ce qui a produit une frontière de scène.
 *
 * `beat` n'est pas un vestige : c'est la coupure de sécurité sur le temps fort
 * quand aucun événement musical (section, impact, cycle retenu) ne tombe dans
 * `MAX_SCENE_SPAN`. `finale` marque la dernière scène non terminée par un drop.
 */
export type SceneReason = "section" | "build" | "drop" | "cycle" | "beat" | "ouverture" | "finale";

export const SCENE_REASON_LABELS: Record<SceneReason, string> = {
  section: "nouveau passage",
  build: "impact de la montée",
  drop: "reprise de la production",
  cycle: "retour du cycle",
  beat: "nouvelle mesure",
  ouverture: "début du morceau",
  finale: "fin du morceau",
};

export type Mood = "calme" | "pulse" | "explosif" | "aerien" | "sombre";

/**
 * Profil esthétique d'un morceau, décidé une fois pour tout le plan.
 *
 * `standard` garde l'identité historique : palettes franches, familles
 * mélangées, respiration entre les scènes. `dynamic` est le profil concert :
 * la scène reste presque toujours occupée par les lyres et les projecteurs,
 * avec des strobes plus faciles à déclencher et une énergie générale plus
 * haute, sans la noirceur du hard. `hard` réserve un vocabulaire plus sombre et
 * plus tranchant aux morceaux de rap agressif (trap, phonk, type « PTSD ») :
 * palette rouge/glacée, familles de stroboscope, coupes plus courtes. Le profil
 * ne remplace pas l'humeur de scène : il colore tout le plan.
 */
export type ShowProfile = "standard" | "dynamic" | "hard";

export interface Palette {
  name: string;
  /** Teinte dominante, 0..360. */
  hue: number;
  /**
   * Teinte complémentaire, pour les sources secondaires : les projecteurs n'ont
   * pas à être tous de la même couleur, et une complémentaire fait vivre un
   * faisceau sur deux sans jamais jurer avec le reste.
   */
  accent: number;
  /** Écart entre teintes primaire et secondaire, en degrés. */
  spread: number;
  /** Saturation, 0..1. */
  saturation: number;
  /** Luminosité, 0..1. */
  lightness: number;
  /** Troisième couleur du morceau, quand la palette en compte trois. */
  tertiary?: number;
}

export interface ShowPlan {
  duration: number;
  /** Graine d'identité du morceau : palette, thèmes et structure. */
  seed: number;
  /**
   * Graine de soirée explicite, quand elle a été fournie (#281).
   *
   * Absente par défaut : le plan reste strictement déterministe, identique
   * bit à bit à la même analyse. Fournie, elle ne touche ni la palette, ni les
   * thèmes, ni les bornes des scènes : seuls les motifs, les rythmes de strobe
   * et les variations d'écran changent.
   */
  eveningSeed?: number;
  /**
   * Graine effective des motifs, dérivée de `seed` et de `eveningSeed`.
   *
   * Absente quand aucune graine de soirée n'est fournie : les consommateurs
   * retombent alors sur `seed`, ce qui garde le comportement historique.
   */
  motifSeed?: number;
  /**
   * Clé de palette du morceau, quand elle a été fournie (voir
   * `ShowPlanOptions.colorKey`).
   *
   * Elle vit avec le plan : une reconstruction (réglage, bascule de profil)
   * réutilise la clé du plan reconstruit, jamais celle d'un morceau détecté
   * entre-temps.
   */
  colorKey?: string;
  scenes: Scene[];
  /** Profil esthétique du morceau : standard, concert dynamique ou hard. */
  profile: ShowProfile;
  /** Fenêtre analysée disponible ; absente pour une analyse complète. */
  coverage?: [number, number];
  /**
   * Phase de queue : fenêtre de tenue, d'extinction et de noir final.
   * Optionnelle pour les plans construits hors `buildShowPlan`.
   */
  ending?: EndingPlan;
  /** Barres de mesure détectées dans le morceau, en secondes. */
  barStarts: number[];
  /** Fenêtres de repos planifiées, de 1 à 4 mesures, alignées sur la grille. */
  rests: RestWindow[];
  /** Retraits planifiés avant les principaux impacts et refrains. */
  withdrawals: WithdrawalCue[];
  /**
   * Partition de cues et d'intentions projetée depuis les scènes (#270).
   * Optionnelle pour les plans construits hors `buildShowPlan`.
   */
  score?: ShowScore;
  /**
   * Attaques aiguës précalculées (charleston, cymbales), en secondes.
   * Le rendu en tire une enveloppe `hat` sans recalculer la courbe à chaque
   * image. Absent sur un plan construit hors analyse.
   */
  highAttacks?: number[];
  /** Attaques de médium précalculées (caisse claire), en secondes. */
  midAttacks?: number[];
  /**
   * Identité colorée du morceau, choisie une fois et tenue du premier au
   * dernier plan : c'est elle que suit toute la salle.
   */
  track: TrackPalette;
  /**
   * Couche de fond commune à toutes les scènes : l'élément qui reste à l'écran
   * quand tout le reste change, donc ce qui rend les changements de scène
   * presque imperceptibles.
   */
  backdrop: FamilyId;
}

/** Palette d'un morceau : une à trois couleurs, tenues du début à la fin. */
export interface TrackPalette {
  name: string;
  hue: number;
  accent: number;
  spread: number;
  /** Toutes les couleurs du morceau, dans l'ordre : 1, 2 ou 3 teintes. */
  colors?: number[];
}

export const FAMILY_LABELS: Record<FamilyId, string> = {
  beams: "faisceaux",
  tunnel: "tunnel",
  particles: "particules",
  waves: "vagues",
  grid: "grille",
  rings: "anneaux",
  shutters: "volets",
  bars: "barres",
  spiral: "spirale",
  spots: "projecteurs",
  mirror: "miroirs",
  parade: "défilé",
  crossfire: "tirs croisés",
  curtain: "rideau de lumière",
  burst: "rayonnement",
  gobos: "formes projetées",
  pendule: "pendules",
  couronne: "couronne",
  pluie: "pluie de lumière",
  portique: "portique",
  etoile: "étoile",
  vortex: "vortex",
  lyre: "lyres",
  mandala: "rosace",
  treillis: "treillis",
  rideaux: "double rideau",
  "lyres-suspendues": "lyres suspendues",
  "barres-led": "barres LED",
  "pont-concert": "pont concert",
  "lyres-poursuite": "lyres en poursuite",
  "lyres-duo": "lyres et barres en duo",
  "lyres-eventail": "éventail de lyres",
  "lyres-cathedrale": "cathédrale de lyres",
  "lyres-orbitale": "lyres orbitales",
  "lyres-rideau": "rideau de lyres",
  "lyres-aurore": "aurore de lyres",
  "lyres-helice": "hélice de lyres",
  "lyres-tunnel": "tunnel de lyres",
  "lyres-diagonale": "balayage diagonal",
  "lyres-respiration": "respiration de lyres",
  "lyres-zigzag": "zigzag de lyres",
  "lyres-cascade": "cascade de lyres",
  "lyres-colisee": "colisée de lyres",
  "lyres-arena": "arène de lyres",
  "lyres-sol": "lyres au sol",
  "lyres-laterales": "lyres latérales",
  "lyres-arche": "arche de lyres",
  "lyres-traversees": "lyres en traversée",
  "par-wash": "PAR wash",
  decoupes: "découpes",
  "tours-lumiere": "tours lumière",
  "rampe-facade": "rampe de façade",
  "barres-projecteurs": "barres de projecteurs",
  "poursuites-croisees": "poursuites croisées",
  "croisements-lateraux": "croisements latéraux",
};

export const MOOD_LABELS: Record<Mood, string> = {
  calme: "ambiance calme",
  pulse: "pulsé",
  explosif: "explosif",
  aerien: "aérien",
  sombre: "sombre",
};

/** Familles posées, pour les passages sans percussion marquée. */
export const CALM_FAMILIES: FamilyId[] = ["waves", "tunnel", "particles", "rings", "spiral", "pluie"];
/** Familles qui suivent le rythme, pour les passages cadencés. */
export const RHYTHMIC_FAMILIES: FamilyId[] = [
  "bars",
  "beams",
  "grid",
  "shutters",
  "tunnel",
  "spots",
  "mirror",
  "parade",
  "crossfire",
  "curtain",
  "burst",
  "gobos",
  "pendule",
  "couronne",
  "pluie",
  "portique",
  "etoile",
  "vortex",
  "lyre",
  "mandala",
  "treillis",
  "rideaux",
  "lyres-suspendues",
  "barres-led",
  "pont-concert",
  "lyres-poursuite",
  "lyres-duo",
  "lyres-eventail",
  "lyres-cathedrale",
  "lyres-orbitale",
  "lyres-rideau",
  "lyres-aurore",
];
export const ENERGETIC_FAMILIES: FamilyId[] = [
  "beams",
  "spots",
  "spiral",
  "shutters",
  "bars",
  "grid",
  "mirror",
  "parade",
  "crossfire",
  "curtain",
  "burst",
  "gobos",
  "pendule",
  "couronne",
  "pluie",
  "portique",
  "etoile",
  "vortex",
  "lyre",
  "mandala",
  "treillis",
  "rideaux",
  "lyres-suspendues",
  "barres-led",
  "pont-concert",
  "lyres-poursuite",
  "lyres-duo",
  "lyres-eventail",
  "lyres-cathedrale",
  "lyres-orbitale",
  "lyres-rideau",
  "lyres-aurore",
];
/** Familles du plateau de concert (impact, refrain, montée). */
export const CONCERT_FAMILIES: FamilyId[] = [
  "lyres-suspendues",
  "barres-led",
  "pont-concert",
  "lyres-poursuite",
  "lyres-duo",
  "lyres-eventail",
  "lyres-cathedrale",
  "lyres-orbitale",
  "lyres-rideau",
  "lyres-aurore",
  "lyres-helice",
  "lyres-tunnel",
  "lyres-diagonale",
  "lyres-respiration",
  "lyres-zigzag",
  "lyres-cascade",
  "lyres-colisee",
  "lyres-arena",
  "lyres-sol",
  "lyres-laterales",
  "lyres-arche",
  "lyres-traversees",
  "par-wash",
  "decoupes",
  "tours-lumiere",
  "rampe-facade",
  "barres-projecteurs",
  "poursuites-croisees",
  "croisements-lateraux",
];
/** Familles de la branche « brillance » : passages clairs dans le spectre. */
export const BRIGHT_FAMILIES: FamilyId[] = [
  "particles",
  "spots",
  "spiral",
  "rings",
  "beams",
  "mirror",
  "parade",
];
/** Réservoir du mode réduit rythmé. */
export const REDUCED_RHYTHMIC_FAMILIES: FamilyId[] = ["beams", "waves", "rings", "particles"];

export const ALL_FAMILIES: FamilyId[] = [...CALM_FAMILIES, ...RHYTHMIC_FAMILIES];

/**
 * Réservoir du profil hard.
 *
 * Uniquement des familles qui découpent l'image et suivent le rythme : barres,
 * volets, tirs croisés, rayons, maillages, poursuites de lyres. Aucune nappe
 * pastel ni figure ronde : le profil doit se lire comme un mur de lumière
 * agressif, pas comme une soirée lounge plus sombre.
 */
export const HARD_FAMILIES: FamilyId[] = [
  "shutters",
  "bars",
  "grid",
  "crossfire",
  "burst",
  "treillis",
  "vortex",
  "rideaux",
  "portique",
  "pendule",
  "lyres-poursuite",
  "barres-led",
  "lyres-duo",
];

/**
 * Fonds compatibles avec le profil hard.
 *
 * Le fond est permanent : il ne doit donc pas ramollir les scènes dures. Une
 * grille, un tunnel ou des vagues très lentes tiennent l'écran sans distraire.
 */
export const HARD_BACKDROPS: FamilyId[] = ["grid", "tunnel", "waves"];

/**
 * Réservoir du profil concert dynamique.
 *
 * Uniquement le plateau de lyres et ses variantes cinématiques : lyres
 * suspendues, barres LED, pont, poursuite, duo, éventail, cathédrale, orbitales,
 * rideau et aurore. Aucun laser, confetti, CO2 ni nappe calme : le concert est
 * une accumulation de têtes mobiles, pas une rave.
 */
export const DYNAMIC_FAMILIES: FamilyId[] = [...CONCERT_FAMILIES];

/**
 * Formations réservées aux refrains et aux montées en concert.
 *
 * Ce sont de vraies scènes de plateau (lyres, pont, barres LED), pas un simple
 * lavage fixe : le refrain doit se lire comme un moment de concert, alors que
 * les nappes de façade et les découpes restent des accompagnements de couplet.
 */
const CONCERT_REFRAIN_FAMILIES: FamilyId[] = CONCERT_FAMILIES.filter(
  (family) =>
    family.startsWith("lyres") || family === "pont-concert" || family === "barres-led",
);

/**
 * Branche de l'arbre de décision de `familyFor`.
 *
 * Le nom de la branche est une donnée d'instrumentation : il est exporté pour
 * que le rapport de mesure (`tests/support/plan_report.ts`) lise exactement le
 * même arbre que la production, sans recopie de seuils.
 */
export const FAMILY_BRANCHES = [
  "reduit-calme",
  "reduit-rythmique",
  "refrain",
  "montee",
  "drop",
  "calme",
  "concert",
  "hard",
  "brillance",
  "densite",
  "energie",
  "general",
] as const;
export type FamilyBranch = (typeof FAMILY_BRANCHES)[number];

/** Réservoir associé à chaque branche. */
export const FAMILY_BRANCH_RESERVOIRS: Record<FamilyBranch, readonly FamilyId[]> = {
  "reduit-calme": CALM_FAMILIES,
  "reduit-rythmique": REDUCED_RHYTHMIC_FAMILIES,
  refrain: [
    "lyres-suspendues",
    "barres-led",
    "lyres-poursuite",
    "lyres-duo",
    "lyres-eventail",
  ],
  montee: ["barres-led"],
  drop: CONCERT_FAMILIES,
  calme: CALM_FAMILIES,
  concert: DYNAMIC_FAMILIES,
  hard: HARD_FAMILIES,
  brillance: BRIGHT_FAMILIES,
  densite: RHYTHMIC_FAMILIES,
  energie: ENERGETIC_FAMILIES,
  general: ALL_FAMILIES,
};

/**
 * Palettes de morceau.
 *
 * Le spectacle éclaire une salle de soirée, pas un musée : les teintes sont
 * franches et saturées, et chaque morceau garde la même identité d'un bout à
 * l'autre (voir `buildShowPlan`).
 */
const TRACK_PALETTES: Array<{ name: string; hue: number; accent: number; spread: number }> = [
  { name: "magenta-cyan", hue: 318, accent: 188, spread: 44 },
  { name: "ambre-azur", hue: 34, accent: 214, spread: 38 },
  { name: "émeraude-magenta", hue: 152, accent: 320, spread: 42 },
  { name: "azur-orange", hue: 212, accent: 26, spread: 40 },
  { name: "corail-turquoise", hue: 6, accent: 176, spread: 36 },
  { name: "violet-jaune", hue: 268, accent: 52, spread: 46 },
  { name: "cyan-rose", hue: 186, accent: 336, spread: 42 },
  { name: "jaune-bleu", hue: 48, accent: 222, spread: 40 },
];

/**
 * Teintes d'accent disponibles, indépendantes de la teinte principale.
 *
 * L'accent n'est pas figé par la palette du morceau : deux morceaux qui
 * partagent la même dominante peuvent recevoir une secondaire très différente.
 * L'accent reste écarté de la dominante pour rester lisible.
 */
const ACCENT_HUES = [8, 26, 52, 90, 140, 172, 196, 222, 268, 300, 336, 352];

function hueGap(a: number, b: number): number {
  return Math.abs((((a - b + 540) % 360) - 180));
}

/**
 * Clé stable d'un morceau pour la palette.
 *
 * Titre et artiste sont normalisés (casse, espaces) : le lecteur peut annoncer
 * « The Song » puis « the song », c'est le même morceau et donc la même
 * palette.
 */
export function trackColorKey(title: string, artist: string): string {
  const normalise = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, " ");
  const titre = normalise(title);
  if (titre === "") return "";
  return `${titre}|${normalise(artist)}`;
}

/** Accent du morceau, choisi à partir de la graine et écarté de la dominante. */
function pickTrackAccent(hue: number, seed: number): number {
  const candidats = ACCENT_HUES.filter((accent) => hueGap(accent, hue) >= 55);
  const pool = candidats.length > 0 ? candidats : ACCENT_HUES;
  return pool[Math.floor(hash01(seed * 29 + 17) * pool.length)] ?? (hue + 140) % 360;
}

/** Troisième teinte, écartée des deux premières. */
function pickTrackTertiary(hue: number, accent: number, seed: number): number {
  const candidats = ACCENT_HUES.filter(
    (candidate) => hueGap(candidate, hue) >= 55 && hueGap(candidate, accent) >= 30,
  );
  const pool = candidats.length > 0 ? candidats : ACCENT_HUES;
  return pool[Math.floor(hash01(seed * 53 + 7) * pool.length)] ?? (accent + 120) % 360;
}

/**
 * Couleurs du morceau : une, deux ou trois teintes, tirées de la graine.
 *
 * Le tirage ne dépend que du morceau (durée, tempo, nombre de temps), donc deux
 * lectures donnent exactement la même palette, quel que soit le profil choisi.
 */
function pickTrackColors(hue: number, seed: number): number[] {
  const count = 1 + Math.floor(hash01(seed * 71 + 13) * 3);
  const accent = pickTrackAccent(hue, seed);
  if (count <= 1) return [hue];
  if (count === 2) return [hue, accent];
  return [hue, accent, pickTrackTertiary(hue, accent, seed)];
}

/** Teintes de scènes voisines jamais à moins de `MIN_HUE_STEP` degrés. */
const MIN_HUE_STEP = 34;
/**
 * Marge du budget de couleur partagée avec le rendu, en degrés.
 *
 * Le rendu peut dériver la teinte de la scène (impact, variation) : la marge
 * garantit que cette dérive ne fait pas sortir de l'identité du morceau.
 */
export const HUE_BUDGET_MARGIN_DEG = 12;

/**
 * Écart minimal effectif entre deux scènes voisines.
 *
 * Sur un morceau à faible `spread`, exiger 34° forcerait à sortir du budget de
 * couleur : l'écart s'efface alors à 90 % du spread. C'est l'écart qui gagne
 * sur le clamp quand les deux s'opposent, en changeant d'ancre si besoin.
 */
export function minHueStepEff(spread: number): number {
  return Math.min(MIN_HUE_STEP, spread * 0.9);
}
/**
 * Mesures par cycle « vers ». La métrique détectée décide du nombre de temps
 * par mesure : sans elle, un 3/4 se décalait d'un temps à chaque cycle et les
 * scènes tombaient à contre-temps.
 */
const BARS_PER_CYCLE = 4;
/** Longueur minimale d'une scène, en secondes. */
const MIN_SCENE_SPAN = 5;
/**
 * Tolérance de recalage d'un cue critique (drop, impact), exprimée en temps.
 *
 * Un quart de temps (125 ms à 120 BPM, 94 ms à 160 BPM) suffit à absorber
 * l'imprécision de détection sans jamais décaler un impact audible. Les
 * frontières de section, moins critiques pour la synchronisation, gardent une
 * demi-mesure.
 */
export const CUE_SNAP_TOLERANCE_BEATS = 0.25;
/**
 * Mesures du profil hard, sur les fenêtres fortes du morceau.
 *
 * Les bandes `bass` et `high` sont normalisées indépendamment par l'analyseur :
 * comparer leurs valeurs absolues n'a pas de sens. En revanche, un mix de rap
 * sombre tient ses basses près du maximum pendant que les aigus ne montent que
 * par éclats (hats, cymbales). L'écart médian `bass − high` sur les fenêtres
 * fortes capture donc bien « mur de 808 » contre « mix clair et équilibré ».
 */
export interface HardnessMetrics {
  /** Médiane d'énergie des fenêtres fortes, 0..1. */
  energy: number;
  /** Médiane des basses sur ces fenêtres, 0..1. */
  bass: number;
  /** Médiane des aigus sur ces fenêtres, 0..1. */
  high: number;
  /** Écart médian basses − aigus, -1..1. */
  bassDominance: number;
  /** Part des fenêtres fortes sous le plafond de brillance, 0..1. */
  darkShare: number;
}

/** Énergie minimale d'une fenêtre pour peser dans le profil hard. */
export const HARD_LOUD_FLOOR = 0.45;
/** Énergie médiane minimale du morceau pour être candidat. */
export const HARD_MIN_ENERGY = 0.7;
/** Écart médian basses − aigus au-delà duquel le mix est franchement sombre. */
export const HARD_BASS_DOMINANCE = 0.3;
/** Part minimale de fenêtres sombres parmi les fenêtres fortes. */
export const HARD_DARK_SHARE = 0.5;
/** Plafond d'aigus d'une fenêtre « sombre ». */
export const HARD_BRIGHTNESS_CEILING = 0.3;

/**
 * Mesure le profil hard d'une analyse.
 *
 * Fonction pure : même analyse ⇒ mêmes mesures. Les fenêtres sont échantillonnées
 * toutes les 0,5 s pour rester indépendantes de la fréquence des courbes.
 */
export function hardnessMetrics(analysis: Analysis): HardnessMetrics {
  const step = 0.5;
  const energies: number[] = [];
  const basses: number[] = [];
  const highs: number[] = [];
  for (let time = 0; time <= analysis.duration; time += step) {
    const energy = sampleAt(analysis.energy, time);
    if (energy < HARD_LOUD_FLOOR) continue;
    energies.push(energy);
    basses.push(sampleAt(analysis.bass, time));
    highs.push(sampleAt(analysis.high, time));
  }
  if (energies.length === 0) {
    return { energy: 0, bass: 0, high: 0, bassDominance: 0, darkShare: 0 };
  }
  const energy = quantile(energies, 0.5);
  const bass = quantile(basses, 0.5);
  const high = quantile(highs, 0.5);
  const darkShare = highs.filter((value) => value <= HARD_BRIGHTNESS_CEILING).length / highs.length;
  return { energy, bass, high, bassDominance: bass - high, darkShare };
}

/** Détecte automatiquement un profil hard à partir de l'analyse seule. */
export function detectShowProfile(analysis: Analysis): ShowProfile {
  const metrics = hardnessMetrics(analysis);
  return metrics.energy >= HARD_MIN_ENERGY &&
    metrics.bassDominance >= HARD_BASS_DOMINANCE &&
    metrics.darkShare >= HARD_DARK_SHARE
    ? "hard"
    : "standard";
}

/** Résout le profil selon le réglage utilisateur : auto, concert, forcé ou désactivé. */
export function resolveShowProfile(analysis: Analysis, mode: HardMode = "auto"): ShowProfile {
  if (mode === "on") return "hard";
  if (mode === "dynamic") return "dynamic";
  if (mode === "off") return "standard";
  return detectShowProfile(analysis);
}

/**
 * Seuils de l'arbre de décision de `familyFor`.
 *
 * `brightness`, `density` et `energy` sont mesurés sur l'intervalle de la scène
 * (voir `caractereAt`). Les valeurs d'origine (0,62 / 2,2 / 0,60) avaient été
 * calibrées quand `brightness` était une **somme** saturée à ~1 : depuis son
 * passage en moyenne (échelle réelle 0..1, médiane du corpus ≈ 0,19), il faut
 * les relire sur l'histogramme du corpus (tests/support/make_corpus.py) :
 *
 * - brillance : médiane 0,19, p90 0,32, max 0,71 → 0,30 garde la branche pour
 *   les passages réellement clairs (~12 % du corpus). Alternative : 0,35.
 * - densité : médiane 5,1 attaques/s, p75 5,3 → 5,2 ne garde que les passages
 *   les plus denses (~9 %). Alternative : 4,0 (~35 %), qui étouffe la branche
 *   énergie.
 * - énergie : inchangée (0,62) : elle sépare nettement les deux modes du
 *   corpus (médiane 0,72, aucune scène entre 0,55 et 0,68).
 */
export const BRIGHTNESS_THRESHOLD = 0.3;
export const DENSITY_THRESHOLD = 5.2;
export const ENERGY_THRESHOLD = 0.62;
export const CALM_ENERGY_THRESHOLD = 0.22;
/** Densité sous laquelle le mode réduit reste dans les familles calmes. */
export const REDUCED_DENSITY_THRESHOLD = 0.6;
/** Énergie sous laquelle une scène est franchement calme (humeur). */
export const MOOD_CALM_ENERGY_THRESHOLD = 0.3;

/** Métrique validée : 3 ou 4, avec 4 comme hypothèse par défaut. */
export function meterOf(analysis: Analysis): 3 | 4 {
  return analysis.meter === 3 ? 3 : 4;
}

/** Nombre de temps par cycle « vers » (quatre mesures de la métrique). */
export function cycleBeats(analysis: Analysis): number {
  return meterOf(analysis) * BARS_PER_CYCLE;
}

export interface Caractere {
  energy: number;
  density: number;
  brightness: number;
}

/** Caractère d'un intervalle : énergie, densité d'attaques, brillance spectrale. */
export function caractereAt(analysis: Analysis, start: number, end: number): Caractere {
  const span = Math.max(end - start, 1e-6);
  const energies: number[] = [];
  const highs: number[] = [];
  for (const [time, value] of analysis.energy) {
    if (time >= start && time <= end) energies.push(value);
  }
  for (const [time, value] of analysis.high) {
    if (time >= start && time <= end) highs.push(value);
  }
  const onsets = analysis.onsets.filter((onset) => onset >= start && onset < end).length;
  return {
    energy: energies.length > 0 ? energies.reduce((sum, value) => sum + value, 0) / energies.length : 0.3,
    density: onsets / span,
    // Moyenne et non somme : `high` est déjà une courbe 0..1 à 20 Hz. Une
    // somme sur une fenêtre de 8 s valait ~1 quel que soit le morceau, donc
    // la branche « brillance » était toujours prise. Une fenêtre vide retombe
    // sur le milieu de l'échelle, comme pour l'énergie.
    brightness:
      highs.length > 0 ? clamp01(highs.reduce((sum, value) => sum + value, 0) / highs.length) : 0.5,
  };
}

/**
 * Une frontière de cycle n'est retenue que si le caractère change vraiment.
 *
 * Sans ce filtre, 85 % des frontières réelles étaient des retours de cycle :
 * la lumière changeait au métronome, pas au rythme de la musique. Les écarts
 * sont calibrés sur le corpus réel (voir le rapport de la vague 1).
 */
export const CYCLE_ENERGY_DELTA = 0.3;
export const CYCLE_DENSITY_DELTA = 3.0;
export const CYCLE_BRIGHTNESS_DELTA = 0.22;
/** Fenêtre de comparaison de part et d'autre d'une frontière de cycle. */
export const CYCLE_COMPARE_WINDOW = 4;
/**
 * Durée maximale d'une scène, en secondes.
 *
 * Même quand le caractère ne change pas, une scène ne doit pas durer une
 * minute sur un morceau qui évolue : au-delà de 12 s, on coupe sur le temps
 * fort le plus proche (raison `beat`) ou sur le cycle suivant s'il est déjà
 * retenu. 12 s est la valeur qui tient la médiane réelle dans la fenêtre
 * 8–20 s tout en laissant une nappe respirer deux mesures.
 */
export const MAX_SCENE_SPAN = 12;

/**
 * Barres de mesure : temps forts tous les `cycleBeats`, et temps forts seuls
 * en dernier recours. C'est la grille rythmique sur laquelle le spectacle
 * pourra accrocher ses changements.
 */
export function barStarts(analysis: Analysis): number[] {
  // Grille fiable : les débuts de phrase de 4 mesures sont déjà calés sur le
  // downbeat estimé (et non sur le premier temps fort détecté, qui peut être
  // une levée).
  const phraseStarts = gridPhraseStarts(analysis, "4");
  if (phraseStarts.length > 0) return phraseStarts;
  const beats = analysis.beats;
  const beatPeriod = analysis.beatPeriod > 0 ? analysis.beatPeriod : 0.5;
  const cycle = cycleBeats(analysis);
  const step = beatPeriod * cycle;
  if (beats.length === 0 || step <= 0) {
    // Aucun temps fort détecté : on retombe sur une grille régulière pour que le
    // spectacle ait quand même des repères.
    const regular: number[] = [];
    for (let t = 0; t < analysis.duration; t += step > 0 ? step : 8) regular.push(t);
    return regular;
  }
  const out: number[] = [];
  for (let index = 0; index < beats.length; index += cycle) {
    const beat = beats[index];
    if (beat !== undefined) out.push(beat);
  }
  return out.length > 0 ? out : beats.filter((_, index) => index % cycle === 0);
}

/**
 * Débuts de phrases de `measures` mesures (4, 8 ou 16) sur la grille estimée.
 *
 * Sans grille fiable, on retombe proprement sur l'ancienne grille : ses
 * repères sont déjà des phrases de 4 mesures, dont on ne garde qu'un sur deux
 * pour les phrases de 8 et un sur quatre pour celles de 16.
 */
export function phraseStarts(analysis: Analysis, measures: PhraseMeasures = "4"): number[] {
  const fromGrid = gridPhraseStarts(analysis, measures);
  if (fromGrid.length > 0) return fromGrid;
  const bars = barStarts(analysis);
  const level = measures === "16" ? 4 : measures === "8" ? 2 : 1;
  return bars.filter((_, index) => index % level === 0);
}

/** Confiance de la grille pour un niveau de phrase, 0 sans grille fiable. */
export function phraseConfidence(analysis: Analysis, measures: PhraseMeasures = "4"): number {
  const grid = usableGrid(analysis);
  if (grid === null) return 0;
  const value = grid.phraseConfidence?.[measures];
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(1, value))
    : grid.confidence;
}

export { GRID_CONFIDENCE_THRESHOLD };

/**
 * Position d'un instant dans la grille musicale : mesure, temps et phrase.
 *
 * `barStarts` marque un repère toutes les quatre mesures, c'est donc un début
 * de phrase. On compte les temps forts réels depuis ce repère, ce qui garde la
 * grille juste même si la détection dérive légèrement, et on retombe sur une
 * grille régulière quand l'analyse ne fournit pas de temps forts.
 */
export interface MusicalGrid {
  /** Nombre de temps par mesure : 3 ou 4. */
  meterBeats: number;
  /** Numéro de la mesure depuis le début du morceau. */
  barIndex: number;
  /** Temps dans la mesure courante, 0..meterBeats-1. */
  beatInBar: number;
  /** Numéro de la phrase courante (quatre mesures). */
  phraseIndex: number;
  /** Temps dans la phrase courante, 0..phraseBeats-1. */
  beatInPhrase: number;
  /** Nombre de temps d'une phrase (meterBeats × 4). */
  phraseBeats: number;
}

/** Grille musicale à l'instant `t`, pure et sûre même sans analyse. */
export function musicalGridAt(plan: ShowPlan, analysis: Analysis, t: number): MusicalGrid {
  return gridPositionAt(plan.barStarts, analysis, t);
}

/** Seuils de détection d'une attaque sur une courbe de bande. */
export interface BandAttackOptions {
  /** Montée minimale entre deux échantillons, 0..1. */
  rise: number;
  /** Valeur minimale pour retenir une attaque, 0..1. */
  floor: number;
  /** Écart minimal entre deux attaques, en secondes. */
  gap: number;
}

/** Détection des charlestons et cymbales dans la courbe d'aigus. */
export const HAT_ATTACKS: BandAttackOptions = { rise: 0.07, floor: 0.12, gap: 0.08 };
/** Détection des caisses claires dans la courbe de médiums. */
export const SNARE_ATTACKS: BandAttackOptions = { rise: 0.05, floor: 0.1, gap: 0.12 };
/** Constante de décroissance de l'enveloppe des aigus, en secondes. */
export const HAT_DECAY_SEC = 0.09;
/** Constante de décroissance de l'enveloppe de caisse claire, en secondes. */
export const SNARE_DECAY_SEC = 0.14;

/**
 * Attaques d'une courbe de bande, précalculées une fois par morceau.
 *
 * Une attaque est le sommet d'une montée franche au-dessus du plancher, puis on
 * attend un recul avant d'en accepter une autre et on impose un écart minimal.
 * Le résultat ne dépend que de la courbe : même analyse, mêmes attaques.
 */
export function bandAttacks(
  points: readonly Point[],
  options: BandAttackOptions = HAT_ATTACKS,
): number[] {
  const out: number[] = [];
  let last = Number.NEGATIVE_INFINITY;
  let rising = false;
  let peak = 0;
  let peakTime = 0;
  const close = (): void => {
    if (rising && peakTime - last >= options.gap) {
      out.push(peakTime);
      last = peakTime;
    }
    rising = false;
    peak = 0;
  };
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    if (previous === undefined || current === undefined) continue;
    const [time, value] = current;
    if (value >= options.floor && value - previous[1] >= options.rise) {
      if (!rising) {
        rising = true;
        peak = value;
        peakTime = time;
      } else if (value > peak) {
        peak = value;
        peakTime = time;
      }
    } else if (rising && value < peak) {
      close();
    }
  }
  close();
  return out;
}

/** Enveloppe d'un transitoire : âge en secondes et intensité 0..1. */
export interface TransientEnvelope {
  age: number;
  envelope: number;
}

/**
 * Enveloppe du dernier transitoire à ou avant `t`.
 *
 * Aucun état n'est conservé : tout se recalcule depuis la liste précalculée et
 * le temps, donc une pause ou un retour en arrière redonne la même image.
 */
export function transientAt(attacks: number[], t: number, decaySec: number): TransientEnvelope {
  if (attacks.length === 0 || !Number.isFinite(t)) return { age: Infinity, envelope: 0 };
  const index = lowerBoundNumbers(attacks, t);
  if (index < 0) return { age: Infinity, envelope: 0 };
  const age = Math.max(0, t - attacks[index]!);
  return { age, envelope: Math.exp(-age / Math.max(decaySec, 0.001)) };
}

/**
 * Permutation déterministe d'un réservoir, dérivée de la graine.
 *
 * Fisher-Yates avec `hash01` : aucun `Math.random`, donc deux lectures du même
 * morceau donnent exactement la même suite. On parcourt ensuite la permutation
 * en séquence au lieu de prendre `list[tour % longueur]`, qui ne dépendait que
 * du rang et ignorait complètement la graine.
 */
function permuteFamilies(list: readonly FamilyId[], seed: number): FamilyId[] {
  const out = [...list];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const other = Math.floor(hash01(seed + index * 7919.17) * (index + 1));
    const current = out[index]!;
    out[index] = out[other]!;
    out[other] = current;
  }
  return out;
}

/**
 * Famille tirée dans un réservoir pour le rang `turn`.
 *
 * La suite suit la permutation de la graine, en sautant les familles
 * `excluded` (les scènes précédentes). Si le réservoir est entièrement exclu,
 * on retombe sur le premier élément de la permutation : le plan reste défini.
 */
function pickFamily(
  list: readonly FamilyId[],
  seed: number,
  turn: number,
  excluded: readonly FamilyId[] = [],
  used?: ReadonlyMap<FamilyId, number>,
): FamilyId {
  const order = permuteFamilies(list, seed + list.length * 104_729);
  const start = ((Math.floor(turn) % order.length) + order.length) % order.length;
  // L'appelant place toujours la couche de fond en tête : elle ne doit jamais
  // devenir la famille principale. Les scènes précédentes suivent, et
  // l'avant-dernière n'est écartée que sur les réservoirs assez grands — sur
  // une liste de trois ou quatre, trois exclusions tueraient le tirage.
  const blocked = excluded.slice(0, order.length >= 5 ? 3 : 2);
  const candidates: FamilyId[] = [];
  for (let step = 0; step < order.length; step += 1) {
    const candidate = order[(start + step) % order.length]!;
    if (!blocked.includes(candidate)) candidates.push(candidate);
  }
  if (candidates.length === 0) return order[start] ?? list[0] ?? "beams";
  if (used === undefined) return candidates[0]!;
  // Couverture : à égalité de rareté, l'ordre de la permutation décide. Un
  // morceau découpé en moins de scènes doit quand même passer par toutes les
  // familles de son réservoir avant d'en répéter une.
  let best = candidates[0]!;
  let bestCount = used.get(best) ?? 0;
  for (const candidate of candidates.slice(1)) {
    const count = used.get(candidate) ?? 0;
    if (count < bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Branche de `familyFor` pour un caractère, un rôle et un mode donnés.
 *
 * `concertDrop` dit qu'un impact déploie le plateau : c'est une décision du
 * plan (`role === "drop"` hors mode réduit), pas du caractère de la scène.
 * Aucun seuil n'est recopié ailleurs : le rapport de mesure appelle cette
 * fonction, donc il ne peut pas diverger de la production.
 */
export function familyBranchFor(
  caractere: Caractere,
  reduced: boolean,
  role: SceneRole,
  concertDrop = false,
  calm?: boolean,
  hard = false,
  dynamic = false,
): FamilyBranch {
  const { energy, density, brightness } = caractere;
  if (reduced) {
    if (energy < CALM_ENERGY_THRESHOLD) return "reduit-calme";
    if (density < REDUCED_DENSITY_THRESHOLD) return "reduit-calme";
    return "reduit-rythmique";
  }
  if (dynamic) return "concert";
  if (concertDrop) return "drop";
  // Orchestration par rôle : un refrain alterne lyres et barres LED, une
  // montée déploie franchement la vague des barres.
  if (role === "refrain") return "refrain";
  if (role === "montee") return "montee";
  // L'humeur finale fait foi : une scène lissée en « calme » par l'hystérésis
  // reste dans un réservoir calme, même si son énergie frôle le seuil.
  if (calm ?? energy < CALM_ENERGY_THRESHOLD) return "calme";
  // Le profil hard prend le pas sur la brillance : c'est le morceau entier qui
  // est sombre, pas une scène plus claire que les autres.
  if (hard) return "hard";
  if (brightness > BRIGHTNESS_THRESHOLD) return "brillance";
  if (density > DENSITY_THRESHOLD) return "densite";
  if (energy > ENERGY_THRESHOLD) return "energie";
  return "general";
}

/**
 * Famille déduite du caractère musical.
 *
 * Le rôle de la scène choisit la famille de concert : ballyhoo des lyres en
 * refrain, vague des barres en montée. Les autres rôles gardent les réservoirs
 * historiques, où les trois familles concert restent disponibles. Le tirage
 * dans un réservoir est déterministe (permutation de la graine) et exclut les
 * familles des scènes précédentes : deux scènes voisines ne se ressemblent pas.
 */
export function familyFor(
  caractere: Caractere,
  reduced: boolean,
  seed: number,
  turn: number,
  role: SceneRole,
  excluded: readonly FamilyId[] = [],
  calm?: boolean,
  used?: ReadonlyMap<FamilyId, number>,
  hard = false,
  dynamic = false,
): FamilyId {
  const branch = familyBranchFor(caractere, reduced, role, false, calm, hard, dynamic);
  if (branch === "refrain") {
    return pickFamily(FAMILY_BRANCH_RESERVOIRS.refrain, seed, turn, excluded, used);
  }
  if (branch === "montee") return "barres-led";
  return pickFamily(FAMILY_BRANCH_RESERVOIRS[branch], seed, turn, excluded, used);
}

/**
 * Rôle dramaturgique d'une scène.
 *
 * La fin d'une montée est toujours un `drop`, même si elle tombe au milieu d'un
 * refrain : c'est l'impact qui commande la lumière à cet instant. Les sections
 * identifiées par le serveur (intro, couplet, refrain, outro) gardent ensuite
 * leur rôle du début à la fin.
 */
function roleFor(
  section: Section | null,
  reason: SceneReason,
  index: number,
  dramaturgy: boolean,
  refrainChante = false,
): SceneRole {
  if (reason === "build" || reason === "drop") return "drop";
  // Le refrain chanté est un signal local des paroles datées : il prime sur
  // un rôle de couplet, même quand la structure musicale ne classe pas la
  // section refrain.
  if (refrainChante) return "refrain";
  if (dramaturgy) {
    if (section?.kind === "intro") return "intro";
    if (section?.kind === "refrain") return "refrain";
    if (section?.kind === "couplet") return "couplet";
    if (section?.kind === "outro") return "finale";
    if (section?.kind === "pont") return "montee";
    if (section?.label === "montee") return "montee";
    if (section?.label === "descente" || section?.label === "silence") return "finale";
  }
  if (reason === "ouverture" || index === 0) return "intro";
  return "couplet";
}

const DROP_PLATEAUX: readonly DropPlateau[] = [
  "pont",
  "rideau",
  "tunnel",
  "diagonale",
  "zigzag",
  "helice",
  "orbite",
  "colisee",
  "cascade",
];
const DROP_LYRES: readonly DropLyres[] = [
  "convergence",
  "croisee",
  "eventail",
  "croix",
  "helice",
  "tunnel",
  "diagonale",
  "zigzag",
  "respiration",
  "pluie",
];
const DROP_BARRES: readonly DropBarres[] = ["onde", "rideau", "alterne"];
const DROP_BLINDERS: readonly DropBlinders[] = ["tous", "un-sur-deux", "un-sur-quatre", "chenillard"];
const DROP_STROBES: readonly DropStrobes[] = ["aucun", "simple", "double", "cascade"];
const DROP_HUES: readonly DropHue[] = ["accent", "contraste", "blanc", "bicolore"];

/**
 * Famille de concert déployée par chaque configuration de plateau.
 *
 * Toutes sont des familles pleines (`CONCERT_FAMILIES`) : un impact montre
 * toujours une scène habitée, jamais une simple nappe. Le choix varie en
 * revanche fortement d'un drop au suivant.
 */
export const DROP_PLATEAU_FAMILIES: Record<DropPlateau, FamilyId> = {
  pont: "pont-concert",
  rideau: "lyres-rideau",
  tunnel: "lyres-tunnel",
  diagonale: "lyres-diagonale",
  zigzag: "lyres-zigzag",
  helice: "lyres-helice",
  orbite: "lyres-orbitale",
  colisee: "lyres-colisee",
  cascade: "lyres-cascade",
};

/** Nombre d'essais avant d'accepter une signature déjà jouée. */
const MAX_DROP_ATTEMPTS = 256;

/**
 * Signature déterministe d'un drop.
 *
 * Chaque axe est tiré d'un hachage indépendant : une même tentative ne produit
 * donc pas deux axes corrélés (tous les plateaux « cathédrale » avec le même
 * geste de lyres, par exemple). `attempt` sert uniquement à écarter une
 * combinaison déjà utilisée par un drop trop proche : le résultat reste une
 * fonction pure de ses arguments.
 */
export function dropSignature(
  seed: number,
  rank: number,
  strength: number,
  attempt = 0,
): DropSignature {
  const base = hashString(`${seed}|drop|${rank}|${strength.toFixed(3)}|${attempt}`);
  const pick = <T,>(values: readonly T[], salt: string): T =>
    values[Math.floor(hash01(hashString(`${base}|${salt}`)) * values.length)] ?? values[0]!;
  return {
    plateau: pick(DROP_PLATEAUX, "plateau"),
    lyres: pick(DROP_LYRES, "lyres"),
    barres: pick(DROP_BARRES, "barres"),
    blinders: pick(DROP_BLINDERS, "blinders"),
    strobes: pick(DROP_STROBES, "strobes"),
    hue: pick(DROP_HUES, "hue"),
    rank,
    strength: clamp01(strength),
  };
}

/**
 * Signature de drop à la graine de soirée : la forme du plateau, des lyres et
 * du strobe suit la graine des motifs, mais la teinte reste celle du morceau
 * pour ne pas déplacer sa palette.
 */
function dropSignatureForMotif(
  identitySeed: number,
  motifSeed: number,
  rank: number,
  strength: number,
  attempt: number,
  varyMotif: boolean,
): DropSignature {
  if (!varyMotif) return dropSignature(identitySeed, rank, strength, attempt);
  const candidate = dropSignature(motifSeed, rank, strength, attempt);
  const hue = dropSignature(identitySeed, rank, strength, attempt).hue;
  return { ...candidate, hue };
}

/** Clé stable d'une signature, pour garantir l'unicité dans un plan et la lire dans les rapports. */
export function dropSignatureKey(signature: DropSignature): string {
  return `${signature.plateau}/${signature.lyres}/${signature.barres}/${signature.blinders}/${signature.strobes}/${signature.hue}`;
}

/**
 * Saturation d'une humeur. Le spectacle doit éclairer une salle : les passages
 * forts sont franchement saturés, les passages calmes se permettent une couleur
 * plus retenue (mais jamais grise — c'est une soirée, pas un aquarium).
 */
function paletteSaturation(mood: Mood, hard = false, dynamic = false): number {
  if (hard && mood !== "calme" && mood !== "sombre") return 1;
  if (dynamic && mood !== "calme" && mood !== "sombre") return 0.98;
  if (mood === "sombre") return 0.55;
  // Calme lumineux : une salle éclairée en pastel, pas un aquarium gris. La
  // saturation baisse (pastel) mais la lumière reste franche.
  if (mood === "calme") return 0.45;
  if (mood === "aerien") return 0.8;
  if (mood === "explosif") return 0.96;
  if (mood === "pulse") return 0.9;
  return 0.84;
}

/**
 * Luminosité d'une humeur. Les moments forts montent près du blanc — c'est ce
 * qui « allume la salle » — et les passages calmes s'éclairent par le voile de
 * scène (`calmGlow`), sans jamais devenir un plein blanc.
 */
function paletteLightness(mood: Mood, hard = false, dynamic = false): number {
  if (mood === "sombre") return 0.38;
  if (mood === "calme") return 0.58;
  if (mood === "aerien") return 0.62;
  // Le mode rave cherche le néon : saturation maximale, mais une luminosité
  // moyenne plutôt que pastel. À 0,6 de lightness, une teinte HSL garde toute
  // sa chroma au lieu de virer au blanc.
  if (hard && mood === "explosif") return 0.64;
  if (hard && mood === "pulse") return 0.58;
  // Profil concert : plus lumineux qu'un fond noir, mais assez bas pour que la
  // couleur reste saturée sur les faisceaux au lieu de virer au blanc.
  if (dynamic && mood === "explosif") return 0.56;
  if (dynamic && mood === "pulse") return 0.54;
  if (mood === "explosif") return 0.76;
  if (mood === "pulse") return 0.68;
  return 0.6;
}

/**
 * Seuil de brillance de l'humeur aérienne.
 *
 * Recalibré sur le corpus réel **hors scènes de drop** (chantier humeur) : la
 * médiane de brillance y vaut 0,244 et le p70 0,392. 0,40 réserve « aérien »
 * aux passages réellement clairs (~2 % des scènes) ; plus bas, les scènes
 * modérément lumineuses basculeraient en aérien et « pulse » disparaîtrait.
 * L'ancien 0,09 (calibré sur une échelle faussée) rendait aérien presque tout
 * ce qui n'était ni calme ni explosif.
 */
export const MOOD_BRIGHTNESS_THRESHOLD = 0.4;

/**
 * Plancher absolu de l'humeur explosive.
 *
 * L'énergie relative au morceau (quantile) suffit à répartir les humeurs, mais
 * un morceau entièrement calme ne doit pas devenir explosif à son pic : en
 * dessous de ce plancher, aucune scène n'est explosive, quel que soit son rang.
 * 0,62 est l'ancien seuil absolu, conservé comme garde-fou.
 */
export const MOOD_EXPLOSIVE_FLOOR = 0.62;
/** Quantile d'énergie du morceau au-dessus duquel une scène est explosive. */
export const MOOD_EXPLOSIVE_QUANTILE = 0.68;
/**
 * Plafond absolu de l'humeur calme.
 *
 * Le rang dans le morceau décide du calme (une scène plus douce que les autres
 * l'est), mais une scène reste « calme » seulement sous ce plafond : un morceau
 * fort de bout en bout n'a pas de passage calme simplement parce qu'il est le
 * moins fort du lot.
 */
export const MOOD_CALM_ENERGY_CEILING = 0.62;
/** Quantile d'énergie du morceau sous lequel une scène est calme. */
export const MOOD_CALM_QUANTILE = 0.4;
/**
 * Écart d'énergie sous lequel deux scènes voisines gardent la même humeur.
 *
 * Sans cette marge, deux scènes quasi identiques (écart de bruit sur la mesure
 * d'énergie) pouvaient basculer d'humeur de part et d'autre d'un seuil. Le
 * lissage ne s'applique qu'aux humeurs déduites du caractère : un impact de
 * montée ou un refrain forcé n'est jamais absorbé.
 */
export const MOOD_HYSTERESIS_ENERGY_GAP = 0.05;

/** Seuils d'énergie effectifs d'un morceau, résolus par ses scènes. */
export interface MoodThresholds {
  explosive: number;
  calm: number;
}

/** Bornes absolues historiques : utilisées seules par `moodFor`. */
export const DEFAULT_MOOD_THRESHOLDS: MoodThresholds = {
  explosive: ENERGY_THRESHOLD,
  calm: MOOD_CALM_ENERGY_THRESHOLD,
};

/** Percentile par interpolation linéaire (même définition que le rapport). */
function quantile(values: readonly number[], ratio: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const position = (sorted.length - 1) * ratio;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  const a = sorted[low] ?? 0;
  const b = sorted[high] ?? a;
  return a + (b - a) * (position - low);
}

/**
 * Seuils d'humeur d'un morceau, à partir de l'énergie de ses scènes.
 *
 * Fonction pure et déterministe : la même liste d'énergies donne les mêmes
 * bornes. Le rapport de mesure l'appelle avec les mêmes intervalles que le plan
 * (les scènes produites), donc il ne peut pas diverger des humeurs réelles.
 */
export function moodThresholdsFor(energies: readonly number[]): MoodThresholds {
  return {
    explosive: Math.max(MOOD_EXPLOSIVE_FLOOR, quantile(energies, MOOD_EXPLOSIVE_QUANTILE)),
    calm: Math.min(MOOD_CALM_ENERGY_CEILING, quantile(energies, MOOD_CALM_QUANTILE)),
  };
}

/**
 * Branche de `moodFor` (overrides du site d'appel compris).
 *
 * Exportée pour l'instrumentation, comme `familyBranchFor` : le rapport
 * recompte l'humeur avec le même arbre que la production.
 */
export const MOOD_BRANCHES = [
  "build-explosif",
  "refrain-explosif",
  "silence-sombre",
  "montee-pulse",
  "energie-explosif",
  "calme",
  "brillance-aerien",
  "pulse",
] as const;
export type MoodBranch = (typeof MOOD_BRANCHES)[number];

/** Humeur produite par chaque branche. */
export const MOOD_OF_BRANCH: Record<MoodBranch, Mood> = {
  "build-explosif": "explosif",
  "refrain-explosif": "explosif",
  "silence-sombre": "sombre",
  "montee-pulse": "pulse",
  "energie-explosif": "explosif",
  calme: "calme",
  "brillance-aerien": "aerien",
  pulse: "pulse",
};

export function moodBranchFor(
  reason: SceneReason,
  section: Section | null,
  caractere: Caractere,
  reduced: boolean,
  thresholds: MoodThresholds = DEFAULT_MOOD_THRESHOLDS,
  dramaturgy = false,
  refrainChante = false,
): MoodBranch {
  if (reason === "build" || reason === "drop") return "build-explosif";
  if (!reduced && (refrainChante || (dramaturgy && section?.kind === "refrain"))) {
    return "refrain-explosif";
  }
  const label = section?.label ?? "intense";
  if (dramaturgy && label === "silence") return "silence-sombre";
  if (dramaturgy && label === "montee") return "montee-pulse";
  if (caractere.energy > thresholds.explosive) return "energie-explosif";
  if (caractere.energy <= thresholds.calm) return "calme";
  if (caractere.brightness > MOOD_BRIGHTNESS_THRESHOLD) return "brillance-aerien";
  return "pulse";
}

/** Humeur d'une scène : overrides (impact, refrain) puis caractère musical. */
export function moodForScene(
  reason: SceneReason,
  section: Section | null,
  caractere: Caractere,
  reduced: boolean,
  thresholds: MoodThresholds = DEFAULT_MOOD_THRESHOLDS,
  dramaturgy = false,
  refrainChante = false,
): Mood {
  return MOOD_OF_BRANCH[
    moodBranchFor(reason, section, caractere, reduced, thresholds, dramaturgy, refrainChante)
  ];
}

/** Segment mesuré avant décision d'humeur (instrumentation et production). */
export interface MoodSegment {
  reason: SceneReason;
  section: Section | null;
  caractere: Caractere;
  /** Refrain détecté par les paroles hors section refrain classée. */
  refrainChante?: boolean;
}

/**
 * Humeurs de tous les segments d'un morceau, lissage d'hystérésis compris.
 *
 * Fonction partagée par le plan et le rapport : les deux appliquent exactement
 * la même séquence, donc aucune divergence possible. Les humeurs forcées
 * (impact de montée, refrain hors mode réduit) ne sont ni absorbées ni
 * propagées.
 */
export function resolveMoods(
  segments: readonly MoodSegment[],
  reduced: boolean,
  thresholds: MoodThresholds,
  dramaturgy = false,
): Mood[] {
  const base = segments.map((segment) =>
    moodForScene(
      segment.reason,
      segment.section,
      segment.caractere,
      reduced,
      thresholds,
      dramaturgy,
      segment.refrainChante === true,
    ),
  );
  const moods = [...base];
  const adjusted = Array.from({ length: base.length }, () => false);
  const forced = (segment: MoodSegment) =>
    segment.reason === "build" ||
    segment.reason === "drop" ||
    (!reduced &&
      (segment.refrainChante === true || (dramaturgy && segment.section?.kind === "refrain")));
  for (let index = 1; index < segments.length; index += 1) {
    const current = segments[index]!;
    const previous = segments[index - 1]!;
    if (forced(current) || forced(previous)) continue;
    if (base[index] === base[index - 1]) continue;
    // Le lissage ne se propage pas : une scène déjà alignée sur sa voisine ne
    // fige pas la suivante. Sans cette garde, une rampe douce (écart < 0,05 à
    // chaque pas) resterait sur la même humeur du début à la fin.
    if (adjusted[index - 1] === true) continue;
    if (
      Math.abs(current.caractere.energy - previous.caractere.energy) <
      MOOD_HYSTERESIS_ENERGY_GAP
    ) {
      moods[index] = moods[index - 1]!;
      adjusted[index] = true;
    }
  }
  return moods;
}

/** Humeur absolue historique : sans le rang dans le morceau. */
export function moodFor(caractere: Caractere, label: string): Mood {
  if (label === "silence") return "sombre";
  if (label === "montee") return "pulse";
  if (caractere.energy > ENERGY_THRESHOLD) return "explosif";
  // Un passage vraiment calme reste sombre : c'est le creux qui rend l'impact
  // lisible, et ça repose la salle entre deux montées. L'aérien est réservé aux
  // passages modérés mais clairs dans le spectre.
  if (caractere.energy < MOOD_CALM_ENERGY_THRESHOLD) return "calme";
  if (caractere.brightness > MOOD_BRIGHTNESS_THRESHOLD) return "aerien";
  return "pulse";
}

function moodIntensity(mood: Mood, energy: number): number {
  switch (mood) {
    case "explosif":
      return 0.78 + 0.22 * energy;
    case "pulse":
      return 0.5 + 0.3 * energy;
    case "aerien":
      return 0.28 + 0.2 * energy;
    case "calme":
      // Un calme lumineux garde un peu de mouvement, sans jamais clignoter.
      return 0.34 + 0.2 * energy;
    case "sombre":
      return 0.1;
  }
}

/**
 * Le caractère change-t-il assez autour de `time` pour justifier une scène ?
 *
 * On compare une fenêtre avant et une fenêtre après la frontière. Le moindre
 * des trois écarts (énergie, densité, brillance) suffit : une nappe qui devient
 * soudain dense change de scène même si son énergie moyenne bouge peu.
 */
function cycleChangesCharacter(analysis: Analysis, time: number, lastKept: number): boolean {
  const beforeStart = Math.max(lastKept, time - CYCLE_COMPARE_WINDOW);
  const afterEnd = Math.min(analysis.duration, time + CYCLE_COMPARE_WINDOW);
  if (time - beforeStart < 1 || afterEnd - time < 1) return true;
  // Pas assez de mesures pour juger : on conserve la frontière plutôt que de
  // fusionner à l'aveugle. C'est ce qui garde la grille de secours utilisable
  // sur une analyse pauvre (courbes absentes ou très échantillonnées).
  const enough = (start: number, end: number) => {
    let energy = 0;
    let high = 0;
    for (const [sample] of analysis.energy) if (sample >= start && sample <= end) energy += 1;
    for (const [sample] of analysis.high) if (sample >= start && sample <= end) high += 1;
    return energy >= 2 && high >= 2;
  };
  if (!enough(beforeStart, time) || !enough(time, afterEnd)) return true;
  const before = caractereAt(analysis, beforeStart, time);
  const after = caractereAt(analysis, time, afterEnd);
  return (
    Math.abs(after.energy - before.energy) >= CYCLE_ENERGY_DELTA ||
    Math.abs(after.density - before.density) >= CYCLE_DENSITY_DELTA ||
    Math.abs(after.brightness - before.brightness) >= CYCLE_BRIGHTNESS_DELTA
  );
}

/**
 * Événements qui justifient un changement complet d'ambiance, triés dans le temps.
 *
 * Un changement de famille + palette n'arrive QUE sur l'un d'eux : rien ne se
 * déclenche « au hasard » au milieu d'un passage. Les frontières de section et
 * d'impact sont toujours conservées ; une frontière de cycle ne l'est que si le
 * caractère change. Le plafond `MAX_SCENE_SPAN` est ensuite tenu par une
 * coupure sur le temps fort (`beat`), jamais par un cycle arbitraire.
 */
function sceneBoundaries(analysis: Analysis): Array<{ time: number; reason: SceneReason; weight: number }> {
  const duration = Math.max(analysis.duration, 0.001);
  const grid = usableGrid(analysis);
  const barPeriod = grid !== null && grid.barPeriod > 0 ? grid.barPeriod : 0;
  const snapSection = (time: number): number => {
    if (grid === null || barPeriod <= 0 || time <= 0.01 || time >= duration - 0.01) return time;
    return snapToGrid(time, grid.bars, barPeriod * 0.5);
  };
  const snapCue = (time: number): number => {
    if (grid === null || barPeriod <= 0 || time <= 0.01 || time >= duration - 0.01) return time;
    const beatPeriod = analysis.beatPeriod > 0 ? analysis.beatPeriod : barPeriod / grid.meter;
    const tolerance = beatPeriod * CUE_SNAP_TOLERANCE_BEATS;
    // Un impact tombe sur une mesure s'il en est à un quart de temps, sinon
    // sur le temps fort le plus proche dans la même tolérance : le décalage
    // maximal reste borné à un quart de temps.
    const barSnapped = snapToGrid(time, grid.bars, tolerance);
    if (barSnapped !== time) return barSnapped;
    return snapToGrid(time, analysis.beats, tolerance);
  };
  const fixed: Array<{ time: number; reason: SceneReason; weight: number }> = [
    { time: 0, reason: "ouverture", weight: 1 },
    { time: duration, reason: "finale", weight: 0 },
  ];

  for (const section of analysis.sections) {
    fixed.push({
      time: snapSection(section.start),
      reason: "section",
      weight: section.label === "silence" ? 0.4 : 1,
    });
  }

  // Reprises de production détectées par l'analyseur (creux puis retour qui
  // tient). Elles passent avant les fins de montée : sur le rap, la montée se
  // termine souvent un ou deux temps avant la vraie reprise.
  for (const drop of analysis.drops ?? []) {
    fixed.push({ time: snapCue(drop.time), reason: "drop", weight: drop.strength });
  }

  // Les montées ne servent d'impact que si l'analyseur ne fournit pas de
  // reprise de production : sinon elles placent l'impact au début de la
  // montée, ou 1,5 à 2 s après la reprise (constat R1).
  if ((analysis.drops?.length ?? 0) === 0) {
    for (const build of analysis.builds) {
      fixed.push({ time: snapCue(build.end), reason: "build", weight: build.strength });
    }
  }

  const cycles: Array<{ time: number; reason: SceneReason; weight: number }> = [];
  for (const bar of barStarts(analysis)) {
    if (bar > 0.01 && bar < duration - 0.01) cycles.push({ time: bar, reason: "cycle", weight: 0.5 });
  }

  fixed.sort((left, right) => left.time - right.time);
  cycles.sort((left, right) => left.time - right.time);

  // Fusion des événements fixes entre eux, puis insertion des cycles retenus
  // dans l'ordre : c'est `lastKept` qui mesure la durée de la scène courante.
  const keptFixed: typeof fixed = [];
  for (const event of fixed) {
    const previous = keptFixed[keptFixed.length - 1];
    if (previous !== undefined && event.time - previous.time < MIN_SCENE_SPAN) {
      const score = (candidate: { weight: number; reason: SceneReason }) =>
        candidate.weight * (candidate.reason === "drop" ? 2.6 : candidate.reason === "build" ? 1.25 : 1);
      if (score(event) > score(previous)) keptFixed[keptFixed.length - 1] = event;
      continue;
    }
    keptFixed.push(event);
  }

  const events: typeof fixed = [];
  let lastKept = Number.NEGATIVE_INFINITY;
  let cycleIndex = 0;
  for (const event of keptFixed) {
    // Les cycles tombés avant cet événement fixe sont évalués dans l'ordre.
    while (cycleIndex < cycles.length && cycles[cycleIndex]!.time < event.time) {
      const cycle = cycles[cycleIndex]!;
      cycleIndex += 1;
      if (cycle.time - lastKept < MIN_SCENE_SPAN) continue;
      if (cycleChangesCharacter(analysis, cycle.time, lastKept)) {
        events.push(cycle);
        lastKept = cycle.time;
      }
    }
    events.push(event);
    lastKept = event.time;
  }

  // Deux événements à moins de MIN_SCENE_SPAN secondes d'écart n'en font qu'un :
  // on garde le plus marquant, sinon une scène durerait une fraction de seconde.
  const merged: typeof fixed = [];
  for (const event of events) {
    const previous = merged[merged.length - 1];
    if (previous !== undefined && event.time - previous.time < MIN_SCENE_SPAN) {
      // Les impacts de montée l'emportent : c'est le moment qu'on remarque le
      // plus dans un morceau, il mérite son changement d'ambiance.
      const score = (candidate: { weight: number; reason: SceneReason }) =>
        candidate.weight * (candidate.reason === "drop" ? 2.6 : candidate.reason === "build" ? 1.25 : 1);
      if (score(event) > score(previous)) {
        merged[merged.length - 1] = { time: event.time, reason: event.reason, weight: event.weight };
      }
      continue;
    }
    merged.push(event);
  }

  // Garde-fou de durée : si aucun événement ne tombe dans la limite (trous de
  // détection, section globale), on coupe sur le temps fort le plus proche. La
  // raison est `beat` : c'est une nouvelle mesure, pas un retour de cycle, et
  // c'est ce qui empêche une scène de durer une minute.
  const capped: typeof fixed = [];
  let previousTime = Number.NEGATIVE_INFINITY;
  for (const event of merged) {
    let anchor = previousTime;
    while (event.time - anchor > MAX_SCENE_SPAN + MIN_SCENE_SPAN) {
      const target = anchor + MAX_SCENE_SPAN;
      let time = target;
      for (const beat of analysis.beats) {
        if (beat > anchor + MIN_SCENE_SPAN && beat <= target) time = beat;
      }
      if (!(time > anchor + MIN_SCENE_SPAN)) break;
      capped.push({ time, reason: "beat", weight: 0.5 });
      anchor = time;
    }
    capped.push(event);
    previousTime = event.time;
  }
  return capped;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Écart signé le plus court entre deux teintes, dans ]-180, 180]. */
function hueDelta(from: number, to: number): number {
  return ((to - from + 540) % 360) - 180;
}

/**
 * Part minimale d'une scène couverte par un bloc de refrain chanté pour lui
 * appliquer le sous-cue. Même seuil que le serveur quand il reporte le refrain
 * des paroles sur les sections : on ne transforme pas un long couplet en
 * refrain à cause d'une ligne chantée isolée.
 */
const MIN_CHORUS_OVERLAP = 0.4;

/**
 * Bloc de refrain chanté qui recouvre le plus la scène, ou `-1`.
 *
 * Un bloc correspond à une occurrence (des lignes de refrain fusionnées quand
 * elles se suivent), ce qui donne le rang d'occurrence sans état accumulé.
 */
function chorusBlockAt(
  blocks: readonly (readonly [number, number])[],
  start: number,
  end: number,
): number {
  const span = end - start;
  if (span <= 0 || blocks.length === 0) return -1;
  let best = -1;
  let bestOverlap = 0;
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block === undefined) continue;
    const overlap = Math.min(end, block[1]) - Math.max(start, block[0]);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = index;
    }
  }
  return bestOverlap / span >= MIN_CHORUS_OVERLAP ? best : -1;
}

/** Options du plan de spectacle. */
export interface ShowPlanOptions {
  /**
   * Réveille la dramaturgie portée par les sections (intro, couplet, refrain,
   * montée, pont, outro) et les labels `montee` / `silence`.
   *
   * Désactivée par défaut : l'analyseur ne produit qu'une section globale, et
   * une étiquette globale ne doit jamais figer le rôle d'une scène locale. Le
   * code reste vivant, testé avec une analyse synthétique à sections, pour le
   * jour où le serveur rendra un vrai découpage.
   */
  dramaturgy?: boolean;
  /**
   * Profil : `auto` (détection sur le morceau), `dynamic` (concert, forcé),
   * `on` (rave forcé) ou `off` (standard). Par défaut `auto`.
   */
  hard?: HardMode;
  /**
   * Identité stable du morceau (`titre|artiste`), pour la palette seule.
   *
   * La graine du plan dépend de mesures d'analyse (durée, tempo, nombre de
   * temps) : une analyse rapide puis finale, ou un tempo estimé différemment
   * d'un téléchargement à l'autre, changeait la palette du même morceau. La
   * clé de couleur, elle, ne dépend que du morceau : celui-ci retrouve ses
   * couleurs à chaque lecture. Absente = la graine du plan fait foi.
   */
  colorKey?: string;
  /**
   * Graine de soirée optionnelle (#281).
   *
   * Une valeur finie mélange la graine des motifs, des rythmes de strobe et
   * des variations d'écran sans changer la palette, les thèmes ni la
   * structure. Absente ou non finie, le plan reste strictement déterministe.
   */
  eveningSeed?: number;
}

/** Plus grande graine de soirée acceptée. */
export const EVENING_SEED_MAX = 4294967295;

/**
 * Normalise une graine de soirée : entier fini dans [0, EVENING_SEED_MAX].
 *
 * `null`, `undefined` ou une valeur non finie donnent `undefined`, c'est à dire
 * le mode strictement déterministe par défaut. C'est la seule validation de la
 * graine : le cœur, le pont de contrôle et l'interface passent tous par ici.
 */
export function normalizeEveningSeed(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.min(EVENING_SEED_MAX, Math.round(value)));
}

/**
 * Compose le spectacle à partir de la structure du morceau.
 *
 * Chaque scène commence sur un **événement musical détecté** (changement de
 * section, fin de montée, retour de cycle, temps fort) et dure jusqu'au
 * suivant. Sa famille, son humeur et son intensité découlent du caractère de
 * l'intervalle — jamais d'un tirage au sort.
 *
 * Fonction pure : même analyse + même mode ⇒ même plan.
 */
export function buildShowPlan(
  analysis: Analysis,
  reduced: boolean,
  seedOverride?: number,
  options: ShowPlanOptions = {},
): ShowPlan {
  const eveningSeed = normalizeEveningSeed(options.eveningSeed);
  // Le plan d'identité sert de référence stable à la graine de soirée : les
  // thèmes gardent exactement la famille et la teinte qu'ils auraient sans
  // elle, même si les scènes précédentes tirent d'autres motifs.
  const reference =
    eveningSeed === undefined
      ? undefined
      : composeShowPlan(analysis, reduced, seedOverride, {
          ...options,
          eveningSeed: undefined,
        });
  const normalizedOptions =
    eveningSeed === undefined ? options : { ...options, eveningSeed };
  const plan = composeShowPlan(analysis, reduced, seedOverride, normalizedOptions, reference);
  return { ...plan, score: buildShowScore(plan, analysis, { reduced }) };
}

function composeShowPlan(
  analysis: Analysis,
  reduced: boolean,
  seedOverride: number | undefined,
  options: ShowPlanOptions,
  reference?: ShowPlan,
): ShowPlan {
  const dramaturgy = options.dramaturgy === true;
  // Le mode réduit est un mode de confort : il garde son vocabulaire calme,
  // même quand le réglage force le profil hard.
  const profile = reduced ? "standard" : resolveShowProfile(analysis, options.hard ?? "auto");
  const hard = profile === "hard";
  const dynamic = profile === "dynamic";
  const seed =
    seedOverride ??
    hashString(`${analysis.duration.toFixed(2)}|${analysis.tempo.toFixed(3)}|${analysis.beats.length}`);
  const eveningSeed = normalizeEveningSeed(options.eveningSeed);
  // Graine des motifs : identique à la graine du morceau par défaut, pour que
  // le plan reste le même bit à bit. Avec une graine de soirée explicite, elle
  // s'en écarte sans jamais toucher la palette ni les thèmes.
  const motifSeed =
    eveningSeed === undefined ? seed : hashString(`${seed}|soir|${eveningSeed}`);
  const duration = Math.max(analysis.duration, 0.001);
  const beatPeriod = analysis.beatPeriod > 0 ? analysis.beatPeriod : 0.5;
  const grid = usableGrid(analysis);
  /** Une mesure, pour les fondus du voile calme (au moins une mesure). */
  const measureSec = Math.max(
    1,
    grid !== null && grid.barPeriod > 0 ? grid.barPeriod : (analysis.meter ?? 4) * beatPeriod,
  );
  const gridFade = (seconds: number): number => {
    if (grid === null) return seconds;
    // Sur une grille fiable, un fondu se compte en croches de la mesure : il
    // reste calé sur les temps au lieu de tomber au milieu d'un temps.
    const step = Math.max(measureSec / 8, 0.05);
    return Math.min(measureSec, Math.max(step, Math.round(seconds / step) * step));
  };
  const events = sceneBoundaries(analysis);
  // Identité du morceau : tirée du morceau lui-même, donc stable d'une lecture à
  // l'autre, et tenue du premier au dernier plan. Le profil ne change jamais la
  // palette : un même morceau garde ses couleurs en standard, concert ou rave.
  // La clé de couleur, quand elle est fournie, vient du morceau (titre, artiste)
  // et non de l'analyse : c'est elle qui garantit la même palette à chaque
  // lecture, même si les mesures bougent entre deux analyses.
  const colorKey = options.colorKey?.trim() ?? "";
  const paletteSeed = colorKey === "" ? seed : hashString(colorKey);
  const baseTrack =
    TRACK_PALETTES[Math.floor(hash01(paletteSeed * 13 + 5) * TRACK_PALETTES.length)] ??
    TRACK_PALETTES[0]!;
  const colors = pickTrackColors(baseTrack.hue, paletteSeed);
  const track = {
    ...baseTrack,
    accent: colors[1] ?? colors[0]!,
    colors,
  };
  // Couche de fond commune à toutes les scènes : c'est l'élément qui reste à
  // l'écran quand tout le reste change, et qui fait qu'un changement de scène se
  // remarque à peine. Choisie une fois, tenue du début à la fin.
  // Un fond fait partie de l'écran du début à la fin : s'il anime une figure
  // centrée et pulsée (les anneaux), elle tourne en boucle pendant tout le
  // morceau et finit par gêner. Le fond se prend donc parmi les familles
  // calmes qui n'imposent pas cet effet de cercle permanent. Les profils hard et
  // concert gardent leurs propres fonds, déjà compatibles avec leurs scènes.
  const backdropFamilies = hard || dynamic
    ? HARD_BACKDROPS
    : CALM_FAMILIES.filter((family) => family !== "rings");
  const fond = backdropFamilies[Math.floor(hash01(seed * 31 + 7) * backdropFamilies.length)] ?? "waves";

  // Seuil conservateur côté plan : un groupe n'est réutilisé que s'il apparaît
  // sur au moins deux sections de l'analyse. Une analyse ancienne ou un groupe
  // isolé retombe ainsi sur le tirage normal, sans figer famille ni teinte.
  const groupCounts = new Map<string, number>();
  for (const section of analysis.sections) {
    const key = section.group?.trim() ?? "";
    if (key === "") continue;
    groupCounts.set(key, (groupCounts.get(key) ?? 0) + 1);
  }
  const repeatedGroups = new Set(
    [...groupCounts.entries()].filter(([, count]) => count >= 2).map(([key]) => key),
  );
  // Plages de refrain chanté d'après les paroles datées : elles servent de
  // sous-cue quand la structure musicale ne classe pas la section refrain.
  const chorusBlocks = chorusRanges(analysis.lyrics);

  const segments: Array<{
    event: (typeof events)[number];
    start: number;
    end: number;
    caractere: Caractere;
    section: Section | null;
    group: string;
    structureRefrain: boolean;
    refrainChante: boolean;
    refrainBlock: number;
  }> = [];
  for (let index = 0; index < events.length - 1; index += 1) {
    const event = events[index];
    const next = events[index + 1];
    if (event === undefined || next === undefined) continue;
    const start = clamp01(event.time / duration) * duration;
    // Les événements sont déjà espacés, mais on garde une garde-fou.
    const target = clamp01(next.time / duration) * duration;
    const end = target > start ? target : Math.min(start + MIN_SCENE_SPAN, duration);
    if (end <= start) continue;
    // Une section qui couvre tout le morceau est une étiquette **globale** :
    // elle ne doit jamais figer le rôle ni l'humeur d'une scène locale. On s'en
    // remet alors au caractère de l'intervalle et aux événements détectés.
    const section = localSectionAt(analysis, start);
    const rawGroup = section?.group?.trim() ?? "";
    const group = repeatedGroups.has(rawGroup) ? rawGroup : "";
    const structureRefrain = dramaturgy && section?.kind === "refrain";
    const refrainBlock = structureRefrain ? -1 : chorusBlockAt(chorusBlocks, start, end);
    const refrainChante = !structureRefrain && refrainBlock >= 0;
    segments.push({
      event,
      start,
      end,
      caractere: caractereAt(analysis, start, end),
      section,
      group,
      structureRefrain,
      refrainChante,
      refrainBlock,
    });
  }

  // L'humeur se calibre sur la distribution d'énergie **du morceau** : le rang
  // d'une scène décide, pas un seuil absolu tombé au milieu d'une zone peuplée.
  // Le plancher absolu empêche un morceau calme de devenir explosif à son pic.
  const thresholds = moodThresholdsFor(segments.map((segment) => segment.caractere.energy));
  const moods = resolveMoods(
    segments.map((segment) => ({
      reason: segment.event.reason,
      section: segment.section,
      caractere: segment.caractere,
      refrainChante: segment.refrainChante,
    })),
    reduced,
    thresholds,
    dramaturgy,
  );

  const scenes: Scene[] = [];
  // Mémoire par groupe de structure : deux sections du même matériau musical
  // (deux refrains, deux couplets) doivent se ressembler. On fige donc leur
  // famille et leur teinte à la première apparition et on les réutilise.
  const groupFamilies = new Map<string, FamilyId>();
  const groupHues = new Map<string, number>();
  // Identité des refrains : famille signature et teinte tenues d'une occurrence
  // à l'autre, arrangement variant par occurrence.
  const refrainFamilies = new Map<string, FamilyId>();
  const refrainHues = new Map<string, number>();
  const refrainOccurrenceCounts = new Map<string, number>();
  const refrainSectionOccurrences = new Map<string, number>();
  // Familles déjà affichées et leur nombre d'apparitions : le tirage privilégie
  // la plus rare, pour que toutes les familles sortent même sur un plan court.
  const familyUse = new Map<FamilyId, number>();
  // Familles rendues par les deux scènes précédentes : le tirage les exclut
  // pour qu'on ne voie jamais deux fois la même figure d'affilée.
  let previousFamily: FamilyId | undefined;
  let beforePreviousFamily: FamilyId | undefined;
  // Rang des drops et signatures déjà jouées : deux drops d'un même morceau,
  // a fortiori rapprochés, ne rejouent pas la même combinaison.
  let dropRank = 0;
  let previousDropPlateau: DropPlateau | undefined;
  const usedDropSignatures = new Set<string>();

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    const {
      event,
      start,
      end,
      caractere,
      section,
      group,
      structureRefrain,
      refrainChante,
      refrainBlock,
    } = segment;
    const grouped = group !== "";
    // Un refrain réclame de l'énergie : c'est là qu'on veut que la salle
    // s'allume. On lui impose l'humeur explosive, comme un impact de montée.
    const mood = moods[index]!;
    const turn = scenes.length;
    // Scène du plan d'identité au même rang : source stable des thèmes.
    const referenceScene = reference?.scenes[turn];
    const role = roleFor(section, event.reason, turn, dramaturgy, refrainChante);
    // Identité stable d'un groupe : sert de graine partout où il faut retrouver
    // la même famille ou la même teinte d'une occurrence à l'autre.
    const groupSeed = grouped ? hashString(`${seed}|${group}`) : 0;
    // Thème de refrain : même clé pour toutes les occurrences d'un même
    // refrain (groupe de sections ou refrain chanté), donc même famille
    // signature et même teinte. L'arrangement, lui, suit le rang d'occurrence.
    const themeKey =
      role === "refrain"
        ? structureRefrain
          ? grouped
            ? `groupe:${group}`
            : "section:refrain"
          : "paroles:refrain"
        : null;
    const themeSource: RefrainSource = structureRefrain ? "section" : "paroles";
    let themeOccurrence = 1;
    if (themeKey !== null) {
      if (structureRefrain && section !== null) {
        const given = section.occurrence ?? 0;
        if (Number.isFinite(given) && given >= 1) {
          themeOccurrence = given;
          refrainOccurrenceCounts.set(
            themeKey,
            Math.max(refrainOccurrenceCounts.get(themeKey) ?? 0, given),
          );
        } else {
          const sectionKey = `${themeKey}|${round3(section.start)}|${round3(section.end)}`;
          const known = refrainSectionOccurrences.get(sectionKey);
          if (known !== undefined) {
            themeOccurrence = known;
          } else {
            themeOccurrence = (refrainOccurrenceCounts.get(themeKey) ?? 0) + 1;
            refrainSectionOccurrences.set(sectionKey, themeOccurrence);
            refrainOccurrenceCounts.set(themeKey, themeOccurrence);
          }
        }
      } else if (refrainBlock >= 0) {
        themeOccurrence = refrainBlock + 1;
      }
    }
    const refrainArrangement =
      themeKey !== null ? refrainArrangementFor(themeOccurrence) : undefined;

    // Un impact déploie le plateau complet, quelle que soit la famille du
    // groupe : c'est le moment où la scène doit se lire comme un vrai concert.
    // On ne mémorise pas cette famille dans le groupe, sinon tout le refrain
    // resterait un pont concert.
    const concertRole = !reduced && role === "drop";
    const forceConcert =
      concertRole || (!reduced && dynamic && (role === "refrain" || role === "montee"));
    // Force de la montée qui a produit ce drop (0 pour un drop hors build).
    const strength =
      event.reason === "build" || event.reason === "drop" ? clamp01(event.weight) : 0;
    let signature: DropSignature | undefined;
    if (concertRole) {
      const rank = dropRank;
      // Deux drops ne partagent jamais leur signature dans un même plan. En
      // concert, le plateau change aussi à chaque impact : deux drops voisins
      // ne déploient pas la même scène, et l'impact ne reprend pas la famille
      // de la scène précédente (invariant P3).
      for (let attempt = 0; attempt < MAX_DROP_ATTEMPTS; attempt += 1) {
        const candidate = dropSignatureForMotif(
          seed,
          motifSeed,
          rank,
          strength,
          attempt,
          eveningSeed !== undefined,
        );
        if (usedDropSignatures.has(dropSignatureKey(candidate))) continue;
        if (dynamic && candidate.plateau === previousDropPlateau) continue;
        if (dynamic && DROP_PLATEAU_FAMILIES[candidate.plateau] === previousFamily) continue;
        signature = candidate;
        break;
      }
      // Plan démesuré (plus de 256 drops) : on accepte la première signature
      // plutôt que de boucler. Le cas ne se produit pas sur un morceau réel.
      signature ??= dropSignatureForMotif(
        seed,
        motifSeed,
        rank,
        strength,
        0,
        eveningSeed !== undefined,
      );
      usedDropSignatures.add(dropSignatureKey(signature));
      if (dynamic) previousDropPlateau = signature.plateau;
      dropRank += 1;
    }
    let family: FamilyId;
    const referenceTheme = referenceScene?.refrain;
    const referenceGroupFamily =
      referenceScene !== undefined &&
      referenceScene.group !== undefined &&
      referenceTheme === undefined
        ? referenceScene.family
        : undefined;
    const cachedThemeFamily =
      themeKey !== null
        ? (referenceTheme?.family ?? refrainFamilies.get(themeKey))
        : undefined;
    const cachedFamily = grouped
      ? (referenceGroupFamily ?? groupFamilies.get(group))
      : undefined;
    const excluded: FamilyId[] = [];
    if (previousFamily !== undefined) excluded.push(previousFamily);
    if (beforePreviousFamily !== undefined) excluded.push(beforePreviousFamily);
    const themeSeed = themeKey !== null ? hashString(`${seed}|refrain|${themeKey}`) : 0;
    if (cachedThemeFamily !== undefined) {
      // La famille signature d'un refrain prime sur les tirages par rang :
      // toutes ses occurrences déploient la même figure.
      family = cachedThemeFamily;
    } else if (forceConcert) {
      // Le plateau complet est réservé aux vrais impacts ; une montée plus
      // douce alterne lyres suspendues et barres LED. En profil concert, les
      // montées puisent dans tout le réservoir de scène ; un refrain garde sa
      // famille signature d'une occurrence à l'autre.
      if (concertRole && dynamic && signature !== undefined) {
        family = DROP_PLATEAU_FAMILIES[signature.plateau];
      } else if (concertRole) {
        family =
          strength >= 0.6
            ? "pont-concert"
            : dropRank % 2 === 1
              ? "lyres-suspendues"
              : "barres-led";
      } else if (dynamic) {
        family =
          themeKey !== null
            ? pickFamily(CONCERT_REFRAIN_FAMILIES, themeSeed, 0, [fond, ...excluded], familyUse)
            : pickFamily(CONCERT_REFRAIN_FAMILIES, motifSeed, turn, excluded, familyUse);
      } else {
        family = turn % 2 === 1 ? "lyres-suspendues" : "barres-led";
      }
    } else if (cachedFamily !== undefined) {
      // Un groupe est un matériau musical qui revient : il garde sa famille.
      family = cachedFamily;
    } else if (themeKey !== null) {
      // Première occurrence d'un refrain : on tire sa famille signature une
      // fois, puis on la retrouvera à chaque retour du thème.
      family = familyFor(
        caractere,
        reduced,
        themeSeed,
        Math.floor(hash01(themeSeed) * 997),
        role,
        [fond, ...excluded],
        mood === "calme",
        familyUse,
        hard,
        dynamic,
      );
    } else {
      // Le parcours de la permutation dépend du rang ; la graine fixe l'ordre.
      // Un groupe tire une fois, puis sa famille est mémorisée.
      family = grouped
        ? familyFor(
            caractere,
            reduced,
            groupSeed,
            Math.floor(hash01(groupSeed) * 997),
            role,
            [],
            mood === "calme",
            familyUse,
            hard,
            dynamic,
          )
        : familyFor(
            caractere,
            reduced,
            motifSeed,
            turn,
            role,
            [fond, ...excluded],
            mood === "calme",
            familyUse,
            hard,
            dynamic,
          );
      if (grouped) groupFamilies.set(group, family);
    }

    // La couche de fond est la même pour tout le morceau (voir `fond`) : si la
    // scène tombe dessus, elle prendrait sa place et il ne resterait aucun
    // élément commun avec les autres scènes. On reste dans la même classe — une
    // scène calme ne devient pas agitée pour autant.
    let principale = family;
    if (principale === fond) {
      const memeClasse = (hard ? HARD_FAMILIES : dynamic ? DYNAMIC_FAMILIES : CALM_FAMILIES).filter(
        (candidate) => candidate !== fond,
      );
      const pickSeed =
        grouped && themeKey === null
          ? hashString(`${seed}|${group}|fond`)
          : themeKey !== null
            ? hashString(`${seed}|refrain|${themeKey}|fond`)
            : motifSeed * 17 + turn;
      principale = memeClasse[Math.floor(hash01(pickSeed) * memeClasse.length)] ?? "waves";
    }
    if (themeKey !== null) refrainFamilies.set(themeKey, principale);

    const calm = CALM_FAMILIES.includes(family);
    const pool =
      hard && !calm
        ? HARD_FAMILIES
        : dynamic && !calm
          ? DYNAMIC_FAMILIES
          : calm
            ? ALL_FAMILIES
            : CALM_FAMILIES;
    let variantCandidate: FamilyId;
    if (themeKey !== null) {
      // L'arrangement change la figure secondaire à chaque occurrence, sans
      // toucher à la famille signature `principale`.
      const others = pool.filter((candidate) => candidate !== principale && candidate !== family);
      if (others.length === 0) {
        variantCandidate = principale;
      } else {
        const variantSeed = hashString(`${motifSeed}|refrain|${themeKey}|variante`);
        const base = Math.floor(hash01(variantSeed) * others.length);
        variantCandidate = others[(base + themeOccurrence - 1) % others.length] ?? principale;
      }
    } else {
      const others = pool.filter((candidate) => candidate !== family);
      variantCandidate =
        others[(turn + Math.floor(hash01(motifSeed * 7 + turn) * others.length)) % others.length] ??
        family;
    }
    // Une scène courte n'a pas de variation : `variant` répète alors la
    // famille principale, donc aucune seconde figure ne surgit. Le rendu
    // n'a pas besoin de connaître cette règle.
    const variation = end - start >= MIN_VARIATION_SPAN;

    // Ce que l'on vient réellement d'afficher : c'est cette famille, et pas
    // celle du réservoir avant substitution du fond, que la scène suivante
    // doit éviter.
    beforePreviousFamily = previousFamily;
    previousFamily = principale;
    familyUse.set(principale, (familyUse.get(principale) ?? 0) + 1);

    // La couleur secondaire reste un accent : elle est réservée aux vrais
    // impacts et aux refrains identifiés. Le reste du morceau tient sa couleur
    // principale, au lieu de changer de teinte à chaque scène énergique.
    const fort = role === "drop" || role === "refrain" || section?.kind === "refrain";
    const ancre =
      signature?.hue === "contraste"
        ? fort
          ? track.hue
          : track.accent
        : fort
          ? track.accent
          : track.hue;
    let hue: number;
    const cachedThemeHue =
      themeKey !== null
        ? (referenceTheme?.hue ?? refrainHues.get(themeKey))
        : undefined;
    const referenceGroupHue =
      referenceScene !== undefined &&
      referenceScene.group !== undefined &&
      referenceTheme === undefined
        ? referenceScene.palette.hue
        : undefined;
    const cachedHue = grouped
      ? (referenceGroupHue ?? groupHues.get(group))
      : undefined;
    if (cachedThemeHue !== undefined) {
      // L'identité d'un refrain prime : toutes ses occurrences partagent la
      // même teinte.
      hue = cachedThemeHue;
    } else if (cachedHue !== undefined) {
      // L'identité d'un groupe prime : deux passages portent la même teinte.
      hue = cachedHue;
    } else {
      // En concert, les scènes hors impact alternent les couleurs du morceau :
      // deux couplets ne se ressemblent pas, alors que le standard tenait une
      // teinte unique. La teinte de la scène précédente est évitée.
      const couleurs = track.colors !== undefined && track.colors.length > 0 ? track.colors : [track.hue];
      if (dynamic && !fort) {
        const precedente = scenes[scenes.length - 1]?.palette.hue;
        const candidates = couleurs.filter((candidate) => candidate !== precedente);
        const pool = candidates.length > 0 ? candidates : couleurs;
        hue = pool[turn % pool.length] ?? ancre;
      } else {
        hue = ancre;
      }
      if (grouped) groupHues.set(group, hue);
    }
    if (themeKey !== null) {
      refrainHues.set(themeKey, hue);
      if (grouped) groupHues.set(group, hue);
    }
    const compAccent =
      track.colors?.find((candidate) => candidate !== hue) ?? (hue === track.hue ? track.accent : track.hue);
    const tertiary = track.colors?.find(
      (candidate) => candidate !== hue && candidate !== compAccent,
    );
    const arrangementFactor =
      refrainArrangement !== undefined ? REFRAIN_ARRANGEMENT_INTENSITY[refrainArrangement] : 1;

    scenes.push({
      index: turn,
      start: round3(start),
      end: round3(Math.min(end, duration)),
      family: principale,
      variant: variation ? variantCandidate : principale,
      backdrop: fond,
      palette: {
        name: track.name,
        hue,
        accent: compAccent,
        spread: track.spread,
        saturation: paletteSaturation(mood, hard, dynamic),
        lightness: paletteLightness(mood, hard, dynamic),
        ...(tertiary !== undefined ? { tertiary } : {}),
      },
      intensity: clamp01(
        (moodIntensity(mood, caractere.energy) +
          (hard && mood !== "calme" ? 0.06 : dynamic && mood !== "calme" ? 0.08 : 0)) *
          arrangementFactor,
      ),
      fadeIn:
        event.reason === "drop"
          ? 0.05
          : gridFade(
              index === 0
                ? hard ? 0.45 : dynamic ? 0.6 : 0.7
                : event.weight >= 1
                  ? hard ? 0.5 : dynamic ? 0.9 : 1.2
                  : hard ? 0.35 : dynamic ? 0.55 : 0.7,
            ),
      fadeOut: gridFade(hard ? 0.45 : dynamic ? 0.7 : 0.9),
      mood,
      role,
      reason: event.reason,
      ...(mood === "calme"
        ? {
            calmGlow: reduced ? 0.4 : 0.6,
            calmFadeSec: measureSec,
            calmRiseSec: measureSec * 2,
          }
        : {}),
      ...(signature !== undefined ? { drop: signature } : {}),
      ...(grouped ? { group } : {}),
      ...(themeKey !== null && refrainArrangement !== undefined
        ? {
            refrain: {
              key: themeKey,
              source: themeSource,
              family: principale,
              hue,
              occurrence: themeOccurrence,
              arrangement: refrainArrangement,
            },
          }
        : {}),
    });
  }

  // Saut de teinte des reprises après un calme. La scène qui suit le calme
  // prend, parmi les une à trois couleurs du morceau, celle qui s'éloigne le
  // plus du calme ; les autres deviennent ses couleurs secondaires.
  for (let index = 1; index < scenes.length; index += 1) {
    const scene = scenes[index];
    const previous = scenes[index - 1];
    if (scene === undefined || previous === undefined) continue;
    // Un refrain ou un groupe garde sa teinte signature (et son accent) : le
    // saut de teinte après un calme ne doit pas faire diverger deux occurrences
    // du même matériau.
    if (scene.refrain !== undefined || scene.group !== undefined) continue;
    if (previous.mood !== "calme" || scene.mood === "calme") continue;
    const previousHue = previous.palette.hue;
    const colors = track.colors ?? [track.hue, track.accent];
    const fromCalm = (hue: number) => Math.abs(hueDelta(previousHue, hue));
    const best = [...colors].sort((a, b) => fromCalm(b) - fromCalm(a))[0] ?? track.hue;
    const rest = colors.filter((candidate) => candidate !== best);
    scene.palette.hue = best;
    scene.palette.accent = rest[0] ?? best;
    if (rest[1] !== undefined) scene.palette.tertiary = rest[1];
    else delete scene.palette.tertiary;
  }

  if (scenes.length === 0) {
    scenes.push({
      index: 0,
      start: 0,
      end: duration,
      family: hard && !reduced ? "shutters" : dynamic && !reduced ? "lyres-suspendues" : "beams",
      variant: hard && !reduced ? "bars" : dynamic && !reduced ? "barres-led" : "tunnel",
      backdrop: fond,
      palette: {
        name: track.name,
        hue: track.hue,
        accent: track.accent,
        spread: track.spread,
        saturation: hard ? 1 : dynamic ? 0.98 : 0.88,
        lightness: hard ? 0.55 : dynamic ? 0.62 : 0.64,
        ...(colors[2] !== undefined ? { tertiary: colors[2] } : {}),
      },
      intensity: hard ? 0.7 : dynamic ? 0.74 : 0.6,
      fadeIn: hard ? 0.45 : dynamic ? 0.6 : 0.7,
      fadeOut: hard ? 0.45 : dynamic ? 0.7 : 0.9,
      mood: "pulse",
      role: "intro",
      reason: "ouverture",
    });
  }

  // La dernière scène se termine toujours avec le morceau et prend le rôle de
  // finale — sauf si le morceau se termine sur un impact, qui doit rester un
  // drop jusqu'à la dernière image. La scène porte aussi la raison `finale` :
  // l'événement de fin n'est plus une frontière absorbée, c'est un état lisible
  // dans le plan.
  const last = scenes[scenes.length - 1];
  if (last !== undefined) {
    last.end = round3(duration);
    if (scenes.length > 1 && last.role !== "drop") {
      last.role = "finale";
      last.reason = "finale";
    }
  }

  // Repos et retraits : la partition partagée par l'écran et le DMX. Un repos
  // ne doit jamais trouer un impact ; un retrait vise le début réel de la
  // scène, mais reste aligné sur les débuts de mesure.
  const dropRanges = scenes
    .filter((scene) => scene.role === "drop")
    .map((scene) => [scene.start, scene.end] as const);
  const rests = detectRestWindows(analysis, dropRanges);
  const withdrawalMoments: WithdrawalMoment[] = scenes
    .filter((scene) => scene.role === "drop" || scene.role === "refrain")
    .map((scene) => ({
      start: scene.start,
      end: scene.end,
      role: scene.role === "drop" ? "drop" : "refrain",
      strength: scene.role === "drop" ? (scene.drop?.strength ?? scene.intensity) : scene.intensity,
    }));
  const withdrawals = detectWithdrawals(analysis, withdrawalMoments);

  const plan: ShowPlan = {
    duration,
    seed,
    ...(eveningSeed === undefined ? {} : { eveningSeed, motifSeed }),
    ...(colorKey === "" ? {} : { colorKey }),
    scenes,
    profile,
    barStarts: barStarts(analysis),
    rests,
    withdrawals,
    highAttacks: bandAttacks(analysis.high, HAT_ATTACKS),
    midAttacks: bandAttacks(analysis.mid, SNARE_ATTACKS),
    track,
    backdrop: fond,
    ending: buildEndingPlan(analysis),
    ...(analysis.coverage !== undefined ? { coverage: analysis.coverage } : {}),
  };
  return plan;
}

/**
 * Section **locale** contenant l'intervalle, ou `null`.
 *
 * Une section qui couvre la quasi-totalité du morceau n'est pas un repère
 * local : c'est le label global produit par `detect_sections` (une seule
 * section de 0 à la fin). La laisser piloter l'humeur ou le rôle figerait
 * toutes les scènes sur la même étiquette.
 */
function localSectionAt(analysis: Analysis, start: number): Section | null {
  const section = sectionAt(analysis, start);
  if (section === null) return null;
  const span = section.end - section.start;
  const global = span >= analysis.duration * 0.95 && section.start <= analysis.duration * 0.05;
  return global ? null : section;
}

/** Section musicale contenant l'instant `t`, ou `null`.
 *
 * Intervalles semi-ouverts `[start, end)` : à la frontière exacte entre deux
 * sections, la scène qui démarre appartient à la suivante — sans quoi le
 * premier plan d'un refrain serait étiqueté comme le couplet qui le précède.
 */
function sectionAt(analysis: Analysis, t: number): Section | null {
  // Tolérance d'arrondi : les bornes viennent du serveur avec trois décimales,
  // et un début de scène calculé depuis la même valeur peut tomber à
  // 120,743999… au lieu de 120,744. Sans marge, la scène d'un pont héritait du
  // refrain précédent (mauvais rôle, mauvaise humeur, donc pas de calme).
  const epsilon = 1e-6;
  for (const section of analysis.sections) {
    if (t + epsilon >= section.start && t + epsilon < section.end) return section;
  }
  const last = analysis.sections[analysis.sections.length - 1];
  return last !== undefined && t >= last.end ? last : null;
}

/** Scène active à l'instant `t` (la dernière commencée avant `t`). */
export function sceneAt(plan: ShowPlan, t: number): Scene {
  const scenes = plan.scenes;
  if (scenes.length === 0) throw new Error("plan de spectacle vide");
  let low = 0;
  let high = scenes.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    const scene = scenes[mid];
    if (scene !== undefined && scene.start <= t) low = mid;
    else high = mid - 1;
  }
  return scenes[low] ?? scenes[0]!;
}

/** Pondération de la scène à `t` : 0 avant son début, montée pendant `fadeIn`. */
/**
 * Poids d'une scène dans le fondu, 0..1.
 *
 * Elle monte à l'entrée, **tient jusqu'à sa fin**, et ne s'éteint qu'après la
 * frontière — pendant que la suivante monte. Les deux se croisent donc au lieu
 * de se succéder : avant, le poids tombait à zéro dès la fin de la scène, et
 * tout l'écran (fond compris) passait par le noir à chaque changement.
 */
export function sceneWeight(scene: Scene, t: number): number {
  if (t < scene.start) return 0;
  const into = t - scene.start;
  const fadeIn = clamp01(into / Math.max(scene.fadeIn, 0.001));
  const after = t - scene.end;
  const fadeOut = after <= 0 ? 1 : 1 - clamp01(after / Math.max(scene.fadeOut, 0.001));
  return Math.min(fadeIn, fadeOut);
}

/**
 * Durée médiane des scènes : c'est la cadence à laquelle l'ambiance se renouvelle.
 * Utile pour vérifier qu'un morceau produit assez de changements justifiés.
 */
export function sceneCadence(plan: ShowPlan): number {
  if (plan.scenes.length < 2) return plan.duration;
  const spans = plan.scenes.map((scene) => scene.end - scene.start).sort((a, b) => a - b);
  return spans[Math.floor(spans.length / 2)] ?? plan.duration;
}
