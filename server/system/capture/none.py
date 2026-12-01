"""Capture absente : le mode fichier local reste utilisable sans niveau audio."""

from __future__ import annotations

import time

from .base import AudioLevel

MANUAL_REASON = "Capture audio système désactivée (mode manuel)."


class NoneCaptureProvider:
    """Capture indisponible : niveau neutre et raison lisible, aucune erreur."""

    def __init__(self, *, name: str = "none", reason: str = MANUAL_REASON) -> None:
        self.name = name
        self._reason = reason

    def available(self) -> bool:
        return False

    def detail(self) -> str:
        return self._reason

    def acquire(self) -> None:
        return None

    def release(self) -> None:
        return None

    def level(self) -> AudioLevel:
        return AudioLevel(
            active=False,
            available=False,
            state="inactive",
            source=self.name,
            error=self._reason,
            updated_at=time.time(),
        )
