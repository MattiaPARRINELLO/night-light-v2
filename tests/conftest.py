"""Conventions de plateforme de la suite de tests.

Les marqueurs `linux`, `windows` et `macos` déclarent qu'un test ne peut
s'exécuter que sur cette plateforme. Ce fichier les applique pour de vrai : un
test marqué mais oublié d'un `skipif` est ignoré ailleurs, au lieu d'échouer
avec un faux négatif. Le marqueur ne dispense pas d'écrire le `skipif` (il
documente la raison près du test), mais il sert de filet de sécurité.

La CI exécute toute la suite sur les trois systèmes : ces sauts ne cachent donc
jamais un test qui ne tournerait nulle part.
"""

from __future__ import annotations

import sys

import pytest

PLATEFORME_MARQUEURS = {
    "linux": "linux",
    "windows": "win32",
    "macos": "darwin",
}


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    """Saute les tests dont le marqueur de plateforme ne correspond pas à l'OS."""
    plateforme = sys.platform
    for item in items:
        for marqueur, attendu in PLATEFORME_MARQUEURS.items():
            if item.get_closest_marker(marqueur) is None:
                continue
            if plateforme.startswith(attendu):
                break
            raison = f"test {marqueur} : hors {marqueur} ({plateforme})"
            item.add_marker(pytest.mark.skip(reason=raison))
            break
