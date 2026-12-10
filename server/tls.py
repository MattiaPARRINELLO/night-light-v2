"""Contexte TLS des appels HTTP sortants du serveur.

Le binaire empaqueté (PyInstaller) ne trouve pas les autorités de certification
du système : `ssl.create_default_context()` pointe vers des chemins absents de
l'environnement figé, et toute requête HTTPS échoue en
`CERTIFICATE_VERIFY_FAILED`. `certifi` est embarqué avec son bundle, comme pour
httpx, qui s'en sert déjà. C'est lui qui doit fournir les autorités, partout où
le serveur ouvre une connexion avec `urllib`.
"""

from __future__ import annotations

import ssl


def ssl_context() -> ssl.SSLContext:
    """Contexte HTTPS avec les autorités embarquées, ou celui du système."""
    try:
        import certifi
    except ImportError:
        return ssl.create_default_context()
    try:
        return ssl.create_default_context(cafile=certifi.where())
    except (OSError, ssl.SSLError):
        return ssl.create_default_context()
