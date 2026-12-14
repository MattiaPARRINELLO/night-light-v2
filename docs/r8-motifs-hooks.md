# R8: exploration des motifs courts et des hooks

Issue #282. Prototype isolé hors chemin de production, décision écrite en fin
de rapport.

## Conclusion

**Abandon recommandé.** Le prototype sépare correctement des motifs plantés sur
un banc synthétique contrôlé (précision 0,88, rappel 1,00, taux de faux positifs
0,08 au seuil 0,80), mais il ne tient pas sur le corpus dramatique ni sur le
corpus réel :

- corpus dramatique sans motif mélodique planté : **87,5 % des fenêtres**
  dépassent le seuil 0,80 (contrôle négatif) ;
- titres réels annotés (Gogo, Karma, Minimum, Focus) : **précision 0,24,
  rappel 0,36, faux positifs 17,4 %** des fenêtres négatives ;
- morceaux à boucle : 45,6 % des fenêtres signalées sur *One More Time* et
  17,9 % sur *Bolero*, sans localisation utile du hook.

Les groupes de sections restent la source de répétition du plan de spectacle.
Aucun élément du prototype n'est branché sur `server/analysis.py` ou le plan.

## Prototype

`tools/hooks_motifs.py` (environ 340 lignes, sans dépendance au serveur) :

1. suivi des temps avec librosa, puis moyennage par temps de `chroma_cqt`,
   des MFCC (13 coefficients) et de l'énergie RMS ;
2. fenêtres de 16 temps (4 mesures en 4/4) avec pas de 4 temps, soit une
   fenêtre par mesure ;
3. centrage global de chaque courbe sur le morceau pour retirer le fond
   harmonique constant, puis similarité `0,50 * chroma + 0,30 * timbre +
   0,20 * énergie` ;
4. similarité chroma et timbre = cosinus maximal sur les rotations d'un temps,
   pour tolérer un décalage de phase entre deux occurrences ; énergie = moitié
   corrélation de contour décalée, moitié écart de niveau et d'écart-type ;
5. pour chaque fenêtre, meilleur partenaire non recouvrant, puis composantes
   connexes des paires au-dessus du seuil comme étiquettes de motif.

Le seuil 0,80 et les poids sont fixés sur le banc synthétique, avant lecture du
corpus réel. Le code expose aussi une sortie JSON (`uv run python
tools/hooks_motifs.py morceau.wav --seuil 0.80`).

## Corpus et protocole

### Banc synthétique à motifs plantés

`tools/eval_hooks.py synth` génère trois morceaux déterministes de 110 BPM,
même grille d'accords, même timbre, même énergie de batterie :

- `hook_repete` : motif A de 4 mesures joué 4 fois, phrases B, C, D uniques et
  sections instrumentales sans mélodie (intro, pont, outro) ;
- `meme_chroma_autre_ordre` : motif A joué 3 fois et deux variantes de mêmes
  notes dans un autre ordre, avec la même enveloppe ;
- `melodies_uniques` : quatre phrases toutes différentes, aucune répétée.

Une phrase est positive si son motif est planté comme répété. Un vrai positif
exige un partenaire situé sur une autre occurrence du même motif. Une phrase
unique signalée est un faux positif. 7 phrases positives, 13 phrases uniques.

### Corpus dramatique

`tests/support/drama_corpus.json` (4 pistes de 3 à 6 minutes, générées
hors git par `make_drama_corpus.py`) ne contient aucun motif mélodique planté :
nappe, basse et batterie sont identiques partout, seules l'énergie et la
densité changent. C'est un contrôle négatif : idéalement aucune fenêtre ne
devrait dépasser le seuil, sauf vraie répétition de motif.

### Corpus réel

Titres du cache local, vérité terrain de `tests/ground-truth/` :

- Gogo et Karma : fenêtres recouvrant à 70 % ou plus un `refrain` annoté
  (20 fenêtres chacune) ;
- Minimum : fenêtres recouvrant un `drop` (19 fenêtres), seul rôle répété
  assimilé à un hook ;
- Focus : aucun refrain ni drop répété dans la vérité terrain (0 positive,
  113 fenêtres négatives).

Une fenêtre positive est correctement détectée si elle dépasse le seuil et que
son meilleur partenaire est aussi une fenêtre de hook. Toute autre fenêtre
signalée compte comme faux positif. Sondes sans vérité terrain : *One More
Time* (Daft Punk) et *Bolero* (Ravel).

## Résultats

### Banc synthétique

Seuil par défaut 0,80 en gras.

| Seuil | Précision | Rappel | Taux de faux positifs | TP | FP | FN |
|---:|---:|---:|---:|---:|---:|---:|
| 0,70 | 0,636 | 1,000 | 0,308 | 7 | 4 | 0 |
| 0,75 | 0,875 | 1,000 | 0,077 | 7 | 1 | 0 |
| **0,80** | **0,875** | **1,000** | **0,077** | **7** | **1** | **0** |
| 0,85 | 1,000 | 1,000 | 0,000 | 7 | 0 | 0 |
| 0,90 | 1,000 | 0,571 | 0,000 | 4 | 0 | 3 |

Les variantes de même chroma mais d'ordre différent ne sont pas confondues
avec le motif A, et le morceau sans répétition ne déclenche rien au seuil 0,80.
Le seul faux positif restant est une section instrumentale comparée à une autre.

### Corpus dramatique (contrôle négatif)

Taux de fenêtres dépassant le seuil, sans aucun motif mélodique planté :

| Piste | Fenêtres | Seuil 0,70 | Seuil 0,80 | Seuil 0,90 |
|---|---:|---:|---:|---:|
| couplet_refrain_210 | 94 | 0,957 | 0,883 | 0,574 |
| montee_drop_240 | 124 | 0,976 | 0,879 | 0,685 |
| plateau_maison_180 | 89 | 1,000 | 1,000 | 0,933 |
| instrumental_contemplatif_240 | 65 | 0,985 | 0,738 | 0,092 |
| **Moyenne** | **372** | **0,979** | **0,875** | **0,571** |

Le détecteur réagit à la répétition de la nappe, de la basse et de la
batterie : sans voix ni mélodie distincte, presque toutes les fenêtres se
ressemblent. Un seuil plus haut ne sauve pas le cas instrumental en 3/4, dont
les crescendos restent très proches.

### Corpus réel annoté

Agrégat des quatre titres à vérité terrain, 59 fenêtres positives et 390
négatives.

| Seuil | Précision | Rappel | Taux de faux positifs | TP | FP |
|---:|---:|---:|---:|---:|---:|
| 0,70 | 0,117 | 0,407 | 0,467 | 24 | 182 |
| 0,75 | 0,139 | 0,373 | 0,349 | 22 | 136 |
| **0,80** | **0,236** | **0,356** | **0,174** | **21** | **68** |
| 0,85 | 0,356 | 0,271 | 0,074 | 16 | 29 |
| 0,90 | 0,417 | 0,169 | 0,036 | 10 | 14 |

Détail au seuil 0,80 :

| Titre | Hook annoté | Fenêtres | Positives | TP | FP | Précision | Rappel | FPR |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Focus | aucun | 113 | 0 | 0 | 31 | n.d. | n.d. | 0,274 |
| Karma | refrain | 117 | 20 | 8 | 20 | 0,286 | 0,400 | 0,206 |
| Gogo | refrain | 111 | 20 | 11 | 15 | 0,423 | 0,550 | 0,165 |
| Minimum | drop | 108 | 19 | 2 | 2 | 0,500 | 0,105 | 0,022 |

Le compromis précision rappel ne se referme jamais : à 0,90 la précision
monte à 0,42 mais le rappel tombe à 0,17 et Gogo garde 0,40 pour un seul faux
positif. Sur Focus, sans aucun refrain annoté, 31 fenêtres sur 113 sont
pourtant signalées comme motifs au seuil 0,80 : ce sont des boucles rythmiques
ou instrumentales de couplet, pas des hooks mélodiques.

### Sondes répétitives

| Titre | Fenêtres | Fenêtres signalées (0,80) | Clusters de motifs |
|---|---:|---:|---:|
| One More Time | 158 | 0,456 | 14 |
| Bolero | 257 | 0,179 | 21 |

Sur *One More Time*, près de la moitié des fenêtres sont retenues et le
prototype produit 14 clusters : il marque la boucle omniprésente sans isoler
le hook ni ses occurrences. Sur *Bolero*, la répétition instrumentale graduelle
donne 21 clusters sans signification de motif court distinct.

## Coût de calcul

Mesuré sur la machine de développement, hors écriture disque :

| Ensemble | Temps total par piste | Détail moyen |
|---|---:|---|
| Synthétique court (60 à 90 s) | 0,5 à 2,5 s | décodage 0,3 s, temps et features 0,3 s, similarité 0,1 s |
| Corpus dramatique (180 à 240 s) | 3,0 à 5,2 s | similarité 1 à 2 s |
| Titres réels (196 à 259 s) | 4,7 à 7,1 s | similarité 2,5 à 3,5 s |
| Bolero (471 s) | 18,1 s | similarité 13,9 s |

La matrice de similarité est quadratique en nombre de fenêtres (257 fenêtres
pour Bolero) avec 16 rotations par paire. Le coût reste acceptable pour une
exploration hors ligne mais s'ajoute intégralement à une analyse déjà lourde
si le module entrait en production.

## Pourquoi abandonner

1. **Le signal n'isole pas le hook.** Sur le réel, la similarité courte mesure
   surtout une boucle d'accompagnement, le timbre d'un couplet ou un fond de
   nappe. Le contrôle dramatique sans mélodie montre que 87,5 % des fenêtres
   passent le seuil : le score ne distingue pas une mélodie répétée d'une
   texture répétée.
2. **Le rappel réel est trop faible et trop dépendant du titre.** Seuls Gogo
   et la partie interne du refrain long de Karma ressortent ; Minimum tombe à
   10,5 % de rappel et Focus déclenche 31 faux positifs sans aucun refrain.
3. **Aucun seuil ne donne un compromis exploitable.** Pour viser moins de 5 %
   de faux positifs il faut monter vers 0,90, ce qui ramène le rappel sous
   17 %.
4. **Le regroupement est fragile.** Les composantes connexes enchaînent les
   fenêtres voisines et produisent 14 à 21 clusters sur les morceaux à boucle,
   sans garantie d'une occurrence par hook.
5. **Le bénéfice attendu est déjà couvert autrement.** Les groupes de sections
   donnent une répétition stable et vérifiée par la vérité terrain (Gogo, Karma,
   Minimum, Focus) ; les refrains instrumentaux et boucles électroniques
   resteront traités par ces groupes sans ajouter un détecteur court non fiable.

## Si le sujet revenait plus tard

Pistes non retenues faute de preuve sur ce corpus : segmentation en phrases
par nouveauté plutôt que fenêtres glissantes, similarité de séquence chroma
par DTW avec détection de diagonales, features de mélodie séparées des
percussions (HPSS, pitch salience), apprentissage des seuils par titre ou
fusion avec les groupes de sections existants. Aucune ne doit entrer dans le
plan de spectacle sans un banc avec vérité terrain sur les hooks eux-mêmes
(aujourd'hui absente des quatre fichiers de `tests/ground-truth/`).

## Reproduire

```bash
# banc synthétique (déterministe, sans audio versionné)
uv run python tools/eval_hooks.py synth --dir /tmp/hooks-synth

# contrôle négatif dramatique (génère les WAV hors git)
uv run python tools/eval_hooks.py drama --dir /tmp/hooks-drama

# titres réels depuis le cache local du serveur
uv run python tools/eval_hooks.py real \
  --titre Focus=<cache>/audio.mp3 \
  --titre Karma=<cache>/audio.mp3 \
  --titre Gogo=<cache>/audio.mp3 \
  --titre Minimum=<cache>/audio.mp3 \
  --titre OneMoreTime=<cache>/audio.mp3 \
  --titre Bolero=<cache>/audio.mp3

# tests unitaires du prototype
uv run pytest tests/unit/test_hooks_motifs.py
```

Résultats bruts de la dernière exécution : `docs/metrics/hooks-eval.json`.
Les chemins exacts des six entrées audio sont ceux du cache local identifiés
plus haut par leurs titres et durées du manifeste `tests/support/real_corpus.json`
et `tests/ground-truth/`.
