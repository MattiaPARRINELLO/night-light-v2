"""Fournisseur média Windows SMTC, vérifié avec un flux JSON factice."""

from __future__ import annotations

import json
import os
import queue
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from server.system.media import smtc
from server.system.media.base import NowPlaying

SPOTIFY = {
    "app": "Spotify.exe",
    "status": "playing",
    "title": "Nightcall",
    "artist": "Kavinsky",
    "album": "OutRun",
    "durationMs": 258000,
    "positionMs": 42000,
}
VLC = {
    "app": "vlc.exe",
    "status": "paused",
    "title": "Midnight City",
    "artist": "M83",
    "album": "Hurry Up",
    "durationMs": 240000,
    "positionMs": 1000,
}


def reset_probe() -> None:
    smtc._PROBE_CHECKED = False
    smtc._PROBE_AVAILABLE = False
    smtc._PROBE_REASON = "SMTC non vérifié"


@pytest.fixture(autouse=True)
def clean_state(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv(smtc.SMTC_ENV, raising=False)
    smtc.stop_smtc_monitor()
    reset_probe()
    smtc._HUB.publish(NowPlaying(available=False))
    smtc._SESSIONS = []
    smtc._CURRENT_APP = ""
    yield
    smtc.stop_smtc_monitor()
    monkeypatch.delenv(smtc.SMTC_ENV, raising=False)
    reset_probe()


def fake_stream(session_payload: dict) -> list[str]:
    line = json.dumps(session_payload)
    script = f"import sys,time\nprint({line!r}, flush=True)\ntime.sleep(30)\n"
    return [sys.executable, "-c", script]


def wait_for(predicate, timeout: float = 5.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.02)
    return False


def test_parse_poll_lit_les_sessions() -> None:
    poll = smtc.parse_poll(json.dumps({"current": "Spotify.exe", "sessions": [SPOTIFY, VLC]}))
    assert poll is not None
    assert poll["current"] == "Spotify.exe"
    assert [session["app"] for session in poll["sessions"]] == ["Spotify.exe", "vlc.exe"]


@pytest.mark.parametrize(
    "line",
    ["", "bruit", "{}", "{}", '{"sessions": "x"}', "[1, 2]", "not json {"],
)
def test_parse_poll_ignore_les_lignes_inutilisables(line: str) -> None:
    assert smtc.parse_poll(line) is None


def test_parse_session_normalise_un_statut_inconnu() -> None:
    poll = smtc.parse_poll(
        json.dumps({"sessions": [{**SPOTIFY, "status": "Changing", "durationMs": -5}]})
    )
    assert poll is not None
    session = poll["sessions"][0]
    assert session["status"] == "unknown"
    assert session["duration_ms"] == 0


def test_choisit_le_lecteur_actif_de_windows() -> None:
    sessions = [smtc._parse_session(SPOTIFY), smtc._parse_session(VLC)]
    chosen, ambiguous = smtc.choose_session(sessions, current_app="vlc.exe")
    # VLC est le lecteur courant mais il est en pause : Spotify qui joue gagne.
    assert chosen is not None and chosen["app"] == "Spotify.exe"
    assert ambiguous is False


def test_choisit_le_lecteur_courant_quand_il_joue() -> None:
    sessions = [smtc._parse_session(SPOTIFY), smtc._parse_session(VLC)]
    chosen, _ = smtc.choose_session(sessions, current_app="vlc.exe")
    assert chosen is not None
    assert chosen["app"] == "Spotify.exe"


def test_deux_lecteurs_en_lecture_sont_signales_ambigus() -> None:
    second = {**VLC, "status": "playing", "title": "Other"}
    sessions = [smtc._parse_session(SPOTIFY), smtc._parse_session(second)]
    chosen, ambiguous = smtc.choose_session(sessions)
    assert chosen is not None
    assert ambiguous is True


def test_egalite_garde_le_lecteur_deja_suivi() -> None:
    twin = {**VLC, "status": "playing"}
    first = {**SPOTIFY, "status": "playing"}
    sessions = [smtc._parse_session(first), smtc._parse_session(twin)]
    chosen, ambiguous = smtc.choose_session(sessions, previous_player="vlc.exe")
    assert chosen is not None
    assert chosen["app"] == "vlc.exe"
    assert ambiguous is True


def test_sans_titre_aucun_lecteur_n_est_retenu() -> None:
    sessions = [smtc._parse_session({**SPOTIFY, "title": ""})]
    chosen, ambiguous = smtc.choose_session(sessions)
    assert chosen is None
    assert ambiguous is False


def test_sur_une_plateforme_non_windows_le_fournisseur_est_indisponible() -> None:
    provider = smtc.SmtcMediaProvider()
    if os.name == "nt":  # pragma: no cover - la CI Windows teste le vrai backend
        pytest.skip("test réservé aux plateformes sans SMTC")
    assert provider.available() is False
    assert "Windows" in provider.detail()
    state = provider.now_playing()
    assert isinstance(state, NowPlaying)
    assert state.available is False


def test_le_moniteur_publie_l_etat_smtc(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(
        smtc.SMTC_ENV,
        json.dumps(fake_stream({"current": "Spotify.exe", "sessions": [SPOTIFY, VLC]})),
    )
    reset_probe()
    provider = smtc.SmtcMediaProvider()
    assert provider.available() is True
    provider.start()
    try:
        assert wait_for(lambda: provider.now_playing().title == "Nightcall")
        state = provider.now_playing()
        assert state.player == "Spotify.exe"
        assert state.artist == "Kavinsky"
        assert state.duration_sec == pytest.approx(258.0)
        assert state.ambiguous is False
        playback = provider.playback_state(title="Nightcall", artist="Kavinsky")
        assert playback.available is True
        assert playback.source == "spotify"
        assert playback.position_ms == 42000
        assert playback.duration_ms == 258000
        assert playback.status == "playing"
    finally:
        provider.stop()


def test_le_moniteur_ne_republie_pas_un_morceau_identique(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(smtc.SMTC_ENV, json.dumps(fake_stream({"sessions": [SPOTIFY]})))
    reset_probe()
    provider = smtc.SmtcMediaProvider()
    subscriber = provider.subscribe()
    provider.start()
    try:
        assert wait_for(lambda: provider.now_playing().title == "Nightcall")
        first = subscriber.get(timeout=2.0)
        assert first["title"] == "Nightcall"
        # Le flux ne publie qu'au changement : rien de neuf pendant un instant.
        with pytest.raises(queue.Empty):
            subscriber.get(timeout=0.5)
    finally:
        provider.stop()
        provider.unsubscribe(subscriber)


def test_un_flux_qui_meurt_au_demarrage_expose_une_erreur(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(
        smtc.SMTC_ENV,
        json.dumps([sys.executable, "-c", "import sys; sys.exit(2)"]),
    )
    reset_probe()
    provider = smtc.SmtcMediaProvider()
    provider.start()
    try:
        assert wait_for(lambda: provider.now_playing().error != "")
        state = provider.now_playing()
        assert state.available is False
        assert "SMTC" in state.error
    finally:
        provider.stop()


def test_playback_state_sans_session_ne_leve_pas() -> None:
    smtc._SESSIONS = []
    state = smtc.get_playback_state(title="Inconnu")
    assert state.available is False
    assert state.source == "none"


@pytest.mark.windows
@pytest.mark.skipif(os.name != "nt", reason="SMTC n'existe que sous Windows")
def test_le_backend_reel_windows_demarre_sans_lever() -> None:
    provider = smtc.SmtcMediaProvider()
    if not provider.available():
        pytest.skip("SMTC indisponible sur cette machine")
    assert provider.start() is True
    try:
        assert isinstance(provider.now_playing(), NowPlaying)
    finally:
        provider.stop()
