"""Relais du canal de contrôle entre appareils.

Le tableau de bord et l'écran de show vivent normalement dans le même
navigateur, où `BroadcastChannel` suffit. Depuis un téléphone, il n'y a plus de
canal local : ce relais relaie les messages de contrôle tels quels entre toutes
les pages connectées, sans les interpréter.

Un client n'entend jamais ses propres messages (il les a déjà appliqués
localement) : le relais exclut l'expéditeur de la diffusion.

`/api/control` reste ouvert au réseau local sans authentification. `/api/remote`
partage le même relais mais exige un jeton porteur : il ouvre l'application
native Android au contrôle sans exposer le reste de l'API. Sans jeton configuré,
la route n'existe pas et rien n'est diffusé.
"""

from __future__ import annotations

import asyncio
import secrets

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse

# Un message porte au plus une analyse complète (courbes comprises) : quelques
# centaines de kilo-octets. Au-delà, c'est une anomalie, on l'ignore.
MAX_MESSAGE_CHARS = 4_000_000

# Code de fermeture « policy violation » pour un client sans jeton valide.
REMOTE_CLOSE_CODE = 1008


def _bearer_token(header: str | None) -> str | None:
    """Extrait le jeton d'un en-tête `Authorization: Bearer <jeton>`."""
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
    return secrets.compare_digest(provided, expected)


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


def attach_control_relay(app: FastAPI, remote_token: str | None = None) -> ControlRelay:
    """Ajoute le relais de contrôle à une application.

    `/api/control` est toujours présent. `/api/remote` et `/api/remote/health`
    ne sont ajoutés que si `remote_token` est renseigné : sans jeton, l'accès
    distant n'existe pas.
    """
    relay = ControlRelay()

    async def serve(websocket: WebSocket) -> None:
        await websocket.accept()
        await relay.join(websocket)
        try:
            while True:
                text = await websocket.receive_text()
                if len(text) > MAX_MESSAGE_CHARS:
                    continue
                await relay.broadcast(websocket, text)
        except WebSocketDisconnect:
            pass
        finally:
            await relay.leave(websocket)

    @app.websocket("/api/control")
    async def control_socket(websocket: WebSocket) -> None:
        await serve(websocket)

    token = (remote_token or "").strip()
    if token:

        @app.websocket("/api/remote")
        async def remote_socket(websocket: WebSocket) -> None:
            if not _authorized(websocket.headers.get("authorization"), token):
                await websocket.close(code=REMOTE_CLOSE_CODE)
                return
            await serve(websocket)

        @app.get("/api/remote/health")
        async def remote_health(request: Request) -> JSONResponse:
            if not _authorized(request.headers.get("authorization"), token):
                return JSONResponse(status_code=403, content={"ok": False})
            return JSONResponse(content={"ok": True})

    return relay
