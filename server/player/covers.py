"""Pochettes : albums Deezer et repli sur la bibliothèque locale.

Pour un morceau de la bibliothèque, la vraie pochette Deezer est cherchée par
titre, artiste et album ; si Deezer ne répond pas, on retombe sur l'image
voisine (`cover.jpg`, `folder.jpg`, `front.jpg`, `album.jpg`, `<nom>.jpg`) puis
sur la pochette embarquée extraite par ffmpeg.

Le proxy `/api/player/cover?url=...` ne relaie que les images du CDN Deezer :
le téléphone ne joint jamais le CDN directement et garde un seul interlocuteur,
le PC de la salle.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from ..library import resolve_library_path, resolve_music_dir
from ..tls import ssl_context

_SIDECAR_NAMES = ("cover", "folder", "front", "album")
_SIDECAR_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp")
_MEDIA_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}
_FFMPEG_TIMEOUT_SEC = 10.0
_DEEZER_API = "https://api.deezer.com"
_USER_AGENT = "night-light/2"
_FETCH_TIMEOUT_SEC = 8.0
_MAX_IMAGE_BYTES = 5 * 1024 * 1024
_ALLOWED_COVER_HOSTS = {"e-cdns-images.dzcdn.net", "cdn-images.dzcdn.net"}


def allowed_cover_url(url: str) -> bool:
    """Vrai seulement pour une image HTTPS du CDN Deezer."""
    try:
        parsed = urlsplit(url.strip())
    except ValueError:
        return False
    if parsed.scheme != "https" or parsed.username is not None or parsed.password is not None:
        return False
    host = (parsed.hostname or "").lower()
    return host in _ALLOWED_COVER_HOSTS or host.endswith(".dzcdn.net")


def _sniff_media_type(data: bytes) -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return "image/jpeg"


def _cache_files(cache_dir: Path, key: str) -> tuple[Path, Path]:
    folder = cache_dir / "covers"
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
    return folder / f"{digest}.img", folder / f"{digest}.type"


def _read_cache(cache_dir: Path | None, key: str) -> tuple[bytes, str] | None:
    if cache_dir is None:
        return None
    data_path, type_path = _cache_files(cache_dir, key)
    try:
        data = data_path.read_bytes()
        media_type = type_path.read_text(encoding="utf-8").strip()
    except OSError:
        return None
    if not data:
        return None
    return data, media_type or _sniff_media_type(data)


def _write_cache(cache_dir: Path | None, key: str, data: bytes, media_type: str) -> None:
    if cache_dir is None:
        return
    data_path, type_path = _cache_files(cache_dir, key)
    try:
        data_path.parent.mkdir(parents=True, exist_ok=True)
        data_path.write_bytes(data)
        type_path.write_text(media_type, encoding="utf-8")
    except OSError:
        pass


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Refuse toute redirection sortant du CDN de pochettes autorisé."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> urllib.request.Request | None:
        if not allowed_cover_url(newurl):
            return None
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _download(url: str) -> tuple[bytes, str] | None:
    if not allowed_cover_url(url):
        return None
    request = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT})
    opener = urllib.request.build_opener(
        _SafeRedirectHandler,
        urllib.request.HTTPSHandler(context=ssl_context()),
    )
    try:
        with opener.open(request, timeout=_FETCH_TIMEOUT_SEC) as response:
            data = response.read(_MAX_IMAGE_BYTES + 1)
            header = response.headers.get_content_type()
    except (OSError, urllib.error.URLError, ValueError):
        return None
    if not data or len(data) > _MAX_IMAGE_BYTES:
        return None
    media_type = header if header.startswith("image/") else _sniff_media_type(data)
    return data, media_type


def fetch_remote_cover(url: str, cache_dir: str | Path | None) -> tuple[bytes, str] | None:
    """Télécharge une pochette Deezer autorisée, avec cache disque."""
    cleaned = url.strip()
    if not allowed_cover_url(cleaned):
        return None
    cache_path = Path(cache_dir) if cache_dir is not None else None
    cached = _read_cache(cache_path, f"url:{cleaned}")
    if cached is not None:
        return cached
    fetched = _download(cleaned)
    if fetched is None:
        return None
    _write_cache(cache_path, f"url:{cleaned}", fetched[0], fetched[1])
    return fetched


def _normalize(text: str) -> str:
    folded = unicodedata.normalize("NFKD", text)
    without_accents = "".join(char for char in folded if not unicodedata.combining(char))
    cleaned = "".join(char if char.isalnum() else " " for char in without_accents.lower())
    return " ".join(cleaned.split())


def _deezer_cover_url(title: str, artist: str, album: str) -> str | None:
    """Cherche la pochette de l'album sur l'API publique Deezer."""
    parts = [part.strip() for part in (title, artist, album) if part.strip() != ""]
    if not parts:
        return None
    query = " ".join(parts)
    url = f"{_DEEZER_API}/search/track?q={urllib.parse.quote(query)}&limit=5"
    request = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT})
    try:
        with urllib.request.urlopen(
            request, timeout=_FETCH_TIMEOUT_SEC, context=ssl_context()
        ) as response:
            payload = json.loads(response.read().decode("utf-8", "ignore"))
    except (OSError, urllib.error.URLError, ValueError):
        return None
    if not isinstance(payload, dict) or payload.get("error"):
        return None
    data = payload.get("data")
    if not isinstance(data, list):
        return None
    wanted_title = _normalize(title)
    wanted_artist = _normalize(artist)
    best: str | None = None
    for raw in data:
        if not isinstance(raw, dict):
            continue
        candidate_title = _normalize(str(raw.get("title") or ""))
        candidate_artist = _normalize(str((raw.get("artist") or {}).get("name") or ""))
        album_payload = raw.get("album")
        if not isinstance(album_payload, dict):
            continue
        cover = album_payload.get("cover_medium") or album_payload.get("cover_big")
        if not isinstance(cover, str) or not allowed_cover_url(cover):
            continue
        if best is None:
            best = cover
        title_ok = wanted_title == "" or candidate_title == wanted_title
        artist_ok = wanted_artist == "" or candidate_artist == wanted_artist
        if title_ok and artist_ok:
            return cover
    return best


def _sidecar_cover(target: Path) -> tuple[bytes, str] | None:
    directory = target.parent
    candidates: list[Path] = []
    for name in _SIDECAR_NAMES:
        for suffix in _SIDECAR_SUFFIXES:
            candidates.append(directory / f"{name}{suffix}")
    for suffix in _SIDECAR_SUFFIXES:
        candidates.append(target.with_suffix(suffix))
    seen: set[Path] = set()
    for candidate in candidates:
        if candidate in seen:
            continue
        seen.add(candidate)
        if not candidate.is_file():
            continue
        try:
            data = candidate.read_bytes()
        except OSError:
            continue
        if data:
            media_type = _MEDIA_TYPES.get(candidate.suffix.lower(), "image/jpeg")
            return data, media_type
    return None


def _embedded_cover(target: Path) -> tuple[bytes, str] | None:
    binary = shutil.which("ffmpeg")
    if binary is None:
        return None
    command = [
        binary,
        "-v",
        "error",
        "-i",
        str(target),
        "-an",
        "-map",
        "0:v:0",
        "-frames:v",
        "1",
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "pipe:1",
    ]
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            timeout=_FFMPEG_TIMEOUT_SEC,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if completed.returncode != 0 or not completed.stdout:
        return None
    return completed.stdout, "image/jpeg"


def cover_for_library(
    music_dir: str,
    relative_path: str,
    *,
    title: str = "",
    artist: str = "",
    album: str = "",
    cache_dir: str | Path | None = None,
) -> tuple[bytes, str] | None:
    """Pochette Deezer si trouvée, sinon image locale puis pochette embarquée."""
    root = resolve_music_dir(music_dir)
    if root is None:
        return None
    target = resolve_library_path(root, relative_path)
    if target is None or not target.is_file():
        return None
    if title.strip() != "" or artist.strip() != "":
        try:
            stat = target.stat()
        except OSError:
            stat = None
        cache_key = (
            f"library:{relative_path}:{stat.st_mtime_ns if stat else 0}:{title}|{artist}|{album}"
        )
        cache_path = Path(cache_dir) if cache_dir is not None else None
        cached = _read_cache(cache_path, cache_key)
        if cached is not None:
            return cached
        remote_url = _deezer_cover_url(title, artist, album)
        if remote_url is not None:
            fetched = fetch_remote_cover(remote_url, cache_path)
            if fetched is not None:
                _write_cache(cache_path, cache_key, fetched[0], fetched[1])
                return fetched
    sidecar = _sidecar_cover(target)
    if sidecar is not None:
        return sidecar
    return _embedded_cover(target)
