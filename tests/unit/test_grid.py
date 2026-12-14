"""Grille de mesures et de phrases : downbeat, confiance, repli.

Les signaux synthétiques rendent la phase de mesure connue : une pulsation sur
``accent_every`` est accentuée, le reste est faible. On vérifie que la phase
retrouvée est la bonne, que les phrases de 4/8/16 mesures s'alignent sur les
débuts de section, et qu'un tempo instable ou une accentuation ambiguë fait
chuter la confiance sous le seuil de repli du spectacle.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import numpy as np
import soundfile as sf

from server.analysis import analyze_file, estimate_grid
from server.config import load_settings

SR = 22050
HOP = 512


def _pulse_grid(
    *,
    accent_phase: int | None,
    meter: int = 4,
    tempo: float = 120.0,
    count: int = 64,
) -> tuple[np.ndarray, np.ndarray]:
    period = 60.0 / tempo
    beats = np.array([index * period for index in range(count)], dtype=float)
    envelope = np.zeros(int((count * period + 2.0) * SR / HOP))
    for index, time in enumerate(beats):
        frame = int(round(time * SR / HOP))
        if frame >= envelope.size:
            break
        if accent_phase is None:
            envelope[frame] = 0.5
        else:
            envelope[frame] = 1.0 if index % meter == accent_phase else 0.2
    return envelope, beats


def _accented_wav(path: Path, duration: float = 20.0, bpm: float = 120.0) -> None:
    """Kick toutes les pulsations, plus fort sur le premier temps de la mesure."""
    t = np.arange(int(SR * duration)) / SR
    beat = 60.0 / bpm
    y = np.zeros_like(t)
    for index in range(int(duration / beat)):
        start = index * beat
        amplitude = 1.0 if index % 4 == 0 else 0.35
        length = int(0.12 * SR)
        first = int(start * SR)
        end = min(len(y), first + length)
        if first >= len(y):
            break
        local = np.arange(end - first) / SR
        y[first:end] += np.sin(2 * np.pi * 70 * local) * np.exp(-local * 25) * amplitude
    y = y / max(float(np.max(np.abs(y))), 1e-9) * 0.9
    sf.write(path, y.astype(np.float32), SR, subtype="PCM_16")


def test_phase_de_mesure_retrouvee_pour_chaque_temps() -> None:
    for phase in range(4):
        envelope, beats = _pulse_grid(accent_phase=phase)
        grid = estimate_grid(envelope, beats, 120.0, 4, SR, duration=float(beats[-1]))
        assert grid["downbeatIndex"] == phase
        assert abs(grid["downbeat"] - beats[phase]) < 1e-3
        assert grid["confidence"] >= 0.55
        assert grid["stable"] is True


def test_metrique_ternaire_respectee() -> None:
    envelope, beats = _pulse_grid(accent_phase=1, meter=3, tempo=96.0)
    grid = estimate_grid(envelope, beats, 96.0, 3, SR, duration=float(beats[-1]))
    assert grid["meter"] == 3
    assert grid["downbeatIndex"] == 1
    assert abs(grid["barPeriod"] - 3 * 60.0 / 96.0) < 0.05


def test_phrases_4_8_16_alignees_sur_les_mesures() -> None:
    envelope, beats = _pulse_grid(accent_phase=0)
    grid = estimate_grid(envelope, beats, 120.0, 4, SR, duration=float(beats[-1]))
    bars = grid["bars"]
    assert len(bars) >= 16
    assert grid["phrases"]["4"] == bars[::4]
    assert grid["phrases"]["8"] == bars[::8]
    assert grid["phrases"]["16"] == bars[::16]
    for level in ("4", "8", "16"):
        assert 0.0 <= grid["phraseConfidence"][level] <= 1.0


def test_debuts_de_section_ancrent_la_phase() -> None:
    # Accentuation volontairement contraire : les débuts de section à 8 s et
    # 16 s tombent sur la phase 2 et doivent peser sur le choix.
    envelope, beats = _pulse_grid(accent_phase=2)
    grid = estimate_grid(
        envelope,
        beats,
        120.0,
        4,
        SR,
        duration=float(beats[-1]),
        sections=[{"start": 8.0}, {"start": 16.0}],
    )
    assert grid["downbeatIndex"] == 2
    assert grid["phraseConfidence"]["4"] >= grid["phraseConfidence"]["16"]


def test_accentuation_ambigue_reste_sous_le_seuil() -> None:
    envelope, beats = _pulse_grid(accent_phase=None)
    grid = estimate_grid(envelope, beats, 120.0, 4, SR, duration=float(beats[-1]))
    assert grid["confidence"] < 0.55


def test_tempo_instable_retombe_proprement() -> None:
    rng = np.random.default_rng(3)
    beats = np.cumsum(rng.uniform(0.2, 0.8, 64))
    envelope = np.zeros(int((beats[-1] + 2.0) * SR / HOP))
    for index, time in enumerate(beats):
        frame = int(round(time * SR / HOP))
        if frame < envelope.size:
            envelope[frame] = 1.0 if index % 4 == 0 else 0.2
    grid = estimate_grid(envelope, beats, 120.0, 4, SR, duration=float(beats[-1]))
    assert grid["stable"] is False
    assert grid["confidence"] < 0.55


def test_analyse_d_une_piste_accentuee_produit_la_grille(tmp_path: Path) -> None:
    track = tmp_path / "accentuee.wav"
    _accented_wav(track)
    result = analyze_file(track, load_settings(), report=lambda message, progress: None)
    assert result.grid is not None
    grid = result.grid
    assert grid["stable"] is True
    assert grid["confidence"] >= 0.55
    assert grid["downbeatIndex"] == 0
    assert grid["downbeat"] <= 0.3
    assert grid["bars"] == sorted(grid["bars"])
    assert len(grid["phrases"]["4"]) >= 2


def test_analyse_fenetree_sans_grille(tmp_path: Path) -> None:
    track = tmp_path / "extrait.wav"
    _accented_wav(track, duration=12.0)
    result = analyze_file(
        track, load_settings(), report=lambda message, progress: None, window=(0.0, 10.0)
    )
    assert result.coverage is not None
    assert result.grid is None
