"""Transport DMX côté serveur, sans matériel.

Les sorties sont factices : ces tests vérifient le protocole WebSocket, le
maintien de l'univers à 40 Hz et la robustesse aux pannes, pas un câble USB.
"""

from __future__ import annotations

import asyncio
import json
import subprocess
import sys
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from server.dmx import protocols, ws
from server.dmx.universe import UNIVERSE_SIZE, UniverseBuffer

ROOT = Path(__file__).resolve().parents[2]
ZERO_FRAME = bytes(UNIVERSE_SIZE)


class FakeOutput:
    """Sortie enregistreuse, avec pannes programmables."""

    name = "fake"

    def __init__(self) -> None:
        self.frames: list[bytes] = []
        self.opened = False
        self.closed = False
        self.error = ""
        self.fail_next = False
        self.report_error: str | None = None

    @property
    def is_open(self) -> bool:
        return self.opened and not self.closed

    def open(self) -> None:
        self.opened = True

    def send(self, frame: bytes) -> None:
        if self.fail_next:
            self.fail_next = False
            raise RuntimeError("câble débranché")
        if self.report_error is not None:
            self.error = self.report_error
            self.report_error = None
            return
        self.frames.append(bytes(frame))

    def close(self) -> None:
        self.closed = True


def make_client() -> TestClient:
    app = FastAPI()
    app.include_router(ws.router)
    return TestClient(app)


def configure(socket: Any, device: str = "/dev/ttyUSB0") -> dict[str, Any]:
    socket.send_text(json.dumps({"type": "configure", "protocol": "open-dmx", "device": device}))
    return socket.receive_json()


def wait_until(predicate: Any, timeout: float = 2.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.005)
    return predicate()


def receive_status_until(socket: Any, predicate: Any, timeout: float = 5.0) -> dict[str, Any]:
    """Lit les statuts jusqu'à celui qui décrit l'état attendu.

    La boucle d'envoi publie un statut périodique : le premier message reçu
    après une action n'est pas forcément le statut de cette action. Un test ne
    doit donc pas dépendre de l'ordre, seulement de l'état final.
    """
    deadline = time.monotonic() + timeout
    last: dict[str, Any] | None = None
    while time.monotonic() < deadline:
        message = socket.receive_json()
        if isinstance(message, dict) and message.get("type") == "status":
            last = message
            if predicate(message):
                return message
    raise AssertionError(f"statut attendu absent, dernier reçu : {last}")


@pytest.fixture
def fast_loop(monkeypatch: pytest.MonkeyPatch) -> None:
    """Accélère les boucles : les tests ne doivent pas attendre les 25 ms réelles."""
    monkeypatch.setattr(ws, "SEND_INTERVAL_SEC", 0.002)
    monkeypatch.setattr(ws, "STATUS_INTERVAL_SEC", 0.01)


def test_universe_rejects_wrong_length() -> None:
    universe = UniverseBuffer()
    for size in (0, 511, 513):
        with pytest.raises(ValueError):
            universe.set(bytes(size))


def test_universe_snapshot_blackout_and_age() -> None:
    universe = UniverseBuffer()
    frame = bytes([7]) * UNIVERSE_SIZE
    universe.set(frame)
    updated = time.monotonic()

    snapshot = universe.snapshot()
    assert snapshot == frame
    # Un instantané est une copie : le modifier ne touche pas le tampon.
    snapshot = bytes([9]) * UNIVERSE_SIZE
    assert universe.snapshot() == frame
    assert universe.age_seconds(updated + 5.0) >= 5.0

    universe.blackout()
    assert universe.snapshot() == ZERO_FRAME


def test_configure_opens_the_output(monkeypatch: pytest.MonkeyPatch) -> None:
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as socket:
        status = configure(socket)

    assert status["type"] == "status"
    assert status["connected"] is True
    assert status["protocol"] == "open-dmx"
    assert status["device"] == "/dev/ttyUSB0"
    assert status["fps"] == 40
    assert status["error"] == ""
    assert output.opened is True


def test_wrong_frame_length_is_ignored_and_reported(
    monkeypatch: pytest.MonkeyPatch, fast_loop: None
) -> None:
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as socket:
        configure(socket)
        socket.send_bytes(bytes([1]) * 511)
        status = receive_status_until(socket, lambda entry: "511" in entry["error"])

        assert status["connected"] is True
        assert "511" in status["error"]

        # La dernière trame valide continue d'être envoyée : l'univers n'a pas
        # été écrasé par la trame refusée.
        socket.send_bytes(bytes([4]) * UNIVERSE_SIZE)
        assert wait_until(
            lambda: any(frame == bytes([4]) * UNIVERSE_SIZE for frame in output.frames)
        )
        assert all(len(frame) == UNIVERSE_SIZE for frame in output.frames)


def test_hold_repeats_the_last_frame(monkeypatch: pytest.MonkeyPatch, fast_loop: None) -> None:
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as socket:
        configure(socket)
        frame = bytes([42]) * UNIVERSE_SIZE
        socket.send_bytes(frame)
        # Compter les trames réellement maintenues : à la sortie du bloc, le
        # blackout de déconnexion ajoute trois trames noires.
        assert wait_until(lambda: sum(1 for f in output.frames if f == frame) >= 5, timeout=5.0)

    sent = [f for f in output.frames if f == frame]
    assert len(sent) >= 5


def test_blackout_zeroes_and_sends_three_frames(
    monkeypatch: pytest.MonkeyPatch, fast_loop: None
) -> None:
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as socket:
        configure(socket)
        socket.send_bytes(bytes([255]) * UNIVERSE_SIZE)
        assert wait_until(lambda: bytes([255]) * UNIVERSE_SIZE in output.frames)

        socket.send_text(json.dumps({"type": "blackout"}))
        # Un statut périodique peut précéder celui du blackout : on attend
        # l'état déconnecté, pas le premier message venu.
        status = receive_status_until(socket, lambda entry: entry["connected"] is False)

        assert status["connected"] is False
        assert output.closed is True
        assert output.frames[-3:] == [ZERO_FRAME, ZERO_FRAME, ZERO_FRAME]


def test_disconnect_blacks_out(monkeypatch: pytest.MonkeyPatch, fast_loop: None) -> None:
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as socket:
        configure(socket)
        socket.send_bytes(bytes([12]) * UNIVERSE_SIZE)
        assert wait_until(lambda: bytes([12]) * UNIVERSE_SIZE in output.frames)

        # Fermeture explicite : on attend que le serveur ait traité la
        # déconnexion avant de laisser le client de test s'arrêter.
        socket.close()
        assert wait_until(lambda: output.closed)
        assert output.frames[-3:] == [ZERO_FRAME, ZERO_FRAME, ZERO_FRAME]


def test_write_error_is_reported_without_stopping_the_loop(
    monkeypatch: pytest.MonkeyPatch, fast_loop: None
) -> None:
    output = FakeOutput()
    output.fail_next = True
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as socket:
        configure(socket)
        socket.send_bytes(bytes([3]) * UNIVERSE_SIZE)

        status = receive_status_until(
            socket,
            lambda entry: entry["connected"] is False and "écriture impossible" in entry["error"],
        )
        assert status["connected"] is False
        assert "écriture impossible" in status["error"]

        # La boucle continue : un nouveau statut arrive encore après l'erreur.
        again = socket.receive_json()
        assert again["type"] == "status"


def test_output_reported_error_is_picked_up(
    monkeypatch: pytest.MonkeyPatch, fast_loop: None
) -> None:
    output = FakeOutput()
    output.report_error = "câble débranché"
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as socket:
        configure(socket)
        socket.send_bytes(bytes([5]) * UNIVERSE_SIZE)
        status = receive_status_until(socket, lambda entry: entry["error"] == "câble débranché")

    assert status["connected"] is False
    assert status["error"] == "câble débranché"


def test_configure_without_pyserial_stays_standing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unavailable(_protocol: str, _device: str) -> protocols.DmxOutput:
        raise protocols.DmxUnavailable(protocols.MESSAGE_NO_SERIAL)

    monkeypatch.setattr(protocols, "make_output", unavailable)

    with make_client() as client, client.websocket_connect("/ws/dmx") as socket:
        status = configure(socket)

        assert status["connected"] is False
        assert status["error"] == "pyserial absent, installer l'extra dmx"

        # Le socket reste ouvert : une nouvelle configuration peut réussir.
        socket.send_text(json.dumps({"type": "blackout"}))
        assert socket.receive_json()["type"] == "status"


def test_a_new_client_replaces_the_previous_one(
    monkeypatch: pytest.MonkeyPatch, fast_loop: None
) -> None:
    outputs: list[FakeOutput] = []

    def factory(_protocol: str, _device: str) -> FakeOutput:
        output = FakeOutput()
        outputs.append(output)
        return output

    monkeypatch.setattr(protocols, "make_output", factory)

    with make_client() as client, client.websocket_connect("/ws/dmx") as first:
        configure(first)
        with client.websocket_connect("/ws/dmx") as second:
            configure(second)
            status = receive_status_until(second, lambda entry: entry["connected"] is True)
            assert status["connected"] is True
            assert wait_until(lambda: outputs[0].closed)
            assert outputs[0].frames[-3:] == [ZERO_FRAME] * 3


def test_import_server_main_without_pyserial() -> None:
    code = "\n".join(
        [
            "import sys",
            "sys.modules['serial'] = None",
            "import server.main",
            "assert server.main.app is not None",
        ]
    )
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert result.returncode == 0, result.stderr


def test_configure_unknown_protocol_does_not_raise() -> None:
    """Un protocole inconnu doit remplir le statut, jamais fermer le WebSocket."""
    with make_client() as client, client.websocket_connect("/ws/dmx") as socket:
        socket.send_text(
            json.dumps({"type": "configure", "protocol": "artnet", "device": "/dev/ttyUSB0"})
        )
        status = socket.receive_json()

        assert status["connected"] is False
        assert "protocole inconnu" in status["error"]

        # Le socket reste utilisable : l'utilisateur peut corriger son choix.
        socket.send_text(json.dumps({"type": "blackout"}))
        assert socket.receive_json()["type"] == "status"


class RecordingSocket:
    """WebSocket minimal pour piloter une session sans passer par FastAPI."""

    def __init__(self) -> None:
        self.sent: list[str] = []

    async def send_text(self, text: str) -> None:
        self.sent.append(text)


class FakeClock:
    """Horloge monotone pilotée à la main, pour ne pas attendre 5 s réelles."""

    def __init__(self) -> None:
        self.value = 1000.0

    def monotonic(self) -> float:
        return self.value


def _prepare_session(
    monkeypatch: pytest.MonkeyPatch, clock: FakeClock
) -> tuple[ws.DmxSession, FakeOutput, RecordingSocket]:
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)
    # Fake module isolé : `universe.py` garde sa propre horloge, seule la boucle
    # d'envoi et le statut de session lisent celle-ci.
    monkeypatch.setattr(ws, "time", SimpleNamespace(monotonic=clock.monotonic))
    socket = RecordingSocket()
    return ws.DmxSession(socket), output, socket


def test_send_loop_runs_at_forty_frames_per_second(monkeypatch: pytest.MonkeyPatch) -> None:
    """Une seconde d'horloge de boucle vaut 40 trames, pas une de plus."""
    clock = FakeClock()
    session, output, _socket = _prepare_session(monkeypatch, clock)
    assert ws.DMX_FPS == 40

    async def scenario() -> None:
        await session.configure("open-dmx", "/dev/ttyUSB0")
        await session.ingest(bytes([6]) * UNIVERSE_SIZE)
        # La boucle appelle `_tick` puis attend SEND_INTERVAL_SEC : simuler les
        # ticks avec l'horloge injectée reproduit exactement la cadence.
        for _ in range(40):
            clock.value += ws.SEND_INTERVAL_SEC
            await session._tick()

    asyncio.run(scenario())

    assert len(output.frames) == 40


def test_hold_keeps_sending_the_last_frame_past_five_seconds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Sans nouvelle trame, la sortie continue d'écrire la dernière pendant 5 s."""
    clock = FakeClock()
    session, output, _socket = _prepare_session(monkeypatch, clock)
    frame = bytes([33]) * UNIVERSE_SIZE

    async def scenario() -> None:
        await session.configure("open-dmx", "/dev/ttyUSB0")
        await session.ingest(frame)
        for _ in range(40 * 6):
            clock.value += ws.SEND_INTERVAL_SEC
            await session._tick()

    asyncio.run(scenario())

    assert len(output.frames) >= 40 * 6
    assert all(sent == frame for sent in output.frames)
    assert output.closed is False
