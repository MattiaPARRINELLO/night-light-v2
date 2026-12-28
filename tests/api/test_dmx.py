"""Transport DMX côté serveur, sans matériel.

Les sorties sont factices : ces tests vérifient le protocole WebSocket, le
maintien de l'univers à 40 Hz et la robustesse aux pannes, pas un câble USB.
"""

from __future__ import annotations

import asyncio
import contextlib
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

from server.dmx import protocols, universe, ws
from server.dmx.universe import UNIVERSE_SIZE, PreviewHub, UniverseBuffer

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


def configure(
    socket: Any,
    device: str = "/dev/ttyUSB0",
    source: str = "show",
) -> dict[str, Any]:
    protocol = "open-dmx"
    payload: dict[str, Any] = {
        "type": "configure",
        "protocol": protocol,
        "device": device,
        "source": source,
    }
    socket.send_text(json.dumps(payload))

    # Un statut périodique peut précéder la réponse du configure, et un statut
    # intermédiaire a pu partir pendant l'ouverture du port. On attend l'état
    # propre à la commande : l'étendue demandée, puis le protocole effectivement
    # ouvert ou une erreur. L'aperçu, lui, ne publie ni sortie ni erreur.
    def settled(entry: dict[str, Any]) -> bool:
        if source == "preview":
            return True
        return entry["protocol"] == protocol or entry["error"] != ""

    return receive_status_until(socket, settled)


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


@pytest.fixture(autouse=True)
def fresh_preview_hub(monkeypatch: pytest.MonkeyPatch) -> PreviewHub:
    """Chaque test part d'un hub vide : aucun univers ne fuit d'un test à l'autre."""
    hub = PreviewHub()
    monkeypatch.setattr(ws, "PREVIEW_HUB", hub)
    # Le pilote actif est un état de module : un test précédent ne doit pas
    # laisser un show fantôme qui refuserait la page de test suivante.
    ws._active = None
    return hub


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


def test_every_frame_is_written_full_length(
    monkeypatch: pytest.MonkeyPatch, fast_loop: None
) -> None:
    """L'univers complet part toujours sur la ligne : pas d'étendue déclarée.

    Certains appareils ne suivent pas une trame tronquée, même quand les
    premiers canaux sont justes : le serveur écrit donc les 512 slots.
    """
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as socket:
        configure(socket)
        socket.send_bytes(bytes([3]) * UNIVERSE_SIZE)
        assert wait_until(lambda: bytes([3]) * UNIVERSE_SIZE in output.frames)
        assert all(len(frame) == UNIVERSE_SIZE for frame in output.frames)


def test_preview_source_publishes_without_opening_the_output(
    monkeypatch: pytest.MonkeyPatch, fresh_preview_hub: PreviewHub, fast_loop: None
) -> None:
    opened: list[bool] = []

    def make_output(_protocol: str, _device: str) -> FakeOutput:
        opened.append(True)
        return FakeOutput()

    monkeypatch.setattr(protocols, "make_output", make_output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as socket:
        status = configure(socket, source="preview")
        assert status["connected"] is False
        assert status["error"] == ""
        frame = bytes([9]) * UNIVERSE_SIZE
        socket.send_bytes(frame)
        assert wait_until(lambda: fresh_preview_hub.snapshot() == frame)

    assert opened == []
    assert ws._active is None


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


def test_a_test_session_cannot_displace_the_show(
    monkeypatch: pytest.MonkeyPatch, fresh_preview_hub: PreviewHub
) -> None:
    """La page de setup ne déloge jamais le show : elle est refusée, sans boucle."""
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)
    frame = bytes([17]) * UNIVERSE_SIZE

    with make_client() as client, client.websocket_connect("/ws/dmx") as show:
        configure(show, source="show")
        with client.websocket_connect("/ws/dmx") as test:
            status = configure(test, source="test")
            assert status["connected"] is False
            assert "show pilote déjà le câble" in status["error"]

            # Le show garde la main et continue d'alimenter la prévisualisation.
            show.send_bytes(frame)
            assert wait_until(lambda: fresh_preview_hub.snapshot() == frame)


def test_the_show_displaces_a_test_session(
    monkeypatch: pytest.MonkeyPatch, fresh_preview_hub: PreviewHub
) -> None:
    """Un show qui démarre reprend le câble à une page de test déjà connectée."""
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)
    frame = bytes([23]) * UNIVERSE_SIZE

    with make_client() as client, client.websocket_connect("/ws/dmx") as test:
        configure(test, source="test")
        with client.websocket_connect("/ws/dmx") as show:
            configure(show, source="show")
            show.send_bytes(frame)
            assert wait_until(lambda: fresh_preview_hub.snapshot() == frame)


def test_a_manual_console_displaces_the_show(
    monkeypatch: pytest.MonkeyPatch, fresh_preview_hub: PreviewHub
) -> None:
    """La console prend la main : le show s'éteint proprement, sans lutter."""
    outputs: list[FakeOutput] = []

    def factory(_protocol: str, _device: str) -> FakeOutput:
        output = FakeOutput()
        outputs.append(output)
        return output

    monkeypatch.setattr(protocols, "make_output", factory)

    with make_client() as client, client.websocket_connect("/ws/dmx") as show:
        configure(show, source="show")
        with client.websocket_connect("/ws/dmx") as manual:
            status = configure(manual, source="manual")
            assert status["connected"] is True

            # L'ancienne sortie du show est fermée après trois trames noires.
            assert wait_until(lambda: outputs[0].closed)
            assert outputs[0].frames[-3:] == [ZERO_FRAME] * 3


def test_a_show_cannot_take_the_cable_back_from_a_console(
    monkeypatch: pytest.MonkeyPatch, fresh_preview_hub: PreviewHub
) -> None:
    """Tant que la console tient la salle, le show est refusé, avec une erreur claire."""
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as manual:
        configure(manual, source="manual")
        with client.websocket_connect("/ws/dmx") as show:
            status = configure(show, source="show")
            assert status["connected"] is False
            assert "contrôleur manuel" in status["error"]


def test_a_test_page_cannot_displace_a_console(
    monkeypatch: pytest.MonkeyPatch, fresh_preview_hub: PreviewHub
) -> None:
    """La page de setup reste derrière : elle ne déloge ni le show ni la console."""
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as manual:
        configure(manual, source="manual")
        with client.websocket_connect("/ws/dmx") as test:
            status = configure(test, source="test")
            assert status["connected"] is False
            assert "contrôleur manuel" in status["error"]


def test_manual_frames_never_reach_the_preview(
    monkeypatch: pytest.MonkeyPatch, fresh_preview_hub: PreviewHub
) -> None:
    """Une console ne parle pas au nom du show : le simulateur l'ignore."""
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as manual:
        configure(manual, source="manual")
        manual.send_bytes(bytes([37]) * UNIVERSE_SIZE)
        time.sleep(0.05)

    assert fresh_preview_hub.snapshot() is None


def test_test_frames_never_reach_the_preview(
    monkeypatch: pytest.MonkeyPatch, fresh_preview_hub: PreviewHub
) -> None:
    """Les valeurs poussées à la main ne sont pas le show : le simulateur les ignore."""
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as test:
        configure(test, source="test")
        test.send_bytes(bytes([31]) * UNIVERSE_SIZE)
        time.sleep(0.05)

    assert fresh_preview_hub.snapshot() is None


def test_a_replaced_session_closes_with_a_terminal_code() -> None:
    """Le client remplacé reçoit 4001 : il sait qu'il ne doit pas se reconnecter."""
    socket = RecordingSocket()
    session = ws.DmxSession(socket)

    asyncio.run(session.stop(close_socket=True, replaced=True))

    assert socket.close_args == (ws.REPLACED_CLOSE_CODE, "remplacé par un autre pilote")


def test_a_show_closed_by_a_console_gets_a_recoverable_code() -> None:
    """4002 dit au show de revenir : il n'a pas à attendre un rechargement."""
    socket = RecordingSocket()
    session = ws.DmxSession(socket)

    asyncio.run(
        session.stop(
            close_socket=True,
            replaced=True,
            code=ws.MANUAL_TAKEOVER_CLOSE_CODE,
        )
    )

    assert socket.close_args == (
        ws.MANUAL_TAKEOVER_CLOSE_CODE,
        "un contrôleur manuel a pris la main",
    )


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
        self.close_args: tuple[int, str] | None = None

    async def send_text(self, text: str) -> None:
        self.sent.append(text)

    async def close(self, code: int = 1000, reason: str = "") -> None:
        self.close_args = (code, reason)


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
    # Les deux modules partagent la même horloge : le tampon horodate les
    # trames et la boucle lit leur âge, un décalage entre les deux rendrait le
    # test dépendant de l'uptime de la machine.
    monkeypatch.setattr(ws, "time", SimpleNamespace(monotonic=clock.monotonic))
    monkeypatch.setattr(universe, "time", SimpleNamespace(monotonic=clock.monotonic))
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


class SlowOutput(FakeOutput):
    """Sortie factice dont chaque écriture consomme une durée d'horloge."""

    def __init__(self, clock: FakeClock, duration_sec: float) -> None:
        super().__init__()
        self.clock = clock
        self.duration_sec = duration_sec
        self.starts: list[float] = []

    def send(self, frame: bytes) -> None:
        self.starts.append(self.clock.value)
        super().send(frame)
        self.clock.value += self.duration_sec


def _run_send_loop(
    monkeypatch: pytest.MonkeyPatch,
    duration_sec: float,
    frames: int = 40,
) -> tuple[ws.DmxSession, SlowOutput]:
    """Exécute la boucle d'envoi sur une horloge simulée jusqu'à N écritures."""
    clock = FakeClock()
    output = SlowOutput(clock, duration_sec)
    monkeypatch.setattr(ws, "time", SimpleNamespace(monotonic=clock.monotonic))
    monkeypatch.setattr(universe, "time", SimpleNamespace(monotonic=clock.monotonic))
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)
    socket = RecordingSocket()
    session = ws.DmxSession(socket)
    real_sleep = asyncio.sleep

    async def fake_sleep(delay: float) -> None:
        clock.value += max(0.0, delay)
        if len(output.starts) >= frames:
            session._closed = True
        await real_sleep(0)

    monkeypatch.setattr(ws.asyncio, "sleep", fake_sleep)

    async def scenario() -> None:
        await session.configure("open-dmx", "/dev/ttyUSB0")
        await session.ingest(bytes([6]) * UNIVERSE_SIZE)
        await session._send_loop()

    asyncio.run(scenario())
    return session, output


def test_send_loop_keeps_period_with_a_slow_writer(monkeypatch: pytest.MonkeyPatch) -> None:
    """La durée d'écriture ne s'ajoute pas à la période de 25 ms."""
    session, output = _run_send_loop(monkeypatch, duration_sec=0.008)
    starts = output.starts
    assert len(starts) == 40

    gaps = [later - earlier for earlier, later in zip(starts, starts[1:], strict=False)]
    assert all(gap == pytest.approx(ws.SEND_INTERVAL_SEC, abs=1e-6) for gap in gaps)
    # La cadence exposée dans le statut reflète la mesure réelle, pas la cible.
    assert session._status()["fps"] == pytest.approx(40.0, abs=0.5)


def test_send_loop_resyncs_without_burst_after_an_overrun(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Une écriture plus longue qu'une période repart propres, sans rattrapage."""
    session, output = _run_send_loop(monkeypatch, duration_sec=0.04)
    starts = output.starts
    assert len(starts) == 40

    gaps = [later - earlier for earlier, later in zip(starts, starts[1:], strict=False)]
    # 40 ms d'écriture : l'échéance est recalée sur la fin d'écriture et aucune
    # trame ne part en rafale pour rattraper les 25 ms manqués.
    assert all(gap == pytest.approx(0.040, abs=1e-6) for gap in gaps)
    assert session._status()["fps"] == pytest.approx(25.0, abs=1.0)


def test_no_status_is_published_while_a_command_runs(monkeypatch: pytest.MonkeyPatch) -> None:
    """Une commande en cours ne laisse jamais filtrer un statut intermédiaire."""
    clock = FakeClock()
    session, _output, socket = _prepare_session(monkeypatch, clock)
    # L'intervalle de statut est écoulé : sans la garde, le tick publierait.
    session._last_status_at = clock.value - 5

    async def scenario() -> None:
        session._busy = True
        await session._tick()
        await session._tick()

        session._busy = False
        await session._tick()

    asyncio.run(scenario())

    assert len(socket.sent) == 1


def test_periodic_status_yields_to_a_command_started_while_it_waits(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Un statut périodique qui attend son tour renonce si une commande démarre.

    Reproduction de la course : le statut périodique est bloqué sur le verrou
    d'envoi, la commande prend la main entre-temps, puis le verrou se libère.
    Sans la seconde vérification sous le verrou, l'état partiel de la commande
    serait publié quand même.
    """
    clock = FakeClock()
    session, _output, socket = _prepare_session(monkeypatch, clock)
    session._last_status_at = clock.value - 5

    async def scenario() -> None:
        await session._send_lock.acquire()
        task = asyncio.create_task(session.send_status(periodic=True))
        await asyncio.sleep(0)
        # La commande démarre pendant que le statut attend le verrou.
        session._busy = True
        session._send_lock.release()
        await task

    asyncio.run(scenario())

    assert socket.sent == []


def test_first_periodic_status_waits_for_a_full_interval(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """La boucle ne publie pas avant le premier intervalle après son démarrage.

    Sans cette remise à zéro, un `_last_status_at` posé à la construction
    laissait partir un statut périmé avant même que le client n'ait pu envoyer
    sa configuration.
    """
    clock = FakeClock()
    session, _output, socket = _prepare_session(monkeypatch, clock)
    session._last_status_at = clock.value - 99

    async def scenario() -> None:
        task = asyncio.create_task(session._send_loop())
        await asyncio.sleep(0.01)
        assert socket.sent == []
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task

    asyncio.run(scenario())


def test_hold_repeats_the_last_frame_before_the_fade_delay(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Moins de deux secondes sans trame : la sortie réémet la dernière à l'identique."""
    clock = FakeClock()
    session, output, _socket = _prepare_session(monkeypatch, clock)
    frame = bytes([33]) * UNIVERSE_SIZE

    async def scenario() -> None:
        await session.configure("open-dmx", "/dev/ttyUSB0")
        await session.ingest(frame)
        for _ in range(40 * 2 - 1):
            clock.value += ws.SEND_INTERVAL_SEC
            await session._tick()

    asyncio.run(scenario())

    assert len(output.frames) == 40 * 2 - 1
    assert all(sent == frame for sent in output.frames)
    assert output.closed is False


def test_stale_frame_fades_progressively_after_the_delay(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Au-delà du délai, l'univers s'éteint progressivement jusqu'au noir."""
    clock = FakeClock()
    session, output, _socket = _prepare_session(monkeypatch, clock)
    frame = bytes([200]) * UNIVERSE_SIZE

    async def scenario() -> None:
        await session.configure("open-dmx", "/dev/ttyUSB0")
        await session.ingest(frame)
        for _ in range(40 * 6):
            clock.value += ws.SEND_INTERVAL_SEC
            await session._tick()

    asyncio.run(scenario())

    assert output.frames[0] == frame
    stale = [sent[0] for sent in output.frames if sent != frame]
    assert len(stale) > 0
    assert all(later <= earlier for earlier, later in zip(stale, stale[1:], strict=False))
    assert stale[0] < 200
    assert stale[-1] == 0
    assert all(len(set(sent)) == 1 for sent in output.frames)
    assert output.closed is False


def test_fresh_frame_restores_full_values_after_fade(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Une nouvelle trame reçue après le fondu repart en pleine valeur."""
    clock = FakeClock()
    session, output, _socket = _prepare_session(monkeypatch, clock)
    frame = bytes([200]) * UNIVERSE_SIZE
    fresh = bytes([120]) * UNIVERSE_SIZE

    async def scenario() -> None:
        await session.configure("open-dmx", "/dev/ttyUSB0")
        await session.ingest(frame)
        for _ in range(40 * 4):
            clock.value += ws.SEND_INTERVAL_SEC
            await session._tick()
        await session.ingest(fresh)
        clock.value += ws.SEND_INTERVAL_SEC
        await session._tick()

    asyncio.run(scenario())

    assert output.frames[-1] == fresh


class BinaryRecordingSocket:
    """Socket minimal qui enregistre les trames binaires reçues."""

    def __init__(self) -> None:
        self.frames: list[bytes] = []

    async def send_bytes(self, frame: bytes) -> None:
        self.frames.append(bytes(frame))

    async def close(self) -> None:
        return None


def receive_binary_until(socket: Any, predicate: Any, tries: int = 80) -> bytes:
    """Lit les trames de prévisualisation jusqu'à celle qui satisfait le test.

    Le canal rejoue le dernier univers : plusieurs trames identiques peuvent
    précéder celle qu'on attend, sans que ce soit une anomalie.
    """
    for _ in range(tries):
        frame = socket.receive_bytes()
        if predicate(frame):
            return frame
    raise AssertionError("trame de prévisualisation attendue absente")


def test_preview_publishes_the_universe_sent_on_dmx(monkeypatch: pytest.MonkeyPatch) -> None:
    """Le simulateur reçoit exactement les octets que le show envoie au câble."""
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)
    frame = bytes((index * 7) % 256 for index in range(UNIVERSE_SIZE))

    with make_client() as client, client.websocket_connect("/ws/dmx") as dmx:
        configure(dmx)
        with client.websocket_connect("/ws/dmx-preview") as preview:
            dmx.send_bytes(frame)
            assert preview.receive_bytes() == frame


def test_preview_replays_the_last_universe_without_new_frames(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Entre deux réceptions, le canal continue d'envoyer le dernier univers."""
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)
    frame = bytes([21]) * UNIVERSE_SIZE

    with make_client() as client, client.websocket_connect("/ws/dmx") as dmx:
        configure(dmx)
        with client.websocket_connect("/ws/dmx-preview") as preview:
            dmx.send_bytes(frame)
            for _ in range(3):
                assert preview.receive_bytes() == frame


def test_preview_publishes_a_blackout(monkeypatch: pytest.MonkeyPatch) -> None:
    """Un blackout pousse 512 zéros : le simulateur s'éteint comme la salle."""
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as dmx:
        configure(dmx)
        with client.websocket_connect("/ws/dmx-preview") as preview:
            dmx.send_bytes(bytes([255]) * UNIVERSE_SIZE)
            assert preview.receive_bytes() == bytes([255]) * UNIVERSE_SIZE

            dmx.send_text(json.dumps({"type": "blackout"}))
            assert receive_binary_until(preview, lambda frame: frame == ZERO_FRAME) == ZERO_FRAME


def test_preview_ignores_a_wrong_length_frame(
    monkeypatch: pytest.MonkeyPatch, fresh_preview_hub: PreviewHub
) -> None:
    """Une trame de 511 octets ne remplace jamais le dernier univers publié."""
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as dmx:
        configure(dmx)
        dmx.send_bytes(bytes([1]) * 511)
        # Le serveur encaisse la trame sans lever, mais ne la publie pas.
        assert wait_until(lambda: fresh_preview_hub.snapshot() is None)
        assert fresh_preview_hub.snapshot() is None


def test_preview_client_cannot_write_the_universe(
    monkeypatch: pytest.MonkeyPatch, fresh_preview_hub: PreviewHub
) -> None:
    """Le canal de prévisualisation est en lecture seule, quoi qu'il reçoive."""
    output = FakeOutput()
    monkeypatch.setattr(protocols, "make_output", lambda _protocol, _device: output)
    frame = bytes([9]) * UNIVERSE_SIZE

    with make_client() as client, client.websocket_connect("/ws/dmx") as dmx:
        configure(dmx)
        dmx.send_bytes(frame)
        with client.websocket_connect("/ws/dmx-preview") as preview:
            preview.send_text(json.dumps({"type": "configure", "protocol": "open-dmx"}))
            preview.send_text(json.dumps({"type": "blackout"}))
            preview.send_bytes(bytes([255]) * UNIVERSE_SIZE)

            assert wait_until(lambda: fresh_preview_hub.snapshot() == frame)
            assert fresh_preview_hub.snapshot() == frame
            # La sortie continue de recevoir le show, pas les écritures du
            # simulateur : aucune trame pleine ne vient de la prévisualisation.
            assert wait_until(lambda: any(sent == frame for sent in output.frames))


def test_preview_pump_is_capped_at_twenty_frames_per_second() -> None:
    """Une seconde d'horloge ne peut pas produire plus de 20 trames."""
    clock = FakeClock()
    hub = PreviewHub()
    socket = BinaryRecordingSocket()
    session = ws.PreviewSession(socket, hub, clock=clock.monotonic)
    hub.publish(bytes([4]) * UNIVERSE_SIZE)

    async def scenario() -> None:
        # Mille appels en 1 ms simulent une boucle qui tournerait trop vite :
        # seul le plafond de période doit limiter les envois.
        for _ in range(1000):
            clock.value += 0.001
            await session._tick()

    asyncio.run(scenario())

    assert ws.PREVIEW_FPS == 20
    assert len(socket.frames) == 20
    assert all(len(frame) == UNIVERSE_SIZE for frame in socket.frames)


def test_preview_pump_stays_silent_without_a_universe() -> None:
    """Sans show, le canal n'envoie rien : le client garde son univers local."""
    clock = FakeClock()
    socket = BinaryRecordingSocket()
    session = ws.PreviewSession(socket, PreviewHub(), clock=clock.monotonic)

    async def scenario() -> None:
        for _ in range(100):
            clock.value += ws.PREVIEW_INTERVAL_SEC
            await session._tick()

    asyncio.run(scenario())

    assert socket.frames == []


def test_preview_hub_keeps_age_and_rejects_short_frames() -> None:
    hub = PreviewHub()
    assert hub.snapshot() is None
    assert hub.age_seconds(10.0) is None

    with pytest.raises(ValueError):
        hub.publish(bytes(511))

    hub.publish(bytes([8]) * UNIVERSE_SIZE)
    assert hub.snapshot() == bytes([8]) * UNIVERSE_SIZE
    assert hub.age_seconds(time.monotonic() + 2.0) >= 2.0


def test_hotplug_reconnecte_apres_rebranchement(
    monkeypatch: pytest.MonkeyPatch, fast_loop: None, fresh_preview_hub: PreviewHub
) -> None:
    """Débrancher le câble puis le rebrancher rallume la salle sans reconfigurer."""
    outputs: list[FakeOutput] = []
    plugged = {"on": True}

    def make_output(_protocol: str, _device: str) -> FakeOutput:
        if not plugged["on"]:
            raise protocols.DmxUnavailable(protocols.MESSAGE_NO_FTDI)
        output = FakeOutput()
        outputs.append(output)
        return output

    monkeypatch.setattr(protocols, "make_output", make_output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as socket:
        configure(socket)
        first_frame = bytes([7]) * UNIVERSE_SIZE
        socket.send_bytes(first_frame)
        assert wait_until(lambda: first_frame in outputs[0].frames)

        # Débranchement : l'écriture suivante signale la panne.
        plugged["on"] = False
        outputs[0].report_error = "câble débranché"
        status = receive_status_until(
            socket,
            lambda entry: entry["connected"] is False and "câble débranché" in entry["error"],
        )
        assert status["connected"] is False

        # Le client continue d'envoyer : la dernière trame doit repartir au retour.
        second_frame = bytes([8]) * UNIVERSE_SIZE
        socket.send_bytes(second_frame)

        plugged["on"] = True
        restored = receive_status_until(
            socket,
            lambda entry: entry["connected"] is True and entry["error"] == "",
            timeout=5.0,
        )
        assert restored["connected"] is True
        assert wait_until(
            lambda: len(outputs) >= 2 and second_frame in outputs[1].frames, timeout=3.0
        )


def test_hotplug_ouvre_automatiquement_une_interface_presente_plus_tard(
    monkeypatch: pytest.MonkeyPatch, fast_loop: None, fresh_preview_hub: PreviewHub
) -> None:
    """Interface absente au démarrage : la session la reprend dès son apparition."""
    outputs: list[FakeOutput] = []
    plugged = {"on": False}

    def make_output(_protocol: str, _device: str) -> FakeOutput:
        if not plugged["on"]:
            raise protocols.DmxUnavailable(protocols.MESSAGE_NO_FTDI)
        output = FakeOutput()
        outputs.append(output)
        return output

    monkeypatch.setattr(protocols, "make_output", make_output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as socket:
        status = configure(socket)
        assert status["connected"] is False
        assert status["error"] == protocols.MESSAGE_NO_FTDI

        plugged["on"] = True
        restored = receive_status_until(
            socket,
            lambda entry: entry["connected"] is True and entry["error"] == "",
            timeout=5.0,
        )
        assert restored["connected"] is True
        frame = bytes([5]) * UNIVERSE_SIZE
        socket.send_bytes(frame)
        assert wait_until(lambda: outputs and frame in outputs[0].frames, timeout=3.0)


def test_hotplug_suit_le_port_qui_change_de_nom(
    monkeypatch: pytest.MonkeyPatch, fast_loop: None, fresh_preview_hub: PreviewHub
) -> None:
    """Un port /dev/ttyUSB0 disparu est retrouvé sur /dev/ttyUSB1 après rebranchement."""
    outputs: list[FakeOutput] = []
    monkeypatch.setattr(protocols, "detect_device", lambda: "/dev/ttyUSB1")

    def make_output(_protocol: str, device: str) -> FakeOutput:
        if device != "/dev/ttyUSB1":
            raise protocols.DmxUnavailable(f"ouverture de {device} impossible")
        output = FakeOutput()
        outputs.append(output)
        return output

    monkeypatch.setattr(protocols, "make_output", make_output)

    with make_client() as client, client.websocket_connect("/ws/dmx") as socket:
        status = configure(socket, device="/dev/ttyUSB0")
        assert status["connected"] is True
        assert status["device"] == "/dev/ttyUSB1"
        assert outputs

