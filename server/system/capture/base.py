"""Contrat commun des fournisseurs de capture audio système."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Protocol, runtime_checkable


@dataclass
class AudioLevel:
    active: bool = False
    available: bool = False
    state: str = "inactive"  # inactive, starting, active, silent, error
    rms: float = 0.0
    energy: float = 0.0
    bass: float = 0.0
    mid: float = 0.0
    high: float = 0.0
    transient: float = 0.0
    source: str = ""
    error: str = ""
    updated_at: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@runtime_checkable
class CaptureProvider(Protocol):
    """Capture du niveau audio système, avec comptage de références.

    `acquire()` et `release()` encadrent chaque flux SSE : plusieurs clients
    partagent la même capture, qui s'arrête quand le dernier se déconnecte.
    """

    name: str

    def available(self) -> bool: ...

    def detail(self) -> str: ...

    def acquire(self) -> None: ...

    def release(self) -> None: ...

    def level(self) -> AudioLevel: ...
