"""Le contexte HTTPS du serveur doit porter des autorités chargeables.

Le binaire empaqueté n'a pas les chemins CA du système : sans le bundle de
certifi, chaque appel HTTPS sortant échoue en CERTIFICATE_VERIFY_FAILED, et les
paroles LRCLIB ne remontent jamais.
"""

from __future__ import annotations

from server.tls import ssl_context


def test_le_contexte_charge_les_autorites_embarquees() -> None:
    context = ssl_context()
    assert context.verify_mode.name == "CERT_REQUIRED"
    assert context.check_hostname is True
    assert len(context.get_ca_certs()) > 50
