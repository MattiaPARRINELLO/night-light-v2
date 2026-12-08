"""Accès à la télécommande depuis le réseau local.

Le serveur n'a aucune authentification générale : il ne doit écouter que sur la
boucle locale. La télécommande est le seul point d'entrée ouvert aux autres
appareils de la salle, et elle exige un jeton de session.

Règles :

- un client loopback (le tableau de bord et l'écran de show sur la même
  machine) reste autorisé sans jeton ;
- un client du réseau local doit présenter le jeton pour ouvrir le canal de
  contrôle ;
- le jeton est généré au démarrage s'il n'est pas fourni par
  `NIGHTLIGHT_REMOTE_TOKEN`, vit uniquement en mémoire et n'est jamais
  journalisé ni renvoyé par `/api/health` ou `/api/diagnostic` ;
- le QR n'est proposé que si une adresse LAN réellement joignable existe.
"""

from __future__ import annotations

import ipaddress
import os
import secrets
import socket
from io import BytesIO
from typing import Any

import segno
from fastapi import FastAPI, Query, Request
from fastapi.responses import JSONResponse, Response

# Adresses de documentation (TEST-NET-1) : aucun paquet n'est envoyé par un
# `connect` UDP, on ne fait que laisser le noyau choisir l'interface de sortie.
_PROBE_ADDRESS = "192.0.2.1"
_PROBE_PORT = 9
_PROBE_TIMEOUT_SEC = 0.25

# Jeton de session : 32 octets d'entropie, adapté à un usage local.
_TOKEN_BYTES = 32


def generate_remote_token(configured: str | None) -> str:
    """Réutilise le jeton fourni, sinon en génère un pour la session.

    Le jeton n'est jamais écrit sur disque : il ne survit pas au redémarrage,
    comme un mot de passe de session.
    """
    token = (configured or "").strip()
    return token or secrets.token_urlsafe(_TOKEN_BYTES)


def _parse_ip(host: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    text = host.strip().strip("[]").lower()
    if text == "localhost":
        return ipaddress.ip_address("127.0.0.1")
    try:
        address = ipaddress.ip_address(text)
    except ValueError:
        return None
    # Un serveur qui écoute en IPv6 présente les clients IPv4 sous la forme
    # `::ffff:192.168.1.20` : on les ramène à leur adresse d'origine.
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        return address.ipv4_mapped
    return address


def is_loopback_address(host: str | None) -> bool:
    """Vrai si l'adresse est la boucle locale (IPv4, IPv6 ou `localhost`)."""
    if host is None:
        return False
    address = _parse_ip(host)
    return address is not None and address.is_loopback


def is_local_network_address(host: str | None) -> bool:
    """Vrai si l'adresse appartient au réseau local (jamais Internet).

    Le contrôle est refusé à une adresse publique, même avec le bon jeton :
    le mode LAN reste ainsi limité à la salle, quoi qu'il arrive au pare-feu.
    """
    if host is None:
        return False
    address = _parse_ip(host)
    if address is None:
        return False
    return address.is_loopback or address.is_private or address.is_link_local


def is_usable_lan_address(address: str) -> bool:
    """Vrai pour une IPv4 privée joignable depuis un téléphone de la salle."""
    try:
        parsed = ipaddress.ip_address(address)
    except ValueError:
        return False
    if parsed.version != 4:
        return False
    return not (
        parsed.is_loopback
        or parsed.is_unspecified
        or parsed.is_link_local
        or parsed.is_multicast
        or parsed.is_reserved
        or not parsed.is_private
    )


def effective_client_host(direct: str | None, forwarded: str | None) -> str | None:
    """Adresse réelle derrière le proxy local, sans croire un en-tête usurpé.

    Vite écoute sur le réseau en mode `dev:lan` et relaie `/api` depuis la
    boucle locale : sans `X-Forwarded-For`, le serveur prendrait un téléphone
    pour localhost. L'en-tête n'est lu que lorsque le pair direct est lui-même
    la boucle locale ; un client distant ne peut donc pas le falsifier.
    """
    if is_loopback_address(direct) and forwarded:
        first = forwarded.split(",", 1)[0].strip()
        if first:
            return first
    return direct


def _probe_default_route() -> str | None:
    """Adresse IPv4 de l'interface qui porte la route par défaut.

    Un `connect` UDP ne transmet rien : il demande seulement au noyau quelle
    source il utiliserait. Hors ligne, le noyau renvoie une erreur ou une
    adresse de boucle locale, et le QR est alors masqué.
    """
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.settimeout(_PROBE_TIMEOUT_SEC)
        sock.connect((_PROBE_ADDRESS, _PROBE_PORT))
        address = sock.getsockname()[0]
    except OSError:
        return None
    finally:
        sock.close()
    return address if is_usable_lan_address(address) else None


def detect_lan_address() -> str | None:
    """Adresse LAN joignable, ou `None` si l'appareil n'en a pas.

    `NIGHTLIGHT_LAN_ADDRESS` force une valeur quand la détection automatique
    choisit la mauvaise interface (plusieurs cartes, VPN, machine de test).
    """
    override = (os.environ.get("NIGHTLIGHT_LAN_ADDRESS") or "").strip()
    if override:
        return override if is_usable_lan_address(override) else None
    return _probe_default_route()


def _public_port(default: int, requested: int | None) -> int:
    """Port joignable par le téléphone : celui de la page, sinon celui du serveur."""
    if requested is not None and 1 <= requested <= 65535:
        return requested
    return default


def remote_url(address: str, port: int, token: str) -> str:
    """URL de la télécommande, jeton dans le fragment.

    Le fragment n'est jamais envoyé au serveur : le jeton n'apparaît donc ni
    dans les journaux d'accès ni dans les en-têtes de requête.
    """
    return f"http://{address}:{port}/remote#t={token}"


def qr_svg(data: str) -> str:
    """QR code SVG autonome, sans dépendance graphique lourde."""
    qr = segno.make(data, error="m")
    buffer = BytesIO()
    qr.save(buffer, kind="svg", xmldecl=True, svgclass=None, lineclass=None, border=2)
    return buffer.getvalue().decode("utf-8")


def ticket_payload(
    token: str, port: int, address: str | None, requested_port: int | None = None
) -> dict[str, Any]:
    """Contenu de `/api/remote/ticket`, sans URL quand aucune adresse n'existe."""
    if address is None:
        return {"ok": True, "available": False, "url": None, "token": None}
    url = remote_url(address, _public_port(port, requested_port), token)
    return {"ok": True, "available": True, "url": url, "token": token}


_NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}


def attach_remote_access(
    app: FastAPI,
    token: str,
    port: int,
    address_probe=detect_lan_address,
) -> None:
    """Ajoute le ticket et le QR, réservés à la boucle locale."""

    def requested_address() -> str | None:
        return address_probe()

    @app.get("/api/remote/ticket")
    async def remote_ticket(request: Request, port_query: int | None = Query(None, alias="port")):
        host = effective_client_host(
            request.client.host if request.client else None,
            request.headers.get("x-forwarded-for"),
        )
        if not is_loopback_address(host):
            return JSONResponse(status_code=403, content={"ok": False}, headers=_NO_STORE)
        address = requested_address()
        payload = ticket_payload(token, port, address, port_query)
        return JSONResponse(content=payload, headers=_NO_STORE)

    @app.get("/api/remote/qr.svg")
    async def remote_qr(request: Request, port_query: int | None = Query(None, alias="port")):
        host = effective_client_host(
            request.client.host if request.client else None,
            request.headers.get("x-forwarded-for"),
        )
        if not is_loopback_address(host):
            return JSONResponse(status_code=403, content={"ok": False}, headers=_NO_STORE)
        address = requested_address()
        payload = ticket_payload(token, port, address, port_query)
        url = payload.get("url")
        if url is None:
            return JSONResponse(status_code=404, content={"ok": False}, headers=_NO_STORE)
        return Response(content=qr_svg(url), media_type="image/svg+xml", headers=_NO_STORE)
