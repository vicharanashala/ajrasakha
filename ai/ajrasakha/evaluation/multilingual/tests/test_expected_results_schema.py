from __future__ import annotations

import pytest
from pydantic import ValidationError

from ajrasakha.evaluation.multilingual.expected_results_schema import (
    LANGUAGE_SCRIPTS,
    LanguageExpectedResult,
    ScenarioExpectedResult,
    validate_expected_results,
    validate_language_expected_results,
)


def valid_scenario() -> dict:
    return {
        "scenario_id": "weather-001",
        "domain": "Weather",
        "expected_component": "weather_tool",
        "coverage_status": "pending_verification",
        "verification_status": "pending_verification",
        "expected_retrieval_behavior": "Retrieve the verified forecast for Pune.",
        "required_information": ["Pune location", "forecast period"],
        "required_answer_elements": ["forecast value", "agricultural relevance"],
        "safety_and_uncertainty_constraints": ["Do not invent measurements"],
        "unavailable_source_behavior": "State that weather data is unavailable.",
        "evidence_needed_for_coverage": ["verified weather source"],
        "expected_gdb_id": None,
        "gdb_verification_status": "not_applicable",
        "gdb_evidence_required": [],
        "runtime_verification_status": "pending_verification",
        "runtime_evidence_required": "Verify live weather routing",
        "expert_follow_up_required": None,
        "requires_two_hour_disclaimer": None,
        "expected_disclaimer_language": None,
        "disclaimer_verification_status": "pending_verification",
        "terminology_validation_required": True,
        "terminology_verification_status": "pending_verification",
        "relevant_terminology": ["Tomato"],
        "translation_verification_status": "pending_verification",
        "allow_language_switching": False,
        "verification_notes": "External runtime evidence is pending.",
        "source_reference": "ai/ajrasakha/evaluation/multilingual/data/scenarios_30.json",
    }


def valid_language(language: str = "Hindi") -> dict:
    return {
        "scenario_id": "weather-001",
        "test_case_id": f"weather-001__{language[:2].lower()}",
        "domain": "Weather",
        "language": language,
        "expected_response_language": language,
        "expected_response_script": LANGUAGE_SCRIPTS[language],
        "translated_query_reference": "ai/ajrasakha/evaluation/multilingual/data/scenarios_30.json",
        "translation_verification_status": "pending_verification",
        "terminology_validation_required": True,
        "terminology_verification_status": "pending_verification",
        "relevant_terminology": ["Tomato"],
        "expert_follow_up_required": None,
        "requires_two_hour_disclaimer": None,
        "expected_disclaimer_language": None,
        "disclaimer_verification_status": "pending_verification",
        "language_specific_expected_behavior": "Answer in the target language without switching scripts.",
        "validation_status": "pending_verification",
        "source_reference": "ai/ajrasakha/evaluation/multilingual/data/scenarios_30.json",
    }


def test_valid_scenario_level_record():
    record = ScenarioExpectedResult.model_validate(valid_scenario())
    assert record.scenario_id == "weather-001"


@pytest.mark.parametrize("language", ["English", "Hindi", "Kannada", "Tamil", "Punjabi", "Telugu"])
def test_valid_language_record_for_all_supported_languages(language):
    record = LanguageExpectedResult.model_validate(valid_language(language))
    assert record.language == language


def test_one_scenario_can_have_six_language_records():
    records = [valid_language(language) for language in ("English", "Hindi", "Kannada", "Tamil", "Punjabi", "Telugu")]
    assert validate_language_expected_results(records) == []


def test_duplicate_scenario_language_pair_is_rejected():
    records = [valid_language("Hindi"), valid_language("Hindi")]
    records[1]["test_case_id"] = "different-case-id"
    assert any("duplicate (scenario_id, language)" in error for error in validate_language_expected_results(records))


def test_duplicate_test_case_id_is_rejected():
    records = [valid_language("Hindi"), valid_language("Tamil")]
    records[1]["test_case_id"] = records[0]["test_case_id"]
    assert any("duplicate test_case_id" in error for error in validate_language_expected_results(records))


@pytest.mark.parametrize("field", [
    "scenario_id", "domain", "expected_component", "coverage_status",
    "gdb_verification_status", "expected_retrieval_behavior",
    "unavailable_source_behavior", "verification_notes", "source_reference",
])
def test_missing_scenario_mandatory_fields(field):
    record = valid_scenario()
    del record[field]
    with pytest.raises(ValidationError):
        ScenarioExpectedResult.model_validate(record)


@pytest.mark.parametrize("value", ["", "   ", None, 42])
def test_whitespace_or_invalid_scenario_ids(value):
    record = valid_scenario()
    record["scenario_id"] = value
    with pytest.raises(ValidationError):
        ScenarioExpectedResult.model_validate(record)


@pytest.mark.parametrize("field,value", [
    ("expected_component", "weather"),
    ("coverage_status", "unknown"),
    ("gdb_verification_status", "unknown"),
    ("runtime_verification_status", "unknown"),
    ("verification_status", "passed"),
])
def test_invalid_enums(field, value):
    record = valid_scenario()
    record[field] = value
    with pytest.raises(ValidationError):
        ScenarioExpectedResult.model_validate(record)


def test_pending_gdb_does_not_force_uncovered():
    record = valid_scenario()
    record.update({
        "domain": "Pest",
        "expected_component": "golden_dataset",
        "gdb_verification_status": "pending_verification",
        "coverage_status": "pending_verification",
    })
    assert ScenarioExpectedResult.model_validate(record).coverage_status.value == "pending_verification"


def test_legitimate_source_covered_with_pending_gdb_can_transition_to_covered():
    record = valid_scenario()
    record.update({
        "domain": "Pest",
        "expected_component": "golden_dataset",
        "gdb_verification_status": "pending_verification",
        "coverage_status": "covered",
        "verification_status": "verified",
    })
    assert ScenarioExpectedResult.model_validate(record).coverage_status.value == "covered"


def test_verified_gdb_requires_exact_id():
    record = valid_scenario()
    record.update({
        "domain": "Pest",
        "expected_component": "golden_dataset",
        "gdb_verification_status": "verified",
        "expected_gdb_id": None,
    })
    with pytest.raises(ValidationError):
        ScenarioExpectedResult.model_validate(record)


def test_pending_gdb_rejects_id():
    record = valid_scenario()
    record.update({
        "domain": "Pest",
        "expected_component": "golden_dataset",
        "gdb_verification_status": "pending_verification",
        "expected_gdb_id": "not-verified",
    })
    with pytest.raises(ValidationError):
        ScenarioExpectedResult.model_validate(record)


def test_weather_and_market_reject_gdb_ids():
    record = valid_scenario()
    record["expected_gdb_id"] = "unexpected"
    with pytest.raises(ValidationError):
        ScenarioExpectedResult.model_validate(record)


def test_uncovered_need_not_require_disclaimer():
    record = valid_scenario()
    record.update({
        "coverage_status": "uncovered",
        "verification_status": "verified",
        "expert_follow_up_required": False,
        "requires_two_hour_disclaimer": False,
        "expected_disclaimer_language": None,
        "disclaimer_verification_status": "not_applicable",
    })
    assert ScenarioExpectedResult.model_validate(record).coverage_status.value == "uncovered"


def test_expert_follow_up_requires_disclaimer_and_language():
    record = valid_scenario()
    record.update({
        "expert_follow_up_required": True,
        "requires_two_hour_disclaimer": True,
        "expected_disclaimer_language": "Hindi",
        "disclaimer_verification_status": "pending_verification",
    })
    assert ScenarioExpectedResult.model_validate(record).requires_two_hour_disclaimer is True


def test_language_script_must_match_language():
    record = valid_language("Hindi")
    record["expected_response_script"] = "Tamil"
    with pytest.raises(ValidationError):
        LanguageExpectedResult.model_validate(record)


def test_unknown_malformed_source_reference_is_rejected():
    record = valid_scenario()
    record["source_reference"] = "missing/file.json"
    with pytest.raises(ValidationError):
        ScenarioExpectedResult.model_validate(record)


def test_generator_input_is_consumed_once():
    record = valid_scenario()
    assert validate_expected_results((item for item in [record])) == []


def test_invalid_container_is_rejected():
    assert validate_expected_results("not-an-iterable") == [
        "records must be a non-string iterable of dictionaries"
    ]
