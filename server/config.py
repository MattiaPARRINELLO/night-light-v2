"""Configuration serveur, lue depuis l'environnement (voir `.env.example`)."""

from __future__ import annotations

import math
import os
from dataclasses import dataclass
from pathlib import Path

DEFAULT_SESSION_DIR = "/tmp/night-light-sessions"
SESSION_DIR_NAME = "night-light-sessions"
DEFAULT_CACHE_DIR_NAME = "night-light"


def _default_cache_dir() -> Path:
    """Cache persistant des morceaux, hors de `/tmp` pour survivre au redémarrage.

    Contrairement aux sessions (jetables, sous `/tmp`), le cache doit durer : on
    suit la convention XDG (`XDG_DATA_HOME`, sinon `~/.local/share`), comme le
    `streamrip` installé à côté du projet.
    """
    base = (os.environ.get("XDG_DATA_HOME") or "").strip()
    root = Path(base).expanduser() if base else Path.home() / ".local" / "share"
    return (root / DEFAULT_CACHE_DIR_NAME / "cache").resolve()


def _clean_session_dir(raw: str | None) -> Path:
    """Résout le répertoire des sessions en empêchant toute valeur dangereuse.

    Une chaîne vide ou un chemin relatif se résoudrait en « répertoire courant » ;
    une purge y effacerait alors le projet lui-même.
    """
    candidate = (raw or "").strip()
    if candidate == "":
        return Path(DEFAULT_SESSION_DIR).resolve()
    resolved = Path(candidate).expanduser().resolve()
    if resolved == resolved.parent:  # racine du système de fichiers
        return Path(DEFAULT_SESSION_DIR).resolve()
    if resolved == Path.home().resolve():  # le répertoire personnel lui-même
        return Path(DEFAULT_SESSION_DIR).resolve()
    return resolved


def _int_env(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        value = float(raw)
    except (ValueError, TypeError):
        return default
    if not math.isfinite(value):
        return default
    try:
        return int(value)
    except (ValueError, TypeError, OverflowError):
        return default


def _float_env(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        value = float(raw)
    except (ValueError, TypeError):
        return default
    if not math.isfinite(value):
        return default
    return value


def _bool_env(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "vrai", "yes", "oui", "on"}


def is_loopback_host(host: str) -> bool:
    """Vrai si l'hôte est une adresse locale (par défaut du serveur)."""
    return host.strip().lower() in {"127.0.0.1", "localhost", "::1", "[::1]"}


@dataclass(frozen=True)
class Settings:
    host: str
    port: int
    max_file_bytes: int
    max_duration_sec: float
    analyze_timeout_sec: float
    session_ttl_sec: float
    session_dir: str
    cache_dir: str
    analysis_cache_max_bytes: int
    local_cache_max_bytes: int
    deezer_arl: str
    workers: int
    sample_rate: int
    curve_rate_hz: float
    allow_network: bool
    whisper_model: str
    whisper_enabled: bool
    whisper_force: bool

    @property
    def max_file_mb(self) -> float:
        return self.max_file_bytes / (1024 * 1024)


def load_settings() -> Settings:
    session_dir = _clean_session_dir(os.environ.get("SESSION_DIR"))
    cache_override = (os.environ.get("CACHE_DIR") or "").strip()
    cache_dir = Path(cache_override).expanduser() if cache_override else _default_cache_dir()
    return Settings(
        host=os.environ.get("HOST", "127.0.0.1"),
        port=_int_env("PORT", 8787),
        max_file_bytes=_int_env("MAX_FILE_MB", 40) * 1024 * 1024,
        max_duration_sec=_float_env("MAX_DURATION_SEC", 900),
        analyze_timeout_sec=_float_env("ANALYZE_TIMEOUT_SEC", 240),
        session_ttl_sec=_float_env("SESSION_TTL_SEC", 1800),
        session_dir=str(session_dir),
        cache_dir=str(cache_dir),
        analysis_cache_max_bytes=max(0, _int_env("ANALYSIS_CACHE_MAX_MB", 256)) * 1024 * 1024,
        local_cache_max_bytes=max(0, _int_env("LOCAL_CACHE_MAX_MB", 2048)) * 1024 * 1024,
        deezer_arl=(os.environ.get("DEEZER_ARL") or "").strip(),
        workers=max(1, _int_env("ANALYZE_WORKERS", 1)),
        sample_rate=_int_env("ANALYSIS_SAMPLE_RATE", 22050),
        curve_rate_hz=_float_env("CURVE_RATE_HZ", 20),
        allow_network=_bool_env("ALLOW_NETWORK"),
        whisper_model=(os.environ.get("WHISPER_MODEL") or "small").strip() or "small",
        whisper_enabled=_bool_env("WHISPER_ALIGN", default=True),
        whisper_force=_bool_env("WHISPER_ALIGN_WORD_SYNCED", default=False),
    )
