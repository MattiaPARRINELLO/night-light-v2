from pathlib import Path

from server.player import search
from server.retrieve.metadata_cache import MetadataCache


def test_public_track_search_is_cached(tmp_path: Path, monkeypatch) -> None:
    calls = {"count": 0}

    def fake_get(url, timeout=6.0):
        calls["count"] += 1
        return {
            "data": [
                {
                    "id": 42,
                    "title": "Titre",
                    "artist": {"name": "Artiste"},
                    "album": {"title": "Album"},
                    "duration": 200,
                }
            ],
            "total": 1,
        }

    monkeypatch.setattr(search, "_get_json", fake_get)
    search.configure_metadata_cache(MetadataCache(tmp_path / "metadata"))
    try:
        first = search.search_deezer_tracks("Titre Artiste")
        second = search.search_deezer_tracks("  titre   artiste ")
        assert len(first["items"]) == 1
        assert second == first
        assert calls["count"] == 1
    finally:
        search.configure_metadata_cache(None)


def test_cover_lookup_is_cached(tmp_path: Path, monkeypatch) -> None:
    calls = {"count": 0}

    def fake_get(url, timeout=6.0):
        calls["count"] += 1
        return {"album": {"cover_medium": "https://cdn.example/cover.jpg"}}

    monkeypatch.setattr(search, "_get_json", fake_get)
    search.configure_metadata_cache(MetadataCache(tmp_path / "metadata"))
    try:
        first = search.fetch_deezer_cover("42")
        second = search.fetch_deezer_cover("42")
        assert first is not None and first == second
        assert calls["count"] == 1
    finally:
        search.configure_metadata_cache(None)
