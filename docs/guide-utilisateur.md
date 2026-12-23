# Guide utilisateur

Ce guide décrit l'usage de Night Light, sans parler de code. Pour installer depuis
les sources, compiler ou contribuer, voir le [`README.md`](../README.md) et
[`CONTRIBUTING.md`](../CONTRIBUTING.md).

Sommaire :

1. [Avant de commencer](#1-avant-de-commencer)
2. [Installer et lancer](#2-installer-et-lancer)
3. [Premier lancement](#3-premier-lancement)
4. [Déposer un morceau](#4-déposer-un-morceau)
5. [Paroles et mots marquants](#5-paroles-et-mots-marquants)
6. [Pendant le show](#6-pendant-le-show)
7. [Projecteur et plein écran](#7-projecteur-et-plein-écran)
8. [Télécommande et réseau local](#8-télécommande-et-réseau-local)
9. [Formats et limites connues](#9-formats-et-limites-connues)
10. [Désinstaller et réinitialiser](#10-désinstaller-et-réinitialiser)
11. [Accessibilité et sécurité lumineuse](#11-accessibilité-et-sécurité-lumineuse)
12. [Besoin d'aide](#12-besoin-daide)

## 1. Avant de commencer

Night Light tourne sur Windows, Linux et macOS, avec des fonctions différentes
selon la plateforme :

| fonction | Windows | Linux | macOS |
| --- | --- | --- | --- |
| dépôt de fichier, analyse et show | oui | oui | oui |
| suivi du lecteur (titre, position) | SMTC | MPRIS (`playerctl`) | non |
| capture du son système | WASAPI loopback | PipeWire/PulseAudio | non |
| sortie DMX filaire | oui | oui | oui |

Sur macOS, l'application fonctionne en **mode dégradé explicite** : tu déposes un
fichier, il est analysé, le show se lance, mais aucun lecteur ni son système n'est
suivi. Le diagnostic le dit clairement.

Il faut aussi :

- **ffmpeg** pour les formats que le navigateur ou libsndfile ne décodent pas
  seuls (M4A/AAC notamment) ;
- un **navigateur récent** (Chromium, Firefox ou Safari) pour l'affichage ;
- un lecteur compatible MPRIS sous Linux (Spotify, VLC, MPD, un navigateur
  Chromium) si tu veux le suivi automatique ;
- pour la récupération Deezer, une session Deezer et son cookie ARL, à saisir
  dans le tableau de bord, bloc **Récupération Deezer** : le guide y explique
  où le trouver dans le navigateur. Sans ce cookie, le dépôt de fichiers
  suffit et reste le chemin recommandé.

## 2. Installer et lancer

### Depuis un binaire empaqueté

Double-clique sur `nightlight-launcher` (ou `nightlight-launcher.exe` sous
Windows). Il démarre le serveur, ouvre la fenêtre kiosque du show, ouvre aussi le
tableau de bord dans une seconde fenêtre pour piloter le spectacle, et arrête le
serveur quand tu fermes la fenêtre du show. `Ctrl+C` fait la même chose. Sans
Chrome, Chromium ni Edge, le tableau de bord part dans le navigateur par défaut :
il reste utilisable, mais n'est plus fermé avec l'application.

Le lanceur a besoin de Chrome, Chromium ou Edge installé. Sans eux, il ouvre le
navigateur par défaut avec sa barre d'adresse : la fermeture de la fenêtre n'est
alors plus détectée, et c'est `Ctrl+C` qui arrête tout. Sous macOS, la fenêtre
est lancée par le système (`open`), donc sa fermeture n'est jamais détectée :
utilise `Ctrl+C` dans le terminal, ou ferme le terminal, pour arrêter Night
Light.

`nightlight-server` reste utilisable seul, pour garder l'interface dans un onglet
normal : il sert l'API sur un port local puis ouvre ton navigateur. Ne ferme pas
la fenêtre du terminal : elle porte le serveur.

Si le navigateur ne s'ouvre pas, ouvre à la main l'adresse affichée dans la
console, de la forme `http://127.0.0.1:8787/`.

### Depuis les sources

À la racine du dépôt, dans un terminal :

```bash
bun install
uv sync
bun run build
uv run python -m server
```

Sous Windows, les mêmes commandes marchent dans PowerShell. Le serveur écoute
uniquement sur `127.0.0.1` : il n'est pas visible depuis le réseau.

Un second lancement ne casse pas le premier : il affiche « Night Light tourne
déjà » et s'arrête. Sans build de l'interface, il explique qu'il faut lancer
`bun run build`.

## 3. Premier lancement

Au premier démarrage, l'assistant `/bienvenue` s'ouvre et rejoue dans l'ordre :

1. l'avertissement **photosensibilité** et le réglage des flashs ;
2. la **mire du projecteur** pour vérifier que l'image est bien cadrée ;
3. un **son de test** pour régler le volume ;
4. le choix du **dossier de musique** de la bibliothèque ;
5. le **mode de lecture** ;
6. la **langue**.

Ces choix sont écrits dans `settings.json`, pas seulement dans le navigateur. Tu
peux relancer l'assistant depuis les réglages du tableau de bord
(`/dashboard`).

## 4. Déposer un morceau

Deux chemins :

- **dépôt manuel** : glisse un fichier sur la zone « Dépose ta musique ici », ou
  utilise le bouton « Choisir un fichier ». Formats acceptés : MP3, WAV, OGG,
  FLAC, M4A/AAC, AIFF, WebM. Le format est vérifié d'après les octets, pas
  d'après l'extension ;
- **suivi automatique** : lance un morceau dans un lecteur compatible. Night
  Light lit le titre et l'artiste, cherche le morceau, l'analyse et cale le show
  sur la position du lecteur.

Le morceau déposé et son analyse sont conservés dans un cache : un second
lancement du même fichier ne le réanalyse pas.

## 5. Paroles et mots marquants

Les paroles viennent de LRCLIB, cherchées par titre et artiste. Un fichier de la
bibliothèque nommé `Artiste - Titre.mp3` fournit les deux même sans tags ; un
dépôt direct sans tags ni nom parlant, ou une récupération Deezer non
configurée, ne donne rien à chercher. Une clé
Groq, facultative, fait choisir les mots marquants par un modèle au lieu des
heuristiques locales : tableau de bord, réglages avancés, bloc **Paroles
assistées par IA**. La clé est stockée sur la machine, en 0600, et jamais
réaffichée par l'interface.

## 6. Pendant le show

Raccourcis de l'écran de show :

| touche | action |
| --- | --- |
| `Espace` | lecture / pause |
| `R` | recommencer |
| `F` | plein écran |
| `↑` / `↓` | volume |
| `←` / `→` | position |
| `B` | blackout immédiat (lumière coupée) |
| `H` | mode rave |
| `C` | profil concert |
| `D` | overlay de diagnostic à l'écran |
| `Échap` | quitter le plein écran ou revenir en arrière |

Le **blackout** coupe la lumière immédiatement, y compris la sortie DMX. C'est
l'arrêt d'urgence visuel : garde la touche `B` accessible pendant une soirée.

Depuis le tableau de bord, tu règles aussi l'intensité, les flashs, le mode
réduit, le mode sans flashs et la latence.

## 7. Projecteur et plein écran

- **Résolution** : le rendu s'adapte à la taille de l'écran, mais la résolution
  native du projecteur (souvent 1920×1080) donne l'image la plus nette. Évite la
  mise à l'échelle non native si le projecteur la propose.
- **Luminosité** : la projection éclaire la salle. Un mode « cinéma » ou
  « éco » assombrit le rendu : préfère le mode le plus lumineux pour une soirée,
  et baisse les flashs si la salle est petite.
- **Écran secondaire** : branche le projecteur, puis place la fenêtre du
  navigateur sur cet écran avant de passer en plein écran (`F`). Le tableau de
  bord peut rester sur l'écran du PC.
- **Mode kiosque** : quand un tableau de bord pilote l'écran de show, l'interface
  du show disparaît automatiquement. Si le tableau de bord se déconnecte plus de
  trois secondes, l'interface revient : tu ne restes jamais bloqué sur un écran
  noir.
- **Veille et économiseur d'écran** : désactive-les sur la machine de
  projection, sinon l'écran s'éteint au milieu d'un morceau.

## 8. Télécommande et réseau local

La page `/remote` est pensée pour le téléphone. Elle permet de régler l'intensité,
les flashs, un boost de strobe, le blackout, le mode réduit et le mode sans
flashs.

Pour l'ouvrir :

```bash
bun run dev:lan     # puis http://<ip-du-pc>:<port>/remote
```

Le QR code affiché sur l'écran de dépôt et dans le tableau de bord est un lien
**invité** : il permet de consulter la file, chercher et ajouter des morceaux,
mais pas de toucher à la lumière ni de piloter le show. Pour un accès
opérateur complet, utilise le jeton `NIGHTLIGHT_REMOTE_TOKEN` (`#t=…`). Le QR
invité n'apparaît que si une adresse LAN joignable existe ou si
`NIGHTLIGHT_PUBLIC_URL` est configurée. Le jeton voyage dans le fragment de
l'URL et n'est jamais envoyé au serveur.

Règles à respecter :

- les invités n'ont accès qu'à la file ; ne leur donne jamais le jeton
  opérateur ;
- sur un réseau public, passe par le tunnel HTTPS décrit dans
  `docs/remote-deck.md` avec `NIGHTLIGHT_PUBLIC_URL` ;
- le mode sans flashs et le mode réduit gagnent toujours sur la télécommande.

## 9. Formats et limites connues

- **M4A/AAC** : si `ffmpeg` est absent, le fichier est refusé avec un message
  explicite. Installe ffmpeg et relance.
- **Lecture dans le navigateur** : elle dépend des codecs du navigateur. Si un
  morceau analysé ne se lit pas, l'application le signale et propose un format
  plus sûr (WAV ou MP3).
- **Tempo** : la détection de battement reste une estimation. Sur un morceau
  sans percussion marquée, elle peut donner la moitié ou le double du tempo
  ressenti. Le spectacle s'appuie aussi sur l'énergie et les bandes.
- **Sections** : les frontières entre couplet, refrain et pont sont
  approximatives, à quelques secondes près.
- **Deezer** : la récupération peut cesser à tout moment. Le dépôt de fichier
  reste complet et prioritaire.
- **macOS** : pas de suivi du lecteur ni de capture du son système en v1.

## 10. Désinstaller et réinitialiser

Night Light n'installe pas de service système. Pour désinstaller :

1. ferme le serveur (ferme le terminal, ou `Ctrl+C`) ;
2. supprime le dossier de l'application ;
3. supprime les dossiers de données ci-dessous si tu veux aussi effacer le
   cache, les réglages et l'historique.

| contenu | Linux | Windows | macOS |
| --- | --- | --- | --- |
| données | `~/.local/share/night-light` | `%LOCALAPPDATA%\night-light` | `~/Library/Application Support/night-light` |
| configuration | `~/.config/night-light` | `%APPDATA%\night-light` | `~/Library/Application Support/night-light` |
| cache | `~/.cache/night-light` | `%LOCALAPPDATA%\night-light\Cache` | `~/Library/Caches/night-light` |

Pour ne vider que le cache, ouvre le tableau de bord, panneau **Bibliothèque** :
le cache est détaillé par catégorie (audio récupéré, analyses, dépôts locaux,
paroles, téléchargements temporaires) avec sa taille et une purge confirmée.

Pour tout réinitialiser sans supprimer les fichiers : arrête le serveur, supprime
`settings.json` dans le dossier de configuration, puis relance. L'assistant de
premier lancement revient.

## 11. Accessibilité et sécurité lumineuse

- **Photosensibilité** : le mode standard garde des flashs espacés. Les profils
  concert et rave ajoutent des stroboscopes. Si toi ou quelqu'un dans la salle
  y est sensible, active **Sans flashs** ou **Intensité réduite**.
- Le réglage système `prefers-reduced-motion` est respecté : il active
  automatiquement le mode réduit.
- Le curseur de flashs va de 0 à 150 %, avec un plafond d'opacité et une cadence
  calée sur la musique.
- **Blackout** : touche `B` sur l'écran de show, ou le bouton du tableau de bord
  et de la télécommande. C'est l'arrêt d'urgence lumineux.
- Le tableau de bord et le diagnostic sont des pages HTML classiques, lisibles
  au clavier et par un lecteur d'écran. La toile du show, elle, est un canvas :
  elle ne transmet pas de contenu textuel.

## 12. Besoin d'aide

- Les problèmes courants sont traités dans la [`FAQ`](faq.md).
- Pour signaler un bug ou demander de l'aide, suis la
  [procédure de support](support.md) : elle explique quoi joindre pour que le
  problème soit reproductible.
