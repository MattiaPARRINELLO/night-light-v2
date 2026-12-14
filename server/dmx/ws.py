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
import time
from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from . import protocols
from .protocols import DmxUnavailable
from .universe import UNIVERSE_SIZE, PreviewHub, UniverseBuffer

_LOGGER = logging.getLogger("night-light.dmx")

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

# Le simulateur n'a pas besoin de la cadence matérielle : 20 Hz suffisent pour
# l'œil et divisent par deux le trafic quand plusieurs pages observent le show.
PREVIEW_FPS = 20
PREVIEW_INTERVAL_SEC = 1 / PREVIEW_FPS

# Instance partagée par toutes les sessions : c'est le point de jonction entre
# celui qui pilote le show et ceux qui le regardent. Les tests la remplacent.
PREVIEW_HUB = PreviewHub()

router = APIRouter()


def read_extent(payload: dict[str, Any]) -> int | None:
    """Lit le nombre de slots utiles d'un message, `None` quand il est absent.

    Le client déclare l'étendue de son patch : une salle de 60 canaux n'a pas
    à payer 512 slots sur la ligne. Un message sans ce champ garde le
    comportement historique (univers plein), ce qui laisse la page de test
    libre d'explorer les 512 canaux.
    """
    value = payload.get("channels")
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError("channels doit être un entier")
    if not 1 <= value <= UNIVERSE_SIZE:
        raise ValueError(f"channels hors bornes : 1 à {UNIVERSE_SIZE} attendu")
    return value


class DmxSession:
    """Une connexion : reçoit l'univers, écrit la sortie, publie le statut."""

    def __init__(self, websocket: WebSocket, preview: PreviewHub | None = None) -> None:
        self._websocket = websocket
        self._universe = UniverseBuffer()
        self._preview = preview if preview is not None else PREVIEW_HUB
        self._output: protocols.DmxOutput | None = None
        self._protocol = ""
        self._device = ""
        # Nombre de slots réellement écrits sur la ligne. Un univers plein coûte
        # 22,5 ms à 250 kbaud, plus ~6 ms de break : la cadence de 40 Hz n'y
        # tient pas. Le client déclare l'étendue de son patch pour n'envoyer que
        # les canaux qui existent, et les trames retrouvent une large marge.
        self._extent = UNIVERSE_SIZE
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
        # Priorité des pilotes : une console manuelle passe devant tout le
        # monde, le show devant la page de test. Seuls le show et l'aperçu
        # alimentent la prévisualisation.
        self._source = "show"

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

        Une commande (configuration, étendue, blackout) a des effets partiels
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
            try:
                channels = read_extent(payload)
            except ValueError as exc:
                self._error = str(exc)
                await self.send_status()
                return
            await self.configure(
                protocol, device if isinstance(device, str) else "", source, channels
            )
            return
        if kind == "extent":
            # Un patch qui change (fixture ajoutée, adresse déplacée) ajuste
            # l'étendue sans rouvrir le port : pas de coupure de lumière.
            try:
                channels = read_extent(payload)
            except ValueError as exc:
                self._error = str(exc)
                await self.send_status()
                return
            if channels is not None:
                self._extent = channels
            await self.send_status()
            return
        if kind == "blackout":
            await self._blackout_and_close()
            self._error = ""
            await self.send_status()
            return
        self._error = f"message inconnu : {kind!r}"
        await self.send_status()

    async def configure(
        self, protocol: str, device: str, source: str = "show", channels: int | None = None
    ) -> None:
        """Ouvre la sortie demandée. Un échec ne ferme jamais le WebSocket."""
        global _active

        if channels is not None:
            self._extent = channels

        # Une copie intégrée du show publie ses trames pour les simulateurs sans
        # ouvrir le câble : la page de setup garde la main sur le matériel et
        # deux onglets ne se disputent jamais la sortie.
        if source == "preview":
            self._source = "preview"
            self._error = ""
            self._frame_error = False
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
        self._close_output()
        output: protocols.DmxOutput | None = None
        try:
            output = await asyncio.to_thread(protocols.make_output, protocol, device)
            await asyncio.to_thread(output.open)
        except DmxUnavailable as exc:
            self._error = str(exc)
            await self._close_quietly(output)
            output = None
        except Exception as exc:  # noqa: BLE001 - le serveur doit rester debout
            self._error = f"ouverture impossible : {exc}"
            await self._close_quietly(output)
            output = None
        else:
            self._protocol = protocol
            self._device = device
            _LOGGER.info("sortie DMX ouverte · %s · %s", protocol, device)

        self._output = output
        await self.send_status()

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

    def _status(self) -> dict[str, Any]:
        output = self._output
        connected = output is not None and bool(getattr(output, "is_open", False))
        return {
            "type": "status",
            "connected": connected,
            "protocol": self._protocol,
            "device": self._device,
            "fps": DMX_FPS,
            "channels": self._extent,
            "ageSec": round(self._universe.age_seconds(time.monotonic()), 3),
            "error": self._error,
        }

    async def _send_loop(self) -> None:
        try:
            # La première publication périodique attend un intervalle complet :
            # sinon, sur une machine lente (Windows en CI), elle peut partir
            # avant même que le client n'ait envoyé son `configure`.
            self._last_status_at = time.monotonic()
            while not self._closed:
                await self._tick()
                if self._closed:
                    break
                await asyncio.sleep(SEND_INTERVAL_SEC)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - aucune exception ne sort de la boucle
            _LOGGER.exception("boucle DMX interrompue")

    async def _tick(self) -> None:
        output = self._output
        if output is not None:
            frame = self._universe.snapshot()
            if frame is not None:
                try:
                    await asyncio.to_thread(output.send, frame[: self._extent])
                except Exception as exc:  # noqa: BLE001 - sortie factice ou pilote cassé
                    self._fail_output(f"écriture impossible : {exc}")
                else:
                    reported = getattr(output, "error", "")
                    if reported:
                        self._fail_output(reported)
        if not self._busy and time.monotonic() - self._last_status_at >= STATUS_INTERVAL_SEC:
            await self.send_status(periodic=True)

    def _fail_output(self, message: str) -> None:
        self._error = message
        self._close_output()
        _LOGGER.warning("sortie DMX fermée · %s", message)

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
                await asyncio.to_thread(output.send, frame[: self._extent])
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
