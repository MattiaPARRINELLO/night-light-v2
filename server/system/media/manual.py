"""Fournisseur média sans lecteur : état explicite, jamais d'exception."""

from __future__ import annotations

import queue
import time
from collections.abc import Callable
from typing import Any

from .base import NowPlaying, PlaybackState

MANUAL_REASON = "Mode manuel : métadonnées du lecteur désactivées."


class ManualMediaProvider:
    """Aucun lecteur suivi : l'API répond `available: false` avec la raison."""

    def __init__(self, *, name: str = "manual", reason: str = MANUAL_REASON) -> None:
        self.name = name
        self._reason = reason
        self._listeners: list[Callable[[NowPlaying], None]] = []

    def available(self) -> bool:
        return False

    def detail(self) -> str:
        return self._reason

    def start(self) -> bool:
        return False

    def stop(self) -> None:
        return None

    def now_playing(self) -> NowPlaying:
        return NowPlaying(available=False, error=self._reason)

    def playback_state(
        self,
        *,
        title: str = "",
        artist: str = "",
        duration_sec: float = 0.0,
    ) -> PlaybackState:
        return PlaybackState(
            source="none",
            available=False,
            status="stopped",
            captured_at=time.time(),
            error=self._reason,
        )

    def subscribe(self) -> queue.Queue[dict[str, Any]]:
        # File jamais alimentée : le flux SSE garde son battement et ne bloque pas.
        return queue.Queue(maxsize=32)

    def unsubscribe(self, subscriber: queue.Queue[dict[str, Any]]) -> None:
        return None

    def add_listener(self, listener: Callable[[NowPlaying], None]) -> None:
        if listener not in self._listeners:
            self._listeners.append(listener)

    def remove_listener(self, listener: Callable[[NowPlaying], None]) -> None:
        if listener in self._listeners:
            self._listeners.remove(listener)
