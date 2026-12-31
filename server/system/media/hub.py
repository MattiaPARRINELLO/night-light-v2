"""Diffusion d'état commune aux fournisseurs média.

Chaque fournisseur garde son état courant, ses abonnés SSE et ses écouteurs.
Cette mécanique ne dépend pas de la plateforme : elle vit ici pour être
partagée, sans que les fournisseurs se connaissent.
"""

from __future__ import annotations

import queue
import threading
from collections.abc import Callable
from typing import Any

from .base import NowPlaying, is_generic_media_title


class NowPlayingHub:
    """État courant d'un fournisseur, diffusé aux abonnés SSE et aux écouteurs."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._state = NowPlaying(available=False)
        self._subscribers: set[queue.Queue[dict[str, Any]]] = set()
        self._subscribers_lock = threading.Lock()
        self._listeners: list[Callable[[NowPlaying], None]] = []
        self._listeners_lock = threading.Lock()

    def publish(self, state: NowPlaying) -> None:
        if is_generic_media_title(state.title):
            state = NowPlaying(**{**state.to_dict(), "title": "", "artist": ""})
        with self._lock:
            self._state = state
        with self._subscribers_lock:
            subscribers = list(self._subscribers)
        if subscribers:
            payload = state.to_dict()
            for subscriber in subscribers:
                try:
                    if subscriber.full():
                        subscriber.get_nowait()
                    subscriber.put_nowait(payload)
                except (queue.Full, queue.Empty):
                    continue
        with self._listeners_lock:
            listeners = list(self._listeners)
        for listener in listeners:
            try:
                listener(state)
            except Exception:  # noqa: BLE001 - un abonné ne doit pas casser le moniteur
                continue

    def snapshot(self) -> NowPlaying:
        with self._lock:
            return NowPlaying(**self._state.to_dict())

    def subscribe(self) -> queue.Queue[dict[str, Any]]:
        subscriber: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=32)
        with self._subscribers_lock:
            self._subscribers.add(subscriber)
        return subscriber

    def unsubscribe(self, subscriber: queue.Queue[dict[str, Any]]) -> None:
        with self._subscribers_lock:
            self._subscribers.discard(subscriber)

    def add_listener(self, listener: Callable[[NowPlaying], None]) -> None:
        with self._listeners_lock:
            if listener not in self._listeners:
                self._listeners.append(listener)

    def remove_listener(self, listener: Callable[[NowPlaying], None]) -> None:
        with self._listeners_lock:
            if listener in self._listeners:
                self._listeners.remove(listener)
