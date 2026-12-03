"""Univers DMX côté serveur.

L'univers est le seul état partagé entre la réception WebSocket et la boucle
d'envoi. Le verrou protège les 512 octets et l'horodatage monotone : la boucle
peut prendre un instantané pendant qu'une trame arrive, sans lire un mélange
des deux.
"""

from __future__ import annotations

import threading
import time

UNIVERSE_SIZE = 512


class UniverseBuffer:
    """Tampon de 512 octets, index 0 = adresse 1."""

    def __init__(self) -> None:
        self._frame = bytearray(UNIVERSE_SIZE)
        self._updated_at = time.monotonic()
        self._lock = threading.Lock()

    def set(self, frame: bytes) -> None:
        """Remplace le contenu. Lève ValueError si len(frame) != 512."""
        if len(frame) != UNIVERSE_SIZE:
            raise ValueError(f"trame de {len(frame)} octets, attendu {UNIVERSE_SIZE}")
        with self._lock:
            self._frame[:] = frame
            self._updated_at = time.monotonic()

    def blackout(self) -> None:
        """Met les 512 octets à zéro."""
        with self._lock:
            self._frame[:] = bytes(UNIVERSE_SIZE)
            self._updated_at = time.monotonic()

    def snapshot(self) -> bytes:
        """Copie immuable des 512 octets."""
        with self._lock:
            return bytes(self._frame)

    def age_seconds(self, now: float) -> float:
        """Temps écoulé depuis le dernier set() ou blackout(), en secondes."""
        with self._lock:
            return max(0.0, now - self._updated_at)


class PreviewHub:
    """Dernier univers publié, partagé avec les clients de prévisualisation.

    Le hub ne calcule rien : il recopie ce qu'une session `/ws/dmx` a reçu,
    comme le ferait le câble. Les abonnés le lisent à leur cadence, ce qui
    laisse le plafond de 20 Hz au canal de prévisualisation et non au show.
    """

    def __init__(self) -> None:
        self._frame: bytes | None = None
        self._published_at: float | None = None
        self._lock = threading.Lock()

    def publish(self, frame: bytes) -> None:
        """Publie un univers complet. Lève ValueError sur une autre longueur."""
        if len(frame) != UNIVERSE_SIZE:
            raise ValueError(f"trame de {len(frame)} octets, attendu {UNIVERSE_SIZE}")
        with self._lock:
            self._frame = bytes(frame)
            self._published_at = time.monotonic()

    def snapshot(self) -> bytes | None:
        """Copie du dernier univers, ou None si rien n'a encore été publié."""
        with self._lock:
            return None if self._frame is None else bytes(self._frame)

    def age_seconds(self, now: float) -> float | None:
        """Âge du dernier univers, ou None sans publication."""
        with self._lock:
            if self._published_at is None:
                return None
            return max(0.0, now - self._published_at)
