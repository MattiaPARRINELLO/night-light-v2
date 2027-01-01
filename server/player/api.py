"""API REST et WebSocket de la file d'attente du lecteur.

La boucle locale est autorisée sans jeton ; un client du réseau local doit
présenter `Authorization: Bearer <jeton>` en REST et une première trame
`{"type": "auth", "token": "<jeton>"}` en WebSocket ; une adresse publique est
toujours refusée. La diffusion WebSocket compare `manager.revision` toutes les
0,2 seconde, sans callback inter-thread dans le manager.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import os
import secrets
import time
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

from fastapi import Depends, FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect

from ..remote_access import (
    client_role,
    effective_client_host,
    is_local_network_address,
    is_loopback_client,
    is_public_request,
    websocket_origin_allowed,
)
from .covers import allowed_cover_url
from .deezer_account import (
    DeezerAccountError,
    list_playlists,
    playlist_all_tracks,
    playlist_tracks,
    proxy_cover_url,
)
from .radio import radio_tracks
from .search import (
    SEARCH_LIMIT,
    deezer_collection_tracks,
    discover_items,
    search_deezer_collection,
    search_deezer_tracks,
)

REMOTE_CLOSE_CODE = 1008
AUTH_TIMEOUT_SEC = 2.0
# Plafond de connexions simultanées au canal de file, authentifications en
# cours comprises : un invité ne doit pas pouvoir saturer le serveur.
MAX_PLAYER_SOCKETS = 64
# Garde-fous des invités : la soirée reste fluide et chacun a sa place.
GUEST_MAX_PENDING = 5
GUEST_MAX_BULK = 5
GUEST_QUEUE_CAP = 30
GUEST_ADD_INTERVAL_SEC = 15.0
GUEST_MAX_TRACK_DURATION_SEC = 600.0
OWN_CANCEL_WINDOW_SEC = 60.0
# Tailles maximales des champs et du corps JSON : une file ne doit jamais
# absorber de méga-chaînes ni un JSON démesuré.
MAX_TITLE_LEN = 300
MAX_ARTIST_LEN = 300
MAX_ALBUM_LEN = 300
MAX_PATH_LEN = 1024
MAX_URL_LEN = 2048
MAX_IDENTIFIER_LEN = 128
MAX_JSON_BODY_BYTES = 2 * 1024 * 1024
GUEST_MAX_JSON_BODY_BYTES = 64 * 1024
MAX_TRACK_DURATION_SEC = 24 * 3600.0
OWNER_HEADER = "x-nightlight-owner"
BROADCAST_INTERVAL_SEC = 0.2
FRAME_INTERVAL_SEC = 0.033
PING_INTERVAL_SEC = 10.0


def _bearer_token(header: str | None) -> str | None:
    if header is None:
        return None
    scheme, separator, value = header.partition(" ")
    if separator == "" or scheme.lower() != "bearer":
        return None
    token = value.strip()
    return token or None


def _frame_token(text: str) -> str | None:
    try:
        payload = json.loads(text)
    except (json.JSONDecodeError, TypeError, ValueError):
        return None
    if not isinstance(payload, dict) or payload.get("type") != "auth":
        return None
    token = payload.get("token")
    return token if isinstance(token, str) else None


def _frame_authorized(text: str, expected: str) -> bool:
    provided = _frame_token(text)
    if provided is None:
        return False
    return secrets.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))


def _frame_authorized_any(text: str, expected: tuple[str, ...]) -> bool:
    provided = _frame_token(text)
    if provided is None:
        return False
    return any(
        secrets.compare_digest(provided.encode("utf-8"), value.encode("utf-8"))
        for value in expected
        if value
    )


def _request_host(request: Request) -> str | None:
    direct = request.client.host if request.client is not None else None
    return effective_client_host(direct, request.headers.get("x-forwarded-for"))


def _websocket_host(websocket: WebSocket) -> str | None:
    direct = websocket.client.host if websocket.client is not None else None
    return effective_client_host(direct, websocket.headers.get("x-forwarded-for"))


def _required_text(
    value: Any, message: str, *, label: str = "champ", max_len: int | None = None
) -> str:
    if not isinstance(value, str) or not value.strip():
        raise HTTPException(status_code=400, detail=message)
    cleaned = value.strip()
    if max_len is not None and len(cleaned) > max_len:
        raise HTTPException(
            status_code=400, detail=f"Le champ {label} dépasse {max_len} caractères."
        )
    return cleaned


def _optional_text_field(value: Any, label: str, *, max_len: int | None = None) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise HTTPException(status_code=400, detail=f"Le champ {label} doit être un texte.")
    cleaned = value.strip()
    if max_len is not None and len(cleaned) > max_len:
        raise HTTPException(
            status_code=400, detail=f"Le champ {label} dépasse {max_len} caractères."
        )
    return cleaned


def _optional_identifier(value: Any, label: str, *, max_len: int | None = None) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise HTTPException(status_code=400, detail=f"Le champ {label} doit être un texte.")
    cleaned = value.strip()
    if max_len is not None and len(cleaned) > max_len:
        raise HTTPException(
            status_code=400, detail=f"Le champ {label} dépasse {max_len} caractères."
        )
    return cleaned or None


def _duration_field(value: Any) -> float:
    if value is None:
        return 0.0
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise HTTPException(status_code=400, detail="durationSec invalide.")
    number = float(value)
    if not math.isfinite(number) or number < 0 or number > MAX_TRACK_DURATION_SEC:
        raise HTTPException(status_code=400, detail="durationSec invalide.")
    return number


def _guest_cover_url(value: str | None) -> str | None:
    """Restreint la pochette d'un invité aux URLs du proxy serveur ou au CDN Deezer."""
    if value is None:
        return None
    cleaned = value.strip()
    if cleaned == "":
        return None
    if cleaned.startswith("/api/library/cover?"):
        path = parse_qs(urlsplit(cleaned).query).get("path", [""])[0].strip()
        if (
            path
            and len(path) <= MAX_PATH_LEN
            and not path.startswith("/")
            and ".." not in path.replace("\\", "/").split("/")
        ):
            return cleaned
        raise HTTPException(status_code=400, detail="URL de pochette non autorisée.")
    if cleaned.startswith("/api/player/cover?"):
        target = parse_qs(urlsplit(cleaned).query).get("url", [""])[0]
        if target and allowed_cover_url(target):
            return cleaned
        raise HTTPException(status_code=400, detail="URL de pochette non autorisée.")
    if allowed_cover_url(cleaned):
        proxied = proxy_cover_url(cleaned)
        if proxied is not None and len(proxied) <= MAX_URL_LEN:
            return proxied
    raise HTTPException(status_code=400, detail="URL de pochette non autorisée.")


async def _read_body(request: Request) -> dict[str, Any]:
    role = getattr(request.state, "player_role", "operator")
    limit = GUEST_MAX_JSON_BODY_BYTES if role == "guest" else MAX_JSON_BODY_BYTES
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            if int(declared) > limit:
                raise HTTPException(status_code=413, detail="Corps JSON trop volumineux.")
        except ValueError:
            pass
    chunks: list[bytes] = []
    total = 0
    try:
        async for chunk in request.stream():
            total += len(chunk)
            if total > limit:
                raise HTTPException(status_code=413, detail="Corps JSON trop volumineux.")
            chunks.append(chunk)
    except HTTPException:
        raise
    except Exception:  # noqa: BLE001 - flux illisible
        raise HTTPException(status_code=400, detail="Corps JSON invalide.") from None
    try:
        payload = json.loads(b"".join(chunks).decode("utf-8"))
    except Exception:  # noqa: BLE001 - tout JSON illisible est un corps invalide
        raise HTTPException(status_code=400, detail="Corps JSON invalide.") from None
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Objet JSON attendu.")
    return payload


def _added_by_field(value: Any) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise HTTPException(status_code=400, detail="Le champ addedBy doit être un texte.")
    return value.strip()[:40]


def _entry_fields(payload: dict[str, Any]) -> dict[str, Any]:
    source = payload.get("source")
    if source not in ("library", "deezer"):
        raise HTTPException(status_code=400, detail="Source inconnue.")
    title = _required_text(
        payload.get("title"), "Le titre est obligatoire.", label="title", max_len=MAX_TITLE_LEN
    )
    artist = _optional_text_field(payload.get("artist"), "artist", max_len=MAX_ARTIST_LEN)
    album = _optional_text_field(payload.get("album"), "album", max_len=MAX_ALBUM_LEN)
    duration = _duration_field(payload.get("durationSec"))
    cover_url = _optional_identifier(payload.get("coverUrl"), "coverUrl", max_len=MAX_URL_LEN)
    preview_url = _optional_identifier(payload.get("previewUrl"), "previewUrl", max_len=MAX_URL_LEN)
    added_by = _added_by_field(payload.get("addedBy"))
    if source == "library":
        path = _required_text(
            payload.get("path"),
            "Le chemin est obligatoire.",
            label="path",
            max_len=MAX_PATH_LEN,
        )
        return {
            "source": "library",
            "path": path,
            "title": title,
            "artist": artist,
            "album": album,
            "duration_sec": duration,
            "cover_url": cover_url,
            "preview_url": preview_url,
            "added_by": added_by,
        }
    return {
        "source": "deezer",
        "title": title,
        "artist": artist,
        "album": album,
        "duration_sec": duration,
        "deezer_id": _optional_identifier(
            payload.get("deezerId"), "deezerId", max_len=MAX_IDENTIFIER_LEN
        ),
        "isrc": _optional_identifier(payload.get("isrc"), "isrc", max_len=MAX_IDENTIFIER_LEN),
        "cover_url": cover_url,
        "preview_url": preview_url,
        "added_by": added_by,
    }


def attach_player_api(
    app: FastAPI,
    manager: Any,
    token: str | None = None,
    guest_token: str | None = None,
    public_url: str = "",
) -> None:
    secret = (token or "").strip()
    guest_secret = (guest_token or "").strip()
    clients: set[WebSocket] = set()
    frame_clients: set[WebSocket] = set()
    clients_lock = asyncio.Lock()
    pending_connections = 0
    broadcast_task: dict[str, asyncio.Task[None] | None] = {"task": None}

    def role_for(request: Request) -> str | None:
        """« operator », « guest » ou None selon l'origine et le porteur."""
        direct = request.client.host if request.client is not None else None
        return client_role(request.headers, direct, secret, guest_secret)

    def require_access(request: Request) -> None:
        role = role_for(request)
        if role is None:
            raise HTTPException(status_code=403, detail="Accès refusé.")
        request.state.player_role = role

    def require_operator(request: Request) -> None:
        role = role_for(request)
        if role is None:
            raise HTTPException(status_code=403, detail="Accès refusé.")
        if role != "operator":
            raise HTTPException(status_code=403, detail="Réservé à l'opérateur.")
        request.state.player_role = role

    guest_last_add: dict[str, float] = {}
    blocked_owners: set[str] = set()
    policy_path = Path(manager.settings.data_dir) / "player-guest-policy.json"

    def load_guest_policy() -> None:
        try:
            raw = json.loads(policy_path.read_text(encoding="utf-8"))
        except (OSError, ValueError, TypeError):
            return
        if not isinstance(raw, dict):
            return
        blocked = raw.get("blocked")
        if isinstance(blocked, list):
            blocked_owners.update(item for item in blocked if isinstance(item, str))
        recent = raw.get("lastAdd")
        if isinstance(recent, dict):
            for key, value in recent.items():
                if isinstance(key, str) and isinstance(value, (int, float)):
                    guest_last_add[key] = float(value)

    def save_guest_policy() -> None:
        payload = {"blocked": sorted(blocked_owners), "lastAdd": guest_last_add}
        try:
            policy_path.parent.mkdir(parents=True, exist_ok=True)
            temporary = policy_path.with_suffix(".tmp")
            temporary.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            temporary.replace(policy_path)
        except OSError:
            pass

    load_guest_policy()

    def owner_id(request: Request) -> str | None:
        value = request.headers.get(OWNER_HEADER, "").strip()
        if value == "" or len(value) > 80:
            return None
        return value

    def owner_tag(owner: str | None) -> str:
        if not owner:
            return ""
        return hashlib.sha256(owner.encode("utf-8")).hexdigest()[:16]

    def check_guest_add(request: Request, entries: list[dict[str, Any]]) -> str | None:
        """Vérifie rate limit, quota, plafond de file et durée pour un invité."""
        if getattr(request.state, "player_role", "") != "guest":
            return None
        owner = owner_id(request)
        if owner is None:
            raise HTTPException(status_code=400, detail="Identifiant d'appareil manquant.")
        if owner in blocked_owners:
            raise HTTPException(status_code=403, detail="Cet appareil a été bloqué.")
        now = time.monotonic()
        last = guest_last_add.get(owner)
        if last is not None and now - last < GUEST_ADD_INTERVAL_SEC:
            wait = max(1, int(GUEST_ADD_INTERVAL_SEC - (now - last)))
            raise HTTPException(status_code=429, detail=f"Doucement : réessaie dans {wait} s.")
        for entry in entries:
            entry["cover_url"] = _guest_cover_url(entry.get("cover_url"))
        if any(
            entry["duration_sec"] > GUEST_MAX_TRACK_DURATION_SEC and entry["duration_sec"] > 0
            for entry in entries
        ):
            raise HTTPException(
                status_code=400, detail="Morceau trop long pour un ajout invité (10 min max)."
            )
        if len(entries) > GUEST_MAX_BULK:
            raise HTTPException(
                status_code=400, detail=f"{GUEST_MAX_BULK} morceaux maximum par ajout."
            )
        pending = manager.owner_queue_count(owner)
        if pending + len(entries) > GUEST_MAX_PENDING:
            raise HTTPException(
                status_code=429,
                detail=f"Tu as déjà {pending} morceau(x) en attente (maximum {GUEST_MAX_PENDING}).",
            )
        if len(manager.snapshot()["queue"]) + len(entries) > GUEST_QUEUE_CAP:
            raise HTTPException(
                status_code=429,
                detail="La file est pleine, réessaie quand quelques morceaux seront passés.",
            )
        return owner

    async def broadcast(text: str, *, frames_only: bool = False) -> None:
        async with clients_lock:
            targets = list(frame_clients if frames_only else clients)
        dead: list[WebSocket] = []
        for client in targets:
            try:
                await client.send_text(text)
            except Exception:  # noqa: BLE001 - un socket mort ne casse pas la boucle
                dead.append(client)
        if dead:
            async with clients_lock:
                for client in dead:
                    clients.discard(client)
                    frame_clients.discard(client)

    async def broadcast_loop() -> None:
        last_revision = manager.revision
        last_content_revision = manager.content_revision
        last_emit = time.monotonic()
        while True:
            has_frames = bool(frame_clients)
            await asyncio.sleep(FRAME_INTERVAL_SEC if has_frames else BROADCAST_INTERVAL_SEC)
            if has_frames:
                await broadcast('{"type":"frame"}', frames_only=True)
            now = time.monotonic()
            revision = manager.revision
            if revision != last_revision:
                last_revision = revision
                content_revision = manager.content_revision
                if content_revision != last_content_revision:
                    last_content_revision = content_revision
                    message = json.dumps(
                        {"type": "state", "state": manager.snapshot()}, ensure_ascii=False
                    )
                else:
                    update = manager.playback_update()
                    message = json.dumps(
                        {
                            "type": "playback",
                            "revision": update["revision"],
                            "playback": update["playback"],
                            "updatedAt": update["updatedAt"],
                        },
                        ensure_ascii=False,
                    )
                await broadcast(message)
                last_emit = now
            elif now - last_emit >= PING_INTERVAL_SEC:
                last_emit = now
                message = json.dumps({"type": "ping", "at": time.time()}, ensure_ascii=False)
                await broadcast(message)

    def ensure_broadcast_task() -> None:
        task = broadcast_task["task"]
        if task is not None and not task.done():
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        broadcast_task["task"] = loop.create_task(broadcast_loop())

    async def stop_broadcast_task() -> None:
        task = broadcast_task["task"]
        broadcast_task["task"] = None
        if task is not None and not task.done():
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    original_lifespan = app.router.lifespan_context

    @asynccontextmanager
    async def player_lifespan(scope_app: Any) -> Any:
        ensure_broadcast_task()
        try:
            async with original_lifespan(scope_app) as maybe_state:
                yield maybe_state
        finally:
            await stop_broadcast_task()

    app.router.lifespan_context = player_lifespan

    radio_state: dict[str, Any] = {"pending": False, "task": None}

    async def fill_radio(entry: Any, play: bool) -> None:
        try:
            context = manager.recommendation_context()
            tracks = await asyncio.to_thread(
                radio_tracks,
                entry.title,
                entry.artist,
                entry.deezer_id,
                seeds=context["seeds"],
                exclude_artists=context["excluded_artists"],
                familiar_artists=context["familiar_artists"],
            )
            if tracks and manager.snapshot()["autoPlay"]:
                manager.add_auto_entries(tracks, play=play)
        except Exception:  # noqa: BLE001 - la radio ne doit jamais casser une route
            pass
        finally:
            radio_state["pending"] = False

    def schedule_radio() -> None:
        if os.environ.get("NIGHTLIGHT_RADIO") == "0":
            return
        if radio_state["pending"]:
            return
        target = manager.radio_target()
        if target is None:
            return
        entry, play = target
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        radio_state["pending"] = True
        radio_state["task"] = loop.create_task(fill_radio(entry, play))

    async def authenticate_socket(websocket: WebSocket, expected: str) -> bool:
        try:
            text = await asyncio.wait_for(websocket.receive_text(), timeout=AUTH_TIMEOUT_SEC)
        except (TimeoutError, WebSocketDisconnect):
            return False
        except Exception:  # noqa: BLE001 - socket cassé avant authentification
            return False
        return _frame_authorized(text, expected)

    async def authenticate_socket_any(websocket: WebSocket, expected: tuple[str, ...]) -> bool:
        try:
            text = await asyncio.wait_for(websocket.receive_text(), timeout=AUTH_TIMEOUT_SEC)
        except (TimeoutError, WebSocketDisconnect):
            return False
        except Exception:  # noqa: BLE001 - socket cassé avant authentification
            return False
        return _frame_authorized_any(text, expected)

    async def authenticate_socket_role(websocket: WebSocket) -> str | None:
        """Rôle porté par la première trame d'authentification, ou None."""
        try:
            text = await asyncio.wait_for(websocket.receive_text(), timeout=AUTH_TIMEOUT_SEC)
        except Exception:  # noqa: BLE001 - délai, déconnexion ou socket cassé
            return None
        provided = _frame_token(text)
        if provided is None:
            return None
        if secret and secrets.compare_digest(provided.encode("utf-8"), secret.encode("utf-8")):
            return "operator"
        if guest_secret and secrets.compare_digest(
            provided.encode("utf-8"), guest_secret.encode("utf-8")
        ):
            return "guest"
        return None

    async def reserve_socket_slot() -> bool:
        nonlocal pending_connections
        async with clients_lock:
            if len(clients) + pending_connections >= MAX_PLAYER_SOCKETS:
                return False
            pending_connections += 1
            return True

    async def release_socket_slot() -> None:
        nonlocal pending_connections
        async with clients_lock:
            pending_connections = max(0, pending_connections - 1)

    async def claim_socket_slot(websocket: WebSocket, wants_frames: bool) -> bool:
        nonlocal pending_connections
        async with clients_lock:
            pending_connections = max(0, pending_connections - 1)
            if len(clients) >= MAX_PLAYER_SOCKETS:
                return False
            clients.add(websocket)
            if wants_frames:
                frame_clients.add(websocket)
            return True

    @app.get("/api/player/session")
    async def player_session(request: Request, _: None = Depends(require_access)) -> dict[str, Any]:
        role = getattr(request.state, "player_role", "operator")
        return {
            "role": role,
            "ownerTag": owner_tag(owner_id(request)) if role == "guest" else None,
        }

    @app.get("/api/player/state")
    async def player_state(_: None = Depends(require_access)) -> dict[str, Any]:
        return manager.snapshot()

    @app.post("/api/player/queue/entries")
    async def add_entry(request: Request, _: None = Depends(require_access)) -> dict[str, Any]:
        payload = await _read_body(request)
        fields = _entry_fields(payload)
        insert_next = payload.get("next") is True
        if insert_next and getattr(request.state, "player_role", "") != "operator":
            raise HTTPException(status_code=403, detail="Réservé à l'opérateur.")
        owner = check_guest_add(request, [fields])
        state = manager.add_entry(
            owner_id=owner,
            owner_tag=owner_tag(owner),
            insert_next=insert_next,
            **fields,
        )
        if owner is not None:
            guest_last_add[owner] = time.monotonic()
            save_guest_policy()
        if payload.get("autostart") is True and state["current"] is None and state["queue"]:
            state = manager.play_entry(state["queue"][0]["id"])
        schedule_radio()
        return state

    @app.post("/api/player/queue/entries/bulk")
    async def add_entries_bulk(
        request: Request, _: None = Depends(require_access)
    ) -> dict[str, Any]:
        payload = await _read_body(request)
        raw_entries = payload.get("entries")
        if not isinstance(raw_entries, list) or len(raw_entries) == 0:
            raise HTTPException(status_code=400, detail="La liste entries est obligatoire.")
        if len(raw_entries) > 5000:
            raise HTTPException(status_code=400, detail="Trop de morceaux dans un seul ajout.")
        fields = []
        for item in raw_entries:
            if not isinstance(item, dict):
                raise HTTPException(status_code=400, detail="Chaque entrée doit être un objet.")
            fields.append(_entry_fields(item))
        if getattr(request.state, "player_role", "") != "operator" and (
            payload.get("play") is True or payload.get("replace") is True
        ):
            raise HTTPException(status_code=403, detail="Réservé à l'opérateur.")
        owner = check_guest_add(request, fields)
        state = manager.add_entries(
            fields,
            shuffle=payload.get("shuffle") is True,
            play=payload.get("play") is True,
            replace=payload.get("replace") is True,
            owner_id=owner,
            owner_tag=owner_tag(owner),
        )
        if owner is not None:
            guest_last_add[owner] = time.monotonic()
            save_guest_policy()
        if payload.get("autostart") is True and state["current"] is None and state["queue"]:
            state = manager.play_entry(state["queue"][0]["id"])
        schedule_radio()
        return state

    @app.get("/api/player/search/deezer")
    async def search_deezer(
        q: str = "",
        limit: int = Query(SEARCH_LIMIT, ge=1, le=100),
        offset: int = Query(0, ge=0),
        kind: str = "track",
        _: None = Depends(require_access),
    ) -> dict[str, Any]:
        if kind not in ("track", "album", "artist", "playlist"):
            raise HTTPException(status_code=400, detail="Type de recherche inconnu.")
        if len(q.strip()) < 2:
            return {"items": [], "total": 0, "offset": offset, "limit": limit}
        effective_limit = limit if kind == "track" else min(limit, 50)
        cache = getattr(getattr(manager, "state", None), "metadata_cache", None)
        if kind == "track":
            page = await asyncio.to_thread(
                search_deezer_tracks, q, effective_limit, offset, cache=cache
            )
        else:
            page = await asyncio.to_thread(
                search_deezer_collection, kind, q, effective_limit, offset, cache=cache
            )
        return {**page, "offset": offset, "limit": effective_limit}

    @app.get("/api/player/discover")
    async def player_discover(_: None = Depends(require_access)) -> dict[str, Any]:
        context = manager.recommendation_context()
        return await asyncio.to_thread(
            discover_items,
            context["seed"],
            context["excluded"],
            seeds=context["seeds"],
            exclude_artists=context["excluded_artists"],
            familiar_artists=context["familiar_artists"],
        )

    @app.get("/api/player/guests")
    async def player_guests(_: None = Depends(require_operator)) -> dict[str, Any]:
        guests = manager.guest_summary()
        for guest in guests:
            guest["blocked"] = guest["owner"] in blocked_owners
        return {"guests": guests}

    @app.post("/api/player/guests/{owner}/block")
    async def block_guest(
        owner: str, request: Request, _: None = Depends(require_operator)
    ) -> dict[str, Any]:
        payload = await _read_body(request)
        blocked = payload.get("blocked")
        if not isinstance(blocked, bool):
            raise HTTPException(status_code=400, detail="blocked doit être un booléen.")
        if blocked:
            blocked_owners.add(owner)
        else:
            blocked_owners.discard(owner)
        save_guest_policy()
        return {"ok": True, "blocked": blocked}

    @app.delete("/api/player/guests/{owner}/queue")
    async def clear_guest_queue(owner: str, _: None = Depends(require_operator)) -> dict[str, Any]:
        state = manager.remove_owner_entries(owner)
        schedule_radio()
        return state

    @app.post("/api/player/feedback")
    async def player_feedback(
        request: Request, _: None = Depends(require_operator)
    ) -> dict[str, Any]:
        payload = await _read_body(request)
        artist = payload.get("artist")
        if not isinstance(artist, str) or artist.strip() == "":
            raise HTTPException(status_code=400, detail="Artiste obligatoire.")
        manager.reject_artist(artist)
        return {"ok": True}

    @app.get("/api/player/deezer/tracks")
    async def player_deezer_tracks(
        kind: str = Query("album"),
        id: str = Query(""),
        limit: int = Query(100, ge=1, le=500),
        offset: int = Query(0, ge=0),
        _: None = Depends(require_access),
    ) -> dict[str, Any]:
        if kind not in ("album", "artist", "playlist"):
            raise HTTPException(status_code=400, detail="Type de collection inconnu.")
        cache = getattr(getattr(manager, "state", None), "metadata_cache", None)
        return await asyncio.to_thread(
            deezer_collection_tracks, kind, id, limit, offset, cache=cache
        )

    def deezer_failure(error: DeezerAccountError) -> HTTPException:
        code = str(error)
        if code == "deezer_non_configure":
            return HTTPException(
                status_code=400,
                detail="Compte Deezer non configuré (DEEZER_ARL manquant).",
            )
        if code == "playlist_inconnue":
            return HTTPException(status_code=400, detail="Playlist inconnue.")
        return HTTPException(status_code=502, detail="Deezer injoignable.")

    @app.get("/api/player/playlists")
    async def player_playlists(
        refresh: bool = Query(False),
        _: None = Depends(require_operator),
    ) -> dict[str, Any]:
        arl = getattr(manager.settings, "deezer_arl", "")
        try:
            items = (
                await asyncio.to_thread(list_playlists, arl, refresh=True)
                if refresh
                else await asyncio.to_thread(list_playlists, arl)
            )
        except DeezerAccountError as error:
            raise deezer_failure(error) from None
        return {"items": items}

    @app.get("/api/player/playlists/{playlist_id}/tracks")
    async def player_playlist_tracks(
        playlist_id: str,
        limit: int = Query(100, ge=1, le=500),
        offset: int = Query(0, ge=0),
        _: None = Depends(require_operator),
    ) -> dict[str, Any]:
        arl = getattr(manager.settings, "deezer_arl", "")
        try:
            return await asyncio.to_thread(playlist_tracks, arl, playlist_id, limit, offset)
        except DeezerAccountError as error:
            raise deezer_failure(error) from None

    @app.get("/api/player/playlists/{playlist_id}/tracks/all")
    async def player_playlist_all_tracks(
        playlist_id: str,
        limit: int = Query(5000, ge=1, le=5000),
        _: None = Depends(require_operator),
    ) -> dict[str, Any]:
        arl = getattr(manager.settings, "deezer_arl", "")
        try:
            return await asyncio.to_thread(playlist_all_tracks, arl, playlist_id, limit)
        except DeezerAccountError as error:
            raise deezer_failure(error) from None

    @app.delete("/api/player/queue/entries/{entry_id}/mine")
    async def delete_own_entry(
        entry_id: str, request: Request, _: None = Depends(require_access)
    ) -> dict[str, Any]:
        owner = owner_id(request)
        if owner is None:
            raise HTTPException(status_code=400, detail="Identifiant d'appareil manquant.")
        try:
            state = manager.remove_own_entry(entry_id, owner, window_sec=OWN_CANCEL_WINDOW_SEC)
        except KeyError:
            raise HTTPException(status_code=404, detail="Entrée inconnue.") from None
        except PermissionError as error:
            raise HTTPException(status_code=403, detail=str(error)) from None
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from None
        if state["current"] is not None:
            schedule_radio()
        return state

    @app.delete("/api/player/queue/entries/{entry_id}")
    async def delete_entry(entry_id: str, _: None = Depends(require_operator)) -> dict[str, Any]:
        try:
            state = manager.remove_entry(entry_id)
        except KeyError:
            raise HTTPException(status_code=404, detail="Entrée inconnue.") from None
        if state["current"] is not None:
            schedule_radio()
        return state

    @app.post("/api/player/queue/entries/{entry_id}/move")
    async def move_entry(
        entry_id: str, request: Request, _: None = Depends(require_operator)
    ) -> dict[str, Any]:
        payload = await _read_body(request)
        index = payload.get("index")
        if isinstance(index, bool) or not isinstance(index, int):
            raise HTTPException(status_code=400, detail="index invalide.")
        try:
            return manager.move_entry(entry_id, index)
        except KeyError:
            raise HTTPException(status_code=404, detail="Entrée inconnue.") from None
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from None

    @app.post("/api/player/queue/entries/{entry_id}/play")
    async def play_entry(entry_id: str, _: None = Depends(require_operator)) -> dict[str, Any]:
        try:
            state = manager.play_entry(entry_id)
        except KeyError:
            raise HTTPException(status_code=404, detail="Entrée inconnue.") from None
        schedule_radio()
        return state

    @app.post("/api/player/queue/next")
    async def next_entry(_: None = Depends(require_operator)) -> dict[str, Any]:
        state = manager.next_entry()
        schedule_radio()
        return state

    @app.post("/api/player/queue/pause")
    async def pause_entry(request: Request, _: None = Depends(require_operator)) -> dict[str, Any]:
        payload = await _read_body(request)
        paused = payload.get("paused")
        if not isinstance(paused, bool):
            raise HTTPException(status_code=400, detail="paused doit être un booléen.")
        return manager.set_paused(paused)

    @app.post("/api/player/queue/clear")
    async def clear_queue(_: None = Depends(require_operator)) -> dict[str, Any]:
        state = manager.clear()
        schedule_radio()
        return state

    @app.post("/api/player/queue/auto/clear")
    async def clear_auto_queue(_: None = Depends(require_operator)) -> dict[str, Any]:
        state = manager.clear_auto()
        schedule_radio()
        return state

    @app.post("/api/player/queue/auto")
    async def set_auto_queue(
        request: Request, _: None = Depends(require_operator)
    ) -> dict[str, Any]:
        payload = await _read_body(request)
        enabled = payload.get("enabled")
        if not isinstance(enabled, bool):
            raise HTTPException(status_code=400, detail="enabled doit être un booléen.")
        state = manager.set_auto_enabled(enabled)
        if enabled:
            schedule_radio()
        return state

    @app.post("/api/player/playback")
    async def report_playback(
        request: Request, _: None = Depends(require_operator)
    ) -> dict[str, Any]:
        payload = await _read_body(request)
        entry_id = payload.get("entryId")
        if not isinstance(entry_id, str) or not entry_id:
            raise HTTPException(status_code=400, detail="entryId est obligatoire.")
        status = payload.get("status")
        if status not in ("playing", "paused", "ended"):
            raise HTTPException(status_code=400, detail="Statut de lecture inconnu.")
        try:
            state = manager.report_playback(entry_id, payload.get("positionSec"), status)
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from None
        if status == "ended":
            schedule_radio()
        return state

    @app.websocket("/api/player/ws")
    async def player_socket(websocket: WebSocket) -> None:
        if not websocket_origin_allowed(websocket, public_url):
            await websocket.close(code=REMOTE_CLOSE_CODE)
            return
        if not await reserve_socket_slot():
            await websocket.close(code=REMOTE_CLOSE_CODE)
            return
        slot_claimed = False
        added = False
        try:
            host = _websocket_host(websocket)
            public = is_public_request(websocket.headers)
            if not public and is_loopback_client(host):
                role: str | None = "operator"
                await websocket.accept()
            else:
                allowed = public or is_local_network_address(host)
                if not allowed or not (secret or guest_secret):
                    await websocket.close(code=REMOTE_CLOSE_CODE)
                    return
                await websocket.accept()
                role = await authenticate_socket_role(websocket)
                if role is None:
                    await websocket.close(code=REMOTE_CLOSE_CODE)
                    return
            wants_frames = role == "operator" and websocket.query_params.get("frames") == "1"
            if not await claim_socket_slot(websocket, wants_frames):
                slot_claimed = True
                await websocket.close(code=REMOTE_CLOSE_CODE)
                return
            slot_claimed = True
            added = True
            ensure_broadcast_task()
            initial = json.dumps({"type": "state", "state": manager.snapshot()}, ensure_ascii=False)
            await websocket.send_text(initial)
            while True:
                await websocket.receive_text()
        except WebSocketDisconnect:
            pass
        except Exception:  # noqa: BLE001 - client parti ou trame invalide, on ignore
            pass
        finally:
            if not slot_claimed:
                await release_socket_slot()
            if added:
                async with clients_lock:
                    clients.discard(websocket)
                    frame_clients.discard(websocket)
