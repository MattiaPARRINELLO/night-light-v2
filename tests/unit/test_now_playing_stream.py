"""Flux SSE now-playing : battement régulier et transmission des changements."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from server import main
from server.analysis_cache import AnalysisCache
from server.retrieve.cache import AudioCache
from server.retrieve.models import TrackQuery, audio_cache_key
from server.system.media import mpris
from server.system.media.mpris import MprisMediaProvider


class _FakeRequest:
    """Requête minimale : le flux ne doit jamais se croire déconnecté."""

    async def is_disconnected(self) -> bool:
        return False


def test_le_flux_bat_quand_aucun_morceau_ne_change(monkeypatch) -> None:
    """Sans changement MPRIS, le client doit quand même recevoir un signe de vie."""
    monkeypatch.setattr(main, "NOW_PLAYING_HEARTBEAT_SEC", 0.05)

    async def scenario() -> list[str]:
        response = await main.now_playing_stream(_FakeRequest())
        iterator = response.body_iterator
        frames: list[str] = []
        try:

            async def collect() -> None:
                async for chunk in iterator:
                    frames.append(str(chunk))
                    if len(frames) >= 3:
                        return

            await asyncio.wait_for(collect(), timeout=5.0)
        finally:
            await iterator.aclose()
        return frames

    frames = asyncio.run(scenario())
    assert frames[0].startswith("data: ")
    assert any("event: ping" in frame for frame in frames[1:])


def test_le_flux_transmet_les_changements_de_morceau(monkeypatch) -> None:
    monkeypatch.setattr(main, "NOW_PLAYING_HEARTBEAT_SEC", 0.05)
    # Le flux lit l'état du fournisseur média sélectionné : on force MPRIS pour
    # que `_publish` alimente les abonnés du module Linux.
    monkeypatch.setattr(main.state, "media", MprisMediaProvider())
    # Titre unique : l'état MPRIS est global et d'autres tests ont pu y laisser
    # un morceau identique, que le flux ne renverrait alors pas (même payload).
    titre = "Morceau SSE de test"

    async def scenario() -> str:
        response = await main.now_playing_stream(_FakeRequest())
        iterator = response.body_iterator
        try:
            await asyncio.wait_for(iterator.__anext__(), timeout=5.0)

            async def next_track() -> str:
                while True:
                    frame = str(await iterator.__anext__())
                    if frame.startswith("data: ") and titre in frame:
                        return frame

            mpris._publish(mpris.NowPlaying(available=True, title=titre, artist="Test"))
            return await asyncio.wait_for(next_track(), timeout=5.0)
        finally:
            await iterator.aclose()

    frame = asyncio.run(scenario())
    assert titre in frame


def _payload(titre: str = "Piste en cache") -> dict[str, object]:
    return {
        "available": True,
        "status": "playing",
        "title": titre,
        "artist": "Test",
        "duration_sec": 180.0,
    }


def test_signale_une_piste_absente_du_cache(monkeypatch, tmp_path) -> None:
    monkeypatch.setattr(main.state, "audio_cache", AudioCache(tmp_path / "audio"))
    monkeypatch.setattr(
        main.state,
        "analysis_cache",
        AnalysisCache(tmp_path / "analysis", version="test"),
    )

    payload = main._enrich_now_playing(_payload())

    assert payload["audio_cached"] is False
    assert payload["analysis_cached"] is False


def test_signale_une_piste_deja_telechargee_et_analysee(monkeypatch, tmp_path) -> None:
    audio = AudioCache(tmp_path / "audio")
    analysis = AnalysisCache(tmp_path / "analysis", version="test")
    monkeypatch.setattr(main.state, "audio_cache", audio)
    monkeypatch.setattr(main.state, "analysis_cache", analysis)
    query = TrackQuery("Piste en cache", "Test", 180.0)
    key = audio_cache_key(query)
    source = tmp_path / "source.mp3"
    source.write_bytes(b"audio de test")
    audio.put(key, source, duration_sec=180.0)
    analysis.put(key, {"duration": 180.0})

    payload = main._enrich_now_playing(_payload())

    assert payload["audio_cached"] is True
    assert payload["analysis_cached"] is True


def test_ignore_le_cache_sans_titre(monkeypatch) -> None:
    monkeypatch.setattr(main.state, "audio_cache", None)
    monkeypatch.setattr(main.state, "analysis_cache", None)

    payload = main._enrich_now_playing({"available": True, "title": "  "})

    assert payload["audio_cached"] is False
    assert payload["analysis_cached"] is False
