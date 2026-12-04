"""Sessions : le dossier créé pour un job est nettoyé même sans audio possédé."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from server.store import SessionStore


def test_drop_supprime_le_dossier_de_session(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "night-light-sessions", ttl_sec=60)
    job = store.create("morceau", 0)
    assert job.session_dir is not None
    session_dir = job.session_dir
    source = tmp_path / "source.mp3"
    source.write_bytes(b"x")
    job.audio_path = source
    job.owns_audio = False

    store.drop(job.id)
    assert not session_dir.exists()
    assert source.exists()


def test_purge_expired_supprime_les_sessions(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "night-light-sessions", ttl_sec=0.01)
    job = store.create("morceau", 0)
    assert job.session_dir is not None
    session_dir = job.session_dir
    source = tmp_path / "source.mp3"
    source.write_bytes(b"x")
    job.audio_path = source
    job.owns_audio = False
    job.created_at -= 120

    store.purge_expired()
    assert not session_dir.exists()
    assert source.exists()
