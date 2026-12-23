"""Configuration serveur, lue depuis l'environnement puis `settings.json`.

Précédence explicite : variables d'environnement > fichier `settings.json` >
défauts. Les dossiers par défaut suivent les conventions du système via
`platformdirs`.

Les secrets ont deux origines : la variable d'environnement (prioritaire, pour
un serveur lancé à la main ou la CI) et `secrets.json`, écrit par l'interface
quand l'utilisateur saisit son cookie Deezer. `secrets.json` est créé en 0600
et n'est jamais relu en clair par l'API : seuls un booléen et l'origine sont
exposés. `NIGHTLIGHT_REMOTE_TOKEN` reste uniquement dans l'environnement.
"""

from __future__ import annotations

import json
import logging
import math
import os
import tempfile
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import platformdirs

APP_NAME = "night-light"
SETTINGS_FILE_NAME = "settings.json"
SECRETS_FILE_NAME = "secrets.json"
# Un cookie ARL Deezer fait quelques dizaines de caractères ; la borne ne sert
# qu'à refuser une saisie aberrante (collage d'une page entière).
ARL_MAX_LENGTH = 512
# Une clé Groq fait quelques dizaines de caractères ; la borne refuse un collage
# accidentel d'un fichier entier.
GROQ_KEY_MAX_LENGTH = 200
SETTINGS_VERSION = 1
SESSION_DIR_NAME = "night-light-sessions"
DEFAULT_CACHE_DIR_NAME = "night-light"

_LOGGER = logging.getLogger("night-light.config")


@dataclass(frozen=True)
class AppPaths:
    """Emplacements résolus pour l'utilisateur courant."""

    data_dir: Path
    config_dir: Path
    cache_dir: Path
    session_dir: Path
    settings_file: Path


def platform_data_dir() -> Path:
    """Dossier de données propre à l'OS (Linux XDG, Windows LOCALAPPDATA, macOS)."""
    return Path(platformdirs.user_data_dir(APP_NAME))


def platform_config_dir() -> Path:
    """Dossier de configuration propre à l'OS (XDG config, APPDATA, macOS)."""
    return Path(platformdirs.user_config_dir(APP_NAME))


def platform_cache_dir() -> Path:
    """Dossier de cache propre à l'OS (XDG cache, LOCALAPPDATA, macOS Caches)."""
    return Path(platformdirs.user_cache_dir(APP_NAME))


def default_session_dir() -> Path:
    """Sessions jetables, dans le dossier temporaire du système."""
    return Path(tempfile.gettempdir()) / SESSION_DIR_NAME


def _legacy_cache_dir() -> Path:
    """Ancien emplacement du cache : `~/.local/share/night-light/cache` (ou XDG)."""
    base = (os.environ.get("XDG_DATA_HOME") or "").strip()
    root = Path(base).expanduser() if base else Path.home() / ".local" / "share"
    return root / DEFAULT_CACHE_DIR_NAME / "cache"


def _has_entries(path: Path) -> bool:
    try:
        next(path.iterdir())
    except (OSError, StopIteration):
        return False
    return True


def _adopt_legacy_cache(default: Path) -> Path:
    """Reprend un cache existant à l'ancien emplacement au lieu d'en recréer un vide.

    Migration douce et idempotente : on ne déplace ni ne supprime rien, on se
    contente de continuer à lire l'ancien dossier tant que le nouveau est vide.
    """
    if _has_entries(default) or not _has_entries(_legacy_cache_dir()):
        return default
    _LOGGER.info("Cache repris depuis l'ancien emplacement · %s", _legacy_cache_dir())
    return _legacy_cache_dir()


def _clean_session_dir(raw: str | None) -> Path:
    """Résout le répertoire des sessions en empêchant toute valeur dangereuse.

    Une chaîne vide ou un chemin relatif se résoudrait en « répertoire courant » ;
    une purge y effacerait alors le projet lui-même.
    """
    candidate = (raw or "").strip()
    fallback = default_session_dir().resolve()
    if candidate == "":
        return fallback
    resolved = Path(candidate).expanduser().resolve()
    if resolved == resolved.parent:  # racine du système de fichiers
        return fallback
    if resolved == Path.home().resolve():  # le répertoire personnel lui-même
        return fallback
    if resolved.name != SESSION_DIR_NAME:  # garde de purge des sessions
        return fallback
    return resolved


def _raw_value(env_name: str, file_values: dict[str, Any], file_key: str, default: Any) -> Any:
    """Valeur brute : variable d'environnement, puis fichier, puis défaut."""
    raw = os.environ.get(env_name)
    if raw is not None and raw.strip() != "":
        return raw
    if file_key in file_values:
        value = file_values[file_key]
        if value is None:
            return default
        if isinstance(value, str) and value.strip() == "":
            return default
        return value
    return default


def _text(value: Any, default: str = "") -> str:
    if isinstance(value, str):
        text = value.strip()
        return text or default
    if value is None:
        return default
    return str(value).strip() or default


def _int_value(value: Any, default: int) -> int:
    try:
        number = float(value)
    except (ValueError, TypeError):
        return default
    if not math.isfinite(number):
        return default
    try:
        return int(number)
    except (ValueError, TypeError, OverflowError):
        return default


def _float_value(value: Any, default: float) -> float:
    try:
        number = float(value)
    except (ValueError, TypeError):
        return default
    if not math.isfinite(number):
        return default
    return number


def _bool_value(value: Any, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return default
    return str(value).strip().lower() in {"1", "true", "vrai", "yes", "oui", "on"}


def is_loopback_host(host: str) -> bool:
    """Vrai si l'hôte est une adresse locale (par défaut du serveur)."""
    return host.strip().lower() in {"127.0.0.1", "localhost", "::1", "[::1]"}


PLAYBACK_MODES = ("local", "player", "both")


def _playback_mode(value: Any) -> str:
    """Mode de lecture : fichier local, lecteur automatique, ou les deux."""
    text = _text(value, "both").lower()
    return text if text in PLAYBACK_MODES else "both"


def frontend_dist_dir() -> Path:
    """Build statique servi par l'API ; `NIGHTLIGHT_DIST` le remplace pour les tests."""
    override = (os.environ.get("NIGHTLIGHT_DIST") or "").strip()
    if override:
        return Path(override).expanduser().resolve()
    return (Path(__file__).resolve().parent.parent / "dist").resolve()


def settings_path(config_dir: Path, override: str | None = None) -> Path:
    """Chemin du fichier de réglages : `--config`, CONFIG_FILE, puis le défaut OS."""
    explicit = (override or os.environ.get("CONFIG_FILE") or "").strip()
    if explicit:
        return Path(explicit).expanduser().resolve()
    return (config_dir / SETTINGS_FILE_NAME).resolve()


def read_settings_file(path: Path) -> dict[str, Any]:
    """Lit `settings.json` en tolérant un fichier absent, vide ou corrompu."""
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    except OSError as error:
        _LOGGER.warning("Réglages illisibles · %s (%s)", path, error)
        return {}
    if text.strip() == "":
        return {}
    try:
        payload = json.loads(text)
    except (json.JSONDecodeError, ValueError) as error:
        _LOGGER.warning("Réglages corrompus, valeurs par défaut · %s (%s)", path, error)
        return {}
    if not isinstance(payload, dict):
        _LOGGER.warning("Réglages inattendus, objet JSON attendu · %s", path)
        return {}
    return payload


def _write_json_atomic(path: Path, values: dict[str, Any], prefix: str) -> None:
    """Écrit un JSON de façon atomique : fichier temporaire puis remplacement.

    `mkstemp` crée le temporaire en 0600 : un `secrets.json` n'est jamais
    lisible par un autre utilisateur, même le temps de l'écriture.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(dir=str(path.parent), prefix=prefix, suffix=".json")
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(values, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
        os.replace(temporary, path)
    except BaseException:
        with suppress(OSError):
            os.unlink(temporary)
        raise


def write_settings_file(path: Path, values: dict[str, Any]) -> None:
    """Écrit `settings.json` de façon atomique : fichier temporaire puis remplacement."""
    _write_json_atomic(path, values, ".settings-")


def secrets_path(settings_file: str | Path) -> Path:
    """`secrets.json` vit à côté de `settings.json`, donc dans le dossier de config."""
    return Path(settings_file).parent / SECRETS_FILE_NAME


def read_secrets_file(path: Path) -> dict[str, str]:
    """Secrets écrits par l'interface : chaînes non vides, jamais relues en clair."""
    return {
        key: value
        for key, value in read_settings_file(path).items()
        if isinstance(value, str) and value.strip() != ""
    }


def write_secrets_file(path: Path, values: dict[str, str]) -> None:
    """Écrit `secrets.json` en 0600, de façon atomique."""
    _write_json_atomic(path, values, ".secrets-")


def normalize_deezer_arl(value: str) -> str:
    """Nettoie la saisie utilisateur ; vide signifie « efface le cookie »."""
    arl = value.strip()
    if arl == "":
        return ""
    if len(arl) > ARL_MAX_LENGTH:
        raise ValueError(f"Le cookie ARL doit faire moins de {ARL_MAX_LENGTH} caractères.")
    if any(character.isspace() or not character.isprintable() for character in arl):
        raise ValueError("Le cookie ARL ne doit pas contenir d'espace ni de caractère de contrôle.")
    return arl


def _save_secret(settings: Settings, key: str, value: str) -> Settings:
    """Écrit ou efface un secret de `secrets.json`, puis recharge la config."""
    path = Path(settings.secrets_file)
    stored = read_secrets_file(path)
    if value == "":
        stored.pop(key, None)
    else:
        stored[key] = value
    if stored:
        write_secrets_file(path, stored)
    else:
        with suppress(FileNotFoundError):
            path.unlink()
    return load_settings(config_path=settings.settings_file)


def normalize_groq_key(value: str) -> str:
    """Nettoie la saisie de la clé Groq ; vide signifie « efface la clé »."""
    key = value.strip()
    if key == "":
        return ""
    if len(key) > GROQ_KEY_MAX_LENGTH:
        raise ValueError(f"La clé Groq doit faire moins de {GROQ_KEY_MAX_LENGTH} caractères.")
    if any(character.isspace() or not character.isprintable() for character in key):
        raise ValueError("La clé Groq ne doit pas contenir d'espace ni de caractère de contrôle.")
    return key


def save_groq_key(settings: Settings, value: str) -> Settings:
    """Enregistre ou efface la clé Groq dans `secrets.json`."""
    return _save_secret(settings, "groqApiKey", normalize_groq_key(value))


def save_deezer_arl(settings: Settings, value: str) -> Settings:
    """Enregistre ou efface le cookie ARL dans `secrets.json`, puis recharge la config."""
    return _save_secret(settings, "deezerArl", normalize_deezer_arl(value))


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
    data_dir: str = ""
    config_dir: str = ""
    settings_file: str = ""
    audio_backend: str = "auto"
    language: str = "fr"
    open_browser: bool = True
    log_level: str = "info"
    # Assistant de premier lancement et bibliothèque locale.
    music_dir: str = ""
    playback_mode: str = "both"
    onboarding_completed: bool = False
    reduce_flashes: bool = False
    # Secret d'accès distant : uniquement dans l'environnement, jamais écrit.
    remote_token: str = ""
    # Jeton des invités (file uniquement) et base publique du tunnel, ex.
    # https://main.mprnl.fr/nightlight. Jamais écrits dans settings.json.
    guest_token: str = ""
    public_url: str = ""
    # Origine des secrets : « env », « file » ou vide.
    deezer_arl_source: str = ""
    groq_api_key: str = ""
    groq_api_key_source: str = ""
    secrets_file: str = ""

    @property
    def max_file_mb(self) -> float:
        return self.max_file_bytes / (1024 * 1024)

    @property
    def paths(self) -> AppPaths:
        return AppPaths(
            data_dir=Path(self.data_dir),
            config_dir=Path(self.config_dir),
            cache_dir=Path(self.cache_dir),
            session_dir=Path(self.session_dir),
            settings_file=Path(self.settings_file),
        )


def load_settings(config_path: str | Path | None = None) -> Settings:
    """Résout les réglages effectifs : env > `settings.json` > défauts."""
    configured_dir = (os.environ.get("CONFIG_DIR") or "").strip()
    base_config = Path(configured_dir).expanduser() if configured_dir else platform_config_dir()
    file_path = settings_path(base_config, str(config_path) if config_path else None)
    file_values = read_settings_file(file_path)
    # Le cookie saisi dans l'interface vit à côté de settings.json, pas dedans :
    # un fichier séparé, en 0600, et la variable d'environnement reste prioritaire.
    secrets_file = secrets_path(file_path)
    secret_values = read_secrets_file(secrets_file)
    env_arl = (os.environ.get("DEEZER_ARL") or "").strip()
    file_arl = secret_values.get("deezerArl", "").strip()
    deezer_arl = env_arl or file_arl
    deezer_arl_source = "env" if env_arl else ("file" if file_arl else "")
    env_groq = (os.environ.get("GROQ_API_KEY") or "").strip()
    file_groq = secret_values.get("groqApiKey", "").strip()
    groq_api_key = env_groq or file_groq
    groq_api_key_source = "env" if env_groq else ("file" if file_groq else "")

    data_override = _raw_value("DATA_DIR", file_values, "dataDir", None)
    data_dir = (
        Path(str(data_override)).expanduser().resolve()
        if data_override
        else platform_data_dir().resolve()
    )

    cache_override = _raw_value("CACHE_DIR", file_values, "cacheDir", None)
    if cache_override:
        cache_dir = Path(str(cache_override)).expanduser().resolve()
    elif data_override:
        # Mode portable : un dossier de données explicite porte aussi son cache.
        cache_dir = (data_dir / "cache").resolve()
    else:
        cache_dir = _adopt_legacy_cache(platform_cache_dir().resolve())

    session_dir = _clean_session_dir(_raw_value("SESSION_DIR", file_values, "sessionDir", None))

    return Settings(
        host=_text(_raw_value("HOST", file_values, "host", "127.0.0.1"), "127.0.0.1"),
        port=_int_value(_raw_value("PORT", file_values, "port", 8787), 8787),
        max_file_bytes=max(
            0, _int_value(_raw_value("MAX_FILE_MB", file_values, "maxFileMb", 40), 40)
        )
        * 1024
        * 1024,
        max_duration_sec=_float_value(
            _raw_value("MAX_DURATION_SEC", file_values, "maxDurationSec", 900), 900
        ),
        analyze_timeout_sec=_float_value(
            _raw_value("ANALYZE_TIMEOUT_SEC", file_values, "analyzeTimeoutSec", 240), 240
        ),
        session_ttl_sec=_float_value(
            _raw_value("SESSION_TTL_SEC", file_values, "sessionTtlSec", 1800), 1800
        ),
        session_dir=str(session_dir),
        cache_dir=str(cache_dir),
        analysis_cache_max_bytes=max(
            0,
            _int_value(
                _raw_value("ANALYSIS_CACHE_MAX_MB", file_values, "analysisCacheMaxMb", 256),
                256,
            ),
        )
        * 1024
        * 1024,
        local_cache_max_bytes=max(
            0,
            _int_value(
                _raw_value("LOCAL_CACHE_MAX_MB", file_values, "localCacheMaxMb", 2048),
                2048,
            ),
        )
        * 1024
        * 1024,
        # Secrets : variable d'environnement prioritaire, puis `secrets.json`.
        deezer_arl=deezer_arl,
        deezer_arl_source=deezer_arl_source,
        groq_api_key=groq_api_key,
        groq_api_key_source=groq_api_key_source,
        secrets_file=str(secrets_file),
        remote_token=(os.environ.get("NIGHTLIGHT_REMOTE_TOKEN") or "").strip(),
        guest_token=(os.environ.get("NIGHTLIGHT_GUEST_TOKEN") or "").strip(),
        public_url=(os.environ.get("NIGHTLIGHT_PUBLIC_URL") or "").strip().rstrip("/"),
        workers=max(
            1, _int_value(_raw_value("ANALYZE_WORKERS", file_values, "analyzeWorkers", 1), 1)
        ),
        sample_rate=_int_value(
            _raw_value("ANALYSIS_SAMPLE_RATE", file_values, "analysisSampleRate", 22050), 22050
        ),
        curve_rate_hz=_float_value(_raw_value("CURVE_RATE_HZ", file_values, "curveRateHz", 20), 20),
        allow_network=_bool_value(_raw_value("ALLOW_NETWORK", file_values, "allowNetwork", False)),
        whisper_model=_text(
            _raw_value("WHISPER_MODEL", file_values, "whisperModel", "small"), "small"
        ),
        whisper_enabled=_bool_value(
            _raw_value("WHISPER_ALIGN", file_values, "whisperAlign", True), True
        ),
        whisper_force=_bool_value(
            _raw_value("WHISPER_ALIGN_WORD_SYNCED", file_values, "whisperWordSynced", False)
        ),
        data_dir=str(data_dir),
        config_dir=str(file_path.parent),
        settings_file=str(file_path),
        audio_backend=_text(
            _raw_value("AUDIO_BACKEND", file_values, "audioBackend", "auto"), "auto"
        ),
        language=_text(_raw_value("LANGUAGE", file_values, "language", "fr"), "fr"),
        open_browser=_bool_value(
            _raw_value("NIGHTLIGHT_OPEN_BROWSER", file_values, "openBrowser", True), True
        ),
        log_level=_text(_raw_value("LOG_LEVEL", file_values, "logLevel", "info"), "info"),
        music_dir=_text(_raw_value("MUSIC_DIR", file_values, "musicDir", ""), ""),
        playback_mode=_playback_mode(
            _raw_value("PLAYBACK_MODE", file_values, "playbackMode", "both")
        ),
        onboarding_completed=_bool_value(
            _raw_value("ONBOARDING_COMPLETED", file_values, "onboardingCompleted", False)
        ),
        reduce_flashes=_bool_value(
            _raw_value("REDUCE_FLASHES", file_values, "reduceFlashes", False)
        ),
    )


# Réglages modifiables via PATCH /api/settings. Les chemins et le nombre de
# workers ne prennent effet qu'au prochain démarrage : on le dit explicitement
# au lieu de laisser croire à une application immédiate.
EDITABLE_KEYS = (
    "dataDir",
    "cacheDir",
    "sessionDir",
    "maxFileMb",
    "maxDurationSec",
    "analyzeTimeoutSec",
    "sessionTtlSec",
    "analyzeWorkers",
    "audioBackend",
    "language",
    "openBrowser",
    "logLevel",
    "musicDir",
    "playbackMode",
    "onboardingCompleted",
    "reduceFlashes",
)
RESTART_KEYS = frozenset(
    {
        "dataDir",
        "cacheDir",
        "sessionDir",
        "analyzeWorkers",
        "analysisSampleRate",
        "audioBackend",
        "logLevel",
        "openBrowser",
    }
)
AUDIO_BACKENDS = ("auto", "system", "manual")
LOG_LEVELS = ("critical", "error", "warning", "info", "debug")


def _require_int(value: Any, minimum: int, maximum: int, label: str) -> int:
    try:
        number = int(float(value))
    except (ValueError, TypeError) as error:
        raise ValueError(f"{label} doit être un nombre entier.") from error
    if not minimum <= number <= maximum:
        raise ValueError(f"{label} doit être compris entre {minimum} et {maximum}.")
    return number


def _require_float(value: Any, minimum: float, maximum: float, label: str) -> float:
    try:
        number = float(value)
    except (ValueError, TypeError) as error:
        raise ValueError(f"{label} doit être un nombre.") from error
    if not math.isfinite(number) or not minimum <= number <= maximum:
        raise ValueError(f"{label} doit être compris entre {minimum:g} et {maximum:g}.")
    return number


def _require_bool(value: Any, label: str) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str) and value.strip().lower() in {
        "1",
        "0",
        "true",
        "false",
        "vrai",
        "faux",
        "yes",
        "no",
        "oui",
        "non",
        "on",
        "off",
    }:
        return _bool_value(value)
    raise ValueError(f"{label} doit être un booléen.")


def _validated_value(key: str, value: Any) -> Any:
    """Valide et normalise une valeur de `PATCH /api/settings`."""
    if key in {"dataDir", "cacheDir"}:
        text = _text(value)
        if text == "":
            raise ValueError(f"{key} ne peut pas être vide.")
        return text
    if key == "sessionDir":
        text = _text(value)
        if text == "":
            raise ValueError("sessionDir ne peut pas être vide.")
        if Path(text).expanduser().name != SESSION_DIR_NAME:
            raise ValueError(f"sessionDir doit se terminer par « {SESSION_DIR_NAME} ».")
        return text
    if key == "maxFileMb":
        return _require_int(value, 1, 4096, "La taille maximale")
    if key == "maxDurationSec":
        return _require_float(value, 1, 86400, "La durée maximale")
    if key == "analyzeTimeoutSec":
        return _require_float(value, 10, 3600, "Le délai d'analyse")
    if key == "sessionTtlSec":
        return _require_float(value, 60, 86400, "La durée de session")
    if key == "analyzeWorkers":
        return _require_int(value, 1, 16, "Le nombre de workers")
    if key == "audioBackend":
        text = _text(value).lower()
        if text not in AUDIO_BACKENDS:
            raise ValueError(f"Backend audio inconnu : {text!r}.")
        return text
    if key == "language":
        text = _text(value)
        if not 2 <= len(text) <= 8:
            raise ValueError("La langue doit être un code court, par exemple « fr ».")
        return text
    if key == "openBrowser":
        return _require_bool(value, "L'ouverture du navigateur")
    if key == "logLevel":
        text = _text(value).lower()
        if text not in LOG_LEVELS:
            raise ValueError(f"Niveau de journal inconnu : {text!r}.")
        return text
    if key == "musicDir":
        text = _text(value)
        if text == "":
            # Dossier non configuré : l'assistant peut être passé sans choisir.
            return ""
        path = Path(text).expanduser()
        if not path.is_dir():
            raise ValueError(f"Dossier de musique introuvable : {text!r}.")
        return str(path)
    if key == "playbackMode":
        text = _text(value).lower()
        if text not in PLAYBACK_MODES:
            raise ValueError("Mode de lecture inconnu : attendu « local », « player » ou « both ».")
        return text
    if key == "onboardingCompleted":
        return _require_bool(value, "L'état de l'assistant")
    if key == "reduceFlashes":
        return _require_bool(value, "La réduction des flashs")
    raise ValueError(f"Réglage inconnu : {key!r}.")


def apply_settings(settings: Settings, updates: dict[str, Any]) -> tuple[Settings, list[str]]:
    """Valide, persiste puis recharge les réglages modifiés.

    Renvoie les réglages effectifs et la liste des clés qui ne s'appliqueront
    qu'au prochain démarrage.
    """
    if not isinstance(updates, dict):
        raise ValueError("Objet JSON attendu.")
    unknown = sorted(set(updates) - set(EDITABLE_KEYS))
    if unknown:
        raise ValueError(f"Réglages inconnus : {', '.join(unknown)}.")
    normalized = {key: _validated_value(key, value) for key, value in updates.items()}

    path = Path(settings.settings_file)
    stored = read_settings_file(path)
    stored.update(normalized)
    stored["version"] = SETTINGS_VERSION
    write_settings_file(path, stored)

    updated = load_settings(config_path=path)
    restart = sorted(key for key in normalized if key in RESTART_KEYS)
    return updated, restart


def settings_view(settings: Settings) -> dict[str, Any]:
    """Vue publique des réglages : aucun secret, seulement `configured` et son origine."""
    return {
        "ok": True,
        "precedence": ["env", "settings.json", "defaults"],
        "paths": {
            "data": settings.data_dir,
            "config": settings.config_dir,
            "cache": settings.cache_dir,
            "session": settings.session_dir,
            "settingsFile": settings.settings_file,
            "secretsFile": settings.secrets_file,
        },
        "values": {
            "dataDir": settings.data_dir,
            "cacheDir": settings.cache_dir,
            "sessionDir": settings.session_dir,
            "host": settings.host,
            "port": settings.port,
            "maxFileMb": round(settings.max_file_mb, 2),
            "maxDurationSec": settings.max_duration_sec,
            "analyzeTimeoutSec": settings.analyze_timeout_sec,
            "sessionTtlSec": settings.session_ttl_sec,
            "analyzeWorkers": settings.workers,
            "analysisSampleRate": settings.sample_rate,
            "curveRateHz": settings.curve_rate_hz,
            "audioBackend": settings.audio_backend,
            "language": settings.language,
            "openBrowser": settings.open_browser,
            "logLevel": settings.log_level,
            "musicDir": settings.music_dir,
            "playbackMode": settings.playback_mode,
            "onboardingCompleted": settings.onboarding_completed,
            "reduceFlashes": settings.reduce_flashes,
            "allowNetwork": settings.allow_network,
            "whisper": {
                "enabled": settings.whisper_enabled,
                "model": settings.whisper_model,
            },
        },
        "secrets": {
            "deezerArl": {
                "configured": bool(settings.deezer_arl),
                "source": settings.deezer_arl_source or None,
            },
            "groqApiKey": {
                "configured": bool(settings.groq_api_key),
                "source": settings.groq_api_key_source or None,
            },
            "remoteToken": {"configured": bool(settings.remote_token)},
            "guestToken": {"configured": bool(settings.guest_token)},
        },
        "editable": list(EDITABLE_KEYS),
        "restartRequired": [],
    }
