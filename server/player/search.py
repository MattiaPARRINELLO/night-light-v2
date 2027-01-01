"""Recherche de titres dans le catalogue public Deezer.

Utilisée par la télécommande pour proposer des résultats avant l'ajout à la
file. Aucun jeton Deezer n'est requis : l'API publique suffit pour chercher,
le téléchargement reste fait par le worker de préparation.
"""

from __future__ import annotations

import json
import logging
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from ..retrieve.metadata_cache import MetadataCache
from ..tls import ssl_context
from .deezer_account import cover_url, proxy_cover_url

DEEZER_API = "https://api.deezer.com"
DEEZER_RESPONSE_MAX_BYTES = 4 * 1024 * 1024
DISCOVER_BUDGET_SEC = 10.0
SEARCH_CACHE_TTL_SEC = 7 * 24 * 3600
SEARCH_NEGATIVE_TTL_SEC = 3600
COVER_CACHE_TTL_SEC = 180 * 24 * 3600
_LOGGER = logging.getLogger("night-light.player")


def _cached_search(
    namespace: str,
    key: str,
    producer: Any,
    *,
    cache: MetadataCache | None,
    ttl_sec: float,
    negative_ttl_sec: float,
) -> Any:
    if cache is None:
        return producer()
    return cache.get_or_compute(
        namespace,
        key,
        producer,
        ttl_sec=ttl_sec,
        negative_ttl_sec=negative_ttl_sec,
        is_negative=lambda value: isinstance(value, dict) and not value.get("items"),
    )


# Variantes qui polluent la recherche quand l'utilisateur ne les demande pas.
_SEARCH_NOISE = re.compile(
    r"\b(live|remix|karaok[eé]|cover|tribute|instrumental|sped up|slowed|"
    r"nightcore|demo|bootleg|mashup)\b",
    re.IGNORECASE,
)
SEARCH_LIMIT = 8


def _get_json(url: str, timeout: float = 6.0) -> dict[str, Any]:
    request = urllib.request.Request(url, headers={"User-Agent": "night-light/2"})
    with urllib.request.urlopen(request, timeout=timeout, context=ssl_context()) as response:
        raw = response.read(DEEZER_RESPONSE_MAX_BYTES + 1)
    if len(raw) > DEEZER_RESPONSE_MAX_BYTES:
        raise ValueError("réponse Deezer trop volumineuse")
    payload = json.loads(raw.decode("utf-8"))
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
        "previewUrl": str(payload.get("preview") or "").strip() or None,
        "explicit": bool(payload.get("explicit_lyrics")),
    }


def search_deezer_tracks(
    query: str,
    limit: int = SEARCH_LIMIT,
    offset: int = 0,
    *,
    cache: MetadataCache | None = None,
) -> dict[str, Any]:
    """Page de titres Deezer : liste vide et total nul si Deezer est injoignable."""
    cleaned = query.strip()
    start = max(0, offset)
    if cleaned == "":
        return {"items": [], "total": 0}
    bounded = max(1, min(limit, 100))
    key = f"track|{' '.join(cleaned.casefold().split())}|{bounded}|{start}"

    def fetch() -> dict[str, Any]:
        url = (
            f"{DEEZER_API}/search/track?q={urllib.parse.quote(cleaned)}"
            f"&limit={bounded}&index={start}"
        )
        try:
            payload = _get_json(url)
        except (OSError, urllib.error.URLError, ValueError):
            return {"items": [], "total": 0}
        if payload.get("error"):
            return {"items": [], "total": 0}
        data = payload.get("data")
        if not isinstance(data, list):
            return {"items": [], "total": 0}
        items: list[dict[str, Any]] = []
        seen: set[str] = set()
        filter_noise = _SEARCH_NOISE.search(cleaned) is None
        for raw in data:
            if not isinstance(raw, dict):
                continue
            item = _item_from_payload(raw)
            if item is None:
                continue
            title = str(item.get("title") or "")
            if filter_noise and _SEARCH_NOISE.search(title) is not None:
                continue
            dedupe = f"{title.strip().lower()}|{str(item.get('artist') or '').strip().lower()}"
            if dedupe in seen:
                continue
            seen.add(dedupe)
            items.append(item)
        try:
            total = int(payload.get("total"))
        except (TypeError, ValueError):
            total = start + len(items)
        return {"items": items[:bounded], "total": max(total, start + len(items[:bounded]))}

    return _cached_search(
        "public-search",
        key,
        fetch,
        cache=cache,
        ttl_sec=SEARCH_CACHE_TTL_SEC,
        negative_ttl_sec=SEARCH_NEGATIVE_TTL_SEC,
    )


def fetch_deezer_cover(
    deezer_id: str,
    *,
    cache: MetadataCache | None = None,
) -> str | None:
    """Pochette d'un morceau Deezer connu par son identifiant."""
    cleaned = deezer_id.strip()
    if cleaned == "" or not cleaned.isdigit():
        return None

    def fetch() -> dict[str, Any]:
        try:
            payload = _get_json(f"{DEEZER_API}/track/{cleaned}")
        except (OSError, urllib.error.URLError, ValueError):
            return {"cover": None}
        album = payload.get("album")
        if not isinstance(album, dict):
            return {"cover": None}
        raw = album.get("cover_medium") or album.get("cover_big")
        if isinstance(raw, str) and raw.strip() != "":
            return {"cover": proxy_cover_url(raw)}
        return {"cover": cover_url(album.get("cover"))}

    if cache is None:
        result = fetch()
    else:
        result = cache.get_or_compute(
            "cover",
            cleaned,
            fetch,
            ttl_sec=COVER_CACHE_TTL_SEC,
            negative_ttl_sec=SEARCH_NEGATIVE_TTL_SEC,
            is_negative=lambda value: not value.get("cover"),
        )
    cover = result.get("cover") if isinstance(result, dict) else None
    return cover if isinstance(cover, str) and cover else None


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
    kind: str,
    query: str,
    limit: int = 8,
    offset: int = 0,
    *,
    cache: MetadataCache | None = None,
) -> dict[str, Any]:
    """Recherche Deezer albums, artistes ou playlists, avec pagination."""
    cleaned = query.strip()
    start = max(0, offset)
    if cleaned == "" or kind not in ("album", "artist", "playlist"):
        return {"items": [], "total": 0}
    bounded = max(1, min(limit, 50))
    key = f"{kind}|{' '.join(cleaned.casefold().split())}|{bounded}|{start}"

    def fetch() -> dict[str, Any]:
        url = (
            f"{DEEZER_API}/search/{kind}?q={urllib.parse.quote(cleaned)}"
            f"&limit={bounded}&index={start}"
        )
        try:
            payload = _get_json(url)
        except (OSError, urllib.error.URLError, ValueError):
            return {"items": [], "total": 0}
        if payload.get("error"):
            return {"items": [], "total": 0}
        data = payload.get("data")
        if not isinstance(data, list):
            return {"items": [], "total": 0}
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

    return _cached_search(
        "public-search",
        key,
        fetch,
        cache=cache,
        ttl_sec=SEARCH_CACHE_TTL_SEC,
        negative_ttl_sec=SEARCH_NEGATIVE_TTL_SEC,
    )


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
    kind: str,
    collection_id: str,
    limit: int = 100,
    offset: int = 0,
    *,
    cache: MetadataCache | None = None,
) -> dict[str, Any]:
    """Morceaux d'un album, du top d'un artiste ou d'une playlist publique."""
    cleaned_id = collection_id.strip()
    start = max(0, offset)
    if cleaned_id == "" or not cleaned_id.isdigit() or kind not in ("album", "artist", "playlist"):
        return {"items": [], "total": 0, "offset": start, "limit": limit}
    bounded = max(1, min(limit, 500))
    key = f"{kind}|{cleaned_id}|{bounded}|{start}"

    def fetch() -> dict[str, Any]:
        if kind == "album":
            url = f"{DEEZER_API}/album/{cleaned_id}/tracks?limit={bounded}&index={start}"
        elif kind == "artist":
            url = f"{DEEZER_API}/artist/{cleaned_id}/top?limit={bounded}&index={start}"
        else:
            url = f"{DEEZER_API}/playlist/{cleaned_id}/tracks?limit={bounded}&index={start}"
        try:
            payload = _get_json(url)
        except (OSError, urllib.error.URLError, ValueError):
            return {"items": [], "total": 0, "offset": start, "limit": bounded}
        if payload.get("error"):
            return {"items": [], "total": 0, "offset": start, "limit": bounded}
        data = payload.get("data")
        if not isinstance(data, list):
            return {"items": [], "total": 0, "offset": start, "limit": bounded}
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

    return _cached_search(
        "collection",
        key,
        fetch,
        cache=cache,
        ttl_sec=SEARCH_CACHE_TTL_SEC,
        negative_ttl_sec=SEARCH_NEGATIVE_TTL_SEC,
    )


_DISCOVER_CACHE: dict[str, dict[str, Any]] = {}
_DISCOVER_TTL_SEC = 600.0


def _time_left(deadline: float, cap: float = 6.0) -> float:
    remaining = deadline - time.monotonic()
    if remaining <= 0.05:
        return 0.05
    return min(cap, remaining)


def _radio_track_item(track: dict[str, Any]) -> dict[str, Any] | None:
    track_id = str(track.get("deezer_id") or "").strip()
    title = str(track.get("title") or "").strip()
    if track_id == "" or title == "":
        return None
    cover = track.get("cover_url")
    return {
        "deezerId": track_id,
        "title": title,
        "artist": str(track.get("artist") or "").strip(),
        "album": str(track.get("album") or "").strip(),
        "durationSec": float(track.get("duration_sec") or 0.0),
        "coverUrl": cover if isinstance(cover, str) and cover != "" else None,
        "previewUrl": str(track.get("preview_url") or "").strip() or None,
        "explicit": bool(track.get("explicit")),
    }


def discover_items(
    seed: dict[str, Any] | None = None,
    exclude_ids: set[str] | None = None,
    *,
    seeds: list[dict[str, Any]] | None = None,
    exclude_artists: set[str] | None = None,
    familiar_artists: set[str] | None = None,
) -> dict[str, Any]:
    """Suggestions du moment, ancrées sur le thème de la soirée si disponible.

    Avec une graine (dernier morceau lancé à la main), les titres viennent de
    la radio personnalisée au lieu des charts génériques. Les morceaux déjà
    dans la file ou joués récemment sont retirés. Sans graine ou si la radio
    ne trouve rien, on retombe sur les charts Deezer.
    """
    now = time.time()
    theme_title = str((seed or {}).get("title") or "").strip()
    theme_artist = str((seed or {}).get("artist") or "").strip()
    seed_sig = "|".join(
        f"{item.get('title', '')}:{item.get('artist', '')}:{item.get('deezer_id') or ''}"
        for item in (seeds or ([seed] if seed is not None else []))
    )
    excluded_sig = ",".join(sorted(exclude_artists or set()))
    cache_key = f"{seed_sig}|{excluded_sig}" if seed is not None or seeds else "charts"
    entry = _DISCOVER_CACHE.get(cache_key)
    cached = entry.get("payload") if isinstance(entry, dict) else None
    age = now - float(entry.get("at") or 0.0) if isinstance(entry, dict) else 0.0
    if not (isinstance(cached, dict) and age < _DISCOVER_TTL_SEC):
        deadline = time.monotonic() + DISCOVER_BUDGET_SEC
        payload: dict[str, Any] = {
            "tracks": [],
            "albums": [],
            "artists": [],
            "playlists": [],
            "theme": None,
        }
        if seed is not None:
            try:
                from .radio import radio_tracks

                radio_items = [
                    item
                    for raw in radio_tracks(
                        theme_title,
                        theme_artist,
                        str(seed.get("deezer_id") or "") or None,
                        limit=16,
                        seeds=seeds,
                        exclude_artists=exclude_artists,
                        familiar_artists=familiar_artists,
                        deadline=deadline,
                    )
                    if (item := _radio_track_item(raw)) is not None
                ]
            except Exception as error:  # noqa: BLE001 - la découverte ne doit jamais casser la page
                _LOGGER.warning("Découverte : radio en échec · %s", error)
                radio_items = []
            if radio_items:
                payload["tracks"] = radio_items
                label = f"Dans l'esprit de {theme_artist or theme_title}"
                payload["theme"] = {
                    "label": label,
                    "title": theme_title,
                    "artist": theme_artist,
                }
                try:
                    from .radio import _safe_get, _seed_profile

                    profile = _seed_profile(
                        theme_title,
                        theme_artist,
                        str(seed.get("deezer_id") or "") or None,
                        deadline=deadline,
                    )
                    artist_id = profile.get("artist_id")
                    if artist_id:
                        with ThreadPoolExecutor(max_workers=2) as pool:
                            albums_future = pool.submit(
                                _safe_get,
                                f"{DEEZER_API}/artist/{artist_id}/albums?limit=6",
                                deadline=deadline,
                            )
                            related_future = pool.submit(
                                _safe_get,
                                f"{DEEZER_API}/artist/{artist_id}/related?limit=6",
                                deadline=deadline,
                            )
                            albums_payload = albums_future.result()
                            related_payload = related_future.result()
                        albums = [
                            item
                            for raw_album in albums_payload.get("data", [])
                            if isinstance(raw_album, dict)
                            if (item := _collection_item("album", raw_album)) is not None
                        ]
                        artists = [
                            item
                            for raw_artist in related_payload.get("data", [])
                            if isinstance(raw_artist, dict)
                            if (item := _collection_item("artist", raw_artist)) is not None
                        ]
                        payload["albums"] = albums
                        payload["artists"] = artists
                except Exception as error:  # noqa: BLE001 - collections facultatives
                    _LOGGER.warning("Découverte : collections Deezer en échec · %s", error)
        if not payload["tracks"]:
            try:
                chart = _get_json(
                    f"{DEEZER_API}/chart/0/tracks?limit=10",
                    timeout=_time_left(deadline),
                )
                tracks = [
                    _track_item(raw) for raw in chart.get("data", []) if isinstance(raw, dict)
                ]
                payload["tracks"] = [item for item in tracks if item is not None]
            except (OSError, urllib.error.URLError, ValueError) as error:
                _LOGGER.warning("Découverte : charts Deezer en échec · %s", error)
        chart_kinds = [
            (kind, key, limit)
            for kind, key, limit in (
                ("album", "albums", 6),
                ("artist", "artists", 6),
                ("playlist", "playlists", 6),
            )
            if not payload.get(key)
        ]

        def fetch_chart(kind: str, key: str, limit: int) -> tuple[str, list[dict[str, Any]]]:
            try:
                chart = _get_json(
                    f"{DEEZER_API}/chart/0/{key}?limit={limit}",
                    timeout=_time_left(deadline),
                )
            except (OSError, urllib.error.URLError, ValueError) as error:
                _LOGGER.warning("Découverte : chart %s en échec · %s", key, error)
                return key, []
            items: list[dict[str, Any]] = []
            for raw in chart.get("data", []):
                if not isinstance(raw, dict):
                    continue
                item = _collection_item(kind, raw)
                if item is not None:
                    items.append(item)
            return key, items

        if chart_kinds:
            with ThreadPoolExecutor(max_workers=len(chart_kinds)) as pool:
                for key, items in pool.map(lambda args: fetch_chart(*args), chart_kinds):
                    payload[key] = items
        entry = {"at": now, "payload": payload}
        if len(_DISCOVER_CACHE) > 12:
            _DISCOVER_CACHE.clear()
        _DISCOVER_CACHE[cache_key] = entry
        cached = payload
    result = {
        **cached,
        "tracks": list(cached.get("tracks") or []),
        "albums": list(cached.get("albums") or []),
        "artists": list(cached.get("artists") or []),
        "playlists": list(cached.get("playlists") or []),
    }
    if exclude_ids:
        result["tracks"] = [
            track for track in result["tracks"] if str(track.get("deezerId")) not in exclude_ids
        ]
    return result
