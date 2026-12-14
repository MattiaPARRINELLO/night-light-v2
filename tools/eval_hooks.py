"""Évalue le prototype de motifs courts (tools/hooks_motifs.py).

Trois bancs reproductibles :
- synthétique : motifs de 4 mesures plantés, distracteurs de même timbre, même
  grille d'accords et même énergie mais mélodies différentes ;
- dramatique : corpus de `tests/support/drama_corpus.json`, sans motif mélodique
  planté (contrôle négatif) ;
- réel : titres du cache local associés à `tests/ground-truth/` ou simples
  sondes répétitives (One More Time, Bolero).

Le script n'écrit rien dans le dépôt sauf la sortie JSON demandée.

Usage :
    uv run python tools/eval_hooks.py synth --dir /tmp/hooks-synth
    uv run python tools/eval_hooks.py drama --dir /tmp/hooks-drama
    uv run python tools/eval_hooks.py real --titre Focus=/cache/.../audio.mp3
    uv run python tools/eval_hooks.py synth --json /tmp/synth.json
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parent))

from hooks_motifs import (  # noqa: E402
    DEFAULT_THRESHOLD,
    SAMPLE_RATE,
    analyze_file,
)

ROOT = Path(__file__).resolve().parents[1]
GROUND_TRUTH_DIR = ROOT / "tests" / "ground-truth"
DRAMA_MANIFEST = ROOT / "tests" / "support" / "drama_corpus.json"
THRESHOLDS = [0.70, 0.75, 0.80, 0.85, 0.90]

SYNTH_BPM = 110.0
SYNTH_SEED = 42

MOTIF_A = [
    (0, 1),
    (2, 1),
    (4, 1),
    (7, 1),
    (4, 1),
    (2, 1),
    (0, 2),
    (2, 1),
    (4, 1),
    (5, 1),
    (4, 1),
    (2, 2),
    (0, 1),
    (2, 1),
    (4, 2),
    (7, 2),
]
MOTIF_B = [
    (7, 1),
    (5, 1),
    (4, 1),
    (2, 1),
    (0, 1),
    (2, 1),
    (4, 2),
    (2, 1),
    (0, 1),
    (2, 1),
    (4, 1),
    (5, 1),
    (7, 3),
    (4, 1),
]
MOTIF_C = [
    (4, 1),
    (4, 1),
    (2, 1),
    (0, 1),
    (2, 1),
    (4, 1),
    (5, 1),
    (4, 1),
    (2, 1),
    (2, 1),
    (0, 1),
    (2, 1),
    (4, 2),
    (7, 2),
]
MOTIF_D = [
    (0, 1),
    (4, 1),
    (7, 1),
    (4, 1),
    (2, 1),
    (5, 1),
    (4, 2),
    (0, 1),
    (2, 1),
    (4, 1),
    (2, 1),
    (0, 1),
    (2, 2),
    (4, 2),
]
VARIANT_A2 = [
    (7, 2),
    (4, 2),
    (2, 1),
    (0, 1),
    (4, 1),
    (5, 1),
    (4, 1),
    (2, 2),
    (0, 1),
    (7, 1),
    (4, 1),
    (2, 1),
    (0, 2),
    (2, 1),
    (4, 1),
    (5, 1),
]
VARIANT_A3 = [
    (4, 1),
    (7, 1),
    (0, 1),
    (4, 1),
    (2, 1),
    (7, 1),
    (4, 1),
    (0, 1),
    (5, 1),
    (4, 1),
    (2, 1),
    (0, 1),
    (7, 1),
    (4, 1),
    (2, 1),
    (0, 1),
]

SYNTHETIC_CASES: dict[str, list[tuple[str, list[tuple[int, float]] | None, bool]]] = {
    "hook_repete": [
        ("intro", None, False),
        ("A", MOTIF_A, True),
        ("B", MOTIF_B, False),
        ("A", MOTIF_A, True),
        ("pont", None, False),
        ("C", MOTIF_C, False),
        ("A", MOTIF_A, True),
        ("D", MOTIF_D, False),
        ("A", MOTIF_A, True),
        ("outro", None, False),
    ],
    "meme_chroma_autre_ordre": [
        ("A", MOTIF_A, True),
        ("variant1", VARIANT_A2, False),
        ("A", MOTIF_A, True),
        ("variant2", VARIANT_A3, False),
        ("A", MOTIF_A, True),
        ("outro", None, False),
    ],
    "melodies_uniques": [
        ("A", MOTIF_A, False),
        ("B", MOTIF_B, False),
        ("C", MOTIF_C, False),
        ("D", MOTIF_D, False),
    ],
}


def _midi(note: int) -> float:
    return 440.0 * 2 ** ((note - 69) / 12)


def _synthesize(phrases: list[tuple[str, Any, bool]]) -> np.ndarray:
    rng = np.random.default_rng(SYNTH_SEED)
    beat = 60.0 / SYNTH_BPM
    bars = len(phrases) * 4
    total = int(SAMPLE_RATE * bars * 4 * beat)
    times = np.arange(total) / SAMPLE_RATE
    local = np.mod(times, beat)
    kick = np.sin(2 * np.pi * 55 * times) * np.exp(-local / 0.11) * 0.9
    snare = np.zeros_like(times)
    for index in range(bars * 4):
        if index % 4 in (1, 3):
            start = int(index * beat * SAMPLE_RATE)
            end = min(total, start + int(0.12 * SAMPLE_RATE))
            duration = np.arange(end - start) / SAMPLE_RATE
            snare[start:end] += rng.standard_normal(end - start) * np.exp(-duration / 0.04) * 0.25
    hats = rng.standard_normal(total) * np.exp(-np.mod(times, beat / 2) / 0.02) * 0.08
    chords = [
        [261.63, 329.63, 392.0],
        [220.0, 261.63, 329.63],
        [174.61, 220.0, 261.63],
        [196.0, 246.94, 293.66],
    ]
    pad = np.zeros_like(times)
    for bar in range(bars):
        gate = (times >= bar * 4 * beat) & (times < (bar + 1) * 4 * beat)
        pad[gate] += sum(np.sin(2 * np.pi * freq * times[gate]) for freq in chords[bar % 4])
        pad[gate] *= 0.14 / 3
    bass = np.sin(2 * np.pi * 65.4 * times) * 0.35
    lead = np.zeros_like(times)
    for phrase_index, (_, notes, _) in enumerate(phrases):
        if notes is None:
            continue
        cursor = phrase_index * 4 * 4 * beat
        for offset, duration in notes:
            start = int(cursor * SAMPLE_RATE)
            end = min(total, int((cursor + duration * beat) * SAMPLE_RATE))
            if start >= total:
                break
            segment = np.arange(end - start) / SAMPLE_RATE
            envelope = np.minimum(segment / 0.015, 1.0) * np.exp(
                -segment / max(0.25, duration * beat * 0.9)
            )
            frequency = _midi(60 + offset)
            lead[start:end] += np.sin(2 * np.pi * frequency * segment) * envelope * 0.5
            lead[start:end] += 0.25 * np.sin(2 * np.pi * 2 * frequency * segment) * envelope
            cursor += duration * beat
    mix = kick + snare + hats + bass + pad + lead
    peak = float(np.max(np.abs(mix)))
    return (mix / max(peak, 1e-9) * 0.9).astype(np.float32)


def write_synthetic_corpus(destination: Path) -> list[dict[str, Any]]:
    destination.mkdir(parents=True, exist_ok=True)
    annotations: list[dict[str, Any]] = []
    beat = 60.0 / SYNTH_BPM
    phrase_seconds = 16.0 * beat
    for name, phrases in SYNTHETIC_CASES.items():
        path = destination / f"{name}.wav"
        sf.write(path, _synthesize(phrases), SAMPLE_RATE)
        annotations.append(
            {
                "name": name,
                "path": str(path),
                "phrases": [
                    {
                        "label": label,
                        "start": round(index * phrase_seconds, 3),
                        "end": round((index + 1) * phrase_seconds, 3),
                        "repeated": repeated,
                    }
                    for index, (label, _, repeated) in enumerate(phrases)
                ],
            }
        )
    return annotations


def _phrase_for_time(phrases: list[dict[str, Any]], time: float, tolerance: float) -> int | None:
    best: tuple[float, int] | None = None
    for index, phrase in enumerate(phrases):
        distance = abs(time - float(phrase["start"]))
        if distance <= tolerance and (best is None or distance < best[0]):
            best = (distance, index)
    return None if best is None else best[1]


def evaluate_synthetic(destination: Path) -> dict[str, Any]:
    annotations = write_synthetic_corpus(destination)
    beat = 60.0 / SYNTH_BPM
    tolerance = 0.6 * 4 * beat
    analyses = {}
    for entry in annotations:
        analyses[entry["name"]] = analyze_file(Path(entry["path"]))
    results: dict[str, Any] = {}
    for threshold in THRESHOLDS:
        tp = fp = fn = 0
        unique = unique_flagged = 0
        per_case: dict[str, Any] = {}
        for entry in annotations:
            analysis = analyses[entry["name"]]
            phrases = entry["phrases"]
            case_tp = case_fp = case_pos = case_unique = case_unique_flagged = 0
            for phrase_index, phrase in enumerate(phrases):
                if phrase["repeated"]:
                    case_pos += 1
                else:
                    case_unique += 1
                nearest: tuple[float, int] | None = None
                for endpoint in analysis.endpoints:
                    distance = abs(endpoint.window.start - float(phrase["start"]))
                    if distance <= tolerance and (nearest is None or distance < nearest[0]):
                        nearest = (distance, endpoint.window.index)
                flagged = False
                correct_partner = False
                if nearest is not None:
                    endpoint = analysis.endpoints[nearest[1]]
                    flagged = endpoint.top_similarity >= threshold
                    if endpoint.top_partner is not None:
                        partner = analysis.endpoints[endpoint.top_partner]
                        partner_phrase = _phrase_for_time(phrases, partner.window.start, tolerance)
                        correct_partner = (
                            partner_phrase is not None
                            and partner_phrase != phrase_index
                            and phrases[partner_phrase]["label"] == phrase["label"]
                        )
                if phrase["repeated"] and flagged and correct_partner:
                    tp += 1
                    case_tp += 1
                elif flagged:
                    fp += 1
                    case_fp += 1
                    if not phrase["repeated"]:
                        unique_flagged += 1
                if phrase["repeated"] and not (flagged and correct_partner):
                    fn += 1
                if not phrase["repeated"] and flagged:
                    case_unique_flagged += 1
            unique += case_unique
            per_case[entry["name"]] = {
                "tp": case_tp,
                "fp": case_fp,
                "positives": case_pos,
                "uniques": case_unique,
                "uniquesSignales": case_unique_flagged,
            }
        precision = tp / max(tp + fp, 1)
        recall = tp / max(tp + fn, 1)
        results[f"{threshold:.2f}"] = {
            "threshold": threshold,
            "precision": round(precision, 3),
            "recall": round(recall, 3),
            "falsePositiveRate": round(unique_flagged / max(unique, 1), 3),
            "tp": tp,
            "fp": fp,
            "fn": fn,
            "phrasesUniques": unique,
            "phrasesUniquesSignalees": unique_flagged,
            "cases": per_case,
        }
    timings = {name: analysis.timings for name, analysis in analyses.items()}
    return {"thresholds": results, "timings": timings, "defaultThreshold": DEFAULT_THRESHOLD}


def evaluate_drama(directory: Path) -> dict[str, Any]:
    manifest = json.loads(DRAMA_MANIFEST.read_text(encoding="utf-8"))
    sys.path.insert(0, str(ROOT / "tests" / "support"))
    from make_drama_corpus import write_track  # noqa: PLC0415

    directory.mkdir(parents=True, exist_ok=True)
    tracks: dict[str, Any] = {}
    for entry in manifest:
        path = directory / f"{entry['name']}.wav"
        if not path.exists():
            write_track(entry, path)
        analysis = analyze_file(path)
        detections = {
            f"{threshold:.2f}": round(
                sum(1 for item in analysis.endpoints if item.top_similarity >= threshold)
                / max(len(analysis.endpoints), 1),
                3,
            )
            for threshold in THRESHOLDS
        }
        tracks[entry["name"]] = {
            "windows": len(analysis.windows),
            "detectionRate": detections,
            "timings": analysis.timings,
        }
    aggregate = {
        f"{threshold:.2f}": round(
            float(np.mean([item["detectionRate"][f"{threshold:.2f}"] for item in tracks.values()])),
            3,
        )
        for threshold in THRESHOLDS
    }
    return {"tracks": tracks, "meanDetectionRate": aggregate}


def _windows_overlapping(
    windows: list[Any], start: float, end: float, coverage: float = 0.7
) -> list[int]:
    selected: list[int] = []
    for window in windows:
        span = max(window.end - window.start, 1e-9)
        overlap = max(0.0, min(window.end, end) - max(window.start, start)) / span
        if overlap >= coverage:
            selected.append(window.index)
    return selected


def evaluate_real(tracks: list[tuple[str, Path]]) -> dict[str, Any]:
    results: dict[str, Any] = {}
    all_positive = all_negative = all_tp = all_fp = 0
    for title, path in tracks:
        ground_truth_path = GROUND_TRUTH_DIR / f"{title.lower()}.json"
        analysis = analyze_file(path)
        if not ground_truth_path.exists():
            flagged = [
                item for item in analysis.endpoints if item.top_similarity >= DEFAULT_THRESHOLD
            ]
            motifs = {item.motif for item in analysis.endpoints if item.motif is not None}
            results[title] = {
                "probe": True,
                "windows": len(analysis.windows),
                "detectionRate": round(len(flagged) / max(len(analysis.endpoints), 1), 3),
                "motifClusters": len(motifs),
                "timings": analysis.timings,
            }
            continue
        ground_truth = json.loads(ground_truth_path.read_text(encoding="utf-8"))
        hook_role = "drop" if title.lower() == "minimum" else "refrain"
        sections = ground_truth.get("sections", [])
        hook_windows: dict[int, int] = {}
        for section_index, section in enumerate(sections):
            if section["role"] != hook_role:
                continue
            for window_index in _windows_overlapping(
                analysis.windows, float(section["start"]), float(section["end"])
            ):
                hook_windows[window_index] = section_index
        per_threshold: dict[str, Any] = {}
        for threshold in THRESHOLDS:
            tp = fp = 0
            for endpoint in analysis.endpoints:
                predicted = endpoint.top_similarity >= threshold
                if not predicted:
                    continue
                is_hook = endpoint.window.index in hook_windows
                partner_is_hook = (
                    endpoint.top_partner is not None and endpoint.top_partner in hook_windows
                )
                if is_hook and partner_is_hook:
                    tp += 1
                else:
                    fp += 1
            positives = len(hook_windows)
            negatives = len(analysis.windows) - positives
            per_threshold[f"{threshold:.2f}"] = {
                "precision": round(tp / max(tp + fp, 1), 3),
                "recall": round(tp / max(positives, 1), 3),
                "falsePositiveRate": round(fp / max(negatives, 1), 3),
                "tp": tp,
                "fp": fp,
                "positives": positives,
                "negatives": negatives,
            }
            if abs(threshold - DEFAULT_THRESHOLD) < 1e-9:
                all_positive += positives
                all_negative += negatives
                all_tp += tp
                all_fp += fp
        results[title] = {
            "probe": False,
            "hookRole": hook_role,
            "windows": len(analysis.windows),
            "hookWindows": len(hook_windows),
            "thresholds": per_threshold,
            "timings": analysis.timings,
        }
    results["_aggregate"] = {
        "threshold": DEFAULT_THRESHOLD,
        "positives": all_positive,
        "negatives": all_negative,
        "tp": all_tp,
        "fp": all_fp,
        "precision": round(all_tp / max(all_tp + all_fp, 1), 3),
        "recall": round(all_tp / max(all_positive, 1), 3),
        "falsePositiveRate": round(all_fp / max(all_negative, 1), 3),
    }
    return results


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)
    synth = subparsers.add_parser("synth")
    synth.add_argument("--dir", type=Path, required=True)
    drama = subparsers.add_parser("drama")
    drama.add_argument("--dir", type=Path, required=True)
    real = subparsers.add_parser("real")
    real.add_argument(
        "--titre",
        action="append",
        required=True,
        metavar="TITRE=CHEMIN",
        help="titre associé à un fichier audio (répétable)",
    )
    for parser_item in (synth, drama, real):
        parser_item.add_argument("--json", type=Path, default=None)
    args = parser.parse_args()
    if args.command == "synth":
        payload = evaluate_synthetic(args.dir)
    elif args.command == "drama":
        payload = evaluate_drama(args.dir)
    else:
        pairs: list[tuple[str, Path]] = []
        for item in args.titre:
            title, raw_path = item.split("=", 1)
            pairs.append((title, Path(raw_path)))
        payload = evaluate_real(pairs)
    text = json.dumps(payload, ensure_ascii=False, indent=2)
    if args.json is not None:
        args.json.write_text(text + "\n", encoding="utf-8")
    print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
