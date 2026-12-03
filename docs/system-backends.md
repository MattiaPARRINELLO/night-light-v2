# Fournisseurs système : médias et capture audio

Ce document décrit le contrat posé par l'issue #128. Les backends Windows
(#129 SMTC, #130 WASAPI) et macOS (#131 MediaRemote, ScreenCaptureKit)
s'ajoutent derrière ce contrat sans modifier le reste du serveur.

## Principe

Deux domaines, un contrat chacun :

- `server/system/media/base.py` : `MediaProvider`, plus les dataclasses
  `NowPlaying` et `PlaybackState` qui gardent exactement la forme exposée par
  l'API et consommée par le front.
- `server/system/capture/base.py` : `CaptureProvider`, plus la dataclass
  `AudioLevel` inchangée.

Un fournisseur ne lève jamais. Quand un backend manque, il renvoie
`available: false` avec une raison lisible dans `detail()` et dans le champ
`error` de son état. Le mode fichier local reste utilisable dans tous les cas.

`server/main.py` ne connaît que les protocoles : il ne sait pas si les
métadonnées viennent de MPRIS, de SMTC ou de rien.

## Contrat

```python
class MediaProvider(Protocol):
    name: str
    def available(self) -> bool: ...
    def detail(self) -> str: ...
    def start(self) -> bool: ...
    def stop(self) -> None: ...
    def now_playing(self) -> NowPlaying: ...
    def playback_state(self, *, title: str = "", artist: str = "",
                       duration_sec: float = 0.0) -> PlaybackState: ...
    def subscribe(self) -> queue.Queue[dict]: ...
    def unsubscribe(self, subscriber: queue.Queue[dict]) -> None: ...
    def add_listener(self, listener: Callable[[NowPlaying], None]) -> None: ...
    def remove_listener(self, listener: Callable[[NowPlaying], None]) -> None: ...
```

```python
class CaptureProvider(Protocol):
    name: str
    def available(self) -> bool: ...
    def detail(self) -> str: ...
    def acquire(self) -> None: ...
    def release(self) -> None: ...
    def level(self) -> AudioLevel: ...
```

`acquire()` et `release()` encadrent chaque connexion SSE `/api/audio-levels` :
la capture s'arrête quand le dernier client se déconnecte. `start()` lance le
suivi temps réel des métadonnées, `stop()` l'arrête proprement.

## Sélection

Le point d'entrée est `server/system/__init__.py` :

- `get_media_provider(settings)`
- `get_capture_provider(settings)`

Le mode vient de `AUDIO_BACKEND` (variable d'environnement) ou de
`settings.audio_backend` (fichier `settings.json`) :

| Mode | Médias | Capture |
| --- | --- | --- |
| `auto` (défaut) | premier backend système disponible, sinon manuel | premier backend système disponible, sinon aucun |
| `system` | backend système uniquement, même indisponible | backend système uniquement, même indisponible |
| `manual` | aucun backend système, état explicite | capture désactivée, état neutre |

Un mode inconnu retombe sur `auto`. `get_*_provider` accepte `platform_name` et
`candidates` uniquement pour les tests : la sélection est ainsi vérifiable sans
dépendre de la machine.

## Backends actuels

| Domaine | Plateforme | Module | Nom | Dépendances |
| --- | --- | --- | --- | --- |
| médias | Linux | `server/system/media/mpris.py` | `mpris` | `playerctl` |
| médias | Windows | `server/system/media/smtc.py` | `smtc` | PowerShell 5.1, WinRT |
| capture | Linux | `server/system/capture/pulse.py` | `pulse` | `parec`, `pactl` |
| capture | Windows | `server/system/capture/wasapi.py` | `wasapi` | `soundcard`, WASAPI |
| médias | partout | `server/system/media/manual.py` | `manual` ou `system` | aucune |
| capture | partout | `server/system/capture/none.py` | `none` ou `system` | aucune |

Seuls `media/mpris.py`, `media/smtc.py`, `capture/pulse.py` et
`capture/wasapi.py` exécutent des commandes ou des bibliothèques système
(`playerctl`, `parec`, `pactl`, PowerShell, `soundcard`). Aucun autre module du
serveur ne les référence.

## Windows : SMTC

`server/system/media/smtc.py` interroge
`Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager` par
PowerShell WinRT. Un seul processus PowerShell vit le temps du suivi et publie
une ligne JSON par seconde : le coût de démarrage de PowerShell n'est pas payé à
chaque sondage.

Choix du lecteur :

- le lecteur courant de Windows (`GetCurrentSession()`) est prioritaire tant
  qu'il joue ;
- sinon, la lecture active gagne, puis la présence de métadonnées ;
- deux lecteurs qui jouent en même temps donnent `ambiguous: true` ;
- à égalité, le lecteur déjà suivi reste affiché, pour éviter les oscillations.

La position vient de `GetTimelineProperties()`. Les limites connues :

- certaines applications ne publient pas SMTC (lecteurs anciens, jeux qui
  utilisent un moteur audio direct) : sans session, l'état est `available: true`
  mais vide, ou le mode manuel s'applique ;
- la position peut rester à zéro pour un lecteur qui ne renseigne pas la
  timeline : le repli énergie du front prend alors le relais ;
- PowerShell 5.1 (Windows 10 et 11) est requis ; PowerShell 7 fonctionne aussi ;
- une session qui disparaît en cours de route est simplement retirée du flux,
  jamais une exception.

Diagnostic : `GET /api/health` renvoie `backends.media` avec `name: "smtc"`, la
disponibilité et la raison lisible. `NIGHTLIGHT_SMTC` remplace la commande de
lecture pour les tests (liste d'arguments JSON), comme `NIGHTLIGHT_PLAYERCTL`.

### Vérifier sous Windows

```powershell
uv run python -m server
curl http://127.0.0.1:8787/api/health
curl http://127.0.0.1:8787/api/now-playing
```

Lancer Spotify, VLC ou un navigateur, vérifier que le titre et l'artiste
changent, puis tester deux lecteurs en lecture simultanée pour voir
`ambiguous: true`.

La recette complète, avec les cas d'erreur et le tableau de résultats, est
décrite dans [windows-manual-test.md](windows-manual-test.md).


## Diagnostic

`GET /api/health` expose l'état réel des fournisseurs :

```json
"backends": {
  "media":   { "name": "mpris", "available": true,  "detail": "MPRIS via playerctl" },
  "capture": { "name": "pulse", "available": false, "detail": "parec/pactl introuvables, niveau audio indisponible" }
}
```

Les checks `media-backend` et `capture-backend` reprennent ce détail. Ils
restent `ok: true` : l'absence d'un backend dégrade le confort, pas le mode
fichier local.

## Windows : capture WASAPI loopback

`server/system/capture/wasapi.py` capture le périphérique de sortie par défaut
avec `soundcard`, en WASAPI loopback : aucune activation manuelle de « Stereo
Mix » n'est nécessaire. La dépendance est conditionnelle à Windows dans
`pyproject.toml`, donc Linux et macOS ne l'installent pas.

Le calcul du niveau, les bandes et le lissage vivent dans
`server/system/capture/levels.py`, partagés avec Pulse : mêmes coefficients,
même RMS, même transitoire. Seul l'approvisionnement en échantillons change
(blocs `soundcard` en flottants au lieu de PCM 16 bits de `parec`).

Erreurs couvertes, remontées dans `backends.capture.detail` et `error` de
`/api/health` :

| cas | message |
| --- | --- |
| aucun périphérique de sortie | `Aucun périphérique de sortie utilisable` |
| périphérique occupé | `Périphérique de sortie déjà occupé` |
| permission refusée | `Accès refusé au périphérique de sortie` |
| module absent | `Module soundcard indisponible` |

Une capture qui échoue ne bloque rien : le mode fichier local et le show
continuent, et le front retombe sur son niveau neutre.

### Vérifier sous Windows

```powershell
uv run python -m server
curl http://127.0.0.1:8787/api/health
```

Le champ `backends.capture.name` doit valoir `wasapi` et `available` être `true`.
Lancer une musique dans Spotify, VLC puis un navigateur, et vérifier avec
`/dashboard` que les niveaux bougent. Tester aussi un casque ou un périphérique
virtuel : la capture suit la sortie par défaut du système.

## macOS : mode dégradé assumé

macOS démarre, analyse les fichiers déposés et joue le show, mais sans suivi du
lecteur ni capture audio système. La sélection renvoie explicitement :

| domaine | fournisseur | nom exposé | disponible |
| --- | --- | --- | --- |
| médias | `media/manual.py` | `macos` | `false` |
| capture | `capture/none.py` | `macos` | `false` |

`/api/health` expose la raison lisible dans `backends.media.detail` et
`backends.capture.detail`. Aucun module macOS fragile n'est chargé, donc aucun
plantage si les API changent.

Pistes ultérieures, volontairement écartées de la v1 :

- **MediaRemote** : API privée, non documentée et susceptible de disparaître
  d'une version de macOS à l'autre ; l'utiliser demanderait de la rétro-ingénierie
  et empêcherait une distribution propre.
- **ScreenCaptureKit** : capture audio système possible depuis macOS 13, mais il
  faut une autorisation utilisateur, une signature de l'application et un
  processus auxiliaire ; cela relève du lot packaging (#122).
- **Périphérique audio virtuel** (BlackHole, Loopback) : solution de contournement
  documentable, à condition que l'utilisateur l'installe lui-même. Rien n'est
  automatisé pour l'instant.

## Ajouter un backend

1. Créer le module dans `server/system/media/` ou `server/system/capture/`.
2. Y implémenter le protocole, et confiner les appels système au module.
3. L'ajouter à `_platform_media_candidates` ou `_platform_capture_candidates`
   dans `server/system/__init__.py`, selon `platform.system()`.
4. Ajouter des tests avec un faux backend : disponible, indisponible, panne.
   Une commande injectée par variable d'environnement rend les tests portables ;
   un test marqué `windows` ou `macos` couvre le backend réel.
5. Vérifier `bun run check` sous Linux et la CI Windows et macOS.

Les modules historiques `server/mpris.py`, `server/playback_position.py` et
`server/audio_capture.py` ne font plus que réexporter l'ancienne API publique.
Ils existent pour les appelants externes et seront supprimés quand plus rien ne
les utilise.
