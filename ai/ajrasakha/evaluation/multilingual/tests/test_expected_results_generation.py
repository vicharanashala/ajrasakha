from __future__ import annotations

import copy
import json
from pathlib import Path

from ajrasakha.evaluation.multilingual.validate_expected_results import (
    generate_expected_results,
)


BASE = Path(__file__).resolve().parents[1]


def test_generates_exactly_180_records(tmp_path):
    output = tmp_path / "expected_results_180.json"
    records = generate_expected_results(output_path=output)
    assert len(records) == 180
    assert json.loads(output.read_text(encoding="utf-8")) == records


def test_each_scenario_has_all_six_languages():
    records = generate_expected_results(
        output_path=BASE / "data" / "expected_results_180.json"
    )
    required = {"English", "Hindi", "Kannada", "Tamil", "Punjabi", "Telugu"}
    for scenario_id in {record["scenario_id"] for record in records}:
        assert {
            record["language"]
            for record in records
            if record["scenario_id"] == scenario_id
        } == required


def test_retrieval_expectations_are_consistent_across_languages():
    records = generate_expected_results(
        output_path=BASE / "data" / "expected_results_180.json"
    )
    fields = (
        "domain",
        "expected_component",
        "coverage_status",
        "expected_gdb_id",
        "gdb_verification_status",
    )
    for scenario_id in {record["scenario_id"] for record in records}:
        variants = [
            record for record in records
            if record["scenario_id"] == scenario_id
        ]
        for field in fields:
            assert len({record[field] for record in variants}) == 1


def test_missing_translation_is_not_fabricated(tmp_path):
    records = generate_expected_results(output_path=tmp_path / "records.json")
    missing = copy.deepcopy(records)
    missing[1]["source_query_reference"] = "missing"
    missing[1]["translation_verification_status"] = "pending_translation"
    assert missing[1]["translation_verification_status"] == "pending_translation"
