"""Inventaire et purge du cache disque, pour la page de gestion.

Le cache mélange plusieurs usages sous `cache_dir` : entrées audio récupérées,
analyses, dépôts locaux, paroles et travail de streamrip. La page de gestion
présente chaque catégorie séparément et ne supprime que ce qui est demandé.
"""

from __future__ import annotations

import shutil
from pathlib import Path
from typing import Any

CACHE_TARGETS = ("audio", "analysis", "local", "lyrics", "streamrip", "all")

LABELS = {
    "audio": "Audio récupéré",
    "analysis": "Analyses",
    "local": "Dépôts locaux",
    "lyrics": "Paroles",
    "streamrip": "Téléchargements temporaires",
}


def _dir_size(path: Path) -> tuple[int, int]:
    total = 0
    files = 0
    if not path.exists():
        return 0, 0
    for child in path.rglob("*"):
        try:
            if child.is_file():
                total += child.stat().st_size
                files += 1
        except OSError:
            continue
    return total, files


def _audio_entries(cache_dir: Path) -> list[Path]:
    """Entrées audio : dossiers directs de `cache_dir` avec `metadata.json`.

    Une erreur de lecture remonte : l'inventaire et la purge ne doivent pas
    affirmer que le dossier est vide alors qu'il est inaccessible.
    """
    return sorted(
        child
        for child in cache_dir.iterdir()
        if child.is_dir() and (child / "metadata.json").is_file()
    )


def _category_dirs(cache_dir: Path) -> dict[str, Path]:
    return {
        "analysis": cache_dir / "analysis",
        "local": cache_dir / "local-uploads",
        "lyrics": cache_dir / "lyrics",
        "streamrip": cache_dir / "streamrip",
    }


def cache_report(cache_dir: Path) -> dict[str, Any]:
    """Taille et nombre d'éléments par catégorie, sans exposer de chemin."""
    audio = _audio_entries(cache_dir)
    audio_bytes = 0
    audio_files = 0
    for entry in audio:
        size, files = _dir_size(entry)
        audio_bytes += size
        audio_files += files
    categories = [
        {
            "id": "audio",
            "label": LABELS["audio"],
            "bytes": audio_bytes,
            "entries": len(audio),
            "files": audio_files,
        }
    ]
    dirs = _category_dirs(cache_dir)
    for target, path in dirs.items():
        size, files = _dir_size(path)
        categories.append(
            {
                "id": target,
                "label": LABELS[target],
                "bytes": size,
                "entries": files,
                "files": files,
            }
        )
    total = sum(category["bytes"] for category in categories)
    return {"totalBytes": total, "categories": categories}


def _clear_dir(path: Path) -> None:
    # Une suppression partielle doit remonter : sans ça, l'endpoint répondrait
    # « purgé » alors que des fichiers restent sur disque.
    if path.exists():
        shutil.rmtree(path)
    path.mkdir(parents=True, exist_ok=True)


def purge_cache(cache_dir: Path, target: str) -> dict[str, Any]:
    """Supprime une catégorie (ou tout) puis renvoie l'inventaire à jour."""
    if target not in CACHE_TARGETS:
        raise ValueError(f"Catégorie de cache inconnue : {target!r}.")
    if target in {"audio", "all"}:
        for entry in _audio_entries(cache_dir):
            if entry.exists():
                shutil.rmtree(entry)
    if target == "all":
        for path in _category_dirs(cache_dir).values():
            _clear_dir(path)
    elif target in _category_dirs(cache_dir):
        _clear_dir(_category_dirs(cache_dir)[target])
    return cache_report(cache_dir)
