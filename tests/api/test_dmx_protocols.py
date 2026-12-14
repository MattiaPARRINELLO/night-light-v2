"""Ouverture de la sortie Open DMX, sans câble réel.

Ces tests couvrent le repli direct : sur certains noyaux, pyserial n'arrive pas
à régler 250 000 bauds (glibc refuse BOTHER dans `tcsetattr`) alors que le
pilote l'accepte. L'ouverture doit alors passer par l'ioctl TCSETS2 plutôt que
d'échouer, sinon la salle reste éteinte sans raison matérielle.
"""

from __future__ import annotations

from typing import Any

import pytest

from server.dmx import protocols


class FakePort:
    """Port pyserial enregistreur."""

    def __init__(self) -> None:
        self.written = b""
        self.breaks: list[bool] = []
        self.closed = False

    def write(self, payload: bytes) -> None:
        self.written += payload

    @property
    def break_condition(self) -> bool:
        return self.breaks[-1] if self.breaks else False

    @break_condition.setter
    def break_condition(self, value: bool) -> None:
        self.breaks.append(value)

    def close(self) -> None:
        self.closed = True


class FakeSerial:
    """Module pyserial minimal, avec une erreur d'ouverture programmable."""

    def __init__(self, error: Exception | None = None) -> None:
        self.port = FakePort()
        self.error = error

    def Serial(self, *_args: Any, **_kwargs: Any) -> FakePort:  # noqa: N802 - nom pyserial
        if self.error is not None:
            raise self.error
        return self.port


class FakeWriter:
    """Écriture factice, pour observer le repli sans toucher au noyau."""

    def __init__(self) -> None:
        self.payloads: list[bytes] = []
        self.closed = False

    def send(self, payload: bytes) -> None:
        self.payloads.append(payload)

    def close(self) -> None:
        self.closed = True


def test_serial_writer_envoie_break_et_octet_de_depart() -> None:
    serial = FakeSerial()
    writer = protocols.open_serial(serial, "/dev/ttyUSB0")

    writer.send(b"\x00" + bytes([1, 2, 3]))
    writer.close()

    assert serial.port.written == b"\x00\x01\x02\x03"
    assert serial.port.breaks == [True, False]
    assert serial.port.closed is True


def test_repli_direct_quand_pyserial_refuse_le_debit(monkeypatch: pytest.MonkeyPatch) -> None:
    ecrit = FakeWriter()

    def ouvrir(device: str, cause: Exception) -> protocols.Writer:
        assert device == "/dev/ttyUSB0"
        assert isinstance(cause, ValueError)
        return ecrit

    monkeypatch.setattr(protocols, "open_direct", ouvrir)

    writer = protocols.open_serial(FakeSerial(ValueError("EINVAL")), "/dev/ttyUSB0")

    assert writer is ecrit


def test_sortie_signale_un_echec_d_ecriture(monkeypatch: pytest.MonkeyPatch) -> None:
    def ouvrir(_device: str, _cause: Exception) -> protocols.Writer:
        raise protocols.DmxUnavailable("aucun port")

    monkeypatch.setattr(protocols, "open_direct", ouvrir)

    with pytest.raises(protocols.DmxUnavailable):
        protocols.open_serial(FakeSerial(ValueError("EINVAL")), "/dev/ttyUSB0")


def test_controle_bytes_accepte_les_deux_formes() -> None:
    assert protocols._control_bytes([3, 28, 127]) == bytes([3, 28, 127])
    assert protocols._control_bytes([b"\x03", b"\x1c", b"\x7f"]) == bytes([3, 28, 127])
    assert protocols._control_bytes(bytes([3, 28, 127])) == bytes([3, 28, 127])


def test_sortie_ferme_apres_une_ecriture_ratee() -> None:
    class Casse(FakeWriter):
        def send(self, payload: bytes) -> None:
            raise OSError("câble débranché")

    sortie = protocols.OpenDmxOutput("/dev/ttyUSB0")
    sortie._writer = Casse()

    sortie.send(bytes(4))

    assert sortie.is_open is False
    assert "câble débranché" in sortie.error
