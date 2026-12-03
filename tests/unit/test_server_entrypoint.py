"""Démarrage réel de `python -m server` : health, accueil, verrou, arrêt propre."""

from __future__ import annotations

import json
import os
import queue
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import pytest

ROOT = Path(__file__).resolve().parents[2]


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def server_env(tmp_path: Path, port: int) -> dict[str, str]:
    dist = tmp_path / "dist"
    dist.mkdir(parents=True, exist_ok=True)
    (dist / "index.html").write_text(
        "<!doctype html><title>Night Light</title><p>accueil</p>", encoding="utf-8"
    )
    (dist / "remote.html").write_text(
        "<!doctype html><title>Night Light</title><p>télécommande</p>", encoding="utf-8"
    )
    return {
        **os.environ,
        "NIGHTLIGHT_DIST": str(dist),
        "HOST": "127.0.0.1",
        "PORT": str(port),
        "SESSION_DIR": str(tmp_path / "night-light-sessions"),
        "CACHE_DIR": str(tmp_path / "cache"),
        "DATA_DIR": str(tmp_path / "data"),
        "CONFIG_FILE": str(tmp_path / "config" / "settings.json"),
        "NIGHTLIGHT_LOCK_FILE": str(tmp_path / "instance.lock"),
        "PYTHONUNBUFFERED": "1",
    }


def spawn_server(tmp_path: Path, port: int) -> subprocess.Popen[str]:
    flags = 0
    if os.name == "nt":
        flags = subprocess.CREATE_NEW_PROCESS_GROUP  # type: ignore[attr-defined]
    return subprocess.Popen(
        [sys.executable, "-m", "server", "--no-open"],
        cwd=ROOT,
        env=server_env(tmp_path, port),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        creationflags=flags,
    )


def wait_for_health(port: int, timeout: float = 120.0) -> dict:
    url = f"http://127.0.0.1:{port}/api/health"
    deadline = time.monotonic() + timeout
    last_error: Exception | None = None
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=5) as response:
                return json.loads(response.read().decode("utf-8"))
        except (urllib.error.URLError, ConnectionError, TimeoutError) as error:
            last_error = error
            time.sleep(0.3)
    raise AssertionError(f"health injoignable : {last_error}")


def stop_server(process: subprocess.Popen[str]) -> int:
    if process.poll() is not None:
        return int(process.returncode)
    if os.name == "nt":
        process.send_signal(signal.CTRL_BREAK_EVENT)  # type: ignore[attr-defined]
    else:
        process.terminate()
    try:
        return int(process.wait(timeout=60))
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=10)
        raise AssertionError("le serveur ne s'est pas arrêté proprement") from None


def wait_for_output(stream, prefix: str, timeout: float = 120.0) -> str:
    """Lit la sortie du serveur jusqu'à la ligne qui annonce l'URL."""
    lines: queue.Queue[str | None] = queue.Queue()

    def pump() -> None:
        for line in stream:
            lines.put(line)
            if prefix in line:
                return
        lines.put(None)

    threading.Thread(target=pump, daemon=True).start()
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            line = lines.get(timeout=1)
        except queue.Empty:
            continue
        if line is None:
            raise AssertionError(f"sortie terminée avant « {prefix} »")
        if prefix in line:
            return line
    raise AssertionError(f"ligne « {prefix} » absente de la sortie")


def test_dist_absent_message_clair(tmp_path: Path, monkeypatch) -> None:
    from server import __main__ as entry

    monkeypatch.setenv("NIGHTLIGHT_DIST", str(tmp_path / "dist-absent"))
    monkeypatch.setenv("NIGHTLIGHT_LOCK_FILE", str(tmp_path / "verrou.lock"))
    assert entry.main(["--no-open"]) == 2


@pytest.mark.integration
def test_port_zero_affiche_le_port_reel(tmp_path: Path) -> None:
    process = spawn_server(tmp_path, 0)
    try:
        line = wait_for_output(process.stdout, "écoute sur")
        url = line.split("écoute sur", 1)[1].strip().rstrip("/")
        port = int(url.rsplit(":", 1)[1])
        assert port > 0
        assert wait_for_health(port)["ok"] is True
    finally:
        stop_server(process)
        process.stdout.close()


@pytest.mark.integration
def test_demarrage_health_accueil_arret(tmp_path: Path) -> None:
    port = free_port()
    process = spawn_server(tmp_path, port)
    try:
        health = wait_for_health(port)
        assert health["ok"] is True, health
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=10) as response:
            page = response.read().decode("utf-8")
        assert response.status == 200
        assert "Night Light" in page

        # La télécommande a sa propre URL propre, comme le dashboard et le DMX.
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/remote", timeout=10) as response:
            remote_page = response.read().decode("utf-8")
        assert response.status == 200
        assert "télécommande" in remote_page

        # Un second lancement doit s'arrêter sur un message clair, pas sur un
        # port occupé ni une trace d'exception.
        second = subprocess.run(
            [sys.executable, "-m", "server", "--no-open"],
            cwd=ROOT,
            env=server_env(tmp_path, port),
            capture_output=True,
            text=True,
            timeout=120,
        )
        assert second.returncode == 3, second.stdout + second.stderr
        assert "tourne déjà" in second.stderr
    finally:
        code = stop_server(process)
        process.stdout.close()

    # Le signal est absorbé après l'arrêt : le processus sort en 0, sans
    # laisser de verrou ni de session.
    assert code == 0
    assert not (tmp_path / "instance.lock").exists()
    sessions = tmp_path / "night-light-sessions"
    assert sessions.is_dir()
    assert list(sessions.iterdir()) == []
