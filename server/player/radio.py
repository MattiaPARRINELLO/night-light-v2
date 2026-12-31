"""Radio Deezer : morceaux suggérés pour ne jamais laisser la file vide.

À partir d'un morceau lancé à la main, on cherche son artiste, ses artistes
proches et leurs meilleurs titres. Le choix écarte les versions qui cassent le
thème (live, remix, karaoké, reprises, morceaux trop courts ou trop longs) et
plafonne chaque artiste pour éviter qu'une poignée de tubes tourne en boucle.
La graine est fixée par le manager : la radio ne dérive pas de suggestion en
suggestion.
"""

from __future__ import annotations

import logging
import re
import time
import urllib.error
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from .deezer_account import proxy_cover_url
from .search import DEEZER_API, _get_json

_LOGGER = logging.getLogger("night-light.player")

RADIO_TRACK_LIMIT = 18
SEED_ARTIST_TRACKS = 3
RELATED_ARTIST_TRACKS = 2
RELATED_ARTISTS = 8
MIN_TRACK_DURATION_SEC = 75.0
MAX_TRACK_DURATION_SEC = 600.0
# Appels Deezer de la radio : budget global court pour ne jamais bloquer le
# remplissage automatique de la file ni laisser la découverte en attente.
DEEZER_CALL_TIMEOUT_SEC = 3.5
RADIO_BUDGET_SEC = 8.0
# Le quota public Deezer (code 4) tombe par vagues : la radio, qui regarnit la
# file en fond, s'arrête un moment au lieu de relancer des appels refusés en
# boucle. La recherche et la découverte lancées par l'utilisateur ne sont pas
# bloquées par cette pause.
QUOTA_COOLDOWN_SEC = 300.0
_quota_until = 0.0

# Versions qui trahissent le thème ou la qualité : mieux vaut moins de
# morceaux que des lives, des karaokés ou des remixes hors sujet.
_NOISE_TITLE = re.compile(
    r"\b(live|remix|karaok[eé]|cover|tribute|instrumental|acoustic|"
    r"sped up|slowed|nightcore|demo|edit|bootleg|mashup|reprise|version)\b",
    re.IGNORECASE,
)


def _track_payload(raw: dict[str, Any]) -> dict[str, Any] | None:
    track_id = raw.get("id")
    title = str(raw.get("title") or raw.get("title_short") or "").strip()
    if not track_id or title == "":
        return None
    artist = str((raw.get("artist") or {}).get("name") or "").strip()
    album_payload = raw.get("album")
    album = ""
    cover = None
    if isinstance(album_payload, dict):
        album = str(album_payload.get("title") or "").strip()
        raw_cover = album_payload.get("cover_medium") or album_payload.get("cover_big")
        if isinstance(raw_cover, str) and raw_cover.strip() != "":
            cover = proxy_cover_url(raw_cover)
    duration = raw.get("duration")
    try:
        duration_sec = max(0.0, float(duration)) if duration is not None else 0.0
    except (TypeError, ValueError):
        duration_sec = 0.0
    return {
        "source": "deezer",
        "title": title,
        "artist": artist,
        "album": album,
        "duration_sec": duration_sec,
        "deezer_id": str(track_id),
        "isrc": str(raw.get("isrc") or "").strip() or None,
        "cover_url": cover,
        "preview_url": str(raw.get("preview") or "").strip() or None,
        "explicit": bool(raw.get("explicit_lyrics")),
    }


def _remaining_timeout(deadline: float | None, default: float) -> float | None:
    if deadline is None:
        return default
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        return None
    return max(0.1, min(default, remaining))


def _is_quota_error(payload: dict[str, Any]) -> bool:
    error = payload.get("error")
    if not isinstance(error, dict):
        return False
    message = str(error.get("message") or "").lower()
    return error.get("code") == 4 or "quota" in message


def _safe_get(
    url: str, *, timeout: float = DEEZER_CALL_TIMEOUT_SEC, deadline: float | None = None
) -> dict[str, Any]:
    global _quota_until
    if time.monotonic() < _quota_until:
        return {}
    effective = _remaining_timeout(deadline, timeout)
    if effective is None:
        _LOGGER.warning("Radio Deezer : délai global dépassé, appel ignoré · %s", url)
        return {}
    # Le timeout urllib ne suffit pas si un appel bloque ailleurs (DNS, faux
    # serveur) : on borne aussi l'attente côté thread pour tenir le budget.
    pool = ThreadPoolExecutor(max_workers=1)
    try:
        future = pool.submit(_get_json, url, timeout=effective)
        payload = future.result(timeout=effective + 0.05)
    except TimeoutError:
        _LOGGER.warning("Radio Deezer : appel expiré après %.1f s · %s", effective, url)
        return {}
    except Exception as error:  # noqa: BLE001 - un appel Deezer ne casse jamais la radio
        _LOGGER.warning("Radio Deezer : échec de l'appel · %s · %s", url, error)
        return {}
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    if not isinstance(payload, dict):
        _LOGGER.warning("Radio Deezer : réponse illisible · %s", url)
        return {}
    if payload.get("error"):
        if _is_quota_error(payload):
            now = time.monotonic()
            if now >= _quota_until:
                _quota_until = now + QUOTA_COOLDOWN_SEC
                _LOGGER.warning(
                    "Radio Deezer : quota atteint, pause de la radio pendant %.0f s",
                    QUOTA_COOLDOWN_SEC,
                )
            return {}
        _LOGGER.warning("Radio Deezer : réponse en erreur · %s · %s", url, payload.get("error"))
        return {}
    return payload


def _seed_profile(
    title: str, artist: str, deezer_id: str | None, *, deadline: float | None = None
) -> dict[str, Any]:
    """Artiste et métadonnées du morceau de départ, pour filtrer les suggestions."""
    profile: dict[str, Any] = {
        "artist_id": None,
        "explicit": False,
        "duration": 0.0,
        "bpm": 0.0,
    }
    cleaned_id = (deezer_id or "").strip()
    if cleaned_id.isdigit():
        track = _safe_get(f"{DEEZER_API}/track/{cleaned_id}", deadline=deadline)
        artist_payload = track.get("artist")
        if isinstance(artist_payload, dict) and artist_payload.get("id"):
            profile["artist_id"] = str(artist_payload["id"])
        profile["explicit"] = bool(track.get("explicit_lyrics"))
        try:
            profile["duration"] = max(0.0, float(track.get("duration") or 0.0))
        except (TypeError, ValueError):
            profile["duration"] = 0.0
        try:
            profile["bpm"] = max(0.0, float(track.get("bpm") or 0.0))
        except (TypeError, ValueError):
            profile["bpm"] = 0.0
    if profile["artist_id"] is None:
        query = (artist or title).strip()
        if query != "":
            payload = _safe_get(
                f"{DEEZER_API}/search/artist?q={urllib.parse.quote(query)}&limit=1",
                deadline=deadline,
            )
            data = payload.get("data")
            if isinstance(data, list) and data and isinstance(data[0], dict) and data[0].get("id"):
                profile["artist_id"] = str(data[0]["id"])
    return profile


def _artist_top_raw(
    artist_id: str, limit: int, *, deadline: float | None = None
) -> list[dict[str, Any]]:
    payload = _safe_get(f"{DEEZER_API}/artist/{artist_id}/top?limit={limit}", deadline=deadline)
    data = payload.get("data")
    if not isinstance(data, list):
        return []
    return [raw for raw in data if isinstance(raw, dict)]


def _related_artist_ids(artist_id: str, *, deadline: float | None = None) -> list[str]:
    payload = _safe_get(
        f"{DEEZER_API}/artist/{artist_id}/related?limit={RELATED_ARTISTS}",
        deadline=deadline,
    )
    data = payload.get("data")
    if not isinstance(data, list):
        return []
    return [str(raw["id"]) for raw in data if isinstance(raw, dict) and raw.get("id") is not None][
        :RELATED_ARTISTS
    ]


def _track_title(raw: dict[str, Any]) -> str:
    return str(raw.get("title") or raw.get("title_short") or "").strip()


def _track_artist(raw: dict[str, Any]) -> str:
    return str((raw.get("artist") or {}).get("name") or "").strip()


def _acceptable(
    raw: dict[str, Any],
    *,
    seed_explicit: bool,
    seed_duration: float,
) -> bool:
    title = _track_title(raw)
    if title == "" or _NOISE_TITLE.search(title) is not None:
        return False
    version = str(raw.get("title_version") or "")
    if version != "" and _NOISE_TITLE.search(version) is not None:
        return False
    if bool(raw.get("explicit_lyrics")) and not seed_explicit:
        return False
    try:
        duration = float(raw.get("duration") or 0.0)
    except (TypeError, ValueError):
        duration = 0.0
    if duration > 0 and not (MIN_TRACK_DURATION_SEC <= duration <= MAX_TRACK_DURATION_SEC):
        return False
    if duration <= 0 or seed_duration <= 0:
        return True
    return seed_duration * 0.4 <= duration <= seed_duration * 2.2


_BPM_CACHE: dict[str, tuple[float, float]] = {}
_BPM_TTL_SEC = 7 * 24 * 3600.0


def _candidate_bpms(track_ids: list[str], *, deadline: float | None = None) -> dict[str, float]:
    """BPM des candidats, mis en cache une semaine pour limiter les appels Deezer."""
    now = time.time()
    values: dict[str, float] = {}
    missing: list[str] = []
    for track_id in track_ids:
        cached = _BPM_CACHE.get(track_id)
        if cached is not None and now - cached[1] < _BPM_TTL_SEC:
            if cached[0] > 0:
                values[track_id] = cached[0]
        else:
            missing.append(track_id)

    def fetch_one(track_id: str) -> tuple[str, float, bool]:
        payload = _safe_get(f"{DEEZER_API}/track/{track_id}", deadline=deadline)
        if not payload:
            return track_id, 0.0, False
        try:
            bpm = max(0.0, float(payload.get("bpm") or 0.0))
        except (TypeError, ValueError):
            bpm = 0.0
        return track_id, bpm, True

    if missing and (deadline is None or time.monotonic() < deadline):
        pool = ThreadPoolExecutor(max_workers=min(8, len(missing)))
        try:
            futures = [pool.submit(fetch_one, track_id) for track_id in missing]
            for future in futures:
                remaining = None if deadline is None else deadline - time.monotonic()
                if remaining is not None and remaining <= 0:
                    break
                try:
                    track_id, bpm, ok = future.result(timeout=remaining)
                except Exception:  # noqa: BLE001 - un BPM manquant n'est pas bloquant
                    continue
                if not ok:
                    continue
                _BPM_CACHE[track_id] = (bpm, now)
                if bpm > 0:
                    values[track_id] = bpm
        finally:
            pool.shutdown(wait=False, cancel_futures=True)
    return values


def radio_tracks(
    title: str,
    artist: str,
    deezer_id: str | None = None,
    limit: int = RADIO_TRACK_LIMIT,
    *,
    seeds: list[dict[str, Any]] | None = None,
    exclude_artists: set[str] | None = None,
    familiar_artists: set[str] | None = None,
    deadline: float | None = None,
) -> list[dict[str, Any]]:
    """Suggestions dans l'esprit des graines : elles puis leurs proches, filtrées.

    Plusieurs graines (les derniers morceaux ajoutés à la main) composent un
    thème plus stable. Les artistes rejetés sont écartés, ceux déjà joués ces
    sept derniers jours sont pénalisés, et les titres proches du tempo de la
    graine remontent quand Deezer expose leur BPM.
    """
    if time.monotonic() < _quota_until:
        return []
    started = time.monotonic()
    if deadline is None or deadline > started + RADIO_BUDGET_SEC:
        deadline = started + RADIO_BUDGET_SEC
    raw_seeds = seeds if seeds else [{"title": title, "artist": artist, "deezer_id": deezer_id}]
    rejected = {item.strip().lower() for item in (exclude_artists or set()) if item.strip()}
    familiar = {item.strip().lower() for item in (familiar_artists or set()) if item.strip()}
    skip_title = title.strip().lower()
    skip_artist = artist.strip().lower()
    ranked: list[tuple[float, dict[str, Any], bool]] = []
    seed_bpm = 0.0
    seen_seed_artists: set[str] = set()
    for seed_index, seed in enumerate(raw_seeds[:3]):
        if time.monotonic() >= deadline:
            _LOGGER.warning("Radio Deezer : budget épuisé avant la fin des graines")
            break
        seed_title = str(seed.get("title") or "").strip()
        seed_artist = str(seed.get("artist") or "").strip()
        seed_id = str(seed.get("deezer_id") or "").strip() or None
        if seed_title == "" and seed_artist == "":
            continue
        profile = _seed_profile(seed_title, seed_artist, seed_id, deadline=deadline)
        artist_id = profile["artist_id"]
        if not artist_id or artist_id in seen_seed_artists:
            continue
        seen_seed_artists.add(artist_id)
        weight = 1.0 if seed_index == 0 else (0.6 if seed_index == 1 else 0.4)
        if seed_index == 0:
            seed_bpm = float(profile.get("bpm") or 0.0)
        seed_explicit = bool(profile["explicit"])
        seed_duration = float(profile["duration"] or 0.0)
        primary_artist = seed_artist.lower()
        for index, raw in enumerate(_artist_top_raw(artist_id, 10, deadline=deadline)):
            candidate_artist = _track_artist(raw).lower()
            if candidate_artist in rejected:
                continue
            if _acceptable(raw, seed_explicit=seed_explicit, seed_duration=seed_duration):
                score = (1000 - index * 5) * weight
                if candidate_artist in familiar and candidate_artist != primary_artist:
                    score -= 60 * weight
                ranked.append((score, raw, seed_index == 0))
        related_ids = _related_artist_ids(artist_id, deadline=deadline)
        related_tops: list[list[dict[str, Any]]] = []
        if related_ids:
            pool = ThreadPoolExecutor(max_workers=min(4, len(related_ids)))
            try:
                futures = [
                    pool.submit(_artist_top_raw, related_id, 6, deadline=deadline)
                    for related_id in related_ids
                ]
                for future in futures:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        related_tops.append([])
                        continue
                    try:
                        related_tops.append(future.result(timeout=remaining))
                    except Exception:  # noqa: BLE001 - un voisin manquant n'est pas bloquant
                        related_tops.append([])
            finally:
                pool.shutdown(wait=False, cancel_futures=True)
        for rank, raws in enumerate(related_tops):
            for index, raw in enumerate(raws):
                candidate_artist = _track_artist(raw).lower()
                if candidate_artist in rejected:
                    continue
                if _acceptable(raw, seed_explicit=seed_explicit, seed_duration=seed_duration):
                    score = ((RELATED_ARTISTS - rank) * 20 - index * 3) * weight
                    if candidate_artist in familiar:
                        score -= 40 * weight
                    ranked.append((score, raw, False))
    if not ranked:
        return []

    # Bonus de tempo : on ne paie les appels détaillés que si la graine a un BPM.
    if seed_bpm > 0:
        ranked.sort(key=lambda item: item[0], reverse=True)
        top_raws = [raw for _, raw, _ in ranked[:24]]
        top_ids = [str(raw.get("id")) for raw in top_raws if raw.get("id") is not None]
        bpms = _candidate_bpms(top_ids, deadline=deadline)
        rescored: list[tuple[float, dict[str, Any], bool]] = []
        for score, raw, is_seed_artist in ranked:
            track_id = str(raw.get("id") or "")
            bpm = bpms.get(track_id, 0.0)
            if bpm > 0:
                diff = abs(bpm - seed_bpm)
                if diff <= 8:
                    score += 25
                elif diff <= 15:
                    score += 15
                elif diff <= 25:
                    score += 5
                elif diff > 40:
                    score -= 25
            rescored.append((score, raw, is_seed_artist))
        ranked = rescored

    ranked.sort(key=lambda item: item[0], reverse=True)

    collected: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    seen_text: set[str] = set()
    artist_counts: dict[str, int] = {}
    album_counts: dict[str, int] = {}
    for _, raw, is_seed_artist in ranked:
        track = _track_payload(raw)
        if track is None:
            continue
        track_id = str(track.get("deezer_id") or "")
        title_key = track["title"].strip().lower()
        artist_key = track["artist"].strip().lower()
        key = f"{title_key}|{artist_key}"
        if track_id == "" or track_id in seen_ids or key in seen_text:
            continue
        if title_key == skip_title and artist_key == skip_artist:
            continue
        cap = SEED_ARTIST_TRACKS if is_seed_artist else RELATED_ARTIST_TRACKS
        artist_key_count = artist_counts.get(artist_key, 0)
        if artist_key_count >= cap:
            continue
        album = track["album"].strip().lower()
        album_key = f"{album}|{artist_key}"
        if album != "" and album_counts.get(album_key, 0) >= RELATED_ARTIST_TRACKS:
            continue
        seen_ids.add(track_id)
        seen_text.add(key)
        artist_counts[artist_key] = artist_key_count + 1
        album_counts[album_key] = album_counts.get(album_key, 0) + 1
        collected.append(track)
        if len(collected) >= max(1, limit):
            break
    return collected
