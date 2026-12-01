"""Pilote le faux lecteur `playerctl` utilisé par les tests de synchronisation.

Le faux lecteur est un script Python injecté par `NIGHTLIGHT_PLAYERCTL` : aucun
script shell, aucun `chmod`, ce qui le rend utilisable sous Windows comme sous
Unix.
"""

from __future__ import annotations

import json
import os
import shlex
import sys
import time
from pathlib import Path

PLAYERCTL_ENV = "NIGHTLIGHT_PLAYERCTL"

DEFAULT_STATE = {
    "status": "Stopped",
    "title": "",
    "artist": "",
    "album": "",
    "length_us": 0,
    "position": 0.0,
    "updated_at": 0.0,
}


def _quote(part: str) -> str:
    if os.name == "nt":
        return f'"{part}"'
    return shlex.quote(part)


def playerctl_command() -> str:
    """Ligne de commande complète du faux lecteur, portable."""
    source = Path(__file__).with_name("fake_playerctl.py")
    return f"{_quote(sys.executable)} {_quote(str(source))}"


class FakePlayer:
    """Écrit l'état du lecteur factice ; le faux binaire le relit à chaque appel."""

    def __init__(self, root: str | os.PathLike[str]) -> None:
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.state_path = self.root / "player-state.json"

    def write(self, **updates: object) -> dict:
        state = {**DEFAULT_STATE, **updates}
        state["updated_at"] = time.time()
        self.state_path.write_text(json.dumps(state), encoding="utf-8")
        return state

    def set_position(self, position_sec: float) -> dict:
        """Déplace la tête de lecture, comme un saut dans le morceau."""
        state = json.loads(self.state_path.read_text(encoding="utf-8"))
        state["position"] = float(position_sec)
        state["updated_at"] = time.time()
        self.state_path.write_text(json.dumps(state), encoding="utf-8")
        return state

    def read(self) -> dict:
        return json.loads(self.state_path.read_text(encoding="utf-8"))

    def env(self) -> dict[str, str]:
        """Variables à injecter dans le processus serveur : commande + état."""
        return {
            PLAYERCTL_ENV: playerctl_command(),
            "FAKE_PLAYER_STATE": str(self.state_path),
        }


def write_default(root: str | os.PathLike[str]) -> FakePlayer:
    return FakePlayer(root)
