# Tester

## Installation et suite complète

```bash
bun install                 # précondition : sans node_modules, tsc échoue (TS2688)
uv sync                     # environnement Python (pytest, librosa, ruff)
bun run check               # install + typecheck + lint + tests, arrêt au premier échec
```

`bun run test` exécute les trois étapes et agrège les échecs :

```bash
bun run typecheck           # tsc --noEmit
bun run test                # types + tests front (bun test) + tests serveur (pytest)
bun run lint                # oxlint + ruff
```

La mesure de référence (nombre de tests, durée, versions) est dans
[`baseline.md`](baseline.md).

## CI et plateformes

- Job `core` : lint, types, tests front et serveur, build sur **Linux, Windows et
  macOS** à chaque push `main` (Ubuntu seul sur les PR, pour garder la revue
  courte).
- Job `browser` : parcours Playwright critiques (accueil et assistant, dépôt,
  analyse, show, dashboard, bibliothèque, diagnostic) sur la même matrice.
- Job `packaging` : build PyInstaller puis `bun run smoke:binary` (lancement,
  health, page, arrêt) sur les trois OS, uniquement sur `main` et en lancement
  manuel.
- Sous Linux seulement, le même job compile le lanceur Rust et lance
  `bun run smoke:launcher` : fermer la fenêtre kiosque et envoyer `SIGTERM`
  doivent tous deux arrêter le serveur, sans orphelin. macOS et Windows ne
  suivent pas le processus de la fenêtre, donc la fumée n'y testerait rien.
- `bun run check:artifacts` vérifie l'absence de secret connu, de clé et de
  chemin personnel dans `dist/` et `packaging/dist/`.
- Chaque job publie sa durée dans le résumé du run (`scripts/ci-timing.mjs`) et
  a un `timeout-minutes`.

Les tests qui dépendent d'une plateforme portent un marqueur `linux`,
`windows` ou `macos` **et** un `skipif` explicite près du test. En plus,
`tests/conftest.py` saute automatiquement tout test marqué sur une autre
plateforme : un oubli de `skipif` produit un saut visible, jamais un faux
négatif. Comme la CI exécute les trois OS, ces sauts ne masquent pas un test
qui ne tournerait nulle part.

Vérifier un seul système en local reste possible :

```bash
uv run pytest tests -q -m linux      # seulement les tests Linux
uv run pytest tests -q -m "not windows and not macos"
```

## Tests front et serveur

- Front : `tests/unit/*.test.ts` (cœur pur, rendu, plan, contrats).
- Serveur : `tests/unit/test_*.py` (analyse, API, robustesse).
- Navigateur : `tests/e2e/*.mjs`, à lancer séparément (`bun run check:browser`,
  `check:sync`, etc.) — ils exigent Playwright et un build.
- Accessibilité : `bun run check:a11y` mesure le contraste WCAG du dashboard,
  vérifie les rôles, l'ordre de focus, le blackout clavier et la réduction des
  flashs. Le périmètre et les limites sont dans
  [`accessibility.md`](accessibility.md).

Les tests marqués `test.failing` documentent un bug de production **connu** :
ils réussissent tant que le bug est là et échouent dès qu'il est corrigé (il
faut alors retirer le marqueur). Chacun référence le `fichier:ligne` fautif et
la valeur mesurée. La liste courante (et la justification de chaque écart
assumé) est dans la section 8 de
[`integration-report.md`](integration-report.md) ; le rapport
[`test-harness-report.md`](test-harness-report.md) est l'instantané de la tâche
D0–D9 et ne doit plus servir de référence.

## Corpus de référence

Le corpus n'est **pas committé**. Il est régénéré en moins de 10 s, à
l'identique (même hash SHA-256), par :

```bash
uv run python tests/support/make_fixture.py corpus tests/fixtures/corpus
```

Dix pistes couvrent : aigus denses, basses seules, voix médiane, trois drops,
aucune montée, silence au milieu, durée courte, tempo douteux, niveau -40 dBFS,
niveau saturé. Le manifeste `manifest.json` décrit ce que chaque piste doit
provoquer. Les tests de propriété consomment des analyses **réelles** de ce
corpus (cache dans `tests/fixtures/analyses/`, régénéré automatiquement).

### Corpus long de dramaturgie (hors CI)

Pour mesurer la dramaturgie sur des morceaux de 3 à 6 minutes, le manifeste
versionné `tests/support/drama_corpus.json` décrit quatre pistes déterministes :
`couplet-refrain`, `montees-drops`, `lineaire` et un `instrumental`. L'audio et
les analyses sont générés hors git par `tests/support/make_drama_corpus.py`
dans `tests/fixtures/drama-corpus/` (ignoré). Aucune étape de CI standard ne
génère ni n'analyse ce corpus lourd : seuls le manifeste et les réducteurs purs
(`tests/support/dramaturgy_metrics.ts`, `src/core/dmx/metrics.ts`,
`src/core/dmx/monolight.ts`) sont testés unitairement.

```bash
bun scripts/measure.ts --corpus drama --label drama-baseline
bun tools/plan-report.ts --corpus drama
bun run measure:dmx --label drama-dmx
```

Les champs de dramaturgie mesurés (contraste entre rôles, part de repos,
répétition à distance, identité de thème, alignement des frontières,
luminosité par section) et le rapport DMX mono/multi par cue sont documentés
dans [`metrics/README.md`](metrics/README.md) et
[`metrics/dmx.md`](metrics/dmx.md).

## Harnais de métriques

Point d'entrée unique pour comparer avant/après avec les mêmes chiffres :

```bash
bun run measure --label baseline
bun run measure --label A
bun run compare-metrics docs/metrics/baseline.json docs/metrics/A.json
```

Le JSON contient trois blocs par piste : `plan`, `render`, `timing`. Tous les
champs sont décrits dans [`metrics/README.md`](metrics/README.md). Le JSON est
stable à l'octet près hors `timing` : une deuxième exécution doit produire le
même objet (comparer avec un diff en retirant `timing`).

### Lire `compare-metrics`

```
métrique                        baseline   A          écart    ▲/▼/=
part famille dominante          39.2 %     24.1 %     -15.1 %  ▲
dérive max depuis la scène      50.5°      62.0°      +11.5°   ▼
```

- `▲` : amélioration ; `▼` : dégradation ; `=` : sous le seuil ; `◆` :
  changement neutre (cadence de flashs, nombre de scènes — données de DA).
- Seuils documentés en tête de `scripts/compare-metrics.ts` : 0,5 point pour
  les parts, 1° pour les teintes, 0,5 pour les compteurs, 2 % en relatif sinon.
- Les valeurs affichées sont des **moyennes sur le corpus**. Pour un détail par
  piste, ouvrir les deux JSON et comparer `tracks.<nom>`.

## Budget de performance

Les budgets de démarrage, d'analyse, de mémoire et de rendu sont mesurés par un
harnais dédié, avec une baseline versionnée :

```bash
bun run build
bun run perf:budget
```

Le protocole, les seuils, la machine de référence et les limites connues sont
décrits dans `docs/performance.md`.

## Goldens visuels

`tests/golden/` contient cinq PNG de référence (320×180) produits par le vrai
moteur Chromium sur un morceau synthétique (`tests/support/golden_track.ts`) :
calme, montée, impact, intense, et la même image en mode réduit. Aucun audio,
aucune analyse librosa, donc les mêmes entrées sur toutes les machines.

```bash
bun run golden          # compare, échoue au-delà du seuil
bun run golden:update   # régénère les références (changement voulu uniquement)
```

Règles :

1. Un pixel est différent quand un canal dépasse 3 niveaux (0-255).
2. La part de pixels différents doit rester sous **2 %** : c'est la tolérance
   aux variations de rastérisation entre versions de Chromium, documentée et
   appliquée dans `tests/support/golden_track.ts`, pas enfouie dans le test.
3. Les références se mettent à jour explicitement via `bun run golden:update`,
   jamais automatiquement, et se livrent dans le même commit que le changement.
4. L'ensemble des références reste sous 2 Mo (environ 580 Ko aujourd'hui).

`bun test tests` ignore ces tests : ils ne tournent que via `GOLDEN=1`, ce que
`bun run golden` pose. La CI lance `bun run golden` dans le job `core` sous
Linux seulement : les runners Windows et macOS peuvent rasteriser avec de très
légers écarts, et une référence versionnée doit avoir une seule autorité.

Les parcours `check:*` vérifient des comportements (éléments présents, lecture
qui avance, absence d'erreur console), pas des pixels : ils ne remplacent donc
pas les goldens.

## Bench rap de référence

Quatre titres rap sont marqués `"reference": true` dans
`tests/support/real_corpus.json` (Bigflo & Oli « Minimum », « Focus »,
« Karma » ; Laylow « Gogo »). Leur vérité terrain proposée vit dans
`tests/ground-truth/` (format et procédure de correction dans son README).

```bash
uv run python tools/real_corpus.py      # audio + analyses (hors git)
bun run eval:ref                        # BPM, drops, sections, rôles
bun run shots:ref                       # captures 1080p + mesures d'éclairage
```

`eval:ref` compare les drops avec ±0,5 s. Aucun de ces outils ne tourne en CI :
ils exigent le cache audio Deezer et les analyses réelles.

## Outillage manuel (hors CI)

Trois scripts servent à instrumenter à la main ; aucun ne tourne en CI.

| script | usage |
| --- | --- |
| `uv run python bench/bench_analysis.py <fichier>` | chronomètre chaque étape de l'analyse librosa (chargement, onset, beat_track, STFT, analyse complète) et affiche tempo, sections, montées |
| `uv run python scripts/analyze_corpus.py --corpus tests/fixtures/corpus --out /tmp/analyses.json` | analyse tout le corpus dans un JSON au contrat du front (`measure.ts` l'appelle lui-même sur un fichier temporaire) |
| `uv run python scripts/bench_chronology.py <fichier…>` | mesure la chronologie réelle résolution + analyse (cache audio et cache d'analyse compris), sans dépendre de Deezer |

`bench/` ne fait pas partie de la suite de tests : c'est un profileur ponctuel,
à lancer sur un fichier précis quand une analyse paraît lente.
