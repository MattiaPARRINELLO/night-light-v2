"""Alignement mot à mot des paroles connues sur l'audio.

Le texte vient de LRCLIB, donc il est déjà juste. Whisper ne sert pas à le
retranscrire mais à retrouver **quand** chaque mot est chanté. Le résultat est
produit par morceaux de quelques lignes : dès qu'un morceau est aligné, il est
écrit dans le cache et le client peut remplacer les timings d'origine, sans
attendre la fin du morceau.

Le module n'importe `faster_whisper` qu'au moment du calcul : sans le paquet
optionnel `align`, tout le reste du serveur fonctionne et les paroles gardent
leurs timings LRCLIB.
"""

from __future__ import annotations

import importlib.util
import json
import logging
import os
import re
import threading
import unicodedata
from collections import deque
from collections.abc import Iterable
from dataclasses import dataclass
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

_LOGGER = logging.getLogger(__name__)

# Taille d'un lot : environ 30 s de chant, ce qui donne un premier résultat en
# quelques secondes sans perdre le contexte nécessaire à Whisper.
CHUNK_MS = 12_000
PAD_MS = 500
MIN_CHUNK_MS = 3_000
# Retard estimé avant le premier résultat, pour viser le lot qui sera encore
# à l'écran à ce moment-là plutôt que celui qui vient de se terminer.
LEAD_SMALL_MS = 8_000
LEAD_OTHER_MS = 12_000


def lead_for_model(model_size: str) -> int:
    return LEAD_SMALL_MS if model_size in {"tiny", "base", "small"} else LEAD_OTHER_MS


_TOKEN_RE = re.compile(r"[0-9A-Za-zÀ-ÖØ-öø-ÿ'’\-]+")


def tokens(text: str) -> list[str]:
    """Découpe une ligne en mots, ponctuation extérieure retirée."""
    return _TOKEN_RE.findall(text)


def normalize(token: str) -> str:
    """Forme comparable d'un mot : minuscules, sans accents ni ponctuation."""
    decomposed = unicodedata.normalize("NFD", token.lower())
    stripped = "".join(char for char in decomposed if unicodedata.category(char) != "Mn")
    return re.sub(r"[^a-z0-9']", "", stripped)


def similarity(left: str, right: str) -> float:
    """Proximité de deux mots normalisés, 0..1."""
    if left == "" or right == "":
        return 0.0
    if left == right:
        return 1.0
    if len(left) >= 3 and len(right) >= 3 and (left.startswith(right) or right.startswith(left)):
        return 0.9
    return SequenceMatcher(None, left, right).ratio()


def match_tokens(known: list[str], heard: list[str]) -> list[int | None]:
    """Apparie les mots connus aux mots entendus.

    Programmation dynamique classique (Needleman-Wunsch) : un mot connu peut
    être apparié à un mot entendu, ou sauté. Les erreurs de Whisper sont
    tolérées par une similarité partielle, jamais une égalité stricte.
    """
    n = len(known)
    m = len(heard)
    if n == 0 or m == 0:
        return [None] * n
    gap = -0.7
    scores = [[0.0] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        scores[i][0] = scores[i - 1][0] + gap
    for j in range(1, m + 1):
        scores[0][j] = scores[0][j - 1] + gap
    for i in range(1, n + 1):
        left = normalize(known[i - 1])
        row = scores[i]
        previous = scores[i - 1]
        for j in range(1, m + 1):
            ratio = similarity(left, normalize(heard[j - 1]))
            diagonal = previous[j - 1] + (2.2 * ratio - 0.8 if ratio >= 0.55 else -1.2)
            up = previous[j] + gap
            aside = row[j - 1] + gap
            row[j] = max(diagonal, up, aside)

    pairs: list[int | None] = [None] * n
    i = n
    j = m
    while i > 0 and j > 0:
        left = normalize(known[i - 1])
        heard_word = normalize(heard[j - 1])
        ratio = similarity(left, heard_word)
        diagonal = scores[i - 1][j - 1] + (2.2 * ratio - 0.8 if ratio >= 0.55 else -1.2)
        if abs(scores[i][j] - diagonal) < 1e-9 and ratio >= 0.55:
            pairs[i - 1] = j - 1
            i -= 1
            j -= 1
        elif abs(scores[i][j] - (scores[i - 1][j] + gap)) < 1e-9:
            i -= 1
        else:
            j -= 1
    return pairs


@dataclass(frozen=True)
class Chunk:
    """Fenêtre d'audio à faire écouter à Whisper."""

    start_ms: int
    end_ms: int
    line_indices: tuple[int, ...]


def suspect_word_timings(lines: Iterable[dict[str, Any]]) -> bool:
    """Vrai si les timings mot à mot fournis semblent artificiels ou cassés.

    LRCLIB fournit parfois un découpage mot à mot de qualité inégale : durées
    toutes identiques, mots de durée nulle, ou débuts qui reculent. Dans ces cas
    seulement, Whisper vaut le détour même si le morceau est déjà « mot à mot ».
    """
    total = 0
    zero = 0
    equal = 0
    disorder = 0
    for line in lines:
        words = line.get("words") or []
        previous_start: int | None = None
        previous_duration: int | None = None
        for word in words:
            try:
                start = int(word.get("startMs", 0))
                end = int(word.get("endMs", 0))
            except (TypeError, ValueError, AttributeError):
                zero += 1
                total += 1
                continue
            duration = end - start
            if duration <= 0:
                zero += 1
            if previous_duration is not None and abs(duration - previous_duration) <= 2:
                equal += 1
            if previous_start is not None and start < previous_start - 10:
                disorder += 1
            previous_start = start
            previous_duration = duration
            total += 1
    if total == 0:
        return True
    return zero / total > 0.08 or equal / max(1, total - 1) > 0.5 or disorder > 0


def plan_chunks(
    lines: Iterable[dict[str, Any]],
    max_ms: int = CHUNK_MS,
    start_ms: int = 0,
    lead_ms: int = 0,
) -> list[Chunk]:
    """Groupe les lignes datées en fenêtres d'environ 12 s.

    Quand `start_ms` est fourni, le lot qui contient cette position passe en
    premier, puis les suivants, puis ceux d'avant. `lead_ms` avance le point de
    départ du temps de calcul estimé : on traite le lot qui sera encore à
    l'écran quand le premier résultat arrive, pas celui qui vient de finir.
    """
    timed: list[tuple[int, int, int]] = []
    for index, line in enumerate(lines):
        try:
            start = int(line.get("startMs", 0))
            end = int(line.get("endMs", 0))
        except (TypeError, ValueError):
            continue
        if end - start < 200:
            continue
        timed.append((index, max(0, start), end))
    if not timed:
        return []

    chunks: list[Chunk] = []
    current: list[tuple[int, int, int]] = []
    for index, start, end in timed:
        if current and end - current[0][1] > max_ms:
            chunks.append(_chunk_from(current))
            current = []
        current.append((index, start, end))
    if current:
        chunks.append(_chunk_from(current))
    if start_ms <= 0 or not chunks:
        return chunks
    target = start_ms + max(0, lead_ms)
    first = next(
        (position for position, chunk in enumerate(chunks) if chunk.end_ms >= target),
        len(chunks) - 1,
    )
    return chunks[first:] + chunks[:first]


def _chunk_from(entries: list[tuple[int, int, int]]) -> Chunk:
    start = max(0, entries[0][1] - PAD_MS)
    end = max(start + MIN_CHUNK_MS, entries[-1][2] + PAD_MS)
    return Chunk(start_ms=start, end_ms=end, line_indices=tuple(entry[0] for entry in entries))


def _word_weight(word: dict[str, Any]) -> int:
    parts = tokens(str(word.get("text", "")))
    return max(1, len(parts[0])) if parts else 1


def _distribute(
    words: list[dict[str, Any]],
    from_ms: int,
    to_ms: int,
) -> None:
    """Répartit les mots sans timing entre deux bornes, au prorata des lettres."""
    missing = [word for word in words if word.get("startMs") is None]
    if not missing:
        return
    weights = [_word_weight(word) for word in missing]
    total = sum(weights) or len(missing)
    cursor = from_ms
    span = max(60 * len(missing), to_ms - from_ms)
    for word, weight in zip(missing, weights, strict=False):
        length = max(60, int(span * weight / total))
        word["startMs"] = cursor
        word["endMs"] = min(to_ms, cursor + length) if to_ms > cursor else cursor + length
        cursor = word["endMs"]


def align_lines(
    lines: list[dict[str, Any]],
    line_indices: Iterable[int],
    heard: list[dict[str, Any]],
) -> dict[int, list[dict[str, Any]]]:
    """Aligne les mots des lignes demandées sur les mots entendus.

    `heard` contient des dicts `{text, startMs, endMs}` absolus, triés.
    Retourne, par index de ligne, la liste des mots avec leurs bornes.
    """
    selected = list(line_indices)
    known: list[str] = []
    owners: list[tuple[int, int]] = []
    for line_index in selected:
        line = lines[line_index]
        line_tokens = tokens(str(line.get("text", "")))
        for token_index, token in enumerate(line_tokens):
            known.append(token)
            owners.append((line_index, token_index))

    heard_tokens = [str(word.get("text", "")).strip() for word in heard]
    pairs = match_tokens(known, heard_tokens)

    per_line: dict[int, list[dict[str, Any]]] = {}
    for (line_index, _token_index), token, match in zip(owners, known, pairs, strict=False):
        bucket = per_line.setdefault(line_index, [])
        if match is None:
            bucket.append({"text": token, "startMs": None, "endMs": None})
            continue
        word = heard[match]
        start = int(word.get("startMs") or 0)
        end = int(word.get("endMs") or start + 80)
        bucket.append({"text": token, "startMs": start, "endMs": max(start + 60, end)})

    for line_index in selected:
        line = lines[line_index]
        start = max(0, int(line.get("startMs", 0)))
        end = max(start + 200, int(line.get("endMs", start + 200)))
        words = per_line.get(line_index, [])
        if not words:
            continue
        # Les mots sans correspondance se répartissent entre leurs voisins.
        run: list[dict[str, Any]] = []
        previous_end = start
        for word in words + [{"text": "", "startMs": end, "endMs": end}]:
            if word.get("startMs") is None:
                run.append(word)
                continue
            if run:
                _distribute(run, previous_end, int(word["startMs"]))
                run = []
            previous_end = int(word["endMs"])
        # Bornes et monotonie : une ligne ne déborde pas sur la suivante.
        cursor = start
        for word in words:
            word["startMs"] = max(cursor, int(word["startMs"]))
            word["endMs"] = max(word["startMs"] + 60, int(word["endMs"]))
            cursor = word["endMs"]
        per_line[line_index] = words
    return per_line


class LyricsAlignment:
    """Cache disque et file de calcul de l'alignement mot à mot."""

    def __init__(
        self,
        cache_dir: Path,
        *,
        model_size: str = "medium",
        enabled: bool = True,
    ) -> None:
        self.cache_dir = Path(cache_dir)
        self.model_size = model_size
        self.enabled = enabled and importlib.util.find_spec("faster_whisper") is not None
        self._lock = threading.Lock()
        self._queue: deque[tuple[int, Path, list[dict[str, Any]], int]] = deque()
        self._queued: set[int] = set()
        self._thread: threading.Thread | None = None
        self._model: Any = None

    # ------------------------------------------------------------------ cache

    def _path(self, record_id: int) -> Path:
        return self.cache_dir / f"{int(record_id)}.json"

    def load(self, record_id: int) -> dict[str, Any] | None:
        path = self._path(record_id)
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    def snapshot(self, record_id: int) -> dict[str, Any]:
        data = self.load(record_id)
        result: dict[str, Any] = {
            "available": self.enabled,
            "recordId": int(record_id),
            "version": int((data or {}).get("version", 0)),
            "done": bool((data or {}).get("done", False)),
            "model": (data or {}).get("model", self.model_size),
            "lines": (data or {}).get("lines", []),
        }
        if data is not None and data.get("error"):
            result["error"] = data["error"]
        return result

    def apply_cached(self, payload: dict[str, Any]) -> bool:
        """Injecte les timings déjà alignés dans un payload de paroles."""
        try:
            record_id = int(payload.get("recordId", 0))
        except (TypeError, ValueError):
            return False
        data = self.load(record_id)
        if not data or not data.get("done"):
            return False
        lines = payload.get("lines")
        if not isinstance(lines, list):
            return False
        changed = False
        for entry in data.get("lines", []):
            index = entry.get("index")
            words = entry.get("words")
            if not isinstance(index, int) or not 0 <= index < len(lines) or not words:
                continue
            line = lines[index]
            if isinstance(line, dict):
                line["words"] = words
                changed = True
        if changed:
            payload["wordSynced"] = True
        return changed

    def _save(self, record_id: int, state: dict[str, Any]) -> None:
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        path = self._path(record_id)
        temporary = path.with_suffix(".tmp")
        temporary.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
        os.replace(temporary, path)

    # ------------------------------------------------------------------- file

    def ensure(
        self,
        record_id: int,
        audio_path: Path,
        lines: list[dict[str, Any]],
        *,
        start_ms: int = 0,
    ) -> None:
        """Planifie l'alignement d'un morceau si ce n'est pas déjà fait."""
        if not self.enabled or record_id <= 0:
            return
        if not plan_chunks(lines):
            return
        existing = self.load(record_id)
        if existing is not None and existing.get("done"):
            return
        with self._lock:
            if record_id in self._queued:
                return
            self._queued.add(record_id)
            self._queue.append((record_id, Path(audio_path), lines, max(0, int(start_ms))))
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(
                    target=self._worker, name="lyrics-align", daemon=True
                )
                self._thread.start()

    def _worker(self) -> None:
        while True:
            with self._lock:
                if not self._queue:
                    return
                record_id, audio_path, lines, start_ms = self._queue.popleft()
            try:
                self._run(record_id, audio_path, lines, start_ms=start_ms)
            except Exception as error:  # noqa: BLE001 - un morceau ne tue pas la file
                _LOGGER.exception("Alignement des paroles interrompu · %s", record_id)
                # L'erreur est écrite dans le cache pour que le client arrête de
                # sonder et que le diagnostic soit lisible dans l'endpoint.
                state = self.load(record_id) or {
                    "recordId": record_id,
                    "version": 0,
                    "lines": [],
                    "model": self.model_size,
                }
                state["done"] = True
                state["error"] = f"{type(error).__name__}: {error}"[:300]
                try:
                    self._save(record_id, state)
                except OSError:
                    _LOGGER.warning("Cache d'alignement non écrit après erreur")
            finally:
                with self._lock:
                    self._queued.discard(record_id)

    def _run(
        self,
        record_id: int,
        audio_path: Path,
        lines: list[dict[str, Any]],
        *,
        start_ms: int = 0,
    ) -> None:
        import librosa  # noqa: PLC0415 - dépendance déjà présente, import local
        from faster_whisper import WhisperModel  # noqa: PLC0415 - paquet optionnel

        if self._model is None:
            self._model = WhisperModel(
                self.model_size,
                device="cpu",
                compute_type="int8",
                cpu_threads=os.cpu_count() or 8,
            )
        audio, sample_rate = librosa.load(str(audio_path), sr=16_000, mono=True)
        state = self.load(record_id) or {
            "recordId": record_id,
            "version": 0,
            "done": False,
            "model": self.model_size,
            "lines": [],
        }
        store: dict[int, list[dict[str, Any]]] = {
            int(entry["index"]): list(entry.get("words", [])) for entry in state.get("lines", [])
        }
        language: str | None = None
        for chunk in plan_chunks(lines, start_ms=start_ms, lead_ms=lead_for_model(self.model_size)):
            # Un lot déjà aligné (reprise après une écoute au milieu) n'est pas
            # recalculé : on garde son résultat et on avance.
            if all(store.get(index) for index in chunk.line_indices):
                continue
            start_sample = int(chunk.start_ms * sample_rate / 1000)
            end_sample = int(chunk.end_ms * sample_rate / 1000)
            if end_sample - start_sample < sample_rate // 2:
                continue
            prompt = " ".join(str(lines[index].get("text", "")) for index in chunk.line_indices)[
                :900
            ]
            segments, info = self._model.transcribe(
                audio[start_sample:end_sample],
                language=language,
                initial_prompt=prompt,
                word_timestamps=True,
                vad_filter=False,
                # Le texte est déjà connu : le faisceau réduit et l'absence de
                # contexte glissant doublent le débit sans dégrader l'alignement.
                beam_size=1,
                condition_on_previous_text=False,
            )
            if language is None:
                language = info.language or None
            heard: list[dict[str, Any]] = []
            for segment in segments:
                for word in segment.words or []:
                    heard.append(
                        {
                            "text": word.word,
                            # Le morceau est décodé à 16 kHz : l'offset est exact.
                            "startMs": chunk.start_ms + int(round(word.start * 1000)),
                            "endMs": chunk.start_ms + int(round(word.end * 1000)),
                        }
                    )
            aligned = align_lines(lines, chunk.line_indices, heard)
            if not aligned:
                continue
            store.update(aligned)
            state["lines"] = [
                {"index": index, "words": words} for index, words in sorted(store.items())
            ]
            state["version"] = int(state.get("version", 0)) + 1
            self._save(record_id, state)
            _LOGGER.info(
                "Alignement des paroles · %s · %d lignes · lot %.0f–%.0f s",
                record_id,
                len(state["lines"]),
                chunk.start_ms / 1000,
                chunk.end_ms / 1000,
            )
        state["done"] = True
        state["lines"] = [
            {"index": index, "words": words} for index, words in sorted(store.items())
        ]
        self._save(record_id, state)
