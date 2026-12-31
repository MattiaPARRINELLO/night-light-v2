"""Pause de la radio Deezer quand le quota public est atteint."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from server.player import radio, search


def test_quota_deezer_met_la_radio_en_pause(monkeypatch) -> None:
    monkeypatch.setattr(radio, "_quota_until", 0.0)
    calls: list[str] = []

    def fake_get(url: str, timeout: float = 6.0) -> dict[str, object]:
        calls.append(url)
        return {"error": {"code": 4, "message": "Quota limit exceeded"}}

    monkeypatch.setattr(radio, "_get_json", fake_get)
    assert radio._safe_get("https://api.deezer.com/track/1") == {}
    assert radio._safe_get("https://api.deezer.com/track/2") == {}
    assert calls == ["https://api.deezer.com/track/1"]
    assert radio.radio_tracks("Titre", "Artiste", "1") == []


def test_quota_deezer_ne_bloque_pas_la_recherche_utilisateur(monkeypatch) -> None:
    monkeypatch.setattr(radio, "_quota_until", 10**12)
    calls: list[str] = []

    def fake_get(url: str, timeout: float = 6.0) -> dict[str, object]:
        calls.append(url)
        return {"data": [{"id": 1, "title": "Titre", "artist": {"name": "Artiste"}}]}

    monkeypatch.setattr(search, "_get_json", fake_get)
    result = search.search_deezer_tracks("test")
    assert len(result["items"]) == 1
    assert calls


def test_autre_erreur_radio_ne_coupe_pas_les_appels(monkeypatch) -> None:
    monkeypatch.setattr(radio, "_quota_until", 0.0)
    calls: list[str] = []

    def fake_get(url: str, timeout: float = 6.0) -> dict[str, object]:
        calls.append(url)
        return {"error": {"code": 2, "message": "Invalid query"}}

    monkeypatch.setattr(radio, "_get_json", fake_get)
    radio._safe_get("https://api.deezer.com/track/1")
    radio._safe_get("https://api.deezer.com/track/2")
    assert len(calls) == 2
