"""Historique des morceaux joués depuis la bibliothèque locale.

Le fichier vit dans le dossier de données, pas dans le cache : vider le cache
audio ne doit pas effacer la mémoire des soirées passées.
"""

from __future__ import annotations

import json
import os
import tempfile
import threading
import time
from contextlib import suppress
from pathlib import Path
from typing import Any


class LibraryHistory:
    """Historique persistant, borné, sans doublon consécutif par chemin."""

    def __init__(self, path: Path | str, *, max_entries: int = 200) -> None:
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
            dir=str(self.path.parent), prefix=".history-", suffix=".json"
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

    def record(
        self,
        *,
        key: str,
        path: str,
        title: str,
        artist: str,
        album: str,
        duration_sec: float,
        job_id: str,
    ) -> None:
        """Ajoute une écoute, la plus récente en dernier dans le fichier."""
        entry = {
            "key": key,
            "path": path,
            "title": title,
            "artist": artist,
            "album": album,
            "durationSec": duration_sec,
            "jobId": job_id,
            "playedAt": time.time(),
        }
        with self._lock:
            entries = [item for item in self._read() if item.get("key") != key]
            entries.append(entry)
            self._write_locked(entries[-self.max_entries :])

    def list(self, limit: int = 50) -> list[dict[str, Any]]:
        """Écoutes les plus récentes d'abord."""
        with self._lock:
            entries = self._read()
        return list(reversed(entries))[: max(1, min(limit, self.max_entries))]

    def clear(self) -> None:
        with self._lock:
            self._write_locked([])
