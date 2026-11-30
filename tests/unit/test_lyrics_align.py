"""Alignement mot à mot : fonctions pures, sans Whisper."""

from __future__ import annotations

from server.lyrics.align import (
    LyricsAlignment,
    Pace,
    align_lines,
    match_tokens,
    next_live_chunk,
    normalize,
    plan_chunks,
    suspect_word_timings,
    tokens,
)


def lines() -> list[dict[str, object]]:
    return [
        {"text": "Mais on progresse quand les problèmes oppressent", "startMs": 0, "endMs": 4000},
        {"text": "Il faut garder la tête froide", "startMs": 4000, "endMs": 7000},
        {"text": "Instrumental", "startMs": 7000, "endMs": 20000},
        {"text": "Dernier refrain", "startMs": 20000, "endMs": 24000},
    ]


def heard(offset: int = 0) -> list[dict[str, object]]:
    words = [
        ("Mais", 0),
        ("on", 250),
        ("progresse", 500),
        ("quand", 900),
        ("les", 1150),
        ("problemes", 1400),
        ("oppressent", 1900),
        ("Il", 4000),
        ("faut", 4200),
        ("garder", 4500),
        ("la", 4800),
        ("tete", 5000),
        ("froide", 5300),
        ("Dernier", 20000),
        ("refrain", 20400),
    ]
    return [
        {"text": text, "startMs": start + offset, "endMs": start + offset + 200}
        for text, start in words
    ]


def test_tokens_et_normalisation() -> None:
    assert tokens("J'avais une boule noire, au fond") == [
        "J'avais",
        "une",
        "boule",
        "noire",
        "au",
        "fond",
    ]
    assert normalize("Problèmes") == "problemes"
    assert normalize("TÊTE") == "tete"


def test_apparie_malgre_les_erreurs_de_transcription() -> None:
    known = ["mais", "on", "progresse", "quand", "les", "problemes", "oppressent"]
    heard_words = ["mais", "on", "progasse", "quand", "les", "problemes", "oppressent"]
    pairs = match_tokens(known, heard_words)
    # Tous les mots sont appariés, y compris celui que Whisper a mal entendu.
    assert pairs == list(range(7))


def test_remplit_les_mots_sans_correspondance() -> None:
    result = align_lines(lines(), [0, 1, 3], heard())
    assert set(result) == {0, 1, 3}
    first = result[0]
    assert len(first) == 7
    assert first[0]["text"] == "Mais"
    assert first[-1]["endMs"] > first[0]["startMs"]
    # Les bornes de la ligne sont respectées.
    assert first[0]["startMs"] >= 0
    assert first[-1]["endMs"] <= 4_200
    for current, following in zip(first, first[1:], strict=False):
        assert current["endMs"] <= following["startMs"]


def test_planifie_des_lots_courts() -> None:
    lines_ = [
        {"text": f"ligne {index}", "startMs": index * 4000, "endMs": index * 4000 + 3500}
        for index in range(20)
    ]
    chunks = plan_chunks(lines_)
    assert len(chunks) > 1
    assert all(chunk.end_ms - chunk.start_ms <= 30_000 for chunk in chunks)
    assert chunks[0].line_indices[0] == 0
    assert chunks[-1].line_indices[-1] == 19


def test_cache_deja_aligne_injecte_dans_le_payload(tmp_path) -> None:
    aligner = LyricsAlignment(tmp_path, enabled=False)
    payload = {
        "recordId": 7,
        "wordSynced": False,
        "lines": [
            {"text": "premier vers", "startMs": 0, "endMs": 2000, "words": []},
            {"text": "second vers", "startMs": 2000, "endMs": 4000, "words": []},
        ],
    }
    assert aligner.apply_cached(payload) is False
    (tmp_path / "7.json").write_text(
        '{"recordId": 7, "version": 3, "done": true, "model": "small", '
        '"lines": [{"index": 1, "words": [{"text": "second", "startMs": 2100, "endMs": 2400}]}]}',
        encoding="utf-8",
    )
    assert aligner.apply_cached(payload) is True
    assert payload["wordSynced"] is True
    assert payload["lines"][1]["words"][0]["startMs"] == 2100
    assert payload["lines"][0]["words"] == []
    snapshot = aligner.snapshot(7)
    assert snapshot["version"] == 3
    assert snapshot["done"] is True


def test_snapshot_expose_une_erreur_et_arrete_le_sondage(tmp_path) -> None:
    aligner = LyricsAlignment(tmp_path, enabled=True)
    (tmp_path / "9.json").write_text(
        '{"recordId": 9, "version": 0, "done": true, "lines": [], "error": "boom"}',
        encoding="utf-8",
    )
    snapshot = aligner.snapshot(9)
    assert snapshot["done"] is True
    assert snapshot["error"] == "boom"


def test_detecte_les_timings_mot_a_mot_suspects() -> None:
    bons = [
        {
            "text": "un deux trois",
            "words": [
                {"text": "un", "startMs": 0, "endMs": 210},
                {"text": "deux", "startMs": 260, "endMs": 640},
                {"text": "trois", "startMs": 700, "endMs": 880},
            ],
        },
        {
            "text": "quatre cinq",
            "words": [
                {"text": "quatre", "startMs": 900, "endMs": 1330},
                {"text": "cinq", "startMs": 1380, "endMs": 1500},
            ],
        },
    ]
    assert suspect_word_timings(bons) is False
    egaux = [
        {
            "text": "a b c",
            "words": [
                {"text": "a", "startMs": 0, "endMs": 200},
                {"text": "b", "startMs": 200, "endMs": 400},
                {"text": "c", "startMs": 400, "endMs": 600},
            ],
        }
    ]
    assert suspect_word_timings(egaux) is True
    nuls = [{"text": "a b", "words": [{"text": "a", "startMs": 0, "endMs": 0}] * 2}]
    assert suspect_word_timings(nuls) is True
    assert suspect_word_timings([]) is True


def test_priorise_le_lot_de_la_position_de_lecture() -> None:
    lines_ = [
        {"text": f"ligne {index}", "startMs": index * 4000, "endMs": index * 4000 + 3500}
        for index in range(20)
    ]
    chunks = plan_chunks(lines_, start_ms=60_000)
    # Le premier lot traité contient la position de lecture.
    assert chunks[0].start_ms <= 60_000 <= chunks[0].end_ms
    # Puis on avance vers la fin, avant de revenir au début.
    assert chunks[0].line_indices[0] > 0
    assert chunks[-1].line_indices[0] < chunks[0].line_indices[0]
    assert sorted(index for chunk in chunks for index in chunk.line_indices) == list(range(20))
    starts = [chunk.start_ms for chunk in chunks]
    retour = starts.index(min(starts))
    assert starts[:retour] == sorted(starts[:retour])
    assert starts[retour:] == sorted(starts[retour:])


def test_avance_le_depart_du_temps_de_calcul() -> None:
    lines_ = [
        {"text": f"ligne {index}", "startMs": index * 4000, "endMs": index * 4000 + 3500}
        for index in range(20)
    ]
    chunks = plan_chunks(lines_, start_ms=60_000, lead_ms=8_000)
    # On vise le lot qui sera encore à l'écran quand le premier résultat arrive.
    assert chunks[0].end_ms >= 68_000
    assert chunks[0].start_ms <= 68_000


def test_estime_le_cout_d_un_lot_sur_les_mesures() -> None:
    pace = Pace(0.35)
    assert pace.estimate_ms(12_000) == 4_200
    # Un lot de 12 s calculé en 12 s : le calcul suit à peine le temps réel.
    pace.record(12_000, 12_000)
    assert pace.estimate_ms(12_000) == 12_000
    # Le coût retenu est le médian : une mesure aberrante ne fait pas dériver.
    pace.record(12_000, 1_000_000)
    pace.record(12_000, 12_000)
    assert pace.estimate_ms(12_000) == 12_000


def test_saute_les_lots_deja_depasses_par_la_lecture() -> None:
    lines_ = [
        {"text": f"ligne {index}", "startMs": index * 4000, "endMs": index * 4000 + 3500}
        for index in range(20)
    ]
    chunks = plan_chunks(lines_)
    # Lecture à 60 s, 4 s de calcul : on vise 64 s, donc on abandonne les lots
    # qui se terminent avant.
    jump = next_live_chunk(chunks, 0, 60_000, 4_000)
    assert jump is not None
    assert chunks[jump].end_ms >= 64_000
    assert all(chunk.end_ms < 64_000 for chunk in chunks[:jump])
    # Plus rien devant : le calcul s'arrête au lieu de courir après le son.
    assert next_live_chunk(chunks, 0, 10_000_000, 4_000) is None
    # Le lot courant est conservé tant qu'il finit après la cible.
    assert next_live_chunk(chunks, 0, 0, 0) == 0


def test_injecte_un_alignement_partiel_sans_attendre_la_fin(tmp_path) -> None:
    aligner = LyricsAlignment(tmp_path, enabled=False)
    payload = {
        "recordId": 11,
        "wordSynced": False,
        "lines": [
            {"text": "premier vers", "startMs": 0, "endMs": 2000, "words": []},
            {"text": "second vers", "startMs": 2000, "endMs": 4000, "words": []},
        ],
    }
    (tmp_path / "11.json").write_text(
        '{"recordId": 11, "version": 1, "done": true, "partial": true, '
        '"model": "small", '
        '"lines": [{"index": 0, "words": [{"text": "premier", "startMs": 100, '
        '"endMs": 400}]}]}',
        encoding="utf-8",
    )
    # Les lignes déjà alignées servent tout de suite, même si le morceau a été
    # quitté en cours de route.
    assert aligner.apply_cached(payload) is True
    assert payload["lines"][0]["words"][0]["startMs"] == 100
    assert payload["lines"][1]["words"] == []


def test_position_de_lecture_rapportee_par_le_client(tmp_path) -> None:
    aligner = LyricsAlignment(tmp_path, enabled=False)
    aligner.report_position(3, 45_000)
    position = aligner._live_position(3, 0)
    assert position is not None
    assert 45_000 <= position < 46_000
    # Sans relevé ni origine, aucune position n'est inventée.
    assert aligner._live_position(4, 0) is None
