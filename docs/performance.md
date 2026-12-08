# Budget de performance

Les budgets de l'issue #125 sont mesurés par un harnais reproductible, pas
relevés à la main. La commande écrit un JSON, le compare à une baseline
versionnée et imprime un verdict par budget.

```bash
bun run build            # l'API sert dist/
bun run perf:budget      # mesure, écrit docs/metrics/performance-latest.json
```

Pour figer une nouvelle référence :

```bash
bun run perf:budget -- --update-baseline
```

Le fichier `docs/metrics/performance-baseline.json` est alors réécrit. Il
contient la machine, la date, la commande, le protocole et toutes les mesures.
`docs/metrics/performance-latest.json` est le résultat de la dernière
exécution ; il n'est pas une référence et peut être ignoré par Git.

## Seuils

| budget | seuil | mesure sur la machine de référence |
| --- | --- | --- |
| Démarrage jusqu'au dashboard utilisable | moins de 5 000 ms | 3 182 ms |
| Serveur prêt (`/api/health`) | information | 2 855 ms |
| Dashboard utilisable après navigation | information | 253 ms |
| Analyse d'un morceau de 4 minutes | moins de 30 000 ms | 9 902 ms (temps réel ×24) |
| RSS au repos, serveur et worker | moins de 1 Gio | 595 Mio |
| Pic de RSS pendant l'analyse | documenté, sans seuil dur | 971 Mio |
| Rendu du show en 1920×1080 | 60 img/s, plancher 55 | 59,9 img/s |
| Rendu du show en 3840×2160 | information, pas de seuil | 60 img/s, surface interne 2 828×1 591 |

Le plancher de 55 img/s pour le rendu est une marge de mesure : `rAF` oscille
autour de 59,9 et une machine légèrement chargée perd deux images. La cible
reste 60.

En 4K, la surface interne est plafonnée par `renderPixelRatio` (environ
2 560×1 760) : le spectacle garde 60 img/s en dessinant moins de pixels, ce qui
est le comportement attendu, pas une contre-performance. La mesure publie la
taille réellement dessinée (`sample.surface`) pour que le chiffre reste
honnête.

Machine de référence du 2026-12-08 :

- Intel Core Ultra 7 258V, 8 threads, 31 Gio de RAM, Linux 6.18 ;
- Chromium 156 headless avec accélération matérielle
  (`ANGLE (Intel, Mesa Intel(R) Graphics (LNL), OpenGL ES 3.2)`) ;
- Bun 1.4.5, Node 26.3.0.

Ces valeurs sont celles du fichier
`docs/metrics/performance-baseline.json`, pas une promesse universelle.

## Protocole

Le harnais `scripts/perf-budget.ts` :

1. génère une piste synthétique de 240 s avec
   `tests/support/make_fixture.py rich:240`, plus une piste de 12 s pour le
   préchauffage ;
2. lance un vrai serveur Uvicorn sur un port libre, avec `CACHE_DIR`,
   `DATA_DIR`, `CONFIG_DIR` et `SESSION_DIR` dans un dossier temporaire neuf :
   aucun cache d'une exécution précédente ne peut fausser l'analyse ;
3. ouvre Chromium avec l'accélération matérielle quand elle existe, puis charge
   `dashboard.html` et attend que la page soit utilisable (limites affichées).
   Le lancement à froid du navigateur est exclu, le serveur ne l'est pas ;
4. laisse le préchauffage numba du démarrage se terminer, lit le RSS au repos,
   puis analyse la piste de 12 s pour chauffer le worker, et mesure la piste de
   240 s sur un chemin froid. Un cache touché fait échouer la mesure ;
5. échantillonne toutes les 100 ms le RSS du serveur et de ses descendants
   (`ps -axo pid=,ppid=,rss=`), worker d'analyse compris ;
6. ouvre l'écran de show, le cale sur un faux lecteur
   (`tests/support/fake_playerctl.py`), puis lit le compteur d'images du
   dashboard sur deux fenêtres de 6 s, en 1920×1080 puis en 3840×2160 ;
7. écrit un JSON à clés triées, puis compare chaque mesure à la baseline
   précédente.

Variables d'environnement forcées : `ONBOARDING_COMPLETED=1`, `WHISPER_ALIGN=0`,
`NIGHTLIGHT_OPEN_BROWSER=0`. L'alignement Whisper est désactivé pour mesurer le
cœur d'analyse audio, pas un téléchargement de modèle.

## Options

```bash
bun run perf:budget -- --skip-browser     # analyse et mémoire seulement
bun run perf:budget -- --skip-analysis    # démarrage et rendu seulement
bun run perf:budget -- --skip-render      # pas de fenêtre de show
bun run perf:budget -- --report-only      # ne sort jamais en erreur sur un budget
bun run perf:budget -- --out /tmp/perf.json
bun run perf:budget -- --keep             # conserve le dossier temporaire
```

## Lire un résultat

Le JSON contient :

- `machine` : OS, CPU, RAM, version de Bun, version de Chromium et backend
  graphique (`renderer`) ;
- `protocol` : fixture, cache, préchauffage, taille des fenêtres ;
- `measurements.startup`, `measurements.analysis`, `measurements.render` ;
- `budgets` : pour chaque ligne, `measured`, `limit`, `status`
  (`pass`, `fail`, `info`, `skipped`) et une phrase explicative ;
- `limits` et `errors` : ce qui n'a pas pu être mesuré et pourquoi.

Pour suivre une dérive, comparer deux JSON :

```bash
bun run perf:budget
python3 - <<'PY'
import json
base = json.load(open("docs/metrics/performance-baseline.json"))
last = json.load(open("docs/metrics/performance-latest.json"))
for key in ("startup", "analysis", "render"):
    print(key, base["measurements"][key], last["measurements"][key])
PY
```

Le harnais imprime déjà l'écart avec la baseline après chaque exécution.

## En intégration continue

Le job `performance` de `.github/workflows/ci.yml` lance la mesure en
`--report-only` sur `ubuntu-24.04`, publie le résumé dans le step summary et
téléverse le JSON en artefact. Il n'est pas une porte bloquante.

Raisons : les runners GitHub sont partagés, le CPU est variable, et le
navigateur headless y retombe souvent sur SwiftShader, donc sans accélération
matérielle. Un seuil strict produirait des échecs aléatoires. Le job répond à
« les budgets sont mesurés et publiés » et laisse le verdict bloquant aux
exécutions sur une machine de référence.

Ce qui est mesuré en CI : démarrage serveur, dashboard utilisable, analyse de
4 minutes, RSS au repos et pic, rendu 1080p et 4K. Ce qui n'est pas garanti :
les fps avec GPU, la stabilité du RSS d'un runner à l'autre, et la
représentativité d'une piste synthétique par rapport à un vrai morceau Deezer.

## Limites connues

- La piste de référence est synthétique, avec tempo et sections connus. Elle
  stresse l'analyse (4 minutes, plusieurs couches) sans dépendre d'un fichier
  Deezer ni d'un cache.
- Le RSS est échantillonné à 100 ms : un pic plus court que cette période peut
  être manqué. Les valeurs publiées sont des maxima observés, pas des bornes
  théoriques.
- Le rendu dépend du backend graphique. Sans GPU, Chromium utilise SwiftShader
  et le 1080p tombe autour de 34 img/s sur la machine de référence ; ce chiffre
  est alors affiché comme tel dans `machine.renderer` et ne doit pas être
  comparé à la cible 60.
- Le mode 4K mesure une surface plafonnée, pas 8,3 Mpx dessinés. C'est le
  comportement du produit, documenté dans `src/core/series.ts`.
- Windows et macOS ne sont pas mesurés par le harnais : le calcul du RSS par
  arbre de processus n'y est pas implémenté. La mesure CI reste Linux.
