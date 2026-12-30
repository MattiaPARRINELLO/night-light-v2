"""Relais du canal de contrôle entre appareils.

Le téléphone et l'écran de projection ne partagent pas de `BroadcastChannel` :
ce relais WebSocket est le seul pont. Ces tests vérifient la diffusion croisée
et le rejet des messages démesurés.
"""

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from server.relay import MAX_MESSAGE_CHARS, REMOTE_CLOSE_CODE, attach_control_relay


def make_client() -> TestClient:
    app = FastAPI()
    attach_control_relay(app)
    # Le client vient de la boucle locale : c'est le dashboard ou le show.
    return TestClient(app, client=("127.0.0.1", 50000))


def make_remote_client(token: str = "jeton-de-session", host: str = "192.168.1.20") -> TestClient:
    app = FastAPI()
    attach_control_relay(app, token)
    return TestClient(app, client=(host, 50000))


def test_relay_broadcasts_between_two_clients() -> None:
    with (
        make_client() as client,
        client.websocket_connect("/api/control") as phone,
        client.websocket_connect("/api/control") as ecran,
    ):
        phone.send_text('{"type":"set-effect"}')
        assert ecran.receive_text() == '{"type":"set-effect"}'

        ecran.send_text('{"type":"state"}')
        assert phone.receive_text() == '{"type":"state"}'


def test_relay_ignores_oversized_messages() -> None:
    with (
        make_client() as client,
        client.websocket_connect("/api/control") as phone,
        client.websocket_connect("/api/control") as ecran,
    ):
        phone.send_text("x" * (MAX_MESSAGE_CHARS + 1))
        phone.send_text('{"ok":true}')
        assert ecran.receive_text() == '{"ok":true}'


def test_relay_repond_au_ping_sans_le_diffuser() -> None:
    with (
        make_client() as client,
        client.websocket_connect("/api/control") as phone,
        client.websocket_connect("/api/control") as ecran,
    ):
        phone.send_text('{"type":"ping"}')
        pong = phone.receive_json()
        assert pong["type"] == "pong"
        phone.send_text('{"type":"state"}')
        assert ecran.receive_json() == {"type": "state"}


def test_relay_survives_a_departure() -> None:
    with make_client() as client, client.websocket_connect("/api/control") as phone:
        with client.websocket_connect("/api/control") as ecran:
            phone.send_text('{"first":1}')
            assert ecran.receive_text() == '{"first":1}'
        # L'écran est parti ; un nouveau client doit pouvoir se brancher.
        with client.websocket_connect("/api/control") as nouveau:
            phone.send_text('{"second":2}')
            assert nouveau.receive_text() == '{"second":2}'


def test_client_reseau_sans_jeton_refuse() -> None:
    client = make_remote_client()
    with (
        client.websocket_connect("/api/control") as phone,
        pytest.raises(WebSocketDisconnect) as closed,
    ):
        # Une trame ordinaire ne vaut pas authentification : la première trame
        # doit porter le jeton, jamais un message de contrôle.
        phone.send_text('{"command":{"type":"hello"}}')
        phone.receive_text()
    assert closed.value.code == REMOTE_CLOSE_CODE


def test_client_reseau_avec_jeton_accepte() -> None:
    app = FastAPI()
    attach_control_relay(app, "jeton-de-session")
    with (
        TestClient(app, client=("127.0.0.1", 50000)) as local,
        TestClient(app, client=("192.168.1.20", 50000)) as reseau,
        local.websocket_connect("/api/control") as ecran,
        reseau.websocket_connect("/api/control") as phone,
    ):
        phone.send_text('{"type":"auth","token":"jeton-de-session"}')
        phone.send_text('{"state":{"mode":"live"}}')
        assert ecran.receive_text() == '{"state":{"mode":"live"}}'


def test_client_public_refuse_meme_avec_le_jeton() -> None:
    client = make_remote_client(host="8.8.8.8")
    with pytest.raises(WebSocketDisconnect), client.websocket_connect("/api/control"):
        pass


def test_client_derriere_proxy_local_sans_jeton_refuse() -> None:
    # Vite se connecte depuis 127.0.0.1 : c'est X-Forwarded-For qui porte
    # l'adresse du téléphone, et elle exige le jeton.
    app = FastAPI()
    attach_control_relay(app, "jeton-de-session")
    client = TestClient(app, client=("127.0.0.1", 50000))
    with (
        client.websocket_connect(
            "/api/control", headers={"x-forwarded-for": "192.168.1.20"}
        ) as phone,
        pytest.raises(WebSocketDisconnect) as closed,
    ):
        phone.send_text('{"command":{"type":"hello"}}')
        phone.receive_text()
    assert closed.value.code == REMOTE_CLOSE_CODE


def test_tunnel_public_exige_le_jeton_operateur_sur_control() -> None:
    # Le proxy public pousse depuis la boucle locale : sans l'en-tête public,
    # le serveur croirait à un dashboard local. Avec l'en-tête, le jeton
    # opérateur est obligatoire et un jeton invité est refusé.
    app = FastAPI()
    attach_control_relay(app, "operateur")
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        with client.websocket_connect(
            "/api/control", headers={"x-nightlight-public": "1"}
        ) as socket_ws:
            socket_ws.send_text('{"type":"auth","token":"invite"}')
            with pytest.raises(WebSocketDisconnect):
                socket_ws.receive_text()
        with client.websocket_connect(
            "/api/control", headers={"x-nightlight-public": "1"}
        ) as socket_ws:
            socket_ws.send_text('{"type":"auth","token":"operateur"}')
            socket_ws.send_text('{"hello":1}')
        response = client.get(
            "/api/remote/health",
            headers={"x-nightlight-public": "1", "Authorization": "Bearer invite"},
        )
        assert response.status_code == 403
        assert (
            client.get(
                "/api/remote/health", headers={"Authorization": "Bearer operateur"}
            ).status_code
            == 200
        )
