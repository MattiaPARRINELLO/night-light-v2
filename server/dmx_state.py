"""Persistance du setup DMX : patch, presets et preset actif.

Ces valeurs vivaient dans le `localStorage` du navigateur. Or le lanceur ouvre
Chrome avec un profil temporaire, supprimé à la fermeture, sur un port aléatoire :
chaque lancement repartait donc d'un setup vide. Elles vivent désormais dans le
dossier de données, comme les réglages et les secrets, indépendamment du
navigateur, du port et des mises à jour.

Le fichier contient ce que le client a écrit, sans interprétation : le patch est
validé côté navigateur (`validatePatch`). Le serveur garantit seulement la forme
(un objet `patch`, une liste `presets`, un objet ou `null` `active`) et une
taille bornée.
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
import time
from contextlib import suppress
from pathlib import Path
from typing import Any

_LOGGER = logging.getLogger("night-light")

#: Nom du fichier dans le dossier de données.
STATE_FILE_NAME = "dmx-state.json"
#: Un patch de salle tient largement sous cette taille ; au-delà, on refuse.
MAX_BYTES = 256 * 1024
_PARTS = ("patch", "presets", "active")


class DmxStateError(ValueError):
    """Requête de persistance invalide."""


class DmxStateStore:
    """Lecture et écriture atomiques du setup DMX."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.Lock()

    def read(self) -> dict[str, Any]:
        """État enregistré, ou objet vide s'il n'y a encore rien."""
        try:
            text = self.path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            return {}
        try:
            payload = json.loads(text)
        except (json.JSONDecodeError, ValueError):
            _LOGGER.warning("Setup DMX illisible, ignoré · %s", self.path)
            return {}
        if not isinstance(payload, dict):
            _LOGGER.warning("Setup DMX inattendu, objet JSON attendu · %s", self.path)
            return {}
        state = {key: payload[key] for key in _PARTS if key in payload}
        updated_at = payload.get("updatedAt")
        if isinstance(updated_at, int) and updated_at > 0:
            state["updatedAt"] = updated_at
        return state

    def merge(self, partial: dict[str, Any]) -> dict[str, Any]:
        """Fusionne les champs fournis, puis écrit le tout de façon atomique."""
        updates = {key: partial[key] for key in _PARTS if key in partial}
        if not updates:
            raise DmxStateError("aucun champ DMX à enregistrer : patch, presets ou active")
        _validate(updates)
        with self._lock:
            current = self.read()
            current.update(updates)
            previous = current.get("updatedAt")
            stamp = max(
                int(time.time() * 1000),
                previous + 1 if isinstance(previous, int) else 0,
            )
            current["updatedAt"] = stamp
            _validate(current)
            self._write(current)
        return current

    def _write(self, payload: dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        text = json.dumps(payload, ensure_ascii=False, indent=2)
        if len(text.encode("utf-8")) > MAX_BYTES:
            raise DmxStateError("setup DMX trop volumineux")
        descriptor, temporary = tempfile.mkstemp(
            dir=self.path.parent, prefix=".dmx-", suffix=".json"
        )
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                handle.write(text)
            os.replace(temporary, self.path)
        except OSError as error:
            with suppress(OSError):
                os.unlink(temporary)
            raise DmxStateError(f"écriture du setup DMX impossible : {error}") from error


def _validate(values: dict[str, Any]) -> None:
    """Forme minimale : le contenu reste la propriété du client.

    Un `null` explicite n'est accepté que pour `active`, le seul champ dont
    l'absence a un sens (« plus d'effet en cours »). Effacer un patch ou une
    liste de presets passe par une valeur vide, jamais par `null`.
    """
    if "patch" in values and not isinstance(values["patch"], dict):
        raise DmxStateError("patch doit être un objet JSON")
    if "presets" in values and (
        not isinstance(values["presets"], list)
        or any(not isinstance(item, dict) for item in values["presets"])
    ):
        raise DmxStateError("presets doit être une liste d'objets JSON")
    active = values.get("active")
    if "active" in values and active is not None and not isinstance(active, dict):
        raise DmxStateError("active doit être un objet JSON ou null")
