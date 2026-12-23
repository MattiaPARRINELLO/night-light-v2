"""Capture audio système locale via PipeWire/PulseAudio (Linux).

Ce module est le seul endroit du serveur qui connaît `parec` et `pactl`.
Les fournisseurs des autres plateformes (#130, #131) exposent le même contrat
`CaptureProvider`.
"""

from __future__ import annotations

import contextlib
import shutil
import subprocess
import threading
import time

from .base import AudioLevel
from .levels import (
    SAMPLE_RATE,
    SILENCE_RMS_THRESHOLD,
    SILENCE_STATE_SEC,
    analyze,
    pcm16le_to_samples,
    smooth,
)

CHANNELS = 1
CHUNK_BYTES = 2048


class SystemAudioCapture:
    """Capture le moniteur de sortie du système et expose des caractéristiques lissées."""

    def __init__(self) -> None:
        self._proc: subprocess.Popen[bytes] | None = None
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._lock = threading.Lock()
        self._clients = 0
        self._level = AudioLevel()
        self._available_checked = False
        self._available = False
        self._silent_since: float | None = None

    def _available_locked(self) -> bool:
        if self._available_checked:
            return self._available
        self._available_checked = True
        self._available = shutil.which("parec") is not None and shutil.which("pactl") is not None
        self._level.available = self._available
        if not self._available:
            self._level.state = "error"
            self._level.error = "parec/pactl indisponible"
        return self._available

    def available(self) -> bool:
        with self._lock:
            return self._available_locked()

    def _default_monitor(self) -> str:
        # Priorité au sink par défaut : c'est généralement celui que l'utilisateur entend.
        try:
            sink = subprocess.run(
                ["pactl", "get-default-sink"],
                capture_output=True,
                text=True,
                timeout=2.0,
                check=False,
            ).stdout.strip()
        except (OSError, subprocess.TimeoutExpired):
            sink = ""
        if sink:
            return f"{sink}.monitor"
        # Sinon, préférer un sink réellement en lecture.
        try:
            result = subprocess.run(
                ["pactl", "list", "sinks", "short"],
                capture_output=True,
                text=True,
                timeout=2.0,
                check=False,
            )
            for line in result.stdout.splitlines():
                fields = line.split()
                if len(fields) < 6:
                    continue
                name = fields[1]
                state = fields[-1]
                if state.upper().startswith("RUNNING"):
                    return f"{name}.monitor"
        except (OSError, subprocess.TimeoutExpired, ValueError):
            pass
        return ""

    def acquire(self) -> None:
        with self._lock:
            self._clients += 1
            if self._clients == 1:
                self._start_locked()

    def release(self) -> None:
        thread = None
        with self._lock:
            if self._clients > 0:
                self._clients -= 1
            if self._clients == 0:
                thread = self._stop_locked()
        if thread is not None and thread.is_alive():
            thread.join(timeout=2.0)

    def level(self) -> AudioLevel:
        with self._lock:
            clients = self._clients
        if clients > 0:
            self._ensure_started()
        with self._lock:
            return AudioLevel(**self._level.to_dict())

    def _ensure_started(self) -> None:
        with self._lock:
            proc_dead = self._proc is not None and self._proc.poll() is not None
            need = proc_dead or self._proc is None
            if not need:
                return
            self._stop.clear()
            self._start_locked()

    def _start_locked(self) -> None:
        if not self._available_locked():
            self._level = AudioLevel(
                active=False,
                available=False,
                state="error",
                error="parec/pactl indisponible",
            )
            return
        self._stop.clear()
        source = self._default_monitor()
        command = [
            "parec",
            "--device",
            source if source else "@DEFAULT_MONITOR@",
            f"--rate={SAMPLE_RATE}",
            f"--channels={CHANNELS}",
            "--format=s16le",
        ]
        try:
            self._proc = subprocess.Popen(
                command,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                bufsize=0,
            )
        except OSError as error:
            self._level = AudioLevel(
                active=False,
                available=self._available,
                state="error",
                error=str(error),
            )
            self._proc = None
            return
        self._level = AudioLevel(
            active=True,
            available=True,
            state="active",
            source=source or "default monitor",
            updated_at=time.time(),
        )
        self._silent_since = None
        self._thread = threading.Thread(
            target=self._read_loop, name="system-audio-capture", daemon=True
        )
        self._thread.start()

    def _stop_locked(self) -> threading.Thread | None:
        self._stop.set()
        if self._proc is not None:
            try:
                self._proc.terminate()
                self._proc.wait(timeout=2.0)
            except (OSError, subprocess.TimeoutExpired):
                with contextlib.suppress(OSError):
                    self._proc.kill()
            self._proc = None
        thread = self._thread
        self._thread = None
        self._stop.clear()
        self._silent_since = None
        self._level = AudioLevel(
            active=False, available=self._available, state="inactive", updated_at=time.time()
        )
        return thread if thread is not None and thread.is_alive() else None

    def _read_loop(self) -> None:
        proc = self._proc
        if proc is None or proc.stdout is None:
            return
        while not self._stop.is_set():
            chunk = proc.stdout.read(CHUNK_BYTES)
            if not chunk:
                break
            samples = pcm16le_to_samples(chunk)
            if not samples:
                continue
            with self._lock:
                previous = AudioLevel(**self._level.to_dict())
            level = smooth(previous, analyze(samples, previous_energy=previous.energy))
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
        with self._lock:
            if self._level.active:
                self._level.active = False
            if self._proc is not None and self._proc.poll() is not None and not self._stop.is_set():
                self._level.state = "error"
                self._level.error = "Capture interrompue"
            else:
                if self._level.state not in {"silent", "error"}:
                    self._level.state = "inactive"


_CAPTURE = SystemAudioCapture()


def get_audio_capture() -> SystemAudioCapture:
    return _CAPTURE


class PulseCaptureProvider:
    """Fournisseur Linux : moniteur de sortie PipeWire/PulseAudio."""

    name = "pulse"

    def __init__(self, capture: SystemAudioCapture | None = None) -> None:
        self._capture = capture if capture is not None else _CAPTURE

    def available(self) -> bool:
        return self._capture.available()

    def detail(self) -> str:
        if self.available():
            return "PipeWire/PulseAudio via parec"
        return "parec/pactl introuvables, niveau audio indisponible"

    def acquire(self) -> None:
        self._capture.acquire()

    def release(self) -> None:
        self._capture.release()

    def level(self) -> AudioLevel:
        return self._capture.level()
