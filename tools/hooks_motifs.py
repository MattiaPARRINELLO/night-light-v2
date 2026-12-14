"""Prototype isolé de reconnaissance de motifs courts (4 mesures) et de hooks.

Ce module est une exploration hors chemin de production : il n'est importé ni
par le serveur d'analyse ni par le plan de spectacle. Il mesure l'auto-similarité
de fenêtres de 16 temps (4 mesures en 4/4) en combinant chroma, timbre (MFCC) et
énergie, puis signale pour chaque fenêtre son meilleur partenaire non recouvrant.

Usage :
    uv run python tools/hooks_motifs.py chemin/vers/morceau.wav [--seuil 0.80]
"""

from __future__ import annotations

import argparse
import json
import math
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import librosa
import numpy as np

SAMPLE_RATE = 22050
HOP_LENGTH = 512
N_MFCC = 13
WINDOW_BEATS = 16
HOP_BEATS = 4
DEFAULT_THRESHOLD = 0.80
# Poids calibrés sur le corpus synthétique à motifs plantés (voir
# tools/eval_hooks.py) : le chroma porte la mélodie, le timbre et l'énergie
# départagent les arrangements proches.
DEFAULT_WEIGHTS = {"chroma": 0.50, "timbre": 0.30, "energy": 0.20}


@dataclass
class Window:
    """Fenêtre glissante de 4 mesures, alignée sur les temps détectés."""

    index: int
    start: float
    end: float
    chroma: np.ndarray
    timbre: np.ndarray
    energy: np.ndarray


@dataclass
class Endpoint:
    """Résultat par fenêtre : meilleur partenaire et appartenance à un motif."""

    window: Window
    top_similarity: float
    top_partner: int | None
    motif: str | None


@dataclass
class HookAnalysis:
    tempo: float
    beats: np.ndarray
    windows: list[Window]
    similarity: np.ndarray
    endpoints: list[Endpoint]
    timings: dict[str, float]
    threshold: float


def _sync_matrix(
    matrix: np.ndarray,
    frame_times: np.ndarray,
    beats: np.ndarray,
) -> np.ndarray:
    """Moyenne une matrice (dimensions x frames) sur chaque intervalle de temps."""
    columns: list[np.ndarray] = []
    for index in range(max(0, beats.size - 1)):
        start = float(beats[index])
        end = float(beats[index + 1])
        mask = (frame_times >= start) & (frame_times < end)
        if mask.any():
            columns.append(matrix[:, mask].mean(axis=1))
        elif columns:
            columns.append(columns[-1])
        else:
            columns.append(np.zeros(matrix.shape[0], dtype=float))
    if not columns:
        return np.zeros((matrix.shape[0], 0), dtype=float)
    return np.column_stack(columns)


def _extract_windows(
    chroma: np.ndarray,
    timbre: np.ndarray,
    energy: np.ndarray,
    beats: np.ndarray,
) -> list[Window]:
    count = chroma.shape[1]
    if count < WINDOW_BEATS:
        return []
    centered_chroma = chroma - chroma.mean(axis=1, keepdims=True)
    centered_timbre = timbre - timbre.mean(axis=1, keepdims=True)
    peak = max(float(np.max(energy)), 1e-9)
    normalized_energy = energy / peak
    windows: list[Window] = []
    for start_index in range(0, count - WINDOW_BEATS + 1, HOP_BEATS):
        end_index = start_index + WINDOW_BEATS
        end_beat = min(end_index, beats.size - 1)
        windows.append(
            Window(
                index=len(windows),
                start=float(beats[start_index]),
                end=float(beats[end_beat]),
                chroma=centered_chroma[:, start_index:end_index],
                timbre=centered_timbre[:, start_index:end_index],
                energy=normalized_energy[start_index:end_index],
            )
        )
    return windows


def _shifted_cosine(left: np.ndarray, right: np.ndarray) -> float:
    """Cosinus maximal sur les rotations temporelles des deux séquences.

    Les fenêtres sont alignées sur les temps, pas sur la mesure : un décalage
    d'un ou deux temps entre deux occurrences ne doit pas tuer la similarité.
    """
    left_centered = left - left.mean(axis=0, keepdims=True)
    right_centered = right - right.mean(axis=0, keepdims=True)
    left_norm = float(np.linalg.norm(left_centered))
    right_norm = float(np.linalg.norm(right_centered))
    if left_norm <= 1e-9 or right_norm <= 1e-9:
        return 0.0
    best = -1.0
    for shift in range(left.shape[0]):
        score = float(np.sum(left_centered * np.roll(right_centered, shift, axis=0)))
        best = max(best, score)
    return max(0.0, best / (left_norm * right_norm))


def _energy_similarity(left: np.ndarray, right: np.ndarray) -> float:
    left_centered = left - left.mean()
    right_centered = right - right.mean()
    denominator = float(np.linalg.norm(left_centered) * np.linalg.norm(right_centered))
    contour = 0.0
    if denominator > 1e-9:
        for shift in range(left.size):
            score = float(np.dot(left_centered, np.roll(right_centered, shift)))
            contour = max(contour, score / denominator)
        contour = max(0.0, contour)
    delta = abs(float(left.mean() - right.mean())) + abs(float(left.std() - right.std()))
    level = math.exp(-3.0 * delta)
    return 0.5 * contour + 0.5 * level


def window_similarity(
    left: Window,
    right: Window,
    weights: dict[str, float] | None = None,
) -> float:
    """Similarité combinée chroma, timbre et énergie dans [0, 1]."""
    active = weights or DEFAULT_WEIGHTS
    chroma = _shifted_cosine(left.chroma.T, right.chroma.T)
    timbre = _shifted_cosine(left.timbre.T, right.timbre.T)
    energy = _energy_similarity(left.energy, right.energy)
    total = active["chroma"] + active["timbre"] + active["energy"]
    return (
        active["chroma"] * chroma + active["timbre"] * timbre + active["energy"] * energy
    ) / max(total, 1e-9)


def _non_overlapping(left: Window, right: Window) -> bool:
    span = max(left.end - left.start, 1e-9)
    return abs(left.start - right.start) >= 0.9 * span


def build_similarity_matrix(
    windows: list[Window],
    weights: dict[str, float] | None = None,
) -> np.ndarray:
    count = len(windows)
    matrix = np.zeros((count, count), dtype=float)
    for left in range(count):
        for right in range(left + 1, count):
            score = window_similarity(windows[left], windows[right], weights)
            matrix[left, right] = score
            matrix[right, left] = score
    return matrix


def _assign_motifs(
    windows: list[Window],
    similarity: np.ndarray,
    threshold: float,
) -> list[str | None]:
    """Composantes connexes des paires non recouvrantes au-dessus du seuil."""
    count = len(windows)
    parent = list(range(count))

    def find(node: int) -> int:
        while parent[node] != node:
            parent[node] = parent[parent[node]]
            node = parent[node]
        return node

    def union(left: int, right: int) -> None:
        root_left = find(left)
        root_right = find(right)
        if root_left != root_right:
            parent[max(root_left, root_right)] = min(root_left, root_right)

    for left in range(count):
        for right in range(left + 1, count):
            if similarity[left, right] < threshold:
                continue
            if not _non_overlapping(windows[left], windows[right]):
                continue
            union(left, right)

    groups: dict[int, list[int]] = {}
    for index in range(count):
        groups.setdefault(find(index), []).append(index)
    labels: list[str | None] = [None] * count
    rank = 0
    for members in groups.values():
        linked = len(members) >= 2
        if not linked:
            continue
        rank += 1
        for member in members:
            labels[member] = f"motif-{rank}"
    return labels


def analyze_signal(
    signal: np.ndarray,
    sample_rate: int = SAMPLE_RATE,
    threshold: float = DEFAULT_THRESHOLD,
    weights: dict[str, float] | None = None,
) -> HookAnalysis:
    """Analyse un signal mono enregistré à `sample_rate`."""
    started = time.monotonic()
    signal = np.asarray(signal, dtype=np.float32).reshape(-1)
    if signal.size < sample_rate:
        raise ValueError("signal trop court pour l'analyse")
    tempo, beat_frames = librosa.beat.beat_track(y=signal, sr=sample_rate, hop_length=HOP_LENGTH)
    beats = librosa.frames_to_time(beat_frames, sr=sample_rate, hop_length=HOP_LENGTH)
    feature_started = time.monotonic()
    chroma = librosa.feature.chroma_cqt(y=signal, sr=sample_rate, hop_length=HOP_LENGTH)
    mfcc = librosa.feature.mfcc(y=signal, sr=sample_rate, hop_length=HOP_LENGTH, n_mfcc=N_MFCC)
    rms = librosa.feature.rms(y=signal, hop_length=HOP_LENGTH)[0]
    frame_times = librosa.times_like(rms, sr=sample_rate, hop_length=HOP_LENGTH)
    beat_chroma = _sync_matrix(chroma, frame_times, beats)
    beat_timbre = _sync_matrix(mfcc, frame_times, beats)
    beat_energy = _sync_matrix(rms[None, :], frame_times, beats)[0]
    windows = _extract_windows(beat_chroma, beat_timbre, beat_energy, beats)
    features_done = time.monotonic()
    similarity = build_similarity_matrix(windows, weights)
    similarity_done = time.monotonic()
    labels = _assign_motifs(windows, similarity, threshold)
    endpoints: list[Endpoint] = []
    for index, window in enumerate(windows):
        candidates = [
            other
            for other in range(len(windows))
            if other != index and _non_overlapping(window, windows[other])
        ]
        if not candidates:
            endpoints.append(Endpoint(window, 0.0, None, labels[index]))
            continue
        partner = max(candidates, key=lambda other: similarity[index, other])
        endpoints.append(
            Endpoint(window, float(similarity[index, partner]), partner, labels[index])
        )
    tempo_value = float(np.atleast_1d(tempo)[0])
    return HookAnalysis(
        tempo=tempo_value,
        beats=beats,
        windows=windows,
        similarity=similarity,
        endpoints=endpoints,
        timings={
            "loadAndBeatsSec": round(feature_started - started, 3),
            "featuresSec": round(features_done - feature_started, 3),
            "similaritySec": round(similarity_done - features_done, 3),
            "totalSec": round(similarity_done - started, 3),
        },
        threshold=threshold,
    )


def analyze_file(
    path: Path,
    threshold: float = DEFAULT_THRESHOLD,
    weights: dict[str, float] | None = None,
) -> HookAnalysis:
    loaded = time.monotonic()
    signal, sample_rate = librosa.load(path, sr=SAMPLE_RATE, mono=True)
    load_seconds = time.monotonic() - loaded
    result = analyze_signal(signal, sample_rate, threshold, weights)
    result.timings["decodeSec"] = round(load_seconds, 3)
    result.timings["totalSec"] = round(result.timings["totalSec"] + load_seconds, 3)
    return result


def summary_payload(analysis: HookAnalysis) -> dict[str, Any]:
    motifs: dict[str, list[dict[str, float]]] = {}
    for endpoint in analysis.endpoints:
        if endpoint.motif is None:
            continue
        motifs.setdefault(endpoint.motif, []).append(
            {"start": round(endpoint.window.start, 3), "end": round(endpoint.window.end, 3)}
        )
    matched = [item for item in analysis.endpoints if item.top_similarity >= analysis.threshold]
    return {
        "tempo": round(analysis.tempo, 3),
        "threshold": analysis.threshold,
        "beats": int(analysis.beats.size),
        "windows": len(analysis.windows),
        "matchedWindows": len(matched),
        "motifs": motifs,
        "timings": analysis.timings,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("paths", nargs="+", type=Path, help="fichiers audio à analyser")
    parser.add_argument("--seuil", type=float, default=DEFAULT_THRESHOLD)
    args = parser.parse_args()
    payload = {}
    for path in args.paths:
        analysis = analyze_file(path, threshold=args.seuil)
        payload[str(path)] = summary_payload(analysis)
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
