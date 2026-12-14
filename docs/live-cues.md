# Cues simples du mode direct (#280)

Le direct ne connaît pas la partition du morceau à venir. Il projette pourtant
son état musical réel (`src/core/liveDirector.ts`) en cues courts, consommés
par l'écran et le DMX par les mêmes chemins que le mode programmé. Le
sous-ensemble se limite à cinq gestes : `pouls`, `montee`, `impact`,
`respiration` et `fin-breakdown`.

## Sous-ensemble et primitives partagées

| Cue live | Rôle et humeur | Geste de partition | Thème rythmique | Durée |
| --- | --- | --- | --- | --- |
| `pouls` | `refrain` / `pulse` | `tenir` | `refrain` | intervalle de temps fort, borné de 0,4 à 1,1 s |
| `montee` | `montee` / `pulse` | `monter` | `montee` | 1,2 s |
| `impact` | `drop` / `explosif` | `frapper` | `drop` | 1,1 s |
| `respiration` | `couplet` / `calme` | `respirer` | `repos` (silence) | 2 s |
| `fin-breakdown` | `montee` / `pulse` | `varier` | `montee` | 1,4 s |

Les couleurs (`cueColorsForRole`), le budget de sécurité (`cueSafetyFor`), les
lookbooks, les mouvements et les motifs (`rhythmThemeFor`, `planRhythm`) sont
ceux de la partition programmée. `variation` vaut `null`, `transition` vaut
`null`, `moments` vaut `[]` et `rests` vaut `[]` : un cue de moins de deux
secondes n'a pas de grille de mesures complète, et le creux du direct est déjà
porté par le cue `respiration` (thème `repos`, plafonds bas).

## Seuils locaux

Les seuils vivent dans `LIVE_CUE_THRESHOLDS` (`src/core/liveCue.ts`). Ils sont
volontairement hauts pour éviter les faux gestes et restent des points de
réglage à l'écoute.

| Seuil | Valeur | Effet |
| --- | --- | --- |
| `impactMinDrop` | 0,2 | enveloppe d'impact minimale pour ouvrir `impact` |
| `impactMinStrength` | 0,2 | force minimale : un simple temps fort ne blanchit pas la salle |
| `impactMaxAgeSec` | 2,5 s | âge maximal d'un impact encore lisible |
| `buildMin` | 0,18 | montée installée avant de passer en `montee` |
| `breakdownResumeMaxAgeSec` | 1,2 s | fenêtre de reprise après un breakdown |
| `pulseRateMin` | 0,6 /s | pulses récents nécessaires pour tenir `pouls` |
| `beatMin` | 0,22 | enveloppe de temps fort suffisante sans pulses récents |
| `lowLevel` | 0,24 | niveau normalisé sous lequel la salle respire |
| `lowEnergy` | 0,22 | énergie de rendu sous laquelle la salle respire |

L'impact prime sur la reprise de breakdown, qui prime sur la montée, puis la
respiration, puis le pouls. Sans preuve de rythme, le cue retombe sur
`respiration` : le direct reste une attente calme, jamais un mode de jeu lourd.

## Justification chiffrée du changement visuel live

Avant #280, en direct, la frame portait le cue de scène de `buildLivePlan`
(par exemple `couplet` / `pulse` : flash 0,65, strobe 0,5, blanc autorisé, motif
`couplet`). Avec les cues simples, les garde-fous suivent l'évènement réel :

| État live simulé | Avant (cue de scène `couplet` / `pulse`) | Après (cue simple) |
| --- | --- | --- |
| Impact | flash 0,65, strobe 0,5, `white` faux, couleur `dominante`, motif `couplet` | flash 1, strobe 1, `white` vrai, blanc 0,132 s puis accent 0,275 s, motif `drop` |
| Breakdown | flash 0,65, strobe 0,5, `white` faux, motif `couplet` | flash 0,25, strobe 0,2, `white` faux, couleur `dominante`, motif `silence` |
| Montée | flash 0,65, strobe 0,5, motif `couplet` | flash 0,455, strobe 0,7, `white` faux, motif `montee` |
| Repos sans rythme | flash 0,65, strobe 0,5, motif `couplet` | flash 0,25, strobe 0,2, motif `silence` |

Le blanc d'impact est borné par `cueColorsForRole` à 12 % de la durée du cue
(0,132 s sur 1,1 s) et l'accent à 25 % (0,275 s) : la ponctuation reste brève,
la dominante reprend ensuite. Le mode réduit remet les quatre budgets à zéro.
