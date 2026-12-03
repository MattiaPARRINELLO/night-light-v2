"""Capture audio système Windows via WASAPI loopback.

`soundcard` ouvre le périphérique de sortie par défaut en boucle : aucune
activation manuelle de « Stereo Mix » n'est nécessaire. Ce module est le seul
endroit du serveur qui connaît `soundcard`, et il ne s'importe que sur Windows.

Le calcul du niveau et le lissage viennent de `levels.py`, partagés avec Pulse.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from typing import Any, Protocol

from .base import AudioLevel
from .levels import SAMPLE_RATE, SILENCE_RMS_THRESHOLD, SILENCE_STATE_SEC, analyze, smooth

BLOCK_FRAMES = 1024
CHANNELS = 1


class LoopbackRecorder(Protocol):
    """Enregistreur en boucle : un contexte qui rend des blocs d'échantillons."""

    def __enter__(self) -> LoopbackRecorder: ...

    def __exit__(self, *args: object) -> None: ...

    def record(self, numframes: int) -> Any: ...


RecorderFactory = Callable[[], LoopbackRecorder]


def open_loopback_recorder() -> LoopbackRecorder:
    """Ouvre le loopback WASAPI du périphérique de sortie par défaut."""
    import soundcard  # dépendance Windows uniquement, importée à l'usage

    speaker = soundcard.default_speaker()
    if speaker is None:
        raise RuntimeError("aucun périphérique de sortie par défaut")
    microphone = soundcard.get_microphone(id=str(speaker.name), include_loopback=True)
    if microphone is None:
        raise RuntimeError(f"loopback indisponible pour {speaker.name}")
    return microphone.recorder(samplerate=SAMPLE_RATE, channels=CHANNELS, blocksize=BLOCK_FRAMES)


def describe_error(error: BaseException) -> str:
    """Traduit une erreur `soundcard`/WASAPI en raison lisible pour l'utilisateur."""
    text = str(error).strip() or error.__class__.__name__
    lower = text.lower()
    if "access" in lower or "permission" in lower or "refus" in lower:
        return f"Accès refusé au périphérique de sortie : {text}"
    if "busy" in lower or "in use" in lower or "occup" in lower:
        return f"Périphérique de sortie déjà occupé : {text}"
    if "no device" in lower or "not found" in lower or "aucun" in lower:
        return f"Aucun périphérique de sortie utilisable : {text}"
    return f"Capture WASAPI impossible : {text}"


def blocks_to_samples(block: Any) -> list[float]:
    """Aplati un bloc (mono ou (frames, canaux)) en échantillons flottants."""
    if block is None:
        return []
    try:
        import numpy as np

        return np.asarray(block, dtype=np.float32).reshape(-1).tolist()
    except Exception:  # noqa: BLE001 - un bloc Python pur reste acceptable
        samples: list[float] = []
        for frame in block:
            if isinstance(frame, (list, tuple)):
                samples.append(float(frame[0]) if frame else 0.0)
            else:
                samples.append(float(frame))
        return samples


class WasapiCapture:
    """Capture le loopback de sortie et expose les mêmes niveaux que Pulse."""

    def __init__(
        self,
        *,
        recorder_factory: RecorderFactory | None = None,
        platform_name: str | None = None,
    ) -> None:
        self._factory = recorder_factory
        self._platform_name = platform_name
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._clients = 0
        self._level = AudioLevel()
        self._silent_since: float | None = None
        self._checked = False
        self._available = False
        self._reason = "WASAPI non vérifié"

    # --- Disponibilité -----------------------------------------------------

    def _check_locked(self) -> bool:
        if self._checked:
            return self._available
        self._checked = True
        self._available, self._reason = self._detect()
        self._level.available = self._available
        if not self._available:
            self._level.state = "error"
            self._level.error = self._reason
        return self._available

    def _detect(self) -> tuple[bool, str]:
        if self._factory is not None:
            return True, "WASAPI loopback injecté (test)"
        platform_name = self._platform_name
        import platform as platform_module

        if (platform_name or platform_module.system()) != "Windows":
            return False, "La capture WASAPI est un backend Windows uniquement"
        try:
            import soundcard  # noqa: F401 - vérifie seulement la présence
        except Exception as error:  # noqa: BLE001 - module absent ou cassé
            return False, f"Module soundcard indisponible : {error}"
        try:
            speaker = soundcard.default_speaker()
        except Exception as error:  # noqa: BLE001 - WASAPI peut refuser l'énumération
            return False, describe_error(error)
        if speaker is None:
            return False, "Aucun périphérique de sortie par défaut"
        return True, "WASAPI loopback via soundcard"

    def available(self) -> bool:
        with self._lock:
            return self._check_locked()

    def detail(self) -> str:
        with self._lock:
            self._check_locked()
            return self._reason

    # --- Cycle de vie ------------------------------------------------------

    def acquire(self) -> None:
        with self._lock:
            self._clients += 1
            if self._clients == 1:
                self._start_locked()

    def release(self) -> None:
        with self._lock:
            if self._clients > 0:
                self._clients -= 1
            if self._clients > 0:
                return
            self._stop.set()
            thread = self._thread
            self._thread = None
            self._silent_since = None
        # Le joint hors verrou : la boucle de capture prend ce même verrou pour
        # publier son dernier état, et l'attendre en le tenant bloquerait tout.
        if thread is not None and thread.is_alive():
            thread.join(timeout=2.0)
        with self._lock:
            self._level = AudioLevel(
                active=False,
                available=self._available,
                state="inactive",
                updated_at=time.time(),
            )

    def level(self) -> AudioLevel:
        with self._lock:
            clients = self._clients
        if clients > 0:
            self._ensure_started()
        with self._lock:
            return AudioLevel(**self._level.to_dict())

    def _ensure_started(self) -> None:
        with self._lock:
            dead = self._thread is None or not self._thread.is_alive()
            if dead and self._level.state != "error":
                self._start_locked()

    def _start_locked(self) -> None:
        if not self._check_locked():
            return
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop.clear()
        self._silent_since = None
        self._level = AudioLevel(
            active=False,
            available=False,
            state="starting",
            source="loopback",
            updated_at=time.time(),
        )
        self._thread = threading.Thread(target=self._read_loop, name="wasapi-capture", daemon=True)
        self._thread.start()

    def _fail(self, error: BaseException) -> None:
        message = describe_error(error)
        with self._lock:
            self._level = AudioLevel(
                active=False,
                available=False,
                state="error",
                source="loopback",
                error=message,
                updated_at=time.time(),
            )

    # --- Boucle de capture -------------------------------------------------

    def _read_loop(self) -> None:
        try:
            recorder = self._factory() if self._factory is not None else open_loopback_recorder()
        except Exception as error:  # noqa: BLE001 - l'erreur devient un état lisible
            self._fail(error)
            return
        try:
            with recorder:
                with self._lock:
                    self._level.state = "active"
                    self._level.active = True
                    self._level.available = True
                while not self._stop.is_set():
                    samples = blocks_to_samples(recorder.record(numframes=BLOCK_FRAMES))
                    if not samples:
                        continue
                    self._apply(samples)
        except Exception as error:  # noqa: BLE001 - périphérique débranché, occupé…
            self._fail(error)
            return
        with self._lock:
            if self._level.state not in {"error", "silent"}:
                self._level.active = False
                self._level.state = "inactive"

    def _apply(self, samples: list[float]) -> None:
        with self._lock:
            previous = AudioLevel(**self._level.to_dict())
        level = smooth(previous, analyze(samples, previous_energy=previous.energy))
        level.available = self._available
        with self._lock:
            self._level = level
            if level.rms < SILENCE_RMS_THRESHOLD:
                if self._silent_since is None:
                    self._silent_since = time.time()
                elif time.time() - self._silent_since >= SILENCE_STATE_SEC:
                    self._level.state = "silent"
            else:
                self._silent_since = None
                self._level.state = "active"


_CAPTURE = WasapiCapture()


def get_audio_capture() -> WasapiCapture:
    return _CAPTURE


class WasapiCaptureProvider:
    """Fournisseur Windows : loopback WASAPI via soundcard."""

    name = "wasapi"

    def __init__(self, capture: WasapiCapture | None = None) -> None:
        self._capture = capture if capture is not None else _CAPTURE

    def available(self) -> bool:
        return self._capture.available()

    def detail(self) -> str:
        return self._capture.detail()

    def acquire(self) -> None:
        self._capture.acquire()

    def release(self) -> None:
        self._capture.release()

    def level(self) -> AudioLevel:
        return self._capture.level()
