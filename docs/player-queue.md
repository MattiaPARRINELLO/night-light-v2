# File d'attente serveur et télécommande mobile

Statut : spécification de référence pour la v1. Toute implémentation doit la
suivre à la lettre ; en cas de doute, le présent document prime sur les
habitudes du code existant.

## 1. Objet

L'écran de projection devient le seul lecteur : c'est lui qui joue l'audio de
tous les morceaux, qu'ils viennent de la bibliothèque locale ou de Deezer. La
file d'attente quitte le navigateur du tableau de bord et devient un état
possédé par le serveur. Le téléphone (page `/remote`) et le tableau de bord PC
sont deux clients de la même API ; l'écran de show est le troisième client et
le lecteur effectif.

Principes non négociables :

- **Le serveur est la source de vérité** : ordre de la file, morceau courant,
  état lecture/pause, position. Aucun client ne modifie la file localement.
- **Le temps musical reste côté écran** : `audio.currentTime` pilote le show.
  Le serveur ne fait que l'ordre et les intentions ; le téléphone n'envoie
  jamais d'horodatage de lecture.
- **Les deux clients sont symétriques** : téléphone et tableau de bord
  utilisent la même API et le même WebSocket.
- **Le morceau non préparé se joue quand même** : l'écran passe par le direct
  (mode live) pendant l'analyse rapide, puis démarre le show dès que l'analyse
  rapide est prête ; l'analyse complète remplace ensuite le plan sans couper
  l'audio. Comportement identique à l'existant.
- **Pureté du cœur** : `src/core/` n'est pas modifié par cette fonctionnalité.

## 2. Périmètre de la v1

Dans le périmètre :

- file possédée par le serveur, persistée sur disque, survivant à un
  redémarrage du serveur ;
- API REST et WebSocket de la file, avec authentification par jeton pour le
  réseau local (la boucle locale reste sans jeton) ;
- préparation en arrière-plan des morceaux de la file (téléchargement Deezer
  et analyse complète mis en cache) ;
- écran de show qui consomme la file, joue l'audio lui-même, obéit à
  pause/reprise/suivant et rapporte sa position ;
- télécommande mobile `/remote` : lecture, file, ajout depuis la bibliothèque
  ou par titre/artiste, en plus des réglages lumière existants ;
- tableau de bord PC : la file locale `localStorage` est remplacée par la file
  serveur ; les boutons « Ajouter » et « Lire » de la bibliothèque passent par
  l'API de la file.

Hors périmètre v1 (ne pas implémenter) :

- file collaborative multi-utilisateurs et rôles ;
- accès par tunnel public (le jeton existe déjà, le tunnel viendra plus tard) ;
- réglages de show par morceau (`show` reste absent du modèle) ;
- file Deezer MPRIS existante (`/api/queue`, `/api/deezer-queue`,
  `server/queue/`) : elle reste en place, inchangée, pour l'affichage du
  lecteur externe et les tests existants ;
- reprise de la position exacte après redémarrage du serveur ;
- historique, favoris, recherche Deezer côté téléphone (seule la recherche
  bibliothèque est exposée dans l'interface mobile v1).

## 3. Modèle de données

Tous les JSON utilisent le camelCase. Les dates sont en secondes epoch
(`float`).

```ts
export type QueueSource = "library" | "deezer";
export type PreparationState = "pending" | "preparing" | "ready" | "error";

export interface QueueEntry {
  id: string;              // "q_" + 12 caractères hexadécimaux
  source: QueueSource;
  title: string;
  artist: string;
  album: string;           // "" si inconnu
  durationSec: number;     // 0 si inconnue
  path: string | null;     // source library : chemin relatif au dossier musique
  deezerId: string | null;
  isrc: string | null;
  coverUrl: string | null;  // URL de pochette, ou null (repli typographique)
  preparation: PreparationState;
  preparationError: string; // "" si aucune erreur
  addedAt: number;
}

export interface QueuePlayback {
  status: "idle" | "playing" | "paused";
  positionSec: number;
  updatedAt: number;
}

export interface QueueState {
  version: 1;
  revision: number;        // entier strictement croissant à chaque mutation
  queue: QueueEntry[];     // file manuelle, prioritaire ; exclut current
  autoQueue: QueueEntry[]; // file automatique (radio), jouée si queue est vide
  current: QueueEntry | null;
  currentAuto: boolean;    // vrai si current vient de autoQueue
  autoPlay: boolean;       // faux si l'utilisateur a coupé la radio
  playback: QueuePlayback;
  updatedAt: number;
}
```

Règles :

- Un morceau en cours n'est jamais dans `queue` ni dans `autoQueue` : il est
  dans `current`.
- Deux files distinctes : `queue` ne contient que les ajouts manuels (recherche,
  bibliothèque, playlists) ; `autoQueue` ne contient que les suggestions de la
  radio. À l'avancement, `queue` passe toujours avant `autoQueue` ; quand
  `queue` est vide, `autoQueue` est jouée, et seulement ensuite la radio
  remplit `autoQueue`. Les champs `autoQueue`, `currentAuto` et `autoPlay` sont
  optionnels à la lecture d'un ancien fichier (valeurs par défaut `[]`, `false`,
  `true`).
- Identité d'un morceau (dédoublonnage) : `library:{path}` pour la
  bibliothèque, `deezer:{deezerId}` si `deezerId` est présent, sinon
  `text:{title minuscule}|{artist minuscule}`. Ajouter un morceau déjà présent
  dans `queue` ou `current` ne fait rien et renvoie l'état inchangé (200).
- `current` supprimé ou remplacé n'est jamais remis dans la file.
- Persistance : fichier `settings.data_dir / "player-queue.json"`, écriture
  atomique (fichier temporaire dans le même dossier puis `os.replace`). Au
  chargement, un fichier absent ou illisible est ignoré (état vide) sans
  exception. `revision` est persistée. Au redémarrage, un `current` existant
  est conservé avec `playback.status = "paused"` et sa dernière position.
- Toute mutation incrémente `revision`, met `updatedAt` à l'heure courante,
  persiste et rend l'état visible aux abonnés WebSocket.

## 4. API REST

Préfixe : `/api/player`. Toutes les réponses de succès sont `200` avec le
`QueueState` complet en JSON (sauf mention contraire). Les erreurs utilisent
`HTTPException` FastAPI (`{"detail": "..."}`) : `400` corps invalide, `404`
entrée inconnue, `403` jeton absent ou invalide sur le réseau local.

Authentification :

- client dont l'adresse effective est la boucle locale
  (`is_loopback_address(effective_client_host(...))`, en-tête
  `X-Forwarded-For` traité comme dans `server/relay.py`) : autorisé sans jeton ;
- client du réseau local (`is_local_network_address`) : en-tête
  `Authorization: Bearer <_remote_token>` obligatoire, comparaison en temps
  constant (`secrets.compare_digest`) ;
- adresse publique ou inconnue : refusée, même avec le jeton (403).

Routes :

### `GET /api/player/state`

Renvoie le `QueueState` courant.

### `POST /api/player/queue/entries`

Ajoute un morceau à la fin de la file d'attente. Ne démarre rien.

Corps pour la bibliothèque :

```json
{ "source": "library", "path": "Daft Punk/Discovery/01 One More Time.mp3",
  "title": "One More Time", "artist": "Daft Punk", "album": "Discovery", "durationSec": 320 }
```

`path` non vide et `title` non vide sont obligatoires, sinon `400`.

Corps pour Deezer :

```json
{ "source": "deezer", "title": "One More Time", "artist": "Daft Punk",
  "deezerId": "3135556", "isrc": null, "durationSec": 320 }
```

`title` non vide obligatoire, sinon `400`. `album`, `artist`, `durationSec`,
`deezerId`, `isrc`, `coverUrl` sont optionnels (valeurs par défaut `""`, `0`,
`null`). `coverUrl` est accepté pour les deux sources et conservé tel quel ;
le worker complète la pochette d'une entrée Deezer qui n'en a pas.
L'entrée créée a `preparation = "pending"`, `preparationError = ""`,
`addedAt = time.time()`, un identifiant neuf `q_` + 12 hexadécimaux.
Réponse : `QueueState` après ajout (ou inchangé si doublon).

Route `GET /api/player/search/deezer?q=<texte>&limit=20&offset=0&kind=track` :
recherche publique Deezer paginée (`limit` entre 1 et 100, `offset` transmis
comme `index` à Deezer ; liste vide si le texte fait moins de 2 caractères ou
si Deezer est injoignable). `kind` vaut `track` (défaut), `album`, `artist` ou
`playlist`. Pour les titres, réponse `{"items": [{"deezerId", "title",
"artist", "album", "durationSec", "coverUrl"}], "total", "offset", "limit"}` ;
pour les albums, artistes et playlists, chaque élément porte `kind`, `id`, son
`coverUrl` proxifié, et selon le type `title`/`name`, `artist`/`owner`,
`trackCount`. Même authentification que les autres routes. La bibliothèque
accepte aussi `GET /api/library?q=<texte>&limit=20&offset=0` et renvoie
`count` (total des correspondances) en plus de `items`.

Route `GET /api/player/deezer/tracks?kind=album|artist|playlist&id=<id>&limit=100&offset=0` :
morceaux d'un album, top d'un artiste ou playlist publique Deezer, normalisés
comme les morceaux de playlist (`deezerId`, `title`, `artist`, `album`,
`durationSec`, `coverUrl`, `isrc`), avec `total`, `offset`, `limit`.

Route `GET /api/player/discover` : suggestions du moment issues des charts
Deezer (`tracks`, `albums`, `artists`, `playlists`), mises en cache dix
minutes, listes vides si Deezer est injoignable.

### Radio automatique

Quand la file manuelle et la file automatique sont vides alors qu'un morceau
joue ou vient de se terminer, le serveur lance en tâche de fond une radio
Deezer : morceaux de l'artiste et d'artistes proches
(`server/player/radio.py`), ajoutés mélangés dans `autoQueue` uniquement, et
lancés si aucun morceau courant n'existe plus (`currentAuto = true`). La file
manuelle n'est jamais remplie par la radio et reste toujours prioritaire.
`NIGHTLIGHT_RADIO=0` désactive cette radio (utilisé par les tests navigateur).

Route `GET /api/player/playlists` : playlists Deezer de l'utilisateur (cookie
`DEEZER_ARL`, API web interne), les siennes d'abord. Réponse `{"items":
[{"id", "title", "trackCount", "coverUrl", "owner", "owned"}]}`. Sans ARL :
`400` avec un message explicite ; Deezer injoignable : `502`.

Route `GET /api/player/playlists/{id}/tracks?limit=100&offset=0` : page de
morceaux d'une playlist (`deezerId`, `title`, `artist`, `album`, `durationSec`,
`coverUrl`, `isrc`), `limit` entre 1 et 500. Réponse `{"items": [...],
"total": <entier>, "offset": <entier>, "limit": <entier>}`. Même
authentification que les autres routes.

Route `POST /api/player/queue/entries/bulk` : ajout groupé d'une playlist.
Corps `{"entries": [<entrée>, ...], "shuffle": false, "play": false,
"replace": false}` (5000 entrées au plus). Les doublons sont ignorés,
`shuffle` mélange les nouvelles entrées, `replace` vide d'abord la file
d'attente, `play` retire la première nouvelle entrée et en fait le morceau
courant en lecture. Renvoie le `QueueState`.

Route `GET /api/library/cover?path=<relatif>` : vraie pochette Deezer de
l'album, cherchée par titre, artiste et album avec les métadonnées du morceau
(ou ses corrections), mise en cache disque ; si Deezer ne répond pas, repli
sur l'image voisine (`cover`, `folder`, `front`, `album`, `<nom>` en
jpg/png/webp) puis sur la pochette embarquée extraite par ffmpeg ; `404` si
absente. Route ouverte comme `/api/library`, cache navigateur un jour.

Route `GET /api/player/cover?url=<url>` : proxy des pochettes du CDN Deezer
(`*.dzcdn.net`, HTTPS uniquement, cache disque). Toutes les `coverUrl`
renvoyées par la recherche, les playlists et le worker pointent vers ce proxy :
le téléphone ne contacte jamais le CDN directement. Toute autre URL est
refusée en `400`.

### `DELETE /api/player/queue/entries/{id}`

- entrée en attente : la retire de `queue` ;
- entrée courante : `current = null`, `playback = {status: "idle", positionSec: 0, updatedAt: now}` ;
- identifiant inconnu : `404`.

### `POST /api/player/queue/entries/{id}/move`

Corps `{ "index": 0 }`. Déplace l'entrée en attente à l'index demandé dans
`queue` (index borné à `[0, len - 1]`). Entrée absente de `queue` (inconnue ou
courante) : `404`.

### `POST /api/player/queue/entries/{id}/play`

Joue immédiatement l'entrée.

- si l'entrée est en attente : elle sort de `queue`, devient `current`, le
  précédent `current` est abandonné (pas remis dans la file) ;
- si l'entrée est déjà `current` : simple remise en lecture ;
- `playback = {status: "playing", positionSec: 0, updatedAt: now}` ;
- identifiant inconnu : `404`.

### `POST /api/player/queue/next`

Passe au morceau suivant : le `current` est abandonné, la première entrée de
`queue` devient `current` avec `playback = {status: "playing", positionSec: 0,
updatedAt: now}`. Si `queue` est vide : `current = null`, `playback = {status:
"idle", positionSec: 0, updatedAt: now}`. Accepté aussi quand `current` est
`null` (démarre alors la première entrée de `queue` s'il y en a une).

### `POST /api/player/queue/pause`

Corps `{ "paused": true }` ou `{ "paused": false }`.

- `paused: true` : si `current` existe et que le statut est `playing`, passe à
  `paused` (position conservée) ; sinon aucun changement de statut ;
- `paused: false` : si `current` existe et que le statut est `paused`, passe à
  `playing` ; si le statut est `idle` sans `current`, reste `idle`.
- `updatedAt` est rafraîchi en cas de changement.

### `POST /api/player/queue/clear`

Vide la file manuelle `queue`. `autoQueue`, `current` et `playback` ne sont
pas touchés.

### `POST /api/player/queue/auto/clear`

Vide la file automatique `autoQueue`, sans toucher à `queue` ni à `current`.

### `POST /api/player/queue/auto`

Corps `{ "enabled": true | false }`. Coupe ou réactive la radio automatique :
désactivée, elle vide `autoQueue` et ne se remplit plus ; le morceau courant
déjà lancé finit sa course. Réactivée, la radio peut repartir dès que la file
manuelle et la file auto sont vides.

### `POST /api/player/playback`

Rapport de l'écran de show (seul client à l'appeler).

Corps `{ "entryId": "q_...", "positionSec": 12.3, "status": "playing" | "paused" | "ended" }`.

- Si `current` est `null` ou si `entryId != current.id` : le rapport est ignoré
  et l'état est renvoyé inchangé (200).
- `playing` ou `paused` : met `playback.status`, `playback.positionSec =
  max(0, positionSec)` et `playback.updatedAt = now`, incrémente `revision`.
- `ended` : applique exactement la même transition que `POST
  /api/player/queue/next` (avance au morceau suivant ou passe à `idle`).
- `positionSec` absent ou non fini vaut `0`. `status` inconnu : `400`.

## 5. WebSocket de la file

`GET /api/player/ws` (WebSocket FastAPI sur `/api/player/ws`).

Authentification identique à `/api/control` :

- boucle locale : accepté directement ;
- réseau local : le client doit envoyer dans les 5 secondes une première trame
  texte `{"type": "auth", "token": "<_remote_token>"}`, sinon fermeture avec le
  code `1008`. Toute autre trame reçue avant ou après est ignorée ;
- adresse publique : fermeture `1008`.

Le canal est en lecture seule : les mutations passent par le REST.

Messages serveur (JSON, une ligne par message) :

- à la connexion, immédiatement : `{"type": "state", "state": QueueState}` ;
- à chaque changement de `revision` : le même message, diffusé à tous les
  clients connectés (y compris l'auteur de la mutation s'il a un socket) ;
- toutes les 10 secondes sans changement : `{"type": "ping", "at": <secondes epoch>}`.

Implémentation imposée pour la diffusion : une tâche asyncio lancée au
branchement de l'API compare `manager.revision` à la dernière révision
diffusée toutes les 0,2 seconde et diffuse l'état quand elle change. Pas de
callback inter-thread dans le manager. Les sockets morts sont retirés sans
casser la boucle.

## 6. Préparation en arrière-plan

Un worker dédié (thread démarré avec le manager, arrêté proprement) prépare
les entrées une par une :

1. priorité au `current` s'il n'est pas `ready`, puis aux entrées de `queue`
   dans l'ordre ; on ignore les entrées déjà `ready`, `preparing` ou `error` ;
2. passe l'entrée à `preparing` (mutation : révision, persistance) ;
3. bibliothèque : résoudre le chemin avec `resolve_music_dir` et
   `resolve_library_path` ; fichier absent ou invalide → `error` avec
   `preparationError = "fichier_introuvable"` ; sinon calculer la clé d'analyse
   avec `analysis_key_for(root, relative, mtime_ns=..., size=...)`. Si
   `state.analysis_cache.get(key)` existe, passer directement à `ready`.
   Sinon lancer `PersistentAnalysis` (même mécanique que
   `PreloadManager._preload`) puis ranger le schéma dans `state.analysis_cache`
   et passer à `ready` ;
4. Deezer : si `settings.deezer_arl` est vide → `error` avec
   `preparationError = "deezer_non_configure"` ; sinon reprendre exactement la
   logique de `PreloadManager._preload` (`lookup_for_queue_track`,
   `track_query`, `resolve_track` avec `DeezerProvider` et
   `AudioCache(Path(settings.cache_dir))`, puis analyse complète si
   `state.analysis_cache` n'a pas déjà la clé) et passer à `ready` ;
5. toute exception → `error` avec `preparationError` tronqué à 200 caractères,
   sans jamais tuer le worker ;
6. un morceau `error` n'est pas retenté automatiquement.

Le worker se réveille toutes les secondes ou dès qu'une mutation de file
l'appelle (`manager.wake()`), et ne travaille jamais sur une entrée dont la
révision a changé pendant la préparation (re-vérifier que l'entrée est
toujours présente avant d'écrire son état final).

Le serveur ne lance jamais l'analyse rapide du morceau courant : c'est
l'écran qui la déclenche via les endpoints existants (`/api/library/play` ou
`/api/resolve`), comme aujourd'hui. Le worker ne fait que rendre les morceaux
suivants instantanément disponibles.

## 7. Écran de show : lecteur de la file

Nouveau module `src/browser/app-queue.ts`, greffé sur `App` comme
`app-control.ts` : `installPlayerQueue(Target)` ajoute `bindPlayerQueue()`,
`applyPlayerState(state)`, `startQueueEntry(entry)`, `reportPlayback(status,
positionSec)`. Dans `src/browser/app.ts` : appeler `installPlayerQueue(App)`
juste après `installControl(App)` et `this.bindPlayerQueue()` juste après
`this.bindControl()`.

Comportement :

- Ouvre un `QueueLink` (voir §9) sans jeton sur la boucle locale (le jeton est
  lu dans `#t=` puis `sessionStorage` si présent, même logique que la
  télécommande).
- Conserve `queueEntryId` (identifiant de l'entrée chargée par l'écran) et un
  `AbortController` de chargement.
- À chaque `QueueState` reçu :
  - si `current` est `null` : annuler le chargement en cours, arrêter l'audio
    (`this.audio.pause()`), revenir à l'écran de dépôt (`this.backToDrop()`),
    oublier `queueEntryId` ;
  - si `current.id` diffère de `queueEntryId` : annuler l'ancien chargement,
    mémoriser le nouvel identifiant et appeler `startQueueEntry(current)` ;
  - synchronisation pause/reprise : si `current.id === queueEntryId` et que le
    statut serveur est `paused` et que l'audio joue, appeler
    `this.audio.pause()` ; si le statut est `playing`, que l'audio est en pause
    et qu'un show est chargé (`this.view !== null`), appeler `this.audio.play()`
    (avaler le rejet d'autoplay).
- `startQueueEntry(entry)` :
  - `source === "library"` : appeler `playLibraryTrack(entry.path, {
    signal, onPartial, onPhase })` de `src/core/api.ts` ;
  - `source === "deezer"` : appeler `resolveAndAnalyze(entry.title,
    entry.artist, entry.durationSec || undefined, { signal, onPartial,
    onPhase }, undefined, entry.deezerId ?? undefined)` ;
  - `onPartial(analysis, timings, jobId)` : si `jobId` est défini et que
    l'entrée est toujours la courante, appeler `this.receiveAnalysis({ type:
    "analysis-ready", jobId, title: entry.title, artist: entry.artist,
    analysis, timings, local: true, partial: true })` ;
  - résultat complet : appeler `this.receiveAnalysis({ type: "analysis-ready",
    jobId, title: entry.title, artist: entry.artist, analysis, timings,
    local: true })` ;
  - en cas d'échec (hors annulation) : journaliser et envoyer un rapport
    `ended` pour passer au morceau suivant ;
  - `local: true` est toujours vrai : c'est l'écran qui porte l'audio, y
    compris pour un morceau Deezer résolu (le job fournit l'audio en cache via
    `/api/track/{jobId}`).
- Fin de morceau : `this.audio.onEnded(...)` envoie un rapport `ended` une
  seule fois par entrée (garde `endedReported` remis à zéro au changement
  d'entrée).
- Progression : toutes les secondes, si l'entrée courante est chargée et que
  l'audio n'est pas en pause, envoyer `playing` avec
  `this.audio.element.currentTime`. Ne jamais envoyer de rapport si aucun
  `queueEntryId`.
- Les commandes historiques du dashboard (`force-live`, `analysis-ready`,
  réglages, DMX) restent intactes : la file ne les remplace pas.

## 8. Télécommande mobile `/remote`

La page existante (`remote.html`, `src/remote/main.ts`, `src/remote/remote.css`)
garde tous ses réglages lumière et devient la télécommande complète. Aucune
dépendance externe, aucun framework, DOM natif comme l'existant.

Structure imposée :

1. **En-tête et mini-lecteur** : pastille de liaison (connecté / hors ligne)
   puis mini-lecteur collant toujours visible : vignette typographique, titre,
   artiste, boutons Pause / Reprendre et Suivant, fine barre de progression.
   Un appui sur le mini-lecteur ouvre l'onglet Lecture.
2. **Navigation basse fixe** (boutons `role="tab"`, panneaux masqués par
   `hidden`, indicateur glissant) : `Lecture`, `File`, `Ajouter`, `Lumière`.
   L'onglet Lecture contient la carte « En cours » agrandie (vignette, titre,
   artiste, progression `positionSec / durationSec` extrapolée localement
   entre deux rapports, boutons Pause / Reprendre et Suivant) et la liste
   « À suivre » des trois prochains morceaux. L'onglet Lumière contient les
   contrôles actuels inchangés.
3. **File** : compteur, liste des entrées en attente avec vignette, titre,
   artiste, badge de préparation (`Prêt`, `Préparation`, `En attente`,
   `Erreur`), glissement à droite pour lire maintenant, glissement à gauche
   pour retirer avec annulation par toast, poignée pour réordonner, et
   boutons accessibles équivalents ; bouton « Vider la file ». La liste se met
   à jour en temps réel via `QueueLink`.
4. **Ajouter** :
   - recherche instantanée unique avec debounce de 200 ms, spinner et croix
     d'effacement ; requêtes parallèles sur `GET /api/library?q=...` et
     `GET /api/player/search/deezer?q=...` (à partir de 2 caractères pour
     Deezer), par pages de 20 ;
   - résultats séparés en sections Bibliothèque et Deezer, chacun avec
     vignette, titre, artiste, album et durée ; glissement à droite pour
     ajouter, glissement à gauche pour lire maintenant, boutons équivalents ;
   - une recherche vide affiche la bibliothèque par défaut ;
   - le défilement près du bas (ou le bouton « Charger plus ») charge la page
     suivante des deux sources tant qu'il reste des résultats ;
   - une recherche vide affiche les recherches récentes (huit dernières, stockées
     dans le navigateur) puis la bibliothèque et les suggestions Deezer
     (titres, albums, artistes, playlists) ;
   - en tapant, les sections Albums, Artistes et Playlists Deezer complètent
     les titres ; un album, un artiste ou une playlist s'ouvre dans la vue
     collection avec pagination, « Tout ajouter » et « Aléatoire » ;
   - l'onglet File montre deux listes : la file manuelle (gestes, poignée,
     Vider ma file) et la section Radio auto (Activée / Désactivée, Vider),
     avec la mention « radio auto » sur le mini-lecteur quand un morceau
     automatique joue ; « À suivre » montre la file manuelle, sinon la radio ;
   - un sélecteur `Recherche` / `Mes playlists` ouvre la liste des playlists
     Deezer de l'utilisateur (pochette, propriétaire, nombre de morceaux) ;
     ouvrir une playlist affiche ses 100 premiers morceaux avec les mêmes
     gestes et boutons, un bouton « Charger plus » par page de 100, un bouton
     « Tout ajouter » qui ajoute toute la playlist dans l'ordre, et un bouton
     « Aléatoire » qui remplace la file par toute la playlist mélangée et
     lance la lecture immédiatement (5000 morceaux au plus) ;
   - un ajout en doublon affiche « Déjà dans la file. », un ajout réussi
     « Ajouté à la file. » et une lecture immédiate « Lecture : titre » ;
   - confirmation discrète par toast, jamais par alerte bloquante.

Le jeton reste celui de la télécommande : `#t=<jeton>` dans l'URL puis
`sessionStorage` sous la clé `night-light-remote-token`, retiré de la barre
d'adresse. Les appels REST et le WebSocket de la file l'utilisent (en-tête
Bearer pour REST, trame `auth` pour le WebSocket). La liaison lumière
existante (`ControlLink`) n'est pas modifiée.

Style : mobile d'abord, sombre, cohérent avec les variables CSS existantes de
`remote.css` ; boutons tactiles d'au moins 44 px de haut ; aucun tiret
cadratin dans les textes.

## 9. Contrat TypeScript partagé

Nouveau fichier `src/shared/queue.ts` (seul endroit qui connaît les URL et le
format). Exports :

- constantes `QUEUE_STATE_PATH = "/api/player/state"`,
  `QUEUE_WS_PATH = "/api/player/ws"`,
  `QUEUE_TOKEN_STORAGE = "night-light-remote-token"` ;
- types `QueueSource`, `PreparationState`, `QueueEntry`, `QueuePlayback`,
  `QueueState`, `QueueEntryInput`, `PlaybackReport`, `QueueLinkStatus =
  "connecting" | "open" | "offline"` ;
- `takeQueueToken(): string | undefined` : lit `#t=` dans le fragment d'URL,
  sinon `sessionStorage`, mémorise dans `sessionStorage`, nettoie le fragment
  de l'URL et renvoie le jeton ;
- `queueSocketUrl(): string` : `ws(s)://<host>/api/player/ws` (surcharge
  optionnelle `VITE_QUEUE_WS`) ;
- `parseQueueState(raw: unknown): QueueState | null` : validation stricte
  (`version === 1`, `revision` entier, `queue` tableau d'entrées valides,
  `current` entrée ou `null`, `playback` valide) ;
- `class QueueLink` : constructeur `{ token?: string }`, méthodes
  `onState(handler)`, `onStatus(handler)`, `close()`. Se connecte au
  WebSocket, envoie `{"type":"auth","token":...}` à l'ouverture si un jeton
  est fourni, rappelle le handler à chaque message `{"type":"state"}` valide,
  ignore `ping` et les messages invalides, se reconnecte avec un délai
  exponentiel de 400 ms plafonné à 5 s ;
- fonctions REST, toutes asynchrones, renvoyant `Promise<QueueState>` et
  levant une `Error` avec le message `detail` du serveur en cas d'échec :
  `fetchQueueState(token?)`, `addQueueEntry(input, token?)`,
  `removeQueueEntry(id, token?)`, `moveQueueEntry(id, index, token?)`,
  `playQueueEntry(id, token?)`, `nextQueue(token?)`,
  `setQueuePaused(paused, token?)`, `clearQueue(token?)`,
  `reportPlayback(report, token?)`.

`QueueEntryInput` :

```ts
export type QueueEntryInput =
  | { source: "library"; path: string; title: string; artist: string; album?: string; durationSec?: number }
  | { source: "deezer"; title: string; artist: string; deezerId?: string | null; isrc?: string | null; durationSec?: number };
```

`PlaybackReport` : `{ entryId: string; positionSec: number; status: "playing" | "paused" | "ended" }`.

## 10. Tableau de bord PC client

Dans `src/dashboard/library.ts` :

- supprimer la file `localStorage` (`QUEUE_KEY`, `readQueue`, `saveQueue`) ;
- la file affichée dans `#library-queue` vient du serveur : `fetchQueueState`
  au démarrage puis `QueueLink` (sans jeton, boucle locale) pour le temps
  réel ; réafficher à chaque état reçu ;
- « Ajouter » appelle `addQueueEntry` (source library, chemin, titre, artiste,
  durée) puis affiche « Ajouté à la file. » (un doublon affiche « Ce morceau
  est déjà dans la file. » en comparant l'état avant/après) ;
- « Lire » sur un résultat de bibliothèque : ajouter l'entrée puis appeler
  `playQueueEntry` sur l'entrée correspondante (retrouvée dans le `QueueState`
  renvoyé par l'ajout par `source === "library"` et `path` identique) ; ne plus
  analyser ni envoyer `analysis-ready` depuis le tableau de bord pour ce
  bouton ;
- chaque ligne de la file affiche le badge de préparation et les actions
  « Lire » (`playQueueEntry`), « ↑ » / « ↓ » (`moveQueueEntry`), « × »
  (`removeQueueEntry`) ; « Vider la file » appelle `clearQueue` ;
- `LibraryContext.play` n'est plus utilisé par la file ; les flux existants
  d'upload de fichier et de résolution titre/artiste du dashboard restent
  inchangés ;
- l'historique et le cache restent inchangés.

`dashboard.html` : le libellé de la file peut mentionner l'état de
préparation, sans changement structurel obligatoire. Ne pas toucher aux
autres panneaux.

## 11. Découpage des lots

Chaque lot est autonome et ne modifie que les fichiers listés. Aucun agent ne
commite : l'intégration et les commits sont faits après revue.

| Lot | Fichiers autorisés |
| --- | --- |
| Serveur | `server/player/**` (nouveau), `server/main.py`, `tests/unit/test_player_queue.py` |
| Contrat TS | `src/shared/queue.ts`, `tests/unit/queue-contract.test.ts` |
| Télécommande | `remote.html`, `src/remote/**` |
| Tableau de bord | `src/dashboard/library.ts`, `src/dashboard/main.ts`, `dashboard.html` |
| Écran lecteur | `src/browser/app-queue.ts` (nouveau), `src/browser/app.ts`, `tests/unit/app-queue.test.ts` |

Fichiers interdits à tous les lots : `src/core/**`, `server/queue/**`,
`src/shared/control.ts`, `server/relay.py`, `server/remote_access.py`,
`vite.config.ts`, `package.json`, `pyproject.toml`, `AGENTS.md`, le présent
document.

Le lot Serveur expose `PlayerQueueManager` et `attach_player_api` ; les autres
lots consomment uniquement le contrat du présent document.

## 12. Vérifications et critères d'acceptation

- `bun run check` passe (types, lint oxlint et ruff, tests Bun et pytest).
- Tests serveur : ajout, doublon, déplacement, retrait, `play`, `next`,
  pause/reprise, `clear`, rapport `playback` (dont `ended` et entrée périmée),
  persistance/rechargement, authentification REST et WebSocket (boucle locale
  sans jeton, réseau local avec jeton, adresse publique refusée), diffusion
  WebSocket après mutation, préparation bibliothèque et Deezer sans ARL.
- Tests TS : `parseQueueState` (état valide, version inconnue, champs
  manquants), `takeQueueToken`, `queueSocketUrl`, en-tête d'autorisation des
  appels REST.
- Parcours manuel de référence : depuis `/remote`, ajouter deux morceaux de la
  bibliothèque, appuyer sur « Lire » ; l'écran passe par le direct puis le
  show ; pause et reprise depuis le téléphone ; « Suivant » ; la fin du
  morceau enchaîne seule ; le tableau de bord affiche la même file ; ajouter un
  titre Deezer et le lire ; redémarrer le serveur et retrouver la file avec le
  morceau courant en pause.
- Aucun tiret cadratin dans le code, les commentaires, les textes d'interface
  ou la documentation produits.
