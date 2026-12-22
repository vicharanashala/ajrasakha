"""Unit tests for Task 5A: Input Integration (input_loader.py)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from ajrasakha.evaluation.multilingual.input_loader import (
    DEFAULT_EXPECTATIONS_PATH,
    DEFAULT_SCENARIOS_PATH,
    DEFAULT_TRANSLATIONS_PATH,
    InputValidationError,
    load_unified_test_cases,
)


def test_load_unified_test_cases_from_real_datasets():
    bundle = load_unified_test_cases()
    summary = bundle.summary

    assert summary.is_valid is True
    assert summary.errors == []
    assert summary.scenarios_loaded == 30
    assert summary.unique_scenarios == 30
    assert summary.translation_records_found == 180
    assert summary.valid_scenario_language_pairs == 180
    assert summary.expectations_loaded == 30
    assert summary.verified_translations == 30
    assert summary.pending_translations == 150
    assert summary.missing_translations == 0
    assert summary.language_counts == {
        "English": 30,
        "Hindi": 30,
        "Kannada": 30,
        "Tamil": 30,
        "Punjabi": 30,
        "Telugu": 30,
    }
    assert len(bundle.test_cases) == 180

    by_id = {tc.case_id: tc for tc in bundle.test_cases}
    en_case = by_id["pest-001__en"]
    hi_case = by_id["pest-001__hi"]
    assert en_case.translation_state == "verified"
    assert en_case.expected_component.value == "golden_dataset"
    assert en_case.expected_gdb_status.value == "pending_verification"
    assert hi_case.translation_state == "pending"
    assert hi_case.translated_query is not None
    assert hi_case.original_query == en_case.original_query


def test_missing_files_and_malformed_json_are_reported(tmp_path: Path):
    missing_bundle = load_unified_test_cases(
        scenarios_path=tmp_path / "missing_scenarios.json",
        translations_path=tmp_path / "missing_translations.json",
        expectations_path=tmp_path / "missing_expectations.json",
    )
    assert missing_bundle.summary.is_valid is False
    assert len(missing_bundle.summary.errors) == 3

    bad_json = tmp_path / "bad.json"
    bad_json.write_text("{not valid json", encoding="utf-8")
    bad_bundle = load_unified_test_cases(
        scenarios_path=bad_json,
        translations_path=DEFAULT_TRANSLATIONS_PATH,
        expectations_path=DEFAULT_EXPECTATIONS_PATH,
    )
    assert bad_bundle.summary.is_valid is False
    assert any("malformed JSON" in err for err in bad_bundle.summary.errors)

    with pytest.raises(InputValidationError):
        load_unified_test_cases(
            scenarios_path=bad_json,
            translations_path=DEFAULT_TRANSLATIONS_PATH,
            expectations_path=DEFAULT_EXPECTATIONS_PATH,
            strict=True,
        )


def test_duplicate_scenario_ids_and_missing_expectations_detected(tmp_path: Path):
    scenarios = json.loads(DEFAULT_SCENARIOS_PATH.read_text(encoding="utf-8"))
    scenarios[1]["scenario_id"] = scenarios[0]["scenario_id"]
    dup_scen_path = tmp_path / "dup_scenarios.json"
    dup_scen_path.write_text(json.dumps(scenarios), encoding="utf-8")

    expectations = json.loads(DEFAULT_EXPECTATIONS_PATH.read_text(encoding="utf-8"))
    expectations_missing = expectations[:-1]
    miss_exp_path = tmp_path / "miss_expectations.json"
    miss_exp_path.write_text(json.dumps(expectations_missing), encoding="utf-8")

    bundle = load_unified_test_cases(
        scenarios_path=dup_scen_path,
        translations_path=DEFAULT_TRANSLATIONS_PATH,
        expectations_path=miss_exp_path,
    )
    assert bundle.summary.is_valid is False
    assert any("duplicate scenario_id" in err for err in bundle.summary.errors)
    assert any("missing scenario IDs" in err or "expected 30 mapped scenarios" in err for err in bundle.summary.errors)


def test_missing_translations_duplicate_language_pairs_and_invalid_language(tmp_path: Path):
    translations = json.loads(DEFAULT_TRANSLATIONS_PATH.read_text(encoding="utf-8"))

    # Case 1: missing translation query_text=None -> counted as missing, not fabricated
    translations_missing_q = json.loads(json.dumps(translations))
    translations_missing_q[1]["query_text"] = None
    miss_q_path = tmp_path / "miss_q.json"
    miss_q_path.write_text(json.dumps(translations_missing_q, ensure_ascii=False), encoding="utf-8")
    bundle_miss_q = load_unified_test_cases(translations_path=miss_q_path)
    assert bundle_miss_q.summary.missing_translations == 1
    assert bundle_miss_q.summary.pending_translations == 149

    # Case 2: duplicate (scenario_id, language) + invalid language code
    translations_bad = json.loads(json.dumps(translations))
    translations_bad[2]["language"] = "Hindi"  # duplicates (weather-001, Hindi)
    translations_bad[3]["language"] = "French"  # invalid language code
    bad_t_path = tmp_path / "bad_t.json"
    bad_t_path.write_text(json.dumps(translations_bad, ensure_ascii=False), encoding="utf-8")
    bundle_bad = load_unified_test_cases(translations_path=bad_t_path)
    assert bundle_bad.summary.is_valid is False
    assert any("duplicate (scenario_id, language)" in err for err in bundle_bad.summary.errors)
    assert any("invalid language 'French'" in err for err in bundle_bad.summary.errors)


def test_duplicate_case_ids_invalid_script_and_unreviewed_validated_indic(tmp_path: Path):
    translations = json.loads(DEFAULT_TRANSLATIONS_PATH.read_text(encoding="utf-8"))
    modified = json.loads(json.dumps(translations))
    # Duplicate case_id
    modified[2]["case_id"] = modified[1]["case_id"]
    # Invalid script for Hindi
    modified[7]["script_language"] = "Tamil"
    # Hindi marked validated without reviewed_by evidence -> must stay pending, not verified
    modified[1]["translation_status"] = "validated"
    modified[1].pop("translation_method", None)
    modified[1].pop("translation_review_state", None)
    modified[1]["reviewed_by"] = None

    mod_path = tmp_path / "mod_t.json"
    mod_path.write_text(json.dumps(modified, ensure_ascii=False), encoding="utf-8")
    bundle = load_unified_test_cases(translations_path=mod_path)
    assert bundle.summary.is_valid is False
    assert any("duplicate case_id" in err for err in bundle.summary.errors)
    assert any("invalid script_language 'Tamil' for language 'Hindi'" in err for err in bundle.summary.errors)

    by_id = {tc.case_id: tc for tc in bundle.test_cases}
    # weather-001__hi (index 1) has no reviewed_by -> must NOT be verified
    assert by_id["weather-001__hi"].translation_state == "pending"
    # Duplicate scenario_id in scenarios_30.json must not emit >180 normalized cases
    scenarios = json.loads(DEFAULT_SCENARIOS_PATH.read_text(encoding="utf-8"))
    scenarios[1]["scenario_id"] = scenarios[0]["scenario_id"]
    dup_s = tmp_path / "dup_s.json"
    dup_s.write_text(json.dumps(scenarios), encoding="utf-8")
    dup_bundle = load_unified_test_cases(scenarios_path=dup_s)
    assert dup_bundle.summary.is_valid is False
    assert len(dup_bundle.test_cases) <= 29 * 6
