# -*- mode: python ; coding: utf-8 -*-
"""Spec PyInstaller pour le serveur embarqué Night Light."""

import os
from PyInstaller.utils.hooks import collect_data_files, collect_submodules

block_cipher = None

# Données librosa (modèles, etc.)
# `collect_data_files` ramasse aussi les caches numba précompilés
# (`__pycache__/*.nbc`), qui embarquent le chemin absolu de la machine de
# build. On les exclut : ils sont recompilés au premier usage, et un artefact
# publié ne doit pas révéler ce chemin.
datas = [
    entry
    for entry in collect_data_files("librosa")
    if "__pycache__" not in entry[0] and not entry[0].endswith((".nbc", ".nbi"))
]
ROOT = SPECPATH
PROJECT = os.path.abspath(os.path.join(SPECPATH, ".."))

dist_dir = os.path.join(PROJECT, "dist")
if not os.path.isdir(dist_dir):
    raise SystemExit(
        "Le répertoire dist/ est absent. Lancez 'bun run build' avant PyInstaller."
    )

# Front compilé (dist/)
datas += [(os.path.join(PROJECT, "dist"), "dist")]
# Notices
datas += [(os.path.join(PROJECT, "NOTICE"), "."), (os.path.join(PROJECT, "LICENSE"), ".")]

hiddenimports = [
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "librosa",
    "soundfile",
    "numba",
    "scipy",
    "sklearn",
    "joblib",
    "platformdirs",
    "fastapi",
    "starlette",
    "pydantic",
    "multipart",
    "soundcard",
]

# Exclusions pour réduire le poids
excludes = [
    "matplotlib",
    "tkinter",
    "PyQt5",
    "PyQt6",
    "PySide2",
    "PySide6",
    "IPython",
    "notebook",
    "jupyter",
    "pytest",
]

a = Analysis(
    [os.path.abspath(os.path.join(ROOT, "entrypoint.py"))],
    pathex=[PROJECT],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=excludes,
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="nightlight-server",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="nightlight",
)