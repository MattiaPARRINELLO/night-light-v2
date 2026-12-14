# Métriques du harnais

## Produire une mesure

```bash
bun scripts/measure.ts --label baseline
bun scripts/measure.ts --label A
bun scripts/measure.ts --label B
bun scripts/measure.ts --label fusion
```

`--label` écrit `docs/metrics/<label>.json`. On peut aussi donner un chemin
explicite : `--out docs/metrics/mon-essai.json`.

Le script :

1. régénère le corpus s'il manque (`tests/support/make_fixture.py corpus`) ;
2. analyse chaque piste avec le VRAI `analyze_file` (via
   `scripts/analyze_corpus.py`) ;
3. construit le plan avec `buildShowPlan` ;
4. échantillonne le rendu à 30 images/s avec `renderFrame` sur un contexte
   factice (mêmes chemins de code, sans rasterisation) ;
5. écrit un JSON à clés triées.

### Corpus long de dramaturgie

Le corpus de référence long vit hors git (`tests/fixtures/drama-corpus/`) et
est décrit par le manifeste versionné `tests/support/drama_corpus.json` :
quatre pistes de 3 à 6 minutes couvrant deux structures contrastées
(`couplet-refrain`, `montees-drops`), une structure `lineaire` et un
instrumental. Pour le mesurer à la main, sans le faire tourner en CI :

```bash
bun scripts/measure.ts --corpus drama --label drama-baseline
bun tools/plan-report.ts --corpus drama
```

La première commande génère puis analyse le corpus via
`tests/support/make_drama_corpus.py` (audio et analyses restent hors git). Seuls
le manifeste et les réducteurs sont testés unitairement en CI.

Le JSON est reproductible à l'octet près **hors section `timing`** (temps de
calcul et mémoire). C'est vérifié : deux exécutions successives donnent le même
objet une fois `timing` retiré.

## Comparer deux mesures

```bash
bun scripts/compare-metrics.ts docs/metrics/baseline.json docs/metrics/A.json
```

Légende : `▲` amélioré, `▼` dégradé, `=` stable, `◆` changement neutre (donnée
de direction artistique, pas un critère de qualité). Les seuils sont documentés
en tête de `scripts/compare-metrics.ts` : 0,5 point pour les parts, 1° pour les
teintes, 0,5 pour les compteurs, 2 % en relatif sinon.

## Lire les champs

| chemin | sens |
| --- | --- |
| `tracks.<piste>.analysis` | durée, tempo, nombre de temps/onsets/montées |
| `tracks.<piste>.plan.sceneCount` | nombre de scènes |
| `plan.familyHistogram` | histogramme des familles |
| `plan.topFamilyShare` | part de la famille la plus fréquente |
| `plan.brightSceneShare` | part de scènes où `brightness > 0,62` (saturation) |
| `plan.adjacentHueGapMinDeg` | plus petit écart de teinte entre scènes voisines |
| `plan.hueWindowDeg` | amplitude de teinte utilisée sur le morceau |
| `render.maxHueDeltaDeg` | plus grand saut de teinte image à image |
| `render.maxHueDeltaOutsideEventDeg` | idem, hors drop/variation |
| `render.maxDriftFromSceneHueDeg` | dérive max depuis la teinte de la scène |
| `render.flashesPerMinute` | cadence mesurée, sans plafond (donnée de DA) |
| `render.dropFlashAlphaMedian` | alpha médian des flashs de drop |
| `render.ordinaryFlashAlphaMedian` | alpha médian des flashs ordinaires |
| `render.backgroundLightnessMin` | luminosité minimale du fond (écran noir) |
| `render.rawEnergyBelowFloorShare` | part d'images sous le plancher d'énergie brute |
| `render.visibleEnergyBelowFloorShare` | idem sur l'énergie visible (doit rester 0) |
| `plan.dramaturgy.roleContrast` | moyenne d'intensité prévue par rôle, amplitude et écart-type entre rôles |
| `plan.dramaturgy.rests` | part de repos planifiés et de retraits, durées, profondeurs |
| `plan.dramaturgy.repetition` | paires de scènes de même famille espacées d'au moins 20 s, part de scènes répétées, retours de thème |
| `plan.dramaturgy.themeIdentity` | thèmes de refrain, cohérence de teinte et de famille, adhérence à la palette |
| `plan.dramaturgy.boundaryAlignment` | part des frontières de scène alignées à 0,12 s d'une mesure, écart moyen, part événement/beat |
| `render.brightnessBySection[]` | luminosité moyenne, min, max et p95 du fond par section musicale |
| `render.sectionBrightnessRange` | écart de luminosité moyenne entre la section la plus claire et la moins claire |
| `render.roleBrightness` | luminosité moyenne du fond par rôle de scène, amplitude et écart-type |
| `timing.medianMs` / `p95Ms` | coût du rendu par image |
| `timing.peakMemoryBytes` | croissance de RSS observée pendant la piste |

### Définitions de dramaturgie

- **Contraste entre rôles** : moyenne de l'intensité prévue (plan) ou de la
  luminosité du fond (rendu) pour chaque rôle de scène, puis écart entre le
  rôle le plus haut et le plus bas (`range`) et écart-type des moyennes.
- **Part de repos** : durée couverte par l'union des fenêtres `rests` du plan,
  divisée par la durée du morceau. Les retraits avant impact sont mesurés à
  part (`withdrawalShare`). Seules les fenêtres et non leur profondeur entrent
  dans la part.
- **Répétition à distance** : pour deux scènes de même famille, distance entre
  la fin de la première et le début de la seconde. Une paire compte au-delà de
  20 s ; `repeatedSceneShare` est la part des scènes qui appartiennent à au
  moins une paire ; `themeReturnCount` compte les retours du même thème de
  refrain à cette distance.
- **Identité de thème** : pour chaque clé `refrain.key`, part des occurrences
  qui gardent la teinte (à 1° près) et la famille de la première occurrence.
  `paletteShare` vérifie que toutes les scènes restent dans les couleurs du
  morceau (`plan.track.colors`).
- **Alignement des frontières** : chaque début de scène, sauf la première, est
  comparé au début de mesure le plus proche dans `plan.barStarts`. `eventShare`
  compte les frontières issues d'un événement musical, `beatShare` celles
  forcées par la coupure de sécurité `beat`.
- **Luminosité par section** : luminosité HSL du fond (même formule que
  `backgroundLightness*`), moyennée sur chaque section de `analysis.sections`.
  Les valeurs servent de proxy reproductible de la lumière émise sans
  rasterisation.

### Note sur « alpha du fond »

`drawBackground` (`src/core/render.ts:95-96`) peint un fond **opaque** : son
alpha vaut toujours 1, il ne peut donc pas révéler un écran noir. Le harnais
mesure à la place la **luminosité HSL** des deux arrêts du dégradé, calculée
avec les mêmes expressions que le rendu. C'est la métrique `backgroundLightness*`.
