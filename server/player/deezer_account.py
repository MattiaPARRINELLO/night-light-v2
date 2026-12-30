"""Compte Deezer : playlists de l'utilisateur via le cookie ARL.

Deezer expose les playlists personnelles sur son API web interne
(`gw-light.php`), pas sur l'API publique. On réutilise le cookie `arl` déjà
nécessaire au téléchargement, sans jamais l'exposer ni le journaliser.
"""

from __future__ import annotations

import http.cookiejar
import json
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from ..tls import ssl_context

DEEZER_WEB = "https://www.deezer.com"
DEEZER_GW = "https://www.deezer.com/ajax/gw-light.php"
DEEZER_IMAGE_BASE = "https://e-cdns-images.dzcdn.net/images"
USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36"
TIMEOUT_SEC = 10.0


class DeezerAccountError(RuntimeError):
    """Échec de lecture du compte Deezer (configuration, réseau ou réponse)."""


def image_url(kind: str, picture: str, size: int = 264) -> str | None:
    cleaned = picture.strip()
    if cleaned == "":
        return None
    return f"{DEEZER_IMAGE_BASE}/{kind}/{cleaned}/{size}x{size}-000000-80-0-0.jpg"


def proxy_cover_url(url: str | None) -> str | None:
    """URL relative du proxy serveur : le téléphone ne parle qu'au PC."""
    if url is None:
        return None
    cleaned = url.strip()
    if cleaned == "":
        return None
    return "/api/player/cover?url=" + urllib.parse.quote(cleaned, safe="")


def cover_url(picture: Any) -> str | None:
    if not isinstance(picture, str):
        return None
    return proxy_cover_url(image_url("cover", picture))


class _Session:
    def __init__(self, arl: str) -> None:
        self.arl = arl.strip()
        jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(jar),
            urllib.request.HTTPSHandler(context=ssl_context()),
        )
        self.opener.addheaders = [("User-Agent", USER_AGENT)]
        self.user_id = ""
        self.token = ""

    def open(self) -> None:
        request = urllib.request.Request(
            f"{DEEZER_WEB}/fr/",
            headers={"Cookie": f"arl={self.arl}", "User-Agent": USER_AGENT},
        )
        try:
            with self.opener.open(request, timeout=TIMEOUT_SEC) as response:
                response.read(1024)
        except (OSError, urllib.error.URLError) as error:
            raise DeezerAccountError("Deezer injoignable.") from error
        user_data = self.gw("deezer.getUserData", {})
        user = user_data.get("USER")
        if not isinstance(user, dict) or not user.get("USER_ID"):
            raise DeezerAccountError("Session Deezer invalide.")
        self.user_id = str(user["USER_ID"])
        token = user_data.get("checkForm")
        self.token = token if isinstance(token, str) else ""

    def gw(self, method: str, payload: dict[str, Any]) -> dict[str, Any]:
        url = (
            f"{DEEZER_GW}?api_version=1.0&input=3&method={urllib.parse.quote(method)}"
            f"&api_token={urllib.parse.quote(self.token)}"
        )
        request = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json", "User-Agent": USER_AGENT},
        )
        try:
            with self.opener.open(request, timeout=TIMEOUT_SEC) as response:
                decoded = json.loads(response.read().decode("utf-8", "ignore"))
        except (OSError, urllib.error.URLError, ValueError) as error:
            raise DeezerAccountError("Deezer injoignable.") from error
        if not isinstance(decoded, dict):
            raise DeezerAccountError("Réponse Deezer illisible.")
        results = decoded.get("results")
        return results if isinstance(results, dict) else {}

    def page_profile_playlists(self) -> list[dict[str, Any]]:
        results = self.gw("deezer.pageProfile", {"user_id": self.user_id, "tab": "playlists"})
        tab = results.get("TAB")
        playlists = tab.get("playlists") if isinstance(tab, dict) else None
        data = playlists.get("data") if isinstance(playlists, dict) else None
        return [item for item in data if isinstance(item, dict)] if isinstance(data, list) else []

    def playlist_songs(
        self, playlist_id: str, limit: int, offset: int
    ) -> tuple[list[dict[str, Any]], int]:
        results = self.gw(
            "playlist.getSongs",
            {"playlist_id": playlist_id, "start": offset, "nb": limit},
        )
        data = results.get("data")
        items = [item for item in data if isinstance(item, dict)] if isinstance(data, list) else []
        raw_total = results.get("total", results.get("count"))
        try:
            total = int(raw_total)
        except (TypeError, ValueError):
            total = offset + len(items)
        return items, max(total, offset + len(items))


def _require_arl(arl: str | None) -> str:
    cleaned = (arl or "").strip()
    if cleaned == "":
        raise DeezerAccountError("deezer_non_configure")
    return cleaned


_SESSION_TTL_SEC = 600.0
_SESSION_CACHE: dict[str, tuple[_Session, threading.Lock, float]] = {}
_SESSION_CACHE_LOCK = threading.Lock()
_PAYLOAD_TTL_SEC = 300.0
_PAYLOAD_CACHE: dict[tuple[Any, ...], tuple[float, Any]] = {}
_PAYLOAD_CACHE_LOCK = threading.Lock()


def _cached_payload(key: tuple[Any, ...], load: Any, *, refresh: bool = False) -> Any:
    if not refresh:
        with _PAYLOAD_CACHE_LOCK:
            hit = _PAYLOAD_CACHE.get(key)
        if hit is not None and hit[0] > time.monotonic():
            return hit[1]
    payload = load()
    with _PAYLOAD_CACHE_LOCK:
        _PAYLOAD_CACHE[key] = (time.monotonic() + _PAYLOAD_TTL_SEC, payload)
    return payload


def _drop_payloads(arl: str | None) -> None:
    cleaned = (arl or "").strip()
    if cleaned == "":
        return
    with _PAYLOAD_CACHE_LOCK:
        for key in [entry for entry in _PAYLOAD_CACHE if entry[0] == cleaned]:
            _PAYLOAD_CACHE.pop(key, None)


def _open_session(arl: str | None) -> tuple[_Session, threading.Lock]:
    """Session Deezer authentifiée réutilisée entre requêtes, avec son verrou."""
    cleaned = _require_arl(arl)
    now = time.monotonic()
    with _SESSION_CACHE_LOCK:
        cached = _SESSION_CACHE.get(cleaned)
    if cached is not None and cached[2] > now:
        return cached[0], cached[1]
    session = _Session(cleaned)
    session.open()
    lock = threading.Lock()
    with _SESSION_CACHE_LOCK:
        _SESSION_CACHE[cleaned] = (session, lock, time.monotonic() + _SESSION_TTL_SEC)
    return session, lock


def _drop_session(arl: str | None) -> None:
    cleaned = (arl or "").strip()
    if cleaned == "":
        return
    with _SESSION_CACHE_LOCK:
        _SESSION_CACHE.pop(cleaned, None)
    _drop_payloads(cleaned)


def list_playlists(arl: str | None, refresh: bool = False) -> list[dict[str, Any]]:
    """Playlists suivies ou créées par l'utilisateur, les siennes d'abord."""
    cleaned = _require_arl(arl)
    return _cached_payload(
        ("playlists", cleaned),
        lambda: _fetch_playlists(cleaned),
        refresh=refresh,
    )


def _fetch_playlists(cleaned: str) -> list[dict[str, Any]]:
    session, lock = _open_session(cleaned)
    try:
        with lock:
            raw_items = session.page_profile_playlists()
    except DeezerAccountError:
        _drop_session(cleaned)
        raise
    items: list[dict[str, Any]] = []
    for raw in raw_items:
        playlist_id = raw.get("PLAYLIST_ID")
        title = str(raw.get("TITLE") or "").strip()
        if not playlist_id or title == "":
            continue
        owner = str(raw.get("PARENT_USERNAME") or "").strip()
        try:
            count = int(raw.get("NB_SONG") or 0)
        except (TypeError, ValueError):
            count = 0
        items.append(
            {
                "id": str(playlist_id),
                "title": title,
                "trackCount": max(0, count),
                "coverUrl": cover_url(raw.get("PLAYLIST_PICTURE")),
                "owner": owner,
                "owned": str(raw.get("PARENT_USER_ID") or "") == session.user_id,
            }
        )
    items.sort(key=lambda item: (not item["owned"], item["title"].lower()))
    return items


def _playlist_track_item(raw: dict[str, Any]) -> dict[str, Any] | None:
    track_id = raw.get("SNG_ID")
    title = str(raw.get("SNG_TITLE") or raw.get("TITLE") or "").strip()
    if not track_id or title == "":
        return None
    try:
        duration = max(0.0, float(raw.get("DURATION") or 0.0))
    except (TypeError, ValueError):
        duration = 0.0
    return {
        "deezerId": str(track_id),
        "title": title,
        "artist": str(raw.get("ART_NAME") or "").strip(),
        "album": str(raw.get("ALB_TITLE") or "").strip(),
        "durationSec": duration,
        "coverUrl": cover_url(raw.get("ALB_PICTURE")),
        "isrc": str(raw.get("ISRC") or "").strip() or None,
    }


def playlist_tracks(
    arl: str | None, playlist_id: str, limit: int = 100, offset: int = 0
) -> dict[str, Any]:
    """Page de morceaux d'une playlist, avec le total pour la pagination."""
    cleaned = _require_arl(arl)
    cleaned_id = playlist_id.strip()
    if cleaned_id == "" or not cleaned_id.isdigit():
        raise DeezerAccountError("playlist_inconnue")
    bounded = max(1, min(limit, 500))
    start = max(0, offset)
    return _cached_payload(
        ("tracks", cleaned, cleaned_id, bounded, start),
        lambda: _fetch_playlist_tracks(cleaned, cleaned_id, bounded, start),
    )


def _fetch_playlist_tracks(
    cleaned: str, cleaned_id: str, bounded: int, start: int
) -> dict[str, Any]:
    session, lock = _open_session(cleaned)
    try:
        with lock:
            raw_items, total = session.playlist_songs(cleaned_id, bounded, start)
    except DeezerAccountError:
        _drop_session(cleaned)
        raise
    tracks = [item for raw in raw_items if (item := _playlist_track_item(raw)) is not None]
    return {"items": tracks, "total": total, "offset": start, "limit": bounded}


def playlist_all_tracks(arl: str | None, playlist_id: str, limit: int = 5000) -> dict[str, Any]:
    """Toute une playlist en une fois : une seule session Deezer, pages enchaînées."""
    cleaned = _require_arl(arl)
    cleaned_id = playlist_id.strip()
    if cleaned_id == "" or not cleaned_id.isdigit():
        raise DeezerAccountError("playlist_inconnue")
    bounded = max(1, min(limit, 5000))
    return _cached_payload(
        ("all-tracks", cleaned, cleaned_id, bounded),
        lambda: _fetch_playlist_all_tracks(cleaned, cleaned_id, bounded),
    )


def _fetch_playlist_all_tracks(cleaned: str, cleaned_id: str, bounded: int) -> dict[str, Any]:
    session, lock = _open_session(cleaned)
    tracks: list[dict[str, Any]] = []
    seen: set[str] = set()
    offset = 0
    total = 0
    while len(tracks) < bounded:
        page_size = min(500, bounded - len(tracks))
        try:
            with lock:
                raw_items, total = session.playlist_songs(cleaned_id, page_size, offset)
        except DeezerAccountError:
            _drop_session(cleaned)
            raise
        if not raw_items:
            break
        for raw in raw_items:
            item = _playlist_track_item(raw)
            if item is None or item["deezerId"] in seen:
                continue
            seen.add(item["deezerId"])
            tracks.append(item)
            if len(tracks) >= bounded:
                break
        offset += len(raw_items)
        if offset >= total:
            break
    return {"items": tracks, "total": max(total, len(tracks)), "offset": 0, "limit": bounded}
