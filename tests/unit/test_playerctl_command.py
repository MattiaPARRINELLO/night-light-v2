"""Commande playerctl injectée : liste JSON portable, chaîne en repli."""

from __future__ import annotations

import json

from server import mpris


def test_commande_json_preserve_les_chemins_windows(monkeypatch) -> None:
    commande = [
        r"C:\Program Files\Python\python.exe",
        r"C:\Users\John Doe\night-light\tests\support\fake_playerctl.py",
    ]
    monkeypatch.setenv(mpris.PLAYERCTL_ENV, json.dumps(commande))
    assert mpris.playerctl_command() == commande


def test_commande_par_defaut(monkeypatch) -> None:
    monkeypatch.delenv(mpris.PLAYERCTL_ENV, raising=False)
    assert mpris.playerctl_command() == ["playerctl"]


def test_chaine_simple_reste_acceptee(monkeypatch) -> None:
    monkeypatch.setenv(mpris.PLAYERCTL_ENV, "playerctl")
    assert mpris.playerctl_command() == ["playerctl"]
