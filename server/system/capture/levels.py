"""Calcul du niveau audio et lissage, partagé par les captures système.

Chaque backend fournit des échantillons flottants (PCM 16 bits pour Pulse,
blocs WASAPI pour Windows) et retrouve ici exactement la même physique : RMS,
énergie, bandes et transitoire, puis les mêmes coefficients de lissage.
"""

from __future__ import annotations

import math
import time
from collections.abc import Sequence
from dataclasses import dataclass

from .base import AudioLevel

SAMPLE_RATE = 16000
SILENCE_RMS_THRESHOLD = 0.006
SILENCE_STATE_SEC = 1.5
# Fenêtre d'analyse spectrale : 512 échantillons suffisent à 16 kHz pour
# séparer graves, médiums et aigus sans coûter cher.
SPECTRUM_FRAMES = 512
MIN_SPECTRUM_FRAMES = 32


@dataclass(frozen=True)
class LevelFeatures:
    rms: float = 0.0
    energy: float = 0.0
    bass: float = 0.0
    mid: float = 0.0
    high: float = 0.0
    transient: float = 0.0


def pcm16le_to_samples(chunk: bytes) -> list[float]:
    """Convertit un bloc PCM signé 16 bits petit-boutiste en flottants [-1, 1]."""
    import struct

    count = len(chunk) // 2
    if count == 0:
        return []
    return [value / 32768.0 for value in struct.unpack(f"<{count}h", chunk[: count * 2])]


def _bands(samples: Sequence[float], energy: float, previous_energy: float) -> LevelFeatures:
    bass = mid = high = 0.0
    transient = 0.0
    try:
        import numpy as np

        array = np.asarray(samples, dtype=np.float32)
        n = min(SPECTRUM_FRAMES, len(array))
        if n >= MIN_SPECTRUM_FRAMES:
            spectrum = np.abs(np.fft.rfft(array[-n:], n=n))
            freqs = np.fft.rfftfreq(n, d=1.0 / SAMPLE_RATE)
            energy_low = (
                float(np.mean(spectrum[(freqs >= 20) & (freqs < 250)]))
                if np.any((freqs >= 20) & (freqs < 250))
                else 0.0
            )
            energy_mid = (
                float(np.mean(spectrum[(freqs >= 250) & (freqs < 2000)]))
                if np.any((freqs >= 250) & (freqs < 2000))
                else 0.0
            )
            energy_high = float(np.mean(spectrum[freqs >= 2000])) if np.any(freqs >= 2000) else 0.0
            total = energy_low + energy_mid + energy_high
            if total > 0:
                bass = energy_low / total
                mid = energy_mid / total
                high = energy_high / total
            transient = min(1.0, max(0.0, energy - previous_energy) * 4.0)
    except Exception:  # noqa: BLE001 - sans numpy, les bandes restent neutres
        bass = mid = high = 0.0
    return LevelFeatures(rms=0.0, energy=energy, bass=bass, mid=mid, high=high, transient=transient)


def analyze(samples: Sequence[float], *, previous_energy: float = 0.0) -> LevelFeatures:
    """Caractéristiques d'un bloc d'échantillons flottants."""
    count = len(samples)
    if count == 0:
        return LevelFeatures()
    square = math.fsum(sample * sample for sample in samples)
    rms = math.sqrt(square / count)
    bands = _bands(samples, rms, previous_energy)
    return LevelFeatures(
        rms=rms,
        energy=rms,
        bass=bands.bass,
        mid=bands.mid,
        high=bands.high,
        transient=bands.transient,
    )


def smooth(
    previous: AudioLevel, features: LevelFeatures, *, now: float | None = None
) -> AudioLevel:
    """Applique les coefficients de lissage historiques au niveau courant."""
    return AudioLevel(
        active=True,
        available=previous.available,
        state=previous.state,
        rms=previous.rms * 0.35 + features.rms * 0.65,
        energy=previous.energy * 0.35 + features.energy * 0.65,
        bass=previous.bass * 0.4 + features.bass * 0.6,
        mid=previous.mid * 0.4 + features.mid * 0.6,
        high=previous.high * 0.4 + features.high * 0.6,
        transient=previous.transient * 0.3 + features.transient * 0.7,
        source=previous.source,
        error=previous.error,
        updated_at=now if now is not None else time.time(),
    )
