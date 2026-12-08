"""Corrections de métadonnées : persistance, portée par racine et bornes."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from server.library_overrides import LibraryOverrides


def test_correction_relue_depuis_le_disque(tmp_path: Path) -> None:
    path = tmp_path / "overrides.json"
    root = tmp_path / "musique"
    LibraryOverrides(path).set(root, "album/titre.mp3", title="Titre", artist="Alice", album="Live")

    correction = LibraryOverrides(path).get(root, "album/titre.mp3")
    assert correction == {"title": "Titre", "artist": "Alice", "album": "Live"}


def test_correction_ne_traverse_pas_les_racines(tmp_path: Path) -> None:
    path = tmp_path / "overrides.json"
    gauche = tmp_path / "gauche"
    droite = tmp_path / "droite"
    overrides = LibraryOverrides(path)
    overrides.set(gauche, "titre.mp3", title="Corrigé")

    assert overrides.get(droite, "titre.mp3") is None
    assert overrides.for_root(droite) == {}


def test_remplacer_une_correction_ne_cree_pas_de_doublon(tmp_path: Path) -> None:
    overrides = LibraryOverrides(tmp_path / "overrides.json")
    root = tmp_path / "musique"
    overrides.set(root, "titre.mp3", title="Premier", artist="A")
    overrides.set(root, "titre.mp3", title="Second", artist="B")

    assert overrides.for_root(root) == {
        "titre.mp3": {"title": "Second", "artist": "B", "album": ""}
    }


def test_titre_vide_retire_la_correction(tmp_path: Path) -> None:
    overrides = LibraryOverrides(tmp_path / "overrides.json")
    root = tmp_path / "musique"
    overrides.set(root, "titre.mp3", title="Corrigé", artist="Alice")
    overrides.set(root, "titre.mp3", title="   ")

    assert overrides.get(root, "titre.mp3") is None


def test_corrections_bornees(tmp_path: Path) -> None:
    overrides = LibraryOverrides(tmp_path / "overrides.json", max_entries=2)
    root = tmp_path / "musique"
    for index in range(4):
        overrides.set(root, f"titre-{index}.mp3", title=f"Titre {index}")

    assert set(overrides.for_root(root)) == {"titre-2.mp3", "titre-3.mp3"}


def test_fichier_illisible_ignore(tmp_path: Path) -> None:
    path = tmp_path / "overrides.json"
    path.write_text("pas du json", encoding="utf-8")
    assert LibraryOverrides(path).for_root(tmp_path / "musique") == {}
