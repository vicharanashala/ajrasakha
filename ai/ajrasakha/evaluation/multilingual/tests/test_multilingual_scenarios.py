from __future__ import annotations

import copy
import json
from difflib import SequenceMatcher
from pathlib import Path

import pytest

from ajrasakha.evaluation.multilingual.schemas import validate_scenarios


BASE = Path(__file__).resolve().parents[1]
SCENARIO_PATH = BASE / "data" / "scenarios_30.json"
GLOSSARY_PATH = BASE / "data" / "terminology_glossary.json"


def test_exactly_30_valid_scenarios():
    scenarios = json.loads(SCENARIO_PATH.read_text(encoding="utf-8"))
    assert validate_scenarios(scenarios) == []


def test_accepts_other_iterables_of_scenarios():
    scenarios = json.loads(SCENARIO_PATH.read_text(encoding="utf-8"))
    assert validate_scenarios(iter(scenarios)) == []


def test_unique_ids_and_exact_domain_counts():
    scenarios = json.loads(SCENARIO_PATH.read_text(encoding="utf-8"))
    ids = [item["scenario_id"] for item in scenarios]
    assert len(ids) == len(set(ids))

    for domain in ("Weather", "Pest", "Government Schemes", "Soil", "Market"):
        assert sum(item["domain"] == domain for item in scenarios) == 6


def test_duplicate_ids_are_rejected():
    scenarios = _load_scenarios()
    scenarios[1]["scenario_id"] = scenarios[0]["scenario_id"]
    assert any("duplicate scenario_id" in error for error in validate_scenarios(scenarios))


@pytest.mark.parametrize("value", ["", "  ", 42, []])
def test_invalid_scenario_ids_are_rejected(value):
    scenarios = _load_scenarios()
    scenarios[0]["scenario_id"] = value
    assert any("scenario_id must be a non-empty string" in error for error in validate_scenarios(scenarios))


def test_missing_required_fields_are_reported_without_stopping_validation():
    scenarios = _load_scenarios()
    del scenarios[0]["subcategory"]
    scenarios[1]["question_en"] = ""

    errors = validate_scenarios(scenarios)
    assert any("missing required fields: subcategory" in error for error in errors)
    assert any("question_en must be a non-empty string" in error for error in errors)


@pytest.mark.parametrize("value", [None, "not a record", [], 42])
def test_non_dictionary_scenario_records_are_rejected_safely(value):
    scenarios = _load_scenarios()
    scenarios[0] = value
    errors = validate_scenarios(scenarios)
    assert any("scenario must be a dictionary" in error for error in errors)


@pytest.mark.parametrize("value", [None, "not a dataset", {"scenario_id": "x"}])
def test_invalid_dataset_containers_are_rejected_safely(value):
    errors = validate_scenarios(value)
    assert any("iterable of scenario dictionaries" in error for error in errors)


def test_invalid_domain_type_is_rejected_without_raising():
    scenarios = _load_scenarios()
    scenarios[0]["domain"] = ["Weather"]
    assert any("invalid domain" in error for error in validate_scenarios(scenarios))


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("subcategory", ""),
        ("crop", ""),
        ("question_en", " "),
        ("expected_behaviour", ""),
        ("evaluation_notes", ""),
    ],
)
def test_empty_required_text_is_rejected(field, value):
    scenarios = _load_scenarios()
    scenarios[0][field] = value
    errors = validate_scenarios(scenarios)
    assert any(field in error and "non-empty" in error for error in errors)


@pytest.mark.parametrize(
    "location",
    [
        "Punjab",
        [],
        {},
        {"state": "", "district": "Ludhiana"},
        {"state": "Punjab", "district": None},
    ],
)
def test_invalid_location_structures_are_rejected(location):
    scenarios = _load_scenarios()
    scenarios[0]["location"] = location
    assert any("location" in error for error in validate_scenarios(scenarios))


def test_gdb_and_specialist_component_consistency():
    scenarios = json.loads(SCENARIO_PATH.read_text(encoding="utf-8"))

    for item in scenarios:
        if item["domain"] in ("Weather", "Market", "Government Schemes"):
            assert item["expected_gdb"] is False
            assert item["expected_gdb_question_id"] is None

        if item["domain"] == "Pest":
            assert item["expected_gdb"] is True
            assert item["expected_gdb_question_id"] == "pending"
            assert item["scenario_type"] == "pending_verification"

        if item["domain"] == "Soil":
            assert item["expected_gdb"] is (item["expected_component"] == "GDB")
            if item["expected_gdb"]:
                assert item["expected_gdb_question_id"] == "pending"


@pytest.mark.parametrize(
    ("domain", "component", "expected_gdb"),
    [
        ("Weather", "GDB", False),
        ("Pest", "Soil tool", True),
        ("Government Schemes", "GDB", False),
        ("Soil", "Daily Price tool", False),
        ("Market", "Weather tool", False),
    ],
)
def test_incorrect_domain_component_combinations_are_rejected(
    domain, component, expected_gdb
):
    scenarios = _load_scenarios()
    item = next(scenario for scenario in scenarios if scenario["domain"] == domain)
    item["expected_component"] = component
    item["expected_gdb"] = expected_gdb
    errors = validate_scenarios(scenarios)
    assert any(
        "not valid for domain" in error
        or "does not support" in error
        or "expected_gdb must be" in error
        for error in errors
    )


def test_pending_gdb_id_and_unknown_null_id_are_accepted_when_pending():
    scenarios = _load_scenarios()
    pest = scenarios[6]
    pest["expected_gdb_question_id"] = "pending"
    assert validate_scenarios(scenarios) == []

    pest["expected_gdb_question_id"] = None
    assert validate_scenarios(scenarios) == []


def test_soil_nutrient_scenario_can_use_the_gdb_route():
    scenarios = _load_scenarios()
    soil_nutrients = next(
        scenario for scenario in scenarios if scenario["scenario_id"] == "soil-003"
    )
    assert soil_nutrients["domain"] == "Soil"
    assert soil_nutrients["expected_component"] == "GDB"
    assert soil_nutrients["expected_gdb"] is True
    assert validate_scenarios(scenarios) == []


def test_actual_non_empty_gdb_id_is_accepted_without_validating_existence():
    scenarios = _load_scenarios()
    pest = scenarios[6]
    # This synthetic value tests the schema shape; no external record is asserted.
    pest["expected_gdb_question_id"] = "schema-test-record-key"
    pest["scenario_type"] = "covered"
    assert validate_scenarios(scenarios) == []


@pytest.mark.parametrize("value", ["", "  ", 17, [], {}])
def test_invalid_gdb_ids_are_rejected(value):
    scenarios = _load_scenarios()
    scenarios[6]["expected_gdb_question_id"] = value
    assert any(
        "expected_gdb_question_id" in error
        for error in validate_scenarios(scenarios)
    )


def test_null_gdb_id_requires_pending_verification():
    scenarios = _load_scenarios()
    scenarios[6]["expected_gdb_question_id"] = None
    scenarios[6]["scenario_type"] = "covered"
    assert any(
        "null GDB ID requires" in error for error in validate_scenarios(scenarios)
    )


def test_pending_gdb_id_requires_pending_verification():
    scenarios = _load_scenarios()
    scenarios[6]["scenario_type"] = "uncovered"
    assert any(
        "pending GDB ID requires" in error for error in validate_scenarios(scenarios)
    )


def test_non_gdb_scenario_cannot_have_a_gdb_id():
    scenarios = _load_scenarios()
    scenarios[0]["expected_gdb_question_id"] = "unexpected-id"
    assert any(
        "non-GDB scenarios must have a null" in error
        for error in validate_scenarios(scenarios)
    )


@pytest.mark.parametrize("field", ["expected_gdb", "requires_external_validation"])
def test_boolean_fields_require_actual_booleans(field):
    scenarios = _load_scenarios()
    scenarios[0][field] = 1
    assert any(
        f"{field} must be a boolean" in error
        for error in validate_scenarios(scenarios)
    )


def test_invalid_scenario_type_is_rejected():
    scenarios = _load_scenarios()
    scenarios[0]["scenario_type"] = "unknown"
    assert any("invalid scenario_type" in error for error in validate_scenarios(scenarios))


def test_non_english_source_response_language_is_rejected():
    scenarios = _load_scenarios()
    scenarios[0]["expected_response_language"] = "Hindi"
    assert any(
        "expected_response_language must be 'English'" in error
        for error in validate_scenarios(scenarios)
    )


def test_glossary_structure():
    glossary = json.loads(GLOSSARY_PATH.read_text(encoding="utf-8"))
    languages = ("Hindi", "Kannada", "Tamil", "Punjabi", "Telugu")

    assert isinstance(glossary["terms"], list)
    assert glossary["terms"]
    for term in glossary["terms"]:
        assert isinstance(term["canonical_en"], str) and term["canonical_en"].strip()
        assert isinstance(term["category"], str) and term["category"].strip()
        assert isinstance(term["validation_status"], str) and term["validation_status"].strip()
        assert set(term["translations"]) == set(languages)
        assert all(
            value is None or (isinstance(value, str) and value.strip())
            for value in term["translations"].values()
        )

    glossary["terms"][0]["translations"]["Hindi"] = "example validated translation"
    glossary["terms"][0]["validation_status"] = "validated_by_native_speaker"
    assert glossary["terms"][0]["translations"]["Hindi"]


def test_questions_are_not_empty_or_near_duplicates():
    scenarios = json.loads(SCENARIO_PATH.read_text(encoding="utf-8"))
    questions = [item["question_en"].strip().lower() for item in scenarios]
    assert all(questions)

    for index, question in enumerate(questions):
        for other in questions[index + 1 :]:
            similarity = SequenceMatcher(None, question, other).ratio()
            assert similarity < 0.80, f"near-duplicate questions found: {question!r} / {other!r}"


def _load_scenarios():
    return copy.deepcopy(json.loads(SCENARIO_PATH.read_text(encoding="utf-8")))
