from __future__ import annotations

from ajrasakha.evaluation.multilingual.validate_expected_results import (
    generate_expected_results,
    validate_expected_results,
)


def test_valid_dataset_has_no_structural_errors():
    report = validate_expected_results(generate_expected_results())
    assert report["validation_errors"] == []
    assert report["schema_validation_results"]["passed"] is True


def test_duplicate_pair_is_reported():
    records = generate_expected_results()
    records.append(dict(records[0]))
    report = validate_expected_results(records)
    assert any(
        "duplicate scenario-language" in error
        or "duplicate" in error
        for error in report["validation_errors"]
    )


def test_missing_pair_is_reported():
    records = generate_expected_results()
    records = [
        record for record in records
        if not (record["scenario_id"] == "weather-001" and record["language"] == "Hindi")
    ]
    report = validate_expected_results(records)
    assert any("missing scenario-language combinations" in error for error in report["validation_errors"])


def test_unknown_scenario_is_reported():
    records = generate_expected_results()
    records[0]["scenario_id"] = "unknown-001"
    report = validate_expected_results(records)
    assert any("unexpected scenario" in error or "record scenario references" in error
               for error in report["validation_errors"])
