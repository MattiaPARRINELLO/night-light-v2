"""Sorties DMX et détection du matériel.

Rien n'est importé au chargement du module : chaque sortie charge sa
bibliothèque au moment de l'ouverture. Une machine sans `pyserial` doit
pouvoir importer le serveur et répondre, quitte à afficher une erreur claire
dans le statut.
"""

from __future__ import annotations

import contextlib
import time
from typing import Any, Protocol

# Open DMX : 250 kbaud, 8 bits, sans parité, 2 bits de stop. Le break de
# 110 µs marque le début de trame pour les interfaces FTDI.
DMX_BAUDRATE = 250000
DMX_BREAK_SEC = 0.00011
START_CODE = b"\x00"

FTDI_VID = 0x0403
CH340_VID = 0x1A86

MESSAGE_NO_SERIAL = "pyserial absent, installer l'extra dmx"
MESSAGE_NO_FTDI = "aucune interface FTDI détectée"
MESSAGE_CH340 = "chipset CH340 non pris en charge"


class DmxUnavailable(RuntimeError):
    """Matériel ou bibliothèque DMX indisponible."""


class DmxOutput(Protocol):
    """Sortie capable d'écrire un univers complet."""

    name: str

    def open(self) -> None: ...

    def send(self, frame: bytes) -> None: ...

    def close(self) -> None: ...


def _load_serial() -> Any:
    """Import paresseux de pyserial, avec un message actionnable s'il manque."""
    try:
        import serial
        import serial.tools.list_ports
    except ImportError as exc:
        raise DmxUnavailable(MESSAGE_NO_SERIAL) from exc
    return serial


class OpenDmxOutput:
    """Interface Open DMX (FTDI), qui ne rafraîchit pas toute seule."""

    name = "open-dmx"

    def __init__(self, device: str) -> None:
        self.device = device
        self.error = ""
        self._serial: Any | None = None

    @property
    def is_open(self) -> bool:
        return self._serial is not None

    def open(self) -> None:
        serial = _load_serial()
        try:
            self._serial = serial.Serial(
                self.device,
                baudrate=DMX_BAUDRATE,
                bytesize=8,
                parity="N",
                stopbits=2,
                timeout=0.1,
            )
        except Exception as exc:  # noqa: BLE001 - pyserial lève des types variés
            raise DmxUnavailable(f"ouverture de {self.device} impossible : {exc}") from exc
        self.error = ""

    def send(self, frame: bytes) -> None:
        # Ne jamais lever : une erreur d'écriture ferme la sortie et laisse la
        # boucle serveur vivante, qui constatera l'échec via `error`.
        serial = self._serial
        if serial is None:
            return
        try:
            serial.break_condition = True
            time.sleep(DMX_BREAK_SEC)
            serial.break_condition = False
            serial.write(START_CODE + frame)
        except Exception as exc:  # noqa: BLE001 - voir commentaire ci-dessus
            self.error = f"écriture impossible : {exc}"
            self.close()

    def close(self) -> None:
        serial = self._serial
        self._serial = None
        if serial is None:
            return
        # Fermer ne doit jamais bloquer l'arrêt, même si le port a disparu.
        with contextlib.suppress(Exception):
            serial.close()


class UdmxOutput:
    """Interface uDMX via `pyudmx`, chargée seulement à l'ouverture."""

    name = "udmx"

    def __init__(self, device: str) -> None:
        self.device = device
        self.error = ""
        self._device: Any | None = None

    @property
    def is_open(self) -> bool:
        return self._device is not None

    def open(self) -> None:
        try:
            import pyudmx
        except ImportError as exc:
            raise DmxUnavailable("pyudmx absent, installer l'extra dmx-udmx") from exc
        try:
            device = pyudmx.uDMXDevice()
            device.open()
        except Exception as exc:  # noqa: BLE001 - erreur USB ou pilote
            raise DmxUnavailable(f"ouverture uDMX impossible : {exc}") from exc
        self._device = device
        self.error = ""

    def send(self, frame: bytes) -> None:
        device = self._device
        if device is None:
            return
        try:
            device.send_multi_value(frame)
        except Exception as exc:  # noqa: BLE001 - voir OpenDmxOutput.send
            self.error = f"écriture impossible : {exc}"
            self.close()

    def close(self) -> None:
        device = self._device
        self._device = None
        if device is None:
            return
        # Voir OpenDmxOutput.close : un arrêt ne dépend pas du pilote USB.
        with contextlib.suppress(Exception):
            device.close()


def detect_device() -> str | None:
    """Renvoie un chemin de port pour une interface FTDI, ou None."""
    serial = _load_serial()
    ports = list(serial.tools.list_ports.comports())
    for port in ports:
        if getattr(port, "vid", None) == FTDI_VID:
            return str(port.device)
    # Un CH340 est un faux ami : il ressemble à un port série mais ne parle pas
    # DMX de façon fiable. Mieux vaut le dire que d'ouvrir une sortie muette.
    if any(getattr(port, "vid", None) == CH340_VID for port in ports):
        raise DmxUnavailable(MESSAGE_CH340)
    return None


def make_output(protocol: str, device: str) -> DmxOutput:
    """Lève DmxUnavailable avec un message clair si le matériel ou la lib manque."""
    normalized = protocol.strip().lower()
    target = device.strip()
    if not target:
        detected = detect_device()
        if detected is None:
            raise DmxUnavailable(MESSAGE_NO_FTDI)
        target = detected

    if normalized == "open-dmx":
        return OpenDmxOutput(target)
    if normalized == "udmx":
        return UdmxOutput(target)
    raise DmxUnavailable(f"protocole inconnu : {protocol}")
