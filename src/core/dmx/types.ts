/**
 * Modèle de données du patch DMX.
 *
 * Le patch décrit la salle et les appareils qui y sont branchés. Il ne contient
 * que de la donnée pure : ni rendu, ni envoi DMX, ni formule de couleur. Les
 * autres modules du dossier dmx lisent ces types, ce qui permet de faire
 * évoluer l'interface et le transport sans toucher au modèle.
 */

/** Catégorie d'appareil. Décide des effets applicables, voir #144. */
export type FixtureCategory = "wash-fixe" | "wash-mobile" | "lyre" | "scanner" | "strobe" | "barre";

/**
 * Rôle d'un appareil dans le spectacle.
 *
 * `ambiance` tient la couleur et le mouvement de fond. `accent` est un
 * projecteur dédié aux frappes : blanc sur les impacts, strobe sur les temps
 * forts. Il reste éteint le reste du temps pour que ses éclats tranchent.
 */
export type FixtureRole = "ambiance" | "accent";

/** Fonction contrôlée par un canal. */
export type ChannelFunction =
  | "pan"
  | "pan-fin"
  | "tilt"
  | "tilt-fin"
  | "dimmer"
  | "strobe"
  | "vitesse"
  | "rouge"
  | "vert"
  | "bleu"
  | "blanc"
  | "couleur"
  | "gobo"
  | "prisme"
  | "zoom"
  | "macro"
  /** Canal de remise à zéro matérielle, pulsé entre deux morceaux. */
  | "reset"
  /**
   * Canal physique présent sur l'appareil mais que le logiciel ne pilote pas
   * (preset intégré, réglage réservé à un usage futur). Il occupe son adresse
   * dans le patch pour éviter tout chevauchement, mais le show, la console et
   * les presets n'écrivent jamais dedans.
   */
  | "reserve";

/** Un canal physique d'un appareil. */
export interface ChannelSlot {
  /** Adresse DMX absolue, 1 à 512. */
  address: number;
  fn: ChannelFunction;
  /** Valeur basse utile, 0 à 255. Défaut 0. */
  min?: number;
  /** Valeur haute utile, 0 à 255. Défaut 255. */
  max?: number;
  /** Inverse la valeur écrite sur ce canal. Défaut false. */
  invert?: boolean;
}

/** Cran d'une roue de couleurs physique. */
export interface ColorWheelStop {
  /** Valeur DMX du cran, 0 à 255. */
  slot: number;
  /** Teinte du cran, 0 à 360. */
  hue: number;
  /**
   * Saturation du cran, 0 à 1. Défaut 1.
   *
   * Le cran blanc d'une roue se décrit par une saturation nulle ; les
   * demi-couleurs (violet + blanc, bleu clair + rose) restent plus douces
   * qu'un cran plein.
   */
  saturation?: number;
}

/**
 * Surface d'accroche d'un appareil.
 *
 * `sol` et `mur` se déduisent de la position ; `pont` garde la hauteur du pont
 * pour que déplacer l'appareil le long de la structure ne le fasse pas tomber.
 */
export type FixtureMount = "sol" | "mur" | "pont";

/** Position et orientation d'un appareil dans la salle. */
export interface FixturePlacement {
  /** Mètres. Origine au sol, centre de la salle. */
  position: { x: number; y: number; z: number };
  /** Surface d'accroche. Absente : `sol`. */
  mount?: FixtureMount;
  /** Orientation mécanique. */
  orientation: {
    /** Angle pan correspondant à la valeur DMX 0. */
    panZeroDeg: number;
    /**
     * Zéro mécanique du tilt, au milieu de sa plage signée.
     *
     * Le DMX 0 correspond à `tiltZeroDeg - tiltRangeDeg / 2` et le DMX 255 à
     * `tiltZeroDeg + tiltRangeDeg / 2` : la visée de repos tombe au milieu du
     * canal et la course physique est utilisée des deux côtés.
     */
    tiltZeroDeg: number;
    /** Amplitude mécanique du pan, en degrés. */
    panRangeDeg: number;
    /** Amplitude mécanique du tilt, en degrés, répartie de part et d'autre du zéro. */
    tiltRangeDeg: number;
  };
  /** Inversions mécaniques. */
  invert: { pan: boolean; tilt: boolean };
}

/** Valeurs DMX pan et tilt d'un point calibré, telles qu'envoyées sur le câble. */
export interface FixtureCalibrationPoint {
  pan: number;
  /** Octet fin pan, présent si la tête a un canal pan-fin. */
  panFine?: number;
  tilt: number;
  /** Octet fin tilt, présent si la tête a un canal tilt-fin. */
  tiltFine?: number;
}

/** Relevé manuel d'un point de visée, gardé pour un calibrage multi-points. */
export interface CalibrationSample {
  id: string;
  /** Point de visée utilisé, ou `null` s'il a été supprimé depuis. */
  pointId: string | null;
  /** Instantané du nom et de la cible au moment du relevé. */
  label: string;
  target: { x: number; y: number; z: number };
  /** Valeurs DMX coarse pan et tilt au moment où le faisceau touche la cible. */
  pan: number;
  panFine?: number;
  tilt: number;
  tiltFine?: number;
  enabled: boolean;
}

/**
 * Calibrage mécanique d'une tête, indépendant des dimensions de la salle.
 *
 * Un seul repère physique suffit : le faisceau à l'horizontale dans une
 * direction cardinale connue. Les valeurs DMX pan et tilt relevées donnent
 * directement le zéro mécanique sans passer par un point 3D dérivé de la salle.
 */
export interface MechanicalCalibration {
  /** Direction cardinale visée par le pan de référence, en degrés repère salle. */
  forwardDeg: number;
  /** Valeur DMX pan quand le faisceau pointe dans cette direction, à l'horizontale. */
  pan: number;
  panFine?: number;
  /** Valeur DMX tilt quand le faisceau est à l'horizontale. */
  tilt: number;
  tiltFine?: number;
}

/** Un appareil du patch. */
export interface Fixture {
  /** Identifiant stable, unique, slug. Ne jamais réutiliser. */
  id: string;
  name: string;
  category: FixtureCategory;
  /**
   * Rôle dans le spectacle. Absent vaut `ambiance`, pour que les patches
   * enregistrés avant les rôles restent valides.
   */
  role?: FixtureRole;
  channels: ChannelSlot[];
  /** Présent si et seulement si un canal `couleur` existe. */
  colorWheel?: ColorWheelStop[];
  placement: FixturePlacement;
  /** Relevés de calibrage uniques : zéro mécanique et positions par point. */
  calibrationSamples?: CalibrationSample[];
  /** Calibrage mécanique à deux repères, sans dépendre de la salle. */
  mechanicalCalibration?: MechanicalCalibration;
}

/** Disque horizontal de la salle, en mètres. */
export interface ZoneCircle {
  /** Centre au sol, en mètres. */
  center: { x: number; z: number };
  /** Rayon horizontal, en mètres. */
  radius: number;
}

/**
 * Zone que les appareils éclairent (issue #182).
 *
 * La zone utile est la surface balayée par les appareils mobiles. La zone morte
 * est une surface à l'intérieur de laquelle un faisceau ne doit jamais tomber,
 * par exemple une table ou un passage. Les deux disques vivent dans le plan du
 * sol : la hauteur visée est commune et ne dépend pas de la position.
 */
export interface AimZone {
  /** Surface utile éclairée par les appareils mobiles. */
  area: ZoneCircle;
  /** Surface à éviter, ou null. */
  dead: ZoneCircle | null;
  /** Hauteur visée au-dessus du sol, en mètres. */
  height: number;
}

/** Dimensions de la salle, en mètres. */
export interface Room {
  width: number;
  depth: number;
  height: number;
  /** Hauteur du pont d'accroche, en mètres. */
  trussHeight: number;
}

/** Nature d'un point de visée. Sert de vocabulaire aux chorégraphies. */
export type AimPointKind = "zone" | "ecran" | "mur" | "plafond" | "custom";

/** Point de visée 3D du spectacle, indépendant des appareils. */
export interface AimPoint {
  /** Identifiant stable, slug. */
  id: string;
  name: string;
  /** Mètres, repère de la salle : x droite, y haut, z public. */
  position: { x: number; y: number; z: number };
  kind: AimPointKind;
}

/**
 * Écran de projection dans la salle (issue #161).
 *
 * Il appartient au patch : sa place et son orientation sont réglées une fois,
 * puis relues par le simulateur et, plus tard, par la page des effets.
 */
export interface ProjectionScreen {
  /** Centre de l'écran, en mètres. */
  center: { x: number; y: number; z: number };
  /** Largeur et hauteur de la toile, en mètres. */
  width: number;
  height: number;
  /** Rotation autour de la verticale. 0 : l'écran regarde le public (+z). */
  yawDeg: number;
}

/** Configuration du pont vers le serveur. */
export interface TransportConfig {
  protocol: "open-dmx" | "udmx";
  /** Chemin du port, par exemple `/dev/ttyUSB0`. Vide = détection automatique. */
  device: string;
}

export interface Patch {
  version: 6;
  room: Room;
  fixtures: Fixture[];
  transport: TransportConfig;
  /** Zone visée par les appareils, toujours présente après validation. */
  zone: AimZone;
  /** Écran de projection, toujours présent après validation. */
  screen: ProjectionScreen;
  /**
   * Faux quand la salle n'a pas d'écran de projection : les points écran sont
   * omis et les chorégraphies visent la salle, les murs et le plafond.
   */
  screenEnabled: boolean;
  /** Points de visée personnalisés ; les points automatiques dérivent de la géométrie. */
  points: AimPoint[];
}
