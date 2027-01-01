import threading
import time
from pathlib import Path

from server.retrieve.metadata_cache import (
    MetadataCache,
    candidates_from_payload,
    candidates_to_payload,
    search_cache_key,
)
from server.retrieve.models import Candidate, TrackQuery


def test_entry_survives_new_instance(tmp_path: Path) -> None:
    cache = MetadataCache(tmp_path / "metadata")
    cache.put("search", "one more time", [{"id": "1"}], ttl_sec=60)

    reopened = MetadataCache(tmp_path / "metadata")
    assert reopened.get("search", "one more time") == [{"id": "1"}]


def test_expired_entry_is_not_served(tmp_path: Path) -> None:
    cache = MetadataCache(tmp_path / "metadata")
    cache.put("search", "key", {"value": 1}, ttl_sec=0.05)
    time.sleep(0.08)

    assert cache.get("search", "key") is None
    assert cache.stats()["expired"] == 1


def test_producer_runs_once_across_threads(tmp_path: Path) -> None:
    cache = MetadataCache(tmp_path / "metadata")
    calls = {"count": 0}
    lock = threading.Lock()

    def producer():
        with lock:
            calls["count"] += 1
        time.sleep(0.05)
        return ["candidate"]

    results = []

    def worker():
        results.append(cache.get_or_compute("search", "same", producer, ttl_sec=60))

    threads = [threading.Thread(target=worker) for _ in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert calls["count"] == 1
    assert results == [["candidate"]] * 6


def test_negative_result_uses_short_ttl(tmp_path: Path) -> None:
    cache = MetadataCache(tmp_path / "metadata")
    calls = {"count": 0}

    def producer():
        calls["count"] += 1
        return []

    first = cache.get_or_compute(
        "search",
        "unknown",
        producer,
        ttl_sec=3600,
        negative_ttl_sec=0.05,
        is_negative=lambda value: len(value) == 0,
    )
    assert first == []
    assert cache.get("search", "unknown") == []
    time.sleep(0.08)
    second = cache.get_or_compute(
        "search",
        "unknown",
        producer,
        ttl_sec=3600,
        negative_ttl_sec=0.05,
        is_negative=lambda value: len(value) == 0,
    )
    assert second == []
    assert calls["count"] == 2


def test_candidates_roundtrip(tmp_path: Path) -> None:
    candidate = Candidate(
        provider="deezer",
        source_id="42",
        title="Titre",
        artist="Artiste",
        duration_sec=210.5,
        url="https://www.deezer.com/track/42",
        container="mp3",
        codec="mp3",
        bitrate=128,
        metadata={"desc": "Titre by Artiste"},
    )
    payload = candidates_to_payload([candidate])
    restored = candidates_from_payload(payload)
    assert len(restored) == 1
    assert restored[0].source_id == "42"
    assert restored[0].duration_sec == 210.5
    assert restored[0].metadata == {"desc": "Titre by Artiste"}


def test_search_key_ignores_duration(tmp_path: Path) -> None:
    first = TrackQuery(title="Mwaka Moon", artist="Kalash, Damso", duration_sec=238.0)
    second = TrackQuery(title="mwaka moon", artist="Kalash - Damso", duration_sec=0)
    assert search_cache_key("deezer", first) == search_cache_key("deezer", second)


def test_invalid_namespace_rejected(tmp_path: Path) -> None:
    cache = MetadataCache(tmp_path / "metadata")
    try:
        cache.put("../evil", "key", 1, ttl_sec=60)
    except ValueError:
        return
    raise AssertionError("namespace invalide accepté")
