# Thème de refrain et variation par occurrence

## Compromis

Un refrain doit être reconnaissable au premier retour, sans rejouer une copie
figée. Le plan de spectacle sépare donc deux couches :

- **l'identité du thème**, tenue d'une occurrence à l'autre : famille signature
  et teinte principale ;
- **l'arrangement**, propre à chaque occurrence : exposition, montée, version
  dense ou version plus nue.

Deux occurrences du même refrain partagent ainsi la même famille et la même
teinte, tandis que leur figure secondaire (`variant`) et leur intensité
changent. L'identité perçue reste stable, l'arrangement évolue avec le rang.

## Identité et clés

Chaque scène de refrain porte un champ `Scene.refrain` (`RefrainTheme`) :

| Champ | Rôle |
|---|---|
| `key` | `groupe:<groupe>` pour un groupe de sections, `section:refrain` pour un refrain sans groupe, `paroles:refrain` pour un refrain chanté hors section classée |
| `source` | `section` ou `paroles` |
| `family` | famille signature, réutilisée à chaque occurrence |
| `hue` | teinte principale, réutilisée à chaque occurrence |
| `occurrence` | rang du refrain dans le morceau, 1 pour l'exposition |
| `arrangement` | `exposition`, `montee`, `dense` ou `nue` |

L'arrangement dépend uniquement du rang :

- occurrence 1 : `exposition`, intensité sobre ;
- occurrence 2 : `montee` ;
- occurrences impaires suivantes : `dense` ;
- occurrences paires suivantes : `nue`, plus retenue.

La famille signature prime sur le tirage par rang, y compris en profil concert
où un refrain garde la même formation au lieu d'en changer à chaque passage. Le
saut de teinte après un passage calme ne s'applique pas aux scènes de refrain,
sinon deux occurrences du même thème divergeraient.

## Refrain chanté hors section classée

Quand les paroles datées marquent un refrain (`LyricsCues.chorusLines`) mais
que la structure musicale ne classe pas la section en refrain, le plan crée un
sous-cue `source: "paroles"` :

1. les lignes de refrain sont fusionnées en blocs (`chorusRanges`) ;
2. une scène qui recouvre au moins 40 % de son intervalle par un bloc reçoit le
   rôle `refrain` et le thème `paroles:refrain` ;
3. toutes les occurrences partagent la même famille et la même teinte, et
   suivent le même rythme d'arrangement que les refrains de structure.

Le seuil de 40 % reprend celui du report serveur des paroles sur les sections :
une ligne isolée dans un long couplet ne suffit pas à transformer la scène.

## Effet sur l'écran et le DMX

Le rendu écran consomme déjà `Scene.role`, `Scene.family`, `Scene.variant`,
`Scene.palette` et `Scene.intensity`. Les looks DMX restent pilotés par la scène
courante : le thème de refrain n'ajoute pas de vocabulaire DMX propre, il hérite
du rôle `refrain`, de la palette et du rythme d'arrangement du plan.

## Garanties

- Le calcul reste sans état accumulé et sans aléa : même analyse, même plan.
- Un groupe isolé ou absent garde le comportement antérieur.
- Les tests de non-régression couvrent l'identité partagée, la variation
  d'arrangement, le sous-cue chanté et ses scènes partielles.
