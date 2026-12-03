"""Fournisseur media Windows : System Media Transport Controls (SMTC)."""

from __future__ import annotations

import platform
import queue
import time
from collections.abc import Callable
from typing import Any

from .base import NowPlaying, PlaybackState


def _winsdk_available() -> bool:
    try:
        import winsdk  # noqa: F401
        from winsdk.windows.media.control import (  # noqa: F401
            GlobalSystemMediaTransportControlsSessionManager,
        )

        return True
    except Exception:  # noqa: BLE001
        return False


class SmtcMediaProvider:
    name = "smtc"

    def _is_windows(self) -> bool:
        return platform.system() == "Windows"

    def available(self) -> bool:
        if not self._is_windows():
            return False
        return _winsdk_available()

    def detail(self) -> str:
        if not self._is_windows():
            return "SMTC reserve a Windows."
        if not _winsdk_available():
            return "winsdk indisponible, metadonnees SMTC inaccessibles"
        return "SMTC via winsdk"

    def start(self) -> bool:
        return self.available()

    def stop(self) -> None:
        return None

    def _current_session(self) -> Any:
        if not self.available():
            return None
        try:
            import asyncio

            from winsdk.windows.media.control import (
                GlobalSystemMediaTransportControlsSessionManager as Manager,
            )

            async def _request() -> Any:
                return await Manager.request_async()

            manager = asyncio.run(_request())
            if manager is None:
                return None
            try:
                session = manager.get_current_session()
                if session is not None:
                    return session
            except Exception:  # noqa: BLE001
                pass
            try:
                sessions = manager.get_sessions()
                if sessions and len(sessions) > 0:
                    return sessions[0]
            except Exception:  # noqa: BLE001
                pass
            return None
        except Exception:  # noqa: BLE001
            return None

    def _read_properties(self, session: Any) -> dict[str, Any]:
        result: dict[str, Any] = {}
        if session is None:
            return result
        try:
            import asyncio

            async def _props() -> Any:
                return await session.try_get_media_properties_async()

            props = asyncio.run(_props())
        except Exception:  # noqa: BLE001
            props = None
        if props is not None:
            for attr, key in (
                ("title", "title"),
                ("artist", "artist"),
                ("album_title", "album"),
            ):
                try:
                    value = getattr(props, attr, "")
                    result[key] = str(value or "").strip()
                except Exception:  # noqa: BLE001
                    result[key] = ""
        try:
            timeline = session.get_timeline_properties()
            end_time = getattr(timeline, "end_time", None)
            if end_time is not None:
                result["duration_ms"] = int(end_time.total_seconds() * 1000)
            else:
                result["duration_ms"] = None
        except Exception:  # noqa: BLE001
            result["duration_ms"] = None
        try:
            playback = session.get_playback_info()
            result["status"] = str(getattr(playback, "playback_status", "")).lower()
        except Exception:  # noqa: BLE001
            result["status"] = "unknown"
        return result

    def now_playing(self) -> NowPlaying:
        if not self.available():
            return NowPlaying(available=False, error=self.detail())
        session = self._current_session()
        if session is None:
            return NowPlaying(available=True, error="Aucune session media active.")
        props = self._read_properties(session)
        status = (props.get("status") or "unknown").lower()
        if "playing" in status:
            status = "playing"
        elif "paused" in status:
            status = "paused"
        elif "stopped" in status:
            status = "stopped"
        else:
            status = "unknown"
        duration_ms = props.get("duration_ms")
        duration_sec = (duration_ms / 1000.0) if duration_ms else None
        return NowPlaying(
            available=True,
            player="smtc",
            status=status,
            title=props.get("title", ""),
            artist=props.get("artist", ""),
            album=props.get("album", ""),
            duration_sec=duration_sec,
            position_sec=None,
            updated_at=time.time(),
        )

    def playback_state(
        self,
        *,
        title: str = "",
        artist: str = "",
        duration_sec: float = 0.0,
    ) -> PlaybackState:
        if not self.available():
            return PlaybackState(
                source="none",
                available=False,
                status="stopped",
                captured_at=time.time(),
                error=self.detail(),
            )
        np = self.now_playing()
        status = np.status if np.status in {"playing", "paused", "stopped"} else "stopped"
        duration_ms = int((np.duration_sec or 0) * 1000) or None
        return PlaybackState(
            source="smtc",
            available=np.available,
            title=np.title,
            artist=np.artist,
            album=np.album,
            status=status,
            position_ms=0,
            duration_ms=duration_ms,
            captured_at=time.time(),
            error=np.error,
        )

    def subscribe(self) -> queue.Queue[dict[str, Any]]:
        return queue.Queue(maxsize=32)

    def unsubscribe(self, subscriber: queue.Queue[dict[str, Any]]) -> None:
        return None

    def add_listener(self, listener: Callable[[NowPlaying], None]) -> None:
        return None

    def remove_listener(self, listener: Callable[[NowPlaying], None]) -> None:
        return None
