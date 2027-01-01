"""Cache persistant des réponses Deezer (recherches, résolutions, pochettes).

Le cache audio évite de retélécharger un morceau déjà présent. Celui-ci évite
de réinterroger Deezer pour une recherche ou une résolution déjà connue :
chaque entrée porte sa date d'expiration et un producteur unique par clé
empêche deux préparations simultanées de lancer deux requêtes identiques.

Les écritures sont atomiques (fichier temporaire puis `os.replace`). Une entrée
expirée ou illisible est supprimée à la lecture, jamais servie.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any, TypeVar

T = TypeVar("T")

DEFAULT_TTL_SEC = 7 * 24 * 3600
DEFAULT_NEGATIVE_TTL_SEC = 24 * 3600
GLOBAL_LOCKS: dict[tuple[str, str, str], threading.RLock] = {}
GLOBAL_LOCKS_GUARD = threading.Lock()

_NAMESPACE_PATTERN = re.compile(r"^[a-z0-9-]+$")


class MetadataCache:
    """Cache JSON par namespace et clé, avec TTL et verrou par clé."""

    def __init__(self, root: Path | str, *, version: int = 1) -> None:
        self.root = Path(root).expanduser().resolve()
        self.version = version
        self.root.mkdir(parents=True, exist_ok=True)
        self._stats_lock = threading.Lock()
        self._stats = {"hits": 0, "misses": 0, "expired": 0, "writes": 0}

    def lock_for(self, namespace: str, key: str) -> threading.RLock:
        composite = (str(self.root), namespace, key)
        with GLOBAL_LOCKS_GUARD:
            lock = GLOBAL_LOCKS.get(composite)
            if lock is None:
                lock = threading.RLock()
                GLOBAL_LOCKS[composite] = lock
            return lock

    def _entry_path(self, namespace: str, key: str) -> Path:
        if not _NAMESPACE_PATTERN.match(namespace):
            raise ValueError(f"namespace invalide: {namespace!r}")
        digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
        return self.root / namespace / f"{digest}.json"

    def get(self, namespace: str, key: str) -> Any | None:
        path = self._entry_path(namespace, key)
        with self.lock_for(namespace, key):
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except FileNotFoundError:
                self._count("misses")
                return None
            except (OSError, json.JSONDecodeError):
                path.unlink(missing_ok=True)
                self._count("misses")
                return None
            if not isinstance(payload, dict) or payload.get("version") != self.version:
                path.unlink(missing_ok=True)
                self._count("misses")
                return None
            expires_at = payload.get("expiresAt")
            if isinstance(expires_at, (int, float)) and time.time() >= expires_at:
                path.unlink(missing_ok=True)
                self._count("expired")
                return None
            self._count("hits")
            return payload.get("value")

    def put(
        self,
        namespace: str,
        key: str,
        value: Any,
        *,
        ttl_sec: float = DEFAULT_TTL_SEC,
    ) -> None:
        if ttl_sec <= 0:
            return
        path = self._entry_path(namespace, key)
        now = time.time()
        payload = {
            "version": self.version,
            "storedAt": now,
            "expiresAt": now + ttl_sec,
            "value": value,
        }
        with self.lock_for(namespace, key):
            path.parent.mkdir(parents=True, exist_ok=True)
            descriptor, temporary = tempfile.mkstemp(dir=str(path.parent), prefix="entry-")
            try:
                with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                    json.dump(payload, handle, ensure_ascii=False)
                os.replace(temporary, path)
            except OSError:
                Path(temporary).unlink(missing_ok=True)
                raise
            self._count("writes")

    def get_or_compute(
        self,
        namespace: str,
        key: str,
        producer: Callable[[], T],
        *,
        ttl_sec: float = DEFAULT_TTL_SEC,
        negative_ttl_sec: float | None = None,
        is_negative: Callable[[T], bool] | None = None,
    ) -> T:
        """Lit l'entrée ou exécute le producteur une seule fois par clé."""
        cached = self.get(namespace, key)
        if cached is not None:
            return cached
        with self.lock_for(namespace, key):
            cached = self.get(namespace, key)
            if cached is not None:
                return cached
            value = producer()
            effective_ttl = ttl_sec
            if negative_ttl_sec is not None and is_negative is not None and is_negative(value):
                effective_ttl = negative_ttl_sec
            if effective_ttl > 0:
                self.put(namespace, key, value, ttl_sec=effective_ttl)
            return value

    def delete(self, namespace: str, key: str) -> None:
        with self.lock_for(namespace, key):
            self._entry_path(namespace, key).unlink(missing_ok=True)

    def clear(self) -> int:
        removed = 0
        if not self.root.is_dir():
            return removed
        for namespace in self.root.iterdir():
            if not namespace.is_dir():
                continue
            for entry in namespace.iterdir():
                if entry.is_file():
                    entry.unlink(missing_ok=True)
                    removed += 1
        return removed

    def stats(self) -> dict[str, int]:
        with self._stats_lock:
            return dict(self._stats)

    def _count(self, name: str) -> None:
        with self._stats_lock:
            self._stats[name] = self._stats.get(name, 0) + 1


def candidates_to_payload(candidates: list[Any]) -> list[dict[str, Any]]:
    """Sérialise des candidats du retrieval pour le cache."""
    return [
        {
            "provider": candidate.provider,
            "source_id": candidate.source_id,
            "title": candidate.title,
            "artist": candidate.artist,
            "duration_sec": candidate.duration_sec,
            "url": candidate.url,
            "local_path": str(candidate.local_path) if candidate.local_path else None,
            "container": candidate.container,
            "codec": candidate.codec,
            "bitrate": candidate.bitrate,
            "metadata": dict(candidate.metadata),
            "is_preview": candidate.is_preview,
        }
        for candidate in candidates
    ]


def candidates_from_payload(payload: Any) -> list[Any]:
    """Reconstruit des candidats depuis le cache, en ignorant une entrée invalide."""
    from .models import Candidate

    if not isinstance(payload, list):
        return []
    candidates: list[Candidate] = []
    for item in payload:
        if not isinstance(item, dict):
            continue
        provider = str(item.get("provider") or "")
        source_id = str(item.get("source_id") or "")
        if not provider or not source_id:
            continue
        duration = item.get("duration_sec")
        bitrate = item.get("bitrate")
        metadata = item.get("metadata")
        candidates.append(
            Candidate(
                provider=provider,
                source_id=source_id,
                title=str(item.get("title") or ""),
                artist=str(item.get("artist") or ""),
                duration_sec=(
                    float(duration)
                    if isinstance(duration, (int, float)) and not isinstance(duration, bool)
                    else None
                ),
                url=str(item.get("url")) if item.get("url") else None,
                local_path=Path(str(item["local_path"])) if item.get("local_path") else None,
                container=str(item.get("container") or ""),
                codec=str(item.get("codec") or ""),
                bitrate=int(bitrate) if isinstance(bitrate, int) else None,
                metadata=dict(metadata) if isinstance(metadata, dict) else {},
                is_preview=bool(item.get("is_preview")),
            )
        )
    return candidates


def search_cache_key(provider_name: str, query: Any) -> str:
    """Clé de recherche indépendante de la durée, pour réutiliser les variantes."""
    return "|".join((provider_name, query.normalized_title, query.normalized_artist))
