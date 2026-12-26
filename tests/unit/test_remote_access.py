"""Accès télécommande : jeton de session, ticket loopback et QR.

Le ticket n'est servi qu'à la machine qui héberge le show. Il renvoie une URL
de réseau local avec le jeton dans le fragment, et rien du tout quand aucune
adresse LAN joignable n'existe.
"""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from server.remote_access import (
    attach_remote_access,
    detect_lan_address,
    generate_remote_token,
    is_local_network_address,
    is_loopback_address,
    is_usable_lan_address,
    qr_svg,
    remote_url,
    ticket_payload,
)

TOKEN = "jeton-de-session-de-test"
PORT = 8787


def make_client(
    probe=lambda: "192.168.1.50",
) -> TestClient:
    app = FastAPI()
    attach_remote_access(app, TOKEN, PORT, address_probe=probe)
    return TestClient(app, client=("127.0.0.1", 50000))


def test_jeton_reutilise_ou_genere() -> None:
    assert generate_remote_token("  fourni  ") == "fourni"
    generated = generate_remote_token("")
    assert generated != ""
    assert generated != generate_remote_token(None)


def test_loopback_reconnu() -> None:
    assert is_loopback_address("127.0.0.1")
    assert is_loopback_address("::1")
    assert is_loopback_address("[::1]")
    assert is_loopback_address("localhost")
    assert not is_loopback_address("192.168.1.50")


def test_reseau_local_borne() -> None:
    assert is_local_network_address("127.0.0.1")
    assert is_local_network_address("192.168.1.50")
    assert is_local_network_address("10.0.0.12")
    assert is_local_network_address("172.16.4.2")
    assert is_local_network_address("::1")
    assert not is_local_network_address("8.8.8.8")
    assert not is_local_network_address("testclient")
    assert not is_local_network_address(None)


def test_adresse_lan_utilisable() -> None:
    assert is_usable_lan_address("192.168.1.50")
    assert is_usable_lan_address("10.0.0.12")
    assert not is_usable_lan_address("127.0.0.1")
    assert not is_usable_lan_address("0.0.0.0")
    assert not is_usable_lan_address("169.254.10.1")
    assert not is_usable_lan_address("::1")
    assert not is_usable_lan_address("pas-une-adresse")


def test_detection_lan_forcee_par_environnement(monkeypatch) -> None:
    monkeypatch.setenv("NIGHTLIGHT_LAN_ADDRESS", "192.168.1.77")
    assert detect_lan_address() == "192.168.1.77"
    monkeypatch.setenv("NIGHTLIGHT_LAN_ADDRESS", "8.8.8.8")
    assert detect_lan_address() is None


def test_ticket_loopback_avec_adresse_lan() -> None:
    response = make_client().get("/api/remote/ticket")
    assert response.status_code == 200
    payload = response.json()
    assert payload["available"] is True
    url = payload["url"]
    assert url == f"http://192.168.1.50:{PORT}/remote#t={TOKEN}"
    assert TOKEN not in url.split("#", 1)[0]
    assert response.headers["cache-control"] == "no-store"


def test_ticket_respecte_le_port_de_la_page() -> None:
    response = make_client().get("/api/remote/ticket", params={"port": "5173"})
    assert response.json()["url"] == f"http://192.168.1.50:5173/remote#t={TOKEN}"


def test_ticket_port_invalide_retombe_sur_le_serveur() -> None:
    response = make_client().get("/api/remote/ticket", params={"port": "99999"})
    assert response.json()["url"] == f"http://192.168.1.50:{PORT}/remote#t={TOKEN}"


def test_ticket_refuse_un_client_reseau() -> None:
    app = FastAPI()
    attach_remote_access(app, TOKEN, PORT, address_probe=lambda: "192.168.1.50")
    with TestClient(app, client=("192.168.1.20", 50000)) as client:
        response = client.get("/api/remote/ticket")
    assert response.status_code == 403
    assert TOKEN not in response.text


def test_ticket_refuse_un_client_public() -> None:
    app = FastAPI()
    attach_remote_access(app, TOKEN, PORT, address_probe=lambda: "192.168.1.50")
    with TestClient(app, client=("8.8.8.8", 50000)) as client:
        response = client.get("/api/remote/ticket")
    assert response.status_code == 403


def test_ticket_refuse_un_client_reseau_derriere_le_proxy() -> None:
    # Le proxy Vite se connecte depuis 127.0.0.1 : c'est l'en-tête qui porte
    # l'adresse réelle du téléphone.
    response = make_client().get("/api/remote/ticket", headers={"x-forwarded-for": "192.168.1.20"})
    assert response.status_code == 403
    assert TOKEN not in response.text


def test_ticket_accepte_le_dashboard_derriere_le_proxy() -> None:
    response = make_client().get("/api/remote/ticket", headers={"x-forwarded-for": "127.0.0.1"})
    assert response.status_code == 200


def test_sans_adresse_lan_pas_d_url_ni_de_qr() -> None:
    client = make_client(probe=lambda: None)
    ticket = client.get("/api/remote/ticket").json()
    assert ticket == {"ok": True, "available": False, "url": None, "token": None}
    qr = client.get("/api/remote/qr.svg")
    assert qr.status_code == 404


def test_qr_svg_pour_une_url_locale() -> None:
    client = make_client()
    response = client.get("/api/remote/qr.svg")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("image/svg+xml")
    assert "<svg" in response.text
    assert response.headers["cache-control"] == "no-store"


def test_qr_refuse_un_client_reseau() -> None:
    app = FastAPI()
    attach_remote_access(app, TOKEN, PORT, address_probe=lambda: "192.168.1.50")
    with TestClient(app, client=("192.168.1.20", 50000)) as client:
        response = client.get("/api/remote/qr.svg")
    assert response.status_code == 403


def test_url_et_payload_coherents() -> None:
    assert remote_url("10.0.0.2", 9000, "abc") == "http://10.0.0.2:9000/remote#t=abc"
    payload = ticket_payload("abc", 9000, "10.0.0.2")
    assert payload["url"] == "http://10.0.0.2:9000/remote#t=abc"
    assert "<svg" in qr_svg(payload["url"])


def test_jeton_absent_de_health_diagnostic_et_reglages() -> None:
    from fastapi.testclient import TestClient

    from server import main

    token = main._remote_token
    assert token != ""
    client = TestClient(main.app, client=("127.0.0.1", 50000))
    for path in ("/api/health", "/api/diagnostic", "/api/settings"):
        response = client.get(path)
        assert response.status_code == 200, path
        assert token not in response.text, path


def test_ticket_invite_public_prioritaire() -> None:
    from server.remote_access import guest_ticket_payload

    payload = guest_ticket_payload(
        "invite", 8787, "192.168.1.50", public_url="https://main.mprnl.fr/nightlight/"
    )
    assert payload["url"] == "https://main.mprnl.fr/nightlight/remote#g=invite"
    local = guest_ticket_payload("invite", 8787, "192.168.1.50")
    assert local["url"] == "http://192.168.1.50:8787/remote#g=invite"
    assert guest_ticket_payload("invite", 8787, None)["available"] is False


def test_ticket_invite_refuse_le_tunnel_public() -> None:
    app = FastAPI()
    attach_remote_access(
        app, TOKEN, PORT, address_probe=lambda: "192.168.1.50", guest_token="invite"
    )
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        assert client.get("/api/remote/guest-ticket").status_code == 200
        response = client.get("/api/remote/guest-ticket", headers={"x-nightlight-public": "1"})
        assert response.status_code == 403
        assert "invite" not in response.text


def test_invitation_lisible_par_l_operateur_sur_le_reseau() -> None:
    app = FastAPI()
    attach_remote_access(
        app, TOKEN, PORT, address_probe=lambda: "192.168.1.50", guest_token="invite"
    )
    operator = {"Authorization": f"Bearer {TOKEN}"}
    guest = {"Authorization": "Bearer invite"}
    with TestClient(app, client=("192.168.1.20", 50000)) as client:
        ticket = client.get("/api/remote/guest-ticket", headers=operator)
        assert ticket.status_code == 200
        assert ticket.json()["url"] == f"http://192.168.1.50:{PORT}/remote#g=invite"
        qr = client.get("/api/remote/guest-qr.svg", headers=operator)
        assert qr.status_code == 200
        assert "image/svg+xml" in qr.headers["content-type"]
        assert client.get("/api/remote/guest-ticket", headers=guest).status_code == 403
        assert client.get("/api/remote/guest-qr.svg", headers=guest).status_code == 403
        assert client.get("/api/remote/guest-ticket").status_code == 403
        assert client.get("/api/remote/guest-qr.svg").status_code == 403


def test_invitation_lisible_par_l_operateur_sur_le_tunnel_public() -> None:
    app = FastAPI()
    attach_remote_access(
        app, TOKEN, PORT, address_probe=lambda: "192.168.1.50", guest_token="invite"
    )
    public = {"x-nightlight-public": "1"}
    operator = {**public, "Authorization": f"Bearer {TOKEN}"}
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        assert client.get("/api/remote/guest-ticket", headers=operator).status_code == 200
        assert client.get("/api/remote/guest-qr.svg", headers=operator).status_code == 200
        assert client.get("/api/remote/guest-ticket", headers=public).status_code == 403


def test_ticket_refuse_x_forwarded_for_usurpe() -> None:
    # Un client LAN peut envoyer son propre X-Forwarded-For ; le proxy en ajoute
    # un second avec l'adresse réelle. Seul le dernier maillon compte.
    client = make_client()
    response = client.get(
        "/api/remote/ticket",
        headers={"x-forwarded-for": "127.0.0.1, 192.168.1.20"},
    )
    assert response.status_code == 403
    assert TOKEN not in response.text
    ok = client.get(
        "/api/remote/ticket",
        headers={"x-forwarded-for": "192.168.1.20, 127.0.0.1"},
    )
    assert ok.status_code == 200


def test_ticket_utilise_le_port_web_du_proxy() -> None:
    app = FastAPI()
    attach_remote_access(
        app, TOKEN, PORT, address_probe=lambda: "192.168.1.51", guest_token="invite"
    )
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        ticket = client.get(
            "/api/remote/guest-ticket",
            headers={"x-nightlight-web-port": "4029"},
        )
        assert ticket.json()["url"] == "http://192.168.1.51:4029/remote#g=invite"
        qr = client.get(
            "/api/remote/guest-qr.svg",
            headers={"x-nightlight-web-port": "4029"},
        )
        assert qr.status_code == 200
        # Le port explicite de la page reste prioritaire.
        explicit = client.get(
            "/api/remote/guest-ticket",
            headers={"x-nightlight-web-port": "4029"},
            params={"port": 5173},
        )
        assert explicit.json()["url"] == "http://192.168.1.51:5173/remote#g=invite"


def test_ticket_operateur_public_quand_tunnel_configure() -> None:
    app = FastAPI()
    attach_remote_access(
        app,
        TOKEN,
        PORT,
        address_probe=lambda: "192.168.1.51",
        guest_token="invite",
        public_url="https://main.mprnl.fr/nightlight",
    )
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        ticket = client.get("/api/remote/ticket").json()
        assert ticket["url"] == f"https://main.mprnl.fr/nightlight/remote#t={TOKEN}"
        guest = client.get("/api/remote/guest-ticket").json()
        assert guest["url"] == "https://main.mprnl.fr/nightlight/remote#g=invite"


def test_pochettes_utilisables_sans_jeton_et_sans_ssrf(monkeypatch) -> None:
    from server import main

    monkeypatch.setattr(
        main,
        "fetch_remote_cover",
        lambda url, cache_dir: (b"\xff\xd8\xffcover", "image/jpeg"),
    )
    monkeypatch.setattr(
        main,
        "_library_cover_data",
        lambda path: (b"\x89PNG\r\n\x1a\ncover", "image/png")
        if path == "titre.mp3"
        else None,
    )
    public = {"x-nightlight-public": "1"}
    key = "https://e-cdns-images.dzcdn.net/images/cover/abc/264x264-000000-80-0-0.jpg"
    client = TestClient(main.app, client=("127.0.0.1", 50000))
    # <img> n'envoie pas d'en-tête Authorization : la pochette passe quand même.
    player = client.get("/api/player/cover", params={"url": key}, headers=public)
    assert player.status_code == 200, player.text
    assert player.headers["content-type"] == "image/jpeg"
    local = client.get(
        "/api/library/cover", params={"path": "titre.mp3"}, headers=public
    )
    assert local.status_code == 200, local.text
    assert local.headers["content-type"] == "image/png"

    # Les URLs invitées restent validées : pas de SSRF ni de fuite hors dossier.
    assert (
        client.get(
            "/api/player/cover",
            params={"url": "http://127.0.0.1/secret"},
            headers=public,
        ).status_code
        == 400
    )
    assert (
        client.get(
            "/api/library/cover", params={"path": "../secret.mp3"}, headers=public
        ).status_code
        == 404
    )
    # Le reste de l'API demeure fermé sans jeton sur le tunnel public.
    assert client.get("/api/player/state", headers=public).status_code == 403
    assert client.get("/api/settings", headers=public).status_code == 403

    # Une URL de pochette renvoyée par la recherche Deezer est directement lisible.
    from server.player import search

    monkeypatch.setattr(
        search,
        "_get_json",
        lambda url, timeout=6.0: {
            "data": [
                {
                    "id": 3135556,
                    "title": "One More Time",
                    "artist": {"name": "Daft Punk"},
                    "album": {"title": "Discovery", "cover_medium": key},
                    "duration": 320,
                }
            ]
        },
    )
    guest = {
        **public,
        "Authorization": f"Bearer {main._guest_token}",
    }
    found = client.get(
        "/api/player/search/deezer",
        params={"q": "one more time"},
        headers=guest,
    )
    assert found.status_code == 200, found.text
    cover_url = found.json()["items"][0]["coverUrl"]
    assert cover_url.startswith("/api/player/cover?url=")
    image = client.get(cover_url, headers=public)
    assert image.status_code == 200


def test_invite_bibliotheque_sans_dossier_et_sans_path_libre(monkeypatch) -> None:
    from dataclasses import replace

    from server import main

    monkeypatch.setattr(
        main.state, "settings", replace(main.state.settings, music_dir="")
    )
    guest = {
        "x-nightlight-public": "1",
        "Authorization": f"Bearer {main._guest_token}",
    }
    client = TestClient(main.app, client=("127.0.0.1", 50000))
    response = client.get("/api/library", headers=guest)
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["items"] == []
    assert payload["message"] == "Aucun dossier de musique configuré."
    assert "erreur" not in payload["message"].lower()
    # L'invité ne peut pas imposer un dossier ni lire l'état technique.
    assert (
        client.get("/api/library", params={"path": "/etc"}, headers=guest).status_code
        == 403
    )
    assert client.get("/api/library/status", headers=guest).status_code == 403
    assert client.get("/api/library/progress", headers=guest).status_code == 403


def test_pages_privees_refusees_hors_boucle_locale_et_remote_accessible() -> None:
    from server import main

    lan = TestClient(main.app, client=("192.168.1.20", 50000))
    dashboard = lan.get("/dashboard")
    assert dashboard.status_code == 403
    assert "Accès refusé" in dashboard.text
    assert lan.get("/").status_code == 403
    # La page de télécommande reste servie aux téléphones (404 seulement si
    # le build statique n'est pas présent).
    assert lan.get("/remote").status_code != 403
    # Les routes API gardent leur JSON 403 clair.
    api = lan.get("/api/settings")
    assert api.status_code == 403
    assert api.json()["detail"] == "Accès refusé."
    local = TestClient(main.app, client=("127.0.0.1", 50000))
    public = local.get("/dashboard", headers={"x-nightlight-public": "1"})
    assert public.status_code == 403
    assert "Accès refusé" in public.text


def test_jeton_jamais_logge(caplog) -> None:
    from server import main

    caplog.set_level("DEBUG")
    client = TestClient(main.app, client=("127.0.0.1", 50000))
    client.get("/api/remote/ticket")
    client.get("/api/remote/guest-ticket")
    client.get("/api/health")
    client.get("/api/diagnostic")
    client.get("/api/player/state", headers={"Authorization": "Bearer mauvais"})
    bad = client.get(
        "/api/remote/health", headers={"Authorization": "Bearer mauvais"}
    )
    assert bad.status_code == 403
    text = caplog.text + bad.text
    assert main._remote_token not in text
    assert main._guest_token not in text
