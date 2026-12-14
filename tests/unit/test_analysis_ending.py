"""Détection de la queue de fin : dernier temps fort, décroissance, silence."""

from __future__ import annotations

import sys
from dataclasses import replace
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import numpy as np
import soundfile as sf

from server.analysis import analyze_file, detect_ending
from server.config import load_settings
from tests.support.make_fixture import SR, _groove, _normalize


def _write_track(path: Path, kind: str, duration: float = 25.0) -> None:
    """Piste synthétique : groove jusqu'au bout, décroissance ou silence final."""
    mix = _groove(duration, 120.0, 7)
    t = np.arange(mix.size) / SR
    if kind == "decay":
        gate = np.ones_like(t)
        window = t >= 20.0
        gate[window] = np.clip((duration - t[window]) / (duration - 20.0), 0.0, 1.0) ** 2
        mix = mix * gate
    elif kind == "silence":
        mix[t >= 20.0] = 0.0
    sf.write(path, _normalize(mix, 0.9).astype(np.float32), SR, subtype="PCM_16")


def _analysis(tmp_path: Path, kind: str):
    track = tmp_path / f"{kind}.wav"
    _write_track(track, kind)
    settings = replace(load_settings(), sample_rate=22050, curve_rate_hz=10)
    return analyze_file(track, settings, report=lambda message, progress: None)


def test_fin_abrupte_sans_queue(tmp_path: Path) -> None:
    result = _analysis(tmp_path, "abrupt")
    ending = result.ending
    assert ending is not None
    assert ending["kind"] == "abrupt"
    assert "silenceStart" not in ending
    # Aucune longue queue inventée : la décroissance commence à la fin.
    assert ending["musicEnd"] == result.duration
    assert ending["decayStart"] == result.duration
    assert ending["lastBeat"] > result.duration - 1.0
    assert ending["lastOnset"] > result.duration - 1.0
    assert 0.0 < ending["lastPulse"] <= result.duration


def test_queue_avec_decroissance_et_silence(tmp_path: Path) -> None:
    result = _analysis(tmp_path, "decay")
    ending = result.ending
    assert ending is not None
    assert ending["kind"] == "decay"
    assert ending["decayStart"] < 22.0
    assert ending["musicEnd"] <= result.duration
    assert ending["silenceStart"] is not None
    assert ending["lastBeat"] <= ending["musicEnd"]
    assert ending["lastOnset"] <= ending["musicEnd"]


def test_fin_abrupte_suivie_d_un_silence_reste_abrupte(tmp_path: Path) -> None:
    result = _analysis(tmp_path, "silence")
    ending = result.ending
    assert ending is not None
    assert ending["kind"] == "abrupt"
    assert ending["silenceStart"] is not None
    assert 19.0 <= ending["musicEnd"] <= 20.5


def test_analyse_fenetree_sans_queue(tmp_path: Path) -> None:
    track = tmp_path / "fenetre.wav"
    _write_track(track, "decay")
    settings = replace(load_settings(), sample_rate=22050, curve_rate_hz=10)
    partial = analyze_file(track, settings, window=(2.0, 8.0))
    assert partial.ending is None


def test_detect_ending_courbe_synthetique_courte() -> None:
    # Décroissance nette des deux dernières secondes, puis silence.
    points = [[float(index), 0.9] for index in range(0, 8)]
    points += [[8.0 + index * 0.5, 0.9 - index * 0.2] for index in range(1, 5)]
    points += [[10.5 + index * 0.5, 0.05] for index in range(1, 5)]
    ending = detect_ending(points, 12.0, [7.0, 9.0], [7.2], [7.1])
    assert ending["kind"] == "decay"
    assert ending["silenceStart"] == 10.0
    assert ending["decayStart"] <= 9.0
    assert ending["lastBeat"] == 9.0


def test_detect_ending_courbe_degeneree() -> None:
    ending = detect_ending([], 10.0, [], [], [])
    assert ending["kind"] == "abrupt"
    assert ending["musicEnd"] == 10.0
    assert ending["lastBeat"] == 0.0
