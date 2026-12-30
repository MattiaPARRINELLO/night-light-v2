"""État persistant de la file d'attente du lecteur, source de vérité serveur.

Le manager porte toutes les mutations du §4 de `docs/player-queue.md`. Chaque
mutation incrémente `revision`, met `updatedAt` à l'heure courante, persiste
l'état de façon atomique et réveille le worker de préparation. Aucun callback
inter-thread n'est utilisé pour la diffusion WebSocket : l'API compare
`revision` périodiquement.
"""

from __future__ import annotations

import json
import logging
import math
import os
import random
import tempfile
import threading
import time
from contextlib import suppress
from dataclasses import replace
from pathlib import Path
from typing import Any

from .models import (
    REPORT_STATUSES,
    QueueEntry,
    QueuePlayback,
    QueueState,
    new_entry_id,
)
from .preload import PreparationWorker

_LOGGER = logging.getLogger("night-light.player")
QUEUE_FILE_NAME = "player-queue.json"
GUESTS_FILE_NAME = "player-guests.json"
# Mémoire de la radio : assez pour éviter qu'un thème ne se répète en boucle
# pendant une soirée, assez court pour ne pas peser dans le fichier d'état.
RECENT_PLAYED_LIMIT = 120
GUEST_MAX_TRACK_DURATION_SEC = 600.0
POSITION_PERSIST_INTERVAL_SEC = 5.0


def _safe_position(value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0.0
    number = float(value)
    if number != number or number in (float("inf"), float("-inf")):
        return 0.0
    return max(0.0, number)


def _clean_optional(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    return cleaned or None


class PlayerQueueManager:
    def __init__(self, settings: Any, state: Any) -> None:
        self.settings = settings
        self.state = state
        self.path = Path(settings.data_dir) / QUEUE_FILE_NAME
        self._guests_path = Path(settings.data_dir) / GUESTS_FILE_NAME
        self._lock = threading.RLock()
        self._state = self._load()
        self._last_played: QueueEntry | None = None
        # Propriétaire et heure d'ajout des entrées manuelles, persistés à
        # côté de la file pour que le quota invité survive à un redémarrage.
        self._owners: dict[str, tuple[str, float]] = self._load_owners()
        self._content_revision = self._state.revision
        self._last_playing_persist = float("-inf")
        self.preload = PreparationWorker(settings, state, self)

    def start(self) -> None:
        self.preload.start()

    def stop(self) -> None:
        self.preload.stop()

    def wake(self) -> None:
        self.preload.wake()

    @property
    def revision(self) -> int:
        with self._lock:
            return self._state.revision

    @property
    def content_revision(self) -> int:
        with self._lock:
            return self._content_revision

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return self._state.to_dict()

    def playback_update(self) -> dict[str, Any]:
        with self._lock:
            return {
                "revision": self._state.revision,
                "playback": self._state.playback.to_dict(),
                "updatedAt": self._state.updated_at,
            }

    def _load(self) -> QueueState:
        now = time.time()
        try:
            payload = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError, TypeError):
            return self._empty_state(now)
        loaded = QueueState.from_dict(payload)
        if loaded is None:
            return self._empty_state(now)
        # Au redémarrage, un morceau courant revient en pause à sa dernière
        # position : la lecture est une intention de l'écran, pas du serveur.
        if loaded.current is not None:
            if loaded.playback.status != "paused":
                loaded.playback.paused_by_user = False
            loaded.playback.status = "paused"
        else:
            loaded.playback.status = "idle"
            loaded.playback.position_sec = 0.0
        # Une préparation interrompue par un arrêt doit être rejouée, sinon
        # l'entrée reste bloquée en « preparing » pour toujours.
        for entry in [loaded.current, *loaded.queue, *loaded.auto_queue]:
            if entry is not None and entry.preparation == "preparing":
                entry.preparation = "pending"
        return loaded

    @staticmethod
    def _empty_state(now: float) -> QueueState:
        return QueueState(playback=QueuePlayback(updated_at=now), updated_at=now)

    def _load_owners(self) -> dict[str, tuple[str, float]]:
        try:
            payload = json.loads(self._guests_path.read_text(encoding="utf-8"))
        except (OSError, ValueError, TypeError):
            return {}
        raw = payload.get("owners") if isinstance(payload, dict) else None
        if not isinstance(raw, dict):
            return {}
        queued = {entry.id for entry in self._state.queue}
        if self._state.current is not None:
            queued.add(self._state.current.id)
        owners: dict[str, tuple[str, float]] = {}
        for entry_id, value in raw.items():
            if not isinstance(entry_id, str) or entry_id not in queued:
                continue
            if not isinstance(value, dict):
                continue
            owner = value.get("owner")
            added_at = value.get("addedAt")
            if not isinstance(owner, str) or owner == "":
                continue
            if isinstance(added_at, bool) or not isinstance(added_at, (int, float)):
                continue
            owners[entry_id] = (owner, float(added_at))
        return owners

    def _persist_locked(self) -> None:
        payload = self._state.to_dict()
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            descriptor, temporary = tempfile.mkstemp(
                dir=str(self.path.parent), prefix=".player-queue-", suffix=".json"
            )
            try:
                with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                    json.dump(payload, handle, ensure_ascii=False, indent=2)
                    handle.write("\n")
                os.replace(temporary, self.path)
            except BaseException:
                with suppress(OSError):
                    os.unlink(temporary)
                raise
        except OSError as error:
            _LOGGER.warning("File d'attente non persistée · %s", error)
        payload_owners = {
            "version": 1,
            "owners": {
                entry_id: {"owner": owner, "addedAt": added_at}
                for entry_id, (owner, added_at) in self._owners.items()
            },
        }
        try:
            self._guests_path.parent.mkdir(parents=True, exist_ok=True)
            descriptor, temporary = tempfile.mkstemp(
                dir=str(self._guests_path.parent), prefix=".player-guests-", suffix=".json"
            )
            try:
                with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                    json.dump(payload_owners, handle, ensure_ascii=False, indent=2)
                    handle.write("\n")
                os.replace(temporary, self._guests_path)
            except BaseException:
                with suppress(OSError):
                    os.unlink(temporary)
                raise
        except OSError as error:
            _LOGGER.warning("Propriétaires invités non persistés · %s", error)

    def _commit_locked(self) -> None:
        self._state.revision += 1
        self._content_revision = self._state.revision
        self._state.updated_at = time.time()
        self._persist_locked()
        self.preload.wake()

    def _commit_playback_locked(self, *, persist: bool = False) -> None:
        self._state.revision += 1
        self._state.updated_at = time.time()
        if persist:
            self._persist_locked()

    def _remember_current_locked(self) -> None:
        current = self._state.current
        if current is None:
            return
        self._last_played = replace(current)
        identity = current.identity
        recent = [item for item in self._state.recent_played if item != identity]
        recent.append(identity)
        self._state.recent_played = recent[-RECENT_PLAYED_LIMIT:]
        self._owners.pop(current.id, None)
        artist_key = current.artist.strip().lower()
        if artist_key != "":
            now = time.time()
            recent_artists = {
                key: at
                for key, at in self._state.recent_artists.items()
                if now - at < 7 * 24 * 3600
            }
            recent_artists[artist_key] = now
            self._state.recent_artists = recent_artists
        # Seul un morceau lancé à la main définit le thème de la radio. Un
        # morceau suggéré ne devient jamais la nouvelle graine : sinon le thème
        # dérive de proche en proche jusqu'à n'avoir plus de rapport.
        if not self._state.current_auto:
            self._set_radio_seed_locked(current)

    def _set_radio_seed_locked(self, entry: QueueEntry) -> None:
        seed = self._state.radio_seed
        if seed is not None and seed.identity == entry.identity:
            return
        self._state.radio_seed = replace(entry)
        seeds = [replace(entry)] + [
            item for item in self._state.radio_seeds if item.identity != entry.identity
        ]
        self._state.radio_seeds = seeds[:3]

    def _all_entries_locked(self) -> list[QueueEntry]:
        entries: list[QueueEntry] = []
        if self._state.current is not None:
            entries.append(self._state.current)
        entries.extend(self._state.queue)
        entries.extend(self._state.auto_queue)
        return entries

    def _find_entry_locked(self, entry_id: str) -> QueueEntry | None:
        current = self._state.current
        if current is not None and current.id == entry_id:
            return current
        for entry in self._state.queue:
            if entry.id == entry_id:
                return entry
        for entry in self._state.auto_queue:
            if entry.id == entry_id:
                return entry
        return None

    def _new_id_locked(self) -> str:
        used = {entry.id for entry in self._all_entries_locked()}
        while True:
            candidate = new_entry_id()
            if candidate not in used:
                return candidate

    def _candidate_entry(
        self,
        *,
        source: str,
        title: str,
        artist: str = "",
        album: str = "",
        duration_sec: float = 0.0,
        path: str | None = None,
        deezer_id: str | None = None,
        isrc: str | None = None,
        cover_url: str | None = None,
        preview_url: str | None = None,
        explicit: Any = None,
        owner_tag: str = "",
        added_by: str = "",
    ) -> QueueEntry:
        clean_title = (title or "").strip()
        if not clean_title:
            raise ValueError("Le titre est obligatoire.")
        if source == "library":
            clean_path = (path or "").strip()
            if not clean_path:
                raise ValueError("Le chemin est obligatoire pour un morceau de bibliothèque.")
            entry_path: str | None = clean_path
            entry_deezer_id: str | None = None
            entry_isrc: str | None = None
        elif source == "deezer":
            entry_path = None
            entry_deezer_id = _clean_optional(deezer_id)
            entry_isrc = _clean_optional(isrc)
        else:
            raise ValueError("Source inconnue.")
        return QueueEntry(
            id="",
            source=source,
            title=clean_title,
            artist=(artist or "").strip(),
            album=(album or "").strip(),
            duration_sec=max(0.0, float(duration_sec or 0.0)),
            path=entry_path,
            deezer_id=entry_deezer_id,
            isrc=entry_isrc,
            cover_url=_clean_optional(cover_url),
            preview_url=_clean_optional(preview_url),
            preparation="pending",
            preparation_error="",
            added_by=(added_by or "").strip()[:40],
            owner_tag=(owner_tag or "").strip()[:32],
            added_at=time.time(),
        )

    def add_entry(
        self,
        *,
        owner_id: str | None = None,
        owner_tag: str = "",
        insert_next: bool = False,
        **fields: Any,
    ) -> dict[str, Any]:
        candidate = self._candidate_entry(owner_tag=owner_tag, **fields)
        with self._lock:
            if any(entry.identity == candidate.identity for entry in self._all_entries_locked()):
                return self._state.to_dict()
            candidate.id = self._new_id_locked()
            if insert_next:
                self._state.queue.insert(0, candidate)
            else:
                self._state.queue.append(candidate)
            if owner_id:
                self._owners[candidate.id] = (owner_id, candidate.added_at)
            self._commit_locked()
            return self._state.to_dict()

    def add_entries(
        self,
        payloads: list[dict[str, Any]],
        *,
        shuffle: bool = False,
        play: bool = False,
        replace: bool = False,
        owner_id: str | None = None,
        owner_tag: str = "",
    ) -> dict[str, Any]:
        """Ajout groupé : playlist entière, éventuellement mélangée et lancée."""
        candidates = [self._candidate_entry(owner_tag=owner_tag, **payload) for payload in payloads]
        with self._lock:
            if replace:
                for removed in self._state.queue:
                    self._owners.pop(removed.id, None)
                self._state.queue = []
                if play:
                    self._remember_current_locked()
                    self._state.current = None
            seen = {entry.identity for entry in self._all_entries_locked()}
            used_ids = {entry.id for entry in self._all_entries_locked()}
            fresh: list[QueueEntry] = []
            for candidate in candidates:
                if candidate.identity in seen:
                    continue
                seen.add(candidate.identity)
                while True:
                    identifier = new_entry_id()
                    if identifier not in used_ids:
                        break
                used_ids.add(identifier)
                candidate.id = identifier
                fresh.append(candidate)
            if shuffle:
                random.shuffle(fresh)
            self._state.queue.extend(fresh)
            if owner_id:
                for entry in fresh:
                    self._owners[entry.id] = (owner_id, entry.added_at)
            if play:
                now = time.time()
                if fresh:
                    self._remember_current_locked()
                    played = fresh[0]
                    self._state.queue.remove(played)
                    self._state.current = played
                    self._state.current_auto = False
                    self._set_radio_seed_locked(played)
                    self._state.playback = QueuePlayback(
                        status="playing", position_sec=0.0, updated_at=now
                    )
                elif replace:
                    self._state.current = None
                    self._state.current_auto = False
                    self._state.playback = QueuePlayback(
                        status="idle", position_sec=0.0, updated_at=now
                    )
            self._commit_locked()
            return self._state.to_dict()

    def add_auto_entries(
        self, payloads: list[dict[str, Any]], *, play: bool = False
    ) -> dict[str, Any]:
        """Ajoute des suggestions à la file automatique, sans toucher à la manuelle."""
        candidates = [self._candidate_entry(**payload) for payload in payloads]
        with self._lock:
            seen = {entry.identity for entry in self._all_entries_locked()}
            seen.update(self._state.recent_played)
            used_ids = {entry.id for entry in self._all_entries_locked()}
            fresh: list[QueueEntry] = []
            for candidate in candidates:
                if candidate.identity in seen:
                    continue
                seen.add(candidate.identity)
                while True:
                    identifier = new_entry_id()
                    if identifier not in used_ids:
                        break
                used_ids.add(identifier)
                candidate.id = identifier
                fresh.append(candidate)
            random.shuffle(fresh)
            self._state.auto_queue.extend(fresh)
            if (
                play
                and self._state.auto_play
                and self._state.current is None
                and self._state.auto_queue
            ):
                now = time.time()
                played = self._state.auto_queue.pop(0)
                self._state.current = played
                self._state.current_auto = True
                self._state.playback = QueuePlayback(
                    status="playing", position_sec=0.0, updated_at=now
                )
            self._commit_locked()
            return self._state.to_dict()

    def guest_summary(self) -> list[dict[str, Any]]:
        """Liste des invités ayant des morceaux en attente, pour l'opérateur."""
        with self._lock:
            found: dict[str, dict[str, Any]] = {}
            for entry in self._state.queue:
                owner_info = self._owners.get(entry.id)
                if owner_info is None:
                    continue
                owner = owner_info[0]
                slot = found.setdefault(owner, {"owner": owner, "name": entry.added_by, "count": 0})
                if slot["name"] == "" and entry.added_by:
                    slot["name"] = entry.added_by
                slot["count"] += 1
            return sorted(found.values(), key=lambda item: item["name"].lower())

    def remove_owner_entries(self, owner_id: str) -> dict[str, Any]:
        with self._lock:
            kept = []
            for entry in self._state.queue:
                owner_info = self._owners.get(entry.id)
                if owner_info is not None and owner_info[0] == owner_id:
                    self._owners.pop(entry.id, None)
                    continue
                kept.append(entry)
            self._state.queue = kept
            self._commit_locked()
            return self._state.to_dict()

    def owner_queue_count(self, owner_id: str) -> int:
        """Nombre de morceaux encore en attente ajoutés par cet invité."""
        with self._lock:
            return sum(
                1
                for entry in self._state.queue
                if self._owners.get(entry.id, ("", 0.0))[0] == owner_id
            )

    def remove_own_entry(
        self, entry_id: str, owner_id: str, *, window_sec: float = 60.0, now: float | None = None
    ) -> dict[str, Any]:
        """Retire une entrée ajoutée par cet invité pendant sa fenêtre d'annulation."""
        with self._lock:
            current_time = time.time() if now is None else now
            for index, entry in enumerate(self._state.queue):
                if entry.id != entry_id:
                    continue
                self._check_own_window_locked(entry_id, owner_id, current_time, window_sec)
                del self._state.queue[index]
                self._owners.pop(entry_id, None)
                self._commit_locked()
                return self._state.to_dict()
            current = self._state.current
            if current is not None and current.id == entry_id:
                self._check_own_window_locked(entry_id, owner_id, current_time, window_sec)
                self._owners.pop(entry_id, None)
                if self._state.queue:
                    following = self._state.queue.pop(0)
                    self._owners.pop(following.id, None)
                    self._state.current = following
                    self._state.current_auto = False
                    self._set_radio_seed_locked(following)
                    self._state.playback = QueuePlayback(
                        status="playing", position_sec=0.0, updated_at=current_time
                    )
                else:
                    self._state.current = None
                    self._state.current_auto = False
                    self._state.playback = QueuePlayback(
                        status="idle", position_sec=0.0, updated_at=current_time
                    )
                self._commit_locked()
                return self._state.to_dict()
            raise KeyError(entry_id)

    def _check_own_window_locked(
        self, entry_id: str, owner_id: str, current_time: float, window_sec: float
    ) -> None:
        owner, added_at = self._owners.get(entry_id, ("", 0.0))
        if owner != owner_id:
            raise PermissionError("Cette entrée n'est pas la tienne.")
        if current_time - added_at > window_sec:
            raise ValueError("Trop tard pour annuler ce morceau.")

    def remove_entry(self, entry_id: str) -> dict[str, Any]:
        with self._lock:
            for index, entry in enumerate(self._state.queue):
                if entry.id == entry_id:
                    del self._state.queue[index]
                    self._owners.pop(entry_id, None)
                    self._commit_locked()
                    return self._state.to_dict()
            for index, entry in enumerate(self._state.auto_queue):
                if entry.id == entry_id:
                    del self._state.auto_queue[index]
                    self._commit_locked()
                    return self._state.to_dict()
            current = self._state.current
            if current is not None and current.id == entry_id:
                self._remember_current_locked()
                self._owners.pop(entry_id, None)
                self._state.current = None
                self._state.current_auto = False
                self._state.playback = QueuePlayback(
                    status="idle", position_sec=0.0, updated_at=time.time()
                )
                self._commit_locked()
                return self._state.to_dict()
            raise KeyError(entry_id)

    def move_entry(self, entry_id: str, index: int) -> dict[str, Any]:
        if isinstance(index, bool) or not isinstance(index, int):
            raise ValueError("L'index doit être un entier.")
        with self._lock:
            position = next(
                (
                    position
                    for position, entry in enumerate(self._state.queue)
                    if entry.id == entry_id
                ),
                None,
            )
            if position is None:
                raise KeyError(entry_id)
            entry = self._state.queue.pop(position)
            target = max(0, min(index, len(self._state.queue)))
            self._state.queue.insert(target, entry)
            self._commit_locked()
            return self._state.to_dict()

    def play_entry(self, entry_id: str) -> dict[str, Any]:
        with self._lock:
            now = time.time()
            current = self._state.current
            if current is not None and current.id == entry_id:
                self._state.playback = QueuePlayback(
                    status="playing", position_sec=0.0, updated_at=now
                )
                self._commit_locked()
                return self._state.to_dict()
            for index, entry in enumerate(self._state.queue):
                if entry.id == entry_id:
                    self._remember_current_locked()
                    del self._state.queue[index]
                    self._state.current = entry
                    self._state.current_auto = False
                    self._set_radio_seed_locked(entry)
                    self._state.playback = QueuePlayback(
                        status="playing", position_sec=0.0, updated_at=now
                    )
                    self._commit_locked()
                    return self._state.to_dict()
            for index, entry in enumerate(self._state.auto_queue):
                if entry.id == entry_id:
                    self._remember_current_locked()
                    del self._state.auto_queue[index]
                    self._state.current = entry
                    self._state.current_auto = True
                    self._state.playback = QueuePlayback(
                        status="playing", position_sec=0.0, updated_at=now
                    )
                    self._commit_locked()
                    return self._state.to_dict()
            raise KeyError(entry_id)

    def next_entry(self) -> dict[str, Any]:
        with self._lock:
            self._advance_locked(skipped=True)
            return self._state.to_dict()

    def _advance_locked(self, *, skipped: bool = False) -> None:
        now = time.time()
        if (
            skipped
            and self._state.current is not None
            and self._state.current_auto
            and self._state.playback.position_sec < 30
        ):
            artist = self._state.current.artist.strip().lower()
            if artist != "":
                rejected = [item for item in self._state.rejected_artists if item != artist]
                rejected.append(artist)
                self._state.rejected_artists = rejected[-30:]
        self._remember_current_locked()
        if self._state.queue:
            self._state.current = self._state.queue.pop(0)
            self._state.current_auto = False
            self._set_radio_seed_locked(self._state.current)
            self._state.playback = QueuePlayback(status="playing", position_sec=0.0, updated_at=now)
        elif self._state.auto_play and self._state.auto_queue:
            self._state.current = self._state.auto_queue.pop(0)
            self._state.current_auto = True
            self._state.playback = QueuePlayback(status="playing", position_sec=0.0, updated_at=now)
        else:
            self._state.current = None
            self._state.current_auto = False
            self._state.playback = QueuePlayback(status="idle", position_sec=0.0, updated_at=now)
        self._commit_locked()

    def reject_artist(self, artist: str) -> dict[str, Any]:
        key = artist.strip().lower()
        if key != "":
            with self._lock:
                rejected = [item for item in self._state.rejected_artists if item != key]
                rejected.append(key)
                self._state.rejected_artists = rejected[-30:]
                self._commit_locked()
        return self._state.to_dict()

    def recommendation_context(self) -> dict[str, Any]:
        """Tout ce dont la découverte a besoin : graines, exclusions, goût."""
        with self._lock:
            seeds = [
                {"title": item.title, "artist": item.artist, "deezer_id": item.deezer_id}
                for item in self._state.radio_seeds
            ]
            seed = self.recommendation_seed()
            if not seeds and seed is not None:
                seeds = [seed]
            now = time.time()
            familiar = {
                key for key, at in self._state.recent_artists.items() if now - at < 7 * 24 * 3600
            }
            return {
                "seed": seed,
                "seeds": seeds,
                "excluded": self.recommendation_exclusions(),
                "excluded_artists": set(self._state.rejected_artists),
                "familiar_artists": familiar,
            }

    def recommendation_seed(self) -> dict[str, str | None] | None:
        """Morceau de référence pour les suggestions (thème de la soirée)."""
        with self._lock:
            seed = self._state.radio_seed
            if seed is None and self._state.current is not None and not self._state.current_auto:
                seed = self._state.current
            if seed is None:
                seed = self._last_played
            if seed is None:
                return None
            return {
                "title": seed.title,
                "artist": seed.artist,
                "deezer_id": seed.deezer_id,
            }

    def recommendation_exclusions(self) -> set[str]:
        """Identifiants Deezer déjà dans la file ou joués récemment."""
        with self._lock:
            excluded: set[str] = set()
            entries = list(self._state.queue) + list(self._state.auto_queue)
            if self._state.current is not None:
                entries.append(self._state.current)
            for entry in entries:
                if entry.deezer_id:
                    excluded.add(entry.deezer_id)
            for identity in self._state.recent_played:
                if identity.startswith("deezer:"):
                    value = identity[len("deezer:") :]
                    if value:
                        excluded.add(value)
            return excluded

    def radio_target(self) -> tuple[QueueEntry, bool] | None:
        """Morceau de départ de la radio et s'il faut le lancer tout de suite.

        La graine est le dernier morceau lancé à la main, jamais une suggestion
        auto : le thème reste stable toute la soirée tant qu'un nouveau morceau
        manuel ne le change pas.
        """
        with self._lock:
            if not self._state.auto_play:
                return None
            # La file manuelle a toujours la priorité : pas de radio tant qu'elle
            # n'est pas vide, ni quand la file automatique a déjà de quoi jouer.
            if self._state.queue or self._state.auto_queue:
                return None
            current = self._state.current
            if current is not None and not self._state.current_auto:
                return replace(current), False
            seed = self._state.radio_seed
            if seed is None and self._last_played is not None:
                seed = self._last_played
            if seed is None:
                return None
            return replace(seed), current is None

    def set_paused(self, paused: bool) -> dict[str, Any]:
        with self._lock:
            status = self._state.playback.status
            changed = False
            if paused and self._state.current is not None and status == "playing":
                self._state.playback.status = "paused"
                self._state.playback.paused_by_user = True
                changed = True
            elif not paused and self._state.current is not None and status == "paused":
                self._state.playback.status = "playing"
                self._state.playback.paused_by_user = False
                changed = True
            if changed:
                self._state.playback.updated_at = time.time()
                self._commit_locked()
            return self._state.to_dict()

    def clear(self) -> dict[str, Any]:
        with self._lock:
            for entry in self._state.queue:
                self._owners.pop(entry.id, None)
            self._state.queue = []
            self._commit_locked()
            return self._state.to_dict()

    def clear_auto(self) -> dict[str, Any]:
        with self._lock:
            self._state.auto_queue = []
            self._commit_locked()
            return self._state.to_dict()

    def set_auto_enabled(self, enabled: bool) -> dict[str, Any]:
        with self._lock:
            self._state.auto_play = enabled
            if not enabled:
                self._state.auto_queue = []
            self._commit_locked()
            return self._state.to_dict()

    def report_playback(self, entry_id: str, position_sec: Any, status: str) -> dict[str, Any]:
        if status not in REPORT_STATUSES:
            raise ValueError("Statut de lecture inconnu.")
        with self._lock:
            current = self._state.current
            if current is None or entry_id != current.id:
                return self._state.to_dict()
            if status == "ended":
                self._advance_locked()
                return self._state.to_dict()
            self._state.playback.status = status
            self._state.playback.paused_by_user = status == "paused"
            self._state.playback.position_sec = _safe_position(position_sec)
            self._state.playback.updated_at = time.time()
            now = time.monotonic()
            persist = status == "paused" or (
                now - self._last_playing_persist >= POSITION_PERSIST_INTERVAL_SEC
            )
            if persist:
                self._last_playing_persist = now
            self._commit_playback_locked(persist=persist)
            return self._state.to_dict()

    def record_probed_duration(self, entry_id: str, actual_duration_sec: Any) -> bool:
        """Confronte la durée annoncée à la durée réelle sondée du fichier."""
        if isinstance(actual_duration_sec, bool) or not isinstance(
            actual_duration_sec, (int, float)
        ):
            return False
        actual = float(actual_duration_sec)
        if not math.isfinite(actual) or actual <= 0:
            return False
        with self._lock:
            entry = self._find_entry_locked(entry_id)
            if entry is None:
                return False
            guest_owned = entry_id in self._owners
            declared = entry.duration_sec
            if guest_owned and actual > GUEST_MAX_TRACK_DURATION_SEC:
                raise ValueError("morceau_trop_long")
            if declared <= 0:
                entry.duration_sec = round(actual, 3)
                self._commit_locked()
                return True
            tolerance = max(2.0, actual * 0.02)
            if abs(declared - actual) > tolerance:
                raise ValueError("duree_incoherente")
            return False

    def set_cover(self, entry_id: str, cover_url: str) -> bool:
        """Renseigne la pochette d'une entrée qui n'en avait pas encore."""
        cleaned = _clean_optional(cover_url)
        if cleaned is None:
            return False
        with self._lock:
            entry = self._find_entry_locked(entry_id)
            if entry is None or entry.cover_url == cleaned:
                return False
            entry.cover_url = cleaned
            self._commit_locked()
            return True

    def next_pending_entry(self) -> QueueEntry | None:
        """Prochaine entrée à préparer : le courant d'abord, puis la file."""
        with self._lock:
            current = self._state.current
            if current is not None and current.preparation == "pending":
                return replace(current)
            for entry in self._state.queue:
                if entry.preparation == "pending":
                    return replace(entry)
            for entry in self._state.auto_queue:
                if entry.preparation == "pending":
                    return replace(entry)
            return None

    def mark_preparing(self, entry_id: str) -> bool:
        with self._lock:
            entry = self._find_entry_locked(entry_id)
            if entry is None or entry.preparation != "pending":
                return False
            entry.preparation = "preparing"
            entry.preparation_error = ""
            self._commit_locked()
            return True

    def finish_preparation(self, entry_id: str, outcome: str, error: str = "") -> bool:
        if outcome not in ("ready", "error"):
            raise ValueError("Issue de préparation inconnue.")
        with self._lock:
            entry = self._find_entry_locked(entry_id)
            if entry is None or entry.preparation != "preparing":
                return False
            entry.preparation = outcome
            entry.preparation_error = error[:200] if outcome == "error" else ""
            self._commit_locked()
            return True
