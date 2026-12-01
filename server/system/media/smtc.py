"""Métadonnées média sous Windows via SMTC.

Windows expose le lecteur actif par `GlobalSystemMediaTransportControlsSessionManager`
(WinRT). Ce module est le seul endroit du serveur qui sait parler à PowerShell et
à SMTC ; les tests injectent une commande de remplacement, comme pour playerctl.

Un seul processus PowerShell vit le temps du suivi : il publie une ligne JSON par
seconde, ce qui évite de payer le démarrage de PowerShell à chaque sondage.
"""

from __future__ import annotations

import base64
import contextlib
import json
import os
import queue
import shutil
import subprocess
import threading
import time
from collections.abc import Callable
from typing import Any

from .base import NowPlaying, PlaybackState, same_now_playing, text_similarity
from .hub import NowPlayingHub

# Commande de remplacement pour les tests : une liste JSON d'arguments, seule
# forme qui préserve les chemins Windows contenant des espaces.
SMTC_ENV = "NIGHTLIGHT_SMTC"
POLL_INTERVAL_MS = 1000
# En dessous de cette durée de vie, le process est considéré comme cassé au
# démarrage (WinRT absent, PowerShell en erreur) et non comme un simple arrêt.
STARTUP_GRACE_SEC = 5.0
PROBE_TIMEOUT_SEC = 15.0

# Suffixe WinRT commun, assemblé pour garder les lignes PowerShell sous 100 colonnes :
# un littéral de type `[...]` ne peut pas être coupé sur plusieurs lignes.
WINRT_SUFFIX = ",Windows.Media.Control,ContentType=WindowsRuntime"

# Script PowerShell : lit toutes les sessions SMTC et imprime une ligne JSON par
# sondage. `Await` transforme les IAsyncOperation WinRT en tâche .NET attendue,
# ce que PowerShell 5.1 ne sait pas faire seul.
SMTC_SCRIPT = (
    r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$null = [System.Reflection.Assembly]::LoadWithPartialName('System.Runtime.WindowsRuntime')
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
$managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager"""
    + WINRT_SUFFIX
    + r"""]
$propsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties"""
    + WINRT_SUFFIX
    + r"""]
$manager = Await ($managerType::RequestAsync()) ($managerType)
while ($true) {
  $current = ''
  try {
    $currentSession = $manager.GetCurrentSession()
    if ($currentSession) { $current = [string]$currentSession.SourceAppUserModelId }
  } catch { }
  $list = New-Object System.Collections.ArrayList
  foreach ($session in $manager.GetSessions()) {
    try {
      $info = $session.GetPlaybackInfo()
      $props = Await ($session.TryGetMediaPropertiesAsync()) ($propsType)
      $timeline = $session.GetTimelineProperties()
      $status = 'unknown'
      switch ([string]$info.PlaybackStatus) {
        'Playing' { $status = 'playing' }
        'Paused' { $status = 'paused' }
        'Stopped' { $status = 'stopped' }
        'Closed' { $status = 'stopped' }
      }
      $durationMs = 0
      if ($timeline.EndTime -gt $timeline.StartTime) {
        $durationMs = [int]($timeline.EndTime - $timeline.StartTime).TotalMilliseconds
      }
      [void]$list.Add([ordered]@{
        app = [string]$session.SourceAppUserModelId
        status = $status
        title = [string]$props.Title
        artist = [string]$props.Artist
        album = [string]$props.AlbumTitle
        durationMs = [math]::Max(0, $durationMs)
        positionMs = [math]::Max(0, [int]$timeline.Position.TotalMilliseconds)
      })
    } catch { }
  }
  [ordered]@{ current = $current; sessions = $list } | ConvertTo-Json -Compress -Depth 5
  Start-Sleep -Milliseconds __POLL_MS__
}
"""
)

# Sonde courte : charger le type WinRT suffit à savoir si SMTC est utilisable.
PROBE_SCRIPT = (
    r"""
$ErrorActionPreference = 'Stop'
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager"""
    + WINRT_SUFFIX
    + r"""]
'ok'
"""
)

_HUB = NowPlayingHub()
_LOCK = threading.Lock()
_THREAD: threading.Thread | None = None
_STOP = threading.Event()
_PROC: subprocess.Popen[str] | None = None
_SESSIONS: list[dict[str, Any]] = []
_CURRENT_APP = ""
_PROBE_CHECKED = False
_PROBE_AVAILABLE = False
_PROBE_REASON = "SMTC non vérifié"


def _powershell_exe() -> str | None:
    return shutil.which("powershell") or shutil.which("powershell.exe")


def _encode_script(script: str) -> str:
    """`-EncodedCommand` attend de l'UTF-16LE en base64 : plus de problème de quoting."""
    return base64.b64encode(script.encode("utf-16-le")).decode("ascii")


def smtc_command() -> list[str] | None:
    """Commande qui produit le flux JSON des sessions, ou `None` si indisponible."""
    raw = (os.environ.get(SMTC_ENV) or "").strip()
    if raw.startswith("["):
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            payload = None
        if isinstance(payload, list) and payload and all(isinstance(p, str) for p in payload):
            return payload
    if os.name != "nt":
        return None
    executable = _powershell_exe()
    if executable is None:
        return None
    script = SMTC_SCRIPT.replace("__POLL_MS__", str(POLL_INTERVAL_MS))
    return [
        executable,
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        _encode_script(script),
    ]


def _int_value(value: Any) -> int:
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return 0


def _parse_session(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    status = str(raw.get("status") or "unknown").strip().lower()
    if status not in {"playing", "paused", "stopped"}:
        status = "unknown"
    return {
        "app": str(raw.get("app") or "").strip(),
        "status": status,
        "title": str(raw.get("title") or "").strip(),
        "artist": str(raw.get("artist") or "").strip(),
        "album": str(raw.get("album") or "").strip(),
        "duration_ms": _int_value(raw.get("durationMs")),
        "position_ms": _int_value(raw.get("positionMs")),
    }


def parse_poll(line: str) -> dict[str, Any] | None:
    """Analyse une ligne du flux PowerShell, ou `None` si elle est inutilisable."""
    text = (line or "").strip()
    if not text.startswith("{"):
        return None
    try:
        payload = json.loads(text)
    except json.JSONDecodeError:
        return None
    if not isinstance(payload, dict) or not isinstance(payload.get("sessions"), list):
        return None
    sessions = [
        session for session in (_parse_session(item) for item in payload["sessions"]) if session
    ]
    current = payload.get("current")
    return {"current": current if isinstance(current, str) else "", "sessions": sessions}


def _score(session: dict[str, Any]) -> int:
    score = 0
    if session["status"] == "playing":
        score += 100
    elif session["status"] == "paused":
        score += 10
    if session["title"]:
        score += 5
    if session["artist"]:
        score += 5
    return score


def choose_session(
    sessions: list[dict[str, Any]],
    *,
    current_app: str = "",
    previous_player: str = "",
) -> tuple[dict[str, Any] | None, bool]:
    """Choisit le lecteur affiché, et signale l'ambiguïté de plusieurs lecteurs.

    Le lecteur courant de Windows est prioritaire tant qu'il joue ; sinon le
    score privilégie la lecture active, puis la présence de métadonnées. À
    égalité, le lecteur déjà suivi reste choisi pour éviter les oscillations.
    """
    candidates = [session for session in sessions if session["title"]]
    if not candidates:
        return None, False
    playing = [session for session in candidates if session["status"] == "playing"]
    ambiguous = len(playing) > 1
    if current_app:
        current = next((s for s in candidates if s["app"] == current_app), None)
        if current is not None and (not playing or current in playing):
            return current, ambiguous
    best_score = max(_score(session) for session in candidates)
    best = [session for session in candidates if _score(session) == best_score]
    if len(best) > 1:
        ambiguous = True
    chosen = next((s for s in best if s["app"] == previous_player), best[0])
    return chosen, ambiguous


def _state_from(
    session: dict[str, Any], *, ambiguous: bool, now: float | None = None
) -> NowPlaying:
    duration_ms = session["duration_ms"]
    return NowPlaying(
        available=True,
        player=session["app"],
        status=session["status"],
        title=session["title"],
        artist=session["artist"],
        album=session["album"],
        duration_sec=duration_ms / 1000.0 if duration_ms > 0 else None,
        position_sec=session["position_ms"] / 1000.0,
        updated_at=now if now is not None else time.time(),
        ambiguous=ambiguous,
    )


def _source_for(app: str) -> str:
    return "spotify" if "spotify" in app.lower() else "smtc"


def _remember(sessions: list[dict[str, Any]], current_app: str) -> None:
    global _SESSIONS, _CURRENT_APP
    with _LOCK:
        _SESSIONS = sessions
        _CURRENT_APP = current_app


def _apply_poll(poll: dict[str, Any]) -> None:
    sessions = poll["sessions"]
    current_app = poll["current"]
    _remember(sessions, current_app)
    previous = _HUB.snapshot()
    chosen, ambiguous = choose_session(
        sessions, current_app=current_app, previous_player=previous.player
    )
    if chosen is None:
        state = NowPlaying(available=True, updated_at=time.time())
    else:
        state = _state_from(chosen, ambiguous=ambiguous)
    # Le suivi temps réel publie à chaque seconde : ne pas notifier un morceau
    # identique évite de saturer la file de résolution et les abonnés SSE.
    if same_now_playing(previous, state):
        return
    _HUB.publish(state)


def _stop_process(process: subprocess.Popen[str]) -> None:
    if process.poll() is None:
        process.terminate()
    try:
        process.wait(timeout=1.0)
    except subprocess.TimeoutExpired:
        process.kill()
        with contextlib.suppress(OSError):
            process.wait(timeout=1.0)


def _read_once(command: list[str]) -> bool:
    """Lit le flux PowerShell jusqu'à sa fin ; renvoie s'il a vécu assez longtemps."""
    global _PROC
    started_at = time.monotonic()
    try:
        process = subprocess.Popen(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )
    except (OSError, ValueError):
        return False
    with _LOCK:
        _PROC = process
    try:
        assert process.stdout is not None
        for line in process.stdout:
            if _STOP.is_set():
                break
            poll = parse_poll(line)
            if poll is not None:
                _apply_poll(poll)
    finally:
        with _LOCK:
            if _PROC is process:
                _PROC = None
        _stop_process(process)
    return time.monotonic() - started_at >= STARTUP_GRACE_SEC


def _probe() -> tuple[bool, str]:
    """Vérifie une fois que PowerShell et le type WinRT SMTC répondent."""
    global _PROBE_CHECKED, _PROBE_AVAILABLE, _PROBE_REASON
    with _LOCK:
        if _PROBE_CHECKED:
            return _PROBE_AVAILABLE, _PROBE_REASON
        _PROBE_CHECKED = True
        if os.environ.get(SMTC_ENV, "").strip():
            _PROBE_AVAILABLE = True
            _PROBE_REASON = "SMTC injecté (test)"
            return _PROBE_AVAILABLE, _PROBE_REASON
        if os.name != "nt":
            _PROBE_AVAILABLE = False
            _PROBE_REASON = "SMTC est un backend Windows uniquement"
            return _PROBE_AVAILABLE, _PROBE_REASON
        executable = _powershell_exe()
        if executable is None:
            _PROBE_AVAILABLE = False
            _PROBE_REASON = "PowerShell introuvable, métadonnées Windows indisponibles"
            return _PROBE_AVAILABLE, _PROBE_REASON
        try:
            cp = subprocess.run(
                [
                    executable,
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-EncodedCommand",
                    _encode_script(PROBE_SCRIPT),
                ],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=PROBE_TIMEOUT_SEC,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            _PROBE_AVAILABLE = False
            _PROBE_REASON = f"SMTC muet : {error}"
            return _PROBE_AVAILABLE, _PROBE_REASON
        if cp.returncode == 0 and "ok" in (cp.stdout or "").lower():
            _PROBE_AVAILABLE = True
            _PROBE_REASON = "SMTC via PowerShell WinRT"
        else:
            _PROBE_AVAILABLE = False
            _PROBE_REASON = "WinRT SMTC inaccessible (PowerShell ou Windows trop ancien)"
        return _PROBE_AVAILABLE, _PROBE_REASON


def _monitor_loop() -> None:
    while not _STOP.is_set():
        command = smtc_command()
        if command is None:
            _HUB.publish(NowPlaying(available=False, error="SMTC indisponible"))
            _STOP.wait(5.0)
            continue
        healthy = _read_once(command)
        if _STOP.is_set():
            return
        if not healthy:
            # Le flux est mort au démarrage : garder un état d'erreur lisible et
            # réessayer plus tard, sans bloquer le reste du serveur.
            _HUB.publish(NowPlaying(available=False, error="Flux SMTC interrompu"))
            _STOP.wait(5.0)
        else:
            _STOP.wait(0.2)


def start_smtc_monitor() -> bool:
    global _THREAD
    if _THREAD is not None and _THREAD.is_alive():
        return True
    available, reason = _probe()
    if not available:
        _HUB.publish(NowPlaying(available=False, error=reason))
        return False
    _STOP.clear()
    _THREAD = threading.Thread(target=_monitor_loop, name="smtc-monitor", daemon=True)
    _THREAD.start()
    return True


def stop_smtc_monitor() -> None:
    global _PROC
    _STOP.set()
    with _LOCK:
        process = _PROC
    if process is not None and process.poll() is None:
        process.terminate()
    if _THREAD is not None and _THREAD.is_alive():
        _THREAD.join(timeout=3.0)


def get_now_playing() -> NowPlaying:
    return _HUB.snapshot()


def _choose_playback_session(
    sessions: list[dict[str, Any]], title: str, artist: str
) -> dict[str, Any] | None:
    candidates = [session for session in sessions if session["title"]]
    if not candidates:
        return None
    if not title and not artist:
        return max(
            candidates,
            key=lambda s: (s["status"] == "playing", bool(s["artist"]), bool(s["album"])),
        )
    best: tuple[float, dict[str, Any]] | None = None
    for session in candidates:
        score = 0.25 if session["status"] == "playing" else 0.0
        score += 0.5 * text_similarity(title, session["title"])
        if artist:
            score += 0.25 * text_similarity(artist, session["artist"])
        if best is None or score > best[0]:
            best = (score, session)
    return best[1] if best is not None else candidates[0]


def get_playback_state(
    *, title: str = "", artist: str = "", duration_sec: float = 0.0, **_ignored: Any
) -> PlaybackState:
    captured_at = time.time()
    with _LOCK:
        sessions = list(_SESSIONS)
    if not sessions:
        return PlaybackState(source="none", status="stopped", captured_at=captured_at)
    session = _choose_playback_session(sessions, title, artist)
    if session is None:
        return PlaybackState(source="none", status="stopped", captured_at=captured_at)
    status = session["status"]
    if status not in {"playing", "paused", "stopped"}:
        status = "unknown"
    duration_ms = session["duration_ms"]
    return PlaybackState(
        source=_source_for(session["app"]),
        available=True,
        title=session["title"],
        artist=session["artist"],
        album=session["album"],
        status=status,
        position_ms=session["position_ms"],
        duration_ms=duration_ms if duration_ms > 0 else None,
        captured_at=captured_at,
    )


class SmtcMediaProvider:
    """Fournisseur Windows : sessions SMTC exposées par PowerShell WinRT."""

    name = "smtc"

    def available(self) -> bool:
        return _probe()[0]

    def detail(self) -> str:
        return _probe()[1]

    def start(self) -> bool:
        return start_smtc_monitor()

    def stop(self) -> None:
        stop_smtc_monitor()

    def now_playing(self) -> NowPlaying:
        return get_now_playing()

    def playback_state(
        self, *, title: str = "", artist: str = "", duration_sec: float = 0.0
    ) -> PlaybackState:
        return get_playback_state(title=title, artist=artist, duration_sec=duration_sec)

    def subscribe(self) -> queue.Queue[dict[str, Any]]:
        return _HUB.subscribe()

    def unsubscribe(self, subscriber: queue.Queue[dict[str, Any]]) -> None:
        _HUB.unsubscribe(subscriber)

    def add_listener(self, listener: Callable[[NowPlaying], None]) -> None:
        _HUB.add_listener(listener)

    def remove_listener(self, listener: Callable[[NowPlaying], None]) -> None:
        _HUB.remove_listener(listener)
