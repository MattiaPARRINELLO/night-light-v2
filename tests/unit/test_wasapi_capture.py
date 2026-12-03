"""Capture WASAPI loopback Windows, vérifiée avec un enregistreur factice."""

from __future__ import annotations

import math
import os
import sys
import threading
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from server.system.capture import wasapi
from server.system.capture.base import AudioLevel


class FakeRecorder:
    """Enregistreur factice : blocs d'une sinusoïde, ou erreur à la lecture."""

    def __init__(
        self,
        *,
        frames: int = wasapi.BLOCK_FRAMES,
        error: BaseException | None = None,
        amplitude: float = 0.5,
    ) -> None:
        self.frames = frames
        self.error = error
        self.amplitude = amplitude
        self.closed = False
        self.entered = False
        self._lock = threading.Lock()

    def __enter__(self) -> FakeRecorder:
        self.entered = True
        return self

    def __exit__(self, *args: object) -> None:
        self.closed = True

    def record(self, numframes: int) -> list[list[float]]:
        if self.error is not None:
            raise self.error
        time.sleep(0.002)
        with self._lock:
            return [
                [self.amplitude * math.sin(2 * math.pi * 200 * index / 16000)]
                for index in range(self.frames)
            ]


def factory_for(recorder: FakeRecorder) -> wasapi.RecorderFactory:
    return lambda: recorder


def wait_for(predicate, timeout: float = 3.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return False


def test_disponible_avec_un_enregistreur_injecte() -> None:
    capture = wasapi.WasapiCapture(recorder_factory=factory_for(FakeRecorder()))
    assert capture.available() is True
    assert "test" in capture.detail()


def test_indisponible_hors_windows_sans_enregistreur() -> None:
    capture = wasapi.WasapiCapture(platform_name="Linux")
    assert capture.available() is False
    assert "Windows" in capture.detail()


def test_l_enregistreur_produit_un_niveau_non_nul() -> None:
    recorder = FakeRecorder()
    capture = wasapi.WasapiCapture(recorder_factory=factory_for(recorder))
    capture.acquire()
    try:
        assert wait_for(lambda: capture.level().rms > 0.0)
        level = capture.level()
        assert level.active is True
        assert level.state in {"active", "silent"}
        assert level.bass > 0.0
        assert recorder.entered is True
    finally:
        capture.release()
    assert recorder.closed is True
    assert capture.level().state == "inactive"


def test_le_comptage_de_references_partage_la_capture() -> None:
    capture = wasapi.WasapiCapture(recorder_factory=factory_for(FakeRecorder()))
    capture.acquire()
    capture.acquire()
    assert capture._clients == 2
    capture.release()
    assert capture._clients == 1
    capture.release()
    assert capture._clients == 0
    assert capture.level().state == "inactive"


def test_un_peripherique_occupe_est_explique() -> None:
    capture = wasapi.WasapiCapture(
        recorder_factory=factory_for(FakeRecorder(error=RuntimeError("device busy")))
    )
    capture.acquire()
    try:
        assert wait_for(lambda: capture.level().state == "error")
        assert "occupé" in capture.level().error
    finally:
        capture.release()


def test_un_acces_refuse_est_explique() -> None:
    capture = wasapi.WasapiCapture(
        recorder_factory=factory_for(FakeRecorder(error=RuntimeError("Access is denied")))
    )
    capture.acquire()
    try:
        assert wait_for(lambda: "Accès refusé" in capture.level().error)
        assert capture.level().available is False
    finally:
        capture.release()


def test_un_flux_qui_ne_s_ouvre_pas_reste_lisible() -> None:
    def broken() -> FakeRecorder:
        raise RuntimeError("no device found")

    capture = wasapi.WasapiCapture(recorder_factory=broken)
    capture.acquire()
    try:
        assert wait_for(lambda: capture.level().state == "error")
        assert "Aucun périphérique" in capture.level().error
    finally:
        capture.release()


def test_describe_error_couvre_les_cas_courants() -> None:
    assert "Accès refusé" in wasapi.describe_error(RuntimeError("permission denied"))
    assert "occupé" in wasapi.describe_error(RuntimeError("Device in use"))
    assert "Aucun périphérique" in wasapi.describe_error(RuntimeError("no device"))
    assert "Capture WASAPI" in wasapi.describe_error(RuntimeError("autre panne"))


def test_blocks_to_samples_aplati_les_blocs_2d() -> None:
    assert wasapi.blocks_to_samples([[0.5], [0.0], [-0.5]]) == pytest.approx([0.5, 0.0, -0.5])
    assert wasapi.blocks_to_samples([0.25, 0.75]) == pytest.approx([0.25, 0.75])
    assert wasapi.blocks_to_samples(None) == []


def test_le_fournisseur_respecte_le_contrat() -> None:
    capture = wasapi.WasapiCapture(recorder_factory=factory_for(FakeRecorder()))
    provider = wasapi.WasapiCaptureProvider(capture)
    assert provider.name == "wasapi"
    assert provider.available() is True
    provider.acquire()
    try:
        assert isinstance(provider.level(), AudioLevel)
    finally:
        provider.release()


@pytest.mark.windows
@pytest.mark.skipif(os.name != "nt", reason="WASAPI n'existe que sous Windows")
def test_le_backend_reel_windows_repond_sans_lever() -> None:
    provider = wasapi.WasapiCaptureProvider()
    assert isinstance(provider.available(), bool)
    assert provider.detail()
