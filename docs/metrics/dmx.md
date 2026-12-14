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

La racine ajoute aussi `mono`, le même rapport complet obtenu avec un patch à un
seul wash fixe RGBW : `tracks.<morceau>[...]` reste le patch multi-appareils,
`mono.<morceau>` porte la variante mono avec ses propres `cues[]`. L'agrégat
`aggregate` garde les champs historiques (`meanDimmer`, `meanStrobeShare`,
`meanStrobeEventsPerMinute`, `meanRestStrobeShare`, plus `meanRestShare`), et
ajoute `aggregate.cues` et `aggregate.mono.cues`, résumés par rôle de cue :
nombre de cues, dimmer moyen, part de strobe et part de noir.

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
  compris. Ce n'est pas le micro-strobe de temps fort qui laisse le canal
  matériel allumé presque en continu, ni l'ouverture du shutter image par image :
  on mesure la couche d'événements que la cadence de repos doit contenir.
- **Événement de strobe** : salve continue d'images actives. Un silence plus
  long que `eventGapSec` (0,15 s par défaut) ouvre un nouvel événement.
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
