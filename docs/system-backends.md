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
| capture | Linux | `server/system/capture/pulse.py` | `pulse` | `parec`, `pactl` |
| médias | partout | `server/system/media/manual.py` | `manual` ou `system` | aucune |
| capture | partout | `server/system/capture/none.py` | `none` ou `system` | aucune |

Seuls `media/mpris.py` et `capture/pulse.py` exécutent `playerctl`, `parec` ou
`pactl`. Aucun autre module du serveur ne référence ces commandes.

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

## Ajouter un backend (#129, #130, #131)

1. Créer le module dans `server/system/media/` ou `server/system/capture/`.
2. Y implémenter le protocole, et confiner les appels système au module.
3. L'ajouter à `_platform_media_candidates` ou `_platform_capture_candidates`
   dans `server/system/__init__.py`, selon `platform.system()`.
4. Ajouter des tests avec un faux backend : disponible, indisponible, panne.
5. Vérifier `bun run check` sous Linux et la CI Windows et macOS.

Les modules historiques `server/mpris.py`, `server/playback_position.py` et
`server/audio_capture.py` ne font plus que réexporter l'ancienne API publique.
Ils existent pour les appelants externes et seront supprimés quand plus rien ne
les utilise.
