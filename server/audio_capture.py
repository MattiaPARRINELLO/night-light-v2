"""Compatibilité : la capture Pulse vit dans `server.system.capture.pulse`.

Ce module ne fait que réexporter l'ancienne API publique. Le nouveau code doit
utiliser `server.system.get_capture_provider()`.
"""

from __future__ import annotations

from .system.capture.base import AudioLevel
from .system.capture.pulse import (
    CHANNELS,
    CHUNK_BYTES,
    SAMPLE_RATE,
    SILENCE_RMS_THRESHOLD,
    SILENCE_STATE_SEC,
    SystemAudioCapture,
    get_audio_capture,
)

__all__ = [
    "CHANNELS",
    "CHUNK_BYTES",
    "SAMPLE_RATE",
    "SILENCE_RMS_THRESHOLD",
    "SILENCE_STATE_SEC",
    "AudioLevel",
    "SystemAudioCapture",
    "get_audio_capture",
]
