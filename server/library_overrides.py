"""Corrections manuelles des métadonnées de la bibliothèque locale.

Les tags d'un fichier ne sont pas toujours justes. Une correction est stockée à
part, par racine musicale et par chemin relatif : le fichier audio n'est jamais
réécrit, et deux dossiers de musique ne se contaminent pas.
"""

from __future__ import annotations

import json
import os
import tempfile
import threading
from contextlib import suppress
from pathlib import Path
from typing import Any

Metadata = dict[str, str]


def _clean(value: str) -> str:
    return (value or "").strip()


class LibraryOverrides:
    """Corrections persistantes, bornées et relues à chaque fois depuis le disque."""

    def __init__(self, path: Path | str, *, max_entries: int = 5000) -> None:
        self.path = Path(path).expanduser()
        self.max_entries = max(1, int(max_entries))
        self._lock = threading.Lock()

    def _read(self) -> list[dict[str, Any]]:
        try:
            payload = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError, TypeError):
            return []
        entries = payload.get("entries") if isinstance(payload, dict) else payload
        if not isinstance(entries, list):
            return []
        return [entry for entry in entries if isinstance(entry, dict)]

    def _write_locked(self, entries: list[dict[str, Any]]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, temporary = tempfile.mkstemp(
            dir=str(self.path.parent), prefix=".overrides-", suffix=".json"
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(
                    {"version": 1, "entries": entries},
                    handle,
                    ensure_ascii=False,
                    indent=2,
                )
                handle.write("\n")
            os.replace(temporary, self.path)
        except BaseException:
            with suppress(OSError):
                os.unlink(temporary)
            raise

    @staticmethod
    def _matches(entry: dict[str, Any], root: str, relative: str) -> bool:
        return entry.get("root") == root and entry.get("path") == relative

    @staticmethod
    def _metadata(entry: dict[str, Any]) -> Metadata:
        return {
            "title": _clean(str(entry.get("title") or "")),
            "artist": _clean(str(entry.get("artist") or "")),
            "album": _clean(str(entry.get("album") or "")),
        }

    def get(self, root: Path, relative: str) -> Metadata | None:
        """Correction enregistrée pour un morceau, ou `None`."""
        key_root = root.resolve().as_posix()
        with self._lock:
            for entry in reversed(self._read()):
                if self._matches(entry, key_root, relative):
                    metadata = self._metadata(entry)
                    return metadata if metadata["title"] != "" else None
        return None

    def set(
        self,
        root: Path,
        relative: str,
        *,
        title: str,
        artist: str = "",
        album: str = "",
    ) -> Metadata:
        """Enregistre une correction ; un titre vide retire la correction."""
        key_root = root.resolve().as_posix()
        metadata: Metadata = {
            "title": _clean(title),
            "artist": _clean(artist),
            "album": _clean(album),
        }
        with self._lock:
            entries = [
                entry for entry in self._read() if not self._matches(entry, key_root, relative)
            ]
            if metadata["title"] != "":
                entries.append({"root": key_root, "path": relative, **metadata})
            self._write_locked(entries[-self.max_entries :])
        return metadata

    def for_root(self, root: Path) -> dict[str, Metadata]:
        """Toutes les corrections d'un dossier, indexées par chemin relatif."""
        key_root = root.resolve().as_posix()
        with self._lock:
            entries = self._read()
        corrections: dict[str, Metadata] = {}
        for entry in entries:
            if entry.get("root") != key_root:
                continue
            metadata = self._metadata(entry)
            if metadata["title"] == "":
                continue
            corrections[str(entry.get("path") or "")] = metadata
        return corrections
