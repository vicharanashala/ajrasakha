from __future__ import annotations

from collections import Counter

from ajrasakha.evaluation.multilingual.schemas import (
    LANGUAGE_SCRIPTS,
    TARGET_LANGUAGES,
)
from ajrasakha.evaluation.multilingual.validate_expected_results import (
    generate_expected_results,
)


def test_exact_cartesian_product_and_counts():
    records = generate_expected_results()
    assert len(records) == 180
    assert Counter(record["language"] for record in records) == Counter({
        language: 30 for language in TARGET_LANGUAGES
    })
    assert Counter(record["domain"] for record in records) == Counter({
        domain: 36
        for domain in ("Weather", "Pest", "Government Schemes", "Soil", "Market")
    })
    pairs = [(record["scenario_id"], record["language"]) for record in records]
    assert len(pairs) == len(set(pairs)) == 180


def test_language_script_conventions():
    records = generate_expected_results()
    for record in records:
        if record["language"] == "English":
            assert record["expected_response_script"] == "Latin"
        else:
            assert record["expected_response_script"] == LANGUAGE_SCRIPTS[record["language"]]


def test_gdb_distribution():
    records = generate_expected_results()
    gdb = [record for record in records if record["gdb_verification_status"] != "not_applicable"]
    not_applicable = [record for record in records if record["gdb_verification_status"] == "not_applicable"]
    assert len(gdb) == 108
    assert len(not_applicable) == 72
    assert all(record["expected_gdb_id"] is None for record in gdb)


def test_machine_drafts_are_pending_native_review():
    records = generate_expected_results()
    indic = [record for record in records if record["language"] != "English"]
    assert len(indic) == 150
    assert all(
        record["translation_verification_status"] == "pending_native_review"
        for record in indic
    )
