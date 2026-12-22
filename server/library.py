"""Bibliothèque locale : parcours d'un dossier de musique choisi par l'utilisateur.

Le scan reste volontairement simple : il parcourt le dossier, reconnaît les
formats supportés et lit les métadonnées avec `ffprobe`. Le résultat ne contient
que des chemins relatifs, pour que l'interface n'ait pas besoin de connaître
l'arborescence complète de la machine.
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import threading
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

AUDIO_EXTENSIONS = frozenset({"mp3", "wav", "flac", "ogg", "m4a", "aac", "aiff", "webm"})
DEFAULT_SCAN_LIMIT = 2000
MAX_SCAN_LIMIT = 5000
PROBE_WORKERS = 8
# Bornes de parcours : un dossier réseau ou une arborescence immense ne doit
# pas occuper indéfiniment l'exécuteur partagé.
MAX_VISITED_ENTRIES = 20_000
SCAN_DEADLINE_SEC = 10.0
# Le cache de sondage est un confort, pas une base : il reste borné en mémoire.
_PROBE_CACHE_MAX = 10_000

_PROBE_CACHE: dict[str, tuple[int, int, tuple[str, str, str, float]]] = {}
_PROBE_LOCK = threading.Lock()
# Un seul scan à la fois : deux requêtes de bibliothèque ne se disputent pas
# l'exécuteur utilisé aussi par les flux now-playing et le diagnostic.
_SCAN_LOCK = threading.Lock()
_PROBE_POOL = ThreadPoolExecutor(max_workers=PROBE_WORKERS, thread_name_prefix="library-probe")
# Avancement du scan en cours, lu par l'interface pendant que la requête de
# bibliothèque attend. `scanned` compte les fichiers dont les tags sont lus.
_PROGRESS_LOCK = threading.Lock()
_PROGRESS: dict[str, Any] = {"running": False, "scanned": 0, "total": 0, "root": ""}


def scan_progress() -> dict[str, Any]:
    """Photo de l'avancement du scan, sans attendre la fin de la requête."""
    with _PROGRESS_LOCK:
        return dict(_PROGRESS)


def _set_progress(**values: Any) -> None:
    with _PROGRESS_LOCK:
        _PROGRESS.update(values)


@dataclass(frozen=True)
class LibraryTrack:
    """Un fichier audio reconnu dans le dossier de musique."""

    key: str
    relative_path: str
    title: str
    artist: str
    album: str
    duration_sec: float
    format: str
    size_bytes: int
    modified_at: float

    def to_dict(self) -> dict[str, Any]:
        return {
            "key": self.key,
            "path": self.relative_path,
            "title": self.title,
            "artist": self.artist,
            "album": self.album,
            "durationSec": self.duration_sec,
            "format": self.format,
            "sizeBytes": self.size_bytes,
            "modifiedAt": self.modified_at,
        }


def is_audio_file(path: Path) -> bool:
    return path.suffix.lower().lstrip(".") in AUDIO_EXTENSIONS


def default_music_dir() -> Path:
    """Dossier de musique proposé par défaut, sans exiger qu'il existe."""
    return Path.home() / "Music"


def resolve_music_dir(value: str) -> Path | None:
    """Chemin de dossier valide, ou `None` si la valeur est vide ou invalide."""
    text = (value or "").strip()
    if text == "":
        return None
    path = Path(text).expanduser()
    return path if path.is_dir() else None


def resolve_library_path(root: Path, relative: str) -> Path | None:
    """Chemin d'un morceau sous `root`, refusé s'il sort du dossier de musique."""
    text = (relative or "").strip()
    if text == "":
        return None
    candidate = Path(text)
    if candidate.is_absolute():
        return None
    try:
        resolved = (root / candidate).resolve()
        resolved.relative_to(root.resolve())
    except (OSError, ValueError):
        return None
    return resolved


def probe_file(path: Path) -> tuple[str, str, str, float]:
    """Titre, artiste, album et durée d'un fichier de la bibliothèque."""
    return _cached_probe(path)


def analysis_key_for(root: Path, relative: str, *, mtime_ns: int, size: int) -> str:
    """Clé d'analyse d'un fichier de bibliothèque, propre à sa racine musicale.

    Deux dossiers de musique différents peuvent contenir le même chemin relatif,
    la même date et la même taille : sans la racine dans la clé, la seconde
    analyse servirait celle du premier dossier.
    """
    return f"library:{root.resolve().as_posix()}:{relative}:{mtime_ns}:{size}"


def _track_key(relative_path: str) -> str:
    return hashlib.sha1(relative_path.encode("utf-8")).hexdigest()[:16]


def with_override(
    track: LibraryTrack,
    override: dict[str, str] | None,
) -> LibraryTrack:
    """Applique une correction manuelle aux champs qu'elle remplace.

    Un artiste ou un album vide dans la correction est une valeur voulue : le
    repli sur les tags ne doit pas réapparaître.
    """
    if override is None:
        return track
    return replace(
        track,
        title=override.get("title") or track.title,
        artist=override.get("artist", track.artist),
        album=override.get("album", track.album),
    )


def apply_override_values(
    metadata: tuple[str, str, str, float],
    override: dict[str, str] | None,
) -> tuple[str, str, str, float]:
    """Version tuple de `with_override`, pour la lecture d'un morceau seul."""
    if override is None:
        return metadata
    title, artist, album, duration = metadata
    return (
        override.get("title") or title,
        override.get("artist", artist),
        override.get("album", album),
        duration,
    )


def _fallback_metadata(path: Path) -> tuple[str, str, str, float]:
    """Titre, artiste, album et durée déduits du nom de fichier."""
    stem = path.stem.strip()
    artist = ""
    album = ""
    title = stem or "morceau"
    parts = [part.strip() for part in stem.split(" - ", 1)]
    if len(parts) == 2 and parts[0] and parts[1]:
        artist = parts[0]
        title = parts[1]
    return title, artist, album, 0.0


def _probe_metadata(path: Path) -> tuple[str, str, str, float]:
    """Lit les tags avec `ffprobe`, puis complète les champs manquants.

    Un fichier peut porter un artiste, un album et une durée sans tag de titre :
    le repli sur le nom de fichier ne doit remplacer que les champs absents, pas
    effacer ceux que `ffprobe` a lus.
    """
    title = ""
    artist = ""
    album = ""
    duration = 0.0
    try:
        completed = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration:format_tags=title,artist,album",
                "-of",
                "json",
                str(path),
            ],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        if completed.returncode == 0 and completed.stdout.strip():
            payload = json.loads(completed.stdout)
            fmt = payload.get("format") or {}
            tags = {str(key).lower(): value for key, value in (fmt.get("tags") or {}).items()}
            title = str(tags.get("title") or "").strip()
            artist = str(tags.get("artist") or "").strip()
            album = str(tags.get("album") or "").strip()
            raw_duration = fmt.get("duration")
            if raw_duration is not None:
                value = float(raw_duration)
                if value > 0:
                    duration = value
    except (OSError, ValueError, TypeError, subprocess.SubprocessError, json.JSONDecodeError):
        pass
    fallback_title, fallback_artist, fallback_album, _ = _fallback_metadata(path)
    return (
        title or fallback_title,
        artist or fallback_artist,
        album or fallback_album,
        duration,
    )


def _cached_probe(path: Path, *, use_cache: bool = True) -> tuple[str, str, str, float]:
    """Métadonnées avec cache par chemin, date et taille : un rescan est rapide."""
    try:
        stat = path.stat()
    except OSError:
        return _fallback_metadata(path)
    key = str(path)
    if use_cache:
        with _PROBE_LOCK:
            cached = _PROBE_CACHE.get(key)
            if cached is not None and cached[0] == stat.st_mtime_ns and cached[1] == stat.st_size:
                return cached[2]
    meta = _probe_metadata(path)
    with _PROBE_LOCK:
        if len(_PROBE_CACHE) >= _PROBE_CACHE_MAX:
            # Éviction FIFO simple : assez pour borner la mémoire d'un processus
            # qui change souvent de dossier de musique.
            for old in list(_PROBE_CACHE)[: max(1, _PROBE_CACHE_MAX // 4)]:
                _PROBE_CACHE.pop(old, None)
        _PROBE_CACHE[key] = (stat.st_mtime_ns, stat.st_size, meta)
    return meta


def iter_audio_files(
    root: Path,
    limit: int = DEFAULT_SCAN_LIMIT,
    *,
    max_visited: int = MAX_VISITED_ENTRIES,
    deadline: float | None = None,
) -> tuple[list[Path], bool]:
    """Fichiers audio sous `root`, triés, avec indicateur de troncature.

    La borne porte sur les entrées visitées, pas seulement sur les fichiers
    reconnus : un dossier rempli de fichiers ignorés ne peut pas faire durer le
    parcours indéfiniment.
    """
    found: list[Path] = []
    truncated = False
    visited = 0
    for directory, dirnames, filenames in os.walk(root):
        # Un arbre de dossiers vides doit lui aussi être borné : on compte la
        # visite du dossier avant de traiter ses fichiers.
        visited += 1
        if visited > max_visited or (deadline is not None and time.monotonic() > deadline):
            truncated = True
            break
        dirnames[:] = sorted(name for name in dirnames if not name.startswith("."))
        for name in sorted(filenames):
            visited += 1
            if visited > max_visited or (deadline is not None and time.monotonic() > deadline):
                truncated = True
                break
            if name.startswith("."):
                continue
            path = Path(directory) / name
            if not is_audio_file(path):
                continue
            if len(found) >= limit:
                truncated = True
                break
            found.append(path)
        if truncated:
            break
    return found, truncated


def _make_track(root: Path, path: Path, *, use_cache: bool = True) -> LibraryTrack | None:
    try:
        stat = path.stat()
        relative = path.relative_to(root).as_posix()
    except (OSError, ValueError):
        return None
    title, artist, album, duration = _cached_probe(path, use_cache=use_cache)
    return LibraryTrack(
        key=_track_key(relative),
        relative_path=relative,
        title=title,
        artist=artist,
        album=album,
        duration_sec=duration,
        format=path.suffix.lower().lstrip("."),
        size_bytes=stat.st_size,
        modified_at=stat.st_mtime,
    )


def count_tracks(root: Path, limit: int = MAX_SCAN_LIMIT) -> tuple[int, bool]:
    """Compte rapide, sans `ffprobe` : utilisé par l'assistant de premier lancement."""
    files, truncated = iter_audio_files(root, limit, deadline=time.monotonic() + SCAN_DEADLINE_SEC)
    return len(files), truncated


def scan_folder(
    root: Path,
    *,
    query: str = "",
    limit: int = DEFAULT_SCAN_LIMIT,
    offset: int = 0,
    refresh: bool = False,
    overrides: dict[str, dict[str, str]] | None = None,
) -> dict[str, Any]:
    """Scanne un dossier et renvoie les morceaux, filtrés par une recherche simple."""
    deadline = time.monotonic() + SCAN_DEADLINE_SEC
    tracks: list[LibraryTrack] = []
    with _SCAN_LOCK:
        _set_progress(running=True, scanned=0, total=0, root=str(root))
        try:
            files, truncated = iter_audio_files(root, MAX_SCAN_LIMIT, deadline=deadline)
            _set_progress(total=len(files))
            pending = {
                _PROBE_POOL.submit(_make_track, root, path, use_cache=not refresh) for path in files
            }
            scanned = 0
            while pending:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    truncated = True
                    break
                # `wait` borne l'attente : le prochain lot de sondages ne peut pas
                # dépasser le budget total du scan.
                done, pending = wait(pending, timeout=remaining, return_when=FIRST_COMPLETED)
                if not done:
                    truncated = True
                    break
                for future in done:
                    try:
                        track = future.result()
                    except (OSError, ValueError, TypeError):
                        continue
                    scanned += 1
                    _set_progress(scanned=scanned)
                    if track is not None:
                        tracks.append(
                            with_override(track, (overrides or {}).get(track.relative_path))
                        )
            if pending:
                truncated = True
                for future in pending:
                    future.cancel()
        finally:
            _set_progress(running=False)
    tracks.sort(key=lambda track: (track.artist.lower(), track.title.lower()))

    needle = query.strip().lower()
    if needle:
        tracks = [
            track
            for track in tracks
            if needle in track.title.lower()
            or needle in track.artist.lower()
            or needle in track.album.lower()
        ]

    bounded_limit = max(1, min(limit, MAX_SCAN_LIMIT))
    start = max(0, offset)
    clipped = tracks[start : start + bounded_limit]
    return {
        "root": str(root),
        "count": len(tracks),
        "total": len(files),
        "offset": start,
        "truncated": truncated or len(tracks) > start + len(clipped),
        "formats": sorted(AUDIO_EXTENSIONS),
        "items": [track.to_dict() for track in clipped],
    }


def status_for(
    configured: str,
    *,
    override: str = "",
) -> dict[str, Any]:
    """État du dossier de musique, sans scan complet quand on veut juste compter."""
    raw = (override or configured or "").strip()
    default = default_music_dir()
    if raw == "":
        return {
            "configured": False,
            "ok": False,
            "path": "",
            "defaultPath": str(default),
            "exists": default.is_dir(),
            "count": 0,
            "truncated": False,
            "formats": sorted(AUDIO_EXTENSIONS),
        }
    root = Path(raw).expanduser()
    exists = root.is_dir()
    count = 0
    truncated = False
    if exists:
        count, truncated = count_tracks(root)
    return {
        "configured": bool(configured.strip()),
        "ok": exists,
        "path": str(root),
        "defaultPath": str(default),
        "exists": exists,
        "count": count,
        "truncated": truncated,
        "formats": sorted(AUDIO_EXTENSIONS),
    }
