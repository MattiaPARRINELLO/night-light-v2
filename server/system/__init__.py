"""Sélection des fournisseurs système (médias et capture audio).

Un seul point de décision : `AUDIO_BACKEND` / `settings.audio_backend` vaut
`auto`, `system` ou `manual`. Les modules de plateforme ne sont importés ici et
dans les fournisseurs : le reste du serveur ne connaît que le contrat.
"""

from __future__ import annotations

import os
import platform
from collections.abc import Sequence
from typing import Any

from .capture.base import AudioLevel, CaptureProvider
from .capture.none import NoneCaptureProvider
from .capture.pulse import PulseCaptureProvider
from .capture.wasapi import WasapiCaptureProvider
from .media.base import (
    MediaProvider,
    NowPlaying,
    PlaybackState,
    match_playback,
    normalize_text,
    text_similarity,
)
from .media.manual import ManualMediaProvider
from .media.mpris import MprisMediaProvider
from .media.smtc import SmtcMediaProvider

__all__ = [
    "AudioLevel",
    "CaptureProvider",
    "MediaProvider",
    "NowPlaying",
    "PlaybackState",
    "get_capture_provider",
    "get_media_provider",
    "match_playback",
    "normalize_text",
    "text_similarity",
]

MODES = ("auto", "system", "manual")

# macOS n'a pas de backend complet en v1 : MediaRemote est une API privée
# fragile, et ScreenCaptureKit demande une autorisation, une signature et un
# travail d'intégration. Le mode dégradé est assumé et expliqué, jamais silencieux.
MACOS_MEDIA_REASON = (
    "macOS : métadonnées du lecteur indisponibles en v1 (MediaRemote est une API "
    "privée). Mode manuel actif, le dépôt de fichier reste utilisable."
)
MACOS_CAPTURE_REASON = (
    "macOS : capture audio système indisponible en v1 (ScreenCaptureKit demande "
    "une autorisation et une signature). Le show reste utilisable sans niveau capté."
)


def _mode_from(settings: Any) -> str:
    raw = getattr(settings, "audio_backend", "auto") if settings is not None else "auto"
    mode = str(raw or "auto").strip().lower()
    return mode if mode in MODES else "auto"


def _platform_media_candidates(system_name: str) -> list[MediaProvider]:
    # Un playerctl explicite est un point d'entrée de test multiplateforme :
    # il doit remplacer le backend natif, qui n'existe pas sur macOS et qui
    # n'écoute pas le même protocole sur Windows. Sans lui, les parcours
    # navigateur ne peuvent pas simuler un lecteur hors Linux.
    if (os.environ.get("NIGHTLIGHT_PLAYERCTL") or "").strip() != "":
        return [MprisMediaProvider()]
    # Point d'extension : chaque plateforme ajoute son fournisseur ici, sans
    # toucher au reste du serveur.
    if system_name == "Linux":
        return [MprisMediaProvider()]
    if system_name == "Windows":
        return [SmtcMediaProvider()]
    if system_name == "Darwin":
        return [ManualMediaProvider(name="macos", reason=MACOS_MEDIA_REASON)]
    return []


def _platform_capture_candidates(system_name: str) -> list[CaptureProvider]:
    # Point d'extension : une capture macOS passerait par ScreenCaptureKit.
    if system_name == "Linux":
        return [PulseCaptureProvider()]
    if system_name == "Windows":
        return [WasapiCaptureProvider()]
    if system_name == "Darwin":
        return [NoneCaptureProvider(name="macos", reason=MACOS_CAPTURE_REASON)]
    return []


def get_media_provider(
    settings: Any = None,
    *,
    platform_name: str | None = None,
    candidates: Sequence[MediaProvider] | None = None,
) -> MediaProvider:
    """Fournisseur média effectif pour le mode demandé.

    - `auto` : premier backend système disponible, sinon mode manuel ;
    - `system` : backend système uniquement, même indisponible (jamais d'exception) ;
    - `manual` : aucun backend système, état explicite `available: false`.

    `platform_name` et `candidates` existent pour les tests : ils rendent la
    sélection indépendante de la machine qui exécute la suite.
    """
    system_name = platform_name or platform.system()
    mode = _mode_from(settings)
    if mode == "manual":
        return ManualMediaProvider()
    providers = (
        list(candidates) if candidates is not None else _platform_media_candidates(system_name)
    )
    if mode == "system":
        if providers:
            return providers[0]
        return ManualMediaProvider(
            name="system",
            reason=f"Aucun backend média système sous {system_name}.",
        )
    for provider in providers:
        if provider.available():
            return provider
    if providers:
        reason = f"{providers[0].detail()}, mode manuel."
    else:
        reason = f"Aucun backend média disponible sous {system_name}, mode manuel."
    return ManualMediaProvider(reason=reason)


def get_capture_provider(
    settings: Any = None,
    *,
    platform_name: str | None = None,
    candidates: Sequence[CaptureProvider] | None = None,
) -> CaptureProvider:
    """Fournisseur de capture audio effectif pour le mode demandé."""
    system_name = platform_name or platform.system()
    mode = _mode_from(settings)
    if mode == "manual":
        return NoneCaptureProvider()
    providers = (
        list(candidates) if candidates is not None else _platform_capture_candidates(system_name)
    )
    if mode == "system":
        if providers:
            return providers[0]
        return NoneCaptureProvider(
            name="system",
            reason=f"Aucun backend de capture audio système sous {system_name}.",
        )
    for provider in providers:
        if provider.available():
            return provider
    if providers:
        reason = f"{providers[0].detail()}, capture désactivée."
    else:
        reason = f"Aucun backend de capture audio sous {system_name}, capture désactivée."
    return NoneCaptureProvider(reason=reason)
