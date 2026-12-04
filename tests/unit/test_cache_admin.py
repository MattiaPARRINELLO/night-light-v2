"""Inventaire et purge du cache disque par catégorie."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from server import cache_admin


def _peuple(cache_dir: Path) -> None:
    cache_admin.ensure_cache_owned(cache_dir)
    entry = cache_dir / "cle-audio"
    entry.mkdir()
    (entry / "metadata.json").write_text("{}", encoding="utf-8")
    (entry / "audio.mp3").write_bytes(b"x" * 10)
    analysis = cache_dir / "analysis"
    analysis.mkdir()
    (analysis / "morceau.json").write_text("{}", encoding="utf-8")
    local = cache_dir / "local-uploads"
    local.mkdir()
    (local / "index.json").write_text("{}", encoding="utf-8")
    lyrics = cache_dir / "lyrics"
    lyrics.mkdir()
    (lyrics / "paroles.json").write_text("{}", encoding="utf-8")


def test_inventaire_par_categorie(tmp_path: Path) -> None:
    _peuple(tmp_path)
    report = cache_admin.cache_report(tmp_path)
    par_id = {category["id"]: category for category in report["categories"]}
    assert par_id["audio"]["entries"] == 1
    assert par_id["audio"]["bytes"] >= 10
    assert par_id["analysis"]["bytes"] > 0
    assert par_id["local"]["entries"] == 1
    assert report["totalBytes"] == sum(item["bytes"] for item in report["categories"])


def test_purge_audio_ne_touche_pas_les_analyses(tmp_path: Path) -> None:
    _peuple(tmp_path)
    report = cache_admin.purge_cache(tmp_path, "audio")
    par_id = {category["id"]: category for category in report["categories"]}
    assert not (tmp_path / "cle-audio").exists()
    assert (tmp_path / "analysis" / "morceau.json").is_file()
    assert par_id["audio"]["entries"] == 0
    assert par_id["analysis"]["bytes"] > 0


def test_purge_tout_vide_les_categories(tmp_path: Path) -> None:
    _peuple(tmp_path)
    cache_admin.purge_cache(tmp_path, "all")
    assert not (tmp_path / "cle-audio").exists()
    assert list((tmp_path / "analysis").iterdir()) == []
    assert list((tmp_path / "lyrics").iterdir()) == []


def test_purge_une_seule_categorie_lyrics_align(tmp_path: Path) -> None:
    _peuple(tmp_path)
    align = tmp_path / "lyrics-align"
    align.mkdir()
    (align / "morceau.json").write_text("{}", encoding="utf-8")
    cache_admin.purge_cache(tmp_path, "lyrics-align")
    assert list(align.iterdir()) == []
    assert (tmp_path / "analysis" / "morceau.json").is_file()


def test_categorie_inconnue_refusee(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        cache_admin.purge_cache(tmp_path, "magique")


def test_purge_propage_une_erreur_de_suppression(tmp_path: Path, monkeypatch) -> None:
    _peuple(tmp_path)

    def refuse(path, *args, **kwargs):
        raise PermissionError("fichier protégé")

    monkeypatch.setattr(cache_admin.shutil, "rmtree", refuse)
    with pytest.raises(PermissionError):
        cache_admin.purge_cache(tmp_path, "analysis")


def test_enumeration_impossible_remonte(tmp_path: Path, monkeypatch) -> None:
    def refuse(self):
        raise PermissionError("dossier illisible")

    monkeypatch.setattr(Path, "iterdir", refuse)
    with pytest.raises(PermissionError):
        cache_admin.cache_report(tmp_path)


def test_dossier_partage_non_adopte(tmp_path: Path) -> None:
    (tmp_path / "analysis").mkdir()
    (tmp_path / "photos").mkdir()
    assert cache_admin.ensure_cache_owned(tmp_path) is False
    assert cache_admin.cache_is_owned(tmp_path) is False
    with pytest.raises(ValueError):
        cache_admin.purge_cache(tmp_path, "all")


def test_dossier_vide_adopte(tmp_path: Path) -> None:
    assert cache_admin.ensure_cache_owned(tmp_path) is True
    assert cache_admin.cache_is_owned(tmp_path) is True


def test_dossier_avec_alignement_de_paroles_adopte(tmp_path: Path) -> None:
    """Un cache existant contient `lyrics-align` : il reste reconnu."""
    (tmp_path / "lyrics-align").mkdir()
    assert cache_admin.ensure_cache_owned(tmp_path) is True
