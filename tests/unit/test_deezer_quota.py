"""Pause des appels publics Deezer quand le quota est atteint."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from server.player import search


def test_quota_deezer_coupe_les_appels_suivants(monkeypatch) -> None:
    monkeypatch.setattr(search, "_quota_until", 0.0)
    calls: list[str] = []

    def fake_fetch(url: str, timeout: float = 6.0) -> dict[str, object]:
        calls.append(url)
        return {"error": {"code": 4, "message": "Quota limit exceeded"}}

    monkeypatch.setattr(search, "_fetch_json", fake_fetch)
    first = search._get_json("https://api.deezer.com/track/1")
    assert isinstance(first.get("error"), dict)
    second = search._get_json("https://api.deezer.com/track/2")
    assert second == {}
    assert calls == ["https://api.deezer.com/track/1"]


def test_autre_erreur_deezer_ne_coupe_pas_les_appels(monkeypatch) -> None:
    monkeypatch.setattr(search, "_quota_until", 0.0)
    calls: list[str] = []

    def fake_fetch(url: str, timeout: float = 6.0) -> dict[str, object]:
        calls.append(url)
        return {"error": {"code": 2, "message": "Invalid query"}}

    monkeypatch.setattr(search, "_fetch_json", fake_fetch)
    search._get_json("https://api.deezer.com/track/1")
    search._get_json("https://api.deezer.com/track/2")
    assert len(calls) == 2
