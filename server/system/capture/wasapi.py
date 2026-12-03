"""Fournisseur de capture audio Windows : WASAPI loopback."""

from __future__ import annotations

import platform
import threading
import time

from .base import AudioLevel


def _wasapi_lib() -> str | None:
    for name in ("pyaudiowpatch", "sounddevice"):
        try:
            __import__(name)
            return name
        except Exception:  # noqa: BLE001
            continue
    return None


class WasapiCaptureProvider:
    name = "wasapi"

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._acquired = 0

    def _is_windows(self) -> bool:
        return platform.system() == "Windows"

    def available(self) -> bool:
        if not self._is_windows():
            return False
        return _wasapi_lib() is not None

    def detail(self) -> str:
        if not self._is_windows():
            return "WASAPI reserve a Windows."
        lib = _wasapi_lib()
        if lib is None:
            return "pyaudiowpatch/sounddevice indisponibles, capture WASAPI inaccessible"
        return "WASAPI loopback via " + lib

    def acquire(self) -> None:
        with self._lock:
            self._acquired += 1

    def release(self) -> None:
        with self._lock:
            if self._acquired > 0:
                self._acquired -= 1

    def level(self) -> AudioLevel:
        if not self.available():
            return AudioLevel(
                active=False,
                available=False,
                state="inactive",
                source=self.name,
                error=self.detail(),
            )
        return AudioLevel(
            active=False,
            available=True,
            state="inactive",
            source=self.name,
            updated_at=time.time(),
        )
