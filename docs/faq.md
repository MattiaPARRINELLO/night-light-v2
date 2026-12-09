# FAQ

Réponses aux problèmes courants. Si la réponse n'y est pas, suis la
[procédure de support](support.md) et joins le diagnostic copiable.

## Rien ne s'affiche, ou la page reste blanche

1. Vérifie que le serveur tourne : la console doit afficher « Night Light écoute
   sur … ». Sinon, relance la commande de démarrage.
2. Ouvre l'adresse exacte affichée (par exemple `http://127.0.0.1:8787/`).
3. Si le serveur dit que `dist/` manque, lance `bun run build` une fois.
4. Ouvre `/diagnostic` : il indique la version, les dossiers, ffmpeg et les
   backends.

## Pas de son

- Le son sort du navigateur : vérifie le volume du système, puis celui de
  l'onglet, puis le curseur `↑`/`↓` du show.
- Sous Windows et Linux, le son système est capturé pour l'ambiance live. Si le
  diagnostic indique que la capture est indisponible, l'ambiance live ne
  fonctionne pas, mais un fichier déposé se lit quand même.
- Sous macOS, la capture du son système n'existe pas en v1 : dépose un fichier.

## Pas de lumière, ou écran noir

- Vérifie que le **blackout** n'est pas actif (`B`, bouton du tableau de bord,
  ou télécommande).
- Vérifie que le mode **Intensité réduite** ou **Sans flashs** n'assombrit pas
  volontairement le rendu.
- Si le morceau est très calme, le spectacle reste sombre par choix. Change de
  passage ou lance un morceau plus rythmé.
- En DMX, vérifie que l'interface USB est branchée, que le patch correspond à la
  salle et que le blackout DMX n'est pas actif.

## Le lecteur n'est pas détecté

- **Linux** : installe `playerctl` et vérifie qu'il voit le lecteur
  (`playerctl status`). MPRIS doit être exposé par le lecteur.
- **Windows** : le suivi passe par SMTC. Spotify, VLC et les navigateurs
  compatibles sont reconnus ; un lecteur qui n'expose pas SMTC ne le sera pas.
- **macOS** : le suivi du lecteur n'existe pas en v1. Utilise le dépôt de
  fichier.
- Dans tous les cas, le diagnostic (`/diagnostic`) et `GET /api/health`
  indiquent quel backend est actif, ou pourquoi aucun ne l'est.

## Mon format est refusé

- Formats acceptés : MP3, WAV, OGG, FLAC, M4A/AAC, AIFF, WebM.
- Le format est vérifié d'après le contenu, pas l'extension : un fichier
  réellement illisible est refusé même s'il s'appelle `.mp3`.
- M4A/AAC demande `ffmpeg`. Installe-le et relance le serveur.
- Un fichier trop gros (`MAX_FILE_MB`, 40 Mo par défaut) ou trop long
  (`MAX_DURATION_SEC`, 900 s par défaut) est refusé : ces limites se règlent
  dans les réglages ou les variables d'environnement.

## Le projecteur est trop sombre

- Utilise le mode de luminosité le plus élevé du projecteur, pas le mode cinéma
  ou éco.
- Baisse les flashs si la salle est petite : un flash fort fatigue et écrase la
  perception du reste.
- Le profil **concert** éclaire davantage la salle que le standard. Le profil
  **rave** est plus noir par choix artistique.
- Vérifie le câble et la résolution native : une mise à l'échelle non native
  adoucit l'image et fait perdre de la lumière.

## Le son et l'image sont décalés

- Ouvre le tableau de bord et règle **Latence (ms)** : preset filaire à 0 ms,
  preset Bluetooth à +200 ms.
- Pendant un show synchronisé, le bouton **Caler** ajuste la valeur en tapant
  sur le beat.
- Les valeurs sont conservées dans le navigateur (`night-light-latency`).

## Deezer ne trouve pas le morceau

- La recherche se fait dans le catalogue Deezer, pas dans les clips vidéo.
- Il faut une session Deezer valide et le cookie `DEEZER_ARL`, à saisir dans le
  tableau de bord, bloc **Récupération Deezer** (le guide y indique où le lire
  dans le navigateur). Le cookie est stocké localement et jamais réaffiché.
  Sans lui, la récupération est refusée avec un message explicite.
- Un écart de durée franc écarte un candidat : Night Light préfère ne rien
  télécharger plutôt que jouer une autre version (live, remix, edit).
- Dépose le fichier à la main : c'est le chemin prioritaire et il fonctionne
  sans réseau ni ARL.

## Les flashs sont trop forts / je suis photosensible

- Active **Sans flashs** ou **Intensité réduite** dans le tableau de bord ou la
  télécommande.
- Le mode réduit respecte aussi `prefers-reduced-motion` du système.
- Le blackout `B` coupe tout immédiatement.
- Ces réglages priment toujours sur un profil concert ou rave.

## Où sont mes fichiers, mon cache, mes réglages ?

Les chemins par plateforme sont dans le
[guide utilisateur, section 10](guide-utilisateur.md#10-désinstaller-et-réinitialiser).
Le panneau **Bibliothèque** du tableau de bord détaille la taille du cache et
permet de le purger par catégorie.

## Comment obtenir la version et l'état de l'application ?

- Page `/diagnostic` : version, plateforme, outils, backends, dossiers.
- `GET /api/health` : le même état sous forme JSON.
- Overlay `D` sur l'écran de show : mode, capture, synchronisation, fps.

## macOS : pourquoi le lecteur n'est pas suivi ?

macOS fonctionne en mode dégradé assumé pour la v1. Le suivi MediaRemote et la
capture ScreenCaptureKit demandent des API privées ou des autorisations
spécifiques : ils restent hors périmètre. Dépose un fichier, l'analyse et le
show fonctionnent normalement.
