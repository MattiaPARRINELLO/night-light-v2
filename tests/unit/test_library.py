"""Bibliothèque locale : parcours du dossier, métadonnées et filtres."""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from server import library


def _make_tree(root: Path) -> None:
    (root / "Artiste - Titre.mp3").write_bytes(b"")
    (root / "morceau.wav").write_bytes(b"")
    (root / "notes.txt").write_text("pas de la musique", encoding="utf-8")
    nested = root / "album"
    nested.mkdir()
    (nested / "Autre - Chanson.flac").write_bytes(b"")
    hidden = root / ".cache"
    hidden.mkdir()
    (hidden / "ignoree.mp3").write_bytes(b"")


def test_scan_reconnait_les_formats_et_ignore_le_reste(tmp_path: Path) -> None:
    _make_tree(tmp_path)
    result = library.scan_folder(tmp_path)
    assert result["total"] == 3
    assert result["count"] == 3
    assert result["truncated"] is False
    titres = sorted(item["title"] for item in result["items"])
    assert titres == ["Chanson", "Titre", "morceau"]


def test_scan_lit_artiste_depuis_le_nom_de_fichier(tmp_path: Path) -> None:
    _make_tree(tmp_path)
    result = library.scan_folder(tmp_path)
    par_titre = {item["title"]: item for item in result["items"]}
    assert par_titre["Titre"]["artist"] == "Artiste"
    assert par_titre["Titre"]["path"] == "Artiste - Titre.mp3"
    assert par_titre["Chanson"]["artist"] == "Autre"
    assert par_titre["Chanson"]["format"] == "flac"


def test_scan_filtre_par_titre_artiste_ou_album(tmp_path: Path) -> None:
    _make_tree(tmp_path)
    par_titre = library.scan_folder(tmp_path, query="titre")
    assert [item["title"] for item in par_titre["items"]] == ["Titre"]
    par_artiste = library.scan_folder(tmp_path, query="autre")
    assert [item["title"] for item in par_artiste["items"]] == ["Chanson"]
    assert library.scan_folder(tmp_path, query="introuvable")["count"] == 0


def test_scan_respecte_la_limite(tmp_path: Path) -> None:
    _make_tree(tmp_path)
    result = library.scan_folder(tmp_path, limit=2)
    assert len(result["items"]) == 2
    assert result["count"] == 3
    assert result["truncated"] is True


def test_compter_sans_lire_les_metadonnees(tmp_path: Path) -> None:
    _make_tree(tmp_path)
    count, truncated = library.count_tracks(tmp_path)
    assert count == 3
    assert truncated is False


def test_statut_d_un_dossier_valide(tmp_path: Path) -> None:
    _make_tree(tmp_path)
    status = library.status_for(str(tmp_path))
    assert status["configured"] is True
    assert status["ok"] is True
    assert status["count"] == 3
    assert status["truncated"] is False


def test_statut_d_un_dossier_absent(tmp_path: Path) -> None:
    status = library.status_for(str(tmp_path / "absent"))
    assert status["configured"] is True
    assert status["ok"] is False
    assert status["exists"] is False
    assert status["count"] == 0


def test_statut_sans_dossier_configure(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(library, "default_music_dir", lambda: tmp_path / "Music")
    status = library.status_for("")
    assert status["configured"] is False
    assert status["ok"] is False
    assert status["defaultPath"].endswith("Music")


def test_resolve_music_dir() -> None:
    assert library.resolve_music_dir("") is None
    assert library.resolve_music_dir("/dossier/qui/n/existe/pas") is None


def test_resolve_library_path_reste_sous_la_racine(tmp_path: Path) -> None:
    morceau = tmp_path / "album" / "titre.mp3"
    morceau.parent.mkdir()
    morceau.write_bytes(b"")
    assert library.resolve_library_path(tmp_path, "album/titre.mp3") == morceau.resolve()
    assert library.resolve_library_path(tmp_path, "../secret.mp3") is None
    assert library.resolve_library_path(tmp_path, "/etc/passwd") is None
    assert library.resolve_library_path(tmp_path, "") is None


def test_garde_les_tags_quand_le_titre_manque(tmp_path: Path, monkeypatch) -> None:
    """Un artiste ou une durée lus par ffprobe ne doivent pas être perdus."""
    path = tmp_path / "track01.wav"
    path.write_bytes(b"")

    class Completed:
        returncode = 0
        stdout = json.dumps(
            {"format": {"duration": "42.5", "tags": {"artist": "Alice", "album": "Live"}}}
        )

    monkeypatch.setattr(library.subprocess, "run", lambda *args, **kwargs: Completed())
    title, artist, album, duration = library._probe_metadata(path)
    assert title == "track01"
    assert artist == "Alice"
    assert album == "Live"
    assert duration == 42.5


def test_parcours_borne_les_entrees_visitees(tmp_path: Path) -> None:
    """Le plafond compte les entrées visitées, pas seulement les audios trouvés."""
    for index in range(6):
        (tmp_path / f"{index}.mp3").write_bytes(b"")
    # Le dossier racine compte pour une visite, puis trois fichiers.
    files, truncated = library.iter_audio_files(tmp_path, max_visited=4)
    assert len(files) == 3
    assert truncated is True


def test_parcours_borne_les_dossiers_vides(tmp_path: Path) -> None:
    """Un arbre de dossiers sans fichier ne contourne pas le plafond."""
    current = tmp_path
    for index in range(6):
        current = current / f"d{index}"
        current.mkdir()
    files, truncated = library.iter_audio_files(tmp_path, max_visited=3)
    assert files == []
    assert truncated is True


def test_cache_metadonnees_borne(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(library, "_PROBE_CACHE_MAX", 3)
    monkeypatch.setattr(library, "_probe_metadata", lambda path: ("t", "a", "b", 0.0))
    library._PROBE_CACHE.clear()
    for index in range(6):
        path = tmp_path / f"{index}.mp3"
        path.write_bytes(b"")
        library._cached_probe(path)
    assert len(library._PROBE_CACHE) <= 3


def test_cle_analyse_distingue_les_racines(tmp_path: Path) -> None:
    """Deux dossiers de musique ne partagent pas la même clé d'analyse."""
    gauche = library.analysis_key_for(tmp_path / "gauche", "album/titre.mp3", mtime_ns=1, size=2)
    droite = library.analysis_key_for(tmp_path / "droite", "album/titre.mp3", mtime_ns=1, size=2)
    assert gauche != droite


def test_scan_applique_les_corrections(tmp_path: Path) -> None:
    """Une correction manuelle remplace les tags et sert aussi à la recherche."""
    _make_tree(tmp_path)
    overrides = {
        "Artiste - Titre.mp3": {
            "title": "Vrai titre",
            "artist": "Vraie artiste",
            "album": "Vrai album",
        }
    }
    result = library.scan_folder(tmp_path, overrides=overrides)
    par_titre = {item["title"]: item for item in result["items"]}
    assert par_titre["Vrai titre"]["artist"] == "Vraie artiste"
    assert par_titre["Vrai titre"]["album"] == "Vrai album"
    trouve = library.scan_folder(tmp_path, query="vrai album", overrides=overrides)
    assert [item["title"] for item in trouve["items"]] == ["Vrai titre"]


def test_progression_du_scan_visible_pendant_le_parcours(tmp_path: Path, monkeypatch) -> None:
    """L'interface peut lire l'avancement pendant que le scan lit les tags."""
    for index in range(4):
        (tmp_path / f"{index}.mp3").write_bytes(b"")
    snapshots = []
    real_make = library._make_track

    def capture(root: Path, path: Path, *, use_cache: bool = True):
        snapshots.append(library.scan_progress())
        return real_make(root, path, use_cache=False)

    monkeypatch.setattr(library, "_make_track", capture)
    result = library.scan_folder(tmp_path)
    assert result["count"] == 4
    assert any(snapshot["running"] for snapshot in snapshots)
    assert any(snapshot["total"] == 4 for snapshot in snapshots)
    final = library.scan_progress()
    assert final["running"] is False
    assert final["scanned"] == 4
    assert final["total"] == 4
