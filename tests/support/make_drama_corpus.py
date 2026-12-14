"""Génère le corpus de référence long du harnais de dramaturgie.

Le manifeste versionné `tests/support/drama_corpus.json` décrit quatre pistes
de 3 à 6 minutes, déterministes, qui couvrent deux structures contrastées, une
structure linéaire et un instrumental. L'audio et les analyses sont écrits hors
git dans `tests/fixtures/drama-corpus/` : ce corpus lourd n'est pas lancé par la
CI standard, seuls le manifeste et les réducteurs sont testés unitairement.

Usage :
    uv run python tests/support/make_drama_corpus.py [destination]
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from make_corpus import to_schema  # noqa: E402

from server.analysis import analyze_file  # noqa: E402
from server.config import load_settings  # noqa: E402

SR = 22050
DEFAULT_MANIFEST = Path(__file__).resolve().with_name("drama_corpus.json")
DEFAULT_DESTINATION = Path(__file__).resolve().parents[1] / "fixtures" / "drama-corpus"
FADE_SEC = 0.8


def _decay(t: np.ndarray, period: float, decay: float) -> np.ndarray:
    local = np.mod(t, max(period, 1e-3))
    return np.exp(-local / max(decay, 1e-4))


def _smooth_gate(t: np.ndarray, start: float, end: float, fade: float) -> np.ndarray:
    """Porte à bords adoucis, étendue de `fade/2` pour fondre deux segments voisins."""
    up = np.clip((t - (start - fade / 2.0)) / fade, 0.0, 1.0)
    down = np.clip(((end + fade / 2.0) - t) / fade, 0.0, 1.0)
    return up * down


def _segment_envelope(t: np.ndarray, segments: list[dict], key: str) -> np.ndarray:
    envelope = np.zeros_like(t)
    for segment in segments:
        start = float(segment["start"])
        end = float(segment["end"])
        value = float(segment.get(key, 0.0))
        if value <= 0.0:
            continue
        gate = _smooth_gate(t, start, end, FADE_SEC)
        if segment.get("build") is True:
            progress = np.clip((t - start) / max(end - start, 1e-3), 0.12, 1.0)
            gate = gate * progress
        envelope += value * gate
    return envelope


def write_track(entry: dict, path: Path) -> None:
    """Écrit une piste déterministe à partir des segments du manifeste."""
    duration = float(entry["duration"])
    bpm = float(entry["bpm"])
    seed = int(entry["seed"])
    segments: list[dict] = list(entry["segments"])
    t = np.arange(int(SR * duration)) / SR
    rng = np.random.default_rng(seed)
    beat = 60.0 / bpm

    kick = np.sin(2 * np.pi * 55 * t) * _decay(t, beat, 0.11)
    snare = rng.standard_normal(t.size) * _decay(t, 2 * beat, 0.09)
    hats = rng.standard_normal(t.size) * _decay(t, beat / 2, 0.018)
    bass = np.sin(2 * np.pi * 82 * t) * (0.6 + 0.4 * np.sin(2 * np.pi * 0.1 * t))
    pad = (
        np.sin(2 * np.pi * 196.0 * t)
        + 0.7 * np.sin(2 * np.pi * 246.94 * t)
        + 0.5 * np.sin(2 * np.pi * 293.66 * t)
    ) * (0.65 + 0.35 * np.sin(2 * np.pi * 0.03 * t))
    noise = rng.standard_normal(t.size)

    drums = _segment_envelope(t, segments, "drums")
    pad_env = _segment_envelope(t, segments, "pad")
    noise_env = _segment_envelope(t, segments, "noise")
    energy_env = _segment_envelope(t, segments, "energy")
    drums_stem = kick * 0.85 + snare * 0.3 + hats * 0.16 + bass * 0.3
    mix = (drums_stem * drums + pad * pad_env * 0.3 + noise * noise_env * 0.35) * (
        0.35 + 0.65 * energy_env
    )

    peak = float(np.max(np.abs(mix)))
    if peak > 0:
        mix = mix / peak * 0.92
    sf.write(path, mix.astype(np.float32), SR, subtype="PCM_16")


def load_manifest(path: Path) -> list[dict]:
    return json.loads(path.read_text(encoding="utf-8"))


def main() -> None:
    destination = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_DESTINATION
    destination.mkdir(parents=True, exist_ok=True)
    manifest = load_manifest(DEFAULT_MANIFEST)
    settings = load_settings()
    summary: list[dict] = []

    for entry in manifest:
        name = str(entry["name"])
        wav_path = destination / f"{name}.wav"
        json_path = destination / f"{name}.json"
        if not wav_path.exists():
            write_track(entry, wav_path)
        if not json_path.exists() or json_path.stat().st_mtime < wav_path.stat().st_mtime:
            started = time.monotonic()
            result = analyze_file(wav_path, settings)
            schema = to_schema(result)
            json_path.write_text(
                json.dumps(schema, ensure_ascii=False, separators=(",", ":")),
                encoding="utf-8",
            )
            elapsed = time.monotonic() - started
            print(f"analysé : {name} ({duration(entry):.0f} s) en {elapsed:.1f} s")
        else:
            schema = json.loads(json_path.read_text(encoding="utf-8"))
        summary.append(
            {
                "name": name,
                "titre": entry["titre"],
                "structure": entry["structure"],
                "instrumental": bool(entry.get("instrumental", False)),
                "duration": schema["duration"],
                "tempo": schema["tempo"],
                "meter": schema["meter"],
                "sections": len(schema["sections"]),
                "builds": len(schema["builds"]),
                "json": json_path.name,
                "wav": wav_path.name,
            }
        )
        print(
            f"{name:31s} {schema['duration']:6.1f} s  "
            f"{schema['tempo']:7.3f} BPM  meter {schema['meter']}  "
            f"{len(schema['sections'])} sections  {len(schema['builds'])} montées"
        )

    (destination / "manifest.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"\nCorpus long écrit dans {destination}")


def duration(entry: dict) -> float:
    return float(entry["duration"])


if __name__ == "__main__":
    main()
