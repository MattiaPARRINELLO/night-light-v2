"""Accès distant protégé par jeton au relais de contrôle.

`/api/remote` partage le relais de `/api/control` mais n'accepte que les clients
porteurs du jeton `NIGHTLIGHT_REMOTE_TOKEN`. Sans jeton configuré, la route
n'existe pas : l'application native Android ne peut pas ouvrir le reste de
l'API par ce chemin.
"""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from server.relay import attach_control_relay

TOKEN = "jeton-distant-de-test"


def make_client(token: str | None = TOKEN) -> TestClient:
    app = FastAPI()
    attach_control_relay(app, token)
    # Le démon tourne sur la machine du show : c'est un client local.
    return TestClient(app, client=("127.0.0.1", 50000))


def bearer(token: str = TOKEN) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_sans_jeton_configure_aucune_route_distante() -> None:
    with make_client(token=None) as client:
        assert client.get("/api/remote/health").status_code == 404
        with pytest.raises(WebSocketDisconnect), client.websocket_connect("/api/remote"):
            pass


def test_health_refuse_un_mauvais_jeton() -> None:
    with make_client() as client:
        response = client.get("/api/remote/health", headers=bearer("mauvais"))
        assert response.status_code == 403
        assert response.json() == {"ok": False}
        assert TOKEN not in response.text


def test_health_refuse_sans_jeton() -> None:
    with make_client() as client:
        response = client.get("/api/remote/health")
        assert response.status_code == 403
        assert response.json() == {"ok": False}
        assert TOKEN not in response.text


def test_health_accepte_le_bon_jeton() -> None:
    with make_client() as client:
        response = client.get("/api/remote/health", headers=bearer())
        assert response.status_code == 200
        assert response.json() == {"ok": True}
        assert TOKEN not in response.text


def test_websocket_refuse_sans_jeton() -> None:
    with (
        make_client() as client,
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect("/api/remote"),
    ):
        pass


def test_websocket_refuse_un_mauvais_jeton() -> None:
    with (
        make_client() as client,
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect("/api/remote", headers=bearer("mauvais")),
    ):
        pass


def test_websocket_accepte_le_bon_jeton() -> None:
    with make_client() as client, client.websocket_connect("/api/remote", headers=bearer()):
        pass


def test_diffusion_croisee_entre_control_et_remote() -> None:
    with (
        make_client() as client,
        client.websocket_connect("/api/control") as local,
        client.websocket_connect("/api/remote", headers=bearer()) as distant,
    ):
        commande = '{"command":{"type":"dmx-preset","id":"preset-1"}}'
        distant.send_text(commande)
        assert local.receive_text() == commande

        etat = '{"state":{"mode":"live"}}'
        local.send_text(etat)
        assert distant.receive_text() == etat
