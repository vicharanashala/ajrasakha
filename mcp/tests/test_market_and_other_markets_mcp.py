"""Scenario and edge-case tests for eNAM Market MCP & Unified Other Markets MCPs."""

from __future__ import annotations

from unittest.mock import AsyncMock

import pytest

from conftest import MCP_CONTAINERS_DIR, MCP_ROOT, OTHER_MARKETS_DIR, load_from_dir

enam_mod, _ = load_from_dir(MCP_ROOT, "market_mcp")
legacy_mkt_mod, _ = load_from_dir(MCP_CONTAINERS_DIR / "market", "market")
unified_mod, other_siblings = load_from_dir(OTHER_MARKETS_DIR, "unified_mandi_prices")
mdgov_mod = other_siblings["market_data_gov"]
spices_mod = other_siblings["spices_board"]
azadpur_mod = other_siblings["azadpur_apmc"]
om_server_mod, _ = load_from_dir(OTHER_MARKETS_DIR, "server")


def test_sc_mkt_001_enam_resolve_state_aliases_and_fuzzy_suggestions():
    """SC-MKT-001: resolve_state_name handles dotted aliases (u.p, t.n) and suggests close matches on typos."""
    assert enam_mod.resolve_state_name("u.p") == ("uttar pradesh", [])
    assert enam_mod.resolve_state_name("T.N.") == ("tamil nadu", [])
    resolved, suggestions = enam_mod.resolve_state_name("Panjab")
    assert resolved is None
    assert "punjab" in suggestions


@pytest.mark.asyncio
async def test_sc_mkt_002_unified_mandi_merges_sources_and_maps_delhi(monkeypatch):
    """SC-MKT-002: unified_mandi_prices maps Delhi to 'NCT of Delhi', queries Azadpur, and normalizes merged rows."""
    captured_dg = {}

    async def fake_dg(state, district, commodity, arrival_date):
        captured_dg.update({"state": state, "arrival_date": arrival_date})
        return {
            "success": True,
            "data": [
                {
                    "state": "NCT of Delhi",
                    "district": "Delhi",
                    "market": "Okhla",
                    "commodity": "Tomato",
                    "arrival_date": "23/04/2026",
                    "min_price": "1200",
                    "max_price": "1800",
                    "modal_price": "1500",
                }
            ],
        }

    monkeypatch.setattr(unified_mod, "fetch_mandi_prices", fake_dg)
    monkeypatch.setattr(unified_mod, "fetch_spices_board_prices", AsyncMock(return_value={"data": []}))
    monkeypatch.setattr(
        unified_mod,
        "fetch_azadpur_mandi_prices",
        AsyncMock(
            return_value={
                "data": [
                    {
                        "state": "Delhi",
                        "district": "Azadpur",
                        "market": "Azadpur Mandi",
                        "commodity": "Tomato Local",
                        "arrival_date": "23/04/2026",
                        "min_price": 1000,
                        "max_price": 1600,
                        "modal_price": 1300,
                    }
                ]
            }
        ),
    )

    res = await unified_mod.unified_mandi_prices(
        state="delhi", district="", commodity="Tomato", arrival_date="2026-04-23"
    )

    assert captured_dg["state"] == "NCT of Delhi"
    assert captured_dg["arrival_date"] == "23/04/2026"
    assert res["success"] is True
    assert res["total_results"] == 2
    all_rows = [res["best_match"], *res["alternatives"]]
    assert {r["source"] for r in all_rows} == {"data.gov.in", "Azadpur Mandi"}


def test_sc_mkt_003_date_conversions_and_market_data_gov_validators():
    """SC-MKT-003: Date formatters convert dd/mm/yyyy <-> yyyy-mm-dd; data.gov.in validates commodities and Karnataka districts."""
    assert unified_mod.to_yyyy_mm_dd("23/04/2026") == "2026-04-23"
    assert unified_mod.to_dd_mm_yyyy("2026-04-23") == "23/04/2026"
    assert unified_mod.to_yyyy_mm_dd("invalid-date") == ""

    matched, err = mdgov_mod._validate_and_correct_commodity("tomato")
    assert err is None and matched is not None

    bad_dist = mdgov_mod._validate_karnataka_district("Karnataka", "MarsDistrict")
    assert bad_dist is not None and bad_dist["success"] is False
    assert bad_dist["error_type"] == "district_validation_failed"


@pytest.mark.asyncio
async def test_ec_mkt_001_enam_rejects_invalid_state_and_missing_apmc(monkeypatch):
    """EC-MKT-001 [EDGE CASE]: eNAM MCP rejects unknown state and missing APMC with status=400 and available_apmcs."""
    bad_state = await enam_mod._get_apmc_list_from_enam("Wakanda")
    assert bad_state["status"] == 400

    monkeypatch.setattr(
        enam_mod,
        "_get_apmc_list_from_enam",
        AsyncMock(return_value={"status": 200, "state": "punjab", "apmcs": ["KHANNA", "LUDHIANA"]}),
    )
    bad_apmc = await enam_mod._get_commodity_list_from_enam("Punjab", "Atlantis", "2026-04-01", "2026-04-01")
    assert bad_apmc["status"] == 400
    assert bad_apmc["available_apmcs"] == ["KHANNA", "LUDHIANA"]


@pytest.mark.asyncio
async def test_ec_mkt_002_unified_mandi_surfaces_data_gov_warnings_when_upstream_fails(monkeypatch):
    """EC-MKT-002 [EDGE CASE]: When data.gov.in fails, unified_mandi_prices preserves warning metadata while still returning Spices Board rows."""
    monkeypatch.setattr(
        unified_mod,
        "fetch_mandi_prices",
        AsyncMock(
            return_value={
                "success": False,
                "error_type": "commodity_validation_failed",
                "error": "tool call again with available commodity name",
                "available_commodities": ["Turmeric", "Ginger"],
            }
        ),
    )
    monkeypatch.setattr(
        unified_mod,
        "fetch_spices_board_prices",
        AsyncMock(
            return_value={
                "data": [
                    {
                        "state": "Kerala",
                        "market": "Kochi",
                        "commodity": "Black Pepper",
                        "arrival_date": "2026-04-23",
                        "min_price": 500,
                        "max_price": 550,
                        "modal_price": 525,
                    }
                ]
            }
        ),
    )

    res = await unified_mod.unified_mandi_prices(state="kerala", commodity="Pepper")
    assert res["success"] is True
    assert res["total_results"] == 1
    assert res["best_match"]["source"] == "Indian Spices Board"
    assert res["data_gov_warning"]["error_type"] == "commodity_validation_failed"
    assert res["data_gov_warning"]["available_commodities"] == ["Turmeric", "Ginger"]


@pytest.mark.asyncio
async def test_ec_mkt_005_unified_mandi_empty_results_returns_success_false_and_error_message(monkeypatch):
    """EC-MKT-005 [EDGE CASE]: When all mandi sources return zero rows, unified_mandi_prices returns success=False, best_match=None, and informative Error Message."""
    monkeypatch.setattr(
        unified_mod,
        "fetch_mandi_prices",
        AsyncMock(
            return_value={
                "success": True,
                "data": [],
                "date_check_info": {"requested_arrival_date": "23/04/2026", "checked_until_date": "16/04/2026"},
            }
        ),
    )
    monkeypatch.setattr(unified_mod, "fetch_spices_board_prices", AsyncMock(return_value={"data": []}))

    res = await unified_mod.unified_mandi_prices(state="punjab", commodity="Wheat", arrival_date="2026-04-23")
    assert res["success"] is False
    assert res["best_match"] is None
    assert res["total_results"] == 0
    assert "Checked data.gov.in from 23/04/2026 back to 16/04/2026" in res["Error Message"]


def test_ec_mkt_003_spices_and_azadpur_safe_float_and_date_parsing():
    """EC-MKT-003 [EDGE CASE]: Spices Board & Azadpur helpers handle comma numbers, empty strings, and malformed dates safely."""
    assert spices_mod.safe_float("1,250.50") == 1250.5
    assert spices_mod.safe_float("") is None
    assert spices_mod.safe_float("N/A") is None

    assert azadpur_mod.safe_float("bad") == 0.0
    assert azadpur_mod.extract_date("Azadpur Rate List Dated:23/04/2026 Updated") == "23/04/2026"
    assert azadpur_mod.extract_date("No date here") == ""


@pytest.mark.asyncio
async def test_ec_mkt_004_ossc_crop_variety_rejects_unknown_crop_and_legacy_today_date():
    """EC-MKT-004 [EDGE CASE]: OSSC get_crop_variety rejects unknown crops cleanly; legacy eNAM date matches DD-MM-YYYY."""
    err_res = await om_server_mod.get_crop_variety(crop="Dragonfruit", year="2024-25", season="KHARIF")
    assert isinstance(err_res, list) and "error" in err_res[0]

    today_str = await legacy_mkt_mod.get_today_date_for_enam()
    assert len(today_str) == 10 and today_str[2] == "-" and today_str[5] == "-"


def test_ec_mkt_006_normalize_data_handles_comma_and_non_numeric_prices():
    """EC-MKT-006 [EDGE CASE]: normalize_data safely handles comma-formatted ('1,200') or non-numeric ('N/A', '-') prices without crashing."""
    rows = [
        {"state": "Delhi", "commodity": "Onion", "min_price": "1,200", "max_price": "N/A", "modal_price": "-"}
    ]
    normalized = unified_mod.normalize_data(rows, "test")
    assert len(normalized) == 1
    assert normalized[0]["min_price"] == 1200.0
    assert normalized[0]["max_price"] is None
    assert normalized[0]["modal_price"] is None
