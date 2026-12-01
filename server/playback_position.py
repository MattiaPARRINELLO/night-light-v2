"""Compatibilité : la position de lecture vit dans `server.system.media`.

Ce module ne fait que réexporter l'ancienne API publique. Le nouveau code doit
passer par `server.system.get_media_provider()`.
"""

from __future__ import annotations

from .system.media.base import PlaybackState, match_playback, normalize_text, text_similarity
from .system.media.mpris import get_playback_state

__all__ = [
    "PlaybackState",
    "get_playback_state",
    "match_playback",
    "normalize_text",
    "text_similarity",
]
