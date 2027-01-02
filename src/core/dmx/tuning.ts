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
  /** Plancher du dimmer quand l'arc est calme : la salle s'éteint un peu. */
  dimmerFloorCalm: 0.18,
  /** Part du dimmer pilotée par l'énergie. */
  dimmerGain: 0.65,
  /** Exposant de la courbe gamma du dimmer : plus grand rend les bas plus sombres. */
  dimmerGamma: 1.6,
  /** Gain du dimmer pendant un refrain chanté. */
  chorusBoost: 0.2,
  /**
   * Multiplicateur du plancher d'ambiance quand la salle n'a qu'un appareil.
   *
   * Une seule source est toute la lumière de la salle : elle doit tenir un fond
   * visible, pas s'éteindre entre deux frappes. Mais un plancher trop haut
   * écrase l'arc : intro, refrain et drop finissent à moins du double les uns
   * des autres et la lampe ne raconte plus la musique. On garde donc un repos
   * mesuré, c'est l'énergie et les frappes qui creusent l'écart.
   */
  singleFloorScale: 1.8,
  /**
   * Gain des flashes d'accent quand la salle n'a qu'un appareil.
   *
   * Le fond est déjà haut : le flash n'a plus besoin d'être seul à éclairer,
   * mais il doit encore frapper au-dessus du fond, sinon la lampe paraît
   * éteinte entre deux temps.
   */
  singleFlashGain: 1.25,
  /** Gain du flash de kick quand la salle n'a qu'un appareil. */
  singleKickGain: 0.55,
  /**
   * Profondeur du pouls de temps sur une source unique, 0..1.
   *
   * Une respiration légère, pas une coupure : la source est la seule lumière,
   * un creux trop profond se lit comme un clignotement.
   */
  singlePumpDepth: 0.1,
  /** Descente du pouls de temps sur une source unique, en secondes. */
  singlePumpDecaySec: 0.18,
  /**
   * Plancher de présence d'une source unique quand l'arc est calme, 0..1.
   *
   * Le gamma partagé écrase les bas niveaux : à source unique, l'intro tombe
   * presque au noir alors que l'appareil est toute la lumière de la salle. Ce
   * plancher, lu avant le gamma, suit l'excitation de l'arc comme le plancher
   * d'ambiance, mais il ne s'applique jamais après un creux planifié : il est
   * multiplié par le même facteur d'espace négatif que le niveau.
   */
  singlePresenceFloorCalm: 0.18,
  /** Plancher de présence d'une source unique à pleine excitation, 0..1. */
  singlePresenceFloorFull: 0.52,
  /**
   * Exposant de compression des bas niveaux d'une source unique, 0..1.
   *
   * Appliqué avant le gamma partagé, il relève surtout les niveaux faibles
   * (intro, couplet) et laisse les hauts niveaux presque inchangés : le drop
   * et le refrain ne saturent pas, et l'écart avec l'intro reste lisible.
   */
  singlePresenceCompression: 0.75,
  /**
   * Ponctuation blanche hors strobe d'une source unique, 0..1.
   *
   * Le blanc d'un appareil seul vivait presque seulement dans ses strobes : la
   * frappe blanche brève sur contretemps lui donne un accent propre, sans
   * transformer le fond en blanc permanent. La profondeur reste assez haute
   * pour que le canal W l'emporte sur la composante dominante le temps de la
   * fenêtre, puis la teinte de la palette reprend.
   */
  singleWhiteDepth: 0.95,
  /** Fenêtre tenue au sommet de la frappe blanche solo, en secondes. */
  singleWhiteHoldSec: 0.03,
  /** Descente de la frappe blanche solo autour du contretemps, en secondes. */
  singleWhiteWindowSec: 0.07,
  /** Position du contretemps dans le temps, en fraction de la période. */
  singleWhiteOffbeatRatio: 0.5,
  /** Probabilité qu'un temps porte la frappe blanche solo, 0..1. */
  singleWhiteChance: 0.55,
  /** Énergie minimale pour une frappe blanche solo, 0..1. */
  singleWhiteMinEnergy: 0.35,
  /**
   * Part de la frappe blanche solo gardée pendant un drop, 0..1.
   *
   * Le drop réserve déjà son éclat blanc à la chorégraphie : la ponctuation
   * ordinaire s'y fait discrète pour ne pas laver la section.
   */
  singleWhiteDropScale: 0.25,
  /**
   * Part de la frappe blanche solo gardée au sommet d'une montée, 0..1.
   *
   * La montée blanchit déjà par son strobe : au fil du build, la ponctuation
   * de contretemps s'efface pour laisser la montée porter son propre blanc.
   */
  singleWhiteBuildScale: 0.3,
  /**
   * Ponctuation blanche hors strobe du couple fixe + mobile, 0..1.
   *
   * Le couple exact (deux appareils dont un seul mobile) réserve le blanc du
   * fixe à ses frappes de kick et de contretemps, sans modifier le mono ni les
   * autres salles. Clés `pairWhite*` distinctes des `singleWhite*` du mono.
   */
  pairWhiteDepth: 0.95,
  /** Fenêtre tenue au sommet de la frappe blanche du couple, en secondes. */
  pairWhiteHoldSec: 0.03,
  /** Descente de la frappe blanche du couple autour du contretemps, en secondes. */
  pairWhiteWindowSec: 0.07,
  /** Position du contretemps dans le temps, en fraction de la période. */
  pairWhiteOffbeatRatio: 0.5,
  /** Probabilité qu'un temps porte la frappe blanche du couple fixe, 0..1. */
  pairWhiteChance: 0.35,
  /** Énergie minimale pour une frappe blanche du couple, 0..1. */
  pairWhiteMinEnergy: 0.35,
  /** Part de la frappe blanche du couple gardée pendant un drop, 0..1. */
  pairWhiteDropScale: 0.25,
  /** Part de la frappe blanche du couple gardée au sommet d'une montée, 0..1. */
  pairWhiteBuildScale: 0.3,
  /** Gain de la frappe blanche du fixe sur un kick doublé du couple, 0..1. */
  pairWhiteKickGain: 1.15,
  /** Probabilité qu'un strobe blanc du mobile reste blanc dans le couple, 0..1. */
  pairWhiteStrobeChance: 0.45,
  /** Dose d'intensité du strobe blanc du mobile dans le couple, 0..1. */
  pairWhiteStrobeScale: 0.85,
  /**
   * Multiplicateur du plancher d'ambiance du couple fixe + tête mobile.
   *
   * Deux appareils portent la salle, mais chacun pèse moins qu'une source
   * unique : le plancher monte moins que le mono. Il s'applique au fixe en fond
   * continu, tandis que la tête mobile n'en reçoit qu'une part dosée pour
   * garder ses accents. Clé `pair*` : lue uniquement par le couple.
   */
  pairFloorScale: 1.4,
  /** Part du plancher du couple accordée à la tête mobile, 1 = échelle entière. */
  pairMobileFloorScale: 0.95,
  /**
   * Plancher de présence du couple quand l'arc est calme, 0..1.
   *
   * Comme pour une source unique, le gamma partagé écrase les bas niveaux :
   * l'intro du couple tombait presque au noir alors que deux appareils sont
   * allumés. Ce plancher suit l'excitation de l'arc et subit l'espace négatif
   * (`negativeFactor`) pour ne jamais combler un creux planifié.
   */
  pairPresenceFloorCalm: 0.115,
  /** Plancher de présence du couple à pleine excitation, 0..1. */
  pairPresenceFloorFull: 0.32,
  /** Part du plancher de présence accordée à la tête mobile, dosée pour garder ses accents. */
  pairMobilePresenceScale: 0.84,
  /**
   * Exposant de compression des bas niveaux du couple, 0..1.
   *
   * Appliqué avant le gamma partagé, il relève surtout intro et couplet sans
   * saturer le drop ni le refrain. Un peu plus fort que celui du mono (0,75) :
   * chaque appareil du couple porte moins de lumière qu'une source unique.
   */
  pairCompression: 0.73,
  /** Part de lumière qui reste au creux d'un pouls solo, 0..1. */
  soloPulseFloor: 0.42,
  /** Exposant de descente du pouls solo : plus grand, plus sec après le temps. */
  soloPulseDecay: 1.8,
  /** Durée d'une alternance de la bascule solo, en temps forts. */
  soloFlipBeats: 4,
  /** Durée maximale du fondu de bascule en énergie calme, en temps forts. */
  soloFlipCalmBlendBeats: 1.5,
  /** Énergie à partir de laquelle la bascule coupe franchement, 0..1. */
  soloFlipEnergyThreshold: 0.65,
  /** Période de la dérive lente de teinte solo, en temps forts. */
  soloDriftBeats: 16,
  /**
   * Amplitude maximale de la dérive lente de teinte solo, en degrés (#274).
   *
   * La dérive reste bornée à ±12° autour de la dominante : la lampe peut
   * respirer dans la section sans que sa couleur change de famille. Les
   * transitions signifiantes viennent des changements de palette de scène, pas
   * de l'oscillation interne.
   */
  soloDriftHueDeg: 12,
  /**
   * Amplitude de la dérive de teinte réservée à la salle à un seul appareil.
   *
   * Le ±12° partagé reste la respiration discrète des autres grammaires solo.
   * Une lampe seule n'a que sa couleur pour vivre entre deux accents : sa
   * dérive monte à ±26°, assez visible en couplet sans quitter la famille de
   * la palette, la sinusoïde garde une moyenne circulaire sur la dominante.
   * Clé `soloMono*` : lue uniquement par `soloAmbientLook`, jamais par le
   * multi-appareils ni par un cue compilé multi.
   */
  soloMonoDriftHueDeg: 26,
  /**
   * Voyage de teinte de la seconde moitié du drop monolight.
   *
   * Part de l'afterglow avant laquelle la signature garde son comportement
   * d'origine (thème tenu, accent qui décroît, bicolore alterné). Après ce
   * seuil, la teinte part en excursion brève vers l'accent puis revient au
   * thème, par cycles alignés sur les temps : le voyage se lit en drop sans
   * déplacer la moyenne, gardée par le retour régulier au thème.
   */
  singleDropTravelStartShare: 0.45,
  /** Cycle d'une excursion de teinte du drop mono, en temps forts. */
  singleDropTravelCycleBeats: 4,
  /** Profondeur de l'excursion vers l'accent en drop mono, 0..1 de l'écart thème-accent. */
  singleDropTravelDepth: 0.9,
  /**
   * Niveau du blinder blanc du fixe pendant le drop du couple, 0..1.
   *
   * En couple fixe + mobile, le fixe porte seul le blinder blanc : le mobile
   * s'éteint le temps de l'éclat et garde sa visée continue. Un fixe RVB sans
   * canal blanc synthétise le blanc avec ses trois composantes.
   */
  pairDropBlinderLevel: 1,
  /**
   * Profondeur de l'excursion de teinte du drop du couple, 0..1.
   *
   * Même modèle que le drop mono : en seconde moitié, la teinte voyage vers
   * l'accent puis revient au thème par cycles alignés sur les temps.
   */
  pairDropTravelDepth: 0.9,
  /** Période de la respiration solo, en temps forts. */
  soloBreathBeats: 16,
  /** Part de lumière qui reste au creux d'une respiration solo, 0..1. */
  soloBreathFloor: 0.55,
  /** Gain de luminosité de la respiration solo avec l'énergie. */
  soloBreathLightness: 0.08,
  /**
   * Part de lumière qui reste entre deux éclats du motif syncopé solo, 0..1.
   *
   * L'éclat est bref et sec, à l'inverse du pouls qui descend doucement : il ne
   * tient la salle qu'au moment du temps, puis la laisse retomber.
   */
  soloMonoEclatFloor: 0.64,
  /** Exposant de descente de l'éclat syncopé solo : plus grand, plus bref. */
  soloMonoEclatDecay: 4,
  /** Poids d'un éclat sur un temps impair du motif syncopé, 0..1. */
  soloMonoEclatOffWeight: 0.35,
  /** Gain de luminosité de l'éclat syncopé au sommet du temps, avec l'énergie. */
  soloMonoEclatLightness: 0.15,
  /** Période de l'onde lente de luminosité solo, en temps forts. */
  soloMonoOndeBeats: 32,
  /** Part de lumière qui reste au creux de l'onde lente solo, 0..1. */
  soloMonoOndeFloor: 0.72,
  /** Gain de luminosité de l'onde lente solo avec l'énergie. */
  soloMonoOndeLightness: 0.06,
  /** Luminosité de base de la couleur. */
  baseLightness: 0.45,
  /** Gain de luminosité avec l'intensité. */
  lightnessGain: 0.25,
  /**
   * Durée de la frappe blanche sur un temps fort, en secondes.
   *
   * Assez brève pour se lire comme un éclat et non comme un changement de
   * couleur : le canal W se rallume au temps suivant.
   */
  whiteBeatWindowSec: 0.12,
  /** Gain de la frappe blanche sur un temps fort choisi, 0..1. */
  whiteBeatGain: 0.85,
  /** Probabilité qu'un temps fort soit choisi pour la frappe blanche, 0..1. */
  whiteBeatChance: 0.35,
  /** Gain de la frappe blanche sur un kick doublé, 0..1. */
  whiteKickGain: 0.9,
  /**
   * Part maximale de blanc ajoutée pendant une pointe de montée, 0..1.
   *
   * Le canal W est une ponctuation : la montée blanchit sur un temps fort bref
   * au lieu de délaver la teinte en continu pendant toute la section.
   */
  buildWhiteDepth: 0.28,
  /** Montée à partir de laquelle la teinte commence à se délaver, 0..1. */
  buildWhiteStart: 0.3,
  /** Fenêtre d'une pointe de blanc de montée après un temps fort, en secondes. */
  buildWhiteBeatSec: 0.16,
  /** Gain du blanc ponctuel d'un impact majeur, 0..1. */
  cueWhiteGain: 0.8,
  /** Descente du blanc ponctuel d'un impact majeur, en secondes. */
  cueWhiteDecaySec: 0.22,
  /** Poids du rouge quand la teinte se délave vers le blanc, 0..1. */
  whiteColdRed: 1,
  /** Poids du vert quand la teinte se délave vers le blanc, 0..1. */
  whiteColdGreen: 0.8,
  /** Poids du bleu quand la teinte se délave : le plus faible garde le froid. */
  whiteColdBlue: 0.5,
  /** Part du petit côté de la salle occupée par la zone utile par défaut. */
  zoneRadiusRatio: 0.3,
  /** Hauteur visée par défaut, plafonnée par la salle, en mètres. */
  zonePreferredHeightM: 1.5,
  /** Hauteur visée minimale acceptée, en mètres. */
  zoneMinHeightM: 0.2,
  /** Marge de sécurité autour de la zone morte, en mètres. */
  zoneDeadMarginM: 0.05,
  /** Durée d'un mouvement de wash, en temps forts : une phrase. */
  movementPhraseBeats: 16,
  /** Durée d'un cycle complet du mouvement, en temps forts. */
  movementCycleBeats: 4,
  /** Étalement des appareils en profondeur, en fraction du rayon. */
  movementFanRatio: 0.5,
  /** Retard d'un appareil sur le précédent dans la vague, en temps forts. */
  movementWaveDelayBeats: 0.5,
  /** Part du rayon parcourue par un mouvement plein. */
  movementReach: 0.8,
  /** Réduction du parcours à l'impact : les faisceaux se resserrent. */
  movementDropTighten: 0.35,
  /** Élargissement du parcours pendant une montée. */
  movementBuildSwell: 0.25,
  /** Part d'amplitude en dessous de laquelle une figure est étirée plutôt que réduite. */
  movementMinAmplitudeRatio: 0.35,
  /** Étirement maximal de la période d'une figure, en multiples entiers. */
  movementMaxCycleStretch: 4,
  /** Facteur de vitesse de pointe de la vague, second harmonique. */
  movementPeakFactorWave: 1.7,
  /** Période d'un temps utilisée quand la frame n'en fournit pas, en secondes. */
  movementDefaultBeatSec: 0.5,
  /** Bornes d'une période de temps plausible, en secondes. */
  movementMinBeatSec: 0.25,
  movementMaxBeatSec: 1.5,
  /** Période minimale d'une figure, pour ne pas diviser par zéro. */
  movementMinFigurePeriodSec: 0.2,
  /** Marge en degrés entre une cible et les butées mécaniques d'une tête mobile. */
  mobilePointMarginDeg: 2,
  /**
   * Marge de sécurité de la planification de vitesse des lyres.
   *
   * La vitesse mesurée sur un cycle échantillonné reste ainsi un peu sous la
   * limite du moteur, ce qui absorbe la quantification DMX et le pas des
   * images sans rogner l'amplitude utile des figures.
   */
  /**
   * Budget de vitesse des lyres : la planification ne voit qu'une partie des
   * modulations temporelles (cible et poids de la couche primitive, pouls de
   * temps, transitoires et retour de snap). 0,52 laisse une marge réelle sous
   * les 170°/s pan et 110°/s tilt visés sur toute la matrice de profils et
   * tempos, y compris sur les scans longs de plusieurs phrases.
   */
  mobileSpeedSafety: 0.52,
  /** Durée minimale d'un fondu de frontière, pour qu'un cue court ne saute pas. */
  mobileBoundaryMinFadeSec: 1.2,
  /**
   * Seize échantillons par cycle suffisent pour les figures lisses de lyres :
   * la marge de vitesse et la conversion continue de l'étirement en amplitude
   * absorbent l'écart entre deux échantillons, tout en gardant le plan sous le
   * budget de calcul d'une image (plusieurs têtes et plusieurs figures).
   */
  mobilePlanSamples: 16,
  /** Demi-largeur minimale laissée à l'ancre pour qu'une figure garde du débattement. */
  mobileAnchorMinHalfDeg: 15,
  /** Durée du fondu de cible aux frontières de cue ou de scène, en temps forts. */
  mobileBoundaryFadeBeats: 4,
  /** Part maximale de la durée d'un cue ou d'une scène occupée par un fondu de frontière. */
  mobileBoundaryFadeMaxShare: 0.25,
  /** Durée du geste blanc de transition, en temps forts. */
  specialGestureLeadBeats: 2,
  /** Hauteur visée au départ d'un geste spécial, au centre de la zone. */
  specialGestureLowHeightM: 0.2,
  /** Intensité blanche des gestes spéciaux, 0..1. */
  specialGestureWhiteLevel: 0.7,
  /** Demi-ouverture latérale du ciseau, en part de la largeur de salle. */
  ciseauSpreadShare: 0.3,
  /** Demi-balayage horizontal du geste panoramique, en part de la largeur de salle. */
  balayageSpanShare: 0.35,
  /** Hauteur visée par le balayage, en part de la hauteur entre bas et plafond. */
  balayageHeightShare: 0.6,
  /** Rayon horizontal de l'hélice, en part de la largeur de salle. */
  heliceRadiusXShare: 0.3,
  /** Rayon en profondeur de l'hélice, en part de la profondeur de salle. */
  heliceRadiusZShare: 0.25,
  /** Hauteur de départ de l'hélice, en part de la hauteur entre bas et plafond. */
  heliceHeightShare: 0.35,
  /** Part de hauteur gagnée pendant l'hélice. */
  heliceRiseShare: 0.25,
  /** Durée du snap bref au début d'un drop, en temps forts. */
  mobileDropSnapBeats: 1,
  /** Descente de l'afterglow après le snap de drop, en temps forts. */
  mobileDropAfterglowBeats: 8,
  /** Retour progressif de la figure normale après le snap de drop, en temps forts. */
  mobileDropSnapReleaseBeats: 2,
  /** Fenêtre d'accent après un impact de drop, en secondes. */
  mobileDropImpactWindowSec: 0.35,
  /** Marge de vitesse du saut, resserrée pour absorber la quantification 8 bits. */
  mobileSnapSpeedSafety: 0.5,
  /** Rayon angulaire maximal des points de saut autour de l'ancre, en degrés. */
  mobileSnapMaxPanDeg: 5,
  mobileSnapMaxTiltDeg: 3,
  /** Attaque du snap de drop quand un fondu de frontière est actif, en secondes. */
  mobileDropSnapAttackSec: 0.07,
  /** Part du temps d'un saut consacrée au déplacement, le reste tient la cible. */
  mobileSnapMoveBeats: 0.45,
  /** Part de la hauteur de salle levée par une montée complète. */
  mobileBuildLiftShare: 0.45,
  /** Part de la profondeur de salle balayée par une montée complète. */
  mobileBuildPanShare: 0.15,
  /** Levée verticale de l'afterglow de drop, en part de la hauteur de salle. */
  mobileDropAfterglowLiftShare: 0.16,
  /** Élargissement du parcours pendant l'afterglow de drop, en part du parcours. */
  mobileDropAfterglowSwell: 0.22,
  /** Profondeur de l'évolution lente des figures au fil des phrases, 0..1. */
  mobileFigureEvolution: 0.12,
  /** Dérive de phase lente des figures, en radians. */
  mobileFigureDriftRad: 0.1,
  /** Levée verticale d'un pouls de temps, en part de la hauteur de salle. */
  mobileBeatAccentShare: 0.035,
  /** Décalage vertical d'une attaque de charleston, en mètres. */
  mobileHatAccentM: 0.08,
  /** Décalage latéral d'une caisse claire, en mètres. */
  mobileSnareAccentM: 0.1,
  /** Durée d'attaque lissée d'un transitoire avant son plein effet, en secondes. */
  mobileTransientRampSec: 0.08,
  /** Part immédiate d'un transitoire à l'attaque, pour rester réactif sans sauter. */
  mobileTransientFloor: 0.1,
  /** Élargissement du parcours quand l'énergie monte (`surge`), 0..1. */
  mobileSurgeSwell: 0.2,
  /** Niveau lumineux (0..255) sous lequel une tête est considérée dans le noir. */
  moveInBlackThreshold: 4,
  /** Durée d'un effet d'ambiance (couleur, chenillard), en temps forts. */
  ambientPatternBeats: 8,
  /** Profondeur avec laquelle une primitive spatiale module le dimmer d'ambiance. */
  spatialPrimitiveDepth: 0.4,
  /** Durée d'une phrase quand la grille musicale n'en fournit pas, en temps forts. */
  lookPhraseBeats: 16,
  /** Durée du fondu entre deux looks, en temps forts depuis le début de la phrase. */
  lookTransitionBeats: 1.5,
  /** Biais de solo à partir duquel un look impose une source unique. */
  soloBiasForce: 2,
  /**
   * Profondeur du virage vers la teinte d'accent de l'écran sur un impact.
   *
   * La salle suit la teinte de la palette ; l'accent ne sert qu'à marquer un
   * drop, brièvement. Un accent permanent ferait diverger la salle de l'écran.
   */
  accentHueDepth: 0.6,
  /** Descente du virage vers l'accent après un impact, en secondes. */
  accentHueDecaySec: 0.45,
  /** Part de dimmer qui reste allumée au creux d'un chenillard. */
  chaseFloor: 0.35,
  /** Part du show visée quand le refrain chante à plein, 0..1. */
  chorusShowBlend: 1,
  /** Part de la largeur d'écran couverte par les têtes réparties, 0..1. */
  showSpreadRatio: 0.8,
  /** Part minimale du parcours conservée quand l'arc de mouvement est au repos. */
  arcMotionFloor: 0.45,
  /**
   * Part maximale du parcours remplacée par la cible de la couche compilée.
   *
   * La cible primitive dérive à chaque temps musical sans être échantillonnée
   * dans le plan ; la garder minoritaire empêche cette dérive de s'ajouter à la
   * vitesse de la figure tout en gardant la couche lisible et testable.
   */
  mobileLayerMix: 0.3,
  /** Part minimale du parcours conservée quand l'amplitude compilée est nulle. */
  mobileLayerAmplitudeFloor: 0.4,
  /**
   * Balayage angulaire ample des lyres, par-dessus la figure de points.
   *
   * Les figures 3D sont repliées dans le cône atteignable et perdent beaucoup
   * d'amplitude ; ce balayage rend directement des degrés moteur, borné par la
   * vitesse maximale et la course réelle, pour que les faisceaux traversent
   * vraiment la salle.
   */
  mobileAngularPanAmplitudeDeg: 60,
  mobileAngularTiltAmplitudeDeg: 38,
  /** Barres musicales d'un cycle de balayage angulaire. */
  mobileAngularCycleBars: 8,
  /** Marge de sécurité de vitesse du balayage angulaire, 0..1. */
  mobileAngularSpeedSafety: 0.08,
  /** Marge restante avant les butées pendant le balayage, en degrés. */
  mobileAngularMarginDeg: 4,
  /** Part du tilt utilisée par le balayage angulaire, 0..1. */
  mobileAngularTiltShare: 0.65,
  /** Part du chemin vers l'écran prise par une tête au focus écran. */
  arcFocusScreenBlend: 0.55,
  /** Part du parcours conservée autour de l'écran au focus écran. */
  arcFocusScreenMotionScale: 0.85,
  /** Part du parcours conservée quand le focus sol ramène la tête au centre. */
  arcFocusSolMotionScale: 0.25,
  /** Part du parcours conservée quand le refrain ancre la tête sur l'écran. */
  chorusMotionScale: 0.65,
  /** Part du parcours horizontal projetée sur la largeur de l'écran, 0..1. */
  screenMotionHorizontalScale: 0.65,
  /** Part du parcours conservée pendant un retrait avant un grand moment. */
  withdrawalMotionScale: 0.5,
  /** Abaissement du tilt pendant un impact, en degrés. */
  tiltDropDeg: 10,
  /** Constante de temps du lissage mécanique, en secondes. */
  smoothTauSec: 0.12,
  /**
   * Constante de temps du lissage de couleur, en secondes.
   *
   * Le directeur écrit la couleur à chaque image : un changement de palette ou
   * de scène sautait d'un cran à l'autre. La montée des canaux reste rapide
   * pour que les flashes claquent, la descente glisse pour poser la teinte.
   */
  colorSmoothTauSec: 0.06,
  /**
   * Lissage des couleurs pendant un strobe matériel, en secondes.
   *
   * Le strobe clignote sur son canal dédié : la teinte du wash n'a aucune raison
   * de sauter à chaque prise de strobe. Un fondu un peu plus long garde la
   * couleur lisible sous les éclats.
   */
  strobeColorSmoothTauSec: 0.14,
  /**
   * Constante de temps du lissage de la teinte mesurée sur le mur, en secondes.
   *
   * Le mur peut afficher deux couleurs dominantes et faire basculer la mesure
   * d'un bord à l'autre plus vite que le filtre des canaux (60 ms). On lisse
   * donc la teinte elle-même, en circulant sur le cercle, pour que la lampe
   * glisse au lieu de sauter. Les frappes blanches et le strobe ne passent pas
   * par cette mesure : ils ne sont pas retardés.
   */
  screenHueSmoothTauSec: 0.35,
  /**
   * Vitesse maximale de glissement de la teinte du mur, en degrés par seconde.
   *
   * Le filtre exponentiel laisse encore traverser une teinte intermédiaire
   * quand la cible saute de rouge à bleu : le plafond borne le pas par image,
   * même quand le strobe court-circuite le lissage des canaux.
   */
  screenHueMaxSpeedDegPerSec: 90,
  /**
   * Durée pendant laquelle une nouvelle teinte doit rester stable avant d'être
   * adoptée, et écart toléré entre deux mesures de cette même teinte.
   *
   * Une alternance franche de deux couleurs ne confirme jamais sa candidate :
   * la cible précédente est conservée au lieu de glisser entre les deux. Deux
   * teintes voisines à moins de dix degrés sont lues comme une seule.
   */
  screenHueStableSec: 0.2,
  screenHueStableToleranceDeg: 8,
  /**
   * Délai de maintien de la dernière teinte valide quand le mur devient noir
   * ou blanc, avant de rendre la main à la palette de la scène, en secondes.
   */
  screenHueHoldSec: 0.6,
  /** Vitesse maximale du pan, en degrés par seconde. */
  panMaxSpeedDegPerSec: 180,
  /** Vitesse maximale du tilt, en degrés par seconde. */
  tiltMaxSpeedDegPerSec: 120,
  /**
   * Attaque du lissage de niveau, en secondes.
   *
   * Un flash doit encore claquer : l'attaque reste presque immédiate, seule la
   * retombée est adoucie.
   */
  levelSmoothAttackSec: 0.02,
  /** Retombée du lissage de niveau, en secondes. */
  levelSmoothReleaseSec: 0.12,
  /** Fréquence du strobe de plan sur un impact, en hertz. */
  dropStrobeHz: 14,
  /** Fréquence maximale acceptée par le matériel, en hertz. */
  strobeMaxHz: 25,
  /** Gain de flash sur le dimmer lors d'un impact. */
  dropFlashGain: 0.35,
  /** Gain de flash sur le dimmer lors d'un temps fort. */
  beatFlashGain: 0.12,
  /**
   * Chorégraphie de drop du monolight, en secondes.
   *
   * Un seul appareil ne peut pas raconter un drop par un simple regain de
   * luminosité : il lui faut une séquence lisible. Le noir bref coupe la salle,
   * l'éclat blanc marque l'impact, puis le strobe repart sur la teinte d'accent.
   */
  dropBlackoutSec: 0.08,
  /** Durée de l'éclat blanc qui suit le noir de drop, en secondes. */
  dropWhiteSec: 0.32,
  /** Durée du retour sur la teinte d'accent, en secondes (hors scène de drop). */
  dropAccentSec: 0.7,
  /** Part minimale de la durée de référence pour un drop faible, 0..1. */
  dropBlackoutMinScale: 0.65,
  /** Part minimale du blanc de référence pour un drop faible, 0..1. */
  dropWhiteMinScale: 0.55,
  /** Allongement des phases par rang de drop, en fraction de la référence. */
  dropRankDurationLift: 0.06,
  /** Niveau de l'éclat blanc du drop, avant application du budget de flashs. */
  dropWhiteLevel: 1,
  /** Niveau minimal de l'éclat blanc pour un drop très faible, 0..1. */
  dropWhiteFloor: 0.7,
  /** Part minimale de la section restante couverte par l'afterglow, 0..1. */
  dropAfterglowMinShare: 0.55,
  /** Gain de l'afterglow sur le dimmer d'ambiance, 0..1. */
  dropAfterglowGain: 0.07,
  /** Exposant de décroissance de l'afterglow de drop. */
  dropAfterglowCurve: 1.5,
  /** Période de battement par défaut pour l'alternance bicolore, en secondes. */
  dropBicolorBeatSec: 0.5,
  /** Drop en dessous duquel la chorégraphie ne se déclenche pas, 0..1. */
  dropChoreographyMin: 0.04,
  /** Gain du blanc d'accent sur un impact (appareil de rôle accent). */
  accentDropGain: 1.35,
  /** Gain du blanc d'accent sur un temps fort. */
  accentBeatGain: 0.55,
  /**
   * Tenue du micro-strobe d'accent après un impact, en secondes.
   *
   * Le canal ne s'ouvre que sur un impact majeur et reste sur la même valeur
   * tenue pendant toute la salve, jamais sur un temps ordinaire.
   */
  accentPulseDropWindowSec: 0.5,
  /** Enveloppe minimale pour allumer le micro-strobe d'accent, 0..1. */
  accentPulseFloor: 0.01,
  /** Durée du flash de kick doublé après l'attaque, en secondes. */
  doubleKickWindowSec: 0.16,

  /** Durée d'attaque des enveloppes d'accent, en secondes. */
  envelopeAttackSec: 0.012,
  /** Exposant de descente des enveloppes : 1 est linéaire. */
  envelopeDecayCurve: 1.6,
  /** Descente du flash de dimmer après un impact, en secondes. */
  dropFlashDecaySec: 0.3,
  /** Descente du flash de dimmer après un temps fort, en secondes. */
  beatFlashDecaySec: 0.12,
  /** Descente du blanc d'accent après un impact, en secondes. */
  accentDropDecaySec: 0.28,
  /** Profondeur du creux d'ambiance juste après un impact, 0..1. */
  duckDropDepth: 0.8,
  /** Durée du creux d'ambiance après un impact, en secondes. */
  duckDropSec: 0.12,
  /** Profondeur du creux d'ambiance au changement de scène, 0..1. */
  duckSceneDepth: 0.45,
  /** Durée du creux d'ambiance au changement de scène, en secondes. */
  duckSceneSec: 0.35,
  /** Montée à partir de laquelle la salle commence à s'éteindre avant l'impact. */
  duckBuildStart: 0.45,
  /** Profondeur du creux au sommet d'une montée, 0..1. */
  duckBuildDepth: 0.86,
  /** Profondeur du creux pendant un repos planifié, 0..1. */
  duckRestDepth: 0.55,
  /** Profondeur du creux pendant un retrait avant impact, 0..1. */
  duckWithdrawalDepth: 0.72,
  /** Niveau de repos planifié à partir duquel le strobe ordinaire se tait. */
  strobePlannedRestCut: 0.35,
  /** Excitation en dessous de laquelle une seule source éclaire, 0..1. */
  soloSourceExcitement: 0.35,
  /** Part du dimmer gardée par les sources éteintes d'un moment solo. */
  soloSourceDuck: 0.12,
  /** Écart maximal entre deux kicks pour parler de doublé, en secondes. */
  doubleKickMaxGapSec: 0.52,
  /** Un doublé doit être plus court que cette part de l'écart habituel. */
  doubleKickRatio: 0.72,
  /** Gain du flash de couleur sur le dimmer d'un appareil d'ambiance. */
  doubleKickColorGain: 0.5,
  /** Gain de luminosité du flash de couleur. */
  doubleKickLightness: 0.15,
  /** Gain du blanc sur un appareil d'accent lors d'un doublé. */
  doubleKickWhiteGain: 0.4,
  /** Demi-largeur du centre considérée comme neutre, en mètres. */
  doubleKickSideMarginM: 0.35,
  /** Part du cycle où le shutter est ouvert dans le simulateur de strobe matériel. */
  strobeDutyCycle: 0.5,
  /** Fréquence minimale d'un strobe matériel mesurée, en hertz (DMX 8). */
  strobeMinHz: 2.2933,
  /** Fréquence maximale d'un strobe matériel mesurée, en hertz (DMX 255). */
  strobeMaxDmxHz: 19.7046,
  /** Fréquence maximale d'un strobe logiciel, limitée par la cadence DMX. */
  strobeSoftwareMaxHz: 14,
  /** Durée minimale de tenue d'une même fréquence de strobe, en secondes. */
  strobeHoldSec: 5,
  /** Fréquence basse du tirage tenu du strobe, en hertz. */
  strobeHoldMinHz: 10,
  /** Plage de fréquence disponible pour le tirage tenu, en hertz. */
  strobeHoldSpanHz: 9.7,
  /** Durée d'un temps supposée quand la frame n'en fournit pas, en secondes. */
  strobeDefaultBeatSec: 0.5,
  /** Durée minimale d'un strobe de drop, en secondes. */
  dropStrobeMinSec: 0.55,
  /** Durée supplémentaire possible d'un strobe de drop, en secondes. */
  dropStrobeSecSpan: 0.85,
  /**
   * Maintien du strobe pendant la scène de drop, après l'éclat initial.
   *
   * Un drop dure plusieurs mesures : s'arrêter au bout d'une seconde laisse
   * retomber la salle alors que le morceau reste au sommet. Le groove reprend
   * dès la fin de l'éclat blanc, suit le motif planifié de la partition quand
   * elle existe, et garde une respiration d'une mesure entière tirée par la
   * graine sur les drops longs (voir `dropGrooveRestStartBars` et
   * `dropGrooveRestPeriodBars`).
   */
  dropGrooveLevel: 0.8,
  /**
   * Part des mesures de drop où le groove est blanc plutôt que coloré, 0..1.
   *
   * Le blanc reste une pointe brève : le groove de drop tient la teinte et ne
   * blanchit que rarement, pour ne pas laver toute une section de drop.
   */
  dropGrooveWhiteShare: 0.1,
  /** Plancher de niveau du groove pour un drop faible, 0..1. */
  dropGrooveStrengthFloor: 0.62,
  /**
   * Mesures de drop tenues sans respiration avant le premier repos tiré.
   *
   * L'impact et le début du groove restent continus : la salle ne doit pas
   * hésiter dans les deux premières mesures. Le repos planifié ne commence
   * qu'à partir de la mesure locale suivante.
   */
  dropGrooveRestStartBars: 2,
  /**
   * Période du cycle de respiration du groove de drop, en mesures.
   *
   * Une mesure de repos entière est tirée par la graine dans chaque bloc de
   * mesures après le début, pour que la salle respire même sur un drop long
   * sans jamais couper au milieu d'une mesure.
   */
  dropGrooveRestPeriodBars: 4,
  /** Part de montée à partir de laquelle le riser strobe. */
  buildStrobeStart: 0.4,
  /** Abaissement du seuil de montée quand le signal monte fort. */
  buildSurgeRelief: 0.12,
  /**
   * Part de la montée (après le seuil) où le strobe reste parcimonieux : un
   * seul temps par mesure, le dernier. Il ne doit pas saturer toute la montée.
   */
  buildStrobeSparseShare: 0.35,
  /**
   * Part de la montée où le strobe passe à la seconde moitié de la mesure,
   * avant de frapper chaque temps dans le dernier élan.
   */
  buildStrobeDenseShare: 0.7,
  /** Longueur du cycle de motifs rythmiques planifiés d'un cue, en mesures. */
  rhythmCycleBars: 4,
  /** Part initiale d'une montée où le motif planifié reste clairsemé. */
  rhythmBuildSparseShare: 0.35,
  /** Part d'une montée avant laquelle le motif reste sur les temps. */
  rhythmBuildDenseShare: 0.7,
  /** Niveau minimal du strobe de montée au démarrage, 0..1. */
  buildStrobeFloor: 0.45,
  /** Gain maximal du strobe de montée, pour qu'il claque vraiment en salle. */
  buildStrobeGain: 0.85,
  /** Probabilité qu'un temps de refrain claque, 0..1. */
  chorusStrobeChance: 0.65,
  /** Probabilité qu'un temps explosif claque, 0..1. */
  explosiveStrobeChance: 0.38,
  /** Fenêtre après un temps fort où un pouls de strobe peut partir, en secondes. */
  beatPulseWindowSec: 0.18,
  /** Probabilité qu'un temps fort isolé claque, 0..1. */
  beatPulseChance: 0.22,
  /** Part de l'attaque convertie en intensité de pouls. */
  beatPulseGain: 0.5,
  /** Seuil d'aigus à partir duquel les hats claquent, 0..1. */
  hatStrobeHigh: 0.62,
  /** Seuil de l'enveloppe de hat quand la frame fournit le transitoire, 0..1. */
  hatStrobeEnvelope: 0.5,
  /** Fenêtre après une attaque aiguë où le strobe de hat peut partir, en secondes. */
  hatStrobeWindowSec: 0.14,
  /** Probabilité qu'un hat claque, 0..1. */
  hatStrobeChance: 0.45,
  /** Intensité maximale d'un strobe de hats, 0..1. */
  hatStrobeGain: 0.5,
  /** Descente du tick d'ambiance après une attaque aiguë, en secondes. */
  hatTickDecaySec: 0.07,
  /** Gain du tick d'ambiance sur le niveau, 0..1. */
  hatTickGain: 0.28,
  /** Poids du tick d'attaque aiguë dans l'éclaircissement d'ambiance, 0..1. */
  hatColdGain: 0.8,
  /** Gain de luminosité du tick d'attaque aiguë, 0..1. */
  hatColdLightness: 0.12,
  /** Descente de l'accent de corps après une caisse claire, en secondes. */
  snareBodyDecaySec: 0.16,
  /** Gain de l'accent de corps sur le dimmer d'ambiance. */
  snareBodyGain: 0.3,
  /** Gain de luminosité de l'accent de corps. */
  snareBodyLightness: 0.08,
  /** Gain du blanc d'accent sur une caisse claire. */
  snareAccentPunchGain: 0.35,
  /** Période du garde-fou de cadence, en secondes. */
  strobeRestPeriodSec: 6,
  /** Durée de repos imposée dans chaque période, en secondes. */
  strobeRestSec: 1.4,
  /** Cadence du transport DMX, en hertz. */
  dmxRefreshHz: 40,
  /** Nombre de mesures tenues par côté dans un strobe latéral. */
  strobeSideSwitchBars: 1,
  /** Part du budget de flashs toujours accordée au strobe, 0..1. */
  strobeBudgetFloor: 0.55,
  /** Valeur DMX d'un canal d'appareil absent. */
  absent: 0,
  /**
   * Durée d'un effet manuel non maintenu, en secondes.
   *
   * Un pad non `hold` doit éclairer le temps qu'on le tient à l'œil, puis
   * rendre la main au directeur sans qu'on ait à recliquer.
   */
  manualReleaseSec: 4,
  /**
   * Couple fixe + mobile : profondeur maximale du creux du répondeur, 0..1.
   *
   * Quand un appareil accentue (kick, impact, phrase), l'autre se retire de
   * 20 à 30 % pour laisser lire l'appel, puis les rôles s'échangent à la phrase
   * suivante. Ce creux est un facteur multiplicatif appliqué au dimmer rendu :
   * un relevé de plancher de présence en amont reste donc atténué dans la
   * même proportion.
   */
  pairDipDepth: 0.3,
  /** Couple fixe + mobile : part du creux tenue entre deux accents, 0..1. */
  pairPhraseDip: 0.26,
  /** Couple fixe + mobile : relèvement du meneur au sommet d'un accent, 0..1. */
  pairLeadLift: 0.46,
  /** Couple fixe + mobile : part du relèvement tenue sur toute la phrase, 0..1. */
  pairPhraseLift: 0.38,
  /** Couple fixe + mobile : attaque de l'enveloppe d'accent, en secondes. */
  pairBeatAttackSec: 0.012,
  /** Couple fixe + mobile : descente de l'enveloppe de temps fort, en secondes. */
  pairBeatDecaySec: 0.16,
  /** Couple fixe + mobile : attaque de l'enveloppe d'impact, en secondes. */
  pairDropAttackSec: 0.012,
  /** Couple fixe + mobile : descente de l'enveloppe d'impact, en secondes. */
  pairDropDecaySec: 0.35,
  /**
   * Couple fixe + mobile : part de la teinte d'accent prise par le répondeur.
   *
   * Le meneur garde la teinte de la palette, le répondeur prend l'accent de la
   * même palette ; l'échange à la phrase suivante fait vivre les deux appareils
   * autour de la palette de la section sans inventer de couleur hors palette.
   */
  pairHueAccentMix: 1,
  /**
   * Énergie minimale pour qu'un scanner quitte sa roue de gobos ouverte, 0..1.
   *
   * En dessous, le faisceau reste net ; au-dessus, la roue choisit un motif
   * fixe par phrase, décalé entre gauche et droite.
   */
  scannerGoboMinEnergy: 0.3,
  /** Montée à partir de laquelle la roue de gobos du scanner tourne, 0..1. */
  scannerGoboBuildStart: 0.35,
  /** Impact minimal pour passer la roue de gobos du scanner en shake, 0..1. */
  scannerGoboDropShakeStart: 0.15,
  /** Nombre de positions de vitesse de la rotation de gobos, de lente à rapide. */
  scannerGoboRotationSteps: 64,
  /**
   * Vitesse des moteurs du miroir d'un scanner, 0..255.
   *
   * À fond : le lissage logiciel des axes garde déjà la trajectoire douce, le
   * miroir doit donc pouvoir suivre les sauts et les figures rapides du show.
   */
  scannerMotorSpeedDmx: 255,
  /**
   * Durée d'un rôle du trio, en temps forts.
   *
   * Les trois washes mobiles tournent sur les rôles meneur, répondant et
   * relais à chaque frontière musicale (une mesure par défaut). Toutes les
   * clés `trio*` ne sont lues que lorsque le prédicat `trioProfileFor` est vrai.
   */
  trioRoleBeats: 4,
  /** Poids du meneur du trio, 0..1. */
  trioRoleLeaderWeight: 1,
  /** Poids du répondant du trio, 0..1. */
  trioRoleResponderWeight: 0.55,
  /** Poids du relais du trio quand il participe effectivement (wash fixe prioritaire). */
  trioRoleRelayWeight: 0.3,
  /** Poids d'un appareil central du trio, actif comme troisième rôle sans surmultiplication. */
  trioCenterWeight: 0.7,
  /** Plancher de présence du trio quand l'arc est calme, 0..1. */
  trioPresenceFloorCalm: 0.12,
  /** Plancher de présence du trio à pleine excitation, 0..1. */
  trioPresenceFloorFull: 0.34,
  /** Exposant de compression des bas niveaux du trio, 0..1. */
  trioCompression: 0.74,
  /** Échelle de niveau appliquée aux washes mobiles du trio, 0..1+. */
  trioMobileScale: 1.05,
  /** Échelle de niveau appliquée aux washes de fond fixes du trio, 0..1+. */
  trioWashFondScale: 1.1,
  /** Échelle de niveau appliquée aux washes d'accent fixes du trio, 0..1+. */
  trioWashAccentScale: 0.9,
  /** Gain du blanc d'impact porté par les appareils du trio, 0..1+. */
  trioImpactWhiteGain: 1,
  /** Offset de poids ajouté à un accent actif du trio, pour ne pas éteindre le répondant, 0..1. */
  trioAccentOffset: 0.08,
  /** Part minimale du niveau conservée par un côté qui ne porte pas l'accent au trio, 0..1. */
  trioAccentOffSide: 0.12,
  /**
   * Plancher de nappe des washes fixes de fond du trio pendant un impact, 0..1.
   *
   * Le creux d'espace négatif ne doit pas éteindre le fond de la salle quand
   * les accents et le relais mobile claquent : le wash de fond garde une part
   * de sa lumière, hors creux planifié.
   */
  trioFondImpactFloor: 0.35,
} as const;
