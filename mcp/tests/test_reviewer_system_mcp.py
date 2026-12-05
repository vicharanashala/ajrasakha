"""Scenario and edge-case tests for Reviewer System MCP Server (reviewer_system)."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
import requests

from conftest import MCP_CONTAINERS_DIR, load_from_dir

rev_mod, rev_siblings = load_from_dir(MCP_CONTAINERS_DIR / "reviewer_system", "reviewer_mcp")
domains_mod = rev_siblings["domains"]
crop_lookup_mod = rev_siblings["crop_name_lookup"]
crop_var_mod = rev_siblings["crop_variants"]
ctx_val_mod = rev_siblings["context_validator"]
crop_req_mod = rev_siblings["crop_requirement_validator"]
exact_mod = rev_siblings["reviewer_exact_match"]


def test_sc_rev_001_domain_partition_and_crop_lookup_normalization():
    """SC-REV-001: Allowed domains partition cleanly into crop-required vs crop-all; crop lookup resolves local names."""
    assert domains_mod.crop_required_domains.isdisjoint(domains_mod.crop_all_domains)
    assert domains_mod.allowed_domains == (domains_mod.crop_required_domains | domains_mod.crop_all_domains)

    # Verify real output.json lookup works for common Indian crops
    paddy_key = crop_lookup_mod.find_english_crop("Paddy") or crop_lookup_mod.find_english_crop("Rice")
    assert paddy_key is not None
    assert crop_lookup_mod.crop_name_references_english("paddy crop", paddy_key) is True


def test_sc_rev_002_crop_variants_handles_plurals_irregulars_and_compounds():
    """SC-REV-002: expand_crop_variants_for_state matches plural/case variants and compound comma lists."""
    original_ds = dict(rev_siblings["reviewer_values"].state_crops_reviewer_dataset)
    try:
        rev_siblings["reviewer_values"].state_crops_reviewer_dataset["TestState"] = [
            "Potato",
            "potatoes",
            "POTATO",
            "Wheat, Paddy, Sugarcane",
            "Chillies",
        ]
        variants = crop_var_mod.expand_crop_variants_for_state("TestState", "Potato")
        assert set(variants) == {"POTATO", "Potato", "potatoes"}

        wheat_variants = crop_var_mod.expand_crop_variants_for_state("TestState", "Wheat")
        assert "Wheat, Paddy, Sugarcane" in wheat_variants
        assert crop_var_mod._canonical_key_single("Chillies") == "chilli"
    finally:
        rev_siblings["reviewer_values"].state_crops_reviewer_dataset.clear()
        rev_siblings["reviewer_values"].state_crops_reviewer_dataset.update(original_ds)


@pytest.mark.asyncio
async def test_sc_rev_003_upload_question_validates_and_corrects_crop_and_returns_exact_match(monkeypatch):
    """SC-REV-003: upload_question_to_reviewer_system auto-sets crop='all' for livestock domain and attaches exact match alerts."""
    monkeypatch.setattr(
        rev_mod,
        "find_exact_question_context",
        AsyncMock(
            return_value={
                "found": True,
                "dataset": "reviewer",
                "question_text": "Foot and mouth disease vaccine schedule?",
                "answer_text": "Foot and mouth disease vaccine schedule?\n\nVaccinate every 6 months.",
                "author": "Dr. Rao",
                "sources": [{"source": "ICAR", "source_name": "ICAR Manual"}],
            }
        ),
    )

    fake_resp = MagicMock()
    fake_resp.status_code = 201
    fake_resp.json.return_value = {"success": True, "question_id": "q-12345"}
    monkeypatch.setattr(rev_mod.requests, "post", MagicMock(return_value=fake_resp))

    res = await rev_mod.upload_question_to_reviewer_system(
        question="Foot and mouth disease vaccine schedule?",
        original_question="Foot and mouth disease vaccine schedule?",
        state="Punjab",
        english_crop_name="Cow",
        domain="Veterinary & Animal Health",
        crop_name="Cow",
        district="Ludhiana",
        season="Winter",
    )

    assert res["status"] == "Uploaded Successfully"
    assert res["question_id"] == "q-12345"
    info = res["information"]
    assert info["exact_question_found"] is True
    assert info["context"]["answer_text"] == "Vaccinate every 6 months."


@pytest.mark.asyncio
async def test_sc_rev_004_get_context_from_reviewer_dataset_filters_via_validator(monkeypatch):
    """SC-REV-004: get_context_from_reviewer_dataset validates retrieved chunks and normalizes blank source names."""
    monkeypatch.setattr(rev_mod, "update_reviewer_data", AsyncMock())
    rev_siblings["reviewer_values"].reviewer_state_codes["PUNJAB"] = "Punjab"
    rev_siblings["reviewer_values"].state_crops_reviewer_dataset["Punjab"] = ["Wheat"]

    chunks = [
        {"question_id": "1", "question_text": "Yellow rust in wheat", "answer_text": "Spray Propiconazole", "sources": [{"source": "http://pau.edu", "source_name": "Preview Not Available"}]},
        {"question_id": "2", "question_text": "Aphids in wheat", "answer_text": "Spray Imidacloprid", "sources": []},
    ]
    monkeypatch.setattr(rev_mod, "reviewer_retriever_tool", AsyncMock(return_value=chunks))
    monkeypatch.setattr(rev_mod, "validate_retrieved_context", AsyncMock(return_value=[chunks[0]]))

    res = await rev_mod.get_context_from_reviewer_dataset("yellow rust", state="Punjab", crop="Wheat")
    assert "Retrieved data" in res["message"]
    assert len(res["data"]) == 1
    assert res["data"][0]["sources"][0]["source_name"] == "source_1"


@pytest.mark.asyncio
async def test_ec_rev_001_upload_rejects_invalid_domain_and_missing_required_crop(monkeypatch):
    """EC-REV-001 [EDGE CASE]: Invalid domain returns Failed; missing crop in crop-required domain raises ValueError when LLM classifies crop_specific."""
    bad_domain = await rev_mod.upload_question_to_reviewer_system(
        question="Q", original_question="Q", state="Punjab",
        english_crop_name="Wheat", domain="Crypto Mining", crop_name="Wheat",
    )
    assert bad_domain["status"] == "Failed"
    assert "Invalid domain" in bad_domain["message"]

    monkeypatch.setattr(rev_mod, "is_crop_specific_question", AsyncMock(return_value=True))
    with pytest.raises(ValueError, match="Crop is mandatory"):
        await rev_mod.upload_question_to_reviewer_system(
            question="Leaves turning yellow",
            original_question="Leaves turning yellow",
            state="Punjab",
            english_crop_name="",
            domain="Plant Protection",
            crop_name="",
        )


@pytest.mark.asyncio
async def test_ec_rev_002_validator_fallback_on_llm_outage_and_index_parsing(monkeypatch):
    """EC-REV-002 [EDGE CASE]: Context validator failure falls back to original chunks; _parse_chunk_indices handles 'null' and out-of-range indices."""
    assert ctx_val_mod._parse_chunk_indices("null", 5) is None
    assert ctx_val_mod._parse_chunk_indices("1, 3, 99, 1", 4) == [1, 3]
    assert crop_req_mod._parse_crop_classification("crop_specific") is True
    assert crop_req_mod._parse_crop_classification("something weird") is False

    # Fail-open to general (False) when LLM endpoint raises
    monkeypatch.setattr(crop_req_mod, "_request_crop_classification", MagicMock(side_effect=RuntimeError("LLM down")))
    assert await crop_req_mod.is_crop_specific_question("General soil tip", "General soil tip", "Plant Protection") is False

    # get_context_from_reviewer_dataset falls back to raw retrieved chunks when validator raises
    monkeypatch.setattr(rev_mod, "update_reviewer_data", AsyncMock())
    rev_siblings["reviewer_values"].reviewer_state_codes["PUNJAB"] = "Punjab"
    rev_siblings["reviewer_values"].state_crops_reviewer_dataset["Punjab"] = ["Wheat"]
    raw_chunks = [{"question_id": "9", "question_text": "Wheat sowing", "answer_text": "Nov", "sources": []}]
    monkeypatch.setattr(rev_mod, "reviewer_retriever_tool", AsyncMock(return_value=raw_chunks))
    monkeypatch.setattr(rev_mod, "validate_retrieved_context", AsyncMock(side_effect=RuntimeError("Validator down")))

    res = await rev_mod.get_context_from_reviewer_dataset("wheat sowing", state="Punjab", crop="Wheat")
    assert len(res["data"]) == 1
    assert res["data"][0]["question_id"] == "9"


@pytest.mark.asyncio
async def test_ec_rev_003_upload_network_error_still_surfaces_exact_match_and_source_normalization(monkeypatch):
    """EC-REV-003 [EDGE CASE]: Even if reviewer API POST fails with RequestException, exact match context is still returned."""
    monkeypatch.setattr(
        rev_mod,
        "find_exact_question_context",
        AsyncMock(return_value={"found": True, "dataset": "golden", "question_text": "Q", "answer_text": "A", "sources": []}),
    )
    monkeypatch.setattr(rev_mod.requests, "post", MagicMock(side_effect=requests.ConnectionError("502 Bad Gateway")))

    res = await rev_mod.upload_question_to_reviewer_system(
        question="Q", original_question="Q", state="Punjab",
        english_crop_name="Cow", domain="Veterinary & Animal Health", crop_name="Cow",
    )
    assert res["status"] == "Error"
    assert res["information"]["exact_question_found"] is True

    # Source normalization edge cases
    norm = exact_mod._normalize_sources_with_names([{"source": "x", "source_name": "NA"}, "https://ag.gov.in"])
    assert norm[0]["source_name"] == "source_1"
    assert norm[1] == {"source": "https://ag.gov.in", "page": None, "source_name": "source_2"}


@pytest.mark.asyncio
async def test_ec_rev_004_get_context_rejects_invalid_state_and_invalid_crop(monkeypatch):
    """EC-REV-004 [EDGE CASE]: get_context_from_reviewer_dataset returns explicit Error strings on unknown state or unsupported crop."""
    monkeypatch.setattr(rev_mod, "update_reviewer_data", AsyncMock())
    rev_siblings["reviewer_values"].reviewer_state_codes["PUNJAB"] = "Punjab"
    rev_siblings["reviewer_values"].state_crops_reviewer_dataset["Punjab"] = ["Wheat", "Paddy"]

    bad_state = await rev_mod.get_context_from_reviewer_dataset("rust", state="Narnia", crop="Wheat")
    assert isinstance(bad_state, str) and "Error: Invalid state name" in bad_state

    bad_crop = await rev_mod.get_context_from_reviewer_dataset("rust", state="Punjab", crop="Kiwi")
    assert isinstance(bad_crop, str) and "Error: Invalid crop" in bad_crop
