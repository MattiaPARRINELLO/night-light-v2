"""Verrou d'instance unique, portable et fondé sur un fichier PID.

Le verrou est l'existence atomique du fichier (`O_CREAT | O_EXCL`), disponible
sur tous les systèmes. Un fichier laissé par un processus mort est reconnu
comme périmé puis remplacé, sans dépendre de `fcntl` ni de `portalocker`.
"""

from __future__ import annotations

import json
import logging
import os
import time
from contextlib import suppress
from pathlib import Path

_LOGGER = logging.getLogger("night-light.instance")


class AlreadyRunning(RuntimeError):
    """Une instance vit déjà et tient le verrou."""

    def __init__(self, pid: int | None, path: Path) -> None:
        self.pid = pid
        self.path = path
        if pid is not None:
            message = f"Night Light tourne déjà (PID {pid}, verrou {path})."
        else:
            message = f"Night Light tourne déjà (verrou {path})."
        super().__init__(message)


def process_alive(pid: int) -> bool:
    """Vrai si le processus existe encore, sans envoyer de signal réel."""
    if pid <= 0:
        return False
    if os.name == "nt":
        try:
            import ctypes

            kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
            handle = kernel32.OpenProcess(0x1000, False, pid)
            if not handle:
                return False
            kernel32.CloseHandle(handle)
            return True
        except (AttributeError, OSError):
            return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        # Le processus existe mais appartient à un autre utilisateur.
        return True
    except OSError:
        return False
    return True


class InstanceLock:
    """Verrou exclusif : un seul Night Light par profil utilisateur."""

    def __init__(self, path: str | os.PathLike[str]) -> None:
        self.path = Path(path)
        self.pid = os.getpid()
        self._held = False

    def _read_pid(self) -> int | None:
        try:
            payload = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError, ValueError):
            return None
        pid = payload.get("pid") if isinstance(payload, dict) else None
        return pid if isinstance(pid, int) else None

    def acquire(self) -> InstanceLock:
        """Prend le verrou, ou lève `AlreadyRunning` si une instance vit."""
        self.path.parent.mkdir(parents=True, exist_ok=True)
        for _attempt in range(2):
            try:
                descriptor = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
            except FileExistsError:
                pid = self._read_pid()
                if pid == os.getpid():
                    # Même processus : notre propre verrou ou un doublon local.
                    raise AlreadyRunning(pid, self.path) from None
                if pid is not None and process_alive(pid):
                    raise AlreadyRunning(pid, self.path) from None
                _LOGGER.info("Verrou périmé retiré · %s", self.path)
                with suppress(OSError):
                    self.path.unlink()
                continue
            payload = json.dumps({"pid": self.pid, "startedAt": time.time()}, ensure_ascii=False)
            try:
                os.write(descriptor, payload.encode("utf-8"))
            finally:
                os.close(descriptor)
            self._held = True
            return self
        raise AlreadyRunning(self._read_pid(), self.path)

    def release(self) -> None:
        """Retire le verrou s'il nous appartient encore."""
        if not self._held:
            return
        self._held = False
        if self._read_pid() == self.pid:
            with suppress(OSError):
                self.path.unlink()

    def __enter__(self) -> InstanceLock:
        return self.acquire()

    def __exit__(self, *_: object) -> None:
        self.release()
