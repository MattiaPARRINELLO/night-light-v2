"""Sorties DMX et détection du matériel.

Rien n'est importé au chargement du module : chaque sortie charge sa
bibliothèque au moment de l'ouverture. Une machine sans `pyserial` doit
pouvoir importer le serveur et répondre, quitte à afficher une erreur claire
dans le statut.
"""

from __future__ import annotations

import contextlib
import os
import struct
import time
from collections.abc import Iterable
from typing import Any, Protocol

# Open DMX : 250 kbaud, 8 bits, sans parité, 2 bits de stop. Le break de
# 110 µs marque le début de trame pour les interfaces FTDI.
DMX_BAUDRATE = 250000
DMX_BREAK_SEC = 0.00011
START_CODE = b"\x00"

# Repli direct quand pyserial n'arrive pas à régler 250 000 bauds : glibc
# refuse la vitesse dans `tcsetattr` (EINVAL, BOTHER inconnu de sa table) alors
# que le pilote FTDI l'accepte. L'ioctl TCSETS2 passe, lui, à condition de
# sélectionner BOTHER dans les bits de débit.
TCSETS2 = 0x402C542B
BOTHER = 0x1000
CBAUD = 0x100F
TIOCSBRK = 0x5427
TIOCCBRK = 0x5428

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


class Writer(Protocol):
    """Écriture d'une trame complète (octet de départ inclus)."""

    def send(self, payload: bytes) -> None: ...

    def close(self) -> None: ...


class SerialWriter:
    """Écriture par pyserial, avec le break matériel de l'interface."""

    def __init__(self, port: Any) -> None:
        self._port = port

    def send(self, payload: bytes) -> None:
        port = self._port
        port.break_condition = True
        time.sleep(DMX_BREAK_SEC)
        port.break_condition = False
        port.write(payload)

    def close(self) -> None:
        with contextlib.suppress(Exception):
            self._port.close()


class DirectWriter:
    """Écriture directe sur un descripteur, quand pyserial échoue sur le débit."""

    def __init__(self, fd: int) -> None:
        self._fd = fd

    def send(self, payload: bytes) -> None:
        import fcntl

        fcntl.ioctl(self._fd, TIOCSBRK)
        time.sleep(DMX_BREAK_SEC)
        fcntl.ioctl(self._fd, TIOCCBRK)
        os.write(self._fd, payload)

    def close(self) -> None:
        with contextlib.suppress(OSError):
            os.close(self._fd)


def _control_bytes(cc: Iterable[Any]) -> bytes:
    """Ramène `c_cc` à 19 octets.

    Selon le build de Python, `tcgetattr` rend une suite d'entiers ou une suite
    d'octets d'un seul caractère : on accepte les deux formes.
    """
    return bytes(item if isinstance(item, int) else item[0] for item in list(cc)[:19])


def _configure_direct(fd: int) -> None:
    """Applique 250 000 bauds, 8 bits, sans parité, 2 bits de stop, sans écho."""
    import fcntl
    import termios

    _, _, cflag, _, _, _, cc = termios.tcgetattr(fd)
    cflag &= ~(termios.CSIZE | termios.PARENB | termios.PARODD | termios.CSTOPB)
    cflag |= termios.CS8 | termios.CSTOPB | termios.CLOCAL | termios.CREAD
    cflag = (cflag & ~CBAUD) | BOTHER
    # iflag et oflag à zéro : mode brut, ni traduction de fin de ligne ni
    # contrôle de flux, sinon les octets DMX seraient altérés en sortie.
    packed = (
        struct.pack("IIII", 0, 0, cflag, 0)
        + struct.pack("B", 0)
        + _control_bytes(cc)
        + struct.pack("II", DMX_BAUDRATE, DMX_BAUDRATE)
    )
    fcntl.ioctl(fd, TCSETS2, packed)


def open_direct(device: str, cause: Exception) -> Writer:
    """Ouvre le port sans pyserial, ou explique pourquoi les deux voies échouent."""
    message = f"ouverture de {device} impossible : {cause}"
    fd: int | None = None
    try:
        fd = os.open(device, os.O_RDWR | os.O_NOCTTY)
        _configure_direct(fd)
    except Exception as exc:  # noqa: BLE001 - import, ioctl ou noyau trop vieux
        if fd is not None:
            with contextlib.suppress(OSError):
                os.close(fd)
        raise DmxUnavailable(f"{message} ; réglage direct refusé : {exc}") from cause
    return DirectWriter(fd)


def open_serial(serial: Any, device: str) -> Writer:
    """Ouvre via pyserial, en se rabattant sur le réglage direct si besoin."""
    try:
        port = serial.Serial(
            device,
            baudrate=DMX_BAUDRATE,
            bytesize=8,
            parity="N",
            stopbits=2,
            timeout=0.1,
        )
    except Exception as exc:  # noqa: BLE001 - pyserial lève des types variés
        return open_direct(device, exc)
    return SerialWriter(port)


class OpenDmxOutput:
    """Interface Open DMX (FTDI), qui ne rafraîchit pas toute seule."""

    name = "open-dmx"

    def __init__(self, device: str) -> None:
        self.device = device
        self.error = ""
        self._writer: Writer | None = None

    @property
    def is_open(self) -> bool:
        return self._writer is not None

    def open(self) -> None:
        serial = _load_serial()
        self.error = ""
        self._writer = open_serial(serial, self.device)

    def send(self, frame: bytes) -> None:
        # Ne jamais lever : une erreur d'écriture ferme la sortie et laisse la
        # boucle serveur vivante, qui constatera l'échec via `error`.
        writer = self._writer
        if writer is None:
            return
        try:
            writer.send(START_CODE + frame)
        except Exception as exc:  # noqa: BLE001 - types variés côté port
            self.error = f"écriture impossible : {exc}"
            self.close()

    def close(self) -> None:
        writer = self._writer
        self._writer = None
        if writer is None:
            return
        # Fermer ne doit jamais bloquer l'arrêt, même si le port a disparu.
        with contextlib.suppress(Exception):
            writer.close()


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
