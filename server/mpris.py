"""Compatibilité : l'implémentation MPRIS vit dans `server.system.media.mpris`.

Ce module ne fait que réexporter l'ancienne API publique. Le nouveau code doit
utiliser `server.system.get_media_provider()`.
"""

from __future__ import annotations

from .system.media.mpris import (
    PLAYERCTL_ENV,
    NowPlaying,
    add_now_playing_listener,
    get_now_playing,
    playerctl_command,
    remove_now_playing_listener,
    start_mpris_monitor,
    stop_mpris_monitor,
    subscribe_now_playing,
    unsubscribe_now_playing,
)

__all__ = [
    "PLAYERCTL_ENV",
    "NowPlaying",
    "add_now_playing_listener",
    "get_now_playing",
    "playerctl_command",
    "remove_now_playing_listener",
    "start_mpris_monitor",
    "stop_mpris_monitor",
    "subscribe_now_playing",
    "unsubscribe_now_playing",
]
