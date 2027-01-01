"""Worker de préparation en arrière-plan des entrées de la file.

Il prépare les morceaux une par une : téléchargement Deezer et analyse complète
mis en cache, pour que l'écran de show les démarre instantanément. Il ne lance
jamais l'analyse rapide du morceau courant, qui reste déclenchée par l'écran via
les endpoints existants.
"""

from __future__ import annotations

import logging
import threading
from dataclasses import replace
from pathlib import Path
from typing import Any

from ..analysis import PersistentAnalysis
from ..library import analysis_key_for, resolve_library_path, resolve_music_dir
from ..queue.deezer import lookup_for_queue_track, track_query
from ..queue.models import QueueTrack
from ..retrieve.cache import AudioCache
from ..retrieve.deezer import DeezerProvider
from ..retrieve.models import audio_cache_key
from ..retrieve.resolver import RetrievalError, resolve_track
from .search import fetch_deezer_cover

_LOGGER = logging.getLogger("night-light.player")


class PreparationWorker:
    def __init__(self, settings: Any, state: Any, manager: Any) -> None:
        self.settings = settings
        self.state = state
        self.manager = manager
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._engine: PersistentAnalysis | None = None

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name="player-preload", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        engine = self._engine
        self._engine = None
        if engine is not None:
            engine.stop()
        if self._thread is not None:
            self._thread.join(timeout=2.0)

    def wake(self) -> None:
        self._wake.set()

    def _run(self) -> None:
        while not self._stop.is_set():
            target = self.manager.next_pending_entry()
            if target is None:
                self._wake.wait(1.0)
                self._wake.clear()
                continue
            if self._stop.is_set():
                return
            if not self.manager.mark_preparing(target.id):
                continue
            outcome = "ready"
            error = ""
            try:
                self._prepare(target)
            except Exception as exception:  # noqa: BLE001 - une entrée ne tue pas le worker
                outcome = "error"
                error = str(exception)[:200]
                _LOGGER.warning("Préparation en échec · %r · %s", target.title, error)
            self.manager.finish_preparation(target.id, outcome, error)

    def _prepare(self, entry: Any) -> None:
        if entry.source == "library":
            self._prepare_library(entry)
            return
        if entry.source == "deezer":
            self._prepare_deezer(entry)
            return
        raise ValueError("Source inconnue.")

    def _record_duration(self, entry: Any, schema: Any) -> None:
        if not isinstance(schema, dict):
            return
        duration = schema.get("duration")
        if isinstance(duration, bool) or not isinstance(duration, (int, float)):
            return
        self.manager.record_probed_duration(entry.id, duration)

    def _prepare_library(self, entry: Any) -> None:
        root = resolve_music_dir(self.settings.music_dir)
        if root is None:
            raise RuntimeError("fichier_introuvable")
        target = resolve_library_path(root, entry.path or "")
        if target is None or not target.is_file():
            raise RuntimeError("fichier_introuvable")
        stat = target.stat()
        try:
            relative = target.relative_to(root.resolve()).as_posix()
        except (OSError, ValueError):
            relative = entry.path or ""
        key = analysis_key_for(root, relative, mtime_ns=stat.st_mtime_ns, size=stat.st_size)
        analysis_cache = getattr(self.state, "analysis_cache", None)
        cached = analysis_cache.get(key) if analysis_cache is not None else None
        if cached is not None:
            self._record_duration(entry, cached)
            return
        schema = self._analyze(target)
        self._record_duration(entry, schema)
        if analysis_cache is not None:
            analysis_cache.put(key, schema)

    def _prepare_deezer(self, entry: Any) -> None:
        if not getattr(self.settings, "deezer_arl", ""):
            raise RuntimeError("deezer_non_configure")
        track = QueueTrack(
            source="deezer",
            deezer_id=entry.deezer_id,
            isrc=entry.isrc,
            title=entry.title,
            artist=entry.artist,
            duration_ms=int(entry.duration_sec * 1000) if entry.duration_sec > 0 else None,
        )
        metadata_cache = getattr(self.state, "metadata_cache", None)
        lookup = lookup_for_queue_track(track, metadata_cache=metadata_cache)
        if not entry.cover_url:
            cover_id = entry.deezer_id or (
                lookup.candidate.source_id if lookup.candidate is not None else ""
            )
            cover = fetch_deezer_cover(cover_id, cache=metadata_cache)
            if cover:
                self.manager.set_cover(entry.id, cover)
        query = track_query(track, lookup.candidate)
        audio_key = audio_cache_key(query)
        analysis_key = audio_key
        audio_cache = AudioCache(Path(self.settings.cache_dir))
        analysis_cache = getattr(self.state, "analysis_cache", None)
        cached_analysis = analysis_cache.get(analysis_key) if analysis_cache is not None else None
        if cached_analysis is not None and audio_cache.get(audio_key) is not None:
            self._record_duration(entry, cached_analysis)
            return
        provider = DeezerProvider(
            arl=self.settings.deezer_arl,
            work_dir=Path(self.settings.cache_dir) / "streamrip",
        )
        try:
            result = resolve_track(
                query,
                provider,
                audio_cache,
                thresholds=provider.thresholds,
                preselected=[lookup.candidate] if lookup.candidate is not None else None,
                metadata_cache=metadata_cache,
            )
        except RetrievalError:
            if lookup.candidate is None:
                raise
            # Même repli que le flux de lecture : le candidat présélectionné
            # peut avoir disparu de Deezer, la recherche libre reste valable.
            result = resolve_track(
                query,
                provider,
                audio_cache,
                thresholds=provider.thresholds,
                metadata_cache=metadata_cache,
            )
        already_cached = analysis_cache.get(analysis_key) if analysis_cache is not None else None
        if already_cached is not None:
            self._record_duration(entry, already_cached)
            return
        schema = self._analyze(result.cache_entry_path)
        self._record_duration(entry, schema)
        if analysis_cache is not None:
            analysis_cache.put(analysis_key, schema)

    def _analyze(self, path: Path) -> dict[str, Any]:
        engine = self._engine
        if engine is None:
            engine = PersistentAnalysis()
            engine.start()
            self._engine = engine
        analysis = engine.analyze(
            path,
            replace(self.settings),
            timeout_sec=self.settings.analyze_timeout_sec,
        )
        from ..main import to_schema

        return to_schema(analysis)
