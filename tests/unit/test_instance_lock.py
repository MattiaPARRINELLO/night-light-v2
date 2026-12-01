"""Verrou d'instance unique : exclusif, portable et tolérant aux verrous périmés."""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from server import instance
from server.instance import AlreadyRunning, InstanceLock


def test_un_seul_verrou_a_la_fois(tmp_path: Path) -> None:
    path = tmp_path / "instance.lock"
    premier = InstanceLock(path).acquire()
    try:
        with pytest.raises(AlreadyRunning) as erreur:
            InstanceLock(path).acquire()
        assert erreur.value.pid == os.getpid()
    finally:
        premier.release()
    assert not path.exists()


def test_verrou_perime_repris(tmp_path: Path, monkeypatch) -> None:
    path = tmp_path / "instance.lock"
    path.write_text(json.dumps({"pid": 424242}), encoding="utf-8")
    monkeypatch.setattr(instance, "process_alive", lambda _pid: False)

    verrou = InstanceLock(path).acquire()
    try:
        assert json.loads(path.read_text(encoding="utf-8"))["pid"] == os.getpid()
    finally:
        verrou.release()
    assert not path.exists()


def test_processus_vivant_refuse(tmp_path: Path, monkeypatch) -> None:
    path = tmp_path / "instance.lock"
    path.write_text(json.dumps({"pid": 424242}), encoding="utf-8")
    monkeypatch.setattr(instance, "process_alive", lambda _pid: True)

    with pytest.raises(AlreadyRunning):
        InstanceLock(path).acquire()


def test_fichier_corrompu_traite_comme_perime(tmp_path: Path) -> None:
    path = tmp_path / "instance.lock"
    path.write_text("pas du json", encoding="utf-8")
    verrou = InstanceLock(path).acquire()
    verrou.release()
