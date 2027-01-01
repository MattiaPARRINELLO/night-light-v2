"""API d'analyse et de lecture des morceaux pour Night Light.

Usage strictement personnel : aucune authentification, aucune base de données,
et le serveur écoute par défaut sur 127.0.0.1 uniquement.
"""

from __future__ import annotations

import asyncio
import atexit
import json
import logging
import os
import platform
import queue
import re
import shutil
import sys
import tempfile
import threading
import time
from collections.abc import AsyncIterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, replace
from importlib import metadata
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    PlainTextResponse,
    Response,
    StreamingResponse,
)
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import sniff
from .analysis import (
    ANALYZER_VERSION,
    AnalysisError,
    AnalysisResult,
    analyze_file,
    analyze_with_timeout,
    start_analysis_worker,
    stop_analysis_worker,
    warmup,
)
from .analysis_cache import AnalysisCache
from .cache_admin import CACHE_TARGETS, cache_report, ensure_cache_owned, purge_cache
from .config import (
    Settings,
    apply_settings,
    frontend_dist_dir,
    is_loopback_host,
    load_settings,
    save_deezer_arl,
    save_groq_key,
    settings_view,
)
from .dmx import ws as dmx_ws
from .dmx_state import STATE_FILE_NAME, DmxStateError, DmxStateStore
from .library import (
    AUDIO_EXTENSIONS,
    analysis_key_for,
    apply_override_values,
    is_audio_file,
    probe_file,
    resolve_library_path,
    resolve_music_dir,
    scan_folder,
    scan_progress,
    status_for,
)
from .library_history import LibraryHistory
from .library_overrides import LibraryOverrides
from .local_cache import LocalUploadCache, content_hash, probe_metadata
from .logs import configure_logging, duration, short_id, size_text
from .lyrics import (
    GroqClient,
    LyricsAlignment,
    LyricsService,
    apply_chorus_sections,
    suspect_word_timings,
)
from .player.api import attach_player_api
from .player.covers import allowed_cover_url, cover_for_library, fetch_remote_cover
from .player.manager import PlayerQueueManager
from .player.search import configure_metadata_cache
from .queue.deezer import lookup_for_queue_track, track_query
from .queue.manager import QueueManager
from .queue.models import QueueTrack
from .relay import attach_control_relay
from .remote_access import (
    attach_remote_access,
    client_role,
    effective_client_host,
    generate_guest_token,
    generate_remote_token,
    is_loopback_client,
    is_public_request,
)
from .retrieve.cache import AudioCache
from .retrieve.deezer import DeezerProvider
from .retrieve.metadata_cache import MetadataCache
from .retrieve.models import Candidate, TrackQuery, audio_cache_key, normalize_text
from .retrieve.resolver import RetrievalError, resolve_track
from .store import SessionStore
from .system import get_capture_provider, get_media_provider, match_playback

APP_VERSION = "2.2.0"
APP_TITLE = "Night Light · analyse audio"
MAX_ACTIVE_JOBS = 24
DEMO_DIR = Path(__file__).resolve().parent.parent / "assets" / "demo"
_LOGGER = logging.getLogger("night-light.resolve")
configure_logging()
PURGE_INTERVAL_SEC = 20

AUDIO_MEDIA_TYPES = {
    "mp3": "audio/mpeg",
    "wav": "audio/wav",
    "flac": "audio/flac",
    "ogg": "audio/ogg",
    "m4a": "audio/mp4",
    "webm": "audio/webm",
    "aiff": "audio/aiff",
}


def package_version(name: str) -> str:
    try:
        return metadata.version(name)
    except metadata.PackageNotFoundError:
        return "inconnue"


class ResolveRequest(BaseModel):
    title: str
    artist: str = ""
    duration_sec: float | None = None
    duration: float | None = None
    track_key: str | None = None
    deezer_id: str | None = None
    isrc: str | None = None
    background: bool = False


class LibraryPlayRequest(BaseModel):
    """Chemin relatif d'un morceau de la bibliothèque locale."""

    path: str


class LibraryMetadataRequest(BaseModel):
    """Correction manuelle des métadonnées d'un morceau de la bibliothèque."""

    path: str
    title: str
    artist: str = ""
    album: str = ""


class PurgeCacheRequest(BaseModel):
    target: str
    confirm: bool = False


@dataclass(frozen=True)
class PendingResolve:
    """Une résolution en attente, prête à être exécutée plus tard."""

    job_id: str
    title: str
    artist: str
    duration_sec: float
    track_key: str
    deezer_id: str | None = None
    isrc: str | None = None
    background: bool = False


class AppState:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        # Le dossier de cache réellement utilisé, figé au démarrage : un
        # changement de `cacheDir` ne s'applique qu'après redémarrage, donc
        # l'inventaire et la purge doivent viser cet emplacement, pas la valeur
        # déjà modifiée dans `settings`.
        self.cache_dir = Path(settings.cache_dir)
        if not ensure_cache_owned(self.cache_dir):
            _LOGGER.warning("Dossier de cache non reconnu, purge désactivée · %s", self.cache_dir)
        self.store = SessionStore(Path(settings.session_dir), settings.session_ttl_sec)
        self.analysis_cache = AnalysisCache(
            Path(settings.cache_dir) / "analysis",
            version=ANALYZER_VERSION,
            max_bytes=settings.analysis_cache_max_bytes,
        )
        self.audio_cache = AudioCache(Path(settings.cache_dir))
        self.metadata_cache = MetadataCache(Path(settings.cache_dir) / "metadata")
        configure_metadata_cache(self.metadata_cache)
        self.local_cache = LocalUploadCache(
            Path(settings.cache_dir) / "local-uploads",
            max_bytes=settings.local_cache_max_bytes,
        )
        # La clé peut venir de `secrets.json` : elle est passée explicitement,
        # pas seulement lue depuis l'environnement par le client.
        self.lyrics = LyricsService(
            Path(settings.cache_dir) / "lyrics",
            groq=GroqClient(api_key=settings.groq_api_key),
        )
        self.history = LibraryHistory(Path(settings.data_dir) / "library-history.json")
        self.overrides = LibraryOverrides(Path(settings.data_dir) / "library-overrides.json")
        # Setup DMX de la salle : patch, presets et preset actif. Stocké avec les
        # données de l'application, pas dans le navigateur, dont le profil est
        # temporaire et le port aléatoire.
        self.dmx = DmxStateStore(Path(settings.data_dir) / STATE_FILE_NAME)
        self.aligner = LyricsAlignment(
            Path(settings.cache_dir) / "lyrics-align",
            model_size=settings.whisper_model,
            enabled=settings.whisper_enabled,
        )
        self.executor = ThreadPoolExecutor(
            max_workers=settings.workers, thread_name_prefix="analysis"
        )
        self.purge_task: asyncio.Task[None] | None = None
        self.current_track_key = ""
        self.resolve_pending = False
        # Les résolutions attendent dans une **pile**, pas une file : le morceau
        # le plus récent est dépilé en premier, donc celui qu'on écoute est
        # téléchargé et analysé avant les morceaux qu'on a sautés. Ces derniers
        # restent dans la pile : ils sont téléchargés ensuite (mis en cache, donc
        # « en stock »), mais jamais analysés ni affichés — `current_track_key`
        # les marque comme périmés.
        self._resolve_cond = threading.Condition()
        self._resolve_stack: list[PendingResolve] = []
        self._resolve_stop = False
        self._resolve_thread: threading.Thread | None = None
        self.now_playing_key = ""
        self.active_analyses = 0
        self.media = get_media_provider(settings)
        self.capture = get_capture_provider(settings)
        self.queue = QueueManager(settings, self)
        self.player = PlayerQueueManager(settings, self)
        self.media.add_listener(self._on_now_playing)

    @staticmethod
    def _same_track(left: str, right: str) -> bool:
        return normalize_text(left.replace("|", " ")) == normalize_text(right.replace("|", " "))

    def _on_now_playing(self, state: Any) -> None:
        """Suit la piste réellement jouée, pour interrompre une analyse périmée."""
        title = getattr(state, "title", "").strip()
        artist = getattr(state, "artist", "").strip()
        self.now_playing_key = f"{title}|{artist}" if title else ""
        player = getattr(state, "player", "")
        if title:
            self.queue.on_mpris_change(player, title, artist)

    def _cancellation_check(self, track_key: str) -> Any:
        """Annule l'analyse si MPRIS est passé à une autre piste (sauf ≥ 80 %)."""
        started_key = self.now_playing_key
        active = bool(started_key) and self._same_track(track_key, started_key)

        def should_cancel(progress: float) -> bool:
            if not active or progress >= 0.8:
                return False
            return not self._same_track(track_key, self.now_playing_key)

        return should_cancel

    def submit_resolve(self, request: PendingResolve) -> None:
        """Empile une résolution ; le dernier morceau demandé passe devant."""
        with self._resolve_cond:
            if not request.background:
                self.current_track_key = request.track_key
            self.resolve_pending = True
            self._resolve_stack.append(request)
            self._resolve_cond.notify()
        if self._resolve_thread is None:
            self._resolve_thread = threading.Thread(
                target=self._resolve_worker, name="resolve", daemon=True
            )
            self._resolve_thread.start()

    def _resolve_worker(self) -> None:
        while True:
            with self._resolve_cond:
                while not self._resolve_stack and not self._resolve_stop:
                    self._resolve_cond.wait()
                if self._resolve_stop:
                    return
                # Pile : on dépile par le haut, donc le morceau le plus récent.
                request = self._resolve_stack.pop()
            try:
                self.run_resolve(
                    request.job_id,
                    request.title,
                    request.artist,
                    request.duration_sec,
                    request.track_key,
                    request.deezer_id,
                    request.isrc,
                    request.background,
                )
            except Exception:  # noqa: BLE001 - un job ne doit pas tuer le worker
                _LOGGER.exception("Résolution interrompue · job %s", short_id(request.job_id))

    def drop_audio(self, job_id: str) -> None:
        job = self.store.get(job_id)
        if job is not None and job.audio_path is not None and job.owns_audio:
            job.audio_path.unlink(missing_ok=True)

    def run_analysis(self, job_id: str, **kwargs: Any) -> None:
        self.active_analyses += 1
        try:
            self._run_analysis(job_id, **kwargs)
        finally:
            self.active_analyses = max(0, self.active_analyses - 1)

    def _run_analysis(
        self,
        job_id: str,
        *,
        analysis_key: str | None = None,
        timings: dict[str, Any] | None = None,
        track_key: str | None = None,
        window: tuple[float, float] | None = None,
        track: TrackQuery | None = None,
        start_ms: int = 0,
    ) -> None:
        job = self.store.get(job_id)
        if job is None or job.audio_path is None:
            return
        self.store.set_running(job_id)
        started_at = time.time()
        detected = (timings or {}).get("detectedAt")
        if not isinstance(detected, (int, float)) or detected <= 0:
            detected = round(job.created_at * 1000)
        quick_started = time.time()
        should_cancel = self._cancellation_check(track_key) if track_key else None
        if window is None:
            window = (0.0, 40.0)

        def report(message: str, progress: float) -> None:
            phase = message.split("—")[0].strip() if "—" in message else "Analyse"
            mapped = 0.2 + progress * 0.8 if window is not None else progress
            self.store.update(job_id, progress=mapped, phase=phase, message=message)

        def quick_report(message: str, progress: float) -> None:
            self.store.update(
                job_id,
                progress=min(0.2, 0.02 + progress * 0.18),
                phase="Analyse rapide",
                message=message,
            )

        # Passe rapide : uniquement la fenêtre autour de la position du lecteur.
        # Elle rend le show utilisable tout de suite ; seule la passe complète
        # alimente le cache.
        if window is not None:
            try:
                quick = analyze_file(
                    job.audio_path,
                    replace(self.settings, sample_rate=min(self.settings.sample_rate, 11025)),
                    report=quick_report,
                    window=window,
                    should_cancel=should_cancel,
                )
                quick_ms = round((time.time() - quick_started) * 1000)
                partial_ms = round(time.time() * 1000 - detected)
                serialize_started = time.monotonic()
                quick_schema = to_schema(quick)
                self._attach_lyrics(quick_schema, track, allow_network=False)
                quick_serialize_ms = round((time.monotonic() - serialize_started) * 1000)
                _LOGGER.info(
                    "Analyse rapide prête · %r · fenêtre %.0f–%.0f s · %s · tempo %.0f",
                    track.title if track is not None else job.filename,
                    window[0],
                    window[1],
                    duration(quick_ms / 1000),
                    quick.tempo,
                )
                self.store.set_partial_result(
                    job_id,
                    quick_schema,
                    timings={
                        "partialMs": partial_ms,
                        "quickAnalysisMs": quick_ms,
                        "analysisCache": False,
                        "analysisPhases": {
                            **quick.phase_timings,
                            "serializationMs": quick_serialize_ms,
                        },
                    },
                )
            except AnalysisError as error:
                if error.code == "cancelled":
                    self.drop_audio(job_id)
                    self.store.set_timings(job_id, {"analysisError": "cancelled"})
                    self.store.set_error(job_id, error.code, error.message, error.detail)
                    return
                _LOGGER.warning(
                    "Analyse rapide impossible (%s) · analyse complète",
                    error.code,
                )
            except Exception as error:  # noqa: BLE001 - la passe complète reste possible
                _LOGGER.warning("Analyse rapide en échec · %s", error)

        def finished(extra: dict[str, Any] | None = None) -> dict[str, Any]:
            now = time.time()
            payload = dict(timings or {})
            payload["detectedAt"] = detected
            payload["analysisMs"] = round((now - started_at) * 1000)
            payload["analyzedMs"] = round(now * 1000 - detected)
            payload["totalMs"] = payload["analyzedMs"]
            loadavg = getattr(os, "getloadavg", None)
            if loadavg is not None:
                with suppress(OSError):
                    payload["loadavg"] = [round(value, 2) for value in loadavg()]
            payload["activeJobs"] = self.store.count_active()
            if extra:
                payload.update(extra)
            return payload

        try:
            result = analyze_with_timeout(
                job.audio_path,
                self.settings,
                report=report,
                timeout_sec=self.settings.analyze_timeout_sec,
                should_cancel=should_cancel,
            )
            schema = to_schema(result)
            serialize_started = time.monotonic()
            serialize_ms = round((time.monotonic() - serialize_started) * 1000)
            elapsed = time.time() - started_at
            titre = track.title if track is not None else job.filename
            _LOGGER.info(
                "Analyse prête · %r · %s · tempo %.0f · %d temps · %d sections · %d montées",
                titre,
                duration(elapsed),
                result.tempo,
                len(result.beats),
                len(result.sections),
                len(result.builds),
            )
            if analysis_key is not None:
                try:
                    self.analysis_cache.put(analysis_key, schema)
                except Exception as error:  # noqa: BLE001 - le cache ne doit pas casser l'analyse
                    _LOGGER.warning("Cache analyse non écrit · %s", error)
            # Un fichier déposé à la main devient un morceau de la bibliothèque
            # locale : audio + analyse, pour le retrouver quand MPRIS le joue.
            if job.upload_meta is not None:
                try:
                    self.local_cache.put(job.audio_path, schema, **job.upload_meta)
                    _LOGGER.info(
                        "Dépôt ajouté à la bibliothèque locale · %r — %r",
                        job.upload_meta.get("title"),
                        job.upload_meta.get("artist"),
                    )
                except Exception as error:  # noqa: BLE001 - le cache ne casse pas l'analyse
                    _LOGGER.warning("Bibliothèque locale non écrite · %s", error)
            self._attach_lyrics(schema, track, audio_path=job.audio_path, start_ms=start_ms)
            self.store.set_result(
                job_id,
                schema,
                timings=finished(
                    {
                        "analysisCache": False,
                        "analysisPhases": {
                            **result.phase_timings,
                            "serializationMs": serialize_ms,
                        },
                    }
                ),
            )
        except AnalysisError as error:
            self.drop_audio(job_id)
            self.store.set_timings(
                job_id,
                finished({"analysisCache": False, "analysisError": error.code}),
            )
            self.store.set_error(job_id, error.code, error.message, error.detail)
        except Exception as error:  # noqa: BLE001 - on renvoie une erreur lisible
            self.drop_audio(job_id)
            self.store.set_timings(
                job_id,
                finished({"analysisCache": False, "analysisError": "analysis_failed"}),
            )
            self.store.set_error(
                job_id,
                "analysis_failed",
                "L'analyse du morceau a échoué.",
                str(error)[:300],
            )

    def _attach_lyrics(
        self,
        schema: dict[str, Any],
        track: TrackQuery | None,
        *,
        allow_network: bool = True,
        audio_path: Path | None = None,
        start_ms: int = 0,
    ) -> None:
        """Ajoute le payload de paroles au résultat, sans jamais le bloquer."""
        if track is None:
            return
        try:
            payload = self.lyrics.for_track(track, allow_network=allow_network)
        except Exception as error:  # noqa: BLE001 - le show reste utilisable sans paroles
            _LOGGER.warning("Paroles indisponibles pour %r: %s", track.title, error)
            return
        if payload is not None:
            schema["lyrics"] = payload
            # Un alignement déjà terminé est injecté tout de suite : le morceau
            # réécouté n'a pas à repasser par les timings LRCLIB.
            self.aligner.apply_cached(payload)
            # Le refrain des paroles pilote aussi les sections musicales : le
            # plan de show le traite alors comme un vrai refrain.
            apply_chorus_sections(schema, payload)
            # L'alignement mot à mot démarre en tâche de fond : le client garde
            # les timings LRCLIB tant que les premiers lots ne sont pas prêts.
            # Un morceau déjà synchronisé mot à mot par LRCLIB ne passe pas par
            # Whisper par défaut : garder les timings d'origine évite un calcul
            # inutile. On l'aligne quand même si l'utilisateur le force, ou si
            # les timings fournis sentent le découpage artificiel.
            lines = payload.get("lines") or []
            word_synced = bool(payload.get("wordSynced"))
            needs_alignment = (
                not word_synced or self.settings.whisper_force or suspect_word_timings(lines)
            )
            if audio_path is not None and lines and needs_alignment:
                try:
                    self.aligner.ensure(
                        int(payload["recordId"]), audio_path, lines, start_ms=start_ms
                    )
                except Exception as error:  # noqa: BLE001 - l'alignement ne bloque rien
                    _LOGGER.warning("Alignement des paroles non démarré: %s", error)
            _LOGGER.info(
                "Paroles prêtes · %r · %s · %d lignes · %d mots marquants%s",
                track.title,
                payload.get("source", "?"),
                len(payload.get("lines", [])),
                len(payload.get("keywords", [])),
                " · mot à mot" if payload.get("wordSynced") else "",
            )
        elif allow_network:
            # Une absence de paroles est normale (morceau instrumental, catalogue
            # incomplet) : elle n'a pas sa place dans le journal live.
            _LOGGER.debug("Aucune parole trouvée · %r", track.title)

    def run_resolve(
        self,
        job_id: str,
        title: str,
        artist: str,
        duration_sec: float,
        track_key: str | None = None,
        deezer_id: str | None = None,
        isrc: str | None = None,
        background: bool = False,
    ) -> None:
        job = self.store.get(job_id)
        if job is None:
            return
        track = (
            TrackQuery(title=title, artist=artist, duration_sec=duration_sec)
            if title.strip()
            else None
        )
        # Avant Deezer : un fichier déjà déposé à la main est la meilleure source.
        cached_upload = self.local_cache.find(title, artist, duration_sec)
        if cached_upload is not None:
            now = time.time()
            job.audio_path = cached_upload.audio_path
            job.owns_audio = False
            job.filename = cached_upload.filename
            with suppress(OSError):
                job.size_bytes = cached_upload.audio_path.stat().st_size
            self.resolve_pending = False
            self._attach_lyrics(cached_upload.analysis, track, audio_path=cached_upload.audio_path)
            self.store.set_result(
                job_id,
                cached_upload.analysis,
                timings={
                    "detectedAt": round(job.created_at * 1000),
                    "analysisMs": 0,
                    "analyzedMs": round((now - job.created_at) * 1000),
                    "totalMs": round((now - job.created_at) * 1000),
                    "analysisCache": True,
                    "localCache": True,
                    "resolutionMethod": "local-upload",
                },
            )
            _LOGGER.info(
                "Morceau local servi depuis le cache · %r — %r",
                cached_upload.title,
                cached_upload.artist,
            )
            return
        self.resolve_pending = True
        used_key = (track_key or f"{title.strip()}|{artist.strip()}").strip()
        detected_at_ms = round(job.created_at * 1000)
        timings: dict[str, Any] = {
            "detectedAt": detected_at_ms,
            "queueMs": max(0, round((time.time() - job.created_at) * 1000)),
        }

        query = TrackQuery(title=title, artist=artist, duration_sec=duration_sec)
        queue_track = QueueTrack(
            source="deezer",
            deezer_id=deezer_id,
            isrc=isrc,
            title=title,
            artist=artist,
            duration_ms=int(duration_sec * 1000) if duration_sec > 0 else None,
        )
        lookup = lookup_for_queue_track(queue_track, metadata_cache=self.metadata_cache)
        preselected = [lookup.candidate] if lookup.candidate is not None else None
        if lookup.candidate is not None:
            query = track_query(queue_track, lookup.candidate)
        timings["resolutionMethod"] = lookup.method
        cache = self.audio_cache
        _LOGGER.info(
            "Recherche · %r — %r · %s · job %s",
            title,
            artist,
            duration(duration_sec),
            short_id(job_id),
        )
        if not self.settings.deezer_arl:
            self.resolve_pending = False
            self.store.set_error(
                job_id,
                "deezer_not_configured",
                "La récupération Deezer n'est pas configurée.",
                "Renseigne DEEZER_ARL dans l'environnement du serveur, puis relance-le.",
            )
            _LOGGER.error("Recherche impossible · Deezer non configuré (DEEZER_ARL absent)")
            return
        provider = DeezerProvider(
            arl=self.settings.deezer_arl,
            work_dir=self.cache_dir / "streamrip",
        )

        def report(phase: str, progress: float, message: str) -> None:
            self.store.update(job_id, progress=progress, phase=phase, message=message)
            # Le journal ne suit que le début du téléchargement : c'est la seule
            # étape assez longue pour qu'on se demande ce que fait le serveur.
            # Les allers-retours cache/validation 0 → 100 % n'apprennent rien et
            # noyaient les événements utiles.
            if phase == "Téléchargement" and progress <= 0.01:
                _LOGGER.info("Téléchargement · %r", title)

        # L'identifiant Deezer du lecteur désigne la piste exacte (aucune
        # recherche, donc aucune confusion live/studio). Il peut pourtant
        # pointer une piste locale absente du catalogue : dans ce cas on
        # retombe sur la recherche par métadonnées.
        plans: list[list[Candidate] | None] = (
            [preselected, None] if preselected is not None else [None]
        )
        result = None
        failure: RetrievalError | None = None
        for position, plan in enumerate(plans):
            try:
                result = resolve_track(
                    query,
                    provider,
                    cache,
                    thresholds=provider.thresholds,
                    progress=report,
                    preselected=plan,
                    metadata_cache=self.metadata_cache,
                )
                break
            except RetrievalError as error:
                failure = error
                if position == 0 and len(plans) > 1:
                    timings["resolutionMethod"] = f"{lookup.method}+search"
                    _LOGGER.info(
                        "Identifiant Deezer inutilisable (%s) · repli sur la "
                        "recherche par métadonnées",
                        error.code,
                    )
                    report(
                        "Recherche",
                        0.0,
                        "Identifiant Deezer inutilisable · recherche par métadonnées",
                    )
                continue
            except Exception as error:  # noqa: BLE001 - on renvoie une erreur lisible
                self.resolve_pending = False
                self.store.set_error(
                    job_id,
                    "resolve_failed",
                    "La récupération du morceau a échoué.",
                    str(error)[:300],
                )
                return
        if result is None:
            self.resolve_pending = False
            if failure is not None:
                self.store.set_error(job_id, failure.code, failure.message)
            else:
                self.store.set_error(
                    job_id, "resolve_failed", "La récupération du morceau a échoué."
                )
            return

        # Chronologie du retrieval : c'est le premier endroit où ces mesures
        # existent. Elles sont désormais journalisées et publiées dans le job.
        retrieval = {
            "searchMs": round(result.timings.search_sec * 1000),
            "validationMs": round(result.timings.validation_sec * 1000),
            "downloadMs": round(result.timings.download_sec * 1000),
            "cacheMs": round(result.timings.cache_sec * 1000),
            "totalMs": round(result.timings.total_sec * 1000),
        }
        found_ms = timings["queueMs"] + retrieval["searchMs"] + retrieval["validationMs"]
        downloaded_ms = found_ms + retrieval["downloadMs"] + retrieval["cacheMs"]
        timings.update(
            {
                "foundMs": found_ms,
                "downloadedMs": downloaded_ms,
                "resolvedMs": round((time.time() - job.created_at) * 1000),
                "audioCache": result.from_cache,
                "retrieval": retrieval,
            }
        )
        _LOGGER.info(
            "Morceau récupéré · %r — %r · %s · téléchargement %s · recherche %s · cache=%s",
            title,
            artist,
            size_text(
                result.cache_entry_path.stat().st_size
                if result.cache_entry_path.is_file()
                else None
            ),
            duration(result.timings.download_sec),
            duration(result.timings.search_sec),
            "oui" if result.from_cache else "non",
        )
        self.store.set_timings(job_id, timings)

        resolved_job = self.store.get(job_id)
        if resolved_job is not None:
            resolved_job.audio_path = result.cache_entry_path
            resolved_job.owns_audio = False
            resolved_job.size_bytes = (
                result.cache_entry_path.stat().st_size
                if result.cache_entry_path.is_file()
                else resolved_job.size_bytes
            )
            resolved_job.filename = (
                " - ".join(part for part in (title.strip(), artist.strip()) if part)
                or resolved_job.filename
            )
        if not background and self.current_track_key and used_key != self.current_track_key:
            self.resolve_pending = False
            self.store.set_error(
                job_id, "stale_result", "Le morceau a changé pendant la résolution."
            )
            return

        # Position de lecture : elle sert à la fois à la fenêtre d'analyse
        # rapide et à l'ordre des lots d'alignement des paroles. Si le morceau
        # démarre au milieu, Whisper commence par le passage en cours.
        playback = None
        start_ms = 0
        try:
            playback = self.media.playback_state(
                title=title, artist=artist, duration_sec=duration_sec
            )
            if playback.available and playback.status in {"playing", "paused"}:
                start_ms = max(0, int(playback.position_ms))
        except Exception:  # noqa: BLE001 - la passe complète suffit
            playback = None

        # Le cache d'analyse évite complètement `run_analysis` à la réécoute.
        analysis_key = audio_cache_key(query)
        cached_analysis = self.analysis_cache.get(analysis_key)
        if cached_analysis is not None:
            now = time.time()
            analyzed_ms = round(now * 1000 - detected_at_ms)
            timings.update(
                {
                    "analysisMs": 0,
                    "analyzedMs": analyzed_ms,
                    "totalMs": analyzed_ms,
                    "analysisCache": True,
                }
            )
            self.resolve_pending = False
            self._attach_lyrics(
                cached_analysis,
                track,
                audio_path=resolved_job.audio_path,
                start_ms=start_ms,
            )
            self.store.set_result(job_id, cached_analysis, timings=timings)
            _LOGGER.info(
                "Analyse servie depuis le cache · %r · %s",
                title,
                duration(analyzed_ms / 1000),
            )
            return

        _LOGGER.info("Analyse lancée · %r — %r", title, artist)
        self.resolve_pending = False
        partial_window: tuple[float, float] | None = None
        if playback is not None and playback.available:
            if playback.status in {"playing", "paused"}:
                position = max(0.0, playback.position_ms / 1000.0)
            else:
                position = 0.0
            partial_window = (max(0.0, position - 5.0), position + 40.0)
        self.run_analysis(
            job_id,
            analysis_key=analysis_key,
            timings={**timings, "analysisCache": False},
            track_key=used_key,
            window=partial_window,
            track=query,
            start_ms=start_ms,
        )

    async def shutdown(self) -> None:
        self.media.remove_listener(self._on_now_playing)
        self.queue.stop()
        self.player.stop()
        stop_analysis_worker()
        with self._resolve_cond:
            self._resolve_stop = True
            self._resolve_cond.notify_all()
        if self._resolve_thread is not None:
            await asyncio.to_thread(self._resolve_thread.join, 2.0)
        if self.purge_task is not None:
            self.purge_task.cancel()
            with suppress(asyncio.CancelledError):
                await self.purge_task
        self.executor.shutdown(wait=False, cancel_futures=True)
        self.store.purge_all()


def to_schema(result: AnalysisResult) -> dict[str, Any]:
    """Convertit le résultat en charge utile conforme au schéma du front."""
    beat_period = round(60.0 / result.tempo, 6) if result.tempo > 0 else 0.5
    return {
        "schema": 2,
        "duration": result.duration,
        "tempo": result.tempo,
        "meter": result.meter,
        "beatCount": len(result.beats),
        "beatPeriod": beat_period,
        "beats": result.beats,
        "onsets": result.onsets,
        "pulses": result.pulses,
        "energy": result.energy,
        "bass": result.bass,
        "mid": result.mid,
        "midLow": result.mid_low,
        "midHigh": result.mid_high,
        "high": result.high,
        "sections": result.sections,
        "builds": result.builds,
        "drops": result.drops,
        **({"ending": result.ending} if result.ending is not None else {}),
        **({"coverage": list(result.coverage)} if result.coverage is not None else {}),
        **({"grid": result.grid} if result.grid is not None else {}),
    }


settings = load_settings()


def enforce_network_guard(current: Settings) -> None:
    """Refuse un écouteur réseau non local : le serveur n'a aucune authentification.

    Un utilisateur qui expose l'API sur Internet ouvrirait la lecture et
    l'analyse à n'importe qui. Le garde-fou est un refus explicite, levé par
    `ALLOW_NETWORK=1` en connaissance de cause.
    """
    if is_loopback_host(current.host) or current.allow_network:
        return
    raise SystemExit(
        f"HOST={current.host!r} n'est pas une adresse locale. Night Light n'a "
        "aucune authentification : ne l'expose pas sur le réseau. Utilise "
        "HOST=127.0.0.1, ou force avec ALLOW_NETWORK=1 si tu sais ce que tu fais."
    )


enforce_network_guard(settings)

state = AppState(settings)


async def purge_loop() -> None:
    while True:
        await asyncio.sleep(PURGE_INTERVAL_SEC)
        state.store.purge_expired()


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    # uvicorn installe ses journaux juste avant ce démarrage : on réapplique le
    # formateur pour que les lignes du serveur et de l'analyse se ressemblent.
    configure_logging()
    state.store.purge_all()
    # Le worker d'analyse d'abord : son préchauffage (protégé par le verrou
    # numba) répare un éventuel cache corrompu avant que l'API ne compile à son
    # tour dans le même cache.
    start_analysis_worker()
    state.executor.submit(warmup)
    state.queue.start()
    state.player.start()
    state.purge_task = asyncio.create_task(purge_loop())
    state.media.start()
    atexit.register(state.store.purge_all)
    _LOGGER.info(
        "Serveur prêt · http://%s:%s · Deezer %s",
        settings.host,
        settings.port,
        "configuré" if settings.deezer_arl else "non configuré",
    )
    try:
        yield
    finally:
        state.media.stop()
        await state.shutdown()


app = FastAPI(
    title=APP_TITLE,
    version=APP_VERSION,
    description="Analyse audio locale pour un light show musical personnel.",
    lifespan=lifespan,
)
# Relais du canal de contrôle : indispensable quand le téléphone pilote un
# écran de show ouvert sur un autre appareil. Le jeton de session est généré au
# démarrage s'il n'est pas fourni : le réseau local ne peut pas ouvrir le canal
# sans lui.
_remote_token = generate_remote_token(state.settings.remote_token)
_guest_token = generate_guest_token(state.settings.guest_token)


def _guest_api_allowed(request: Request) -> bool:
    """Routes REST ouvertes à un invité : file du lecteur et bibliothèque en lecture."""
    method = request.method.upper()
    path = request.url.path
    if path.startswith("/api/player/"):
        # Le routeur joueur applique ses propres dépendances de rôle.
        return True
    if path == "/api/library" and method == "GET":
        # Le dossier est imposé par le serveur : pas de parcours libre.
        return request.query_params.get("path", "").strip() == ""
    return path == "/api/library/cover" and method == "GET"


def _public_cover_route(request: Request) -> bool:
    """Pochettes chargées par <img> : pas d'en-tête Authorization possible.

    Seules ces deux routes de lecture d'images sont ouvertes sans jeton ; le
    proxy Deezer valide l'URL (CDN uniquement) et la pochette locale reste
    confinée au dossier de musique.
    """
    return request.method.upper() == "GET" and request.url.path in {
        "/api/library/cover",
        "/api/player/cover",
    }


@app.middleware("http")
async def enforce_api_access(request: Request, call_next: Any) -> Response:
    """Contrôle l'accès à l'API selon le rôle effectif du client."""
    path = request.url.path
    if not path.startswith("/api/"):
        return await call_next(request)
    direct = request.client.host if request.client is not None else None
    role = client_role(request.headers, direct, _remote_token, _guest_token)
    if role == "operator":
        request.state.access_role = role
        return await call_next(request)
    if role == "guest" and _guest_api_allowed(request):
        request.state.access_role = role
        return await call_next(request)
    if _public_cover_route(request):
        request.state.access_role = role or "cover"
        return await call_next(request)
    return JSONResponse(status_code=403, content={"detail": "Accès refusé."})


_PUBLIC_PAGE_PATHS = {"/remote", "/remote.html"}
_PUBLIC_ASSET_PREFIXES = ("/assets/",)
_PUBLIC_ASSET_PATHS = {
    "/manifest.webmanifest",
    "/sw.js",
    "/icon.svg",
    "/favicon.ico",
}


def _page_request_allowed(request: Request) -> bool:
    """Seule la télécommande est servie hors de la boucle locale ; le reste est privé."""
    path = request.url.path
    if path in _PUBLIC_PAGE_PATHS:
        return True
    if path.startswith(_PUBLIC_ASSET_PREFIXES) or path in _PUBLIC_ASSET_PATHS:
        return True
    direct = request.client.host if request.client is not None else None
    host = effective_client_host(direct, request.headers.get("x-forwarded-for"))
    if is_public_request(request.headers):
        return False
    return is_loopback_client(host)


@app.middleware("http")
async def enforce_page_access(request: Request, call_next: Any) -> Response:
    """Réserve les pages du show et du tableau de bord à la machine du show."""
    path = request.url.path
    if path.startswith("/api/") or _page_request_allowed(request):
        return await call_next(request)
    return HTMLResponse(
        status_code=403,
        content=(
            '<!doctype html><html lang="fr"><meta charset="utf-8">'
            "<title>Accès refusé · Night Light</title>"
            '<body style="font-family:system-ui;background:#05060a;color:#f8fafc;'
            'padding:2rem"><h1>Accès refusé</h1>'
            "<p>Le tableau de bord et l'écran de show ne sont accessibles que "
            "depuis la machine du show. Utilise la télécommande <code>/remote</code> "
            "pour ajouter des morceaux.</p></body></html>"
        ),
    )


attach_control_relay(app, _remote_token, public_url=state.settings.public_url)
attach_player_api(
    app,
    state.player,
    _remote_token,
    _guest_token,
    public_url=state.settings.public_url,
)
attach_remote_access(
    app,
    _remote_token,
    state.settings.port,
    guest_token=_guest_token,
    public_url=state.settings.public_url,
)
# Transport DMX : optionnel, sans matériel ni pyserial le routeur répond une
# erreur de configuration et le reste du serveur vit normalement.
app.state.dmx_operator_token = _remote_token
app.state.dmx_public_url = state.settings.public_url
app.include_router(dmx_ws.router)


@app.exception_handler(Exception)
async def unhandled_error(_: Request, error: Exception) -> JSONResponse:
    return JSONResponse(
        status_code=500,
        content={
            "error": {
                "code": "internal",
                "message": "Erreur interne du serveur.",
                "detail": str(error)[:300],
            }
        },
    )


def demo_track_path() -> Path | None:
    """Morceau de démonstration : variable d'environnement puis `assets/demo/`."""
    override = (os.environ.get("NIGHTLIGHT_DEMO") or "").strip()
    if override:
        candidate = Path(override).expanduser()
        if candidate.is_file():
            return candidate
    if not DEMO_DIR.is_dir():
        return None
    for path in sorted(DEMO_DIR.iterdir()):
        if path.is_file() and path.suffix.lower().lstrip(".") in AUDIO_EXTENSIONS:
            return path
    return None


def _display_path(path: Path) -> str:
    """Chemin lisible sans exposer le nom complet de l'utilisateur."""
    try:
        home = str(Path.home())
    except (RuntimeError, OSError):
        return str(path)
    text = str(path)
    return f"~{text[len(home) :]}" if home and text.startswith(home) else text


def _dir_writable(path: Path) -> bool:
    """Vrai si le dossier accepte réellement une écriture, pas seulement s'il existe."""
    try:
        path.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=str(path), prefix=".night-light-"):
            return True
    except OSError:
        return False


def _free_disk_bytes(path: Path) -> int:
    try:
        return shutil.disk_usage(path).free
    except OSError:
        return 0


def _health_check(
    check_id: str, ok: bool, detail: str, remediation: str | None = None
) -> dict[str, Any]:
    check: dict[str, Any] = {"id": check_id, "ok": ok, "detail": detail}
    if not ok and remediation:
        check["remediation"] = remediation
    return check


def _collect_diagnostics() -> dict[str, Any]:
    """Collecte le diagnostic complet (réutilisé par /api/health et /api/diagnostic)."""
    current = state.settings
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    session_dir = Path(current.session_dir)
    cache_dir = Path(current.cache_dir)
    session_ok = _dir_writable(session_dir)
    cache_ok = _dir_writable(cache_dir)
    music_dir = Path(current.music_dir).expanduser() if current.music_dir else None
    music_configured = music_dir is not None
    # Pas de parcours récursif ici : /api/health reste bon marché. Le nombre de
    # morceaux vit dans /api/library/status, appelé à la demande.
    music_ok = music_dir is None or music_dir.is_dir()
    demo_available = demo_track_path() is not None
    free_bytes = _free_disk_bytes(cache_dir)
    media_available = state.media.available()
    media_detail = state.media.detail()
    capture_available = state.capture.available()
    capture_detail = state.capture.detail()
    # Une capture qui a démarré puis échoué (périphérique occupé, débranché,
    # permission refusée) reste « disponible » : l'erreur courante doit remonter.
    capture_error = state.capture.level().error
    if capture_error and capture_error not in capture_detail:
        capture_detail = f"{capture_detail} · {capture_error}"

    checks = [
        _health_check("version", True, APP_VERSION),
        _health_check(
            "platform",
            True,
            f"{platform.system()} {platform.release()}"
            f" · Python {sys.version_info.major}.{sys.version_info.minor}",
        ),
        _health_check(
            "ffmpeg",
            ffmpeg is not None,
            _display_path(Path(ffmpeg)) if ffmpeg is not None else "introuvable",
            "Installe ffmpeg et relance Night Light.",
        ),
        _health_check(
            "ffprobe",
            ffprobe is not None,
            _display_path(Path(ffprobe)) if ffprobe is not None else "introuvable",
            "Installe ffprobe (paquet ffmpeg) et relance Night Light.",
        ),
        _health_check(
            "session-dir",
            session_ok,
            _display_path(session_dir),
            "Choisis un dossier temporaire inscriptible dans les réglages.",
        ),
        _health_check(
            "cache-dir",
            cache_ok,
            _display_path(cache_dir),
            "Choisis un dossier de cache inscriptible dans les réglages.",
        ),
        _health_check(
            "music-dir",
            music_ok,
            "dossier configuré" if current.music_dir else "non configuré",
            "Choisis un dossier de musique existant dans l'assistant ou les réglages.",
        ),
        _health_check(
            "disk-space",
            free_bytes >= 200 * 1024 * 1024,
            f"{free_bytes / (1024**3):.1f} Go libres",
            "Libère de l'espace disque : le cache audio en a besoin.",
        ),
        _health_check("media-backend", True, media_detail),
        _health_check("capture-backend", True, capture_detail),
        _health_check("analysis-workers", True, str(current.workers)),
    ]
    ok = all(check["ok"] for check in checks)

    return {
        "ok": ok,
        "checks": checks,
        # Champs conservés pour les clients existants du diagnostic.
        "status": "ok" if ok else "degraded",
        "version": APP_VERSION,
        "platform": {"system": platform.system(), "release": platform.release()},
        "backends": {
            "media": {
                "name": state.media.name,
                "available": media_available,
                "detail": media_detail,
            },
            "capture": {
                "name": state.capture.name,
                "available": capture_available,
                "detail": capture_detail,
                "error": capture_error,
            },
        },
        "workers": current.workers,
        # Vue sans chemin : /api/health ne doit jamais exposer le dossier
        # personnel de l'utilisateur.
        "library": {
            "configured": music_configured,
            "ok": music_ok,
        },
        "demo": {"available": demo_available},
        "limits": {
            "maxFileBytes": current.max_file_bytes,
            "maxDurationSec": current.max_duration_sec,
        },
        "formats": ["mp3", "wav", "ogg", "flac", "m4a", "aac", "aiff", "webm"],
        "whisper": {
            "available": state.aligner.enabled,
            "model": state.aligner.model_size,
        },
        "tools": {
            "librosa": package_version("librosa"),
            "soundfile": package_version("soundfile"),
            "ffmpeg": ffmpeg is not None,
            "ffprobe": ffprobe is not None,
        },
        "audioRetention": (
            "le fichier audio reste le temps de la session puis est supprimé "
            f"(session expirée après ≈ {current.session_ttl_sec / 60:.0f} min d'inactivité)"
        ),
    }


@app.get("/api/health")
async def health() -> dict[str, Any]:
    """Diagnostic complet : forme stable `{ ok, checks }` plus champs historiques."""
    # Le diagnostic touche le disque (écriture témoin, espace libre, outils) :
    # hors de la boucle asyncio pour ne pas bloquer les autres requêtes.
    return await asyncio.to_thread(_collect_diagnostics)


def _redact_paths(text: object) -> str:
    """Masque les chemins (y compris avec espaces et UNC) dans un texte copiable.

    Un chemin est reconnu par la présence d'un séparateur (barre oblique ou
    anti-slash) ou d'une lettre de lecteur. Dès qu'un tel motif apparaît, le
    fragment entier est remplacé, pour éviter toute fuite partielle.
    """
    value = "" if text is None else str(text)
    if re.search(r"[A-Za-z]:\\|\\\\|/", value):
        return "..."
    return value


def _diagnostic_text(report: dict[str, Any]) -> str:
    """Rapport texte copiable, sans secret ni nom d'utilisateur complet."""
    lines: list[str] = []
    lines.append("Night Light · diagnostic")
    lines.append(f"Version : {report.get('version', '?')}")
    platform_info = report.get("platform", {})
    system = platform_info.get("system", "?")
    release = platform_info.get("release", "")
    lines.append(f"Plateforme : {system} {release}".strip())
    lines.append(f"État : {'OK' if report.get('ok') else 'dégradé'}")
    lines.append("")
    # Les chemins (session, cache, exécutables) ne sont pas copiés tels quels :
    # seul le statut et la remédiation comptent pour le support, le chemin
    # complet pouvant révéler un nom de compte ou un hôte.
    chemin_checks = {"session-dir", "cache-dir", "ffmpeg", "ffprobe"}
    lines.append("Vérifications :")
    for check in report.get("checks", []):
        status = "OK" if check.get("ok") else "ECHEC"
        check_id = check.get("id", "?")
        detail = "" if check_id in chemin_checks else _redact_paths(check.get("detail", ""))
        line = f"- {check_id} : {status} ({detail})" if detail else f"- {check_id} : {status}"
        if not check.get("ok") and check.get("remediation"):
            line += f" -> {check['remediation']}"
        lines.append(line)
    lines.append("")
    backends = report.get("backends", {})
    media = backends.get("media", {})
    capture = backends.get("capture", {})
    media_status = "disponible" if media.get("available") else "indisponible"
    media_detail = _redact_paths(media.get("detail", ""))
    lines.append(f"Médias : {media.get('name', '?')} ({media_status}) - {media_detail}")
    capture_status = "disponible" if capture.get("available") else "indisponible"
    capture_name = capture.get("name", "?")
    capture_detail = _redact_paths(capture.get("detail", ""))
    lines.append(f"Capture : {capture_name} ({capture_status}) - {capture_detail}")
    # L'erreur brute de capture (WASAPI, SMTC) peut contenir un nom de
    # périphérique ou un chemin d'exécutable : on ne la recopie pas telle
    # quelle dans un rapport destiné à être transféré.
    lines.append("")
    tools = report.get("tools", {}) if isinstance(report.get("tools"), dict) else {}
    if tools:
        lines.append("Outils :")
        for name, value in tools.items():
            lines.append(f"- {name} : {value}")
    lines.append("")
    limits = report.get("limits", {})
    if limits:
        max_file = limits.get("maxFileBytes", "?")
        max_dur = limits.get("maxDurationSec", "?")
        lines.append(f"Limites : {max_file} octets par fichier, {max_dur} s par morceau.")
    workers = report.get("workers")
    if workers is not None:
        lines.append(f"Workers d'analyse : {workers}")
    return "\n".join(lines) + "\n"


@app.get("/api/diagnostic")
async def diagnostic() -> PlainTextResponse:
    """Rapport texte copiable pour le support, sans secret."""
    report = await asyncio.to_thread(_collect_diagnostics)
    return PlainTextResponse(_diagnostic_text(report), media_type="text/plain; charset=utf-8")


@app.get("/api/settings")
async def read_settings() -> dict[str, Any]:
    """Réglages effectifs : chemins, valeurs modifiables et secrets configurés."""
    return settings_view(state.settings)


@app.get("/api/dmx")
async def read_dmx_state() -> dict[str, Any]:
    """Setup DMX persistant : patch, presets et preset actif."""
    return await asyncio.to_thread(state.dmx.read)


@app.put("/api/dmx")
async def write_dmx_state(payload: dict[str, Any]) -> dict[str, Any]:
    """Enregistre un ou plusieurs champs du setup, sans écraser les autres."""
    try:
        return await asyncio.to_thread(state.dmx.merge, payload)
    except DmxStateError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


def _library_view(
    music_dir: str, path: str, q: str, limit: int, offset: int, refresh: bool
) -> dict[str, Any] | None:
    """Résout puis scanne dans le même thread : aucun accès disque sur la boucle."""
    root = resolve_music_dir(path or music_dir)
    if root is None:
        return None
    return scan_folder(
        root,
        query=q,
        limit=limit,
        offset=offset,
        refresh=refresh,
        overrides=state.overrides.for_root(root),
    )


@app.get("/api/library/status")
async def library_status(path: str = Query("")) -> dict[str, Any]:
    """État du dossier de musique : validité, nombre de morceaux, formats.

    Sans `path`, le dossier configuré est utilisé. Ce point d'entrée ne lit pas
    les métadonnées : il reste assez rapide pour l'assistant de premier lancement.
    """
    return await asyncio.to_thread(status_for, state.settings.music_dir, override=path)


@app.get("/api/library/progress")
async def library_scan_progress() -> dict[str, Any]:
    """Avancement du scan en cours, pour que l'interface ne reste pas muette."""
    return scan_progress()


@app.get("/api/library")
async def library(
    q: str = Query(""),
    limit: int = Query(500, ge=1, le=5000),
    offset: int = Query(0, ge=0),
    path: str = Query(""),
    refresh: bool = Query(False),
) -> dict[str, Any]:
    """Morceaux du dossier de musique, avec recherche par titre, artiste ou album."""
    if not state.settings.music_dir.strip() and not path.strip():
        return {
            "root": "",
            "count": 0,
            "total": 0,
            "offset": offset,
            "truncated": False,
            "formats": sorted(AUDIO_EXTENSIONS),
            "items": [],
            "configured": False,
            "message": "Aucun dossier de musique configuré.",
        }
    result = await asyncio.to_thread(
        _library_view, state.settings.music_dir, path, q, limit, offset, refresh
    )
    if result is None:
        raise HTTPException(
            status_code=400,
            detail="Choisis un dossier de musique valide dans les réglages.",
        )
    return result


def _library_cover_data(path: str) -> tuple[bytes, str] | None:
    root = resolve_music_dir(state.settings.music_dir)
    if root is None:
        return None
    target = resolve_library_path(root, path)
    if target is None or not target.is_file():
        return None
    try:
        relative = target.relative_to(root.resolve()).as_posix()
    except (OSError, ValueError):
        return None
    title, artist, album, duration = probe_file(target)
    override = state.overrides.get(root, relative)
    title, artist, album, duration = apply_override_values(
        (title, artist, album, duration), override
    )
    return cover_for_library(
        state.settings.music_dir,
        path,
        title=title,
        artist=artist,
        album=album,
        cache_dir=state.settings.cache_dir,
    )


@app.get("/api/library/cover")
async def library_cover(path: str = Query("")) -> Response:
    """Pochette Deezer du morceau, sinon image locale ou embarquée."""
    cover = await asyncio.to_thread(_library_cover_data, path)
    if cover is None:
        raise HTTPException(status_code=404, detail="Pochette introuvable.")
    data, media_type = cover
    return Response(
        content=data,
        media_type=media_type,
        headers={"Cache-Control": "public, max-age=86400"},
    )


@app.get("/api/player/cover")
async def player_cover(url: str = Query("")) -> Response:
    """Proxy des pochettes du CDN Deezer : le téléphone ne joint que le PC."""
    if not allowed_cover_url(url):
        raise HTTPException(status_code=400, detail="URL de pochette non autorisée.")
    cover = await asyncio.to_thread(fetch_remote_cover, url, state.settings.cache_dir)
    if cover is None:
        raise HTTPException(status_code=404, detail="Pochette introuvable.")
    data, media_type = cover
    return Response(
        content=data,
        media_type=media_type,
        headers={"Cache-Control": "public, max-age=86400"},
    )


@app.post("/api/library/play")
async def library_play(request: LibraryPlayRequest) -> JSONResponse:
    """Analyse un morceau de la bibliothèque sans copier son audio."""
    if state.store.count_active() >= MAX_ACTIVE_JOBS:
        state.store.purge_expired()
        if state.store.count_active() >= MAX_ACTIVE_JOBS:
            raise HTTPException(
                status_code=503,
                detail="Trop d'analyses en cours. Réessaie dans un instant.",
            )
    root = resolve_music_dir(state.settings.music_dir)
    if root is None:
        raise HTTPException(
            status_code=400,
            detail="Choisis un dossier de musique valide dans les réglages.",
        )
    target = resolve_library_path(root, request.path)
    if target is None or not target.is_file():
        raise HTTPException(status_code=404, detail="Morceau introuvable dans la bibliothèque.")
    if not is_audio_file(target):
        raise HTTPException(status_code=415, detail="Format audio non pris en charge.")
    try:
        stat = target.stat()
        relative = target.relative_to(root.resolve()).as_posix()
    except (OSError, ValueError) as error:
        raise HTTPException(status_code=404, detail="Morceau introuvable.") from error

    # Réserve la place avant le sondage : sans ça, des requêtes concurrentes
    # empileraient des ffprobe sur l'exécuteur partagé avant de créer un job.
    if state.store.count_active() >= MAX_ACTIVE_JOBS:
        state.store.purge_expired()
        if state.store.count_active() >= MAX_ACTIVE_JOBS:
            raise HTTPException(
                status_code=503,
                detail="Trop d'analyses en cours. Réessaie dans un instant.",
            )
    job = state.store.create(target.name, stat.st_size)
    job.audio_path = target
    job.owns_audio = False
    try:
        title, artist, album, duration = await asyncio.to_thread(probe_file, target)
    except Exception:  # noqa: BLE001 - un job orphelin mangerait une place
        state.store.drop(job.id)
        raise
    override = await asyncio.to_thread(state.overrides.get, root, relative)
    title, artist, album, duration = apply_override_values(
        (title, artist, album, duration), override
    )
    filename = " - ".join(part for part in (artist, title) if part) or target.name
    job.filename = filename
    analysis_key = analysis_key_for(root, relative, mtime_ns=stat.st_mtime_ns, size=stat.st_size)
    track = TrackQuery(title=title, artist=artist, duration_sec=duration)

    def record_history() -> None:
        try:
            state.history.record(
                key=relative,
                path=relative,
                title=title,
                artist=artist,
                album=album,
                duration_sec=duration,
                job_id=job.id,
            )
        except Exception:  # noqa: BLE001 - un job orphelin mangerait une place
            state.store.drop(job.id)
            raise

    cached = state.analysis_cache.get(analysis_key)
    if cached is not None:
        # L'analyse en cache a été écrite avant les paroles : on les rattache
        # pour qu'une réécoute ne perde pas l'alignement.
        await asyncio.to_thread(state._attach_lyrics, cached, track, audio_path=target)
        state.store.set_result(
            job.id,
            cached,
            timings={"analysisCache": True, "localLibrary": True},
        )
        await asyncio.to_thread(record_history)
        return JSONResponse(
            status_code=202,
            content={
                **job.to_dict(),
                "status": "done",
                "progress": 1,
                "phase": "Terminé",
                "message": "Morceau déjà analysé.",
                "title": title,
                "artist": artist,
            },
        )
    try:
        state.executor.submit(
            state.run_analysis,
            job.id,
            analysis_key=analysis_key,
            track=track,
        )
    except Exception:  # noqa: BLE001 - le job ne doit pas rester sans worker
        state.store.drop(job.id)
        raise
    await asyncio.to_thread(record_history)
    return JSONResponse(
        status_code=202,
        content={
            **job.to_dict(),
            "status": "queued",
            "message": "Morceau de la bibliothèque en cours d'analyse.",
            "title": title,
            "artist": artist,
        },
    )


@app.patch("/api/library/metadata")
async def library_metadata(request: LibraryMetadataRequest) -> dict[str, Any]:
    """Corrige titre, artiste et album d'un morceau, sans toucher au fichier."""
    title = request.title.strip()
    if title == "":
        raise HTTPException(status_code=400, detail="Le titre ne peut pas être vide.")
    root = resolve_music_dir(state.settings.music_dir)
    if root is None:
        raise HTTPException(
            status_code=400,
            detail="Choisis un dossier de musique valide dans les réglages.",
        )
    target = resolve_library_path(root, request.path)
    if target is None or not target.is_file():
        raise HTTPException(status_code=404, detail="Morceau introuvable dans la bibliothèque.")
    if not is_audio_file(target):
        raise HTTPException(status_code=415, detail="Format audio non pris en charge.")
    relative = target.relative_to(root.resolve()).as_posix()
    metadata = await asyncio.to_thread(
        state.overrides.set,
        root,
        relative,
        title=title,
        artist=request.artist,
        album=request.album,
    )
    return {"path": relative, **metadata}


@app.get("/api/history")
async def library_history(limit: int = Query(50, ge=1, le=200)) -> dict[str, Any]:
    """Morceaux joués depuis la bibliothèque, les plus récents d'abord."""
    return {"items": await asyncio.to_thread(state.history.list, limit)}


@app.delete("/api/history")
async def clear_library_history() -> dict[str, Any]:
    await asyncio.to_thread(state.history.clear)
    return {"ok": True}


@app.get("/api/cache")
async def cache_inventory() -> dict[str, Any]:
    """Taille du cache par catégorie, sans exposer de chemin personnel."""
    return await asyncio.to_thread(cache_report, state.cache_dir)


@app.post("/api/cache/purge")
async def cache_purge(request: PurgeCacheRequest) -> dict[str, Any]:
    """Purge une catégorie du cache, après confirmation explicite du client."""
    if request.confirm is not True:
        raise HTTPException(
            status_code=400,
            detail="La purge doit être confirmée explicitement.",
        )
    if request.target not in CACHE_TARGETS:
        raise HTTPException(status_code=400, detail="Catégorie de cache inconnue.")
    try:
        return await asyncio.to_thread(purge_cache, state.cache_dir, request.target)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except OSError as error:
        raise HTTPException(
            status_code=500,
            detail="La purge du cache est incomplète : certains fichiers sont protégés.",
        ) from error


@app.get("/api/demo")
async def demo_track() -> FileResponse:
    """Morceau de démonstration fourni avec l'installation, s'il existe."""
    path = demo_track_path()
    if path is None:
        raise HTTPException(
            status_code=404,
            detail="Aucun morceau de démonstration n'est installé.",
        )
    media_type = AUDIO_MEDIA_TYPES.get(path.suffix.lower().lstrip("."), "audio/mpeg")
    return FileResponse(path, media_type=media_type, filename=path.name)


@app.patch("/api/settings")
async def update_settings(request: Request) -> JSONResponse:
    """Persiste une partie des réglages puis renvoie la vue effective.

    Les dossiers et le nombre de workers ne s'appliquent qu'au prochain
    démarrage : `restartRequired` le dit sans ambiguïté.
    """
    global settings
    try:
        payload = await request.json()
    except Exception as error:  # noqa: BLE001 - on renvoie une erreur lisible
        raise HTTPException(status_code=400, detail="JSON invalide.") from error
    try:
        updated, restart = apply_settings(state.settings, payload)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    settings = updated
    state.settings = updated
    view = settings_view(updated)
    view["restartRequired"] = restart
    return JSONResponse(view)


@app.put("/api/settings/deezer-arl")
async def update_deezer_arl(request: Request) -> JSONResponse:
    """Enregistre ou efface le cookie ARL saisi dans l'interface.

    Le cookie va dans `secrets.json` (0600) à côté de `settings.json`. La
    variable d'environnement `DEEZER_ARL` reste prioritaire : si elle est
    définie, l'interface ne peut pas la remplacer et le dit clairement.
    """
    global settings
    try:
        payload = await request.json()
    except Exception as error:  # noqa: BLE001 - on renvoie une erreur lisible
        raise HTTPException(status_code=400, detail="JSON invalide.") from error
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Objet JSON attendu.")
    arl = payload.get("arl")
    if not isinstance(arl, str):
        raise HTTPException(status_code=400, detail="Champ « arl » attendu (texte).")
    if state.settings.deezer_arl_source == "env":
        raise HTTPException(
            status_code=409,
            detail=(
                "DEEZER_ARL est défini dans l'environnement du serveur : "
                "retire la variable pour gérer le cookie depuis l'interface."
            ),
        )
    try:
        updated = save_deezer_arl(state.settings, arl)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    settings = updated
    state.settings = updated
    return JSONResponse(settings_view(updated))


@app.put("/api/settings/groq-key")
async def update_groq_key(request: Request) -> JSONResponse:
    """Enregistre ou efface la clé Groq utilisée pour les mots marquants.

    Même contrat que le cookie Deezer : `secrets.json` en 0600, jamais renvoyé,
    et `GROQ_API_KEY` en environnement reste prioritaire.
    """
    global settings
    try:
        payload = await request.json()
    except Exception as error:  # noqa: BLE001 - on renvoie une erreur lisible
        raise HTTPException(status_code=400, detail="JSON invalide.") from error
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Objet JSON attendu.")
    key = payload.get("key")
    if not isinstance(key, str):
        raise HTTPException(status_code=400, detail="Champ « key » attendu (texte).")
    if state.settings.groq_api_key_source == "env":
        raise HTTPException(
            status_code=409,
            detail=(
                "GROQ_API_KEY est défini dans l'environnement du serveur : "
                "retire la variable pour gérer la clé depuis l'interface."
            ),
        )
    try:
        updated = save_groq_key(state.settings, key)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    settings = updated
    state.settings = updated
    # Le client vit avec l'application : on le remplace pour que la clé prenne
    # effet sans redémarrage, et on oublie les payloads déjà calculés, sinon un
    # morceau écouté sans clé garderait ses mots marquants heuristiques.
    state.lyrics.groq = GroqClient(api_key=updated.groq_api_key)
    state.lyrics.clear_memo()
    return JSONResponse(settings_view(updated))


@app.get("/api/lyrics/alignment/{record_id}")
async def lyrics_alignment(
    record_id: int,
    position_ms: int | None = Query(None, alias="positionMs"),
) -> JSONResponse:
    """Timings mot à mot déjà alignés, ou état d'avancement du calcul.

    `positionMs`, envoyé par le show à chaque sondage, dit où en est la lecture :
    le calcul s'en sert pour abandonner les lots déjà dépassés au lieu de
    courir après la musique.
    """
    if position_ms is not None:
        state.aligner.report_position(record_id, position_ms)
    return JSONResponse(state.aligner.snapshot(record_id))


async def read_upload(file: UploadFile) -> tuple[bytes, str]:
    limit = settings.max_file_bytes + 1
    content = await file.read(limit)
    if len(content) > settings.max_file_bytes:
        raise HTTPException(
            status_code=413,
            detail=(
                f"Fichier trop volumineux ({len(content) / 1048576:.1f} Mo). "
                f"Limite : {settings.max_file_mb:.0f} Mo."
            ),
        )
    return content, file.filename or "morceau"


@app.post("/api/analyze")
async def analyze(file: UploadFile = File(...)) -> JSONResponse:
    if state.store.count_active() >= MAX_ACTIVE_JOBS:
        state.store.purge_expired()
        if state.store.count_active() >= MAX_ACTIVE_JOBS:
            raise HTTPException(
                status_code=503,
                detail="Trop d'analyses en cours. Réessaie dans un instant.",
            )

    content, filename = await read_upload(file)
    if len(content) == 0:
        raise HTTPException(status_code=400, detail="Le fichier reçu est vide.")

    detected = sniff.sniff(content[:64])
    if not detected.supported:
        raise HTTPException(
            status_code=415,
            detail=(
                f"Format non pris en charge ({detected.format_name}). "
                "Dépose un MP3, WAV, OGG, FLAC ou M4A."
            ),
        )

    job = state.store.create(filename, len(content))
    if job.audio_path is None:
        raise HTTPException(status_code=500, detail="Impossible de créer l'espace de travail.")
    key = content_hash(content)

    # Même fichier déjà déposé : l'audio et l'analyse sont déjà sur disque.
    cached = state.local_cache.get(key)
    if cached is not None:
        job.audio_path = cached.audio_path
        job.owns_audio = False
        job.filename = filename
        with suppress(OSError):
            job.size_bytes = cached.audio_path.stat().st_size
        state.store.set_result(
            job.id,
            cached.analysis,
            timings={"analysisMs": 0, "analysisCache": True, "localCache": True},
        )
        return JSONResponse(
            status_code=202,
            content={
                "jobId": job.id,
                "status": "done",
                "progress": 1,
                "phase": "Terminé",
                "message": "Morceau déjà en cache.",
                "filename": job.filename,
                "sizeBytes": job.size_bytes,
                "cacheKey": key,
            },
        )

    audio_path = job.audio_path.with_name(f"audio.{detected.extension_hint or 'bin'}")
    job.audio_path = audio_path
    audio_path.write_bytes(content)
    del content
    title, artist, duration = probe_metadata(audio_path, filename)
    job.upload_meta = {
        "key": key,
        "title": title,
        "artist": artist,
        "filename": filename,
        "duration_sec": duration,
    }

    state.executor.submit(
        state.run_analysis,
        job.id,
        track=TrackQuery(title=title, artist=artist, duration_sec=duration),
    )
    return JSONResponse(
        status_code=202,
        content={
            "jobId": job.id,
            "status": "queued",
            "progress": 0,
            "phase": "En file d'attente",
            "message": "Fichier reçu, analyse en préparation.",
            "filename": job.filename,
            "sizeBytes": job.size_bytes,
            "cacheKey": key,
        },
    )


@app.post("/api/resolve")
async def resolve(request: ResolveRequest) -> JSONResponse:
    """Résout un morceau par métadonnées puis le transmet à l'analyseur existant."""
    if state.store.count_active() >= MAX_ACTIVE_JOBS:
        # Un job terminé ou en erreur n'occupe plus le serveur : on purge d'abord
        # les sessions expirées avant de refuser une nouvelle récupération.
        state.store.purge_expired()
        if state.store.count_active() >= MAX_ACTIVE_JOBS:
            raise HTTPException(
                status_code=503,
                detail="Trop d'analyses en cours. Réessaie dans un instant.",
            )

    if not request.title or not request.title.strip():
        raise HTTPException(status_code=400, detail="Le titre est requis.")
    duration = request.duration_sec if request.duration_sec is not None else request.duration
    duration = float(duration or 0.0)
    artist = request.artist or ""

    filename = " - ".join(part for part in (request.title.strip(), artist.strip()) if part)
    job = state.store.create(filename, 0)
    if job.audio_path is None:
        raise HTTPException(status_code=500, detail="Impossible de créer l'espace de travail.")

    track_key = (request.track_key or f"{request.title.strip()}|{artist.strip()}").strip()
    state.submit_resolve(
        PendingResolve(
            job_id=job.id,
            title=request.title.strip(),
            artist=artist.strip(),
            duration_sec=duration,
            track_key=track_key,
            deezer_id=(request.deezer_id or "").strip() or None,
            isrc=(request.isrc or "").strip() or None,
            background=request.background,
        )
    )
    return JSONResponse(
        status_code=202,
        content={
            "jobId": job.id,
            "status": "queued",
            "progress": 0,
            "phase": "En file d'attente",
            "message": "Morceau demandé, recherche en préparation.",
            "filename": job.filename,
            "sizeBytes": 0,
        },
    )


@app.get("/api/jobs/{job_id}")
async def job_status(job_id: str) -> dict[str, Any]:
    job = state.store.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Analyse introuvable ou expirée.")
    return job.to_dict()


@app.delete("/api/session/{job_id}")
async def delete_session(job_id: str) -> dict[str, str]:
    state.store.drop(job_id)
    return {"status": "deleted"}


@app.get("/api/track/{job_id}")
async def track(job_id: str) -> FileResponse:
    job = state.store.get(job_id)
    if job is None or job.audio_path is None or not job.audio_path.exists():
        raise HTTPException(status_code=404, detail="Morceau indisponible (session expirée ?).")
    extension = job.audio_path.suffix.lstrip(".").lower()
    media_type = AUDIO_MEDIA_TYPES.get(extension, "application/octet-stream")
    return FileResponse(
        path=str(job.audio_path),
        media_type=media_type,
        filename=job.filename,
        headers={"Cache-Control": "no-store"},
    )


@app.get("/api/playback-position")
async def playback_position(
    title: str = "", artist: str = "", duration_sec: float = 0.0
) -> dict[str, Any]:
    playback = state.media.playback_state(title=title, artist=artist, duration_sec=duration_sec)
    payload = playback.to_dict()
    if title.strip() or artist.strip() or duration_sec > 0:
        payload["match"] = match_playback(
            playback,
            title=title,
            artist=artist,
            duration_sec=duration_sec,
            title_threshold=0.8,
        )
    return payload


def _enrich_now_playing(payload: dict[str, Any]) -> dict[str, Any]:
    """État du lecteur enrichi de l'état des caches.

    La file d'attente Deezer n'est pas lisible : le front ne découvre la piste
    suivante qu'au moment où le lecteur la démarre. Sans ces drapeaux, il
    afficherait l'écran de dépôt et le direct avant d'enchaîner une piste dont
    l'analyse est déjà sur disque. La vérification est locale et sans réseau.
    """
    enriched = dict(payload)
    enriched["audio_cached"] = False
    enriched["analysis_cached"] = False
    title = str(enriched.get("title") or "").strip()
    if not title:
        return enriched
    try:
        query = TrackQuery(
            title=title,
            artist=str(enriched.get("artist") or ""),
            duration_sec=float(enriched.get("duration_sec") or 0.0),
        )
    except (TypeError, ValueError):
        return enriched
    key = audio_cache_key(query)
    enriched["audio_cached"] = state.audio_cache.get(key) is not None
    enriched["analysis_cached"] = state.analysis_cache.path_for(key).is_file()
    return enriched


def _now_playing_payload() -> dict[str, Any]:
    return _enrich_now_playing(state.media.now_playing().to_dict())


@app.get("/api/now-playing")
async def now_playing() -> dict[str, Any]:
    return _now_playing_payload()


# Le flux now-playing n'émet que sur changement de métadonnée MPRIS : sans
# battement, une longue plage stable ressemble à une coupure côté navigateur,
# qui basculerait en polling alors que le flux est parfaitement vivant.
NOW_PLAYING_HEARTBEAT_SEC = 2.0


@app.get("/api/now-playing/stream")
async def now_playing_stream(request: Request) -> StreamingResponse:

    async def stream() -> asyncio.AsyncIterator[str]:
        subscriber = state.media.subscribe()
        try:
            last = json.dumps(_now_playing_payload(), ensure_ascii=False)
            yield f"data: {last}\n\n"
            last_sent = time.monotonic()
            wait = min(1.0, NOW_PLAYING_HEARTBEAT_SEC)
            while True:
                if await request.is_disconnected():
                    break
                try:
                    payload = await asyncio.to_thread(subscriber.get, True, wait)
                except queue.Empty:
                    if time.monotonic() - last_sent >= NOW_PLAYING_HEARTBEAT_SEC:
                        last_sent = time.monotonic()
                        # Événement nommé : `onmessage` ne reçoit pas les
                        # commentaires `:` ; le client écoute `ping`.
                        yield "event: ping\ndata: {}\n\n"
                    continue
                body = json.dumps(_enrich_now_playing(payload), ensure_ascii=False)
                if body != last:
                    last = body
                    last_sent = time.monotonic()
                    yield f"data: {body}\n\n"
        finally:
            state.media.unsubscribe(subscriber)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/api/jobs/{job_id}/stream")
async def job_stream(job_id: str, request: Request) -> StreamingResponse:
    """SSE d'un job ; le front garde le polling en repli."""
    if state.store.get(job_id) is None:
        raise HTTPException(status_code=404, detail="Analyse introuvable ou expirée.")

    async def stream() -> asyncio.AsyncIterator[str]:
        last = ""
        while True:
            if await request.is_disconnected():
                break
            job = state.store.get(job_id)
            if job is None:
                break
            payload = json.dumps(job.to_dict(), ensure_ascii=False)
            if payload != last:
                last = payload
                yield f"data: {payload}\n\n"
            if job.status in {"done", "error"}:
                break
            await asyncio.sleep(0.15)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/api/queue")
async def queue_status() -> dict[str, Any]:
    return state.queue.status()


@app.post("/api/deezer-queue")
async def deezer_queue(request: Request) -> dict[str, Any]:
    """Reçoit la file du userscript Deezer (ID Deezer) ou une URL playlist/album."""
    try:
        payload = await request.json()
    except Exception as error:  # noqa: BLE001
        raise HTTPException(status_code=400, detail="JSON invalide.") from error
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Objet JSON attendu.")
    snapshot = await asyncio.to_thread(state.queue.update_deezer, payload)
    return snapshot.to_dict()


@app.get("/api/audio-levels")
async def audio_levels(request: Request) -> StreamingResponse:
    """Flux SSE du niveau audio système capturé par le backend de la plateforme."""

    async def stream() -> asyncio.AsyncIterator[str]:
        capture = state.capture
        capture.acquire()
        try:
            while True:
                if await request.is_disconnected():
                    break
                payload = json.dumps(capture.level().to_dict(), ensure_ascii=False)
                yield f"data: {payload}\n\n"
                await asyncio.sleep(0.08)
        finally:
            capture.release()

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def mount_frontend() -> None:
    """Sert le build statique si l'API est utilisée sans proxy (mode léger)."""
    dist = frontend_dist_dir()
    if not dist.is_dir():
        return

    dashboard = dist / "dashboard.html"
    if dashboard.is_file():
        # StaticFiles(html=True) cherche `/dashboard/index.html` : sans cette
        # route explicite, l'URL propre /dashboard renverrait 404.
        @app.get("/dashboard", include_in_schema=False)
        async def dashboard_page() -> FileResponse:
            return FileResponse(dashboard)

    effets = dist / "effets.html"
    if effets.is_file():

        @app.get("/effets", include_in_schema=False)
        async def effets_page() -> FileResponse:
            return FileResponse(effets)

    dmx = dist / "dmx.html"
    if dmx.is_file():

        @app.get("/dmx", include_in_schema=False)
        async def dmx_page() -> FileResponse:
            return FileResponse(dmx)

    controler = dist / "controler-dmx.html"
    if controler.is_file():

        @app.get("/controler-dmx", include_in_schema=False)
        async def controler_page() -> FileResponse:
            return FileResponse(controler)

    strobe = dist / "strobe.html"
    if strobe.is_file():

        @app.get("/strobe", include_in_schema=False)
        async def strobe_page() -> FileResponse:
            return FileResponse(strobe)

    strobe_ensemble = dist / "strobe-ensemble.html"
    if strobe_ensemble.is_file():

        @app.get("/strobe-ensemble", include_in_schema=False)
        async def strobe_ensemble_page() -> FileResponse:
            return FileResponse(strobe_ensemble)

    remote = dist / "remote.html"
    if remote.is_file():

        @app.get("/remote", include_in_schema=False)
        async def remote_page() -> FileResponse:
            return FileResponse(remote)

    bienvenue = dist / "bienvenue.html"
    if bienvenue.is_file():

        @app.get("/bienvenue", include_in_schema=False)
        async def bienvenue_page() -> FileResponse:
            return FileResponse(bienvenue)

    diagnostic = dist / "diagnostic.html"
    if diagnostic.is_file():

        @app.get("/diagnostic", include_in_schema=False)
        async def diagnostic_page() -> FileResponse:
            return FileResponse(diagnostic)

    app.mount("/", StaticFiles(directory=str(dist), html=True), name="frontend")


mount_frontend()
