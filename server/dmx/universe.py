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
