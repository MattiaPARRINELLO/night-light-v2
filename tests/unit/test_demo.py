"""Morceau de démonstration : résolution du fichier et endpoint."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from server import main


def test_prend_le_premier_audio_du_dossier(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("NIGHTLIGHT_DEMO", raising=False)
    monkeypatch.setattr(main, "DEMO_DIR", tmp_path)
    (tmp_path / "notes.txt").write_text("pas de la musique", encoding="utf-8")
    (tmp_path / "morceau.mp3").write_bytes(b"audio")
    assert main.demo_track_path() == tmp_path / "morceau.mp3"


def test_dossier_vide_renvoie_none(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("NIGHTLIGHT_DEMO", raising=False)
    monkeypatch.setattr(main, "DEMO_DIR", tmp_path / "absent")
    assert main.demo_track_path() is None


def test_variable_d_environnement_prioritaire(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(main, "DEMO_DIR", tmp_path / "dossier-ignore")
    choisi = tmp_path / "choisi.wav"
    choisi.write_bytes(b"audio")
    monkeypatch.setenv("NIGHTLIGHT_DEMO", str(choisi))
    assert main.demo_track_path() == choisi
