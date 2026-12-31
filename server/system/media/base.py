"""Contrat commun des fournisseurs de métadonnées média.

Les dataclasses `NowPlaying` et `PlaybackState` gardent exactement la forme
exposée par l'API : les fournisseurs ajoutent une plateforme derrière le même
contrat, sans changer les réponses du front.
"""

from __future__ import annotations

import queue
import re
import unicodedata
from collections.abc import Callable
from dataclasses import asdict, dataclass
from difflib import SequenceMatcher
from typing import Any, Protocol, runtime_checkable


@dataclass
class NowPlaying:
    available: bool
    player: str = ""
    status: str = "unknown"  # playing, paused, stopped, unknown
    title: str = ""
    artist: str = ""
    album: str = ""
    duration_sec: float | None = None
    position_sec: float | None = None
    updated_at: float = 0.0
    ambiguous: bool = False
    error: str = ""
    # Piste Deezer exacte quand le lecteur l'expose : elle évite une recherche
    # par titre seul, qui peut retomber sur une autre version (live, remix).
    deezer_id: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class PlaybackState:
    source: str = "none"
    available: bool = False
    title: str = ""
    artist: str = ""
    album: str = ""
    status: str = "stopped"
    position_ms: int = 0
    duration_ms: int | None = None
    captured_at: float = 0.0
    error: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@runtime_checkable
class MediaProvider(Protocol):
    """Fournisseur de métadonnées et de position d'un lecteur.

    Un fournisseur ne lève jamais : une plateforme sans backend renvoie un état
    `available: false` avec une raison lisible dans `detail()` et dans `error`.
    """

    name: str

    def available(self) -> bool: ...

    def detail(self) -> str: ...

    def start(self) -> bool: ...

    def stop(self) -> None: ...

    def now_playing(self) -> NowPlaying: ...

    def playback_state(
        self,
        *,
        title: str = "",
        artist: str = "",
        duration_sec: float = 0.0,
    ) -> PlaybackState: ...

    def subscribe(self) -> queue.Queue[dict[str, Any]]: ...

    def unsubscribe(self, subscriber: queue.Queue[dict[str, Any]]) -> None: ...

    def add_listener(self, listener: Callable[[NowPlaying], None]) -> None: ...

    def remove_listener(self, listener: Callable[[NowPlaying], None]) -> None: ...


def same_now_playing(left: NowPlaying, right: NowPlaying) -> bool:
    """Deux états décrivent-ils le même morceau ?

    La position et l'horodatage sont exclus : ils changent à chaque lecture et
    ne justifient pas de republier un morceau identique sur le flux SSE.
    """
    return (
        left.player == right.player
        and left.status == right.status
        and left.title == right.title
        and left.artist == right.artist
        and left.album == right.album
        and left.duration_sec == right.duration_sec
        and left.ambiguous == right.ambiguous
        and left.deezer_id == right.deezer_id
    )


def normalize_text(value: str | None) -> str:
    if not value:
        return ""
    if isinstance(value, list):
        value = " ".join(str(v) for v in value)
    value = str(value)
    value = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode("ascii")
    value = value.lower()
    # Variantes courantes enlevées sans distinguer les versions (least-impact).
    value = re.sub(r"\([^)]*\)", " ", value)
    for marker in (
        "feat",
        "ft",
        "featuring",
        "remaster",
        "remastered",
        "live",
        "remix",
        "edit",
    ):
        value = re.sub(rf"\b{marker}\b", " ", value)
    value = re.sub(r"[^a-z0-9]+", " ", value)
    return " ".join(value.split())


def text_similarity(left: str | None, right: str | None) -> float:
    left_n = normalize_text(left)
    right_n = normalize_text(right)
    if not left_n or not right_n:
        return 0.0 if (left_n or right_n) else 1.0
    if left_n == right_n:
        return 1.0
    return SequenceMatcher(None, left_n, right_n).ratio()


def match_playback(
    state: PlaybackState,
    *,
    title: str = "",
    artist: str = "",
    duration_sec: float = 0.0,
    title_threshold: float = 0.8,
    duration_tolerance_sec: float = 3.0,
) -> dict[str, Any]:
    reasons: list[str] = []
    if state.source == "none":
        return {
            "accepted": False,
            "title_similarity": 0.0,
            "artist_similarity": 0.0,
            "duration_delta_sec": None,
            "reasons": ("no_player",),
        }

    title_similarity = text_similarity(title, state.title) if title else 1.0
    artist_similarity = text_similarity(artist, state.artist) if artist else 1.0
    duration_delta: float | None = None
    if duration_sec > 0 and state.duration_ms is not None:
        duration_delta = abs((state.duration_ms / 1000.0) - duration_sec)

    if title.strip() and title_similarity < title_threshold:
        reasons.append("weak_title")
    if artist.strip() and state.artist and artist_similarity < 0.75:
        reasons.append("weak_artist")
    if duration_delta is not None and duration_delta > duration_tolerance_sec:
        reasons.append("duration_mismatch")
    if state.status != "playing":
        reasons.append("not_playing")

    accepted = not reasons
    return {
        "accepted": accepted,
        "title_similarity": round(title_similarity, 4),
        "artist_similarity": round(artist_similarity, 4),
        "duration_delta_sec": None if duration_delta is None else round(duration_delta, 3),
        "reasons": tuple(reasons),
    }


# Titres génériques exposés par les navigateurs quand une page joue de l'audio
# sans métadonnées Media Session (Chrome, Brave, Chromium). Ils ne désignent
# aucun morceau : les laisser passer déclenchait des résolutions de morceau
# fantôme « Un site est en train de lire un contenu multimédia ».
_GENERIC_MEDIA_TITLE = re.compile(
    r"^(un site est en train de lire|a site is playing|this site is playing)"
)


def is_generic_media_title(title: str | None) -> bool:
    """Vrai pour le titre générique d'un onglet navigateur qui joue de l'audio."""
    if not title:
        return False
    normalized = unicodedata.normalize("NFKD", str(title)).encode("ascii", "ignore").decode("ascii")
    normalized = " ".join(normalized.lower().split())
    return _GENERIC_MEDIA_TITLE.search(normalized) is not None
