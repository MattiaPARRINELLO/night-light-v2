"""API : envoi, analyse, lecture, session."""

from __future__ import annotations

import sys
import time
from dataclasses import replace
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from server import config, main
from server.config import load_settings
from server.system.media.manual import ManualMediaProvider
from tests.support.make_fixture import write_synthetic_track


@pytest.fixture()
def client(tmp_path: Path):
    previous_state = main.state
    previous_settings = main.settings
    main.settings = replace(
        previous_settings,
        session_dir=str(tmp_path / "night-light-sessions"),
        cache_dir=str(tmp_path / "night-light-cache"),
    )
    main.state = main.AppState(main.settings)
    with TestClient(main.app) as test_client:
        yield test_client
    main.state.executor.shutdown(wait=False)
    main.state = previous_state
    main.settings = previous_settings


def wait_for_job(client: TestClient, job_id: str, timeout: float = 60.0) -> dict:
    deadline = time.time() + timeout
    last: dict = {}
    while time.time() < deadline:
        last = client.get(f"/api/jobs/{job_id}").json()
        if last["status"] in {"done", "error"}:
            return last
        time.sleep(0.15)
    return last


def test_health(client: TestClient) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["limits"]["maxFileBytes"] > 0
    assert body["limits"]["maxDurationSec"] > 0
    assert "mp3" in body["formats"]
    assert body["tools"]["ffmpeg"] is True


def test_health_forme_stable(client: TestClient) -> None:
    body = client.get("/api/health").json()
    assert isinstance(body["ok"], bool)
    assert body["version"]
    assert body["platform"]["system"]
    assert body["workers"] >= 1
    identifiants = {check["id"] for check in body["checks"]}
    assert {
        "version",
        "platform",
        "ffmpeg",
        "ffprobe",
        "session-dir",
        "cache-dir",
        "disk-space",
        "media-backend",
        "capture-backend",
        "analysis-workers",
    } <= identifiants
    for check in body["checks"]:
        assert isinstance(check["ok"], bool)
        assert isinstance(check["detail"], str)
        assert set(check) <= {"id", "ok", "detail", "remediation"}


def test_health_expose_les_fournisseurs(client: TestClient) -> None:
    body = client.get("/api/health").json()
    assert set(body["backends"]) == {"media", "capture"}
    for backend in body["backends"].values():
        assert isinstance(backend["name"], str) and backend["name"]
        assert isinstance(backend["available"], bool)
        assert isinstance(backend["detail"], str) and backend["detail"]
    assert isinstance(body["backends"]["capture"]["error"], str)


def test_playback_position_sans_lecteur_declenche_le_repli(client: TestClient, monkeypatch) -> None:
    """Un backend média absent répond proprement, sans crash, et refuse le calage."""
    provider = ManualMediaProvider(reason="Aucun lecteur de test")
    monkeypatch.setattr(main.state, "media", provider)

    response = client.get(
        "/api/playback-position",
        params={"title": "Get Lucky", "artist": "Daft Punk", "duration_sec": 240},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["available"] is False
    assert body["source"] == "none"
    assert "Aucun lecteur de test" in body["error"]
    assert body["match"]["accepted"] is False
    assert body["match"]["reasons"] == ["no_player"]


def test_health_n_expose_pas_le_home(client: TestClient) -> None:
    body = client.get("/api/health").json()
    home = str(Path.home())
    assert home not in str(body)


def test_health_ffmpeg_absent(client: TestClient, monkeypatch) -> None:
    monkeypatch.setattr(
        main.shutil,
        "which",
        lambda name: None if name in {"ffmpeg", "ffprobe"} else f"/usr/bin/{name}",
    )
    body = client.get("/api/health").json()
    assert body["ok"] is False
    check = next(item for item in body["checks"] if item["id"] == "ffmpeg")
    assert check["ok"] is False
    assert "Installe ffmpeg" in check["remediation"]
    assert body["tools"]["ffmpeg"] is False


def test_health_ffmpeg_present(client: TestClient, monkeypatch) -> None:
    monkeypatch.setattr(main.shutil, "which", lambda name: f"/usr/bin/{name}")
    body = client.get("/api/health").json()
    check = next(item for item in body["checks"] if item["id"] == "ffmpeg")
    assert check["ok"] is True
    assert check["detail"] == str(Path("/usr/bin/ffmpeg"))
    assert body["tools"]["ffmpeg"] is True


def test_cycle_complet(client: TestClient, tmp_path: Path) -> None:
    track = tmp_path / "morceau.wav"
    write_synthetic_track(track, duration=10.0)

    response = client.post(
        "/api/analyze",
        files={"file": ("morceau.wav", track.read_bytes(), "audio/wav")},
    )
    assert response.status_code == 202, response.text
    job_id = response.json()["jobId"]

    job = wait_for_job(client, job_id)
    assert job["status"] == "done", job.get("error")
    analysis = job["result"]["analysis"]
    assert analysis["schema"] == 2
    assert analysis["duration"] > 9.0
    assert analysis["tempo"] > 60
    assert analysis["meter"] in (3, 4)
    assert analysis["beatCount"] > 5
    assert len(analysis["energy"]) > 20
    assert len(analysis["sections"]) >= 1
    assert analysis["ending"]["kind"] in ("abrupt", "decay")
    assert analysis["ending"]["musicEnd"] <= analysis["duration"] + 0.01
    # Extensions additives du schéma 2 : courbes présentes et alignées.
    for key in ("bass", "mid", "midLow", "midHigh", "high"):
        assert key in analysis, f"courbe {key} absente du schéma"
        assert len(analysis[key]) == len(analysis["energy"])

    # Le morceau reste lisible tant que la session vit.
    track_response = client.get(f"/api/track/{job_id}")
    assert track_response.status_code == 200
    assert track_response.headers["content-type"].startswith("audio/")

    # Suppression de la session : plus d'accès au morceau.
    assert client.delete(f"/api/session/{job_id}").status_code == 200
    assert client.get(f"/api/track/{job_id}").status_code == 404
    assert client.get(f"/api/jobs/{job_id}").status_code == 404


def test_job_inconnu(client: TestClient) -> None:
    assert client.get("/api/jobs/inexistant").status_code == 404


def test_format_refuse(client: TestClient) -> None:
    payload = b"PK\x03\x04" + b"\x00" * 200
    response = client.post(
        "/api/analyze",
        files={"file": ("chanson.wav", payload, "audio/wav")},  # extension mensongère
    )
    assert response.status_code == 415
    assert "Format non pris en charge" in response.json()["detail"]


def test_fichier_vide(client: TestClient) -> None:
    response = client.post("/api/analyze", files={"file": ("vide.wav", b"", "audio/wav")})
    assert response.status_code == 400


def test_fichier_trop_volumineux(client: TestClient) -> None:
    previous = main.settings
    main.settings = replace(previous, max_file_bytes=2048)
    main.state.settings = main.settings
    try:
        response = client.post(
            "/api/analyze",
            files={"file": ("gros.wav", b"\x00" * 8192, "audio/wav")},
        )
    finally:
        main.settings = previous
        main.state.settings = previous
    assert response.status_code == 413
    assert "trop volumineux" in response.json()["detail"]


def test_piste_trop_courte(client: TestClient, tmp_path: Path) -> None:
    tiny = tmp_path / "tropcourt.wav"
    sf.write(tiny, [0.0] * 2000, 22050, subtype="PCM_16")
    response = client.post(
        "/api/analyze", files={"file": ("tropcourt.wav", tiny.read_bytes(), "audio/wav")}
    )
    job_id = response.json()["jobId"]
    job = wait_for_job(client, job_id)
    assert job["status"] == "error"
    assert job["error"]["code"] == "too_short"


def test_morceau_trop_long(client: TestClient, tmp_path: Path) -> None:
    previous = main.settings
    main.settings = replace(previous, max_duration_sec=2.0)
    main.state.settings = main.settings
    try:
        track = tmp_path / "long.wav"
        write_synthetic_track(track, duration=8.0)
        response = client.post(
            "/api/analyze", files={"file": ("long.wav", track.read_bytes(), "audio/wav")}
        )
        job_id = response.json()["jobId"]
        job = wait_for_job(client, job_id)
    finally:
        main.settings = previous
        main.state.settings = previous
    assert job["status"] == "error"
    assert job["error"]["code"] == "too_long"


def test_repertoire_session_dangereux_refuse(tmp_path: Path) -> None:
    """Un répertoire de sessions au nom inattendu est refusé : c'est la garde
    qui empêche une purge d'effacer autre chose qu'un espace jetable."""
    from server.store import SessionStore

    with pytest.raises(ValueError):
        SessionStore(tmp_path, 60)


def test_session_dir_vide_retombe_sur_le_defaut(monkeypatch) -> None:
    defaut = str(config.default_session_dir().resolve())

    monkeypatch.setenv("SESSION_DIR", "")
    assert load_settings().session_dir == defaut
    monkeypatch.setenv("SESSION_DIR", "   ")
    assert load_settings().session_dir == defaut
    # Le répertoire personnel lui-même ne peut pas servir d'espace de sessions.
    monkeypatch.setenv("SESSION_DIR", str(Path.home()))
    assert load_settings().session_dir == defaut
    monkeypatch.setenv("SESSION_DIR", "/")
    assert load_settings().session_dir == defaut
    # Un dossier qui ne porte pas le nom attendu ne doit pas être accepté :
    # la purge des sessions s'appuie sur ce nom.
    monkeypatch.setenv("SESSION_DIR", str(Path.home() / "Documents"))
    assert load_settings().session_dir == defaut


def test_session_dir_valide_est_conserve(monkeypatch, tmp_path: Path) -> None:

    target = tmp_path / "night-light-sessions"
    monkeypatch.setenv("SESSION_DIR", str(target))
    assert load_settings().session_dir == str(target)


def test_cache_dir_par_defaut_survit_au_redemarrage(monkeypatch, tmp_path: Path) -> None:
    """Le cache persistant ne doit pas vivre sous /tmp : tmpfs vidé au reboot."""
    monkeypatch.delenv("CACHE_DIR", raising=False)
    monkeypatch.delenv("DATA_DIR", raising=False)
    # Ancien emplacement vide : aucun cache à reprendre, le défaut OS s'applique.
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "ancien"))
    cache_os = Path.home() / "night-light-cache-os"
    monkeypatch.setattr(config.platformdirs, "user_cache_dir", lambda _app: str(cache_os))
    cache_dir = Path(load_settings().cache_dir)
    assert cache_dir.is_absolute()
    assert not cache_dir.is_relative_to(Path("/tmp"))
    assert cache_dir == cache_os.resolve()


def test_cache_dir_override_respecte(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("CACHE_DIR", str(tmp_path / "custom-cache"))
    assert Path(load_settings().cache_dir) == tmp_path / "custom-cache"
