"""Persistance du setup DMX côté serveur.

Le lanceur ouvre un profil navigateur temporaire : c'est ce fichier, dans le
dossier de données, qui garde le patch et les presets d'un lancement à l'autre.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from server.dmx_state import MAX_BYTES, DmxStateError, DmxStateStore


def store(tmp_path: Path) -> DmxStateStore:
    return DmxStateStore(tmp_path / "dmx-state.json")


def test_un_setup_absent_donne_un_objet_vide(tmp_path: Path) -> None:
    assert store(tmp_path).read() == {}


def test_les_champs_se_fusionnent_sans_ecraser_les_autres(tmp_path: Path) -> None:
    depot = store(tmp_path)
    depot.merge({"patch": {"version": 3, "room": {"width": 10}}})
    depot.merge({"presets": [{"id": "plein"}]})
    etat = depot.merge({"active": {"id": "plein", "serial": 2, "at": 10}})

    assert etat["patch"] == {"version": 3, "room": {"width": 10}}
    assert etat["presets"] == [{"id": "plein"}]
    assert etat["active"] == {"id": "plein", "serial": 2, "at": 10}
    assert depot.read() == etat


def test_l_horodatage_avance_a_chaque_ecriture(tmp_path: Path) -> None:
    depot = store(tmp_path)
    premier = depot.merge({"patch": {"version": 3}})["updatedAt"]
    second = depot.merge({"presets": []})["updatedAt"]
    assert isinstance(premier, int) and isinstance(second, int)
    assert second > premier


def test_un_preset_actif_nul_est_une_valeur_valide(tmp_path: Path) -> None:
    depot = store(tmp_path)
    depot.merge({"active": {"id": "plein", "serial": 1, "at": 1}})
    etat = depot.merge({"active": None})

    assert etat["active"] is None
    assert depot.read()["active"] is None


def test_un_fichier_corrompu_est_ignore(tmp_path: Path) -> None:
    chemin = tmp_path / "dmx-state.json"
    chemin.write_text("{ pas du json", encoding="utf-8")
    assert DmxStateStore(chemin).read() == {}


def test_une_requete_sans_champ_connu_est_refusee(tmp_path: Path) -> None:
    with pytest.raises(DmxStateError):
        store(tmp_path).merge({"autre": 1})


@pytest.mark.parametrize(
    "payload",
    [
        {"patch": None},
        {"presets": None},
        {"patch": []},
        {"presets": "plein"},
        {"presets": [1]},
        {"active": "plein"},
    ],
)
def test_les_formes_invalides_sont_refusees(tmp_path: Path, payload: dict[str, object]) -> None:
    with pytest.raises(DmxStateError):
        store(tmp_path).merge(payload)


def test_un_setup_trop_volumineux_est_refuse(tmp_path: Path) -> None:
    depot = store(tmp_path)
    enorme = {"patch": {"notes": "x" * (MAX_BYTES + 1)}}
    with pytest.raises(DmxStateError):
        depot.merge(enorme)
    assert not (tmp_path / "dmx-state.json").exists()


def test_l_ecriture_est_atomique_et_lisibile(tmp_path: Path) -> None:
    depot = store(tmp_path)
    depot.merge({"patch": {"version": 3}})
    chemin = tmp_path / "dmx-state.json"

    ecrit = json.loads(chemin.read_text(encoding="utf-8"))
    assert ecrit["patch"] == {"version": 3}
    assert isinstance(ecrit["updatedAt"], int) and ecrit["updatedAt"] > 0
    # Aucun fichier temporaire laissé derrière.
    assert sorted(entry.name for entry in tmp_path.iterdir()) == ["dmx-state.json"]
