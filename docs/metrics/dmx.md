# Métriques de lumière DMX

Mesure la lumière que le directeur envoie réellement aux appareils, morceau par
morceau, pour régler le strobe, le contraste et le mouvement avec des chiffres
plutôt qu'à l'œil.

```bash
bun run measure:dmx --label baseline
bun run measure:dmx --label avant-strobe
bun run measure:dmx --label apres-strobe --patch ~/patch.json
```

Sortie par défaut : `docs/metrics/dmx-<label>.json` (JSON à clés triées) et un
tableau récapitulatif sur la sortie standard.

## Méthode

1. Le corpus de mesures existant est rechargé (`tests/support/corpus.ts`, même
   cache que `bun run measure`).
2. Pour chaque morceau, le plan est construit avec `buildShowPlan`, puis une
   `FrameState` minimale est calculée avec les mêmes expressions que
   `renderFrame` (sans toile, sans dessin).
3. Le directeur produit l'univers DMX à `40 Hz`, la cadence du transport.
4. Pan et tilt sont lissés avec la même constante de temps et les mêmes
   vitesses maximales que le pont navigateur (`AppDmx`), sinon un saut de scène
   compterait comme une vitesse que le moteur ne peut pas atteindre.
5. L'univers est décodé appareil par appareil : dimmer, strobe, teinte RVB ou
   roue, pan et tilt, en annulant `min`, `max` et l'inversion du patch.
6. Le réducteur pur `src/core/dmx/metrics.ts` agrège les échantillons.

Sans `--patch`, la salle de référence du projet est utilisée : quatre PAR RGBW
aux coins (les deux du fond en accent) et deux washes mobiles contre les murs
latéraux. Un patch explicite doit être au format stocké par l'application.

## Champs du JSON

Chaque morceau contient :

| champ | sens |
| --- | --- |
| `sampledFrames` | nombre d'images DMX mesurées |
| `durationSec` | durée couverte par la mesure |
| `fixtureCount` | nombre d'appareils du patch |
| `dimmerMean` | moyenne temporelle du dimmer moyen de la salle, 0..1 |
| `dimmerP95` | 95e centile du dimmer moyen de la salle |
| `dimmerStdDev` | écart-type temporel du dimmer moyen : le contraste |
| `blackShare` | part du temps où la salle est sous le seuil de noir |
| `strobeShare` | part du temps où au moins un appareil strobe |
| `strobeEventCount` | nombre d'événements de strobe |
| `strobeEventsPerMinute` | cadence des événements de strobe |
| `strobeFrequencyChangesPerMinute` | changements de fréquence du strobe émis, par minute |
| `strobeMaxContinuousSec` | plus longue plage de strobe continu, en secondes |
| `strobeMinHoldSec` | plus courte tenue d'une fréquence active avant changement, en secondes |
| `strobeHardware` | mêmes trois mesures lues sur le canal strobe matériel |
| `strobeSoftware` | mêmes trois mesures lues sur le gate strobe logiciel |
| `hueStdDevDeg` | écart-type circulaire des teintes mesurées, en degrés |
| `angularSpeedMeanDegPerSec` | moyenne des vitesses moyennes des appareils |
| `angularSpeedMaxDegPerSec` | plus grande pointe de vitesse observée |
| `rest` | fenêtres de repos : images, durée, dimmer, noir, part de strobe |
| `sides.gauche` / `centre` / `droite` | dimmer moyen, noir et strobe par côté |
| `fixtures[]` | les mêmes indicateurs appareil par appareil |
| `windows[]` | découpage temporel (`windowSec`, 10 s par défaut) |
| `cues[]` | mêmes métriques réduites par fenêtre de cue : scènes, repos et retraits |

Chaque entrée de `cues[]` porte `cue`, `role`, `startSec`, `endSec` et les
mêmes champs que la racine du morceau. Les fenêtres sont demi-ouvertes
`[startSec, endSec)` : les scènes portent leur rôle (`intro`, `couplet`,
`refrain`, `montee`, `drop`, `finale`), les repos le rôle `repos` et les
retraits le rôle `retrait`. Un cue vide rend des zéros lisibles.

Chaque appareil de `fixtures[]` porte aussi `strobeHardware` et
`strobeSoftware`, avec les mêmes trois mesures de stabilité lues sur son canal
matériel ou sur le gate logiciel.

La racine ajoute aussi `mono`, le même rapport complet obtenu avec un patch à un
seul wash fixe RGBW : `tracks.<morceau>[...]` reste le patch multi-appareils,
`mono.<morceau>` porte la variante mono avec ses propres `cues[]`. L'agrégat
`aggregate` garde les champs historiques (`meanDimmer`, `meanStrobeShare`,
`meanStrobeEventsPerMinute`, `meanRestStrobeShare`, plus `meanRestShare`), et
ajoute `aggregate.cues` et `aggregate.mono.cues`, résumés par rôle de cue :
nombre de cues, dimmer moyen, part de strobe et part de noir. Il résume aussi
les mesures de stabilité du strobe : `meanStrobeFrequencyChangesPerMinute`,
`maxStrobeContinuousSec`, `minStrobeHoldSec`, puis pour le canal matériel et le
gate logiciel `meanStrobeHardwareFrequencyChangesPerMinute`,
`maxStrobeHardwareContinuousSec`, `minStrobeHardwareHoldSec`,
`meanStrobeSoftwareFrequencyChangesPerMinute`,
`maxStrobeSoftwareContinuousSec` et `minStrobeSoftwareHoldSec`.

## Définitions

- **Dimmer de la salle** : moyenne des dimmers de tous les appareils à une
  image. Les accents éteints comptent donc comme de la lumière absente, ce qui
  correspond à ce que voit la salle.
- **Contraste** : écart-type temporel de ce dimmer moyen. Une salle qui reste
  au même niveau vaut 0 ; une salle qui alterne noir et plein vaut ~0,5.
- **Noir** : dimmer moyen inférieur ou égal à `blackThreshold` (0,02 par
  défaut). Ce n'est pas une mesure photométrique du mur, seulement l'état des
  canaux.
- **Strobe actif** : événement de strobe du directeur (`strobeFor`), côté visé
  compris. Ce n'est pas la salve de micro-strobe d'accent ouverte par un
  impact qui laisse le canal matériel allumé quelques dixièmes de seconde, ni
  l'ouverture du shutter image par image :
  on mesure la couche d'événements que la cadence de repos doit contenir.
- **Événement de strobe** : salve continue d'images actives. Un silence plus
  long que `eventGapSec` (0,15 s par défaut) ouvre un nouvel événement.
- **Fréquence et tenue du strobe** : la fréquence matérielle est relue depuis le
  canal strobe de l'univers avec la table calibrée (0 à 7 = allumé fixe, 8 à
  255 = 2,29 à 19,70 Hz) ; le gate logiciel fournit la fréquence des appareils
  sans canal dédié. `strobeFrequencyChangesPerMinute` compte les changements
  entre deux fréquences actives, `strobeMaxContinuousSec` la plus longue plage
  sans retour à zéro et `strobeMinHoldSec` la plus courte tenue avant de
  changer de fréquence, y compris la dernière tenue avant la fin du morceau.
  Les coupures à zéro ne masquent pas un changement trop rapproché : viser au
  moins `strobeHoldSec` (5 s).
- **Teinte** : calculée depuis les canaux RVB. Un mélange quasi achromatique
  (strobe blanc, accent blanc) est ignoré pour ne pas gonfler la variance. Une
  roue de couleurs utilise le cran le plus proche.
- **Vitesse angulaire** : distance pan/tilt entre deux échantillons consécutifs
  d'un même appareil, divisée par le temps écoulé, en degrés par seconde. Le
  pan suit le plus court chemin.
- **Repos** : image où le garde-fou de cadence du directeur impose une fenêtre
  de repos, hors fenêtre de drop autorisée. `rest.strobeShare` doit rester
  proche de zéro ; toute valeur franche signale une violation de la cadence.
- **Cue** : fenêtre de lecture d'un moment du plan. Le rapport multi et le
  rapport mono sont découpés de la même façon, ce qui permet de comparer un
  même moment à un appareil ou à la salle complète, avant et après un chantier
  de dramaturgie.

## Comparaison avant / après les looks

Deux mesures datées encadrent l'arrivée des looks tenus :

- `dmx-pre-looks.json` : avant les looks, après le contraste, le mouvement et
  la télécommande.
- `dmx-post-looks.json` : après les looks et les transitoires de hats/snares.

Moyennes sur les dix morceaux du corpus :

| indicateur | avant | après |
| --- | ---: | ---: |
| dimmer moyen | 0.095 | 0.172 |
| contraste | 0.097 | 0.152 |
| temps noir | 20.0 % | 10.4 % |
| strobe actif | 7.5 % | 6.9 % |
| événements de strobe | 25.8 / min | 37.7 / min |
| teinte, écart-type | 56.5° | 80.4° |
| vitesse angulaire moyenne | 2.06 °/s | 2.06 °/s |
| vitesse angulaire max | 220.5 °/s | 220.5 °/s |

Les looks rendent la salle plus présente et plus contrastée, avec davantage
d'événements de strobe mais des salves plus courtes. La vitesse mécanique ne
bouge pas, ce qui confirme que le changement vient de la grammaire lumineuse,
pas d'une accélération irréaliste des moteurs.

## Comparaison avant / après l'histoire des couleurs (#274)

Deux mesures datées encadrent le chantier des rôles de couleur, avec le même
patch de référence :

- `bun run measure:dmx --label avant-274` avant les rôles de couleur ;
- `bun run measure:dmx --label apres-274` après, la mesure lisant désormais le
  cue courant comme `renderFrame`.

Moyennes sur les dix morceaux du corpus :

| indicateur | avant | après |
| --- | ---: | ---: |
| teinte, écart-type multi-appareils | 20.2° | 1.4° |
| teinte, écart-type mono-appareil | 13.5° | 4.9° |
| dimmer moyen | 0.140 | 0.136 |
| contraste du dimmer | 0.130 | 0.149 |
| temps noir | 13.4 % | 22.5 % |
| strobe actif | 12.6 % | 12.6 % |
| vitesse angulaire max | 220.5 °/s | 220.5 °/s |

L'accent n'étant plus posé sur un côté pendant tout un cue, la teinte mesurée
devient stable autour de la dominante de chaque scène. La dérive solo bornée à
±12° réduit aussi l'écart mono-appareil. Les rôles de couleur ne touchent pas au
strobe ni aux moteurs. Côté écran, le rôle `blanc` d'un cue ajoute un lavage
blanc bref par `screenCueWhite`, borné par le budget de flashs et coupé en mode
réduit.

Point à surveiller : le temps noir multi-appareils passe de 13.4 % à 22.5 %.
Cette hausse vient surtout de la lecture du cue et des looks dans la mesure,
qui ne pose plus d'accent de côté toute la scène ; le rapport par rôle garde
le drop à 0.0 % de noir. Toute nouvelle mesure doit vérifier que le noir reste
hors des impacts et sous 25 %.

Sur le show monolight de référence (`bun tools/color-story.ts`), le blanc de
ponctuation hors strobe reste minoritaire dans chaque section :

| section | voyage de teinte | part de blanc | blanc ponctuel hors strobe |
| --- | ---: | ---: | ---: |
| intro | 128.2° | 0.3 % | 0.3 % |
| couplet | 676.3° | 8.6 % | 0.8 % |
| montée | 257.9° | 36.5 % | 1.9 % |
| drop | 153.1° | 11.1 % | 1.1 % |
| refrain | 261.5° | 13.6 % | 0.5 % |

Le blanc visible dans une section vient presque uniquement des strobes blancs ;
le canal W lui-même ne ponctue que 0.3 à 1.9 % des images allumées hors strobe.
L'identité de teinte et d'accent entre occurrences d'un groupe ou d'un thème
reste à 0.0° d'écart sur le corpus.

## Couple fixe + mobile : mouvement angulaire

Mesures sur la timeline de référence `monolightFrames({ seed: 7 })`, patch du
couple exact (un PAR fixe à `(-5, 0, 3.5)`, un wash mobile à `(5, 0, 0)` de
`panZeroDeg = -90`), cadence DMX 40 Hz. Après la session 3, le balayage pan
sinus est déjà calé sur les bords élargis de l'écran et la vitesse mesurée reste
sous la limite moteur : la session 5 ne change pas le comportement et verrouille
ces chiffres par des tests de non-régression dans
`tests/unit/dmx-pair-movement.test.ts`.

| indicateur | avant session 5 | après session 5 | garde-fou |
| --- | ---: | ---: | --- |
| vitesse pan max | 84,7 °/s | 84,7 °/s | ≤ 180 °/s (`panMaxSpeedDegPerSec`) |
| pas pan max par trame | 2,12° (1 pas DMX brut) | 2,12° (1 pas DMX brut) | aucun saut, pas brut ≤ 1 |
| span pan réel p5-p95 | 34° (299..332° sur 540) | 34° (299..332° sur 540) | 25 à 40° |
| valeurs DMX pan distinctes | 17 | 17 | ≥ 8 |
| pan saturé (≤ 1° ou ≥ 539°) | 0 % | 0 % | aucun |
| pan sur la visée centre | 0 % | 0 % | aucun |
| vitesse tilt max | 1694 °/s à 32,00 s | 1694 °/s à 32,00 s | hors axe pan, limite connue |
| span tilt de montée p5-p95 | 28° | 28° | levée amplifiée conservée |
| présence intro (avec cue / sans cue) | 5 % / 7 % | 5 % / 7 % | stable |
| somme dimmers moyenne (avec cue / sans cue) | 0,47 / 0,57 | 0,47 / 0,57 | stable |
| corrélation dimmers fixe/mobile | 0,24 / 0,20 | 0,24 / 0,20 | stable |
| écart teinte médian | 134° | 134° | stable |
| blanc du drop (part allumée) | 16,9 % | 16,9 % | couvert par `dmx-pair.test.ts` |
| débuts de strobe sur le temps (≤ 80 ms) | 68 % (48/71) | 68 % (48/71) | stable |

Le pan reste dans la plage intérieure sûre (raw 42..170, pan 90..340° côté
physique) sans traverser le zéro ni le repli de tour. Chaque frontière de
section, y compris l'entrée de drop, ne produit ni pas de plus d'un cran brut
ni vitesse supérieure à la limite moteur : le recadrage écran est déjà en cours
pendant la fin de montée et l'entrée de drop prolonge le balayage.

Limite connue hors axe pan : à l'entrée de drop, le tilt retombe de la levée de
montée vers la visée écran en une trame, mesuré jusqu'à 1694 °/s. Le pan, lui,
reste continu ; le tilt de montée amplifié n'est pas modifié par la session 5.

## Limites

- La mesure porte sur les octets DMX et sur l'état du directeur, pas sur la
  lumière réellement émise : ni photométrie, ni position des faisceaux dans la
  salle, ni rendu du mur.
- Le strobe est mesuré depuis l'état du directeur, pas depuis une détection de
  scintillement dans le dimmer. Un appareil sans canal strobe qui hache son
  dimmer est donc compté comme la salle, pas appareil par appareil.
- Un patch différent change l'échelle : comparer deux labels avec le même
  patch, ou noter le patch dans le nom du label.
- Le pas de 40 Hz échantillonne les événements plus courts qu'une trame DMX,
  mais ne remplace pas une capture du bus réel.
- Ce n'est pas un test de CI : le corpus audio et les analyses vivent hors du
  dépôt. Le JSON sert de trace datée, pas de vérité versionnée.
