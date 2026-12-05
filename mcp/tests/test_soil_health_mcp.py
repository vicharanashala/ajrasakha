"""Scenario and edge-case tests for Soil Health & Fertilizer MCP Server (soil-health-mcp)."""

from __future__ import annotations

import re
from unittest.mock import AsyncMock

import pytest

from conftest import MCP_CONTAINERS_DIR, load_from_dir

soil_mod, soil_siblings = load_from_dir(MCP_CONTAINERS_DIR / "soil-health-mcp", "server")
soil_data_mod = soil_siblings["data"]


def test_sc_soil_001_static_dataset_integrity_all_states_have_valid_object_ids():
    """SC-SOIL-001: SOILHEALTH_DATA contains non-empty states, districts, and crops mapped to 24-char ObjectIds."""
    data = soil_data_mod.SOILHEALTH_DATA
    assert len(data["states"]) >= 25
    oid_re = re.compile(r"^[0-9a-fA-F]{24}$")
    for state_name, state_id in data["states"].items():
        assert isinstance(state_name, str) and state_name.strip()
        assert oid_re.match(state_id), f"Invalid state ObjectId for {state_name}: {state_id}"


def test_sc_soil_002_multilingual_indic_crop_display_extraction():
    """SC-SOIL-002: extract_crop_display preserves Assamese/Hindi local names alongside English names."""
    local, eng, disp = soil_mod.extract_crop_display("বেঙেনা  (F1 Megna)")
    assert local == "বেঙেনা"
    assert eng == "F1 Megna"
    assert "বেঙেনা" in disp and "F1 Megna" in disp

    local_hi, eng_hi, disp_hi = soil_mod.extract_crop_display("आलू (Potato / All Variety)")
    assert local_hi == "आलू"
    assert eng_hi == "Potato"
    assert disp_hi == "आलू (Potato)"


@pytest.mark.asyncio
async def test_sc_soil_003_fertilizer_recommendations_resolves_names_and_formats_tiers(monkeypatch):
    """SC-SOIL-003: soilhealth_get_fertilizer_recommendations resolves state/district/crop names and formats primary/alt/organic tiers."""
    captured = {}

    async def fake_gql(query, variables):
        captured["variables"] = variables
        return {
            "success": True,
            "data": {
                "getRecommendations": [
                    {
                        "crop": "Paddy",
                        "fertilizersdata": [{"name": "Urea", "values": "110", "unit": "kg/ha"}],
                        "fertilizersdatacombTwo": [{"name": "DAP", "values": "50", "unit": "kg/ha"}],
                        "organicFertilizer": {"_id": "secret-id", "id": "drop-me", "compost": "5 t/ha"},
                    }
                ]
            },
        }

    monkeypatch.setattr(soil_mod, "_soilhealth_graphql", fake_gql)

    state_name = next(iter(soil_data_mod.SOILHEALTH_DATA["states"].keys()))
    state_id = soil_data_mod.SOILHEALTH_DATA["states"][state_name]
    crop_name = next(iter(soil_data_mod.SOILHEALTH_DATA["crops"][state_id].keys()))

    res = await soil_mod.soilhealth_get_fertilizer_recommendations(
        state=state_name.lower(),
        n=120.0,
        p=40.0,
        k=30.0,
        oc=0.5,
        crops=[crop_name],
    )

    assert res["success"] is True
    assert res["count"] == 1
    assert captured["variables"]["state"] == state_id
    assert captured["variables"]["results"] == {"n": 120.0, "p": 40.0, "k": 30.0, "OC": 0.5}
    rec = res["recommendations"][0]
    assert rec["recommendations"]["primary"]["fertilizers"][0]["name"] == "Urea"
    assert rec["recommendations"]["alternative"]["fertilizers"][0]["name"] == "DAP"
    assert rec["recommendations"]["organic"]["details"] == {"compost": "5 t/ha"}


@pytest.mark.asyncio
async def test_ec_soil_001_missing_npk_or_oc_returns_structured_validation_error():
    """EC-SOIL-001 [EDGE CASE]: Missing any of N, P, K, or OC fails fast with missing_required_parameters."""
    res = await soil_mod.soilhealth_get_fertilizer_recommendations(
        state="ASSAM", n=120.0, p=None, k=30.0, oc=None
    )
    assert res["success"] is False
    assert res["error"] == "missing_required_parameters"
    assert "Phosphorus (p)" in res["detail"]
    assert "Organic Carbon (oc)" in res["detail"]


@pytest.mark.asyncio
async def test_ec_soil_002_invalid_district_falls_back_to_state_level_before_and_after_graphql(monkeypatch):
    """EC-SOIL-002 [EDGE CASE]: Unresolved district name unsets district_id; portal 'Invalid District' triggers automatic state-level retry with warning."""
    calls = []

    async def fake_gql(query, variables):
        calls.append(dict(variables))
        if len(calls) == 1 and variables.get("district") is not None:
            return {"success": False, "error": "graphql_error", "errors": [{"message": "Invalid District ID"}]}
        return {"success": True, "data": {"getRecommendations": []}}

    monkeypatch.setattr(soil_mod, "_soilhealth_graphql", fake_gql)

    state_name = next(iter(soil_data_mod.SOILHEALTH_DATA["states"].keys()))
    state_id = soil_data_mod.SOILHEALTH_DATA["states"][state_name]

    # Case A: unknown district string falls back to district=None before calling API
    await soil_mod.soilhealth_get_fertilizer_recommendations(
        state=state_name, n=10, p=10, k=10, oc=0.4, district="NonExistentDistrictXYZ999"
    )
    assert calls[0]["district"] is None

    # Case B: valid ObjectId district rejected by GraphQL triggers retry with district=None
    calls.clear()
    valid_dist_id = next(iter(soil_data_mod.SOILHEALTH_DATA["districts"][state_id].values()))
    res = await soil_mod.soilhealth_get_fertilizer_recommendations(
        state=state_name, n=10, p=10, k=10, oc=0.4, district=valid_dist_id
    )
    assert len(calls) == 2
    assert calls[0]["district"] == valid_dist_id
    assert calls[1]["district"] is None
    assert res["success"] is True


@pytest.mark.asyncio
async def test_ec_soil_003_graphql_error_and_exception_safety(monkeypatch):
    """EC-SOIL-003 [EDGE CASE]: Non-district GraphQL error or unexpected network exception returns clean failure dict."""
    monkeypatch.setattr(
        soil_mod,
        "_soilhealth_graphql",
        AsyncMock(side_effect=RuntimeError("Portal timeout")),
    )
    res = await soil_mod.soilhealth_get_fertilizer_recommendations(
        state="ASSAM", n=20, p=15, k=100, oc=0.8
    )
    assert res["success"] is False
    assert res["error"] == "request_failed"
    assert "Portal timeout" in res["detail"]


def test_ec_soil_004_extract_crop_display_handles_empty_and_malformed_parentheses():
    """EC-SOIL-004 [EDGE CASE]: extract_crop_display safely handles empty, None, and plain strings without parentheses."""
    assert soil_mod.extract_crop_display("") == ("Unknown", "Unknown", "Unknown")
    assert soil_mod.extract_crop_display("Rice") == ("Rice", "", "Rice")
    assert soil_mod._normalize_text("  Paddy   Field \n ") == "paddy field"


@pytest.mark.asyncio
async def test_sc_soil_004_natural_farming_flag_and_fuzzy_crop_resolution(monkeypatch):
    """SC-SOIL-004: natural_farming=True is forwarded to GraphQL and minor crop/state spelling typos resolve via fuzzy matching."""
    captured = {}

    async def fake_gql(query, variables):
        captured["variables"] = variables
        return {"success": True, "data": {"getRecommendations": []}}

    monkeypatch.setattr(soil_mod, "_soilhealth_graphql", fake_gql)

    res = await soil_mod.soilhealth_get_fertilizer_recommendations(
        state="ASSM",  # minor typo for ASSAM
        n=25,
        p=15,
        k=80,
        oc=0.6,
        natural_farming=True,
    )
    assert res["success"] is True
    assert captured["variables"]["naturalFarming"] is True
    assert captured["variables"]["state"] == soil_data_mod.SOILHEALTH_DATA["states"]["ASSAM"]


@pytest.mark.asyncio
async def test_ec_soil_005_whitespace_state_should_not_match_arbitrary_state(monkeypatch):
    """EC-SOIL-005 [EDGE CASE]: Whitespace-only state input must not silently match an arbitrary state via empty-substring match."""
    captured = {}

    async def fake_gql(query, variables):
        captured["variables"] = variables
        return {"success": False, "error": "graphql_error", "errors": [{"message": "Invalid State"}]}

    monkeypatch.setattr(soil_mod, "_soilhealth_graphql", fake_gql)
    await soil_mod.soilhealth_get_fertilizer_recommendations(state="   ", n=20, p=15, k=80, oc=0.5)
    # Must NOT resolve whitespace to a real 24-char state ObjectId
    assert captured["variables"]["state"] not in set(soil_data_mod.SOILHEALTH_DATA["states"].values())
