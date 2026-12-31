"""Tests for the shop slip (checker/parchi.py) and POST /parchi."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

SERVICE_DIR = Path(__file__).resolve().parents[1]
if str(SERVICE_DIR / "checker") not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR / "checker"))

from check_api import app
from parchi import LABELS, build_parchi

TEMPLATES = json.loads((SERVICE_DIR / "data" / "quality_answer_templates.json").read_text(encoding="utf-8"))
WATER = "in 200 litres of water"


def template_answer(kind: str, step: int) -> str:
    return TEMPLATES[kind]["ordered_steps"][step]["example"]


def only_option(answer: str, crop: str = "Paddy", acres: float = 2) -> dict:
    slip = build_parchi(answer, crop, acres)
    assert slip["status"] == "READY", slip["reason"]
    assert len(slip["options"]) == 1
    return slip["options"][0]


def test_model_pest_answer_gives_all_three_choices():
    slip = build_parchi(template_answer("pest", 5), "Paddy", 2)
    assert [(o["product"], o["buy"], o["perTank"], o["tanks"], o["waitDays"]) for o in slip["options"]] == [
        ("Chlorantraniliprole 18.5 SC", [120, 120], [4.5, 4.5], 27, 47),
        ("Fipronil 5% SC", [800, 1200], [30, 45], 27, 32),
        ("Flubendiamide 39.35% SC", [40, 40], [1.5, 1.5], 27, 40),
    ]
    assert LABELS["Hindi"]["any_one"] in slip["text"]


def test_model_disease_answer_does_not_take_the_respray_gap_as_the_wait():
    slip = build_parchi(template_answer("disease", 5), "Paddy", 1)
    assert [(o["product"], o["waitDays"]) for o in slip["options"]] == [("Hexaconazole 5 EC", 40)]
    # its waiting period is cut off in the template, so it is not offered
    assert [item["product"] for item in slip["leftOut"]] == ["Propiconazole 25% EC"]


@pytest.mark.parametrize("ending", [
    "(PHI 60 days).", ". Do not harvest for 60 days after spraying.", "(PHI 60 days). Avoid spraying in windy weather.",
])
def test_banned_chemical_never_gets_a_slip(ending):
    slip = build_parchi(f"Spray Alachlor 50% EC at 800 ml per acre {WATER} {ending}", "Paddy", 2)
    assert slip["status"] == "NO_PARCHI"
    assert slip["reason"].startswith("Alachlor")
    assert slip["text"] is None and slip["html"] is None


def test_restriction_depends_on_the_crop():
    answer = f"Spray Malathion 50 EC at 400 ml per acre {WATER}. Do not harvest for 7 days."
    assert build_parchi(answer, "Tomato", 2)["status"] == "NO_PARCHI"
    assert only_option(answer, "Mustard")["buy"] == [800, 800]


@pytest.mark.parametrize("answer", [
    f"Spray Fipronil 5% SC as needed {WATER} (PHI 32 days).",
    f"Spray Fipronil 5% SC at 1,000 ml/acre {WATER} (PHI 32 days).",
    "Spray Fipronil 5% SC at 2 ml/L water (PHI 32 days).",
    f"Spray Fipronil 5% SC at 400 ml/acre {WATER} and again 10 days later.",
    "Spray Fipronil 5% SC at 400 ml/acre in 500 litres of water per hectare (PHI 32 days).",
    f"Spray Fipronil 5% SC at 400 ml/acre {WATER} for paddy and 300 ml/acre for wheat (PHI 32 days).",
    f"Do not use Fipronil 5% SC at 400 ml/acre {WATER} (PHI 32 days).",
    f"Spray Foozole 5% SC at 400 ml/acre {WATER} (PHI 32 days).",
    f"Spray Foozole 12% + Mancozeb 63% WP at 300 g/acre {WATER} (PHI 30 days).",
    f"Mix Fipronil 5% SC at 400 ml/acre {WATER} (PHI 32 days) and Propiconazole 25 EC at 200 ml/acre {WATER} (PHI 30 days).",
    f"Spray Fipronil 5% SC, or 60 ml/acre {WATER} of Chlorantraniliprole 18.5% SC (PHI 47 days).",
    "Keep the field clean and drain the water.",
])
def test_no_slip_when_the_answer_is_unclear(answer):
    slip = build_parchi(answer, "Paddy", 2)
    assert slip["status"] == "NO_PARCHI", slip["options"]
    assert slip["reason"]


def test_ready_mix_is_one_product():
    option = only_option(f"Spray Carbendazim 12% + Mancozeb 63% WP at 300 g/acre {WATER} (PHI 30 days).")
    assert (option["product"], option["buy"], option["perTank"]) == ("Carbendazim 12% + Mancozeb 63% WP", [600, 600], [22.5, 22.5])


def test_hectare_dose_and_dose_written_with_the_water():
    assert only_option("Spray Propiconazole 25 EC at 500 ml/ha in 500 litres of water (PHI 30 days).", acres=2.471)["buy"] == [500, 500]
    assert only_option("Spray Imidacloprid 17.8% SL @ 40 ml in 100 litres of water per acre (PHI 40 days).", "Cotton")["buy"] == [80, 80]


def test_every_language_has_every_label():
    for language, labels in LABELS.items():
        assert labels.keys() == LABELS["English"].keys(), language
        assert "{litres}" in labels["per_tank"] and "{days}" in labels["wait"], language


def test_endpoint_returns_a_slip_escapes_input_and_rejects_bad_land():
    client = TestClient(app)
    body = {"answer": template_answer("pest", 5), "crop": "<b>Paddy</b>", "landAcres": 2, "language": "Klingon"}
    slip = client.post("/parchi", json=body).json()
    assert (slip["status"], slip["language"]) == ("READY", "English")
    assert "<b>Paddy" not in slip["html"] and "120 ml" in slip["html"]
    assert client.post("/parchi", json={**body, "landAcres": 0}).status_code == 422
