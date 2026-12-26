"""Accès à la télécommande depuis le réseau local.

Le serveur n'a aucune authentification générale : il ne doit écouter que sur la
boucle locale. La télécommande est le seul point d'entrée ouvert aux autres
appareils de la salle, et elle exige un jeton de session.

Règles :

- un client loopback (le tableau de bord et l'écran de show sur la même
  machine) reste autorisé sans jeton ;
- un client du réseau local doit présenter le jeton pour ouvrir le canal de
  contrôle ;
- un invité présente un jeton séparé, qui ne donne accès qu'à la file ;
- une requête qui porte l'en-tête de proxy public (`X-Nightlight-Public`) est
  traitée comme publique même si elle arrive de la boucle locale par le
  tunnel : le jeton y est obligatoire ;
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
from urllib.parse import urlsplit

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

# En-tête posé par le proxy public (Caddy) avant de pousser vers le tunnel.
# Une requête qui le porte vient d'Internet : le fait qu'elle arrive de la
# boucle locale via le tunnel ne doit jamais la dispenser de jeton.
PUBLIC_HEADER = "x-nightlight-public"
_PUBLIC_MARKERS = {"1", "true", "yes"}


def is_public_request(headers: Any) -> bool:
    """Vrai si un proxy public a marqué la requête comme venue d'Internet."""
    value = headers.get(PUBLIC_HEADER) if headers is not None else None
    return isinstance(value, str) and value.strip().lower() in _PUBLIC_MARKERS


def generate_remote_token(configured: str | None) -> str:
    """Réutilise le jeton fourni, sinon en génère un pour la session.

    Le jeton n'est jamais écrit sur disque : il ne survit pas au redémarrage,
    comme un mot de passe de session.
    """
    token = (configured or "").strip()
    return token or secrets.token_urlsafe(_TOKEN_BYTES)


def generate_guest_token(configured: str | None) -> str:
    """Jeton des invités, distinct du jeton opérateur.

    Un invité ne peut que lire la file, chercher et ajouter des morceaux. Le
    jeton vit en mémoire comme celui de l'opérateur, sauf si
    `NIGHTLIGHT_GUEST_TOKEN` est fourni pour un lien de soirée durable.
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


def is_loopback_client(host: str | None) -> bool:
    """Boucle locale, ou client de test Starlette qui simule un poste local."""
    if host is None:
        return False
    return host.strip().lower() == "testclient" or is_loopback_address(host)


def bearer_token(header: str | None) -> str | None:
    """Extrait un jeton d'un en-tête `Authorization: Bearer <jeton>`."""
    if header is None:
        return None
    scheme, separator, value = header.partition(" ")
    if separator == "" or scheme.lower() != "bearer":
        return None
    token = value.strip()
    return token or None


def client_role(
    headers: Any,
    direct_host: str | None,
    operator_token: str,
    guest_token: str,
) -> str | None:
    """Rôle effectif d'un client : `operator`, `guest` ou `None` (refusé).

    Une requête de la boucle locale sans en-tête public reste opérateur. Un
    client du réseau local ou du tunnel public doit présenter un jeton ;
    l'adresse publique sans en-tête de proxy reste refusée.
    """
    forwarded = headers.get("x-forwarded-for") if headers is not None else None
    host = effective_client_host(direct_host, forwarded)
    public = is_public_request(headers)
    if not public and is_loopback_client(host):
        return "operator"
    if not public and not is_local_network_address(host):
        return None
    provided = bearer_token(headers.get("authorization") if headers is not None else None)
    if provided is None:
        return None
    operator = (operator_token or "").strip()
    guest = (guest_token or "").strip()
    if operator and secrets.compare_digest(provided.encode("utf-8"), operator.encode("utf-8")):
        return "operator"
    if guest and secrets.compare_digest(provided.encode("utf-8"), guest.encode("utf-8")):
        return "guest"
    return None


def is_allowed_origin(origin: str | None, public_url: str = "") -> bool:
    """Vrai pour une origine locale ou le domaine public configuré.

    L'absence d'en-tête `Origin` vient d'un client non navigateur (APK,
    script, test) et reste acceptée. Une origine fournie par un navigateur
    doit être locale, `*.localhost` ou le domaine public de la télécommande.
    """
    if origin is None:
        return True
    text = origin.strip()
    if text == "":
        return True
    if text.lower() == "null":
        return False
    try:
        parsed = urlsplit(text)
    except ValueError:
        return False
    if parsed.scheme.lower() not in {"http", "https", "ws", "wss"}:
        return False
    if parsed.username is not None or parsed.password is not None:
        return False
    if parsed.path not in {"", "/"} or parsed.query or parsed.fragment:
        return False
    host = parsed.hostname
    if not host:
        return False
    lowered = host.lower()
    if lowered == "localhost" or lowered.endswith(".localhost"):
        return True
    if is_local_network_address(host):
        return True
    base = (public_url or os.environ.get("NIGHTLIGHT_PUBLIC_URL") or "").strip().rstrip("/")
    if base:
        try:
            public_host = urlsplit(base).hostname
        except ValueError:
            public_host = None
        if public_host and lowered == public_host.lower():
            return True
    return False


def websocket_origin_allowed(websocket: Any, public_url: str = "") -> bool:
    """Contrôle l'en-tête `Origin` d'un WebSocket avant de l'accepter."""
    return is_allowed_origin(websocket.headers.get("origin"), public_url)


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
    la boucle locale ; on prend le **dernier** maillon, celui ajouté par le
    proxy de confiance, car le premier peut être fourni par le client et
    usurper `127.0.0.1`.
    """
    if is_loopback_client(direct) and forwarded:
        parts = [part.strip() for part in forwarded.split(",") if part.strip()]
        if parts:
            return parts[-1]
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


def _hostname_lan_addresses() -> list[str]:
    """Adresses IPv4 privées attachées au nom de la machine, en secours.

    Quand la route par défaut pointe vers un pont ou une interface non privée
    (conteneur, VPN), le noyau ne renvoie pas d'adresse utilisable. Les
    résoudre par le nom de la machine couvre les configurations où la carte de
    la salle y est déclarée, sans envoyer de paquet.
    """
    try:
        infos = socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET, socket.SOCK_DGRAM)
    except OSError:
        return []
    addresses: list[str] = []
    for info in infos:
        host = str(info[4][0])
        if is_usable_lan_address(host) and host not in addresses:
            addresses.append(host)
    return addresses


def detect_lan_address() -> str | None:
    """Adresse LAN joignable, ou `None` si l'appareil n'en a pas.

    `NIGHTLIGHT_LAN_ADDRESS` force une valeur quand la détection automatique
    choisit la mauvaise interface (plusieurs cartes, VPN, machine de test).
    La route par défaut est privilégiée, puis le nom de la machine en secours.
    """
    override = (os.environ.get("NIGHTLIGHT_LAN_ADDRESS") or "").strip()
    if override:
        return override if is_usable_lan_address(override) else None
    probe = _probe_default_route()
    if probe is not None:
        return probe
    candidates = _hostname_lan_addresses()
    return candidates[0] if candidates else None


def _public_port(default: int, requested: int | None) -> int:
    """Port joignable par le téléphone : celui de la page, sinon celui du serveur."""
    if requested is not None and 1 <= requested <= 65535:
        return requested
    return default


def remote_url(address: str, port: int, token: str, public_url: str = "") -> str:
    """URL de la télécommande, jeton dans le fragment.

    Le fragment n'est jamais envoyé au serveur : le jeton n'apparaît donc ni
    dans les journaux d'accès ni dans les en-têtes de requête. Quand le tunnel
    public est configuré, il sert aussi pour le contrôleur opérateur.
    """
    base = (public_url or "").strip().rstrip("/")
    if base != "":
        return f"{base}/remote#t={token}"
    return f"http://{address}:{port}/remote#t={token}"


def guest_url(address: str | None, port: int, token: str, public_url: str = "") -> str | None:
    """URL de la télécommande invité, publique si elle est configurée."""
    base = (public_url or "").strip().rstrip("/")
    if base != "":
        return f"{base}/remote#g={token}"
    if address is None:
        return None
    return f"http://{address}:{port}/remote#g={token}"


def qr_svg(data: str) -> str:
    """QR code SVG autonome, sans dépendance graphique lourde."""
    qr = segno.make(data, error="m")
    buffer = BytesIO()
    qr.save(buffer, kind="svg", xmldecl=True, svgclass=None, lineclass=None, border=2)
    return buffer.getvalue().decode("utf-8")


def ticket_payload(
    token: str,
    port: int,
    address: str | None,
    requested_port: int | None = None,
    public_url: str = "",
) -> dict[str, Any]:
    """Contenu de `/api/remote/ticket`, sans URL quand aucune adresse n'existe."""
    base = (public_url or "").strip().rstrip("/")
    if base == "" and address is None:
        return {"ok": True, "available": False, "url": None, "token": None}
    url = remote_url(address or "", _public_port(port, requested_port), token, public_url=base)
    return {"ok": True, "available": True, "url": url, "token": token}


def guest_ticket_payload(
    token: str,
    port: int,
    address: str | None,
    public_url: str = "",
    requested_port: int | None = None,
) -> dict[str, Any]:
    """Contenu de `/api/remote/guest-ticket` : jeton invité, public en priorité."""
    url = guest_url(address, _public_port(port, requested_port), token, public_url)
    if url is None:
        return {"ok": True, "available": False, "url": None, "token": None}
    return {"ok": True, "available": True, "url": url, "token": token}


_NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}


def _forwarded_web_port(request: Request) -> int | None:
    """Port de l'interface Vite/Portless, même quand l'URL n'a pas de port visible.

    Derrière Portless, le dashboard vit sur https://nightlight.localhost sans
    port : `location.port` est vide et le port LAN réel (celui que Vite écoute)
    est transmis par le proxy dans cet en-tête.
    """
    raw = request.headers.get("x-nightlight-web-port", "").strip()
    if raw.isdigit():
        value = int(raw)
        if 1 <= value <= 65535:
            return value
    return None


def _requested_port(request: Request, query_port: int | None) -> int | None:
    if query_port is not None and 1 <= query_port <= 65535:
        return query_port
    return _forwarded_web_port(request)


def _is_loopback_owner(request: Request) -> bool:
    """Réservé à la machine du show, jamais à une requête du tunnel public."""
    if is_public_request(request.headers):
        return False
    host = effective_client_host(
        request.client.host if request.client else None,
        request.headers.get("x-forwarded-for"),
    )
    return is_loopback_address(host)


def is_operator_request(request: Request, operator_token: str, guest_token: str) -> bool:
    """Requête opérateur : boucle locale ou jeton opérateur valide.

    Les invitations (ticket et QR invité) restent ainsi lisibles depuis la
    télécommande de l'hôte sur le réseau, jamais depuis un invité ni un anonyme.
    """
    role = client_role(
        request.headers,
        request.client.host if request.client else None,
        operator_token,
        guest_token,
    )
    return role == "operator"


def attach_remote_access(
    app: FastAPI,
    token: str,
    port: int,
    address_probe=detect_lan_address,
    guest_token: str = "",
    public_url: str = "",
) -> None:
    """Ajoute les tickets et QR : ticket opérateur en boucle locale, invitation
    lisible par l'hôte (boucle locale ou jeton opérateur)."""

    def requested_address() -> str | None:
        return address_probe()

    @app.get("/api/remote/ticket")
    async def remote_ticket(request: Request, port_query: int | None = Query(None, alias="port")):
        if not _is_loopback_owner(request):
            return JSONResponse(status_code=403, content={"ok": False}, headers=_NO_STORE)
        address = requested_address()
        payload = ticket_payload(
            token, port, address, _requested_port(request, port_query), public_url
        )
        return JSONResponse(content=payload, headers=_NO_STORE)

    @app.get("/api/remote/qr.svg")
    async def remote_qr(request: Request, port_query: int | None = Query(None, alias="port")):
        if not _is_loopback_owner(request):
            return JSONResponse(status_code=403, content={"ok": False}, headers=_NO_STORE)
        address = requested_address()
        payload = ticket_payload(
            token, port, address, _requested_port(request, port_query), public_url
        )
        url = payload.get("url")
        if url is None:
            return JSONResponse(status_code=404, content={"ok": False}, headers=_NO_STORE)
        return Response(content=qr_svg(url), media_type="image/svg+xml", headers=_NO_STORE)

    if guest_token:

        @app.get("/api/remote/guest-ticket")
        async def remote_guest_ticket(
            request: Request, port_query: int | None = Query(None, alias="port")
        ):
            if not is_operator_request(request, token, guest_token):
                return JSONResponse(status_code=403, content={"ok": False}, headers=_NO_STORE)
            payload = guest_ticket_payload(
                guest_token,
                port,
                requested_address(),
                public_url,
                _requested_port(request, port_query),
            )
            return JSONResponse(content=payload, headers=_NO_STORE)

        @app.get("/api/remote/guest-qr.svg")
        async def remote_guest_qr(
            request: Request, port_query: int | None = Query(None, alias="port")
        ):
            if not is_operator_request(request, token, guest_token):
                return JSONResponse(status_code=403, content={"ok": False}, headers=_NO_STORE)
            payload = guest_ticket_payload(
                guest_token,
                port,
                requested_address(),
                public_url,
                _requested_port(request, port_query),
            )
            url = payload.get("url")
            if url is None:
                return JSONResponse(status_code=404, content={"ok": False}, headers=_NO_STORE)
            return Response(content=qr_svg(str(url)), media_type="image/svg+xml", headers=_NO_STORE)
