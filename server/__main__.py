"""Entrée unique : `python -m server` sert l'API et l'interface sur un port.

Codes retour :
    0  arrêt normal
    1  erreur de démarrage (port occupé, garde réseau, etc.)
    2  build `dist/` absent
    3  une instance tourne déjà
"""

from __future__ import annotations

import argparse
import os
import signal
import socket
import sys
import threading
import time
import webbrowser
from contextlib import suppress
from pathlib import Path

import uvicorn

from .config import frontend_dist_dir, load_settings
from .instance import AlreadyRunning, InstanceLock

EXIT_START_FAILED = 1
EXIT_DIST_MISSING = 2
EXIT_ALREADY_RUNNING = 3
LOCK_FILE_ENV = "NIGHTLIGHT_LOCK_FILE"
OPEN_TIMEOUT_SEC = 30.0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="python -m server",
        description="Night Light : analyse audio et show lumineux dans le navigateur.",
    )
    parser.add_argument("--host", default=None, help="adresse d'écoute (127.0.0.1 par défaut)")
    parser.add_argument(
        "--port", type=int, default=None, help="port d'écoute ; 0 choisit un port libre"
    )
    parser.add_argument(
        "--no-open", action="store_true", help="ne pas ouvrir le navigateur au démarrage"
    )
    parser.add_argument(
        "--data-dir", default=None, help="dossier de données (cache, sessions partagées)"
    )
    parser.add_argument("--config", default=None, help="chemin du fichier settings.json")
    parser.add_argument(
        "--log-level",
        default=None,
        choices=("critical", "error", "warning", "info", "debug"),
        help="niveau de journal",
    )
    return parser.parse_args(argv)


def _apply_arguments(args: argparse.Namespace) -> None:
    """Traduit les arguments en variables lues par `load_settings`.

    Les arguments priment sur l'environnement, qui prime sur `settings.json`.
    """
    if args.host:
        os.environ["HOST"] = args.host
    if args.port is not None:
        os.environ["PORT"] = str(args.port)
    if args.data_dir:
        os.environ["DATA_DIR"] = args.data_dir
    if args.config:
        os.environ["CONFIG_FILE"] = args.config
    if args.log_level:
        os.environ["LOG_LEVEL"] = args.log_level


def _bind_socket(host: str, port: int) -> socket.socket:
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    sock = socket.socket(family, socket.SOCK_STREAM)
    # SO_REUSEADDR sous Windows autorise deux sockets à se lier au même port :
    # le port occupé ne serait plus détecté. SO_EXCLUSIVEADDRUSE est le
    # comportement attendu pour une instance unique.
    exclusive = getattr(socket, "SO_EXCLUSIVEADDRUSE", None)
    if exclusive is not None:
        sock.setsockopt(socket.SOL_SOCKET, exclusive, 1)
    else:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        sock.bind((host, port))
        sock.listen(2048)
    except OSError:
        sock.close()
        raise
    return sock


def _install_shutdown_handlers(server: uvicorn.Server) -> None:
    """Arrêt propre pour tous les signaux de fermeture.

    Uvicorn installe les siens pendant `run`, puis restaure ceux-ci et relance
    le signal reçu. Notre gestionnaire absorbe ce signal relancé : `run` rend
    la main, `main` sort en 0 et le verrou d'instance est libéré.
    """

    def request_exit(_signum: int, _frame: object) -> None:
        server.should_exit = True

    for name in ("SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"):
        registered = getattr(signal, name, None)
        if registered is None:
            continue
        with suppress(ValueError, OSError):
            signal.signal(registered, request_exit)


def _open_browser_when_ready(server: uvicorn.Server, url: str) -> None:
    deadline = time.monotonic() + OPEN_TIMEOUT_SEC
    while not server.started and time.monotonic() < deadline:
        time.sleep(0.1)
    if not server.started:
        return
    try:
        opened = webbrowser.open(url)
    except Exception as error:  # noqa: BLE001 - un navigateur absent ne bloque pas le serveur
        print(f"Aucun navigateur n'a pu être ouvert ({error}). Ouvre {url}.", file=sys.stderr)
        return
    if not opened:
        print(
            f"Aucun navigateur disponible sur ce système. Ouvre {url} à la main.",
            file=sys.stderr,
        )


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    dist = frontend_dist_dir()
    if not dist.is_dir():
        print(
            f"Le dossier {dist} est absent : l'interface n'a pas été compilée.\n"
            "Lance « bun install » puis « bun run build », et relance « python -m server ».",
            file=sys.stderr,
        )
        return EXIT_DIST_MISSING

    _apply_arguments(args)
    settings = load_settings()
    lock_path = Path(
        (os.environ.get(LOCK_FILE_ENV) or "").strip()
        or (Path(settings.config_dir) / "instance.lock")
    )
    lock = InstanceLock(lock_path)
    try:
        lock.acquire()
    except AlreadyRunning as error:
        print(
            f"{error}\nFerme l'autre fenêtre Night Light, ou supprime le verrou s'il est périmé.",
            file=sys.stderr,
        )
        return EXIT_ALREADY_RUNNING

    try:
        try:
            sock = _bind_socket(settings.host, settings.port)
        except OSError as error:
            print(
                f"Impossible d'écouter sur {settings.host}:{settings.port} ({error}).",
                file=sys.stderr,
            )
            return EXIT_START_FAILED
        port = sock.getsockname()[1]
        url = f"http://{settings.host}:{port}/"

        # Import tardif : le verrou et la présence de dist/ échouent vite, sans
        # payer le chargement de librosa ni créer les caches.
        try:
            from .main import app
        except ValueError as error:
            print(f"Configuration invalide : {error}", file=sys.stderr)
            return EXIT_START_FAILED

        config = uvicorn.Config(
            app,
            host=settings.host,
            port=port,
            log_level=args.log_level or settings.log_level,
            lifespan="on",
        )
        server = uvicorn.Server(config)
        _install_shutdown_handlers(server)
        if settings.open_browser and not args.no_open:
            threading.Thread(
                target=_open_browser_when_ready, args=(server, url), daemon=True
            ).start()
        print(f"Night Light écoute sur {url}", flush=True)
        try:
            server.run(sockets=[sock])
        finally:
            with suppress(OSError):
                sock.close()
        return 0
    finally:
        lock.release()


if __name__ == "__main__":
    raise SystemExit(main())
