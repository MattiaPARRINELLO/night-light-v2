"""Calcul partagé du niveau audio : RMS, bandes, transitoire et lissage."""

from __future__ import annotations

import math
import struct
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from server.system.capture import levels
from server.system.capture.base import AudioLevel


def sine(
    frequency: float, *, seconds: float = 0.064, rate: int = levels.SAMPLE_RATE
) -> list[float]:
    count = int(rate * seconds)
    return [0.5 * math.sin(2 * math.pi * frequency * index / rate) for index in range(count)]


def pcm16le(samples: list[float]) -> bytes:
    return struct.pack(f"<{len(samples)}h", *(int(max(-1.0, min(1.0, s)) * 32767) for s in samples))


def test_pcm16le_reste_dans_l_intervalle_flottant() -> None:
    samples = levels.pcm16le_to_samples(pcm16le([0.0, 0.5, -0.5, 1.0]))
    assert samples == pytest.approx([0.0, 0.5, -0.5, 1.0], abs=1e-4)
    assert levels.pcm16le_to_samples(b"") == []


def test_le_silence_n_a_aucune_energie() -> None:
    features = levels.analyze([0.0] * 512)
    assert features.rms == 0.0
    assert features.energy == 0.0
    assert features.transient == 0.0


def test_un_bloc_vide_reste_neutre() -> None:
    assert levels.analyze([]) == levels.LevelFeatures()


def test_les_graves_dominent_une_sinusoide_basse() -> None:
    features = levels.analyze(sine(80.0))
    assert features.rms == pytest.approx(0.5 / math.sqrt(2), rel=0.05)
    assert features.bass > features.mid
    assert features.bass > features.high


def test_les_aigus_dominent_une_sinusoide_haute() -> None:
    features = levels.analyze(sine(6000.0))
    assert features.high > features.bass
    assert features.high > features.mid


def test_les_bandes_sont_normalisees() -> None:
    features = levels.analyze(sine(1000.0))
    assert features.bass + features.mid + features.high == pytest.approx(1.0)


def test_le_transitoire_mesure_la_montee_d_energie() -> None:
    features = levels.analyze(sine(440.0), previous_energy=0.0)
    assert features.transient > 0.0
    assert features.transient <= 1.0
    calme = levels.analyze(sine(440.0), previous_energy=1.0)
    assert calme.transient == 0.0


def test_le_lissage_applique_les_memes_coefficients() -> None:
    previous = AudioLevel(rms=0.1, energy=0.1, bass=0.2, mid=0.3, high=0.5, transient=0.4)
    features = levels.LevelFeatures(rms=0.9, energy=0.9, bass=0.8, mid=0.2, high=0.0, transient=1.0)
    smoothed = levels.smooth(previous, features, now=123.0)
    assert smoothed.rms == pytest.approx(0.1 * 0.35 + 0.9 * 0.65)
    assert smoothed.energy == pytest.approx(0.1 * 0.35 + 0.9 * 0.65)
    assert smoothed.bass == pytest.approx(0.2 * 0.4 + 0.8 * 0.6)
    assert smoothed.mid == pytest.approx(0.3 * 0.4 + 0.2 * 0.6)
    assert smoothed.high == pytest.approx(0.5 * 0.4 + 0.0 * 0.6)
    assert smoothed.transient == pytest.approx(0.4 * 0.3 + 1.0 * 0.7)
    assert smoothed.active is True
    assert smoothed.updated_at == 123.0
