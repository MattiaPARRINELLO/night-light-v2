"""Recherche de titres dans le catalogue public Deezer.

Utilisée par la télécommande pour proposer des résultats avant l'ajout à la
file. Aucun jeton Deezer n'est requis : l'API publique suffit pour chercher,
le téléchargement reste fait par le worker de préparation.
"""

from __future__ import annotations

import json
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
