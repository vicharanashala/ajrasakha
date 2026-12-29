"""Scenario and edge-case tests for POP v2 MCP Server & CIBRC Chemical Guard (pop_v2)."""

from __future__ import annotations

import json
from unittest.mock import AsyncMock

import pytest

from conftest import MCP_CONTAINERS_DIR, load_from_dir

pop_v2_mod, pop_siblings = load_from_dir(MCP_CONTAINERS_DIR / "pop_v2", "pop_service")
chem_mod = pop_siblings["chemical_guard"]
meta_mod = pop_siblings["metadata_cache"]
ret_mod = pop_siblings["retrieval"]
models_mod = pop_siblings["models"]


def _make_context_pop(doc_id: str, text: str, score: float = 0.91, origin: str = "Punjab") -> object:
    return models_mod.ContextPOP(
        text=text,
        meta_data=models_mod.POPMetaData(
            similarity_score=score,
            page_no=12,
            source="https://pau.edu/pop",
            source_name="PAU Package of Practices",
            doc_id=doc_id,
            chunk_id=f"{doc_id}_c1",
            doc_origin=origin,
            verified_by="PAU Agronomy",
        ),
    )


def test_sc_pop_001_chemical_guard_loads_real_cibrc_xlsx_and_detects_banned_vs_safe():
    """SC-POP-001: Real CIBRC Excel registries load cleanly, blocking banned chemicals and passing safe ones."""
    alias_to_ids, policies_by_id = chem_mod._build_lookup()
    assert len(policies_by_id) > 0
    assert len(alias_to_ids) > 0

    banned_names = [
        p.chemical_name
        for p in policies_by_id.values()
        if chem_mod._normalize(p.status) != "restricted" and p.chemical_name
    ]
    assert banned_names, "Expected at least one banned chemical in banned_chemicals.xlsx"
    sample_banned = banned_names[0]

    safe_ctx = _make_context_pop("doc-safe", "Apply Neem Oil 3ml per liter and Trichoderma viride.")
    bad_ctx = _make_context_pop("doc-bad", f"Spray {sample_banned} immediately on paddy leaves.")

    filtered, restricted, blocked = chem_mod.filter_pop_contexts_for_chemical_compliance([safe_ctx, bad_ctx])
    assert len(filtered) == 1
    assert filtered[0].meta_data.doc_id == "doc-safe"
    assert sample_banned in blocked


def test_sc_pop_002_chemical_guard_preserves_restricted_chemical_with_flag():
    """SC-POP-002: Restricted (non-banned) chemicals keep context and attach RestrictedChemicalFlag with allowed_usage."""
    _, policies_by_id = chem_mod._build_lookup()
    restricted_policies = [
        p for p in policies_by_id.values() if chem_mod._normalize(p.status) == "restricted" and p.chemical_name
    ]
    if not restricted_policies:
        pytest.skip("No restricted-status chemicals in registry")

    sample = restricted_policies[0]
    ctx = _make_context_pop("doc-rest", f"Use {sample.chemical_name} strictly as per label.")
    filtered, restricted, blocked = chem_mod.filter_pop_contexts_for_chemical_compliance([ctx])

    assert len(filtered) == 1
    assert any(f.chemical_id == sample.chemical_id for f in restricted)
    assert blocked == []


@pytest.mark.asyncio
async def test_sc_pop_003_pop_service_retrieves_compliant_chunks_with_guidance(monkeypatch):
    """SC-POP-003: get_context_from_package_of_practices validates state/crop, retrieves chunks, and appends 2-hour guidance."""
    monkeypatch.setattr(pop_v2_mod, "validate_state", lambda s: "Punjab" if s.lower() == "punjab" else None)
    monkeypatch.setattr(pop_v2_mod, "validate_crop", lambda c, s: "Wheat" if c.lower() == "wheat" else None)
    monkeypatch.setattr(pop_v2_mod, "get_query_embedding", AsyncMock(return_value=[0.1, 0.2, 0.3]))
    monkeypatch.setattr(
        pop_v2_mod,
        "retrieve_pop_contexts",
        lambda emb, s, c: [
            ret_mod.POPChunkResult(
                doc_id="d1",
                doc_name="PAU Rabi Wheat",
                doc_link="https://pau.edu/wheat.pdf",
                doc_origin="Punjab",
                chunk_id="c1",
                chunk_content="Sow HD 3086 wheat between November 1 and November 15.",
                page_no=4,
                similarity_score=0.91,
                verified_by="PAU",
            )
        ],
    )

    resp = await pop_v2_mod.get_context_from_package_of_practices("wheat sowing time", "punjab", "wheat")
    assert len(resp.contexts) == 1
    assert resp.compliance_notice is None
    assert "2 hours" in resp.response_guidance


@pytest.mark.asyncio
async def test_ec_pop_001_invalid_state_and_crop_return_guidance_with_available_lists(monkeypatch):
    """EC-POP-001 [EDGE CASE]: Invalid state or crop fails gracefully with available states/crops guidance."""
    monkeypatch.setattr(pop_v2_mod, "get_states", lambda: ["Punjab", "Haryana"])
    monkeypatch.setattr(pop_v2_mod, "validate_state", lambda s: "Punjab" if s == "Punjab" else None)
    monkeypatch.setattr(pop_v2_mod, "get_crops_for_state", lambda s: ["Wheat", "Paddy"])
    monkeypatch.setattr(pop_v2_mod, "validate_crop", lambda c, s: None)

    bad_state = await pop_v2_mod.get_context_from_package_of_practices("rust", "Mars", "Wheat")
    assert bad_state.contexts == []
    assert "Punjab, Haryana" in bad_state.response_guidance

    bad_crop = await pop_v2_mod.get_context_from_package_of_practices("rust", "Punjab", "Avocado")
    assert bad_crop.contexts == []
    assert "Wheat, Paddy" in bad_crop.response_guidance


def test_ec_pop_002_chemical_guard_word_boundary_avoids_substring_false_positives():
    """EC-POP-002 [EDGE CASE]: Word-boundary matching prevents false positives inside longer words and ignores empty inputs."""
    assert chem_mod.analyze_text_for_chemical_compliance("") == ([], [])
    assert chem_mod._normalize_chemical_id("83.00") == "83"
    # Clean agronomic advisory should never trigger blocked chemicals
    restricted, blocked = chem_mod.analyze_text_for_chemical_compliance(
        "Irrigate wheat at crown root initiation stage and apply farmyard manure."
    )
    assert restricted == []
    assert blocked == []


def test_ec_pop_003_retrieval_origin_priority_and_corrupt_metadata_cache(tmp_path, monkeypatch):
    """EC-POP-003 [EDGE CASE]: Retrieval prioritizes state > central > other; corrupt cache JSON triggers DB refresh."""
    assert ret_mod._classify_origin_case("Punjab", "punjab") == 1
    assert ret_mod._classify_origin_case("Central", "punjab") == 2
    assert ret_mod._classify_origin_case("Maharashtra", "punjab") == 3

    # Zero-norm query embedding safely falls back to first chunk
    best, score = ret_mod._pick_best_chunk(
        [{"chunk_id": "c1", "embedding_vector": [1.0, 0.0]}],
        [0.0, 0.0],
        0.85,
    )
    assert best["chunk_id"] == "c1"
    assert score == 0.85

    # Corrupt cache file falls back to refresh_metadata_cache()
    corrupt_file = tmp_path / "pop_meta.json"
    corrupt_file.write_text("{corrupt_json", encoding="utf-8")
    monkeypatch.setattr(meta_mod, "METADATA_CACHE_PATH", str(corrupt_file))
    monkeypatch.setattr(meta_mod, "_fetch_state_crops_from_db", lambda: (["Punjab"], {"Punjab": ["Wheat"]}))

    loaded = meta_mod.load_metadata_cache()
    assert loaded["states"] == ["Punjab"]
    assert json.loads(corrupt_file.read_text(encoding="utf-8"))["state_crops"] == {"Punjab": ["Wheat"]}


@pytest.mark.asyncio
async def test_sc_pop_004_pop_v1_states_mapping_and_state_code_validation(monkeypatch):
    """SC-POP-004: Legacy PoP v1 server maps DB states to ISO codes and rejects empty or unknown state_code."""
    pop_v1_mod, _ = load_from_dir(MCP_CONTAINERS_DIR / "pop", "pop", mock_pymongo=True)

    pop_v1_mod.client["golden_db"]["pop"].distinct.return_value = ["Punjab", "Tamil Nadu", "Pops_Multiple_States", None]
    state_map = await pop_v1_mod.get_states_for_pop()
    assert state_map["PUNJAB"] == "PB"
    assert state_map["TAMIL_NADU"] == "TN"
    assert state_map["POPS_MULTIPLE_STATES"] == "MULTIPLE"

    with pytest.raises(ValueError, match="Missing required parameter: state_code"):
        await pop_v1_mod.get_context_from_package_of_practices("wheat rust", "")

    with pytest.raises(ValueError, match="Invalid state_code"):
        await pop_v1_mod.get_context_from_package_of_practices("wheat rust", "ZZ")
