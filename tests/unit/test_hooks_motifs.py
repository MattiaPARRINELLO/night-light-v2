"""Tests du prototype isolé de motifs courts (tools/hooks_motifs.py)."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools"))

import hooks_motifs  # noqa: E402


def _window(
    index: int,
    start: float,
    chroma: np.ndarray,
    timbre: np.ndarray,
    energy: np.ndarray,
) -> hooks_motifs.Window:
    return hooks_motifs.Window(
        index=index,
        start=start,
        end=start + 8.0,
        chroma=chroma,
        timbre=timbre,
        energy=energy,
    )


def _pattern(seed: int, beats: int = 16) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    rng = np.random.default_rng(seed)
    chroma = rng.random((12, beats))
    timbre = rng.random((13, beats))
    energy = rng.random(beats) * 0.5 + 0.5
    return chroma, timbre, energy


def test_fenetre_identique_plus_similaire_qu_un_motif_different() -> None:
    chroma_a, timbre_a, energy_a = _pattern(1)
    chroma_b, timbre_b, energy_b = _pattern(2)
    left = _window(0, 0.0, chroma_a, timbre_a, energy_a)
    same = _window(1, 20.0, chroma_a, timbre_a, energy_a)
    other = _window(2, 40.0, chroma_b, timbre_b, energy_b)
    assert hooks_motifs.window_similarity(left, same) > 0.95
    assert (
        hooks_motifs.window_similarity(left, same)
        > hooks_motifs.window_similarity(left, other) + 0.2
    )


def test_similarite_insensible_a_un_decalage_d_un_temps() -> None:
    chroma, timbre, energy = _pattern(3)
    shifted_chroma = np.roll(chroma, 1, axis=1)
    shifted_timbre = np.roll(timbre, 1, axis=1)
    shifted_energy = np.roll(energy, 1)
    left = _window(0, 0.0, chroma, timbre, energy)
    shifted = _window(1, 20.0, shifted_chroma, shifted_timbre, shifted_energy)
    assert hooks_motifs.window_similarity(left, shifted) > 0.95


def test_les_fenetres_qui_se_recouvrent_ne_forment_pas_un_motif() -> None:
    chroma, timbre, energy = _pattern(4)
    windows = [
        _window(0, 0.0, chroma, timbre, energy),
        _window(1, 2.0, chroma, timbre, energy),
    ]
    similarity = hooks_motifs.build_similarity_matrix(windows)
    labels = hooks_motifs._assign_motifs(windows, similarity, threshold=0.8)
    assert labels == [None, None]


def test_motif_repete_est_groupe_et_deterministe() -> None:
    chroma_a, timbre_a, energy_a = _pattern(5)
    chroma_b, timbre_b, energy_b = _pattern(6)
    windows = [
        _window(0, 0.0, chroma_a, timbre_a, energy_a),
        _window(1, 20.0, chroma_a, timbre_a, energy_a),
        _window(2, 40.0, chroma_b, timbre_b, energy_b),
    ]
    first = hooks_motifs.build_similarity_matrix(windows)
    second = hooks_motifs.build_similarity_matrix(windows)
    assert np.array_equal(first, second)
    labels = hooks_motifs._assign_motifs(windows, first, threshold=0.8)
    assert labels[0] == labels[1] is not None
    assert labels[2] is None


def test_analyse_signal_court_renvoie_des_valeurs_finies() -> None:
    sample_rate = hooks_motifs.SAMPLE_RATE
    duration = 20.0
    times = np.arange(int(sample_rate * duration)) / sample_rate
    beat = 0.5
    pulse = np.exp(-np.mod(times, beat) / 0.08)
    signal = (
        (np.sin(2 * np.pi * 220 * times) + 0.5 * np.sin(2 * np.pi * 330 * times)) * pulse
    ).astype(np.float32)
    analysis = hooks_motifs.analyze_signal(signal, sample_rate=sample_rate)
    assert analysis.windows
    assert np.all(np.isfinite(analysis.similarity))
    assert np.all(np.diag(analysis.similarity) == 0.0)
    assert all(0.0 <= endpoint.top_similarity <= 1.0 for endpoint in analysis.endpoints)
    payload = hooks_motifs.summary_payload(analysis)
    assert payload["windows"] == len(analysis.windows)
    assert payload["tempo"] > 0
