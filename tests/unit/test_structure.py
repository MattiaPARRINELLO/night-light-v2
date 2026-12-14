"""Structure locale et reprises de production sur des courbes synthétiques."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from server.structure import (  # noqa: E402
    _deep_break_drops,
    _late_return,
    align_builds_to_drops,
    detect_structure,
)


def make_curves(duration: float = 120.0) -> dict[str, np.ndarray]:
    rate = 20.0
    times = np.arange(0.0, duration, 1.0 / rate)
    beats = np.arange(0.0, duration, 0.5)
    energy = np.full_like(times, 0.15)
    bass = np.full_like(times, 0.05)
    for start, end, value, low in [
        (20.0, 50.0, 0.80, 0.65),
        (60.0, 100.0, 0.85, 0.70),
    ]:
        window = (times >= start) & (times < end)
        energy[window] = value
        bass[window] = low
    onsets = np.arange(0.0, duration, 2.0)
    chroma = np.ones((12, times.size))
    mfcc = np.ones((13, times.size))
    # Le timbre du bloc final diffère du premier : nouvelle production.
    chroma[:, times >= 60.0] = 2.0
    mfcc[:, times >= 60.0] = 3.0
    return {
        "times": times,
        "beats": beats,
        "energy": energy,
        "bass": bass,
        "onsets": onsets,
        "chroma": chroma,
        "mfcc": mfcc,
        "duration": duration,
    }


def test_reprise_apres_creux_et_pas_la_premiere_exposition() -> None:
    data = make_curves()
    structure = detect_structure(
        [],
        [],
        data["times"],
        data["energy"],
        data["bass"],
        data["beats"],
        data["onsets"],
        data["chroma"],
        data["mfcc"],
        data["duration"],
    )
    starts = [drop["time"] for drop in structure.drops]
    assert starts, "la reprise de 60 s doit être détectée"
    assert min(starts, key=lambda time: abs(time - 60.0)) < 62.0
    # Le premier bloc plein est l'exposition : ce n'est pas une reprise.
    assert all(abs(time - 20.0) > 2.0 for time in starts)


def test_sections_couvrent_le_morceau_sans_trou() -> None:
    data = make_curves()
    structure = detect_structure(
        [],
        [],
        data["times"],
        data["energy"],
        data["bass"],
        data["beats"],
        data["onsets"],
        data["chroma"],
        data["mfcc"],
        data["duration"],
    )
    assert structure.sections
    assert structure.sections[0]["start"] == 0.0
    assert structure.sections[-1]["end"] == data["duration"]
    for previous, following in zip(structure.sections, structure.sections[1:], strict=False):
        assert previous["end"] == following["start"]


def test_reprise_decalee_recalée_sur_le_temps_fort_suivant() -> None:
    """Une frontière molle suivie d'un creux court : l'impact est le temps fort plein."""
    duration = 20.0
    times = np.arange(0.0, duration, 1.0 / 20.0)
    beats = np.arange(0.0, duration, 0.5)
    energy = np.full_like(times, 0.10)
    bass = np.zeros_like(times)
    # La production revient à 10,5 s, après un creux d'une demi-seconde.
    energy[(times >= 10.5) & (times < 19.0)] = 0.90
    bass[(times >= 10.5) & (times < 19.0)] = 0.70
    late = _late_return(energy, bass, times, beats, 10.4, 2.0)
    assert late is not None
    # Le premier temps fort dont la mesure précédente est déjà pleine : 11,0 s.
    assert 10.9 <= late <= 11.1


def test_energie_constante_ne_produit_aucun_drop() -> None:
    duration = 90.0
    rate = 20.0
    times = np.arange(0.0, duration, 1.0 / rate)
    energy = np.full_like(times, 0.6)
    bass = np.full_like(times, 0.5)
    structure = detect_structure(
        [],
        [],
        times,
        energy,
        bass,
        np.arange(0.0, duration, 0.5),
        np.arange(0.0, duration, 2.0),
        np.ones((12, times.size)),
        np.ones((13, times.size)),
        duration,
    )
    assert structure.drops == []


def _structure(
    energy: np.ndarray, bass: np.ndarray, duration: float, switch_at: float | None = None
):
    times = np.arange(0.0, duration, 1.0 / 20.0)
    chroma = np.ones((12, times.size))
    mfcc = np.ones((13, times.size))
    if switch_at is not None:
        chroma[:, times >= switch_at] = 2.0
        mfcc[:, times >= switch_at] = 3.0
    return detect_structure(
        [],
        [],
        times,
        energy,
        bass,
        np.arange(0.0, duration, 0.5),
        np.arange(0.0, duration, 2.0),
        chroma,
        mfcc,
        duration,
    )


def test_reprise_sans_retour_de_basse_et_sans_drop() -> None:
    """Une basse continue n'empêche pas la reprise, mais ne fait pas un drop."""
    duration = 120.0
    times = np.arange(0.0, duration, 1.0 / 20.0)
    energy = np.full_like(times, 0.15)
    bass = np.full_like(times, 0.05)
    energy[(times >= 20.0) & (times < 50.0)] = 0.85
    energy[(times >= 60.0) & (times < 100.0)] = 0.85
    # La basse ne bouge pas : aucun gain de basse, donc aucun drop.
    bass[(times >= 20.0) & (times < 100.0)] = 0.50
    structure = _structure(energy, bass, duration, switch_at=60.0)

    reprises = [reprise["time"] for reprise in structure.reprises]
    assert any(abs(time - 60.0) <= 2.0 for time in reprises)
    assert structure.drops == []
    # Tout drop reste une reprise, par construction.
    assert set(drop["time"] for drop in structure.drops) <= set(reprises)


def test_premiere_entree_apres_un_bloc_faible_mais_audible_est_une_reprise() -> None:
    """Cause B : l'entrée de prod après un bloc réel (0,17) compte comme reprise."""
    duration = 90.0
    times = np.arange(0.0, duration, 1.0 / 20.0)
    energy = np.full_like(times, 0.05)
    bass = np.full_like(times, 0.02)
    energy[(times >= 10.0) & (times < 40.0)] = 0.80
    bass[(times >= 10.0) & (times < 40.0)] = 0.30
    # Le bloc d'intro porte de la matière (au-dessus du silence) sans être plein.
    energy[times < 10.0] = 0.17
    structure = _structure(energy, bass, duration, switch_at=10.0)

    reprises = [reprise["time"] for reprise in structure.reprises]
    assert any(abs(time - 10.0) <= 2.0 for time in reprises)
    # La prod n'avait pas encore démarré : ce n'est pas un drop.
    assert structure.drops == []


def test_premiere_entree_apres_une_intro_silencieuse_reste_l_exposition() -> None:
    """Une intro quasi silencieuse ne fait pas de l'entrée une reprise."""
    duration = 90.0
    times = np.arange(0.0, duration, 1.0 / 20.0)
    energy = np.full_like(times, 0.05)
    bass = np.full_like(times, 0.05)
    energy[(times >= 10.0) & (times < 40.0)] = 0.85
    structure = _structure(energy, bass, duration, switch_at=10.0)

    reprises = [reprise["time"] for reprise in structure.reprises]
    assert all(abs(time - 10.0) > 2.0 for time in reprises)
    assert structure.drops == []


def _break_curves(
    duration: float = 160.0,
    *,
    impact_bass: float = 0.80,
    break_energy: float = 0.05,
) -> dict[str, np.ndarray]:
    """Musique, creux profond, retour de voix sans basse, puis vrai impact.

    Reproduit « Je vis cette mélodie » (creux 113,5-120,2, voix à 120, impact
    à 122) : la basse ne revient qu'à l'impact, pas au retour des voix.
    """
    times = np.arange(0.0, duration, 1.0 / 20.0)
    energy = np.full_like(times, 0.15)
    bass = np.full_like(times, 0.05)
    energy[(times >= 20.0) & (times < 100.0)] = 0.85
    bass[(times >= 20.0) & (times < 100.0)] = 0.55
    energy[(times >= 100.0) & (times < 107.0)] = break_energy
    bass[(times >= 100.0) & (times < 107.0)] = 0.0
    # Les voix reviennent avant le drop : énergie moyenne, aucune basse.
    energy[(times >= 107.0) & (times < 109.0)] = 0.50
    bass[(times >= 107.0) & (times < 109.0)] = 0.0
    energy[times >= 109.0] = 0.95
    bass[times >= 109.0] = impact_bass
    return {
        "times": times,
        "energy": energy,
        "bass": bass,
        "beats": np.arange(0.0, duration, 0.5),
        "onsets": np.arange(0.0, duration, 0.5),
        "duration": duration,
    }


def test_impact_sur_creux_profond_meme_sans_frontiere() -> None:
    """Le drop est le retour de la basse, pas le retour des voix."""
    data = _break_curves()
    drops = _deep_break_drops(
        data["energy"], data["bass"], data["times"], data["beats"], data["onsets"]
    )
    assert len(drops) == 1
    assert abs(drops[0]["time"] - 109.0) <= 1.0
    assert drops[0]["source"] == "break"
    assert drops[0]["strength"] > 0.85


def test_creux_profond_sans_retour_de_basse_ne_fait_pas_un_drop() -> None:
    data = _break_curves(impact_bass=0.30)
    drops = _deep_break_drops(
        data["energy"], data["bass"], data["times"], data["beats"], data["onsets"]
    )
    assert drops == []


def test_creux_court_ne_fait_pas_un_drop() -> None:
    data = _break_curves(break_energy=0.80)
    # Plus de creux quasi silencieux : le passage reste de la musique.
    data["energy"][(data["times"] >= 100.0) & (data["times"] < 109.0)] = 0.80
    data["bass"][(data["times"] >= 100.0) & (data["times"] < 109.0)] = 0.55
    drops = _deep_break_drops(
        data["energy"], data["bass"], data["times"], data["beats"], data["onsets"]
    )
    assert drops == []


def test_montee_prolongee_jusqu_au_drop_qui_la_suit() -> None:
    """La montée qui se terminait sur les voix culmine sur l'impact réel."""
    builds = [{"start": 10.0, "end": 13.0, "strength": 1.0, "source": "rise"}]
    drops = [{"time": 15.0, "strength": 0.9, "source": "break"}]
    aligned = align_builds_to_drops(builds, drops)
    assert aligned[0]["end"] == 15.0
    # La montée d'origine n'est pas mutée (l'analyse reste réutilisable).
    assert builds[0]["end"] == 13.0


def test_montee_eloignee_du_drop_garde_sa_fin() -> None:
    builds = [{"start": 10.0, "end": 13.0, "strength": 1.0, "source": "rise"}]
    drops = [{"time": 17.0, "strength": 0.9, "source": "break"}]
    assert align_builds_to_drops(builds, drops)[0]["end"] == 13.0
    # Un drop déjà passé ne déplace rien non plus.
    drops = [{"time": 11.0, "strength": 0.9, "source": "return"}]
    assert align_builds_to_drops(builds, drops)[0]["end"] == 13.0
    # Sans drop, les montées sont rendues telles quelles.
    assert align_builds_to_drops(builds, []) == builds


def _group_curves() -> dict[str, np.ndarray]:
    """A B A : deux passages du même matériau séparés par un bloc distinct."""
    duration = 150.0
    times = np.arange(0.0, duration, 1.0 / 20.0)
    energy = np.full_like(times, 0.15)
    bass = np.full_like(times, 0.05)
    chroma = np.ones((12, times.size))
    mfcc = np.ones((13, times.size))
    for start, end, value, low, chroma_value, mfcc_value in [
        (20.0, 45.0, 0.80, 0.60, 1.0, 1.0),
        (55.0, 80.0, 0.55, 0.40, 2.0, 2.5),
        (90.0, 115.0, 0.80, 0.60, 1.0, 1.0),
    ]:
        window = (times >= start) & (times < end)
        energy[window] = value
        bass[window] = low
        chroma[:, window] = chroma_value
        mfcc[:, window] = mfcc_value
    return {
        "times": times,
        "beats": np.arange(0.0, duration, 0.5),
        "energy": energy,
        "bass": bass,
        "onsets": np.arange(0.0, duration, 2.0),
        "chroma": chroma,
        "mfcc": mfcc,
        "duration": duration,
    }


def _detect(data: dict[str, np.ndarray]):
    return detect_structure(
        [],
        [],
        data["times"],
        data["energy"],
        data["bass"],
        data["beats"],
        data["onsets"],
        data["chroma"],
        data["mfcc"],
        data["duration"],
    )


def test_sections_repetees_partagent_un_groupe_et_une_occurrence_croissante() -> None:
    structure = _detect(_group_curves())
    repeated = [section for section in structure.sections if section["group"] != ""]
    assert len(repeated) >= 2
    assert len({section["group"] for section in repeated}) == 1
    assert [section["occurrence"] for section in repeated] == list(range(1, len(repeated) + 1))
    # Les sections sans répétition gardent les champs de repli.
    assert all(
        section["occurrence"] == 0 for section in structure.sections if section["group"] == ""
    )


def test_groupe_stable_entre_deux_analyses_identiques() -> None:
    first = _detect(_group_curves())
    second = _detect(_group_curves())
    assert [(s["group"], s["occurrence"]) for s in first.sections] == [
        (s["group"], s["occurrence"]) for s in second.sections
    ]


def test_texture_continue_sans_repetition_ne_cree_aucun_groupe() -> None:
    """Même timbre et énergie partout (Gymnopédie) : aucun faux groupe."""
    duration = 120.0
    times = np.arange(0.0, duration, 1.0 / 20.0)
    energy = np.full_like(times, 0.60)
    bass = np.full_like(times, 0.45)
    for start, end, value in [(20.0, 45.0, 0.62), (55.0, 80.0, 0.61), (90.0, 110.0, 0.62)]:
        energy[(times >= start) & (times < end)] = value
    data = {
        "times": times,
        "beats": np.arange(0.0, duration, 0.5),
        "energy": energy,
        "bass": bass,
        "onsets": np.arange(0.0, duration, 2.0),
        "chroma": np.ones((12, times.size)),
        "mfcc": np.ones((13, times.size)),
        "duration": duration,
    }
    structure = _detect(data)
    assert all(section["group"] == "" for section in structure.sections)
    assert all(section["occurrence"] == 0 for section in structure.sections)


def test_montee_jamais_prolongee_sur_la_mont_e_suivante() -> None:
    """Le recalage ne crée pas de chevauchement entre deux montées."""
    builds = [
        {"start": 10.0, "end": 13.0, "strength": 1.0, "source": "rise"},
        {"start": 14.0, "end": 18.0, "strength": 1.0, "source": "rise"},
    ]
    drops = [{"time": 15.0, "strength": 0.9, "source": "break"}]
    aligned = align_builds_to_drops(builds, drops)
    assert aligned[0]["end"] == 13.0
    assert aligned[1]["end"] == 18.0
