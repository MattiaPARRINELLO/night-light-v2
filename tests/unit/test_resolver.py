import threading
from pathlib import Path

from server.retrieve.cache import AudioCache
from server.retrieve.models import Candidate, TrackQuery
from server.retrieve.resolver import RetrievalError, resolve_track


def test_ambiguous_match_is_reported(tmp_path: Path) -> None:
    fixture = tmp_path / "truth.wav"
    fixture.write_bytes(b"placeholder")

    class FakeProvider:
        name = "fake"

        def search(self, query):
            return [
                Candidate(
                    provider="fake",
                    source_id="a",
                    title="Canon in D major",
                    artist="Kevin",
                    duration_sec=355.0,
                    url="https://x/a",
                ),
                Candidate(
                    provider="fake",
                    source_id="b",
                    title="Canon in D minor",
                    artist="Kevin",
                    duration_sec=355.0,
                    url="https://x/b",
                ),
            ]

        def download(self, candidate, destination):
            raise AssertionError("should not download on ambiguity")

    cache = AudioCache(tmp_path / "cache")
    query = TrackQuery(title="Canon", artist="Kevin", duration_sec=355.0)
    try:
        resolve_track(query, FakeProvider(), cache)
    except RetrievalError as error:
        assert error.code == "ambiguous_match"
    else:
        raise AssertionError("expected ambiguous_match")


def test_cached_track_found_through_an_artist_variant(tmp_path: Path) -> None:
    cache = AudioCache(tmp_path / "cache")
    source = tmp_path / "audio.wav"
    source.write_bytes(b"payload")
    cache.put_for_query(TrackQuery(title="Mwaka Moon", artist="Kalash", duration_sec=238.0), source)

    class FakeProvider:
        name = "fake"

        def search(self, query):
            raise AssertionError("ne doit pas interroger Deezer")

        def download(self, candidate, destination):
            raise AssertionError("ne doit pas télécharger")

    result = resolve_track(
        TrackQuery(title="Mwaka Moon", artist="Kalash, Damso", duration_sec=238.0),
        FakeProvider(),
        cache,
    )
    assert result.from_cache is True
    assert result.cache_entry_path.is_file()


def test_concurrent_same_track_downloads_once(tmp_path: Path) -> None:
    fixture = tmp_path / "truth.wav"
    fixture.write_bytes(b"payload")
    content = fixture.read_bytes()
    downloads = {"count": 0}
    lock = threading.Lock()

    class FakeProvider:
        name = "fake"

        def search(self, query):
            return [
                Candidate(
                    provider="fake",
                    source_id="one",
                    title=query.title,
                    artist=query.artist,
                    duration_sec=query.duration_sec,
                    url="https://x/a",
                    container="wav",
                )
            ]

        def download(self, candidate, destination):
            with lock:
                downloads["count"] += 1
            destination.mkdir(parents=True, exist_ok=True)
            path = destination / "audio.wav"
            path.write_bytes(content)
            return path

    cache = AudioCache(tmp_path / "cache")
    query = TrackQuery(title="Song", artist="Artist", duration_sec=4.0)
    errors = []

    def worker():
        try:
            resolve_track(query, FakeProvider(), cache)
        except Exception as error:  # noqa: BLE001
            errors.append(error)

    threads = [threading.Thread(target=worker) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert not errors
    assert downloads["count"] == 1


def test_search_result_is_reused_from_metadata_cache(tmp_path: Path) -> None:
    from server.retrieve.metadata_cache import MetadataCache

    metadata_cache = MetadataCache(tmp_path / "metadata")
    searches = {"count": 0}
    fixture = tmp_path / "audio.wav"
    fixture.write_bytes(b"payload")

    class FakeProvider:
        name = "fake"

        def search(self, query):
            searches["count"] += 1
            return [
                Candidate(
                    provider="fake",
                    source_id="one",
                    title=query.title,
                    artist=query.artist,
                    duration_sec=query.duration_sec,
                    url="https://x/a",
                    container="wav",
                )
            ]

        def download(self, candidate, destination):
            destination.mkdir(parents=True, exist_ok=True)
            path = destination / "audio.wav"
            path.write_bytes(fixture.read_bytes())
            return path

    query = TrackQuery(title="Song", artist="Artist", duration_sec=4.0)
    resolve_track(
        query,
        FakeProvider(),
        AudioCache(tmp_path / "first"),
        metadata_cache=metadata_cache,
    )
    second = resolve_track(
        query,
        FakeProvider(),
        AudioCache(tmp_path / "second"),
        metadata_cache=metadata_cache,
    )
    assert second.cache_entry_path.is_file()
    assert searches["count"] == 1


def test_empty_search_is_negative_cached(tmp_path: Path) -> None:
    from server.retrieve.metadata_cache import MetadataCache

    metadata_cache = MetadataCache(tmp_path / "metadata")
    searches = {"count": 0}

    class FakeProvider:
        name = "fake"

        def search(self, query):
            searches["count"] += 1
            return []

        def download(self, candidate, destination):
            raise AssertionError("aucun candidat à télécharger")

    query = TrackQuery(title="Inconnu", artist="Personne", duration_sec=100.0)
    for _ in range(2):
        try:
            resolve_track(
                query,
                FakeProvider(),
                AudioCache(tmp_path / "cache"),
                metadata_cache=metadata_cache,
            )
        except RetrievalError as error:
            assert error.code == "no_match"
        else:
            raise AssertionError("no_match attendu")
    assert searches["count"] == 1
