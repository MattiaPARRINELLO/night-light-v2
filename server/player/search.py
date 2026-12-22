"""Recherche de titres dans le catalogue public Deezer.

Utilisée par la télécommande pour proposer des résultats avant l'ajout à la
file. Aucun jeton Deezer n'est requis : l'API publique suffit pour chercher,
le téléchargement reste fait par le worker de préparation.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from ..tls import ssl_context
from .deezer_account import cover_url, proxy_cover_url

DEEZER_API = "https://api.deezer.com"
SEARCH_LIMIT = 8


def _get_json(url: str, timeout: float = 6.0) -> dict[str, Any]:
    request = urllib.request.Request(url, headers={"User-Agent": "night-light/2"})
    with urllib.request.urlopen(request, timeout=timeout, context=ssl_context()) as response:
        payload = json.loads(response.read().decode("utf-8"))
    return payload if isinstance(payload, dict) else {}


def _item_from_payload(payload: dict[str, Any]) -> dict[str, Any] | None:
    track_id = payload.get("id")
    title = str(payload.get("title") or payload.get("title_short") or "").strip()
    if not track_id or not title:
        return None
    artist = str((payload.get("artist") or {}).get("name") or "").strip()
    album_payload = payload.get("album")
    album = ""
    cover = None
    if isinstance(album_payload, dict):
        album = str(album_payload.get("title") or "").strip()
        raw_cover = album_payload.get("cover_medium") or album_payload.get("cover_big")
        if isinstance(raw_cover, str) and raw_cover.strip() != "":
            cover = proxy_cover_url(raw_cover)
    duration = payload.get("duration")
    try:
        duration_sec = max(0.0, float(duration)) if duration is not None else 0.0
    except (TypeError, ValueError):
        duration_sec = 0.0
    return {
        "deezerId": str(track_id),
        "title": title,
        "artist": artist,
        "album": album,
        "durationSec": duration_sec,
        "coverUrl": cover,
    }


def search_deezer_tracks(
    query: str, limit: int = SEARCH_LIMIT, offset: int = 0
) -> dict[str, Any]:
    """Page de titres Deezer : liste vide et total nul si Deezer est injoignable."""
    cleaned = query.strip()
    start = max(0, offset)
    if cleaned == "":
        return {"items": [], "total": 0}
    bounded = max(1, min(limit, 100))
    url = (
        f"{DEEZER_API}/search/track?q={urllib.parse.quote(cleaned)}"
        f"&limit={bounded}&index={start}"
    )
    try:
        payload = _get_json(url)
    except (OSError, urllib.error.URLError, ValueError):
        return {"items": [], "total": start}
    if payload.get("error"):
        return {"items": [], "total": start}
    data = payload.get("data")
    if not isinstance(data, list):
        return {"items": [], "total": start}
    items: list[dict[str, Any]] = []
    for raw in data:
        if not isinstance(raw, dict):
            continue
        item = _item_from_payload(raw)
        if item is not None:
            items.append(item)
    try:
        total = int(payload.get("total"))
    except (TypeError, ValueError):
        total = start + len(items)
    return {"items": items[:bounded], "total": max(total, start + len(items[:bounded]))}


def fetch_deezer_cover(deezer_id: str) -> str | None:
    """Pochette d'un morceau Deezer connu par son identifiant."""
    cleaned = deezer_id.strip()
    if cleaned == "" or not cleaned.isdigit():
        return None
    try:
        payload = _get_json(f"{DEEZER_API}/track/{cleaned}")
    except (OSError, urllib.error.URLError, ValueError):
        return None
    album = payload.get("album")
    if not isinstance(album, dict):
        return None
    raw = album.get("cover_medium") or album.get("cover_big")
    if isinstance(raw, str) and raw.strip() != "":
        return proxy_cover_url(raw)
    return cover_url(album.get("cover"))


def _picture(payload: dict[str, Any]) -> str | None:
    return proxy_cover_url(payload.get("picture_medium") or payload.get("picture_big"))


def _collection_item(kind: str, payload: dict[str, Any]) -> dict[str, Any] | None:
    raw_id = payload.get("id")
    if not raw_id:
        return None
    if kind == "album":
        title = str(payload.get("title") or "").strip()
        if title == "":
            return None
        artist = str((payload.get("artist") or {}).get("name") or "").strip()
        try:
            count = int(payload.get("nb_tracks") or 0)
        except (TypeError, ValueError):
            count = 0
        return {
            "kind": "album",
            "id": str(raw_id),
            "title": title,
            "artist": artist,
            "coverUrl": proxy_cover_url(payload.get("cover_medium") or payload.get("cover_big")),
            "trackCount": max(0, count),
        }
    if kind == "artist":
        name = str(payload.get("name") or "").strip()
        if name == "":
            return None
        return {
            "kind": "artist",
            "id": str(raw_id),
            "name": name,
            "coverUrl": _picture(payload),
        }
    if kind == "playlist":
        title = str(payload.get("title") or "").strip()
        if title == "":
            return None
        owner = str((payload.get("user") or {}).get("name") or "").strip()
        try:
            count = int(payload.get("nb_tracks") or 0)
        except (TypeError, ValueError):
            count = 0
        return {
            "kind": "playlist",
            "id": str(raw_id),
            "title": title,
            "owner": owner,
            "coverUrl": _picture(payload),
            "trackCount": max(0, count),
        }
    return None


def search_deezer_collection(
    kind: str, query: str, limit: int = 8, offset: int = 0
) -> dict[str, Any]:
    """Recherche Deezer albums, artistes ou playlists, avec pagination."""
    cleaned = query.strip()
    start = max(0, offset)
    if cleaned == "" or kind not in ("album", "artist", "playlist"):
        return {"items": [], "total": 0}
    bounded = max(1, min(limit, 50))
    url = (
        f"{DEEZER_API}/search/{kind}?q={urllib.parse.quote(cleaned)}"
        f"&limit={bounded}&index={start}"
    )
    try:
        payload = _get_json(url)
    except (OSError, urllib.error.URLError, ValueError):
        return {"items": [], "total": start}
    if payload.get("error"):
        return {"items": [], "total": start}
    data = payload.get("data")
    if not isinstance(data, list):
        return {"items": [], "total": start}
    items: list[dict[str, Any]] = []
    for raw in data:
        if not isinstance(raw, dict):
            continue
        item = _collection_item(kind, raw)
        if item is not None:
            items.append(item)
    try:
        total = int(payload.get("total"))
    except (TypeError, ValueError):
        total = start + len(items)
    return {"items": items[:bounded], "total": max(total, start + len(items[:bounded]))}


def _track_item(payload: dict[str, Any]) -> dict[str, Any] | None:
    track_id = payload.get("id")
    title = str(payload.get("title") or payload.get("title_short") or "").strip()
    if not track_id or title == "":
        return None
    artist = str((payload.get("artist") or {}).get("name") or "").strip()
    album_payload = payload.get("album")
    album = ""
    cover = None
    if isinstance(album_payload, dict):
        album = str(album_payload.get("title") or "").strip()
        cover = proxy_cover_url(album_payload.get("cover_medium") or album_payload.get("cover_big"))
    duration = payload.get("duration")
    try:
        duration_sec = max(0.0, float(duration)) if duration is not None else 0.0
    except (TypeError, ValueError):
        duration_sec = 0.0
    return {
        "deezerId": str(track_id),
        "title": title,
        "artist": artist,
        "album": album,
        "durationSec": duration_sec,
        "coverUrl": cover,
        "isrc": str(payload.get("isrc") or "").strip() or None,
    }


def deezer_collection_tracks(
    kind: str, collection_id: str, limit: int = 100, offset: int = 0
) -> dict[str, Any]:
    """Morceaux d'un album, du top d'un artiste ou d'une playlist publique."""
    cleaned_id = collection_id.strip()
    start = max(0, offset)
    if cleaned_id == "" or not cleaned_id.isdigit() or kind not in ("album", "artist", "playlist"):
        return {"items": [], "total": 0, "offset": start, "limit": limit}
    bounded = max(1, min(limit, 500))
    if kind == "album":
        url = f"{DEEZER_API}/album/{cleaned_id}/tracks?limit={bounded}&index={start}"
    elif kind == "artist":
        url = f"{DEEZER_API}/artist/{cleaned_id}/top?limit={bounded}&index={start}"
    else:
        url = f"{DEEZER_API}/playlist/{cleaned_id}/tracks?limit={bounded}&index={start}"
    try:
        payload = _get_json(url)
    except (OSError, urllib.error.URLError, ValueError):
        return {"items": [], "total": start, "offset": start, "limit": bounded}
    if payload.get("error"):
        return {"items": [], "total": start, "offset": start, "limit": bounded}
    data = payload.get("data")
    if not isinstance(data, list):
        return {"items": [], "total": start, "offset": start, "limit": bounded}
    items: list[dict[str, Any]] = []
    for raw in data:
        if not isinstance(raw, dict):
            continue
        item = _track_item(raw)
        if item is not None:
            items.append(item)
    try:
        total = int(payload.get("total"))
    except (TypeError, ValueError):
        total = start + len(items)
    return {
        "items": items[:bounded],
        "total": max(total, start + len(items[:bounded])),
        "offset": start,
        "limit": bounded,
    }


_DISCOVER_CACHE: dict[str, Any] = {"at": 0.0, "payload": None}
_DISCOVER_TTL_SEC = 600.0


def discover_items() -> dict[str, Any]:
    """Suggestions du moment : charts Deezer titres, albums, artistes, playlists."""
    now = time.time()
    cached = _DISCOVER_CACHE.get("payload")
    age = now - float(_DISCOVER_CACHE.get("at") or 0.0)
    if isinstance(cached, dict) and age < _DISCOVER_TTL_SEC:
        return cached
    payload: dict[str, Any] = {"tracks": [], "albums": [], "artists": [], "playlists": []}
    try:
        chart = _get_json(f"{DEEZER_API}/chart/0/tracks?limit=10")
        tracks = [_track_item(raw) for raw in chart.get("data", []) if isinstance(raw, dict)]
        payload["tracks"] = [item for item in tracks if item is not None]
    except (OSError, urllib.error.URLError, ValueError):
        pass
    for kind, key, limit in (
        ("album", "albums", 6),
        ("artist", "artists", 6),
        ("playlist", "playlists", 6),
    ):
        try:
            chart = _get_json(f"{DEEZER_API}/chart/0/{key}?limit={limit}")
        except (OSError, urllib.error.URLError, ValueError):
            continue
        items: list[dict[str, Any]] = []
        for raw in chart.get("data", []):
            if not isinstance(raw, dict):
                continue
            item = _collection_item(kind, raw)
            if item is not None:
                items.append(item)
        payload[key] = items
    _DISCOVER_CACHE["at"] = now
    _DISCOVER_CACHE["payload"] = payload
    return payload
