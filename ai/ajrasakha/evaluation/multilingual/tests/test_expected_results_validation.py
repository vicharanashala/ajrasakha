from __future__ import annotations

import copy

import pytest

from ajrasakha.evaluation.multilingual.validate_expected_results import (
    generate_expected_results,
    validate_expected_results,
)


def base_records():
    return generate_expected_results()


def test_generated_dataset_passes_validation():
    report = validate_expected_results(base_records())
    assert report["overall_status"] in {
        "passed",
        "passed_with_pending_verification",
    }
    assert not report["validation_errors"]


def test_duplicate_test_case_ids_are_rejected():
    records = base_records()
    records[1]["test_case_id"] = records[0]["test_case_id"]
    assert any(
        "duplicate test_case_id" in error
        for error in validate_expected_results(records)["validation_errors"]
    )


def test_missing_language_record_is_rejected():
    records = base_records()
    records = [record for record in records if not (
        record["scenario_id"] == "weather-001"
        and record["language"] == "Hindi"
    )]
    assert any(
        "missing language records" in error
        for error in validate_expected_results(records)["validation_errors"]
    )


@pytest.mark.parametrize("language", ["English", "Hindi", "Kannada", "Tamil", "Punjabi", "Telugu"])
def test_incorrect_language_label_is_rejected(language):
    records = base_records()
    record = next(record for record in records if record["language"] == language)
    record["expected_response_language"] = "Incorrect"
    assert any(
        "expected response language" in error
        for error in validate_expected_results(records)["validation_errors"]
    )


def test_incorrect_script_is_rejected():
    records = base_records()
    record = next(record for record in records if record["language"] == "Hindi")
    record["expected_response_script"] = "Latin"
    assert any(
        "incorrect script" in error
        for error in validate_expected_results(records)["validation_errors"]
    )


def test_incorrect_component_mapping_is_rejected():
    records = base_records()
    record = next(record for record in records if record["scenario_id"] == "weather-001")
    record["expected_component"] = "golden_dataset"
    assert any(
        "Task 4B field expected_component" in error
        for error in validate_expected_results(records)["validation_errors"]
    )


def test_inconsistent_coverage_is_rejected():
    records = base_records()
    record = next(record for record in records if (
        record["scenario_id"] == "weather-001"
        and record["language"] == "Hindi"
    ))
    record["coverage_status"] = "covered"
    assert any(
        "cross-language coverage_status" in error
        for error in validate_expected_results(records)["validation_errors"]
    )


def test_incorrect_gdb_id_is_rejected():
    records = base_records()
    record = next(record for record in records if record["scenario_id"] == "pest-001")
    record["expected_gdb_id"] = "fabricated-id"
    assert any(
        "fabricated GDB" in error
        for error in validate_expected_results(records)["validation_errors"]
    )


def test_fabricated_gdb_verification_is_rejected():
    records = base_records()
    record = next(record for record in records if record["scenario_id"] == "pest-001")
    record["gdb_verification_status"] = "verified"
    assert any(
        "Task 4B field gdb_verification_status" in error
        for error in validate_expected_results(records)["validation_errors"]
    )


def test_incorrect_disclaimer_state_is_rejected():
    records = base_records()
    record = next(record for record in records if record["scenario_id"] == "weather-001")
    record["requires_two_hour_disclaimer"] = True
    assert any(
        "Task 4B field requires_two_hour_disclaimer" in error
        for error in validate_expected_results(records)["validation_errors"]
    )


def test_missing_terminology_references_are_rejected():
    records = base_records()
    record = next(record for record in records if record["scenario_id"] == "pest-001")
    record["terminology_validation_required"] = False
    assert any(
        "Task 4B field terminology_validation_required" in error
        for error in validate_expected_results(records)["validation_errors"]
    )


def test_invalid_schema_fields_are_rejected():
    records = base_records()
    record = records[0]
    record["unexpected_field"] = True
    report = validate_expected_results(records)
    assert report["schema_validation_results"]["passed"] is False


def test_missing_scenario_reference_is_rejected():
    records = base_records()
    records[0]["scenario_id"] = "missing-scenario"
    assert any(
        "record scenario references" in error
        for error in validate_expected_results(records)["validation_errors"]
    )


def test_duplicate_scenario_language_is_rejected():
    records = base_records()
    duplicate = copy.deepcopy(records[0])
    duplicate["test_case_id"] = "duplicate-new-id"
    records.append(duplicate)
    assert any(
        "duplicate scenario-language combination" in error
        for error in validate_expected_results(records)["validation_errors"]
    )


def test_missing_source_translation_is_rejected():
    records = base_records()
    record = next(record for record in records if record["language"] == "English")
    record["translation_verification_status"] = "pending_translation"
    assert any(
        "available source translation" in error
        for error in validate_expected_results(records)["validation_errors"]
    )


def test_inconsistent_cross_language_retrieval_is_rejected():
    records = base_records()
    record = next(record for record in records if (
        record["scenario_id"] == "weather-001"
        and record["language"] == "Hindi"
    ))
    record["expected_retrieval_behavior"] = "Different behavior"
    assert any(
        "cross-language expected_retrieval_behavior" in error
        for error in validate_expected_results(records)["validation_errors"]
    )
