"""Relais du canal de contrôle entre appareils.

Le tableau de bord et l'écran de show vivent normalement dans le même
navigateur, où `BroadcastChannel` suffit. Depuis un téléphone, il n'y a plus de
canal local : ce relais relaie les messages de contrôle tels quels entre toutes
les pages connectées, sans les interpréter.

Un client n'entend jamais ses propres messages (il les a déjà appliqués
localement) : le relais exclut l'expéditeur de la diffusion.

Modèle d'accès :

- un client de la boucle locale (dashboard et show sur la même machine) ouvre
  `/api/control` sans jeton ;
- un client du réseau local doit envoyer le jeton de session dans une première
  trame `{"type": "auth", "token": "..."}` avant tout message de contrôle ;
- une adresse publique est toujours refusée, même avec le jeton ;
- `/api/remote` partage le relais mais accepte le jeton en en-tête porteur pour
  les clients qui ne parlent pas le protocole de trame. Sans jeton configuré,
  la route n'existe pas.
"""

from __future__ import annotations

import asyncio
import json
import secrets
import time

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse

from .remote_access import (
    effective_client_host,
    is_local_network_address,
    is_loopback_client,
    is_public_request,
    websocket_origin_allowed,
)

# Un message porte au plus une analyse complète (courbes comprises) : quelques
# centaines de kilo-octets. Au-delà, c'est une anomalie, on l'ignore.
MAX_MESSAGE_CHARS = 4_000_000

# Code de fermeture « policy violation » pour un client sans jeton valide.
REMOTE_CLOSE_CODE = 1008

# Un client réseau dispose de ce délai pour présenter son jeton.
AUTH_TIMEOUT_SEC = 5.0


def _bearer_token(header: str | None) -> str | None:
    """Extrait un jeton d'un en-tête `Authorization: Bearer <jeton>`."""
    if header is None:
        return None
    scheme, separator, value = header.partition(" ")
    if separator == "" or scheme.lower() != "bearer":
        return None
    token = value.strip()
    return token or None


def _authorized(header: str | None, expected: str) -> bool:
    """Compare un jeton en temps constant, sans jamais révéler sa valeur."""
    provided = _bearer_token(header)
    if provided is None:
        return False
    return secrets.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))


def _frame_token(text: str) -> str | None:
    """Jeton d'une trame d'authentification, `None` pour tout autre message."""
    try:
        payload = json.loads(text)
    except (json.JSONDecodeError, TypeError, ValueError):
        return None
    if not isinstance(payload, dict) or payload.get("type") != "auth":
        return None
    token = payload.get("token")
    return token if isinstance(token, str) else None


def _authorized_frame(text: str, expected: str) -> bool:
    provided = _frame_token(text)
    if provided is None:
        return False
    return secrets.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))


class ControlRelay:
    """Diffusion en étoile des messages de contrôle, sans état applicatif."""

    def __init__(self) -> None:
        self._clients: set[WebSocket] = set()
        self._lock = asyncio.Lock()

    @property
    def client_count(self) -> int:
        return len(self._clients)

    async def join(self, websocket: WebSocket) -> None:
        async with self._lock:
            self._clients.add(websocket)

    async def leave(self, websocket: WebSocket) -> None:
        async with self._lock:
            self._clients.discard(websocket)

    async def broadcast(self, sender: WebSocket, text: str) -> None:
        async with self._lock:
            targets = [client for client in self._clients if client is not sender]
        dead: list[WebSocket] = []
        for client in targets:
            try:
                await client.send_text(text)
            except Exception:  # noqa: BLE001 - un client parti ne doit pas bloquer les autres
                dead.append(client)
        if dead:
            async with self._lock:
                for client in dead:
                    self._clients.discard(client)


def _client_host(websocket: WebSocket) -> str | None:
    client = websocket.client
    direct = client.host if client is not None else None
    return effective_client_host(direct, websocket.headers.get("x-forwarded-for"))


def attach_control_relay(
    app: FastAPI, remote_token: str | None = None, public_url: str = ""
) -> ControlRelay:
    """Ajoute le relais de contrôle à une application.

    `/api/control` est toujours présent. Un client non loopback y est admis
    seulement après authentification par trame. `/api/remote` et
    `/api/remote/health` ne sont ajoutés que si `remote_token` est renseigné.
    """
    relay = ControlRelay()
    token = (remote_token or "").strip()

    async def pump(websocket: WebSocket) -> None:
        """Diffuse les messages d'un client déjà accepté."""
        await relay.join(websocket)
        try:
            while True:
                text = await websocket.receive_text()
                if len(text) > MAX_MESSAGE_CHARS:
                    continue
                # Une trame d'authentification n'est jamais un message de
                # contrôle : un proxy local peut la laisser passer après
                # l'avoir déjà authentifiée, on ne la rediffuse pas.
                if _frame_token(text) is not None:
                    continue
                try:
                    control = json.loads(text)
                except (json.JSONDecodeError, TypeError, ValueError):
                    control = None
                if isinstance(control, dict) and control.get("type") == "ping":
                    await websocket.send_text(
                        json.dumps({"type": "pong", "at": time.time()}, ensure_ascii=False)
                    )
                    continue
                await relay.broadcast(websocket, text)
        except WebSocketDisconnect:
            pass
        finally:
            await relay.leave(websocket)

    async def authenticate_frame(websocket: WebSocket) -> bool:
        """Attend et vérifie la première trame, sans la diffuser."""
        try:
            text = await asyncio.wait_for(websocket.receive_text(), timeout=AUTH_TIMEOUT_SEC)
        except (TimeoutError, WebSocketDisconnect):
            return False
        return _authorized_frame(text, token)

    @app.websocket("/api/control")
    async def control_socket(websocket: WebSocket) -> None:
        if not websocket_origin_allowed(websocket, public_url):
            await websocket.close(code=REMOTE_CLOSE_CODE)
            return
        host = _client_host(websocket)
        public = is_public_request(websocket.headers)
        if not public and is_loopback_client(host):
            await websocket.accept()
            await pump(websocket)
            return
        if token == "" or (not public and not is_local_network_address(host)):
            await websocket.close(code=REMOTE_CLOSE_CODE)
            return
        await websocket.accept()
        if not await authenticate_frame(websocket):
            await websocket.close(code=REMOTE_CLOSE_CODE)
            return
        await pump(websocket)

    if token:

        @app.websocket("/api/remote")
        async def remote_socket(websocket: WebSocket) -> None:
            if not websocket_origin_allowed(websocket, public_url):
                await websocket.close(code=REMOTE_CLOSE_CODE)
                return
            # Le canal de contrôle reste réservé à l'opérateur : un jeton
            # invité ne doit jamais pouvoir changer la lumière ou le show.
            if not _authorized(websocket.headers.get("authorization"), token):
                await websocket.close(code=REMOTE_CLOSE_CODE)
                return
            await websocket.accept()
            await pump(websocket)

        @app.get("/api/remote/health")
        async def remote_health(request: Request) -> JSONResponse:
            if not _authorized(request.headers.get("authorization"), token):
                return JSONResponse(status_code=403, content={"ok": False})
            return JSONResponse(content={"ok": True})

    return relay
