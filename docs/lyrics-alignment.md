# Alignement mot à mot des paroles

Les paroles viennent de LRCLIB : le texte est déjà juste, et il porte souvent des
timings de ligne. L'alignement Whisper ne retranscrit pas le morceau, il retrouve
**quand** chaque mot du texte connu est chanté. Les mots et la ponctuation ne
changent donc jamais, seuls les timings sont précisés.

## Installation

Le paquet est optionnel pour ne pas alourdir une installation qui n'en veut pas :

```bash
uv sync --extra align
```

Le premier calcul télécharge le modèle (`small` : 0,5 Go, `medium` : 1,5 Go) dans
le cache Hugging Face. Les calculs suivants sont hors ligne.

Réglages, dans `.env` :

```dotenv
WHISPER_ALIGN=1
WHISPER_MODEL=small
```

- `WHISPER_MODEL=small` : premiers résultats en quelques secondes, moins d'une
  minute pour un morceau de 4 min.
- `WHISPER_MODEL=medium` : frontières de mots plus fines, avec un modèle plus
  lourd à charger et à faire tourner.
- `WHISPER_ALIGN=0` : désactive complètement l'alignement, même si le paquet est
  installé.

Sans `faster-whisper`, le serveur continue de servir les timings LRCLIB et
l'endpoint répond `available: false`.

Les morceaux dont LRCLIB fournit déjà des timings mot à mot ne passent pas par
Whisper par défaut : leurs mots sont conservés tels quels. Trois exceptions :

- `WHISPER_ALIGN_WORD_SYNCED=1` force l'alignement même dans ce cas ;
- les timings LRCLIB manifestement artificiels (durées toutes identiques, mots
  de durée nulle, débuts qui reculent) déclenchent l'alignement ;
- `WHISPER_ALIGN=0` désactive tout.

## Rentabilité

Sur un morceau où LRCLIB ne donne que les lignes, l'alignement apporte
réellement le mot à mot. Sur « DU RAP HARDCORE » : 84,8 % des mots appariés
directement, 15,2 % interpolés. Sur « Minimum ! » : 70,2 % et 29,8 %.

Sur un morceau déjà mot à mot, le gain est moins évident. En prenant un
alignement `medium` comme référence sur les 60 premières secondes de « Focus » :

| Source | Écart moyen | Médiane | p90 |
|---|---|---|---|
| LRCLIB | 85 ms | 60 ms | 199 ms |
| Whisper small | 230 ms | 86 ms | 245 ms |

Autrement dit, sur ce morceau, les timings LRCLIB sont plus proches de la
référence que ceux du petit modèle. C'est pour cela qu'ils sont conservés par
défaut. Si tu veux forcer Whisper sur ces morceaux, utilise plutôt `medium` :

```dotenv
WHISPER_ALIGN_WORD_SYNCED=1
WHISPER_MODEL=medium
```

## Diagnostic

`GET /api/health` expose :

```json
"whisper": { "available": true, "model": "small" }
```

Si `available` vaut `false`, le paquet n'est pas installé dans le `.venv` utilisé
par le serveur, ou le serveur tourne encore avec l'ancien code. Dans ce cas :

```bash
uv sync --extra align
```

puis redémarrer le serveur. Un processus `uvicorn` démarré avant l'installation
ne voit ni le paquet ni le nouveau module.

## Déroulement

1. L'analyse complète attache les paroles LRCLIB au payload et démarre un travail
   de fond.
2. Le morceau est découpé en lots d'environ 12 s, calés sur les lignes de paroles.
   Si la lecture démarre au milieu, le lot qui contient la position de lecture passe
   en premier. Le départ est avancé du temps de calcul estimé pour viser le lot qui
   sera encore à l'écran quand le premier résultat arrive. Les lots suivants viennent
   ensuite, puis ceux d'avant. Les lignes déjà alignées ne sont pas recalculées lors
   d'une reprise.
3. Chaque lot est transcrit avec `word_timestamps`, puis les mots entendus sont
   appariés au texte connu par programmation dynamique. Un mot mal entendu reste
   apparié si sa forme est proche ; sinon son timing est interpolé entre ses
   voisins.
4. Dès qu'un lot est aligné, le cache est réécrit et sa version augmente.
5. Le client interroge `GET /api/lyrics/alignment/{recordId}?positionMs=…` toutes
   les deux secondes. Il remplace les mots des lignes déjà alignées et garde les
   timings d'origine pour les autres. Rien n'attend la fin du morceau.

## Suivi du morceau

Le calcul mesure son propre coût (temps de calcul rapporté au temps d'audio). Avant
chaque lot, il compare la fin de ce lot à la position de lecture plus ce coût : si
le lot sera déjà derrière la musique quand son résultat arrivera, il est abandonné
et le calcul saute directement au passage chanté.

Autrement dit, l'alignement ne cherche plus à traiter le morceau du début à la fin
dans l'ordre, il cherche à être **devant** la lecture. Tant que le calcul suit le
temps réel (`small` tourne autour de 6 fois le temps réel sur un vrai morceau), rien
n'est sauté. Quand le portable chauffe ou que le modèle est plus gros, une partie
des lots est abandonnée, mais ceux qui restent arrivent à temps : les paroles
affichées sont alignées sur ce qui se chante, pas sur ce qui est déjà passé.

Les lignes abandonnées gardent leurs timings LRCLIB. Leur cache est marqué
`partial` : la prochaine écoute du morceau reprend les trous au lieu de considérer
le travail terminé.

Le cache vit dans `$CACHE_DIR/lyrics-align/<recordId>.json`. Une fois `done` et
complet, l'analyse suivante du même morceau sert directement les timings alignés.

Le texte ne vient jamais de Whisper : il reste à 100 % celui de LRCLIB. Seuls
les timings sont précisés. Sur « DU RAP HARDCORE » (67 lignes, 625 mots connus),
84,8 % des mots ont été appariés directement à un mot entendu et 15,2 % ont vu
leur timing interpolé entre deux voisins, à cause d'un mot mal entendu ou d'une
absence dans la transcription.

## Coût

Mesures sur la machine de développement (Core Ultra 7 258V, 8 threads,
`faster-whisper` int8), sur les 60 premières secondes de « Focus » :

| Réglage | Vitesse | Mots appariés |
|---|---|---|
| paroles du lot passées en `initial_prompt` | ~2x le temps réel | 36 % |
| sans prompt | ~6x le temps réel | 74 % |

Donner au modèle les paroles exactes du lot ne l'aide pas : il les recopie, avec
des timings qui décrochent de l'audio, et il met presque trois fois plus de
temps. L'alignement n'envoie donc plus de prompt : Whisper transcrit ce qu'il
entend, le texte de LRCLIB reste la seule référence.

Le portable chauffe : après plusieurs minutes de calcul continu, le débit peut
s'effondrer d'un facteur 3 ou plus. C'est pour cela que l'alignement ne suppose
jamais qu'il avancera au même rythme : il mesure, et saute quand il faut (voir
« Suivi du morceau »). Le calcul tourne dans un seul fil de fond, en série : il
ne bloque ni l'analyse audio ni le rendu.

## Choisir le modèle

Comparaison `small` / `base` sur 60 s, mêmes lots, démarrages des mots communs
comparés :

| Modèle | Mots appariés | « Focus » (chanté) | « Les Dieux et les Rois » (rap dense) |
|---|---|---|---|
| small | 75 % et 86 % | 6,7x le temps réel | 2,2x le temps réel |
| base | 69 % et 79 % | 6x le temps réel | 6x le temps réel |

`base` place les mots à 20 ms près de `small` quand il les entend, mais laisse
5 à 6 points de mots de plus interpolés entre deux voisins. Sur un morceau
chanté l'écart de vitesse disparaît ; sur du rap dense le décodeur domine et
`base` va deux fois plus vite.

`small` reste le défaut. Passer à `base` si la machine n'arrive pas à suivre :
le recalage sur la lecture absorbe le reste.

## Pourquoi pas un aligneur forcé

Un aligneur forcé (wav2vec2 CTC, MMS_FA, Montreal Forced Aligner) paraît plus
adapté : le texte est connu, il suffit de le caler sur l'audio, et un encodeur
seul n'a pas de décodeur autoregressif à faire tourner.

Mesuré avec MMS_FA (300 M paramètres, `torchaudio`), 60 s, même découpage :

| | Mots appariés | Débuts de ligne | Vitesse |
|---|---|---|---|
| Whisper `small`, « Focus » | 75 % | 0 ms médian | 6,7x |
| MMS forcé, « Focus » | tous, par construction | 48 ms médian | 6,5x |
| Whisper `small`, rap dense | 86 % | 230 ms médian | 2,2x |
| MMS forcé, rap dense | tous, par construction | 410 ms médian, jusqu'à 1,9 s | 6,7x (15,5x en lots de 30 s) |

Sur un morceau chanté, l'aligneur forcé est très bon. Sur du rap dense, il
dérive : **il ne peut pas sauter un mot**. Un ad-lib, un mot du texte non chanté
ou un refrain différent reçoit quand même des frames, et tout ce qui suit est
décalé. Whisper entend ce qui est réellement là, l'appariement flou écarte le
reste et les mots manquants sont interpolés entre leurs voisins : sur le même
morceau il conserve 86 % de mots appariés sans dérive.

L'aligneur forcé n'est donc pas retenu. Il faudrait ajouter `torch` et 1,2 Go de
modèle pour une régression sur le répertoire dense.
