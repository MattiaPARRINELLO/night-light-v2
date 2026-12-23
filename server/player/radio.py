"""Radio Deezer : morceaux suggérés pour ne jamais laisser la file vide.

À partir d'un morceau lancé à la main, on cherche son artiste, ses artistes
proches et leurs meilleurs titres. Le choix écarte les versions qui cassent le
thème (live, remix, karaoké, reprises, morceaux trop courts ou trop longs) et
plafonne chaque artiste pour éviter qu'une poignée de tubes tourne en boucle.
La graine est fixée par le manager : la radio ne dérive pas de suggestion en
suggestion.
"""

from __future__ import annotations

import re
import urllib.error
import urllib.parse
from typing import Any

from .deezer_account import proxy_cover_url
from .search import DEEZER_API, _get_json

RADIO_TRACK_LIMIT = 18
SEED_ARTIST_TRACKS = 3
RELATED_ARTIST_TRACKS = 2
RELATED_ARTISTS = 8
MIN_TRACK_DURATION_SEC = 75.0
MAX_TRACK_DURATION_SEC = 600.0

# Versions qui trahissent le thème ou la qualité : mieux vaut moins de
# morceaux que des lives, des karaokés ou des remixes hors sujet.
_NOISE_TITLE = re.compile(
    r"\b(live|remix|karaok[eé]|cover|tribute|instrumental|acoustic|"
    r"sped up|slowed|nightcore|demo|edit|bootleg|mashup|reprise|version)\b",
    re.IGNORECASE,
)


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


def _seed_profile(title: str, artist: str, deezer_id: str | None) -> dict[str, Any]:
    """Artiste et métadonnées du morceau de départ, pour filtrer les suggestions."""
    profile: dict[str, Any] = {"artist_id": None, "explicit": False, "duration": 0.0}
    cleaned_id = (deezer_id or "").strip()
    if cleaned_id.isdigit():
        track = _safe_get(f"{DEEZER_API}/track/{cleaned_id}")
        artist_payload = track.get("artist")
        if isinstance(artist_payload, dict) and artist_payload.get("id"):
            profile["artist_id"] = str(artist_payload["id"])
        profile["explicit"] = bool(track.get("explicit_lyrics"))
        try:
            profile["duration"] = max(0.0, float(track.get("duration") or 0.0))
        except (TypeError, ValueError):
            profile["duration"] = 0.0
    if profile["artist_id"] is None:
        query = (artist or title).strip()
        if query != "":
            payload = _safe_get(f"{DEEZER_API}/search/artist?q={urllib.parse.quote(query)}&limit=1")
            data = payload.get("data")
            if isinstance(data, list) and data and isinstance(data[0], dict) and data[0].get("id"):
                profile["artist_id"] = str(data[0]["id"])
    return profile


def _artist_top_raw(artist_id: str, limit: int) -> list[dict[str, Any]]:
    payload = _safe_get(f"{DEEZER_API}/artist/{artist_id}/top?limit={limit}")
    data = payload.get("data")
    if not isinstance(data, list):
        return []
    return [raw for raw in data if isinstance(raw, dict)]


def _related_artist_ids(artist_id: str) -> list[str]:
    payload = _safe_get(f"{DEEZER_API}/artist/{artist_id}/related?limit={RELATED_ARTISTS}")
    data = payload.get("data")
    if not isinstance(data, list):
        return []
    return [str(raw["id"]) for raw in data if isinstance(raw, dict) and raw.get("id") is not None][
        :RELATED_ARTISTS
    ]


def _track_title(raw: dict[str, Any]) -> str:
    return str(raw.get("title") or raw.get("title_short") or "").strip()


def _track_artist(raw: dict[str, Any]) -> str:
    return str((raw.get("artist") or {}).get("name") or "").strip()


def _acceptable(
    raw: dict[str, Any],
    *,
    seed_explicit: bool,
    seed_duration: float,
) -> bool:
    title = _track_title(raw)
    if title == "" or _NOISE_TITLE.search(title) is not None:
        return False
    version = str(raw.get("title_version") or "")
    if version != "" and _NOISE_TITLE.search(version) is not None:
        return False
    if bool(raw.get("explicit_lyrics")) and not seed_explicit:
        return False
    try:
        duration = float(raw.get("duration") or 0.0)
    except (TypeError, ValueError):
        duration = 0.0
    if duration > 0 and not (MIN_TRACK_DURATION_SEC <= duration <= MAX_TRACK_DURATION_SEC):
        return False
    if duration <= 0 or seed_duration <= 0:
        return True
    return seed_duration * 0.4 <= duration <= seed_duration * 2.2


def radio_tracks(
    title: str,
    artist: str,
    deezer_id: str | None = None,
    limit: int = RADIO_TRACK_LIMIT,
) -> list[dict[str, Any]]:
    """Suggestions dans l'esprit de l'artiste : lui puis ses proches, filtrées."""
    profile = _seed_profile(title, artist, deezer_id)
    artist_id = profile["artist_id"]
    if not artist_id:
        return []
    seed_explicit = bool(profile["explicit"])
    seed_duration = float(profile["duration"] or 0.0)

    ranked: list[tuple[int, dict[str, Any], bool]] = []
    for index, raw in enumerate(_artist_top_raw(artist_id, 10)):
        if _acceptable(raw, seed_explicit=seed_explicit, seed_duration=seed_duration):
            ranked.append((1000 - index * 5, raw, True))
    for rank, related_id in enumerate(_related_artist_ids(artist_id)):
        for index, raw in enumerate(_artist_top_raw(related_id, 6)):
            if _acceptable(raw, seed_explicit=seed_explicit, seed_duration=seed_duration):
                ranked.append(((RELATED_ARTISTS - rank) * 20 - index * 3, raw, False))
    ranked.sort(key=lambda item: item[0], reverse=True)

    collected: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    seen_text: set[str] = set()
    artist_counts: dict[str, int] = {}
    album_counts: dict[str, int] = {}
    skip_title = title.strip().lower()
    skip_artist = artist.strip().lower()
    for _, raw, is_seed_artist in ranked:
        track = _track_payload(raw)
        if track is None:
            continue
        track_id = str(track.get("deezer_id") or "")
        title_key = track["title"].strip().lower()
        artist_key = track["artist"].strip().lower()
        key = f"{title_key}|{artist_key}"
        if track_id == "" or track_id in seen_ids or key in seen_text:
            continue
        if title_key == skip_title and artist_key == skip_artist:
            continue
        cap = SEED_ARTIST_TRACKS if is_seed_artist else RELATED_ARTIST_TRACKS
        artist_key_count = artist_counts.get(artist_key, 0)
        if artist_key_count >= cap:
            continue
        album = track["album"].strip().lower()
        album_key = f"{album}|{artist_key}"
        if album != "" and album_counts.get(album_key, 0) >= RELATED_ARTIST_TRACKS:
            continue
        seen_ids.add(track_id)
        seen_text.add(key)
        artist_counts[artist_key] = artist_key_count + 1
        album_counts[album_key] = album_counts.get(album_key, 0) + 1
        collected.append(track)
        if len(collected) >= max(1, limit):
            break
    return collected
