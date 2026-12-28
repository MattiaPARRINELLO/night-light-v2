"""Transport WebSocket de l'univers DMX.

Le navigateur pousse un univers de 512 octets ; ce module le fait écrire sur
une sortie USB-DMX à 40 Hz. La sortie est optionnelle : sans `pyserial` ni
matériel, `configure` remplit le statut d'une erreur claire et le serveur
continue de tourner.

La boucle d'envoi écrit toujours le dernier instantané, même quand aucune
nouvelle trame n'arrive : l'Open DMX ne rafraîchit pas tout seul, sans ce
maintien les projecteurs s'éteignent entre deux trames.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import secrets
import time
from collections import deque
from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from ..remote_access import (
    bearer_token,
    effective_client_host,
    is_loopback_client,
    is_public_request,
    websocket_origin_allowed,
)
from . import protocols
from .protocols import DmxUnavailable
from .universe import UNIVERSE_SIZE, PreviewHub, UniverseBuffer

_LOGGER = logging.getLogger("night-light.dmx")

# Code de fermeture « policy violation » : origine ou jeton refusé.
REMOTE_CLOSE_CODE = 1008

# Accès configuré par `server.main` au démarrage : le jeton opérateur est
# exigé sur `/ws/dmx`, même en boucle locale, pour qu'un simple onglet du
# réseau local ne puisse pas piloter la lumière. Sans configuration (routeur
# monté seul, tests), la boucle locale reste admise.
_operator_token = ""
_public_url = ""


def configure_dmx_access(token: str = "", public_url: str = "") -> None:
    """Fixe le jeton opérateur et le domaine public autorisé pour `/ws/dmx`."""
    global _operator_token, _public_url
    _operator_token = (token or "").strip()
    _public_url = (public_url or "").strip()


def _dmx_access_settings(websocket: WebSocket) -> tuple[str, str]:
    """Jeton et origine publiques propres à l'application montée.

    L'état est porté par `app.state` pour qu'un routeur importé seul (tests,
    autre application) ne subisse pas la configuration de `server.main`.
    """
    state = getattr(websocket.app, "state", None)
    token = getattr(state, "dmx_operator_token", None)
    public = getattr(state, "dmx_public_url", None)
    return (
        (token if isinstance(token, str) else _operator_token).strip(),
        (public if isinstance(public, str) else _public_url).strip(),
    )


def _provided_token(websocket: WebSocket) -> str | None:
    header = bearer_token(websocket.headers.get("authorization"))
    if header is not None:
        return header
    query = websocket.query_params.get("token")
    return query.strip() if isinstance(query, str) and query.strip() else None


def _websocket_host(websocket: WebSocket) -> str | None:
    direct = websocket.client.host if websocket.client is not None else None
    return effective_client_host(direct, websocket.headers.get("x-forwarded-for"))


def _dmx_access_allowed(websocket: WebSocket, public_url: str = "") -> bool:
    token, configured_public = _dmx_access_settings(websocket)
    public_url = public_url or configured_public
    host = _websocket_host(websocket)
    public = is_public_request(websocket.headers)
    if token:
        provided = _provided_token(websocket)
        if provided is not None:
            return secrets.compare_digest(provided.encode("utf-8"), token.encode("utf-8"))
        # Le navigateur local de la machine du show (Origin présent et local)
        # garde l'accès sans jeton ; un client sans Origin doit s'authentifier.
        origin = websocket.headers.get("origin")
        return (
            not public
            and is_loopback_client(host)
            and bool(origin and origin.strip())
            and websocket_origin_allowed(websocket, public_url)
        )
    return not public and is_loopback_client(host)


DMX_FPS = 40
SEND_INTERVAL_SEC = 1 / DMX_FPS
STATUS_INTERVAL_SEC = 1.0
BLACKOUT_FRAMES = 3
# Code de fermeture propriétaire : `WebSocket` réserve 4000-4999 aux
# applications, et le client sait ainsi qu'il ne doit pas se reconnecter.
REPLACED_CLOSE_CODE = 4001
# Variante pour un show délogé par une console manuelle : la lumière appartient
# au contrôleur, mais le show peut revenir dès qu'il rend la main. Un code
# distinct évite d'attendre un rechargement de page pour rallumer la salle.
MANUAL_TAKEOVER_CLOSE_CODE = 4002

# Hot plug : quand le câble USB est débranché ou pas encore prêt, la session
# retente l'ouverture en boucle courte. Dès que l'interface réapparaît, la
# dernière trame reçue repart au tick suivant et la salle se rallume.
HOTPLUG_RETRY_SEC = 0.3

# Le simulateur n'a pas besoin de la cadence matérielle : 20 Hz suffisent pour
# l'œil et divisent par deux le trafic quand plusieurs pages observent le show.
PREVIEW_FPS = 20
PREVIEW_INTERVAL_SEC = 1 / PREVIEW_FPS
# Si plus aucune trame n'arrive (show gelé ou déconnecté), la sortie ne reste
# pas bloquée sur le dernier univers : elle s'éteint progressivement.
STALE_FADE_AFTER_SEC = 2.0
STALE_FADE_FACTOR = 0.86

# Instance partagée par toutes les sessions : c'est le point de jonction entre
# celui qui pilote le show et ceux qui le regardent. Les tests la remplacent.
PREVIEW_HUB = PreviewHub()

router = APIRouter()


class DmxSession:
    """Une connexion : reçoit l'univers, écrit la sortie, publie le statut."""

    def __init__(self, websocket: WebSocket, preview: PreviewHub | None = None) -> None:
        self._websocket = websocket
        self._universe = UniverseBuffer()
        self._preview = preview if preview is not None else PREVIEW_HUB
        self._output: protocols.DmxOutput | None = None
        self._protocol = ""
        self._device = ""
        self._error = ""
        # Une erreur de longueur de trame n'est pas une panne : elle disparaît
        # dès qu'une trame valide arrive. Les erreurs matérielles, elles, ne
        # s'effacent qu'avec un nouveau `configure`.
        self._frame_error = False
        self._send_lock = asyncio.Lock()
        self._task: asyncio.Task[None] | None = None
        # Premier statut périodique après une seconde : `configure` publie le
        # sien immédiatement, le client n'a pas à attendre pour connaître l'état.
        self._last_status_at = time.monotonic()
        self._closed = False
        self._stopping = False
        # Une commande texte est en cours : la boucle périodique ne publie pas
        # de statut intermédiaire (voir `handle_text`).
        self._busy = False
        # Horodatage des dernières écritures réussies, pour exposer la cadence
        # réellement atteinte plutôt que la cadence théorique.
        self._sent_at: deque[float] = deque(maxlen=80)
        # Priorité des pilotes : une console manuelle passe devant tout le
        # monde, le show devant la page de test. Seuls le show et l'aperçu
        # alimentent la prévisualisation.
        self._source = "show"
        # Sortie absente ou débranchée : boucle de réouverture automatique.
        self._retry_task: asyncio.Task[None] | None = None
        # Instants de fin des écritures récentes, pour mesurer la cadence réelle.
        self._write_times: deque[float] = deque(maxlen=DMX_FPS)

    def start(self) -> None:
        self._task = asyncio.create_task(self._send_loop())

    async def stop(
        self,
        *,
        close_socket: bool = False,
        replaced: bool = False,
        code: int | None = None,
    ) -> None:
        """Arrête la boucle, éteint la sortie puis ferme éventuellement le socket."""
        if self._stopping:
            return
        self._stopping = True
        self._closed = True
        self._cancel_retry()
        task = self._task
        self._task = None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        await self._blackout_and_close()
        if close_socket:
            with contextlib.suppress(Exception):
                if replaced:
                    # Un client remplacé doit cesser de se reconnecter : sans ce
                    # code, les deux pilotes se renverraient la main en boucle.
                    # Le show délogé par une console reçoit un code qui lui
                    # permet de tenter un retour, la console non.
                    manual = code == MANUAL_TAKEOVER_CLOSE_CODE
                    await self._websocket.close(
                        code=REPLACED_CLOSE_CODE if code is None else code,
                        reason=(
                            "un contrôleur manuel a pris la main"
                            if manual
                            else "remplacé par un autre pilote"
                        ),
                    )
                else:
                    await self._websocket.close()

    async def ingest(self, frame: bytes) -> None:
        """Accepte une trame binaire de 512 octets, ignore et signale le reste."""
        try:
            self._universe.set(frame)
        except ValueError:
            self._frame_error = True
            self._error = f"trame ignorée : {len(frame)} octets, attendu {UNIVERSE_SIZE}"
            await self.send_status()
            return
        # Seules les trames acceptées sont publiées : une trame tronquée ne doit
        # pas remplacer le dernier univers vu par les simulateurs. La page de
        # setup peut piloter le câble, mais ses valeurs de test ne sont pas le
        # show : les publier ferait clignoter le simulateur entre deux mondes.
        if self._source in ("show", "preview"):
            self._preview.publish(frame)
        if self._frame_error:
            self._frame_error = False
            self._error = ""

    async def handle_text(self, text: str) -> None:
        """Traite une commande texte sans laisser de statut intermédiaire.

        Une commande (configuration, blackout) a des effets partiels
        pendant ses attentes. Si la boucle périodique publiait un statut à ce
        moment-là, le client verrait un état qui n'est ni l'avant ni l'après :
        le test Windows recevait ainsi `connected: false` avant que la sortie ne
        soit réellement fermée. La commande est donc la seule à publier son
        statut, une fois terminée.
        """
        self._busy = True
        try:
            await self._handle_text(text)
        finally:
            self._busy = False

    async def _handle_text(self, text: str) -> None:
        try:
            payload = json.loads(text)
        except json.JSONDecodeError:
            self._error = "message texte invalide"
            await self.send_status()
            return
        if not isinstance(payload, dict):
            self._error = "message texte invalide"
            await self.send_status()
            return
        kind = payload.get("type")
        if kind == "configure":
            protocol = payload.get("protocol")
            device = payload.get("device")
            if not isinstance(protocol, str) or not protocol:
                self._error = "configure incomplet : protocole manquant"
                await self.send_status()
                return
            source = payload.get("source", "show")
            if source not in ("show", "test", "preview", "manual"):
                self._error = "source inconnue : show, test, preview ou manual attendu"
                await self.send_status()
                return
            await self.configure(protocol, device if isinstance(device, str) else "", source)
            return
        if kind == "blackout":
            await self._blackout_and_close()
            self._error = ""
            await self.send_status()
            return
        self._error = f"message inconnu : {kind!r}"
        await self.send_status()

    async def configure(self, protocol: str, device: str, source: str = "show") -> None:
        """Ouvre la sortie demandée. Un échec ne ferme jamais le WebSocket."""
        global _active

        # Une copie intégrée du show publie ses trames pour les simulateurs sans
        # ouvrir le câble : la page de setup garde la main sur le matériel et
        # deux onglets ne se disputent jamais la sortie.
        if source == "preview":
            self._source = "preview"
            self._error = ""
            self._frame_error = False
            self._cancel_retry()
            self._close_output()
            await self.send_status()
            return

        # Le show est la source de vérité de la salle. Une page de test ne doit
        # jamais le déloger : sinon les deux clients se remplacent en boucle et
        # le simulateur alterne entre deux univers. La console manuelle, elle,
        # est faite pour prendre la main : elle passe devant tout le monde.
        active = _active
        if active is not None and active is not self:
            if source == "test":
                self._error = (
                    "un contrôleur manuel pilote le câble DMX"
                    if active._source == "manual"
                    else "le show pilote déjà le câble DMX"
                )
                await self.send_status()
                return
            if source == "show" and active._source == "manual":
                # La salle reste à la console tant qu'elle tient le câble. Le
                # code de fermeture dit au show de revenir plus tard : sans lui,
                # l'écran de show resterait muet jusqu'au rechargement.
                self._error = "un contrôleur manuel pilote le câble DMX"
                await self.send_status()
                await self.stop(
                    close_socket=True,
                    replaced=True,
                    code=MANUAL_TAKEOVER_CLOSE_CODE,
                )
                return

        # Prendre la main ferme l'ancien pilote avant d'ouvrir le port : deux
        # ouvertures simultanées du même câble échoueraient.
        self._source = source
        _active = self
        if active is not None and active is not self:
            # Un show délogé par la console reçoit un code récupérable ; tout
            # autre remplacement reste définitif pour éviter une guerre de
            # pilotes entre deux pages identiques.
            code = (
                MANUAL_TAKEOVER_CLOSE_CODE
                if source == "manual" and active._source == "show"
                else None
            )
            await active.stop(close_socket=True, replaced=True, code=code)

        self._error = ""
        self._frame_error = False
        self._cancel_retry()
        self._close_output()
        # Le protocole et le port demandés sont mémorisés même si l'ouverture
        # échoue : la boucle de hot plug saura quoi rouvrir dès le rebranchement.
        self._protocol = protocol
        self._device = device
        output, error = await self._attempt_open()
        if output is None:
            self._error = error
            _LOGGER.warning("ouverture DMX impossible · %s · %s", protocol, error)
            self._start_retry()
        else:
            _LOGGER.info("sortie DMX ouverte · %s · %s", protocol, self._device)

        self._output = output
        await self.send_status()

    async def _attempt_open(self) -> tuple[protocols.DmxOutput | None, str]:
        """Tente d'ouvrir la sortie, puis une interface FTDI réapparue ailleurs."""
        protocol = self._protocol
        if not protocol:
            return None, "protocole manquant"
        requested = self._device
        message = ""
        try:
            output = await asyncio.to_thread(protocols.make_output, protocol, requested)
            await asyncio.to_thread(output.open)
            if bool(getattr(output, "is_open", True)):
                return output, ""
            await self._close_quietly(output)
            message = "ouverture sans sortie"
        except DmxUnavailable as exc:
            message = str(exc)
        except Exception as exc:  # noqa: BLE001 - le serveur doit rester debout
            message = f"ouverture impossible : {exc}"
        # Un port explicite peut avoir changé de nom après rebranchement
        # (/dev/ttyUSB0 devenu /dev/ttyUSB1) : on retente sur l'interface
        # FTDI réellement détectée.
        if requested.strip() != "":
            try:
                detected = await asyncio.to_thread(protocols.detect_device)
            except Exception:  # noqa: BLE001 - détection facultative
                detected = None
            if detected is not None and detected != requested:
                try:
                    output = await asyncio.to_thread(protocols.make_output, protocol, detected)
                    await asyncio.to_thread(output.open)
                    if bool(getattr(output, "is_open", True)):
                        self._device = detected
                        return output, ""
                    await self._close_quietly(output)
                except DmxUnavailable as exc:
                    message = str(exc)
                except Exception as exc:  # noqa: BLE001 - voir ci-dessus
                    message = f"ouverture impossible : {exc}"
        return None, message

    def _start_retry(self) -> None:
        if self._closed or self._stopping or self._output is not None:
            return
        if not self._protocol or self._error.startswith("protocole inconnu"):
            return
        if self._retry_task is not None and not self._retry_task.done():
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._retry_task = loop.create_task(self._retry_loop())

    def _cancel_retry(self) -> None:
        task = self._retry_task
        self._retry_task = None
        if task is not None and not task.done():
            task.cancel()

    async def _retry_loop(self) -> None:
        """Retente l'ouverture jusqu'au retour de l'interface ou à la fermeture."""
        try:
            while not self._closed and not self._stopping and self._output is None:
                await asyncio.sleep(HOTPLUG_RETRY_SEC)
                if self._closed or self._stopping or self._output is not None:
                    return
                if self._busy:
                    continue
                output, error = await self._attempt_open()
                if output is None:
                    self._error = error or self._error
                    continue
                self._output = output
                self._error = ""
                self._frame_error = False
                _LOGGER.info("sortie DMX rétablie · %s · %s", self._protocol, self._device)
                await self.send_status()
                return
        except asyncio.CancelledError:
            raise
        finally:
            if self._retry_task is asyncio.current_task():
                self._retry_task = None

    async def send_status(self, *, periodic: bool = False) -> None:
        """Publie l'état courant, sans jamais lever vers l'appelant.

        Un statut périodique peut attendre derrière un autre envoi. Une commande
        peut démarrer pendant cette attente : l'état est donc relu sous le
        verrou, et le statut périodique renonce si une commande est en cours.
        Sans cette seconde vérification, il pourrait sérialiser l'état partiel
        d'un blackout (sortie déjà détachée, pilote pas encore refermé).
        """
        async with self._send_lock:
            if periodic and self._busy:
                return
            self._last_status_at = time.monotonic()
            try:
                await self._websocket.send_text(json.dumps(self._status(), ensure_ascii=False))
            except Exception:  # noqa: BLE001 - un client parti n'arrête pas le serveur
                self._closed = True

    def _measured_fps(self) -> float:
        """Cadence réelle des écritures récentes, ou la cadence nominale au début."""
        times = self._write_times
        if len(times) < 2:
            return float(DMX_FPS)
        span = times[-1] - times[0]
        if span <= 0:
            return float(DMX_FPS)
        return round((len(times) - 1) / span, 1)

    def _status(self) -> dict[str, Any]:
        output = self._output
        connected = output is not None and bool(getattr(output, "is_open", False))
        return {
            "type": "status",
            "connected": connected,
            "protocol": self._protocol,
            "device": self._device,
            "fps": self._measured_fps(),
            "ageSec": round(self._universe.age_seconds(time.monotonic()), 3),
            "error": self._error,
        }

    async def _send_loop(self) -> None:
        try:
            # La première publication périodique attend un intervalle complet :
            # sinon, sur une machine lente (Windows en CI), elle peut partir
            # avant même que le client n'ait envoyé son `configure`.
            self._last_status_at = time.monotonic()
            next_deadline = time.monotonic()
            while not self._closed:
                await self._tick()
                if self._closed:
                    break
                now = time.monotonic()
                next_deadline += SEND_INTERVAL_SEC
                if next_deadline <= now:
                    # Une écriture plus longue qu'une période a mangé une ou
                    # plusieurs échéances : on recale sur l'instant présent,
                    # sans rattraper les trames manquées en rafale.
                    next_deadline = now
                await asyncio.sleep(max(0.0, next_deadline - now))
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - aucune exception ne sort de la boucle
            _LOGGER.exception("boucle DMX interrompue")

    async def _tick(self) -> None:
        output = self._output
        failed = False
        if output is not None:
            frame = self._universe.snapshot()
            if frame is not None:
                age = self._universe.age_seconds(time.monotonic())
                if age is not None and age > STALE_FADE_AFTER_SEC:
                    previous = getattr(self, "_fade_from", frame)
                    faded = bytes(int(value * STALE_FADE_FACTOR) for value in previous)
                    self._fade_from = faded
                    frame = faded
                else:
                    self._fade_from = frame
                try:
                    await asyncio.to_thread(output.send, frame)
                except Exception as exc:  # noqa: BLE001 - sortie factice ou pilote cassé
                    self._fail_output(f"écriture impossible : {exc}")
                    failed = True
                else:
                    self._write_times.append(time.monotonic())
                    reported = getattr(output, "error", "")
                    if reported:
                        self._fail_output(reported)
                        failed = True
        if failed:
            await self.send_status()
        elif not self._busy and time.monotonic() - self._last_status_at >= STATUS_INTERVAL_SEC:
            await self.send_status(periodic=True)

    def _fail_output(self, message: str) -> None:
        self._error = message
        self._close_output()
        _LOGGER.warning("sortie DMX fermée · %s", message)
        self._start_retry()

    def _close_output(self) -> None:
        output = self._output
        self._output = None
        if output is not None:
            with contextlib.suppress(Exception):
                output.close()

    async def _close_quietly(self, output: protocols.DmxOutput | None) -> None:
        if output is not None:
            with contextlib.suppress(Exception):
                await asyncio.to_thread(output.close)

    async def _blackout_and_close(self) -> None:
        """Zéro, trois trames noires, puis fermeture : la salle s'éteint proprement."""
        self._cancel_retry()
        self._universe.blackout()
        # Le simulateur doit voir l'extinction du show comme le câble : sans
        # cette publication, il resterait bloqué sur le dernier univers éclairé.
        # Un pilote de test ou un simple aperçu ne parle pas au nom du show :
        # publier leur extinction éteindrait le simulateur d'un autre client.
        if self._source == "show":
            self._preview.publish(self._universe.snapshot())
        output = self._output
        self._output = None
        if output is None:
            return
        frame = self._universe.snapshot()
        for _ in range(BLACKOUT_FRAMES):
            try:
                await asyncio.to_thread(output.send, frame)
            except Exception as exc:  # noqa: BLE001 - voir _tick
                self._error = f"écriture impossible : {exc}"
                break
            reported = getattr(output, "error", "")
            if reported:
                self._error = reported
                break
        await self._close_quietly(output)


_active: DmxSession | None = None


@router.websocket("/ws/dmx")
async def dmx_socket(websocket: WebSocket) -> None:
    """Un seul client actif : `configure` arbitre entre le show et le test."""
    global _active
    public_url = _dmx_access_settings(websocket)[1]
    if not websocket_origin_allowed(websocket, public_url) or not _dmx_access_allowed(
        websocket, public_url
    ):
        await websocket.close(code=REMOTE_CLOSE_CODE)
        return
    await websocket.accept()

    session = DmxSession(websocket)
    session.start()

    try:
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                break
            data = message.get("bytes")
            if data is not None:
                await session.ingest(data)
                continue
            text = message.get("text")
            if text is not None:
                await session.handle_text(text)
    except WebSocketDisconnect:
        pass
    except Exception:  # noqa: BLE001 - aucune exception ne remonte du handler
        _LOGGER.exception("erreur WebSocket DMX")
    finally:
        if _active is session:
            _active = None
        await session.stop()


class PreviewSession:
    """Un observateur en lecture seule : rejoue le dernier univers à 20 Hz."""

    def __init__(
        self,
        websocket: WebSocket,
        preview: PreviewHub | None = None,
        *,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self._websocket = websocket
        self._preview = preview if preview is not None else PREVIEW_HUB
        self._clock = clock if clock is not None else time.monotonic
        self._last_sent_at = float("-inf")
        self._task: asyncio.Task[None] | None = None
        self._closed = False

    def start(self) -> None:
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        """Arrête la pompe et ferme le socket, sans reconnexion."""
        self._closed = True
        task = self._task
        self._task = None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        with contextlib.suppress(Exception):
            await self._websocket.close()

    async def _loop(self) -> None:
        try:
            while not self._closed:
                await self._tick()
                if self._closed:
                    break
                await asyncio.sleep(PREVIEW_INTERVAL_SEC)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - aucune exception ne sort de la pompe
            _LOGGER.exception("boucle de prévisualisation DMX interrompue")

    async def _tick(self) -> None:
        """Envoie au plus une trame par période, même si rien n'est arrivé."""
        now = self._clock()
        if now - self._last_sent_at < PREVIEW_INTERVAL_SEC:
            return
        frame = self._preview.snapshot()
        # Sans aucun univers reçu, le canal reste muet : le client affiche
        # « show absent » et garde son univers de test local.
        if frame is None:
            return
        try:
            await self._websocket.send_bytes(frame)
        except Exception:  # noqa: BLE001 - un client parti n'arrête pas le serveur
            self._closed = True
            return
        self._last_sent_at = now


@router.websocket("/ws/dmx-preview")
async def dmx_preview_socket(websocket: WebSocket) -> None:
    """Canal d'observation pur : rien de ce qu'il reçoit ne touche l'univers."""
    _token, public_url = _dmx_access_settings(websocket)
    if not websocket_origin_allowed(websocket, public_url):
        await websocket.close(code=REMOTE_CLOSE_CODE)
        return
    await websocket.accept()
    session = PreviewSession(websocket)
    session.start()

    try:
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                break
            # Toute trame entrante est volontairement jetée : un simulateur ne
            # pilote pas la lumière, seul le show écrit sur /ws/dmx.
    except WebSocketDisconnect:
        pass
    except Exception:  # noqa: BLE001 - aucune exception ne remonte du handler
        _LOGGER.exception("erreur WebSocket de prévisualisation DMX")
    finally:
        await session.stop()
