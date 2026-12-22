"""Radio Deezer : morceaux suggérés pour ne jamais laisser la file vide.

À partir d'un morceau qui vient de finir ou qui joue seul, on cherche son
artiste, ses artistes proches et leurs meilleurs titres. Le mélange est fait
par le manager au moment de l'ajout.
"""

from __future__ import annotations

import urllib.error
import urllib.parse
from typing import Any

from .deezer_account import proxy_cover_url
from .search import DEEZER_API, _get_json

RADIO_TRACK_LIMIT = 18


def _track_payload(raw: dict[str, Any]) -> dict[str, Any] | None:
    track_id = raw.get("id")
    title = str(raw.get("title") or raw.get("title_short") or "").strip()
    if not track_id or title == "":
        return None
    artist = str((raw.get("artist") or {}).get("name") or "").strip()
    album_payload = raw.get("album")
    album = ""
    cover = None
    if isinstance(album_payload, dict):
        album = str(album_payload.get("title") or "").strip()
        cover = proxy_cover_url(album_payload.get("cover_medium") or album_payload.get("cover_big"))
    duration = raw.get("duration")
    try:
        duration_sec = max(0.0, float(duration)) if duration is not None else 0.0
    except (TypeError, ValueError):
        duration_sec = 0.0
    return {
        "source": "deezer",
        "title": title,
        "artist": artist,
        "album": album,
        "duration_sec": duration_sec,
        "deezer_id": str(track_id),
        "isrc": str(raw.get("isrc") or "").strip() or None,
        "cover_url": cover,
    }


def _safe_get(url: str) -> dict[str, Any]:
    try:
        payload = _get_json(url)
    except (OSError, urllib.error.URLError, ValueError):
        return {}
    return payload if isinstance(payload, dict) and not payload.get("error") else {}


def _artist_id(title: str, artist: str, deezer_id: str | None) -> str | None:
    cleaned_id = (deezer_id or "").strip()
    if cleaned_id.isdigit():
        track = _safe_get(f"{DEEZER_API}/track/{cleaned_id}")
        artist_payload = track.get("artist")
        if isinstance(artist_payload, dict) and artist_payload.get("id"):
            return str(artist_payload["id"])
    query = (artist or title).strip()
    if query == "":
        return None
    payload = _safe_get(f"{DEEZER_API}/search/artist?q={urllib.parse.quote(query)}&limit=1")
    data = payload.get("data")
    if isinstance(data, list) and data and isinstance(data[0], dict) and data[0].get("id"):
        return str(data[0]["id"])
    return None


def _artist_top(artist_id: str, limit: int) -> list[dict[str, Any]]:
    payload = _safe_get(f"{DEEZER_API}/artist/{artist_id}/top?limit={limit}")
    data = payload.get("data")
    if not isinstance(data, list):
        return []
    items = [_track_payload(raw) for raw in data if isinstance(raw, dict)]
    return [item for item in items if item is not None]


def radio_tracks(
    title: str,
    artist: str,
    deezer_id: str | None = None,
    limit: int = RADIO_TRACK_LIMIT,
) -> list[dict[str, Any]]:
    """Suggestions dans l'esprit de l'artiste : lui puis ses proches."""
    artist_id = _artist_id(title, artist, deezer_id)
    if artist_id is None:
        return []
    collected: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    seen_text: set[str] = set()
    skip_title = title.strip().lower()
    skip_artist = artist.strip().lower()

    def push(items: list[dict[str, Any]]) -> None:
        for item in items:
            track_id = str(item.get("deezer_id") or "")
            key = f"{item['title'].strip().lower()}|{item['artist'].strip().lower()}"
            if track_id == "" or track_id in seen_ids or key in seen_text:
                continue
            if (
                item["title"].strip().lower() == skip_title
                and item["artist"].strip().lower() == skip_artist
            ):
                continue
            seen_ids.add(track_id)
            seen_text.add(key)
            collected.append(item)

    push(_artist_top(artist_id, 5))
    related = _safe_get(f"{DEEZER_API}/artist/{artist_id}/related?limit=4")
    related_data = related.get("data")
    if isinstance(related_data, list):
        for raw in related_data[:3]:
            if not isinstance(raw, dict) or not raw.get("id"):
                continue
            push(_artist_top(str(raw["id"]), 4))
            if len(collected) >= limit:
                break
    return collected[: max(1, limit)]
