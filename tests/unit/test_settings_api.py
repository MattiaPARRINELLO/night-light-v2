"""Endpoints de réglages : lecture, écriture, validation et absence de secrets."""

from __future__ import annotations

import json
import sys
from dataclasses import replace
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import pytest
from fastapi.testclient import TestClient

from server import main


@pytest.fixture()
def configured(tmp_path: Path, monkeypatch):
    # Les variables d'environnement priment sur settings.json : si la machine en
    # pose une, les valeurs figées ci-dessous seraient ignorées, y compris après
    # un PATCH qui relit la configuration depuis le disque.
    for nom in (
        "HOST",
        "PORT",
        "MAX_FILE_MB",
        "MAX_DURATION_SEC",
        "ANALYZE_TIMEOUT_SEC",
        "SESSION_TTL_SEC",
        "ANALYZE_WORKERS",
        "DATA_DIR",
        "CACHE_DIR",
        "CONFIG_DIR",
        "CONFIG_FILE",
        "SESSION_DIR",
        "ANALYSIS_CACHE_MAX_MB",
        "LOCAL_CACHE_MAX_MB",
        "ANALYSIS_SAMPLE_RATE",
        "CURVE_RATE_HZ",
        "AUDIO_BACKEND",
        "LANGUAGE",
        "NIGHTLIGHT_OPEN_BROWSER",
        "OPEN_BROWSER",
        "LOG_LEVEL",
        "ALLOW_NETWORK",
        "MUSIC_DIR",
        "PLAYBACK_MODE",
        "ONBOARDING_COMPLETED",
        "REDUCE_FLASHES",
        "WHISPER_MODEL",
        "WHISPER_ALIGN",
        "WHISPER_ALIGN_WORD_SYNCED",
        "DEEZER_ARL",
    ):
        monkeypatch.delenv(nom, raising=False)
    monkeypatch.setenv("GROQ_API_KEY", "cle-groq-tres-secrete")
    previous_state = main.state
    previous_settings = main.settings
    settings_file = tmp_path / "config" / "settings.json"
    main.settings = replace(
        previous_settings,
        session_dir=str(tmp_path / "night-light-sessions"),
        cache_dir=str(tmp_path / "night-light-cache"),
        data_dir=str(tmp_path / "data"),
        config_dir=str(settings_file.parent),
        settings_file=str(settings_file),
        secrets_file=str(settings_file.parent / "secrets.json"),
        deezer_arl="cookie-arl-tres-secret",
        deezer_arl_source="env",
        groq_api_key="cle-groq-tres-secrete",
        groq_api_key_source="env",
        # Réglages de parcours figés : sans cela, les tests héritent du
        # settings.json de la machine et changent de résultat après un usage
        # réel de l'application.
        music_dir="",
        playback_mode="both",
        onboarding_completed=False,
        reduce_flashes=False,
        max_file_bytes=40 * 1024 * 1024,
        max_duration_sec=900,
        analyze_timeout_sec=240,
        session_ttl_sec=1800,
        workers=1,
        allow_network=False,
    )
    main.state = main.AppState(main.settings)
    with TestClient(main.app) as test_client:
        yield test_client, settings_file
    main.state.executor.shutdown(wait=False)
    main.state = previous_state
    main.settings = previous_settings


def test_lecture_des_reglages_sans_secret(configured) -> None:
    client, _ = configured
    response = client.get("/api/settings")
    assert response.status_code == 200
    body = response.json()
    assert body["precedence"] == ["env", "settings.json", "defaults"]
    assert body["values"]["maxFileMb"] == 40
    assert body["values"]["playbackMode"] == "both"
    assert body["values"]["onboardingCompleted"] is False
    assert body["values"]["reduceFlashes"] is False
    assert body["secrets"]["deezerArl"] == {"configured": True, "source": "env"}
    assert body["secrets"]["groqApiKey"] == {"configured": True, "source": "env"}
    # Aucune valeur de secret ne doit apparaître, même sous forme de clé.
    assert "cookie-arl-tres-secret" not in response.text
    assert "cle-groq-tres-secrete" not in response.text
    assert "deezer_arl" not in response.text


@pytest.fixture()
def sans_arl(configured, monkeypatch):
    """Application sans cookie en environnement : l'interface peut le définir."""
    client, settings_file = configured
    monkeypatch.delenv("DEEZER_ARL", raising=False)
    main.settings = replace(main.settings, deezer_arl="", deezer_arl_source="")
    main.state.settings = main.settings
    return client, settings_file


def test_arl_saisi_dans_l_interface_est_enregistre(sans_arl) -> None:
    client, settings_file = sans_arl
    response = client.put("/api/settings/deezer-arl", json={"arl": "  cookie-arl-saisi  "})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["secrets"]["deezerArl"] == {"configured": True, "source": "file"}
    # La valeur saisie n'est jamais renvoyée par l'API.
    assert "cookie-arl-saisi" not in response.text
    assert main.settings.deezer_arl == "cookie-arl-saisi"

    secrets_file = settings_file.parent / "secrets.json"
    assert json.loads(secrets_file.read_text(encoding="utf-8")) == {"deezerArl": "cookie-arl-saisi"}
    if sys.platform != "win32":
        # Le cookie n'est lisible que par son propriétaire.
        assert (secrets_file.stat().st_mode & 0o077) == 0


def test_arl_vide_efface_le_cookie(sans_arl) -> None:
    client, settings_file = sans_arl
    assert client.put("/api/settings/deezer-arl", json={"arl": "cookie"}).status_code == 200
    secrets_file = settings_file.parent / "secrets.json"
    assert secrets_file.is_file()

    response = client.put("/api/settings/deezer-arl", json={"arl": "   "})
    assert response.status_code == 200, response.text
    assert response.json()["secrets"]["deezerArl"] == {"configured": False, "source": None}
    assert not secrets_file.exists()
    assert main.settings.deezer_arl == ""


@pytest.mark.parametrize(
    "payload",
    [
        {"arl": 3},
        {},
        ["arl"],
        {"arl": "cookie avec des espaces"},
        {"arl": "a" * 600},
    ],
)
def test_arl_refuse_une_saisie_invalide(sans_arl, payload) -> None:
    client, _ = sans_arl
    response = client.put("/api/settings/deezer-arl", json=payload)
    assert response.status_code == 400, response.text


def test_arl_refuse_la_saisie_quand_l_environnement_prime(configured) -> None:
    """La variable d'environnement gagne : l'interface ne peut pas la masquer."""
    client, _ = configured
    response = client.put("/api/settings/deezer-arl", json={"arl": "autre-cookie"})
    assert response.status_code == 409, response.text
    assert "DEEZER_ARL" in response.text
    assert main.settings.deezer_arl == "cookie-arl-tres-secret"


@pytest.fixture()
def sans_groq(configured, monkeypatch):
    """Application sans clé Groq en environnement : l'interface peut la définir."""
    client, settings_file = configured
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    main.settings = replace(main.settings, groq_api_key="", groq_api_key_source="")
    main.state.settings = main.settings
    return client, settings_file


def test_cle_groq_saisie_est_enregistree(sans_groq) -> None:
    client, settings_file = sans_groq
    response = client.put("/api/settings/groq-key", json={"key": "  gsk_test_123  "})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["secrets"]["groqApiKey"] == {"configured": True, "source": "file"}
    assert "gsk_test_123" not in response.text
    secrets_file = settings_file.parent / "secrets.json"
    stored = json.loads(secrets_file.read_text(encoding="utf-8"))
    assert stored["groqApiKey"] == "gsk_test_123"


def test_cle_groq_vide_efface(sans_groq) -> None:
    client, settings_file = sans_groq
    assert client.put("/api/settings/groq-key", json={"key": "gsk_test"}).status_code == 200
    response = client.put("/api/settings/groq-key", json={"key": "   "})
    assert response.status_code == 200, response.text
    assert response.json()["secrets"]["groqApiKey"] == {"configured": False, "source": None}
    assert not (settings_file.parent / "secrets.json").exists()


@pytest.mark.parametrize(
    "payload",
    [{"key": 3}, {}, ["key"], {"key": "deux mots"}, {"key": "k" * 300}],
)
def test_cle_groq_refuse_une_saisie_invalide(sans_groq, payload) -> None:
    client, _ = sans_groq
    response = client.put("/api/settings/groq-key", json=payload)
    assert response.status_code == 400, response.text


def test_cle_groq_refuse_quand_l_environnement_prime(configured) -> None:
    client, _ = configured
    response = client.put("/api/settings/groq-key", json={"key": "gsk_autre"})
    assert response.status_code == 409, response.text
    assert "GROQ_API_KEY" in response.text


def test_patch_persiste_et_applique(configured) -> None:
    client, settings_file = configured
    response = client.patch("/api/settings", json={"maxFileMb": 12, "language": "en"})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["values"]["maxFileMb"] == 12
    assert body["values"]["language"] == "en"
    assert body["restartRequired"] == []

    stored = json.loads(settings_file.read_text(encoding="utf-8"))
    assert stored["version"] == 1
    assert stored["maxFileMb"] == 12
    # Les limites modifiées servent tout de suite au serveur.
    assert main.settings.max_file_mb == 12


def test_patch_repertoire_demande_un_redemarrage(configured, tmp_path: Path) -> None:
    client, _ = configured
    nouveau = tmp_path / "ailleurs"
    response = client.patch("/api/settings", json={"dataDir": str(nouveau)})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["values"]["dataDir"] == str(nouveau.resolve())
    assert body["restartRequired"] == ["dataDir"]


def test_patch_enregistre_l_assistant(configured, tmp_path: Path) -> None:
    client, settings_file = configured
    musique = tmp_path / "musique"
    musique.mkdir()
    response = client.patch(
        "/api/settings",
        json={
            "musicDir": str(musique),
            "playbackMode": "local",
            "onboardingCompleted": True,
            "reduceFlashes": True,
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["values"]["musicDir"] == str(musique)
    assert body["values"]["playbackMode"] == "local"
    assert body["values"]["onboardingCompleted"] is True
    assert body["values"]["reduceFlashes"] is True
    assert body["restartRequired"] == []

    stored = json.loads(settings_file.read_text(encoding="utf-8"))
    assert stored["musicDir"] == str(musique)
    assert stored["playbackMode"] == "local"
    assert stored["onboardingCompleted"] is True
    assert stored["reduceFlashes"] is True
    assert main.settings.onboarding_completed is True


def test_patch_accepte_un_dossier_musique_vide(configured) -> None:
    client, _ = configured
    response = client.patch("/api/settings", json={"musicDir": ""})
    assert response.status_code == 200, response.text
    assert response.json()["values"]["musicDir"] == ""


def test_bibliotheque_status_et_liste(configured, tmp_path: Path) -> None:
    client, _ = configured
    musique = tmp_path / "musique"
    musique.mkdir()
    (musique / "Artiste - Titre.mp3").write_bytes(b"")
    (musique / "Autre - Chanson.wav").write_bytes(b"")
    main.state.settings = replace(main.state.settings, music_dir=str(musique))

    status = client.get("/api/library/status")
    assert status.status_code == 200, status.text
    assert status.json()["ok"] is True
    assert status.json()["count"] == 2

    liste = client.get("/api/library", params={"q": "titre"})
    assert liste.status_code == 200, liste.text
    body = liste.json()
    assert body["count"] == 1
    assert body["items"][0]["title"] == "Titre"


def test_bibliotheque_corrige_les_metadonnees(configured, tmp_path: Path) -> None:
    """La correction est persistée, relue par le scan et prioritaire sur les tags."""
    client, _ = configured
    musique = tmp_path / "musique"
    musique.mkdir()
    (musique / "Artiste - Titre.mp3").write_bytes(b"")
    main.state.settings = replace(main.state.settings, music_dir=str(musique))

    response = client.patch(
        "/api/library/metadata",
        json={"path": "Artiste - Titre.mp3", "title": "Titre corrigé", "artist": "Vraie artiste"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["title"] == "Titre corrigé"

    liste = client.get("/api/library", params={"q": "vraie artiste"})
    assert liste.status_code == 200, liste.text
    assert [item["title"] for item in liste.json()["items"]] == ["Titre corrigé"]

    # Le fichier audio n'a pas été réécrit : seul le journal de corrections existe.
    assert (musique / "Artiste - Titre.mp3").read_bytes() == b""
    assert (tmp_path / "data" / "library-overrides.json").is_file()


def test_bibliotheque_refuse_une_correction_sans_titre(configured, tmp_path: Path) -> None:
    client, _ = configured
    musique = tmp_path / "musique"
    musique.mkdir()
    (musique / "Artiste - Titre.mp3").write_bytes(b"")
    main.state.settings = replace(main.state.settings, music_dir=str(musique))

    response = client.patch(
        "/api/library/metadata",
        json={"path": "Artiste - Titre.mp3", "title": "   "},
    )
    assert response.status_code == 400, response.text
    assert "titre" in response.text


def test_bibliotheque_refuse_une_correction_hors_dossier(configured, tmp_path: Path) -> None:
    client, _ = configured
    musique = tmp_path / "musique"
    musique.mkdir()
    main.state.settings = replace(main.state.settings, music_dir=str(musique))

    response = client.patch(
        "/api/library/metadata",
        json={"path": "../secret.mp3", "title": "Titre"},
    )
    assert response.status_code == 404, response.text


def test_bibliotheque_sans_dossier_renvoie_un_message_metier(configured) -> None:
    client, _ = configured
    main.state.settings = replace(main.state.settings, music_dir="")
    response = client.get("/api/library")
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["items"] == []
    assert payload["count"] == 0
    assert payload["configured"] is False
    assert payload["message"] == "Aucun dossier de musique configuré."


def test_progression_du_scan_exposee(configured) -> None:
    client, _ = configured
    response = client.get("/api/library/progress")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["running"] is False
    assert set(body) == {"running", "scanned", "total", "root"}


def test_diagnostic_contient_la_bibliotheque(configured) -> None:
    client, _ = configured
    response = client.get("/api/health")
    assert response.status_code == 200
    library = response.json()["library"]
    # Aucun chemin personnel ne doit sortir du diagnostic.
    assert set(library) == {"configured", "ok"}
    ids = [check["id"] for check in response.json()["checks"]]
    assert "music-dir" in ids


def test_diagnostic_ne_divulgue_pas_le_dossier_musique_externe(configured) -> None:
    client, _ = configured
    main.state.settings = replace(main.state.settings, music_dir="/media/alice/private-music")
    response = client.get("/api/health")
    assert response.status_code == 200
    assert "private-music" not in response.text
    check = next(item for item in response.json()["checks"] if item["id"] == "music-dir")
    assert check["detail"] == "dossier configuré"


def test_demo_absente_puis_servie(configured, tmp_path: Path, monkeypatch) -> None:
    client, _ = configured
    monkeypatch.delenv("NIGHTLIGHT_DEMO", raising=False)
    monkeypatch.setattr(main, "DEMO_DIR", tmp_path / "demo")
    absent = client.get("/api/demo")
    assert absent.status_code == 404, absent.text
    assert client.get("/api/health").json()["demo"] == {"available": False}

    (tmp_path / "demo").mkdir()
    (tmp_path / "demo" / "morceau.mp3").write_bytes(b"audio-demo")
    servi = client.get("/api/demo")
    assert servi.status_code == 200, servi.text
    assert servi.content == b"audio-demo"
    assert client.get("/api/health").json()["demo"] == {"available": True}


def test_patch_refuse_session_dir_sans_le_nom_attendu(configured, tmp_path: Path) -> None:
    client, _ = configured
    response = client.patch("/api/settings", json={"sessionDir": str(tmp_path / "ailleurs")})
    assert response.status_code == 400, response.text
    assert "night-light-sessions" in response.text


def test_patch_signale_les_reglages_qui_exigent_un_redemarrage(configured) -> None:
    client, _ = configured
    for key, value in (
        ("logLevel", "debug"),
        ("openBrowser", False),
        ("audioBackend", "manual"),
    ):
        response = client.patch("/api/settings", json={key: value})
        assert response.status_code == 200, response.text
        assert response.json()["restartRequired"] == [key]


@pytest.mark.parametrize(
    "payload",
    [
        {"inconnu": 1},
        {"maxFileMb": 0},
        {"maxFileMb": "beaucoup"},
        {"audioBackend": "magique"},
        {"openBrowser": "peut-être"},
        {"dataDir": "   "},
        {"playbackMode": "magique"},
        {"reduceFlashes": "peut-être"},
        {"musicDir": "/dossier/qui/n/existe/pas"},
    ],
)
def test_patch_refuse_les_valeurs_invalides(configured, payload) -> None:
    client, _ = configured
    response = client.patch("/api/settings", json=payload)
    assert response.status_code == 400, response.text


def test_patch_refuse_un_corps_non_objet(configured) -> None:
    client, _ = configured
    response = client.patch("/api/settings", json=["maxFileMb", 4])
    assert response.status_code == 400, response.text


def test_diagnostic_renvoie_un_rapport_texte_sans_secret(configured) -> None:
    client, _ = configured
    response = client.get("/api/diagnostic")
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/plain")
    body = response.text
    assert "Night Light" in body
    assert "Version : 2.2.0" in body
    assert "Vérifications :" in body
    assert "Médias :" in body
    assert "Capture :" in body
    # Aucun secret ne doit fuiter dans le diagnostic.
    assert "cookie-arl-tres-secret" not in body
    assert "cle-groq-tres-secrete" not in body
    assert "deezer_arl" not in body


def test_diagnostic_copie_ne_contient_ni_utilisateur_ni_secret(configured, monkeypatch) -> None:
    import getpass
    import os

    client, _ = configured
    monkeypatch.setenv("NIGHTLIGHT_CANARY_TOKEN", "jeton-canari-interdit")
    response = client.get("/api/diagnostic")
    assert response.status_code == 200, response.text
    body = response.text
    # Le rapport copiable ne doit jamais contenir le nom de compte complet.
    user = getpass.getuser()
    if user and len(user) > 2:
        assert user not in body
    # Ni le dossier personnel, ni un secret injecté, ni le contenu des réglages.
    home = str(Path.home())
    if len(home) > 1:
        assert home not in body
    assert "jeton-canari-interdit" not in body
    assert "cookie-arl-tres-secret" not in body
    assert os.environ.get("GROQ_API_KEY", "cle-groq-tres-secrete") not in body


def test_diagnostic_reflete_letat_degrade(configured, monkeypatch) -> None:
    client, _ = configured
    # Forcer l'absence de ffmpeg et ffprobe pour un état dégradé déterministe.
    monkeypatch.setattr("shutil.which", lambda name: None)
    response = client.get("/api/diagnostic")
    assert response.status_code == 200
    assert "État : dégradé" in response.text
    assert "ffmpeg : ECHEC" in response.text
    assert "Installe ffmpeg" in response.text


def test_lecture_bibliotheque_met_en_file_et_historique(
    configured, tmp_path: Path, monkeypatch
) -> None:
    client, _ = configured
    musique = tmp_path / "musique"
    musique.mkdir()
    (musique / "Artiste - Titre.wav").write_bytes(b"")
    main.state.settings = replace(main.state.settings, music_dir=str(musique))

    class FakeExecutor:
        def __init__(self) -> None:
            self.calls: list[tuple] = []

        def submit(self, function, *args, **kwargs):
            self.calls.append((function, args, kwargs))
            return None

        def shutdown(self, **kwargs) -> None:
            return None

    executor = FakeExecutor()
    monkeypatch.setattr(main.state, "executor", executor)

    response = client.post("/api/library/play", json={"path": "Artiste - Titre.wav"})
    assert response.status_code == 202, response.text
    body = response.json()
    assert body["status"] == "queued"
    assert body["title"] == "Titre"
    assert body["artist"] == "Artiste"
    assert len(executor.calls) == 1

    history = client.get("/api/history").json()["items"]
    assert history[0]["title"] == "Titre"
    assert history[0]["path"] == "Artiste - Titre.wav"

    assert client.delete("/api/history").json() == {"ok": True}
    assert client.get("/api/history").json()["items"] == []


def test_lecture_bibliotheque_utilise_les_metadonnees_corrigees(
    configured, tmp_path: Path, monkeypatch
) -> None:
    """Le show et l'historique portent le titre corrigé, pas le tag d'origine."""
    client, _ = configured
    musique = tmp_path / "musique"
    musique.mkdir()
    (musique / "Artiste - Titre.wav").write_bytes(b"")
    main.state.settings = replace(main.state.settings, music_dir=str(musique))
    client.patch(
        "/api/library/metadata",
        json={"path": "Artiste - Titre.wav", "title": "Titre corrigé", "artist": "Vraie artiste"},
    )

    class FakeExecutor:
        def submit(self, function, *args, **kwargs):
            return None

        def shutdown(self, **kwargs) -> None:
            return None

    monkeypatch.setattr(main.state, "executor", FakeExecutor())

    response = client.post("/api/library/play", json={"path": "Artiste - Titre.wav"})
    assert response.status_code == 202, response.text
    assert response.json()["title"] == "Titre corrigé"
    assert response.json()["artist"] == "Vraie artiste"
    history = client.get("/api/history").json()["items"]
    assert history[0]["title"] == "Titre corrigé"


def test_lecture_bibliotheque_refuse_une_sortie_de_dossier(configured, tmp_path: Path) -> None:
    client, _ = configured
    musique = tmp_path / "musique"
    musique.mkdir()
    main.state.settings = replace(main.state.settings, music_dir=str(musique))
    response = client.post("/api/library/play", json={"path": "../secret.mp3"})
    assert response.status_code == 404, response.text


def test_lecture_bibliotheque_libere_le_job_si_la_soumission_echoue(
    configured, tmp_path: Path, monkeypatch
) -> None:
    client, _ = configured
    musique = tmp_path / "musique"
    musique.mkdir()
    (musique / "Artiste - Titre.wav").write_bytes(b"")
    main.state.settings = replace(main.state.settings, music_dir=str(musique))

    class FailingExecutor:
        def submit(self, function, *args, **kwargs):
            raise RuntimeError("exécuteur indisponible")

        def shutdown(self, **kwargs) -> None:
            return None

    monkeypatch.setattr(main.state, "executor", FailingExecutor())
    with pytest.raises(RuntimeError):
        client.post("/api/library/play", json={"path": "Artiste - Titre.wav"})
    assert main.state.store.count_active() == 0


def test_inventaire_et_purge_du_cache(configured, tmp_path: Path) -> None:
    client, _ = configured
    cache_dir = Path(main.state.settings.cache_dir)
    entry = cache_dir / "cle-audio"
    entry.mkdir(parents=True)
    (entry / "metadata.json").write_text("{}", encoding="utf-8")
    (entry / "audio.mp3").write_bytes(b"x" * 128)

    report = client.get("/api/cache").json()
    audio = next(item for item in report["categories"] if item["id"] == "audio")
    assert audio["entries"] == 1
    assert audio["bytes"] >= 128

    refuse = client.post("/api/cache/purge", json={"target": "audio"})
    assert refuse.status_code == 400, refuse.text

    purge = client.post("/api/cache/purge", json={"target": "audio", "confirm": True})
    assert purge.status_code == 200, purge.text
    assert not entry.exists()
    assert purge.json()["totalBytes"] < report["totalBytes"]


def test_cache_ignore_un_changement_de_dossier_non_applique(configured, tmp_path: Path) -> None:
    client, _ = configured
    original = main.state.cache_dir
    ancienne = original / "cle-ancienne"
    ancienne.mkdir(parents=True)
    (ancienne / "metadata.json").write_text("{}", encoding="utf-8")
    nouveau = tmp_path / "nouveau-cache"
    nouvelle = nouveau / "cle-nouvelle"
    nouvelle.mkdir(parents=True)
    (nouvelle / "metadata.json").write_text("{}", encoding="utf-8")
    main.state.settings = replace(main.state.settings, cache_dir=str(nouveau))

    report = client.get("/api/cache").json()
    audio = next(item for item in report["categories"] if item["id"] == "audio")
    assert audio["entries"] == 1
    assert ancienne.exists()
    assert nouvelle.exists()
