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

- `WHISPER_MODEL=small` : premiers résultats en quelques secondes, environ 1 min
  pour un morceau de 4 min.
- `WHISPER_MODEL=medium` : frontières de mots plus fines, environ 3 à 4 min pour
  un morceau de 4 min.
- `WHISPER_ALIGN=0` : désactive complètement l'alignement, même si le paquet est
  installé.

Sans `faster-whisper`, le serveur continue de servir les timings LRCLIB et
l'endpoint répond `available: false`.

## Déroulement

1. L'analyse complète attache les paroles LRCLIB au payload et démarre un travail
   de fond.
2. Le morceau est découpé en lots d'environ 12 s, calés sur les lignes de paroles.
3. Chaque lot est transcrit avec `word_timestamps`, puis les mots entendus sont
   appariés au texte connu par programmation dynamique. Un mot mal entendu reste
   apparié si sa forme est proche ; sinon son timing est interpolé entre ses
   voisins.
4. Dès qu'un lot est aligné, le cache est réécrit et sa version augmente.
5. Le client interroge `GET /api/lyrics/alignment/{recordId}` toutes les deux
   secondes. Il remplace les mots des lignes déjà alignées et garde les timings
   d'origine pour les autres. Rien n'attend la fin du morceau.

Le cache vit dans `$CACHE_DIR/lyrics-align/<recordId>.json`. Une fois `done`,
l'analyse suivante du même morceau sert directement les timings alignés.

## Coût

Mesures sur la machine de développement (Core Ultra 7 258V, 8 threads,
`faster-whisper` int8), morceau de 4 min 06 :

| Modèle | Premier lot | Fin | Vitesse |
|---|---|---|---|
| small | ~7 s | ~80 s | ~3x temps réel |
| medium | ~10 s | ~3 à 4 min | ~1x temps réel |

Le calcul tourne dans un seul fil de fond, en série : il ne bloque ni l'analyse
audio ni le rendu.
