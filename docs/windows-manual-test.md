# Recette manuelle Windows 10 et 11

Cette procédure valide les backends Windows sur une vraie machine : SMTC pour les
métadonnées, WASAPI loopback pour la capture audio. Elle ne peut pas être
exécutée en CI, qui ne dispose ni d'un lecteur graphique ni d'une sortie audio.
Tant qu'elle n'a pas été faite, la case correspondante de l'issue #121 reste
ouverte.

## Prérequis

- Windows 10 (21H2 ou plus récent) ou Windows 11, à jour.
- PowerShell 5.1, présent par défaut.
- `uv`, Git et `ffmpeg` dans le `PATH`.
- Un casque ou des haut-parleurs branchés et actifs.
- Spotify, VLC, et un navigateur (Edge ou Chrome) installés.

## Préparation

```powershell
git clone https://github.com/MattiaPARRINELLO/night-light-v2.git
cd night-light-v2
uv sync
bun install --frozen-lockfile
bun run build
uv run python -m server
```

Le serveur écoute sur `http://127.0.0.1:8787`. Ouvrir `/dashboard` dans le
navigateur pour voir l'état des backends et les niveaux captés.

## 1. Diagnostic des backends

```powershell
curl http://127.0.0.1:8787/api/health
```

Attendu, avec au moins un lecteur ouvert :

- `backends.media.name` vaut `smtc` et `backends.media.available` vaut `true`;
- `backends.capture.name` vaut `wasapi` et `backends.capture.available` vaut `true`;
- `backends.capture.error` est vide quand la capture tourne.

Sans lecteur ouvert, `backends.media.available` peut rester `true` avec un état
vide : c'est normal, SMTC n'a simplement aucune session à exposer.

Si le module `soundcard` manque, `backends.capture.detail` doit l'expliquer et
le serveur doit continuer à démarrer. C'est un cas à noter, pas un crash.

## 2. Métadonnées et position, lecteur par lecteur

Pour chaque application, lancer un morceau, puis appeler :

```powershell
curl "http://127.0.0.1:8787/api/now-playing"
curl "http://127.0.0.1:8787/api/playback-position?title=TITRE&artist=ARTISTE&duration_sec=DUREE"
```

Vérifier à chaque fois :

- titre, artiste, album et durée correspondants;
- statut `playing` pendant la lecture, `paused` après une pause;
- `position_ms` qui avance d'environ une seconde par seconde;
- position figée pendant une pause, puis qui reprend après reprise;
- un changement de morceau publie un nouvel état sans redémarrer le serveur;
- un saut manuel dans le morceau (curseur) est suivi par la position lue.

Applications à couvrir :

1. **Spotify** : titre, artiste, album, durée et position.
2. **VLC** : fichier local et flux, titre, durée, position.
3. **Navigateur** : YouTube ou Deezer Web, titre et artiste au minimum.

Noter pour chacune si `ambiguous` apparaît quand deux lecteurs jouent en même
temps. Attendu : `ambiguous: true`, un seul lecteur retenu, et pas d'oscillation
d'une seconde à l'autre.

## 3. Capture audio

Ouvrir `/dashboard`, lancer de la musique, et observer :

- les niveaux bougent avec le son, sans activation manuelle de « Stereo Mix »;
- une baisse de volume se voit dans les niveaux;
- couper le son met la capture en état `silent` puis revient à `active`;
- brancher un casque suit la nouvelle sortie par défaut après quelques secondes;
- débrancher la sortie ne fait pas planter le serveur : la capture expose une
  erreur lisible dans `/api/health`.

## 4. Synchronisation du show

Déposer un fichier audio local dont le morceau est aussi joué par un lecteur,
puis vérifier dans la vue show :

- le show se cale sur la position du lecteur quand la correspondance est acceptée;
- le panneau de debug affiche `position` et `corr` (corrélation énergie);
- après une pause de plus de 17 secondes sans correspondance, le show passe en
  direct avec l'avis de repli, sans écran d'erreur;
- une fois en direct, la corrélation d'énergie continue de recaler légèrement
  le show sur le son capté.

## 5. Cas d'erreur à provoquer

- Aucun lecteur ouvert : `/api/playback-position` renvoie `available: false`,
  `source: "none"`, une raison lisible, et `match.reasons` contient `no_player`.
- Capture indisponible (désactiver le périphérique de sortie) : le serveur reste
  debout, le mode fichier local fonctionne, `/api/health` explique la panne.
- PowerShell bloqué par une stratégie d'entreprise : `backends.media.detail`
  doit mentionner l'échec, sans exception.

## 6. Résultat à consigner

Remplir ce tableau dans un commentaire de l'issue #121, avec la version exacte
de Windows et les versions des applications :

| Scénario | Windows 10 | Windows 11 | Remarque |
| --- | --- | --- | --- |
| Spotify : métadonnées | à faire | à faire | |
| Spotify : position et pause | à faire | à faire | |
| VLC : métadonnées et position | à faire | à faire | |
| Navigateur : métadonnées | à faire | à faire | |
| Deux lecteurs : `ambiguous` | à faire | à faire | |
| Capture WASAPI : niveaux | à faire | à faire | |
| Changement de sortie audio | à faire | à faire | |
| Repli énergie après 17 s | à faire | à faire | |
| Aucun lecteur : `no_player` | à faire | à faire | |

Joindre la sortie de `/api/health` et les captures du panneau de debug en cas
d'écart. La case « test manuel Windows 10 et 11 » de l'issue #121 ne se coche
qu'après ce passage complet.
