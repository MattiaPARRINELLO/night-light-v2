"""File d'attente serveur du lecteur : mutations, persistance, API et préparation."""

from __future__ import annotations

import json
import time
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from server.analysis_cache import AnalysisCache
from server.config import load_settings
from server.library import analysis_key_for
from server.player.api import attach_player_api
from server.player.manager import PlayerQueueManager
from server.player.models import new_entry_id

TOKEN = "jeton-file-de-test"


def build_manager(
    tmp_path: Path,
    *,
    deezer_arl: str = "",
    music_dir: str = "",
) -> tuple[PlayerQueueManager, Any, Any]:
    settings = replace(
        load_settings(),
        data_dir=str(tmp_path / "data"),
        cache_dir=str(tmp_path / "cache"),
        session_dir=str(tmp_path / "night-light-sessions"),
        music_dir=music_dir,
        deezer_arl=deezer_arl,
        groq_api_key="",
        remote_token="",
    )
    analysis_cache = AnalysisCache(
        Path(settings.cache_dir) / "analysis",
        version="test-player-queue",
    )
    state = SimpleNamespace(analysis_cache=analysis_cache, resolve_pending=False, active_analyses=0)
    return PlayerQueueManager(settings, state), settings, state


def make_app(manager: PlayerQueueManager, token: str | None = TOKEN) -> FastAPI:
    app = FastAPI()
    attach_player_api(app, manager, token)
    return app


def bearer(token: str = TOKEN) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def add_library(client: TestClient, path: str = "a.mp3", title: str = "A") -> dict[str, Any]:
    response = client.post(
        "/api/player/queue/entries",
        json={
            "source": "library",
            "path": path,
            "title": title,
            "artist": "Artiste",
            "album": "Album",
            "durationSec": 120,
        },
    )
    assert response.status_code == 200
    return response.json()


def wait_for_preparation(manager: PlayerQueueManager, entry_id: str) -> dict[str, Any]:
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        state = manager.snapshot()
        entries = list(state["queue"])
        if state["current"] is not None:
            entries.append(state["current"])
        for entry in entries:
            if entry["id"] == entry_id and entry["preparation"] in {"ready", "error"}:
                return entry
        time.sleep(0.05)
    raise AssertionError("La préparation n'a pas abouti dans le délai.")


def test_identifiant_neuf_et_identite() -> None:
    entry_id = new_entry_id()
    assert entry_id.startswith("q_")
    assert len(entry_id) == 14
    assert all(character in "0123456789abcdef" for character in entry_id[2:])


def test_ajout_et_doublon(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    first = manager.add_entry(
        source="library",
        path="Daft Punk/Discovery/01.mp3",
        title="One More Time",
        artist="Daft Punk",
        album="Discovery",
        duration_sec=320,
    )
    assert len(first["queue"]) == 1
    entry = first["queue"][0]
    assert entry["id"].startswith("q_") and len(entry["id"]) == 14
    assert entry["preparation"] == "pending"
    assert entry["preparationError"] == ""
    assert entry["addedAt"] > 0
    assert first["revision"] == 1

    duplicate = manager.add_entry(
        source="library",
        path="Daft Punk/Discovery/01.mp3",
        title="Autre titre",
    )
    assert duplicate["revision"] == first["revision"]
    assert len(duplicate["queue"]) == 1

    deezer = manager.add_entry(source="deezer", title="Titre", artist="Art", deezer_id="42")
    assert len(deezer["queue"]) == 2
    again = manager.add_entry(source="deezer", title="Titre", artist="Art", deezer_id="42")
    assert len(again["queue"]) == 2
    assert again["revision"] == deezer["revision"]

    text_first = manager.add_entry(source="deezer", title="Même Titre", artist="Même Artiste")
    assert len(text_first["queue"]) == 3
    text_same = manager.add_entry(source="deezer", title="même titre", artist="MÊME artiste")
    assert len(text_same["queue"]) == 3
    assert text_same["revision"] == text_first["revision"]


def test_doublon_avec_le_courant(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    state = manager.add_entry(source="library", path="a.mp3", title="A")
    entry_id = state["queue"][0]["id"]
    state = manager.play_entry(entry_id)
    assert state["current"]["id"] == entry_id
    duplicate = manager.add_entry(source="library", path="a.mp3", title="A")
    assert duplicate["revision"] == state["revision"]
    assert duplicate["queue"] == []


def test_deplacement_borne(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    ids = []
    for index in range(3):
        state = manager.add_entry(source="library", path=f"{index}.mp3", title=f"T{index}")
        ids.append(state["queue"][-1]["id"])
    state = manager.move_entry(ids[0], 99)
    assert [entry["id"] for entry in state["queue"]] == [ids[1], ids[2], ids[0]]
    state = manager.move_entry(ids[0], -5)
    assert [entry["id"] for entry in state["queue"]] == [ids[0], ids[1], ids[2]]
    with pytest.raises(KeyError):
        manager.move_entry("q_inconnu", 0)


def test_retrait_entree_en_attente_et_courante(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    state = manager.add_entry(source="library", path="a.mp3", title="A")
    state = manager.add_entry(source="library", path="b.mp3", title="B")
    first, second = state["queue"][0]["id"], state["queue"][1]["id"]
    state = manager.play_entry(first)
    assert state["current"]["id"] == first
    state = manager.remove_entry(second)
    assert state["queue"] == []
    state = manager.remove_entry(first)
    assert state["current"] is None
    assert state["playback"]["status"] == "idle"
    assert state["playback"]["positionSec"] == 0.0
    with pytest.raises(KeyError):
        manager.remove_entry(first)


def test_play_abandonne_le_precedent_et_next(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    state = manager.add_entry(source="library", path="a.mp3", title="A")
    state = manager.add_entry(source="library", path="b.mp3", title="B")
    state = manager.add_entry(source="library", path="c.mp3", title="C")
    ids = [entry["id"] for entry in state["queue"]]
    state = manager.play_entry(ids[0])
    assert state["current"]["id"] == ids[0]
    assert state["playback"]["status"] == "playing"
    assert state["playback"]["positionSec"] == 0.0
    # Le courant remplacé n'est jamais remis dans la file.
    state = manager.play_entry(ids[2])
    assert state["current"]["id"] == ids[2]
    assert [entry["id"] for entry in state["queue"]] == [ids[1]]
    # Rejouer l'entrée déjà courante la remet simplement en lecture.
    state = manager.report_playback(ids[2], 12.0, "paused")
    assert state["playback"]["status"] == "paused"
    state = manager.play_entry(ids[2])
    assert state["current"]["id"] == ids[2]
    assert state["playback"]["status"] == "playing"
    assert state["playback"]["positionSec"] == 0.0
    # Suivant : le courant est abandonné, la file avance.
    state = manager.next_entry()
    assert state["current"]["id"] == ids[1]
    assert state["playback"]["status"] == "playing"
    state = manager.next_entry()
    assert state["current"] is None
    assert state["playback"]["status"] == "idle"
    # Suivant accepté quand current est null démarre la file.
    state = manager.clear()
    state = manager.add_entry(source="library", path="d.mp3", title="D")
    started = manager.next_entry()
    assert started["current"]["id"] == state["queue"][0]["id"]
    assert started["queue"] == []


def test_pause_reprise_et_changements_sans_effet(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    state = manager.add_entry(source="library", path="a.mp3", title="A")
    entry_id = state["queue"][0]["id"]
    unchanged = manager.set_paused(True)
    assert unchanged["revision"] == state["revision"]
    assert unchanged["playback"]["status"] == "idle"
    unchanged = manager.set_paused(False)
    assert unchanged["revision"] == state["revision"]

    state = manager.play_entry(entry_id)
    state = manager.report_playback(entry_id, 42.5, "playing")
    paused = manager.set_paused(True)
    assert paused["revision"] > state["revision"]
    assert paused["playback"]["status"] == "paused"
    assert paused["playback"]["positionSec"] == 42.5
    same = manager.set_paused(True)
    assert same["revision"] == paused["revision"]
    resumed = manager.set_paused(False)
    assert resumed["playback"]["status"] == "playing"
    assert resumed["playback"]["positionSec"] == 42.5
    assert resumed["revision"] > paused["revision"]


def test_clear_ne_touche_pas_au_courant(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    state = manager.add_entry(source="library", path="a.mp3", title="A")
    state = manager.add_entry(source="library", path="b.mp3", title="B")
    first = state["queue"][0]["id"]
    state = manager.play_entry(first)
    state = manager.report_playback(first, 30.0, "playing")
    cleared = manager.clear()
    assert cleared["queue"] == []
    assert cleared["current"]["id"] == first
    assert cleared["playback"]["status"] == "playing"
    assert cleared["playback"]["positionSec"] == 30.0
    assert cleared["revision"] > state["revision"]


def test_rapport_playback_playing_paused_ended_et_perime(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    state = manager.add_entry(source="library", path="a.mp3", title="A")
    state = manager.add_entry(source="library", path="b.mp3", title="B")
    first, second = state["queue"][0]["id"], state["queue"][1]["id"]
    state = manager.play_entry(first)

    stale = manager.report_playback("q_perime", 9.0, "playing")
    assert stale["revision"] == state["revision"]
    assert stale["playback"]["positionSec"] == 0.0

    state = manager.report_playback(first, -4.0, "playing")
    assert state["playback"]["positionSec"] == 0.0
    state = manager.report_playback(first, float("nan"), "playing")
    assert state["playback"]["positionSec"] == 0.0
    state = manager.report_playback(first, 12.3, "paused")
    assert state["playback"]["status"] == "paused"
    assert state["playback"]["positionSec"] == 12.3
    assert state["playback"]["updatedAt"] > 0

    ended = manager.report_playback(first, 200.0, "ended")
    assert ended["current"]["id"] == second
    assert ended["playback"]["status"] == "playing"
    assert ended["playback"]["positionSec"] == 0.0
    ended = manager.report_playback(second, 200.0, "ended")
    assert ended["current"] is None
    assert ended["playback"]["status"] == "idle"
    with pytest.raises(ValueError):
        manager.report_playback(second, 0.0, "inconnu")


def test_persistance_et_rechargement(tmp_path: Path) -> None:
    manager, settings, state = build_manager(tmp_path)
    snapshot = manager.add_entry(
        source="library",
        path="a.mp3",
        title="A",
        artist="Art",
        album="Alb",
        duration_sec=60,
    )
    snapshot = manager.add_entry(source="deezer", title="D", artist="Art2", deezer_id="77")
    first = snapshot["queue"][0]["id"]
    snapshot = manager.play_entry(first)
    snapshot = manager.report_playback(first, 12.3, "playing")
    revision = snapshot["revision"]

    queue_file = Path(settings.data_dir) / "player-queue.json"
    assert queue_file.is_file()
    stored = json.loads(queue_file.read_text(encoding="utf-8"))
    assert stored["version"] == 1
    assert stored["revision"] == revision

    reloaded = PlayerQueueManager(settings, state)
    restored = reloaded.snapshot()
    assert restored["revision"] == revision
    assert restored["current"]["id"] == first
    assert restored["current"]["title"] == "A"
    assert restored["playback"]["status"] == "paused"
    assert restored["playback"]["positionSec"] == 12.3
    assert [entry["title"] for entry in restored["queue"]] == ["D"]


def test_tick_de_position_allege_persistance_et_diffusion(tmp_path: Path) -> None:
    manager, settings, _ = build_manager(tmp_path)
    snapshot = manager.add_entry(source="deezer", title="Titre", artist="A", deezer_id="1")
    entry_id = snapshot["queue"][0]["id"]
    manager.play_entry(entry_id)
    content_revision = manager.content_revision

    first = manager.report_playback(entry_id, 10.0, "playing")
    assert manager.content_revision == content_revision
    queue_file = Path(settings.data_dir) / "player-queue.json"
    stored_first = json.loads(queue_file.read_text(encoding="utf-8"))["revision"]
    assert stored_first == first["revision"]

    second = manager.report_playback(entry_id, 11.0, "playing")
    assert second["revision"] == first["revision"] + 1
    assert manager.content_revision == content_revision
    stored_second = json.loads(queue_file.read_text(encoding="utf-8"))["revision"]
    assert stored_second == stored_first
    update = manager.playback_update()
    assert update["revision"] == second["revision"]
    assert update["playback"]["positionSec"] == 11.0

    paused = manager.report_playback(entry_id, 12.0, "paused")
    assert manager.content_revision == content_revision
    stored_paused = json.loads(queue_file.read_text(encoding="utf-8"))
    assert stored_paused["revision"] == paused["revision"]
    assert stored_paused["playback"]["positionSec"] == 12.0


def test_fichier_absent_ou_illisible_ignore(tmp_path: Path) -> None:
    manager, settings, state = build_manager(tmp_path)
    assert manager.snapshot()["queue"] == []
    queue_file = Path(settings.data_dir) / "player-queue.json"
    queue_file.parent.mkdir(parents=True, exist_ok=True)
    queue_file.write_text("{ pas du json", encoding="utf-8")
    manager = PlayerQueueManager(settings, state)
    assert manager.snapshot()["queue"] == []
    assert manager.snapshot()["current"] is None
    queue_file.write_text(json.dumps({"version": 99}), encoding="utf-8")
    manager = PlayerQueueManager(settings, state)
    assert manager.snapshot()["revision"] == 0


def test_api_boucle_locale_sans_jeton_et_mutations(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    app = make_app(manager)
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        initial = client.get("/api/player/state")
        assert initial.status_code == 200
        assert initial.json()["version"] == 1
        assert initial.json()["revision"] == 0

        state = add_library(client, "a.mp3", "A")
        entry_id = state["queue"][0]["id"]
        assert state["queue"][0]["source"] == "library"
        assert state["queue"][0]["album"] == "Album"
        assert state["queue"][0]["durationSec"] == 120

        deezer = client.post(
            "/api/player/queue/entries",
            json={"source": "deezer", "title": "Titre", "deezerId": "3135556"},
        )
        assert deezer.status_code == 200
        body = deezer.json()
        assert body["queue"][1]["artist"] == ""
        assert body["queue"][1]["durationSec"] == 0.0
        assert body["queue"][1]["deezerId"] == "3135556"
        assert body["queue"][1]["isrc"] is None
        second_id = body["queue"][1]["id"]

        moved = client.post(f"/api/player/queue/entries/{second_id}/move", json={"index": 0})
        assert moved.status_code == 200
        assert [entry["title"] for entry in moved.json()["queue"]] == ["Titre", "A"]

        played = client.post(f"/api/player/queue/entries/{entry_id}/play")
        assert played.status_code == 200
        assert played.json()["current"]["id"] == entry_id
        assert played.json()["playback"]["status"] == "playing"

        paused = client.post("/api/player/queue/pause", json={"paused": True})
        assert paused.status_code == 200
        assert paused.json()["playback"]["status"] == "paused"

        reported = client.post(
            "/api/player/playback",
            json={"entryId": entry_id, "positionSec": 7.5, "status": "paused"},
        )
        assert reported.status_code == 200
        assert reported.json()["playback"]["positionSec"] == 7.5

        ended = client.post(
            "/api/player/playback",
            json={"entryId": entry_id, "positionSec": 120, "status": "ended"},
        )
        assert ended.status_code == 200
        assert ended.json()["current"]["id"] == second_id

        cleared = client.post("/api/player/queue/clear")
        assert cleared.status_code == 200
        assert cleared.json()["queue"] == []

        deleted = client.delete(f"/api/player/queue/entries/{second_id}")
        assert deleted.status_code == 200
        assert deleted.json()["current"] is None


def test_api_erreurs_400_et_404(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    app = make_app(manager)
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        assert (
            client.post("/api/player/queue/entries", json={"source": "library"}).status_code == 400
        )
        assert (
            client.post(
                "/api/player/queue/entries",
                json={"source": "library", "path": "a.mp3", "title": " "},
            ).status_code
            == 400
        )
        assert (
            client.post(
                "/api/player/queue/entries",
                json={"source": "library", "path": "", "title": "A"},
            ).status_code
            == 400
        )
        assert (
            client.post(
                "/api/player/queue/entries", json={"source": "deezer", "title": ""}
            ).status_code
            == 400
        )
        assert (
            client.post(
                "/api/player/queue/entries", json={"source": "inconnue", "title": "A"}
            ).status_code
            == 400
        )
        assert client.post("/api/player/queue/entries", content=b"{").status_code == 400
        assert client.post("/api/player/queue/pause", json={"paused": "oui"}).status_code == 400
        assert (
            client.post(
                "/api/player/playback",
                json={"entryId": "q_x", "positionSec": 0, "status": "inconnu"},
            ).status_code
            == 400
        )
        assert client.delete("/api/player/queue/entries/q_inconnu").status_code == 404
        assert client.post("/api/player/queue/entries/q_inconnu/play").status_code == 404
        assert (
            client.post("/api/player/queue/entries/q_inconnu/move", json={"index": 0}).status_code
            == 404
        )
        assert client.post("/api/player/queue/entries/q_inconnu/move", json={}).status_code == 400


def test_authentification_rest(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    app = make_app(manager)
    with TestClient(app, client=("192.168.1.20", 50000)) as client:
        assert client.get("/api/player/state").status_code == 403
        assert client.get("/api/player/state", headers=bearer("mauvais")).status_code == 403
        response = client.get("/api/player/state", headers=bearer())
        assert response.status_code == 200
        assert TOKEN not in response.text
    with TestClient(app, client=("8.8.8.8", 50000)) as client:
        assert client.get("/api/player/state").status_code == 403
        assert client.get("/api/player/state", headers=bearer()).status_code == 403
        # Une adresse publique reste refusée même derrière un en-tête forgé.
        forged = {**bearer(), "X-Forwarded-For": "127.0.0.1"}
        assert client.get("/api/player/state", headers=forged).status_code == 403
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        forwarded = {"X-Forwarded-For": "192.168.1.30"}
        assert client.get("/api/player/state", headers=forwarded).status_code == 403
        assert client.get("/api/player/state", headers={**forwarded, **bearer()}).status_code == 200


def test_websocket_boucle_locale_et_diffusion(tmp_path: Path, monkeypatch) -> None:
    import server.player.api as player_api

    monkeypatch.setattr(player_api, "PING_INTERVAL_SEC", 0.05)
    manager, _, _ = build_manager(tmp_path)
    app = make_app(manager)
    with (
        TestClient(app, client=("127.0.0.1", 50000)) as client,
        client.websocket_connect("/api/player/ws") as socket,
    ):
        initial = socket.receive_json()
        assert initial["type"] == "state"
        assert initial["state"]["revision"] == 0
        add_library(client, "a.mp3", "A")
        update = socket.receive_json()
        assert update["type"] == "state"
        assert update["state"]["revision"] == 1
        assert update["state"]["queue"][0]["title"] == "A"
        # Une trame cliente est ignorée : le canal est en lecture seule, puis
        # le serveur émet un ping après dix secondes sans changement.
        socket.send_text("bonjour")
        ping = socket.receive_json()
        assert ping["type"] == "ping"
        assert ping["at"] > 0


def test_websocket_authentification_reseau_et_public(tmp_path: Path, monkeypatch) -> None:
    manager, _, _ = build_manager(tmp_path)
    app = make_app(manager)
    with TestClient(app, client=("192.168.1.20", 50000)) as client:
        with client.websocket_connect("/api/player/ws") as socket:
            socket.send_text(json.dumps({"type": "auth", "token": TOKEN}))
            message = socket.receive_json()
            assert message["type"] == "state"

        with (
            pytest.raises(WebSocketDisconnect) as wrong,
            client.websocket_connect("/api/player/ws") as socket,
        ):
            socket.send_text(json.dumps({"type": "auth", "token": "mauvais"}))
            socket.receive_json()
        assert wrong.value.code == 1008

        import server.player.api as player_api

        monkeypatch.setattr(player_api, "AUTH_TIMEOUT_SEC", 0.05)
        with (
            pytest.raises(WebSocketDisconnect) as timeout,
            client.websocket_connect("/api/player/ws") as socket,
        ):
            socket.send_text("pas une trame auth")
            socket.receive_json()
        assert timeout.value.code == 1008

    with TestClient(app, client=("8.8.8.8", 50000)) as client:
        with (
            pytest.raises(WebSocketDisconnect) as refused,
            client.websocket_connect("/api/player/ws"),
        ):
            pass
        assert refused.value.code == 1008


def test_preparation_bibliotheque_deja_en_cache(tmp_path: Path) -> None:
    music_dir = tmp_path / "music"
    music_dir.mkdir()
    track = music_dir / "morceau.mp3"
    track.write_bytes(b"")

    manager, _, state = build_manager(tmp_path, music_dir=str(music_dir))
    stat = track.stat()
    key = analysis_key_for(music_dir, "morceau.mp3", mtime_ns=stat.st_mtime_ns, size=stat.st_size)
    state.analysis_cache.put(key, {"duration": 42.0})
    snapshot = manager.add_entry(source="library", path="morceau.mp3", title="Morceau")
    entry_id = snapshot["queue"][0]["id"]
    manager.start()
    try:
        entry = wait_for_preparation(manager, entry_id)
    finally:
        manager.stop()
    assert entry["preparation"] == "ready"
    assert entry["preparationError"] == ""


def test_preparation_bibliotheque_fichier_introuvable(tmp_path: Path) -> None:
    music_dir = tmp_path / "music"
    music_dir.mkdir()
    manager, _, _ = build_manager(tmp_path, music_dir=str(music_dir))
    snapshot = manager.add_entry(source="library", path="absent.mp3", title="Absent")
    entry_id = snapshot["queue"][0]["id"]
    manager.start()
    try:
        entry = wait_for_preparation(manager, entry_id)
    finally:
        manager.stop()
    assert entry["preparation"] == "error"
    assert entry["preparationError"] == "fichier_introuvable"


def test_preparation_deezer_sans_arl(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path, deezer_arl="")
    snapshot = manager.add_entry(
        source="deezer",
        title="Titre",
        artist="Artiste",
        deezer_id="3135556",
        duration_sec=200,
    )
    entry_id = snapshot["queue"][0]["id"]
    manager.start()
    try:
        entry = wait_for_preparation(manager, entry_id)
    finally:
        manager.stop()
    assert entry["preparation"] == "error"
    assert entry["preparationError"] == "deezer_non_configure"


def test_preparation_priorite_au_courant_et_pas_de_retentative(tmp_path: Path) -> None:
    music_dir = tmp_path / "music"
    music_dir.mkdir()
    (music_dir / "ok.mp3").write_bytes(b"")
    manager, _, state = build_manager(tmp_path, music_dir=str(music_dir))
    first = manager.add_entry(source="library", path="absent.mp3", title="Absent")
    first_id = first["queue"][0]["id"]
    second = manager.add_entry(source="library", path="absent2.mp3", title="Absent2")
    second_id = second["queue"][1]["id"]
    state_id = second_id
    assert state_id != first_id
    manager.start()
    try:
        assert wait_for_preparation(manager, first_id)["preparation"] == "error"
        assert wait_for_preparation(manager, second_id)["preparation"] == "error"
        revisions = manager.revision
        time.sleep(0.2)
        assert manager.revision == revisions
    finally:
        manager.stop()


def test_recherche_deezer_route_et_parsing(tmp_path: Path, monkeypatch) -> None:
    from server.player import search

    manager, _, _ = build_manager(tmp_path)
    app = make_app(manager)
    payload = {
        "data": [
            {
                "id": 3135556,
                "title": "One More Time",
                "artist": {"name": "Daft Punk"},
                "album": {"title": "Discovery"},
                "duration": 320,
            },
            {"id": 0, "title": ""},
        ]
    }
    monkeypatch.setattr(search, "_get_json", lambda url, timeout=6.0: payload)
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        empty = client.get("/api/player/search/deezer", params={"q": "a"})
        assert empty.status_code == 200
        assert empty.json()["items"] == []
        response = client.get("/api/player/search/deezer", params={"q": "one more time"})
        assert response.status_code == 200
        payload = response.json()
        assert payload["items"] == [
            {
                "deezerId": "3135556",
                "title": "One More Time",
                "artist": "Daft Punk",
                "album": "Discovery",
                "durationSec": 320.0,
                "coverUrl": None,
                "previewUrl": None,
                "explicit": False,
            }
        ]
        assert payload["offset"] == 0
        assert payload["limit"] == 8
    with TestClient(app, client=("192.168.1.20", 50000)) as remote:
        assert remote.get("/api/player/search/deezer", params={"q": "one"}).status_code == 403


def test_recherche_deezer_indisponible_renvoie_vide(tmp_path: Path, monkeypatch) -> None:
    from server.player import search

    def boom(url: str, timeout: float = 6.0) -> dict[str, Any]:
        raise OSError("hors ligne")

    monkeypatch.setattr(search, "_get_json", boom)
    assert search.search_deezer_tracks("one more time")["items"] == []


def test_playlist_all_tracks_une_seule_session(monkeypatch) -> None:
    from server.player import deezer_account

    opened: list[str] = []
    calls: list[tuple[int, int]] = []

    class FakeSession:
        def __init__(self, arl: str) -> None:
            self.arl = arl

        def open(self) -> None:
            opened.append(self.arl)

        def playlist_songs(
            self, playlist_id: str, limit: int, offset: int
        ) -> tuple[list[dict[str, object]], int]:
            calls.append((limit, offset))
            page_size = min(limit, 2)
            ids = [str(index) for index in range(offset, min(offset + page_size, 5))]
            return (
                [
                    {
                        "SNG_ID": track_id,
                        "SNG_TITLE": f"Titre {track_id}",
                        "ART_NAME": "Artiste",
                        "ALB_TITLE": "Album",
                        "DURATION": 120,
                        "ISRC": f"ISRC{track_id}",
                    }
                    for track_id in ids
                ],
                5,
            )

    monkeypatch.setattr(deezer_account, "_Session", FakeSession)
    deezer_account._drop_session("arl")
    page = deezer_account.playlist_all_tracks("arl", "42", 4)

    assert opened == ["arl"]
    assert calls == [(4, 0), (2, 2)]
    assert [item["deezerId"] for item in page["items"]] == ["0", "1", "2", "3"]

    calls.clear()
    reused = deezer_account.playlist_tracks("arl", "42", 2, 0)
    assert opened == ["arl"]
    assert calls == [(2, 0)]
    assert reused["items"][0]["deezerId"] == "0"

    calls.clear()
    cached = deezer_account.playlist_all_tracks("arl", "42", 4)
    assert cached == page
    assert calls == []
    assert opened == ["arl"]
    deezer_account._drop_session("arl")


def test_cover_url_entree_persistee(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    snapshot = manager.add_entry(
        source="deezer",
        title="Titre",
        artist="Artiste",
        deezer_id="42",
        cover_url="https://example.test/cover.jpg",
    )
    assert snapshot["queue"][0]["coverUrl"] == "https://example.test/cover.jpg"
    reloaded = PlayerQueueManager(manager.settings, manager.state)
    assert reloaded.snapshot()["queue"][0]["coverUrl"] == "https://example.test/cover.jpg"


def test_routes_playlists_et_erreurs(tmp_path: Path, monkeypatch) -> None:
    from server.player import api as player_api
    from server.player.deezer_account import DeezerAccountError

    manager, _, _ = build_manager(tmp_path)
    app = make_app(manager)
    monkeypatch.setattr(
        player_api,
        "list_playlists",
        lambda arl: [
            {
                "id": "1",
                "title": "Soirée",
                "trackCount": 12,
                "coverUrl": "https://example.test/p.jpg",
                "owner": "Mattia",
                "owned": True,
            }
        ],
    )
    monkeypatch.setattr(
        player_api,
        "playlist_tracks",
        lambda arl, playlist_id, limit, offset=0: {
            "items": [
                {
                    "deezerId": "9",
                    "title": "Titre",
                    "artist": "Artiste",
                    "album": "Album",
                    "durationSec": 120.0,
                    "coverUrl": "https://example.test/c.jpg",
                    "isrc": None,
                }
            ],
            "total": 1,
            "offset": offset,
            "limit": limit,
        },
    )
    monkeypatch.setattr(
        player_api,
        "playlist_all_tracks",
        lambda arl, playlist_id, limit=5000: {
            "items": [
                {
                    "deezerId": "9",
                    "title": "Titre",
                    "artist": "Artiste",
                    "album": "Album",
                    "durationSec": 120.0,
                    "coverUrl": "https://example.test/c.jpg",
                    "isrc": None,
                }
            ],
            "total": 1,
            "offset": 0,
            "limit": limit,
        },
    )
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        playlists = client.get("/api/player/playlists")
        assert playlists.status_code == 200
        assert playlists.json()["items"][0]["title"] == "Soirée"
        tracks = client.get("/api/player/playlists/1/tracks")
        assert tracks.status_code == 200
        assert tracks.json()["items"][0]["deezerId"] == "9"
        all_tracks = client.get("/api/player/playlists/1/tracks/all")
        assert all_tracks.status_code == 200
        assert all_tracks.json()["items"][0]["deezerId"] == "9"

        def missing_arl(arl: Any) -> Any:
            raise DeezerAccountError("deezer_non_configure")

        monkeypatch.setattr(player_api, "list_playlists", missing_arl)
        refused = client.get("/api/player/playlists")
        assert refused.status_code == 400
        assert "DEEZER_ARL" in refused.json()["detail"]
    with TestClient(app, client=("192.168.1.20", 50000)) as remote:
        assert remote.get("/api/player/playlists").status_code == 403


def test_pochette_bibliotheque_image_voisine(tmp_path: Path) -> None:
    from server.player.covers import cover_for_library

    music_dir = tmp_path / "music"
    music_dir.mkdir()
    (music_dir / "titre.wav").write_bytes(b"")
    (music_dir / "cover.png").write_bytes(b"\x89PNG\r\n\x1a\nfake")
    cover = cover_for_library(str(music_dir), "titre.wav")
    assert cover is not None
    data, media_type = cover
    assert data.startswith(b"\x89PNG")
    assert media_type == "image/png"
    assert cover_for_library(str(music_dir), "absent.wav") is None


def test_pochette_deezer_prioritaire_et_proxy(tmp_path: Path, monkeypatch) -> None:
    from server.player import covers

    music_dir = tmp_path / "music"
    music_dir.mkdir()
    (music_dir / "titre.wav").write_bytes(b"")
    (music_dir / "cover.png").write_bytes(b"\x89PNG\r\n\x1a\nlocal")
    monkeypatch.setattr(
        covers,
        "_deezer_cover_url",
        lambda title, artist, album: (
            "https://e-cdns-images.dzcdn.net/images/cover/abc/264x264-000000-80-0-0.jpg"
        ),
    )
    monkeypatch.setattr(covers, "_download", lambda url: (b"\xff\xd8\xffdeezer", "image/jpeg"))
    cover = covers.cover_for_library(
        str(music_dir),
        "titre.wav",
        title="One More Time",
        artist="Daft Punk",
        cache_dir=tmp_path / "cache",
    )
    assert cover == (b"\xff\xd8\xffdeezer", "image/jpeg")
    # Le cache disque évite de retélécharger au prochain appel.
    monkeypatch.setattr(covers, "_download", lambda url: (_ for _ in ()).throw(AssertionError()))
    again = covers.cover_for_library(
        str(music_dir),
        "titre.wav",
        title="One More Time",
        artist="Daft Punk",
        cache_dir=tmp_path / "cache",
    )
    assert again == cover
    assert covers.allowed_cover_url("https://e-cdns-images.dzcdn.net/images/cover/x.jpg")
    assert not covers.allowed_cover_url("http://127.0.0.1/secret")
    assert not covers.allowed_cover_url("https://evil.example/x.jpg")


def test_recherche_deezer_renvoie_une_pochette_proxy(tmp_path: Path, monkeypatch) -> None:
    from server.player import search

    manager, _, _ = build_manager(tmp_path)
    app = make_app(manager)
    raw_cover = "https://e-cdns-images.dzcdn.net/images/cover/abc/264x264-000000-80-0-0.jpg"
    payload = {
        "data": [
            {
                "id": 3135556,
                "title": "One More Time",
                "artist": {"name": "Daft Punk"},
                "album": {"title": "Discovery", "cover_medium": raw_cover},
                "duration": 320,
            }
        ]
    }
    monkeypatch.setattr(search, "_get_json", lambda url, timeout=6.0: payload)
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        response = client.get("/api/player/search/deezer", params={"q": "one more time"})
        assert response.status_code == 200
        cover = response.json()["items"][0]["coverUrl"]
        assert cover.startswith("/api/player/cover?url=")
        assert "dzcdn.net" in cover


def test_ajout_groupe_playlist_melangee_et_lancee(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    payloads = [{"source": "library", "path": f"t{i}.mp3", "title": f"Titre {i}"} for i in range(5)]
    snapshot = manager.add_entries(payloads, shuffle=True, play=True, replace=True)
    assert snapshot["current"] is not None
    assert snapshot["playback"]["status"] == "playing"
    assert len(snapshot["queue"]) == 4
    titles = {snapshot["current"]["title"], *(entry["title"] for entry in snapshot["queue"])}
    assert titles == {f"Titre {i}" for i in range(5)}
    # Un doublon dans le lot ou déjà en file est ignoré.
    again = manager.add_entries(
        [{"source": "library", "path": "t0.mp3", "title": "Titre 0"}, payloads[1]]
    )
    assert again["revision"] == snapshot["revision"] + 1
    assert len(again["queue"]) == 4
    assert again["current"] is not None


def test_route_ajout_groupe_et_remplacement(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    app = make_app(manager)
    entries = [{"source": "library", "path": f"t{i}.mp3", "title": f"Titre {i}"} for i in range(3)]
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        first = client.post(
            "/api/player/queue/entries/bulk",
            json={"entries": entries, "shuffle": True, "play": True, "replace": True},
        )
        assert first.status_code == 200
        state = first.json()
        assert state["current"]["title"].startswith("Titre ")
        assert len(state["queue"]) == 2
        replaced = client.post(
            "/api/player/queue/entries/bulk",
            json={"entries": [entries[0]], "play": True, "replace": True},
        )
        assert replaced.status_code == 200
        state = replaced.json()
        assert state["current"]["title"] == "Titre 0"
        assert state["queue"] == []
        empty = client.post("/api/player/queue/entries/bulk", json={"entries": []})
        assert empty.status_code == 400


def test_recherche_deezer_pagination(tmp_path: Path, monkeypatch) -> None:
    from server.player import search

    manager, _, _ = build_manager(tmp_path)
    app = make_app(manager)
    seen: list[str] = []

    def fake_get(url: str, timeout: float = 6.0) -> dict[str, Any]:
        seen.append(url)
        return {
            "total": 120,
            "data": [
                {
                    "id": 1,
                    "title": "Titre",
                    "artist": {"name": "Artiste"},
                    "album": {"title": "Album"},
                    "duration": 100,
                }
            ],
        }

    monkeypatch.setattr(search, "_get_json", fake_get)
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        response = client.get(
            "/api/player/search/deezer", params={"q": "damso", "limit": 20, "offset": 40}
        )
        assert response.status_code == 200
        payload = response.json()
        assert payload["total"] == 120
        assert payload["offset"] == 40
        assert payload["limit"] == 20
        assert payload["items"][0]["title"] == "Titre"
        assert "index=40" in seen[0]
        assert "limit=20" in seen[0]


@pytest.fixture(autouse=True)
def _radio_silencieuse(monkeypatch):
    from server.player import api as player_api

    monkeypatch.setattr(player_api, "radio_tracks", lambda *args, **kwargs: [])


def test_recherche_deezer_albums_artistes_playlists(tmp_path: Path, monkeypatch) -> None:
    from server.player import search

    manager, _, _ = build_manager(tmp_path)
    app = make_app(manager)
    cover = "https://cdn-images.dzcdn.net/images/cover/abc/250x250-000000-80-0-0.jpg"
    payloads = {
        "album": {
            "total": 2,
            "data": [
                {
                    "id": 10,
                    "title": "Ipséité",
                    "artist": {"name": "Damso"},
                    "nb_tracks": 14,
                    "cover_medium": cover,
                }
            ],
        },
        "artist": {
            "total": 1,
            "data": [
                {
                    "id": 20,
                    "name": "Damso",
                    "picture_medium": "https://cdn-images.dzcdn.net/images/artist/x/250x250.jpg",
                }
            ],
        },
        "playlist": {
            "total": 1,
            "data": [
                {
                    "id": 30,
                    "title": "DAMSO",
                    "nb_tracks": 58,
                    "picture_medium": cover,
                    "user": {"name": "Emmy"},
                }
            ],
        },
    }
    monkeypatch.setattr(
        search,
        "_get_json",
        lambda url, timeout=6.0: (
            payloads["album"]
            if "/search/album" in url
            else payloads["artist"]
            if "/search/artist" in url
            else payloads["playlist"]
        ),
    )
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        album = client.get(
            "/api/player/search/deezer", params={"q": "damso", "kind": "album"}
        ).json()
        assert album["items"][0]["title"] == "Ipséité"
        assert album["items"][0]["trackCount"] == 14
        assert album["items"][0]["coverUrl"].startswith("/api/player/cover?url=")
        assert album["total"] == 2
        artist = client.get(
            "/api/player/search/deezer", params={"q": "damso", "kind": "artist"}
        ).json()
        assert artist["items"][0]["name"] == "Damso"
        playlist = client.get(
            "/api/player/search/deezer", params={"q": "damso", "kind": "playlist"}
        ).json()
        assert playlist["items"][0]["owner"] == "Emmy"
        bad = client.get("/api/player/search/deezer", params={"q": "damso", "kind": "x"})
        assert bad.status_code == 400


def test_morceaux_collection_deezer(tmp_path: Path, monkeypatch) -> None:
    from server.player import search

    manager, _, _ = build_manager(tmp_path)
    app = make_app(manager)
    seen: list[str] = []

    def fake_get(url: str, timeout: float = 6.0) -> dict[str, Any]:
        seen.append(url)
        return {
            "total": 14,
            "data": [
                {
                    "id": 99,
                    "title": "Θ. Macarena",
                    "artist": {"name": "Damso"},
                    "album": {
                        "title": "Ipséité",
                        "cover_medium": "https://cdn-images.dzcdn.net/images/cover/x/250.jpg",
                    },
                    "duration": 200,
                    "isrc": "FR123",
                }
            ],
        }

    monkeypatch.setattr(search, "_get_json", fake_get)
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        response = client.get(
            "/api/player/deezer/tracks",
            params={"kind": "album", "id": "10", "limit": 5, "offset": 5},
        )
        assert response.status_code == 200
        payload = response.json()
        assert payload["total"] == 14
        assert payload["offset"] == 5
        assert payload["items"][0]["deezerId"] == "99"
        assert payload["items"][0]["coverUrl"].startswith("/api/player/cover?url=")
        assert "/album/10/tracks" in seen[0]
        assert "index=5" in seen[0]
        bad = client.get("/api/player/deezer/tracks", params={"kind": "x", "id": "10"})
        assert bad.status_code == 400


def test_radio_remplit_la_file_quand_elle_se_vide(tmp_path: Path, monkeypatch) -> None:
    from server.player import api as player_api

    manager, _, _ = build_manager(tmp_path)
    app = make_app(manager)
    calls: list[str] = []

    def fake_radio(title: str, *args, **kwargs) -> list[dict[str, Any]]:
        calls.append(title)
        second = len(calls) > 1
        return [
            {
                "source": "deezer",
                "title": "Encore" if second else "Suggestion",
                "artist": "Voisin",
                "album": "Album",
                "duration_sec": 180.0,
                "deezer_id": "666" if second else "555",
                "isrc": None,
                "cover_url": None,
            }
        ]

    monkeypatch.setattr(player_api, "radio_tracks", fake_radio)
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        created = client.post(
            "/api/player/queue/entries",
            json={"source": "deezer", "title": "Titre", "artist": "Artiste", "deezerId": "444"},
        ).json()
        entry_id = created["queue"][0]["id"]
        client.post(f"/api/player/queue/entries/{entry_id}/play")
        deadline = time.time() + 3.0
        state = None
        while time.time() < deadline:
            state = client.get("/api/player/state").json()
            if state["autoQueue"]:
                break
            time.sleep(0.05)
        assert state is not None
        # La radio ne pollue jamais la file manuelle.
        assert state["queue"] == []
        assert state["autoQueue"][0]["title"] == "Suggestion"
        assert state["currentAuto"] is False
        last_id = state["autoQueue"][0]["id"]
        client.post(f"/api/player/queue/entries/{last_id}/play")
        played = client.get("/api/player/state").json()
        assert played["currentAuto"] is True
        deadline = time.time() + 3.0
        while time.time() < deadline:
            state = client.get("/api/player/state").json()
            if state["autoQueue"]:
                break
            time.sleep(0.05)
        assert state is not None
        assert state["queue"] == []
        assert state["autoQueue"][0]["title"] == "Encore"
        # Le thème reste ancré sur le morceau lancé à la main, pas sur la suggestion.
        assert calls == ["Titre", "Titre"]


def test_radio_garde_le_meme_theme_et_ne_repete_pas(tmp_path: Path, monkeypatch) -> None:
    from server.player import api as player_api

    manager, _, _ = build_manager(tmp_path)
    seeds: list[str] = []

    def fake_radio(title: str, *args, **kwargs) -> list[dict[str, Any]]:
        seeds.append(title)
        return [
            {
                "source": "deezer",
                "title": f"Suggestion {len(seeds)}",
                "artist": "Voisin",
                "album": "Album",
                "duration_sec": 180.0,
                "deezer_id": f"66{len(seeds)}",
                "isrc": None,
                "cover_url": None,
            }
        ]

    monkeypatch.setattr(player_api, "radio_tracks", fake_radio)
    manager.add_entry(source="deezer", title="Theme", artist="Artiste", deezer_id="444")
    entry = manager.snapshot()["queue"][0]
    manager.play_entry(entry["id"])
    target = manager.radio_target()
    assert target is not None and target[0].title == "Theme"
    manager.add_auto_entries(fake_radio("Theme"), play=False)
    auto = manager.snapshot()["autoQueue"][0]
    manager.play_entry(auto["id"])
    # Le morceau auto joué ne devient pas la nouvelle graine.
    target = manager.radio_target()
    assert target is not None and target[0].title == "Theme" and target[1] is False
    manager.next_entry()
    assert manager.radio_target() is not None
    manager.add_auto_entries(fake_radio("Theme"), play=True)
    state = manager.snapshot()
    assert state["current"]["title"] == "Suggestion 2"
    # Une suggestion déjà jouée ne revient pas dans le lot suivant.
    manager.next_entry()
    manager.add_auto_entries(
        [
            {
                "source": "deezer",
                "title": "Suggestion 1",
                "artist": "Voisin",
                "deezer_id": "661",
            }
        ],
        play=False,
    )
    assert all(item["title"] != "Suggestion 1" for item in manager.snapshot()["autoQueue"])


def test_radio_tracks_melange_artiste_et_voisins(monkeypatch) -> None:
    from server.player import radio

    def fake_get(url: str, timeout: float = 6.0) -> dict[str, Any]:
        if "/track/" in url:
            return {"artist": {"id": 1}}
        if "/artist/1/top" in url:
            return {
                "data": [
                    {
                        "id": 10,
                        "title": "Titre artiste",
                        "artist": {"name": "Artiste"},
                        "album": {
                            "title": "Album",
                            "cover_medium": "https://cdn-images.dzcdn.net/images/cover/a/250.jpg",
                        },
                        "duration": 180,
                    }
                ]
            }
        if "/artist/1/related" in url:
            return {"data": [{"id": 2}, {"id": 3}]}
        if "/artist/2/top" in url:
            return {
                "data": [
                    {
                        "id": 20,
                        "title": "Titre voisin",
                        "artist": {"name": "Voisin"},
                        "album": {"title": "Album 2"},
                        "duration": 200,
                    }
                ]
            }
        return {"data": []}

    monkeypatch.setattr(radio, "_get_json", fake_get)
    tracks = radio.radio_tracks("Titre artiste", "Artiste", "10")
    titles = [track["title"] for track in tracks]
    assert "Titre voisin" in titles
    assert "Titre artiste" not in titles
    assert tracks[0]["source"] == "deezer"


def test_radio_filtre_les_versions_hors_theme(monkeypatch) -> None:
    from server.player import radio

    def fake_get(url: str, timeout: float = 6.0) -> dict[str, Any]:
        if "/track/" in url:
            return {"artist": {"id": 1}, "duration": 200, "explicit_lyrics": False}
        if "/artist/1/top" in url:
            return {
                "data": [
                    {
                        "id": 11,
                        "title": "Bon titre",
                        "artist": {"name": "Artiste"},
                        "duration": 190,
                    },
                    {
                        "id": 12,
                        "title": "Bon titre (Live)",
                        "artist": {"name": "Artiste"},
                        "duration": 190,
                    },
                    {
                        "id": 13,
                        "title": "Bon titre (Karaoké)",
                        "artist": {"name": "Artiste"},
                        "duration": 190,
                    },
                    {"id": 14, "title": "Court", "artist": {"name": "Artiste"}, "duration": 30},
                    {
                        "id": 15,
                        "title": "Explicite",
                        "artist": {"name": "Artiste"},
                        "duration": 190,
                        "explicit_lyrics": True,
                    },
                    {"id": 16, "title": "Deuxième", "artist": {"name": "Artiste"}, "duration": 190},
                    {
                        "id": 17,
                        "title": "Troisième",
                        "artist": {"name": "Artiste"},
                        "duration": 190,
                    },
                    {
                        "id": 18,
                        "title": "Quatrième",
                        "artist": {"name": "Artiste"},
                        "duration": 190,
                    },
                ]
            }
        if "/artist/1/related" in url:
            return {"data": []}
        return {"data": []}

    monkeypatch.setattr(radio, "_get_json", fake_get)
    titles = [track["title"] for track in radio.radio_tracks("Seed", "Artiste", "10")]
    assert titles == ["Bon titre", "Deuxième", "Troisième"]


def test_route_decouverte_suggestions(tmp_path: Path, monkeypatch) -> None:
    from server.player import api as player_api

    manager, _, _ = build_manager(tmp_path)
    app = make_app(manager)
    monkeypatch.setattr(
        player_api,
        "discover_items",
        lambda *args, **kwargs: {
            "tracks": [{"deezerId": "1", "title": "Tendance", "artist": "A"}],
            "albums": [],
            "artists": [],
            "playlists": [],
        },
    )
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        response = client.get("/api/player/discover")
        assert response.status_code == 200
        assert response.json()["tracks"][0]["title"] == "Tendance"
    with TestClient(app, client=("192.168.1.20", 50000)) as remote:
        assert remote.get("/api/player/discover").status_code == 403


def test_deux_files_manuelle_prioritaire_sur_auto(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)

    def manual(title: str) -> dict[str, Any]:
        return {"source": "library", "path": f"{title}.mp3", "title": title}

    def auto(title: str) -> dict[str, Any]:
        return {
            "source": "deezer",
            "title": title,
            "artist": "Auto",
            "deezer_id": title,
        }

    manager.add_entry(**manual("A"))
    manager.add_entry(**manual("B"))
    state = manager.add_auto_entries([auto("C"), auto("D")])
    assert [e["title"] for e in state["queue"]] == ["A", "B"]
    assert sorted(e["title"] for e in state["autoQueue"]) == ["C", "D"]
    a_id = state["queue"][0]["id"]
    state = manager.play_entry(a_id)
    assert state["current"]["title"] == "A"
    assert state["currentAuto"] is False
    state = manager.next_entry()
    assert state["current"]["title"] == "B"
    assert state["currentAuto"] is False
    state = manager.next_entry()
    assert state["current"]["title"] in ("C", "D")
    assert state["currentAuto"] is True
    # Ajouter un morceau manuel pendant la radio : il passe avant la suite auto.
    state = manager.add_entry(**manual("E"))
    assert [e["title"] for e in state["queue"]] == ["E"]
    state = manager.next_entry()
    assert state["current"]["title"] == "E"
    assert state["currentAuto"] is False
    state = manager.next_entry()
    assert state["currentAuto"] is True
    assert state["queue"] == []
    # Désactiver la radio vide la file auto et empêche son remplissage.
    state = manager.set_auto_enabled(False)
    assert state["autoQueue"] == []
    assert state["autoPlay"] is False
    assert manager.radio_target() is None
    # Vider la file ne touche pas la file auto.
    state = manager.add_auto_entries([auto("F")])
    state = manager.add_entry(**manual("G"))
    state = manager.clear()
    assert state["queue"] == []
    assert [e["title"] for e in state["autoQueue"]] == ["F"]


def test_invite_lit_et_ajoute_sans_piloter_ni_toucher_la_lumiere(tmp_path: Path) -> None:
    from fastapi import FastAPI

    from server.player.api import attach_player_api

    manager, _, _ = build_manager(tmp_path)
    app = FastAPI()
    attach_player_api(app, manager, "operateur", "invite")
    public = {"x-nightlight-public": "1"}
    guest = {
        **public,
        "Authorization": "Bearer invite",
        "X-Nightlight-Owner": "appareil-1",
    }
    operator = {**public, "Authorization": "Bearer operateur"}
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        # Le tunnel public arrive de la boucle locale : sans jeton, tout est refusé.
        assert client.get("/api/player/state", headers=public).status_code == 403
        session = client.get("/api/player/session", headers=guest)
        assert session.status_code == 200 and session.json()["role"] == "guest"
        assert client.get("/api/player/session", headers=operator).json()["role"] == "operator"
        assert client.get("/api/player/session").json()["role"] == "operator"

        added = client.post(
            "/api/player/queue/entries",
            headers=guest,
            json={"source": "deezer", "title": "Titre", "artist": "Artiste", "deezerId": "1"},
        )
        assert added.status_code == 200
        assert client.get("/api/player/state", headers=guest).status_code == 200

        entry_id = added.json()["queue"][0]["id"]
        for method, path, body in (
            ("POST", "/api/player/queue/next", None),
            ("POST", "/api/player/queue/clear", None),
            ("POST", "/api/player/queue/pause", {"paused": True}),
            ("POST", "/api/player/queue/auto", {"enabled": False}),
            ("POST", f"/api/player/queue/entries/{entry_id}/play", None),
            ("POST", f"/api/player/queue/entries/{entry_id}/move", {"index": 0}),
            ("DELETE", f"/api/player/queue/entries/{entry_id}", None),
        ):
            response = client.request(method, path, headers=guest, json=body)
            assert response.status_code == 403, path
        bulk = client.post(
            "/api/player/queue/entries/bulk",
            headers=guest,
            json={
                "entries": [{"source": "deezer", "title": "B", "artist": "Artiste"}],
                "play": True,
            },
        )
        assert bulk.status_code == 403
        # Signature du morceau et annulation de son propre ajout récent.
        added = client.post(
            "/api/player/queue/entries",
            headers={**guest, "X-Nightlight-Owner": "appareil-2"},
            json={
                "source": "deezer",
                "title": "Signé",
                "artist": "Artiste",
                "deezerId": "2",
                "addedBy": "Léa",
            },
        )
        assert added.status_code == 200
        signed = added.json()["queue"][-1]
        assert signed["addedBy"] == "Léa"
        mine = client.delete(
            f"/api/player/queue/entries/{signed['id']}/mine",
            headers={**guest, "X-Nightlight-Owner": "appareil-2"},
        )
        assert mine.status_code == 200
        assert all(entry["title"] != "Signé" for entry in mine.json()["queue"])
        refused = client.delete(
            f"/api/player/queue/entries/{signed['id']}/mine",
            headers={**guest, "X-Nightlight-Owner": "autre"},
        )
        assert refused.status_code in (403, 404)

        # L'opérateur garde tous les droits.
        assert client.post("/api/player/queue/clear", headers=operator).status_code == 200

    with (
        TestClient(app, client=("127.0.0.1", 50000)) as client,
        client.websocket_connect(
            "/api/player/ws", headers={**public, "Authorization": "Bearer invite"}
        ) as socket_ws,
    ):
        socket_ws.send_text('{"type":"auth","token":"invite"}')
        first = socket_ws.receive_text()
        assert '"type": "state"' in first or '"type":"state"' in first


def test_invite_quotas_et_garde_fous(tmp_path: Path, monkeypatch) -> None:
    from fastapi import FastAPI

    from server.player import api as player_api
    from server.player.api import attach_player_api

    manager, _, _ = build_manager(tmp_path)
    app = FastAPI()
    attach_player_api(app, manager, "operateur", "invite")
    public = {"x-nightlight-public": "1", "Authorization": "Bearer invite"}
    owner = "appareil-quota"
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        missing = client.post(
            "/api/player/queue/entries",
            headers=public,
            json={"source": "deezer", "title": "Sans identifiant", "artist": "A"},
        )
        assert missing.status_code == 400

        monkeypatch.setattr(player_api, "GUEST_ADD_INTERVAL_SEC", 0.0)
        for index in range(player_api.GUEST_MAX_PENDING):
            response = client.post(
                "/api/player/queue/entries",
                headers={**public, "X-Nightlight-Owner": owner},
                json={
                    "source": "deezer",
                    "title": f"Titre {index}",
                    "artist": "Artiste",
                    "deezerId": str(index),
                },
            )
            assert response.status_code == 200, response.text
        extra = client.post(
            "/api/player/queue/entries",
            headers={**public, "X-Nightlight-Owner": owner},
            json={"source": "deezer", "title": "Trop", "artist": "A", "deezerId": "99"},
        )
        assert extra.status_code == 429

        bulk = client.post(
            "/api/player/queue/entries/bulk",
            headers={**public, "X-Nightlight-Owner": "autre-appareil"},
            json={
                "entries": [
                    {"source": "deezer", "title": f"Lot {i}", "artist": "A"}
                    for i in range(player_api.GUEST_MAX_BULK + 1)
                ]
            },
        )
        assert bulk.status_code == 400

        long_track = client.post(
            "/api/player/queue/entries",
            headers={**public, "X-Nightlight-Owner": "appareil-long"},
            json={
                "source": "deezer",
                "title": "Mix interminable",
                "artist": "A",
                "durationSec": 1200,
            },
        )
        assert long_track.status_code == 400

        monkeypatch.setattr(player_api, "GUEST_ADD_INTERVAL_SEC", 15.0)
        response = client.post(
            "/api/player/queue/entries",
            headers={**public, "X-Nightlight-Owner": "appareil-rapide"},
            json={"source": "deezer", "title": "Rapide 1", "artist": "A"},
        )
        assert response.status_code == 200
        again = client.post(
            "/api/player/queue/entries",
            headers={**public, "X-Nightlight-Owner": "appareil-rapide"},
            json={"source": "deezer", "title": "Rapide 2", "artist": "A"},
        )
        assert again.status_code == 429


def test_annulation_invite_expire_apres_60_secondes(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    state = manager.add_entry(
        owner_id="appareil",
        source="deezer",
        title="Titre",
        artist="A",
        deezer_id="42",
    )
    entry_id = state["queue"][0]["id"]
    with pytest.raises(ValueError):
        manager.remove_own_entry(entry_id, "appareil", now=entry_id and 1e12)
    assert manager.remove_own_entry(entry_id, "appareil")["queue"] == []


def test_decouverte_ancree_sur_le_theme_et_sans_doublons(tmp_path: Path, monkeypatch) -> None:
    from fastapi import FastAPI

    from server.player import radio, search
    from server.player.api import attach_player_api

    manager, _, _ = build_manager(tmp_path)
    manager.add_entry(
        source="deezer",
        title="Theme",
        artist="Artiste",
        deezer_id="500",
        duration_sec=200,
    )
    entry_id = manager.snapshot()["queue"][0]["id"]
    manager.play_entry(entry_id)
    manager.add_entry(
        source="deezer", title="Déjà là", artist="Voisin", deezer_id="77", duration_sec=180
    )
    monkeypatch.setattr(
        radio,
        "radio_tracks",
        lambda *args, **kwargs: [
            {
                "source": "deezer",
                "title": "Déjà là",
                "artist": "Voisin",
                "album": "Album",
                "duration_sec": 180.0,
                "deezer_id": "77",
                "cover_url": None,
            },
            {
                "source": "deezer",
                "title": "Nouveau",
                "artist": "Voisin",
                "album": "Album",
                "duration_sec": 180.0,
                "deezer_id": "88",
                "cover_url": None,
            },
        ],
    )
    search._DISCOVER_CACHE.clear()
    app = FastAPI()
    attach_player_api(app, manager, "operateur", "invite")
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        payload = client.get("/api/player/discover").json()
        assert payload["theme"]["label"] == "Dans l'esprit de Artiste"
        titles = [track["title"] for track in payload["tracks"]]
        assert titles == ["Nouveau"]


def test_radio_exclut_les_artistes_rejetes(monkeypatch) -> None:
    from server.player import radio

    def fake_get(url: str, timeout: float = 6.0) -> dict[str, Any]:
        if "/track/" in url:
            return {"artist": {"id": 1}, "duration": 200, "explicit_lyrics": False}
        if "/artist/1/top" in url:
            return {
                "data": [
                    {
                        "id": 11,
                        "title": "OK",
                        "artist": {"name": "Artiste"},
                        "duration": 190,
                    },
                    {
                        "id": 12,
                        "title": "Rejeté",
                        "artist": {"name": "Artiste"},
                        "duration": 190,
                    },
                ]
            }
        if "/artist/1/related" in url:
            return {"data": []}
        return {"data": []}

    monkeypatch.setattr(radio, "_get_json", fake_get)
    tracks = radio.radio_tracks("Seed", "Artiste", "10", exclude_artists={"artiste"})
    assert all(track["artist"] != "Artiste" for track in tracks)


def test_ajout_juste_apres_reserve_operateur(tmp_path: Path) -> None:
    from fastapi import FastAPI

    from server.player.api import attach_player_api

    manager, _, _ = build_manager(tmp_path)
    app = FastAPI()
    attach_player_api(app, manager, "operateur", "invite")
    public = {"x-nightlight-public": "1"}
    operator = {**public, "Authorization": "Bearer operateur"}
    guest = {
        **public,
        "Authorization": "Bearer invite",
        "X-Nightlight-Owner": "appareil-lea",
    }
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        first = client.post(
            "/api/player/queue/entries",
            headers=operator,
            json={"source": "deezer", "title": "Premier", "artist": "A", "deezerId": "1"},
        )
        second = client.post(
            "/api/player/queue/entries",
            headers=operator,
            json={"source": "deezer", "title": "Deuxième", "artist": "A", "deezerId": "2"},
        )
        assert first.status_code == 200
        assert second.status_code == 200
        nxt = client.post(
            "/api/player/queue/entries",
            headers=operator,
            json={
                "source": "deezer",
                "title": "Juste après",
                "artist": "A",
                "deezerId": "3",
                "next": True,
            },
        )
        assert nxt.status_code == 200
        assert [entry["title"] for entry in nxt.json()["queue"]] == [
            "Juste après",
            "Premier",
            "Deuxième",
        ]
        refused = client.post(
            "/api/player/queue/entries",
            headers=guest,
            json={
                "source": "deezer",
                "title": "Pas pour invité",
                "artist": "A",
                "deezerId": "4",
                "next": True,
            },
        )
        assert refused.status_code == 403


def test_operateur_liste_bloque_et_vide_les_invites(tmp_path: Path) -> None:
    from fastapi import FastAPI

    from server.player.api import attach_player_api

    manager, _, _ = build_manager(tmp_path)
    app = FastAPI()
    attach_player_api(app, manager, "operateur", "invite")
    public = {"x-nightlight-public": "1"}
    guest_headers = {
        **public,
        "Authorization": "Bearer invite",
        "X-Nightlight-Owner": "appareil-lea",
    }
    operator = {**public, "Authorization": "Bearer operateur"}
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        added = client.post(
            "/api/player/queue/entries",
            headers=guest_headers,
            json={
                "source": "deezer",
                "title": "Léa",
                "artist": "A",
                "deezerId": "1",
                "addedBy": "Léa",
            },
        )
        assert added.status_code == 200
        guests = client.get("/api/player/guests", headers=operator).json()["guests"]
        assert guests[0]["name"] == "Léa"
        assert guests[0]["count"] == 1
        assert guest_headers["Authorization"] != operator["Authorization"]
        blocked = client.post(
            "/api/player/guests/appareil-lea/block",
            headers=operator,
            json={"blocked": True},
        )
        assert blocked.status_code == 200
        refused = client.post(
            "/api/player/queue/entries",
            headers=guest_headers,
            json={"source": "deezer", "title": "Bloqué", "artist": "A", "deezerId": "2"},
        )
        assert refused.status_code == 403
        cleared = client.delete("/api/player/guests/appareil-lea/queue", headers=operator)
        assert cleared.status_code == 200
        assert cleared.json()["queue"] == []


def test_invite_ne_peut_ni_rejeter_ni_lire_les_playlists(tmp_path: Path) -> None:
    from fastapi import FastAPI

    from server.player.api import attach_player_api

    manager, _, _ = build_manager(tmp_path)
    app = FastAPI()
    attach_player_api(app, manager, "operateur", "invite")
    public = {"x-nightlight-public": "1"}
    guest = {**public, "Authorization": "Bearer invite"}
    operator = {**public, "Authorization": "Bearer operateur"}
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        rejected = client.post("/api/player/feedback", headers=guest, json={"artist": "Quelqu'un"})
        assert rejected.status_code == 403
        playlists = client.get("/api/player/playlists", headers=guest)
        assert playlists.status_code == 403
        tracks = client.get("/api/player/playlists/42/tracks", headers=guest)
        assert tracks.status_code == 403
        # L'opérateur garde la main.
        assert client.get("/api/player/playlists", headers=operator).status_code != 403


def test_ajout_autostart_demarre_si_rien_ne_joue(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    app = make_app(manager)
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        response = client.post(
            "/api/player/queue/entries",
            json={
                "source": "deezer",
                "title": "Premier",
                "artist": "Artiste",
                "deezerId": "1",
                "autostart": True,
            },
        )
        assert response.status_code == 200
        state = response.json()
        assert state["current"]["title"] == "Premier"
        assert state["queue"] == []
        assert state["playback"]["status"] == "playing"


def test_invite_autostart_premier_morceau_quota_et_annulation(tmp_path: Path, monkeypatch) -> None:
    from fastapi import FastAPI

    from server.player import api as player_api
    from server.player.api import attach_player_api

    manager, _, _ = build_manager(tmp_path)
    app = FastAPI()
    attach_player_api(app, manager, "operateur", "invite")
    public = {
        "x-nightlight-public": "1",
        "Authorization": "Bearer invite",
        "X-Nightlight-Owner": "appareil-premier",
    }
    monkeypatch.setattr(player_api, "GUEST_ADD_INTERVAL_SEC", 0.0)
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        # L'autostart ne contourne pas la limite de durée des morceaux invités.
        too_long = client.post(
            "/api/player/queue/entries",
            headers=public,
            json={
                "source": "deezer",
                "title": "Trop long",
                "artist": "A",
                "deezerId": "1",
                "durationSec": 1200,
                "autostart": True,
            },
        )
        assert too_long.status_code == 400

        first = client.post(
            "/api/player/queue/entries",
            headers=public,
            json={
                "source": "deezer",
                "title": "Premier invité",
                "artist": "A",
                "deezerId": "2",
                "autostart": True,
            },
        )
        assert first.status_code == 200, first.text
        state = first.json()
        assert state["current"]["title"] == "Premier invité"
        assert state["playback"]["status"] == "playing"
        assert state["queue"] == []
        entry_id = state["current"]["id"]

        # Le morceau courant garde son propriétaire : un autre invité est refusé.
        other = client.delete(
            f"/api/player/queue/entries/{entry_id}/mine",
            headers={**public, "X-Nightlight-Owner": "appareil-autre"},
        )
        assert other.status_code == 403
        # Son propre ajout, même lancé, s'annule dans la fenêtre de 60 s.
        canceled = client.delete(f"/api/player/queue/entries/{entry_id}/mine", headers=public)
        assert canceled.status_code == 200
        assert canceled.json()["current"] is None
        assert canceled.json()["playback"]["status"] == "idle"

        # Un ajout en attente ne peut jamais être retiré par un autre appareil.
        queued = client.post(
            "/api/player/queue/entries",
            headers=public,
            json={"source": "deezer", "title": "En attente", "artist": "A", "deezerId": "3"},
        )
        assert queued.status_code == 200
        queued_id = queued.json()["queue"][0]["id"]
        refused = client.delete(
            f"/api/player/queue/entries/{queued_id}/mine",
            headers={**public, "X-Nightlight-Owner": "appareil-autre"},
        )
        assert refused.status_code == 403

        # Si un morceau a démarré entre-temps, l'autostart est simplement
        # ignoré : le morceau est ajouté en file sans couper la lecture.
        started = client.post(
            "/api/player/queue/entries",
            headers={**public, "X-Nightlight-Owner": "appareil-deux"},
            json={
                "source": "deezer",
                "title": "Deuxième",
                "artist": "A",
                "deezerId": "4",
                "autostart": True,
            },
        )
        assert started.status_code == 200
        assert started.json()["current"]["title"] == "En attente"
        queued = client.post(
            "/api/player/queue/entries",
            headers={**public, "X-Nightlight-Owner": "appareil-trois"},
            json={
                "source": "deezer",
                "title": "Trop tard",
                "artist": "A",
                "deezerId": "5",
                "autostart": True,
            },
        )
        assert queued.status_code == 200
        assert queued.json()["current"]["title"] == "En attente"
        assert any(entry["title"] == "Trop tard" for entry in queued.json()["queue"])


def test_invite_bulk_autostart_premier_morceau(tmp_path: Path, monkeypatch) -> None:
    from fastapi import FastAPI

    from server.player import api as player_api
    from server.player.api import attach_player_api

    manager, _, _ = build_manager(tmp_path)
    app = FastAPI()
    attach_player_api(app, manager, "operateur", "invite")
    headers = {
        "x-nightlight-public": "1",
        "Authorization": "Bearer invite",
        "X-Nightlight-Owner": "appareil-bulk",
    }
    monkeypatch.setattr(player_api, "GUEST_ADD_INTERVAL_SEC", 0.0)
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        bulk = client.post(
            "/api/player/queue/entries/bulk",
            headers=headers,
            json={
                "entries": [
                    {"source": "deezer", "title": "Lot 1", "artist": "A"},
                    {"source": "deezer", "title": "Lot 2", "artist": "A"},
                ],
                "autostart": True,
            },
        )
        assert bulk.status_code == 200, bulk.text
        state = bulk.json()
        assert state["current"]["title"] in {"Lot 1", "Lot 2"}
        assert len(state["queue"]) == 1
        # play et replace restent réservés à l'opérateur.
        for body in (
            {
                "entries": [{"source": "deezer", "title": "Lot 3", "artist": "A"}],
                "play": True,
            },
            {
                "entries": [{"source": "deezer", "title": "Lot 4", "artist": "A"}],
                "replace": True,
            },
        ):
            refused = client.post("/api/player/queue/entries/bulk", headers=headers, json=body)
            assert refused.status_code == 403


def test_invite_cover_url_validee(tmp_path: Path, monkeypatch) -> None:
    from fastapi import FastAPI

    from server.player import api as player_api
    from server.player.api import attach_player_api

    manager, _, _ = build_manager(tmp_path)
    app = FastAPI()
    attach_player_api(app, manager, "operateur", "invite")
    headers = {
        "x-nightlight-public": "1",
        "Authorization": "Bearer invite",
        "X-Nightlight-Owner": "appareil-cover",
    }
    monkeypatch.setattr(player_api, "GUEST_ADD_INTERVAL_SEC", 0.0)
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        bad_host = client.post(
            "/api/player/queue/entries",
            headers=headers,
            json={
                "source": "deezer",
                "title": "Mauvaise pochette",
                "artist": "A",
                "coverUrl": "https://evil.example/cover.jpg",
            },
        )
        assert bad_host.status_code == 400
        traversal = client.post(
            "/api/player/queue/entries",
            headers=headers,
            json={
                "source": "library",
                "path": "a.mp3",
                "title": "Traversée",
                "coverUrl": "/api/library/cover?path=../secret.mp3",
            },
        )
        assert traversal.status_code == 400
        proxied = client.post(
            "/api/player/queue/entries",
            headers=headers,
            json={
                "source": "deezer",
                "title": "Bonne pochette",
                "artist": "A",
                "coverUrl": (
                    "https://e-cdns-images.dzcdn.net/images/cover/abc/264x264-000000-80-0-0.jpg"
                ),
            },
        )
        assert proxied.status_code == 200, proxied.text
        cover_url = proxied.json()["queue"][0]["coverUrl"]
        assert cover_url.startswith("/api/player/cover?url=")


def test_pause_utilisateur_persistee_et_reprise_suivante(tmp_path: Path) -> None:
    manager, _, _ = build_manager(tmp_path)
    state = manager.add_entry(
        source="deezer", title="Titre", artist="A", deezer_id="1", duration_sec=200
    )
    state = manager.play_entry(state["queue"][0]["id"])
    assert state["playback"]["pausedByUser"] is False
    manager.set_paused(True)
    assert manager.snapshot()["playback"]["pausedByUser"] is True
    reloaded = type(manager)(manager.settings, manager.state)
    assert reloaded.snapshot()["playback"]["status"] == "paused"
    assert reloaded.snapshot()["playback"]["pausedByUser"] is True
