from __future__ import annotations

import json
from collections import Counter
from pathlib import Path

from ajrasakha.evaluation.multilingual.expected_results_schema import (
    build_phase4_report,
    validate_scenario_expectations,
)


BASE = Path(__file__).resolve().parents[1]
SOURCE_PATH = BASE / "data" / "scenarios_30.json"
MAPPING_PATH = BASE / "data" / "scenario_expectations.json"


def _load():
    source = json.loads(SOURCE_PATH.read_text(encoding="utf-8"))
    mapping = json.loads(MAPPING_PATH.read_text(encoding="utf-8"))
    return source, mapping


def test_mapping_is_valid_and_complete():
    source, mapping = _load()
    assert validate_scenario_expectations(source, mapping) == []


def test_exactly_30_unique_known_ids():
    source, mapping = _load()
    source_ids = {item["scenario_id"] for item in source}
    mapped_ids = [item["scenario_id"] for item in mapping]
    assert len(mapping) == 30
    assert len(set(mapped_ids)) == 30
    assert set(mapped_ids) == source_ids


def test_missing_and_unknown_ids_are_reported():
    source, mapping = _load()
    changed = [dict(item) for item in mapping]
    changed[0]["scenario_id"] = "unknown-001"
    errors = validate_scenario_expectations(source, changed)
    assert any("missing scenario IDs" in error for error in errors)
    assert any("unexpected scenario IDs" in error for error in errors)


def test_domain_and_component_counts():
    _, mapping = _load()
    domains = Counter(item["domain"] for item in mapping)
    components = Counter(item["expected_component"] for item in mapping)
    assert domains == Counter({
        "Weather": 6,
        "Pest": 6,
        "Government Schemes": 6,
        "Soil": 6,
        "Market": 6,
    })
    assert components == Counter({
        "weather_tool": 6,
        "daily_price_tool": 6,
        "golden_dataset": 18,
    })


def test_no_pending_gdb_is_treated_as_uncovered():
    _, mapping = _load()
    gdb_pending = [item for item in mapping if item["gdb_verification_status"] == "pending_verification"]
    assert gdb_pending
    assert all(item["coverage_status"] == "pending_verification" for item in gdb_pending)
    assert all(item["expected_gdb_id"] is None for item in gdb_pending)


def test_weather_and_market_gdb_not_applicable():
    _, mapping = _load()
    for item in mapping:
        if item["domain"] in {"Weather", "Market"}:
            assert item["gdb_verification_status"] == "not_applicable"
            assert item["expected_gdb_id"] is None


def test_measureable_expectations_are_present_for_every_record():
    _, mapping = _load()
    for item in mapping:
        assert item["required_information"]
        assert item["required_answer_elements"]
        assert item["safety_and_uncertainty_constraints"]
        assert item["unavailable_source_behavior"].strip()
        assert item["evidence_needed_for_coverage"]
        assert item["runtime_evidence_required"].strip()


def test_disclaimer_and_expert_follow_up_remain_independent_and_pending():
    _, mapping = _load()
    for item in mapping:
        assert item["expert_follow_up_required"] is None
        assert item["requires_two_hour_disclaimer"] is None
        assert item["disclaimer_verification_status"] == "pending_verification"


def test_report_separates_implementation_and_evidence_status():
    source, mapping = _load()
    report = build_phase4_report(source, mapping)
    assert report["readiness"]["schema_implementation_status"] == "passed"
    assert report["readiness"]["mapping_implementation_status"] == "passed"
    assert report["readiness"]["evidence_verification_status"] == "pending_verification"
    assert report["readiness"]["overall_phase4a_4b_readiness"] == "passed_with_pending_verification"
    assert report["scenario_mapping"]["missing_scenario_ids"] == []
    assert report["scenario_mapping"]["unexpected_scenario_ids"] == []
