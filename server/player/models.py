"""Modèle de la file d'attente serveur : entrées, lecture et état.

Toutes les sérialisations JSON sont en camelCase. Les dates sont des secondes
epoch (`float`). Les identifiants d'entrée valent `q_` suivi de 12 caractères
hexadécimaux.
"""

from __future__ import annotations

import math
import secrets
from dataclasses import dataclass, field
from typing import Any

SOURCES = ("library", "deezer")
PREPARATIONS = ("pending", "preparing", "ready", "error")
PLAYBACK_STATUSES = ("idle", "playing", "paused")
REPORT_STATUSES = ("playing", "paused", "ended")
QUEUE_VERSION = 1


def new_entry_id() -> str:
    """Identifiant neuf : `q_` suivi de 12 caractères hexadécimaux."""
    return "q_" + secrets.token_hex(6)


def _finite_number(value: Any, default: float = 0.0) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    number = float(value)
    return number if math.isfinite(number) else default


def _text(value: Any) -> str:
    return value if isinstance(value, str) else ""


def _optional_text(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    return cleaned or None


@dataclass
class QueueEntry:
    id: str
    source: str
    title: str
    artist: str = ""
    album: str = ""
    duration_sec: float = 0.0
    path: str | None = None
    deezer_id: str | None = None
    isrc: str | None = None
    cover_url: str | None = None
    preview_url: str | None = None
    preparation: str = "pending"
    preparation_error: str = ""
    added_by: str = ""
    owner_tag: str = ""
    added_at: float = 0.0

    @property
    def identity(self) -> str:
        """Clé de dédoublonnage : bibliothèque, Deezer puis texte normalisé."""
        if self.source == "library":
            return f"library:{self.path or ''}"
        if self.deezer_id:
            return f"deezer:{self.deezer_id}"
        return f"text:{self.title.strip().lower()}|{self.artist.strip().lower()}"

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "source": self.source,
            "title": self.title,
            "artist": self.artist,
            "album": self.album,
            "durationSec": float(self.duration_sec),
            "path": self.path,
            "deezerId": self.deezer_id,
            "isrc": self.isrc,
            "coverUrl": self.cover_url,
            "previewUrl": self.preview_url,
            "preparation": self.preparation,
            "preparationError": self.preparation_error,
            "addedBy": self.added_by,
            "ownerTag": self.owner_tag,
            "addedAt": float(self.added_at),
        }

    @classmethod
    def from_dict(cls, payload: Any) -> QueueEntry | None:
        if not isinstance(payload, dict):
            return None
        entry_id = payload.get("id")
        source = payload.get("source")
        title = payload.get("title")
        if not isinstance(entry_id, str) or not entry_id:
            return None
        if source not in SOURCES:
            return None
        if not isinstance(title, str) or not title:
            return None
        preparation = payload.get("preparation")
        if preparation not in PREPARATIONS:
            return None
        return cls(
            id=entry_id,
            source=source,
            title=title,
            artist=_text(payload.get("artist")),
            album=_text(payload.get("album")),
            duration_sec=max(0.0, _finite_number(payload.get("durationSec"))),
            path=_optional_text(payload.get("path")),
            deezer_id=_optional_text(payload.get("deezerId")),
            isrc=_optional_text(payload.get("isrc")),
            cover_url=_optional_text(payload.get("coverUrl")),
            preview_url=_optional_text(payload.get("previewUrl")),
            preparation=preparation,
            preparation_error=_text(payload.get("preparationError")),
            added_by=_text(payload.get("addedBy"))[:40],
            owner_tag=_text(payload.get("ownerTag"))[:32],
            added_at=_finite_number(payload.get("addedAt")),
        )


@dataclass
class QueuePlayback:
    status: str = "idle"
    position_sec: float = 0.0
    updated_at: float = 0.0
    paused_by_user: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "positionSec": float(self.position_sec),
            "updatedAt": float(self.updated_at),
            "pausedByUser": self.paused_by_user,
        }

    @classmethod
    def from_dict(cls, payload: Any) -> QueuePlayback | None:
        if not isinstance(payload, dict):
            return None
        status = payload.get("status")
        if status not in PLAYBACK_STATUSES:
            return None
        return cls(
            status=status,
            position_sec=max(0.0, _finite_number(payload.get("positionSec"))),
            updated_at=_finite_number(payload.get("updatedAt")),
            paused_by_user=payload.get("pausedByUser") is True,
        )


@dataclass
class QueueState:
    version: int = QUEUE_VERSION
    revision: int = 0
    queue: list[QueueEntry] = field(default_factory=list)
    auto_queue: list[QueueEntry] = field(default_factory=list)
    current: QueueEntry | None = None
    current_auto: bool = False
    auto_play: bool = True
    playback: QueuePlayback = field(default_factory=QueuePlayback)
    updated_at: float = 0.0
    radio_seed: QueueEntry | None = None
    radio_seeds: list[QueueEntry] = field(default_factory=list)
    recent_played: list[str] = field(default_factory=list)
    rejected_artists: list[str] = field(default_factory=list)
    recent_artists: dict[str, float] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": self.version,
            "revision": self.revision,
            "queue": [entry.to_dict() for entry in self.queue],
            "autoQueue": [entry.to_dict() for entry in self.auto_queue],
            "current": self.current.to_dict() if self.current is not None else None,
            "currentAuto": self.current_auto,
            "autoPlay": self.auto_play,
            "playback": self.playback.to_dict(),
            "updatedAt": float(self.updated_at),
            "radioSeed": self.radio_seed.to_dict() if self.radio_seed is not None else None,
            "radioSeeds": [entry.to_dict() for entry in self.radio_seeds],
            "recentPlayed": list(self.recent_played),
            "rejectedArtists": list(self.rejected_artists),
            "recentArtists": dict(self.recent_artists),
        }

    @classmethod
    def from_dict(cls, payload: Any) -> QueueState | None:
        if not isinstance(payload, dict) or payload.get("version") != QUEUE_VERSION:
            return None
        revision = payload.get("revision")
        if isinstance(revision, bool) or not isinstance(revision, int) or revision < 0:
            return None
        raw_queue = payload.get("queue")
        if not isinstance(raw_queue, list):
            return None
        queue: list[QueueEntry] = []
        for item in raw_queue:
            entry = QueueEntry.from_dict(item)
            if entry is None:
                return None
            queue.append(entry)
        raw_auto = payload.get("autoQueue", [])
        if not isinstance(raw_auto, list):
            return None
        auto_queue: list[QueueEntry] = []
        for item in raw_auto:
            entry = QueueEntry.from_dict(item)
            if entry is None:
                return None
            auto_queue.append(entry)
        raw_current = payload.get("current")
        current = None if raw_current is None else QueueEntry.from_dict(raw_current)
        if raw_current is not None and current is None:
            return None
        playback = QueuePlayback.from_dict(payload.get("playback"))
        if playback is None:
            return None
        current_auto = payload.get("currentAuto", False)
        if not isinstance(current_auto, bool):
            return None
        auto_play = payload.get("autoPlay", True)
        if not isinstance(auto_play, bool):
            return None
        raw_seed = payload.get("radioSeed")
        radio_seed = None if raw_seed is None else QueueEntry.from_dict(raw_seed)
        if raw_seed is not None and radio_seed is None:
            return None
        raw_recent = payload.get("recentPlayed", [])
        recent_played = (
            [item for item in raw_recent if isinstance(item, str)]
            if isinstance(raw_recent, list)
            else []
        )
        raw_seeds = payload.get("radioSeeds", [])
        radio_seeds: list[QueueEntry] = []
        if isinstance(raw_seeds, list):
            for item in raw_seeds:
                entry = QueueEntry.from_dict(item)
                if entry is not None:
                    radio_seeds.append(entry)
        raw_rejected = payload.get("rejectedArtists", [])
        rejected_artists = (
            [item for item in raw_rejected if isinstance(item, str)]
            if isinstance(raw_rejected, list)
            else []
        )
        raw_recent_artists = payload.get("recentArtists", {})
        recent_artists: dict[str, float] = {}
        if isinstance(raw_recent_artists, dict):
            for key, value in raw_recent_artists.items():
                if isinstance(key, str) and isinstance(value, (int, float)):
                    recent_artists[key] = float(value)
        return cls(
            revision=revision,
            queue=queue,
            auto_queue=auto_queue,
            current=current,
            current_auto=current_auto,
            auto_play=auto_play,
            playback=playback,
            updated_at=_finite_number(payload.get("updatedAt")),
            radio_seed=radio_seed,
            radio_seeds=radio_seeds,
            recent_played=recent_played,
            rejected_artists=rejected_artists,
            recent_artists=recent_artists,
        )
