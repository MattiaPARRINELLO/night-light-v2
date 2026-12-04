"""Historique de la bibliothèque : ordre, doublons, borne et persistance."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from server.library_history import LibraryHistory


def _record(history: LibraryHistory, key: str, title: str) -> None:
    history.record(
        key=key,
        path=f"{key}.mp3",
        title=title,
        artist="Artiste",
        album="Album",
        duration_sec=120.0,
        job_id=f"job-{key}",
    )


def test_les_plus_recents_d_abord(tmp_path: Path) -> None:
    history = LibraryHistory(tmp_path / "history.json")
    _record(history, "a", "Premier")
    _record(history, "b", "Deuxième")
    assert [item["title"] for item in history.list()] == ["Deuxième", "Premier"]


def test_meme_morceau_remonte_sans_doublon(tmp_path: Path) -> None:
    history = LibraryHistory(tmp_path / "history.json")
    _record(history, "a", "Premier")
    _record(history, "b", "Deuxième")
    _record(history, "a", "Premier")
    assert [item["key"] for item in history.list()] == ["a", "b"]


def test_historique_borne(tmp_path: Path) -> None:
    history = LibraryHistory(tmp_path / "history.json", max_entries=3)
    for index in range(5):
        _record(history, f"k{index}", f"Titre {index}")
    assert len(history.list(limit=10)) == 3
    assert history.list()[0]["key"] == "k4"


def test_historique_relu_depuis_le_disque(tmp_path: Path) -> None:
    path = tmp_path / "history.json"
    _record(LibraryHistory(path), "a", "Premier")
    assert LibraryHistory(path).list()[0]["title"] == "Premier"


def test_purge_vide_l_historique(tmp_path: Path) -> None:
    history = LibraryHistory(tmp_path / "history.json")
    _record(history, "a", "Premier")
    history.clear()
    assert history.list() == []
