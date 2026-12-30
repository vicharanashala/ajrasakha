"""Scenario and edge-case tests for Golden Dataset MCP Server (golden_dataset)."""

from __future__ import annotations

from unittest.mock import MagicMock

import pytest

from conftest import MCP_CONTAINERS_DIR, load_from_dir

gd_mod, gd_siblings = load_from_dir(
    MCP_CONTAINERS_DIR / "golden_dataset", "gd", mock_pymongo=True
)
gqf_mod = gd_siblings["golden_query_function"]


@pytest.mark.asyncio
async def test_sc_gd_001_available_states_and_state_code_parity():
    """SC-GD-001: get_available_states_for_golden_dataset returns all 20 state codes matching golden_query_function."""
    states = await gd_mod.get_available_states_for_golden_dataset()
    assert len(states) == 20
    returned_map = {item["state"]: item["code"] for item in states}
    assert returned_map == gqf_mod.STATE_CODES
    assert returned_map["PB"] == "PUNJAB"


@pytest.mark.asyncio
async def test_sc_gd_002_get_context_normalizes_crop_case_and_invokes_search(monkeypatch):
    """SC-GD-002: get_context_from_golden_dataset normalizes lowercase crop to DB casing and searches with threshold=0.8."""
    fake_collection = MagicMock()
    fake_collection.distinct.return_value = ["Paddy", "Wheat", "Cotton"]
    monkeypatch.setattr(gd_mod, "collection", fake_collection)

    captured = {}

    def fake_search(query, state_code, crop, threshold=0.8, limit=5):
        captured["args"] = (query, state_code, crop, threshold, limit)
        return [{"question": "Q", "answer": "A"}]

    monkeypatch.setattr(gd_mod, "search", fake_search)

    res = await gd_mod.get_context_from_golden_dataset("stem borer in paddy", "pb", "paddy")
    assert len(res) == 1
    assert captured["args"] == ("stem borer in paddy", "PB", "Paddy", 0.8, 5)


def test_sc_gd_003_parse_mongo_docs_handles_legacy_new_and_single_block_formats():
    """SC-GD-003: parse_mongo_docs_to_context_pairs handles legacy 'Question:/Answer:', new double-newline, and raw text."""
    docs = [
        {
            "text": "Question: How to control blast?\n\nAnswer: Spray Tricyclazole.",
            "metadata": {"Agri Specialist": "Dr. Singh", "Crop": "Paddy", "State": "PUNJAB", "Source [Name and Link]": "PAU"},
            "score": 0.92,
        },
        {
            "text": "Best wheat variety?\n\nHD 3086 is recommended.",
            "metadata": {"Crop": "Wheat", "State": "PUNJAB"},
            "score": 0.85,
        },
        {
            "text": "Standalone soil note without separator",
            "metadata": {},
            "score": 0.81,
        },
    ]

    pairs = gqf_mod.parse_mongo_docs_to_context_pairs(docs)
    assert pairs[0].question == "How to control blast?"
    assert pairs[0].answer == "Spray Tricyclazole."
    assert pairs[0].meta_data.similarity_score == 0.92
    assert pairs[1].question == "Best wheat variety?"
    assert pairs[1].answer == "HD 3086 is recommended."
    assert pairs[2].question == "Standalone soil note without separator"
    assert pairs[2].answer == ""


@pytest.mark.asyncio
async def test_ec_gd_001_invalid_state_and_invalid_crop_raise_clear_errors(monkeypatch):
    """EC-GD-001 [EDGE CASE]: Unknown state code or unsupported crop for state raises ValueError listing valid options."""
    with pytest.raises(ValueError, match="Invalid state code 'ZZ'"):
        await gd_mod.get_context_from_golden_dataset("query", "ZZ", "Paddy")

    fake_collection = MagicMock()
    fake_collection.distinct.return_value = ["Paddy", "Wheat"]
    monkeypatch.setattr(gd_mod, "collection", fake_collection)

    with pytest.raises(ValueError, match="Crop 'Saffron' is not available"):
        await gd_mod.get_context_from_golden_dataset("query", "PB", "Saffron")


def test_ec_gd_002_get_crops_by_state_filters_blank_names_and_rejects_bad_state(monkeypatch):
    """EC-GD-002 [EDGE CASE]: get_crops_by_state_for_golden_dataset strips blank crops, sorts output, and rejects bad codes."""
    fake_collection = MagicMock()
    fake_collection.distinct.return_value = ["Wheat", "", "   ", None, "Cotton"]
    monkeypatch.setattr(gd_mod, "collection", fake_collection)

    assert gd_mod.get_crops_by_state_for_golden_dataset("pb") == ["Cotton", "Wheat"]

    with pytest.raises(ValueError, match="Invalid or unsupported state code"):
        gd_mod.get_crops_by_state_for_golden_dataset("XX")


def test_ec_gd_003_vector_search_filters_below_threshold(monkeypatch):
    """EC-GD-003 [EDGE CASE]: search() drops MongoDB vector hits below threshold."""
    fake_collection = MagicMock()
    fake_collection.aggregate.return_value = [
        {"text": "Q1\n\nA1", "metadata": {}, "score": 0.91},
        {"text": "Q2\n\nA2", "metadata": {}, "score": 0.55},
    ]
    monkeypatch.setattr(gqf_mod, "collection", fake_collection)

    res = gqf_mod.search("wheat rust", "PB", "Wheat", threshold=0.8, limit=5)
    assert len(res) == 1
    assert res[0].question == "Q1"
