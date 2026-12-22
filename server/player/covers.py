"""Pochettes de la bibliothèque locale.

Ordre de recherche : image posée à côté du morceau (`cover.jpg`, `folder.jpg`,
`front.jpg`, `album.jpg`, `<nom>.jpg`), puis pochette embarquée extraite par
ffmpeg. Le résultat est renvoyé tel quel, sans écriture sur disque.
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

from ..library import resolve_library_path, resolve_music_dir

_SIDECAR_NAMES = ("cover", "folder", "front", "album")
_SIDECAR_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp")
_MEDIA_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}
_FFMPEG_TIMEOUT_SEC = 10.0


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


def cover_for_library(music_dir: str, relative_path: str) -> tuple[bytes, str] | None:
    root = resolve_music_dir(music_dir)
    if root is None:
        return None
    target = resolve_library_path(root, relative_path)
    if target is None or not target.is_file():
        return None
    sidecar = _sidecar_cover(target)
    if sidecar is not None:
        return sidecar
    return _embedded_cover(target)
