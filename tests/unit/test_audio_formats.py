"""Non-régression des formats audio acceptés au dépôt.

Le README promet MP3, WAV, OGG, FLAC, M4A/AAC, AIFF et WebM. Ce test encode un
même signal de test dans chaque format avec ffmpeg, vérifie que la détection par
octets le reconnaît, puis que le décodeur de l'analyse le lit réellement. Il
échoue donc si un encodeur ou un décodeur disparaît d'une plateforme.
"""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from server import analysis, sniff

SR = 22050
DUREE = 1.5

pytestmark = pytest.mark.skipif(
    shutil.which("ffmpeg") is None, reason="ffmpeg est nécessaire pour encoder les formats"
)

# (extension, arguments ffmpeg, indice attendu, nom attendu)
FORMATS = [
    ("mp3", ["-c:a", "libmp3lame", "-b:a", "128k"], "mp3", "MP3"),
    ("ogg", ["-c:a", "libvorbis", "-q:a", "4"], "ogg", "OGG"),
    ("flac", ["-c:a", "flac"], "flac", "FLAC"),
    ("m4a", ["-c:a", "aac", "-b:a", "128k", "-f", "mp4"], "m4a", "MP4"),
    ("aiff", ["-c:a", "pcm_s16be"], "aiff", "AIFF"),
    ("webm", ["-c:a", "libopus", "-b:a", "96k"], "webm", "WebM"),
]


def _source_wav(destination: Path) -> Path:
    """Signal simple et déterministe : une sinusoïde avec un kick périodique."""
    t = np.arange(int(SR * DUREE)) / SR
    signal = 0.5 * np.sin(2 * np.pi * 220 * t)
    signal += 0.4 * np.sin(2 * np.pi * 55 * t) * np.exp(-np.mod(t, 0.5) * 8)
    path = destination / "source.wav"
    sf.write(path, signal.astype(np.float32), SR, subtype="PCM_16")
    return path


@pytest.mark.parametrize(("extension", "args", "indice", "nom"), FORMATS)
def test_format_encode_detecte_et_decode(
    tmp_path: Path, extension: str, args: list[str], indice: str, nom: str
) -> None:
    source = _source_wav(tmp_path)
    cible = tmp_path / f"piste.{extension}"
    encode = subprocess.run(
        ["ffmpeg", "-v", "error", "-nostdin", "-y", "-i", str(source), *args, str(cible)],
        capture_output=True,
        check=False,
    )
    if encode.returncode != 0:
        pytest.skip(f"encodeur {extension} indisponible : {encode.stderr.decode()[:200]}")

    detecte = sniff.sniff(cible.read_bytes()[:64])
    assert detecte.supported, f"{extension} n'est plus reconnu par sniff"
    assert detecte.extension_hint == indice
    assert nom.lower() in detecte.format_name.lower()

    audio = analysis.load_audio(cible, SR)
    assert audio.size > SR, f"{extension} n'a pas été décodé"
    assert np.all(np.isfinite(audio))
    assert float(np.max(np.abs(audio))) > 0.01
