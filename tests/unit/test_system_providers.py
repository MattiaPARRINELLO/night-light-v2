"""Sélection des fournisseurs système : auto, system, manual et absence."""

from __future__ import annotations

import queue
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from server.system import (
    CaptureProvider,
    MediaProvider,
    get_capture_provider,
    get_media_provider,
)
from server.system.capture.base import AudioLevel
from server.system.capture.none import NoneCaptureProvider
from server.system.capture.pulse import PulseCaptureProvider
from server.system.capture.wasapi import WasapiCaptureProvider
from server.system.media.base import NowPlaying, PlaybackState, is_generic_media_title
from server.system.media.manual import ManualMediaProvider
from server.system.media.mpris import MprisMediaProvider
from server.system.media.smtc import SmtcMediaProvider


class FakeMediaProvider:
    def __init__(self, name: str, available: bool, detail: str = "") -> None:
        self.name = name
        self._available = available
        self._detail = detail or f"{name} detail"
        self.started = False

    def available(self) -> bool:
        return self._available

    def detail(self) -> str:
        return self._detail

    def start(self) -> bool:
        self.started = True
        return self._available

    def stop(self) -> None:
        self.started = False

    def now_playing(self) -> NowPlaying:
        return NowPlaying(available=self._available, player=self.name)

    def playback_state(
        self, *, title: str = "", artist: str = "", duration_sec: float = 0.0
    ) -> PlaybackState:
        return PlaybackState(source=self.name, available=self._available)

    def subscribe(self) -> queue.Queue[dict]:
        return queue.Queue(maxsize=1)

    def unsubscribe(self, subscriber: queue.Queue[dict]) -> None:
        return None

    def add_listener(self, listener) -> None:
        return None

    def remove_listener(self, listener) -> None:
        return None


class FakeCaptureProvider:
    def __init__(self, name: str, available: bool, detail: str = "") -> None:
        self.name = name
        self._available = available
        self._detail = detail or f"{name} detail"
        self.acquired = 0

    def available(self) -> bool:
        return self._available

    def detail(self) -> str:
        return self._detail

    def acquire(self) -> None:
        self.acquired += 1

    def release(self) -> None:
        self.acquired -= 1

    def level(self) -> AudioLevel:
        return AudioLevel(available=self._available, source=self.name)


def settings_for(mode: str) -> SimpleNamespace:
    return SimpleNamespace(audio_backend=mode)


def test_auto_choisit_le_premier_backend_disponible() -> None:
    unavailable = FakeMediaProvider("absent", False)
    available = FakeMediaProvider("present", True)
    provider = get_media_provider(
        settings_for("auto"), platform_name="Linux", candidates=[unavailable, available]
    )
    assert provider is available


def test_auto_replie_sur_manuel_quand_aucun_backend_ne_repond() -> None:
    provider = get_media_provider(
        settings_for("auto"),
        platform_name="Linux",
        candidates=[FakeMediaProvider("absent", False, "playerctl introuvable")],
    )
    assert isinstance(provider, ManualMediaProvider)
    assert provider.available() is False
    assert "playerctl introuvable" in provider.detail()
    assert "manuel" in provider.detail()


def test_auto_sans_backend_de_plateforme_reste_manuel() -> None:
    provider = get_media_provider(settings_for("auto"), platform_name="FreeBSD")
    assert isinstance(provider, ManualMediaProvider)
    assert provider.available() is False
    assert "FreeBSD" in provider.detail()


def test_system_garde_le_backend_meme_indisponible() -> None:
    absent = FakeMediaProvider("absent", False, "playerctl introuvable")
    provider = get_media_provider(
        settings_for("system"), platform_name="Linux", candidates=[absent]
    )
    assert provider is absent
    assert provider.available() is False


def test_system_sans_backend_de_plateforme_est_indisponible_sans_exception() -> None:
    provider = get_media_provider(settings_for("system"), platform_name="FreeBSD")
    assert provider.name == "system"
    assert provider.available() is False
    assert "FreeBSD" in provider.detail()
    assert provider.now_playing().available is False
    assert provider.playback_state().available is False


def test_manual_ignore_les_backends_de_plateforme() -> None:
    provider = get_media_provider(
        settings_for("manual"),
        platform_name="Linux",
        candidates=[FakeMediaProvider("present", True)],
    )
    assert isinstance(provider, ManualMediaProvider)
    state = provider.playback_state(title="x")
    assert state.available is False
    assert state.source == "none"
    assert state.error


def test_mode_inconnu_retombe_sur_auto() -> None:
    available = FakeMediaProvider("present", True)
    provider = get_media_provider(
        settings_for("inexistant"), platform_name="Linux", candidates=[available]
    )
    assert provider is available


def test_capture_auto_choisit_le_backend_disponible() -> None:
    unavailable = FakeCaptureProvider("absent", False)
    available = FakeCaptureProvider("present", True)
    provider = get_capture_provider(
        settings_for("auto"), platform_name="Linux", candidates=[unavailable, available]
    )
    assert provider is available


def test_capture_auto_replie_sur_none() -> None:
    provider = get_capture_provider(
        settings_for("auto"),
        platform_name="Linux",
        candidates=[FakeCaptureProvider("absent", False, "parec introuvable")],
    )
    assert isinstance(provider, NoneCaptureProvider)
    assert provider.available() is False
    assert "parec introuvable" in provider.detail()
    level = provider.level()
    assert level.available is False
    assert level.state == "inactive"
    assert level.error


def test_capture_system_sans_backend_est_indisponible_sans_exception() -> None:
    provider = get_capture_provider(settings_for("system"), platform_name="FreeBSD")
    assert provider.name == "system"
    assert provider.available() is False
    provider.acquire()
    provider.release()
    assert provider.level().available is False


def test_macos_demarre_en_mode_degrade_explicite() -> None:
    media = get_media_provider(settings_for("auto"), platform_name="Darwin")
    assert isinstance(media, ManualMediaProvider)
    assert media.available() is False
    assert "macOS" in media.detail()
    assert "MediaRemote" in media.detail()
    assert media.playback_state(title="x").available is False

    capture = get_capture_provider(settings_for("auto"), platform_name="Darwin")
    assert isinstance(capture, NoneCaptureProvider)
    assert capture.available() is False
    assert "macOS" in capture.detail()
    assert "ScreenCaptureKit" in capture.detail()
    capture.acquire()
    capture.release()
    level = capture.level()
    assert level.active is False
    assert level.available is False


def test_playerctl_explicite_remplace_le_backend_natif(monkeypatch) -> None:
    monkeypatch.setenv("NIGHTLIGHT_PLAYERCTL", '["python", "fake_playerctl.py"]')
    for systeme in ("Darwin", "Windows", "FreeBSD"):
        media = get_media_provider(settings_for("system"), platform_name=systeme)
        assert media.name == "mpris"


def test_macos_en_mode_system_explique_aussi_l_indisponibilite() -> None:
    media = get_media_provider(settings_for("system"), platform_name="Darwin")
    assert media.name == "macos"
    assert media.available() is False
    assert "macOS" in media.detail()
    capture = get_capture_provider(settings_for("system"), platform_name="Darwin")
    assert capture.name == "macos"
    assert capture.available() is False


def test_capture_manual_desactive_sans_erreur() -> None:
    provider = get_capture_provider(
        settings_for("manual"),
        platform_name="Linux",
        candidates=[FakeCaptureProvider("present", True)],
    )
    assert provider.available() is False
    provider.acquire()
    provider.release()
    assert provider.level().state == "inactive"


def test_les_fournisseurs_reellement_selectionnes_respectent_le_contrat() -> None:
    provider = get_media_provider(settings_for("manual"), platform_name="Linux")
    assert provider.name == "manual"
    assert isinstance(provider.now_playing(), NowPlaying)
    assert isinstance(provider.playback_state(), PlaybackState)


@pytest.mark.parametrize(
    "factory",
    [MprisMediaProvider, SmtcMediaProvider, ManualMediaProvider],
    ids=["mpris", "smtc", "manual"],
)
def test_chaque_fournisseur_media_respecte_le_contrat(factory) -> None:
    """Un backend qui perd une méthode du protocole casse la CI, pas la prod."""
    provider = factory()
    assert isinstance(provider, MediaProvider)
    assert isinstance(provider.name, str) and provider.name
    assert isinstance(provider.detail(), str) and provider.detail()
    assert isinstance(provider.now_playing(), NowPlaying)
    assert isinstance(provider.playback_state(), PlaybackState)
    subscriber = provider.subscribe()
    provider.unsubscribe(subscriber)


@pytest.mark.parametrize(
    "factory",
    [PulseCaptureProvider, WasapiCaptureProvider, NoneCaptureProvider],
    ids=["pulse", "wasapi", "none"],
)
def test_chaque_fournisseur_capture_respecte_le_contrat(factory) -> None:
    provider = factory()
    assert isinstance(provider, CaptureProvider)
    assert isinstance(provider.name, str) and provider.name
    assert isinstance(provider.detail(), str) and provider.detail()
    assert isinstance(provider.level(), AudioLevel)
    # Le comptage de références ne doit jamais lever, même sans capture réelle.
    provider.acquire()
    provider.release()


def test_les_modules_de_compatibilite_reexportent_l_api_d_origine() -> None:
    from server import audio_capture, mpris, playback_position
    from server.system.capture import pulse
    from server.system.media import mpris as system_mpris
    from server.system.media.base import match_playback as system_match_playback

    assert mpris.get_now_playing is system_mpris.get_now_playing
    assert mpris.subscribe_now_playing is system_mpris.subscribe_now_playing
    assert playback_position.get_playback_state is system_mpris.get_playback_state
    assert playback_position.match_playback is system_match_playback
    assert audio_capture.SystemAudioCapture is pulse.SystemAudioCapture
    assert audio_capture.get_audio_capture is pulse.get_audio_capture


def test_titre_generique_navigateur_est_ignore() -> None:
    from server.system.media import mpris as mpris_module

    assert is_generic_media_title("Un site est en train de lire un contenu multimédia")
    assert is_generic_media_title("A site is playing media")
    assert not is_generic_media_title("Solo (feat. Demi Lovato)")
    info = mpris_module._parse_info(
        "Brave|Playing|Un site est en train de lire un contenu multimédia|||222000000|"
    )
    assert info["title"] == ""
    assert info["artist"] == ""
