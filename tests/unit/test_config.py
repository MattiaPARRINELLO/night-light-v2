"""Configuration : validation, précédence et chemins par système d'exploitation."""

import json
import math
import tempfile
from pathlib import Path

import pytest

from server import config
from server.config import load_settings


@pytest.fixture()
def isolated(monkeypatch, tmp_path: Path):
    """Isole la configuration de la machine : aucun réglage ambiant ne fuit."""
    for name in (
        "HOST",
        "PORT",
        "MAX_FILE_MB",
        "MAX_DURATION_SEC",
        "ANALYZE_TIMEOUT_SEC",
        "SESSION_TTL_SEC",
        "SESSION_DIR",
        "DATA_DIR",
        "CACHE_DIR",
        "CONFIG_DIR",
        "CONFIG_FILE",
        "XDG_DATA_HOME",
        "ANALYZE_WORKERS",
        "AUDIO_BACKEND",
        "LANGUAGE",
        "MUSIC_DIR",
        "PLAYBACK_MODE",
        "ONBOARDING_COMPLETED",
        "REDUCE_FLASHES",
        "NIGHTLIGHT_OPEN_BROWSER",
        "LOG_LEVEL",
        "ALLOW_NETWORK",
        "DEEZER_ARL",
        "GROQ_API_KEY",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "xdg-data"))
    monkeypatch.setattr(config.platformdirs, "user_data_dir", lambda _app: str(tmp_path / "data"))
    monkeypatch.setattr(
        config.platformdirs, "user_config_dir", lambda _app: str(tmp_path / "config")
    )
    monkeypatch.setattr(config.platformdirs, "user_cache_dir", lambda _app: str(tmp_path / "cache"))
    return tmp_path


@pytest.mark.parametrize("value", ["NaN", "Infinity", "-Infinity", "nan", "inf"])
def test_valeurs_non_finites_retombent_sur_le_defaut(monkeypatch, value):
    monkeypatch.setenv("MAX_DURATION_SEC", value)
    monkeypatch.setenv("MAX_FILE_MB", value)
    monkeypatch.setenv("ANALYZE_TIMEOUT_SEC", value)
    settings = load_settings()
    assert math.isfinite(settings.max_duration_sec)
    assert math.isfinite(settings.max_file_mb)
    assert math.isfinite(settings.analyze_timeout_sec)
    assert settings.max_duration_sec == 900
    assert settings.max_file_mb == 40
    assert settings.analyze_timeout_sec == 240


def test_entiers_et_flottants_valides(monkeypatch):
    monkeypatch.setenv("MAX_FILE_MB", "12.5")
    monkeypatch.setenv("PORT", "9000.9")
    settings = load_settings()
    assert settings.max_file_bytes == 12 * 1024 * 1024
    assert settings.port == 9000


def test_session_dir_vide_retombe_sur_defaut(monkeypatch):
    monkeypatch.setenv("SESSION_DIR", "")
    settings = load_settings()
    assert settings.session_dir.endswith("night-light-sessions")


def test_dossiers_par_defaut_suivent_platformdirs(isolated: Path) -> None:
    settings = load_settings(config_path=isolated / "config" / "settings.json")
    assert settings.data_dir == str((isolated / "data").resolve())
    assert settings.cache_dir == str((isolated / "cache").resolve())
    assert settings.config_dir == str((isolated / "config").resolve())
    assert settings.session_dir == str(
        (Path(tempfile.gettempdir()) / "night-light-sessions").resolve()
    )
    assert settings.settings_file.endswith("settings.json")


def test_chemins_windows(monkeypatch, tmp_path: Path) -> None:
    """Les dossiers Windows viennent de platformdirs, sans chemin codé en dur."""
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "LocalAppData"))
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))
    monkeypatch.delenv("CONFIG_DIR", raising=False)
    monkeypatch.delenv("CONFIG_FILE", raising=False)
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "xdg-data"))
    monkeypatch.setattr(
        config.platformdirs,
        "user_data_dir",
        lambda _app: str(tmp_path / "LocalAppData" / "night-light"),
    )
    monkeypatch.setattr(
        config.platformdirs,
        "user_config_dir",
        lambda _app: str(tmp_path / "AppData" / "night-light"),
    )
    monkeypatch.setattr(
        config.platformdirs,
        "user_cache_dir",
        lambda _app: str(tmp_path / "LocalAppData" / "night-light" / "Cache"),
    )
    settings = load_settings()
    assert settings.data_dir.endswith("night-light")
    assert "LocalAppData" in settings.data_dir
    assert settings.config_dir.endswith("night-light")
    assert "AppData" in settings.config_dir


def test_precedence_env_fichier_defauts(isolated: Path, monkeypatch) -> None:
    path = isolated / "settings.json"
    path.write_text(json.dumps({"maxFileMb": 10, "maxDurationSec": 111}), encoding="utf-8")

    depuis_fichier = load_settings(config_path=path)
    assert depuis_fichier.max_file_mb == 10
    assert depuis_fichier.max_duration_sec == 111

    monkeypatch.setenv("MAX_FILE_MB", "20")
    depuis_env = load_settings(config_path=path)
    assert depuis_env.max_file_mb == 20
    # L'environnement ne concerne que sa variable : le fichier reste prioritaire
    # pour les autres valeurs.
    assert depuis_env.max_duration_sec == 111


def test_fichier_corrompu_retombe_sur_les_defauts(isolated: Path) -> None:
    path = isolated / "settings.json"
    path.write_text("{ pas du json", encoding="utf-8")
    settings = load_settings(config_path=path)
    assert settings.max_file_mb == 40
    assert settings.port == 8787


def test_fichier_vide_retombe_sur_les_defauts(isolated: Path) -> None:
    path = isolated / "settings.json"
    path.write_text("   \n", encoding="utf-8")
    assert load_settings(config_path=path).max_file_mb == 40


def test_ecriture_atomique(isolated: Path) -> None:
    path = isolated / "profond" / "settings.json"
    config.write_settings_file(path, {"version": 1, "maxFileMb": 12})
    assert json.loads(path.read_text(encoding="utf-8"))["maxFileMb"] == 12
    assert [entry.name for entry in path.parent.iterdir()] == ["settings.json"]


def test_cache_ancien_repris_si_nouveau_vide(isolated: Path, monkeypatch) -> None:
    legacy = isolated / "xdg-data" / "night-light" / "cache"
    legacy.mkdir(parents=True)
    (legacy / "morceau.json").write_text("{}", encoding="utf-8")
    monkeypatch.setenv("XDG_DATA_HOME", str(isolated / "xdg-data"))
    settings = load_settings(config_path=isolated / "settings.json")
    assert Path(settings.cache_dir) == legacy.resolve()


def test_reglages_assistant_lus_depuis_le_fichier(isolated: Path) -> None:
    music = isolated / "musique"
    music.mkdir()
    path = isolated / "settings.json"
    path.write_text(
        json.dumps(
            {
                "musicDir": str(music),
                "playbackMode": "local",
                "onboardingCompleted": True,
                "reduceFlashes": True,
            }
        ),
        encoding="utf-8",
    )
    settings = load_settings(config_path=path)
    assert settings.music_dir == str(music)
    assert settings.playback_mode == "local"
    assert settings.onboarding_completed is True
    assert settings.reduce_flashes is True


def test_assistant_absent_par_defaut(isolated: Path) -> None:
    settings = load_settings(config_path=isolated / "settings.json")
    assert settings.music_dir == ""
    assert settings.playback_mode == "both"
    assert settings.onboarding_completed is False
    assert settings.reduce_flashes is False


def test_mode_de_lecture_inconnu_retombe_sur_les_deux(isolated: Path) -> None:
    path = isolated / "settings.json"
    path.write_text(json.dumps({"playbackMode": "magique"}), encoding="utf-8")
    assert load_settings(config_path=path).playback_mode == "both"


def test_variables_d_environnement_de_l_assistant(isolated: Path, monkeypatch) -> None:
    musique = isolated / "musique"
    musique.mkdir()
    monkeypatch.setenv("MUSIC_DIR", str(musique))
    monkeypatch.setenv("PLAYBACK_MODE", "player")
    monkeypatch.setenv("ONBOARDING_COMPLETED", "1")
    monkeypatch.setenv("REDUCE_FLASHES", "oui")
    settings = load_settings(config_path=isolated / "settings.json")
    assert settings.music_dir == str(musique)
    assert settings.playback_mode == "player"
    assert settings.onboarding_completed is True
    assert settings.reduce_flashes is True


def test_cookie_arl_saisi_est_repris_au_chargement(isolated: Path) -> None:
    """Le cookie enregistré par l'interface est relu, avec son origine « file »."""
    path = isolated / "settings.json"
    settings = load_settings(config_path=path)
    assert settings.deezer_arl == ""
    assert settings.deezer_arl_source == ""
    assert settings.secrets_file == str(path.parent / "secrets.json")

    updated = config.save_deezer_arl(settings, "  cookie-arl  ")
    assert updated.deezer_arl == "cookie-arl"
    assert updated.deezer_arl_source == "file"

    relu = load_settings(config_path=path)
    assert relu.deezer_arl == "cookie-arl"
    assert relu.deezer_arl_source == "file"


def test_cookie_arl_env_prioritaire_sur_le_fichier(isolated: Path, monkeypatch) -> None:
    path = isolated / "settings.json"
    config.save_deezer_arl(load_settings(config_path=path), "cookie-fichier")

    monkeypatch.setenv("DEEZER_ARL", "cookie-env")
    settings = load_settings(config_path=path)
    assert settings.deezer_arl == "cookie-env"
    assert settings.deezer_arl_source == "env"


def test_cookie_arl_vide_efface_le_fichier(isolated: Path) -> None:
    path = isolated / "settings.json"
    settings = load_settings(config_path=path)
    config.save_deezer_arl(settings, "cookie-arl")
    secrets_file = path.parent / "secrets.json"
    assert secrets_file.is_file()

    cleared = config.save_deezer_arl(settings, "")
    assert cleared.deezer_arl == ""
    assert not secrets_file.exists()


@pytest.mark.parametrize("value", ["cookie avec espaces", "a" * 600, "cookie\nnouvelle ligne"])
def test_cookie_arl_invalide_refuse(isolated: Path, value: str) -> None:
    settings = load_settings(config_path=isolated / "settings.json")
    with pytest.raises(ValueError):
        config.save_deezer_arl(settings, value)


def test_cle_groq_saisie_est_reprise_au_chargement(isolated: Path) -> None:
    path = isolated / "settings.json"
    settings = load_settings(config_path=path)
    assert settings.groq_api_key == ""
    assert settings.groq_api_key_source == ""

    updated = config.save_groq_key(settings, "  gsk_fichier  ")
    assert updated.groq_api_key == "gsk_fichier"
    assert updated.groq_api_key_source == "file"

    relu = load_settings(config_path=path)
    assert relu.groq_api_key == "gsk_fichier"
    assert relu.groq_api_key_source == "file"


def test_cle_groq_env_prioritaire(isolated: Path, monkeypatch) -> None:
    path = isolated / "settings.json"
    config.save_groq_key(load_settings(config_path=path), "gsk_fichier")

    monkeypatch.setenv("GROQ_API_KEY", "gsk_env")
    settings = load_settings(config_path=path)
    assert settings.groq_api_key == "gsk_env"
    assert settings.groq_api_key_source == "env"


@pytest.mark.parametrize("value", ["deux mots", "k" * 300, "cle\nnouvelle"])
def test_cle_groq_invalide_refusee(isolated: Path, value: str) -> None:
    settings = load_settings(config_path=isolated / "settings.json")
    with pytest.raises(ValueError):
        config.save_groq_key(settings, value)
