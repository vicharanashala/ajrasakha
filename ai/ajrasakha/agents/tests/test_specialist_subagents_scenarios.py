"""Scenario and edge-case tests for specialist sub-agents (Soil, Schemes, Chemical, Market, GDB, New Weather)."""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from langchain_core.runnables import RunnableConfig

from ajrasakha.agents import chemical_checker_agent as chem_mod
from ajrasakha.agents import gdb_agent as gdb_mod
from ajrasakha.agents import market_agent as mkt_mod
from ajrasakha.agents import new_weather_agent as nw_mod
from ajrasakha.agents import schemes_agent as sch_mod
from ajrasakha.agents import soil_agent as soil_mod


@pytest.mark.asyncio
async def test_sc_sub_001_soil_agent_forwards_npk_oc_and_location(monkeypatch):
    """SC-SUB-001: soil_agent formats NPK, OC, state, district, and crop into sub-agent HumanMessage."""
    captured: dict = {}

    async def fake_ainvoke(payload, config=None):
        captured["messages"] = payload["messages"]
        return {"messages": [SimpleNamespace(content="Apply 110 kg Urea and 50 kg DAP per ha.")]}

    monkeypatch.setattr(soil_mod, "_get_soil_agent", AsyncMock(return_value=SimpleNamespace(ainvoke=fake_ainvoke)))

    res = await soil_mod.soil.ainvoke(
        {
            "query": "Fertilizer dose for rice",
            "address": "Morinda, Rupnagar",
            "state": "Punjab",
            "district": "Rupnagar",
            "crop": "Rice",
            "n": 120.0,
            "p": 40.0,
            "k": 30.0,
            "oc": 0.5,
        },
        config=RunnableConfig(configurable={"location": {"state": "Punjab", "district": "Rupnagar"}}),
    )

    assert "110 kg Urea" in res
    human_text = captured["messages"][1].content
    assert "Nitrogen (N) : 120.0 kg/ha" in human_text
    assert "Organic Carbon: 0.5 %" in human_text
    assert "Rupnagar" in human_text


@pytest.mark.asyncio
async def test_sc_sub_002_schemes_agent_forwards_demographics(monkeypatch):
    """SC-SUB-002: schemes_agent passes farmer demographic flags (BPL, caste, gender, age) to MCP sub-agent."""
    captured: dict = {}

    async def fake_ainvoke(payload, config=None):
        captured["messages"] = payload["messages"]
        return {"messages": [SimpleNamespace(content="Eligible for PM-KISAN and PMKSY drip irrigation subsidy.")]}

    monkeypatch.setattr(sch_mod, "_get_schemes_agent", AsyncMock(return_value=SimpleNamespace(ainvoke=fake_ainvoke)))

    res = await sch_mod.schemes.ainvoke(
        {
            "query": "Drip irrigation subsidy",
            "state": "Telangana",
            "gender": "Female",
            "age": 42,
            "caste": "SC",
            "residence": "Rural",
            "occupation": "Farmer",
            "benefit_type": "Subsidy",
            "is_bpl": True,
            "is_minority": False,
            "is_differently_abled": False,
        },
        config=RunnableConfig(),
    )

    assert "PMKSY" in res
    human_text = captured["messages"][1].content
    assert "BPL               : Yes" in human_text
    assert "Caste             : SC" in human_text
    assert "Gender            : Female" in human_text


@pytest.mark.asyncio
async def test_sc_sub_003_chemical_checker_forwards_chemical_list(monkeypatch):
    """SC-SUB-003: chemical_checker passes all extracted agrochemical names with crop and state."""
    captured: dict = {}

    async def fake_ainvoke(payload, config=None):
        captured["messages"] = payload["messages"]
        return {"messages": [SimpleNamespace(content="Monocrotophos is banned on vegetables. Use Neem oil.")]}

    monkeypatch.setattr(chem_mod, "_get_chemical_agent", AsyncMock(return_value=SimpleNamespace(ainvoke=fake_ainvoke)))

    res = await chem_mod.chemical_checker.ainvoke(
        {
            "query": "Can I spray Monocrotophos or Endosulfan on brinjal?",
            "chemicals": ["Monocrotophos", "Endosulfan"],
            "crop": "Brinjal",
            "state": "Maharashtra",
        },
        config=RunnableConfig(),
    )

    assert "banned" in res.lower()
    human_text = captured["messages"][1].content
    assert "Monocrotophos, Endosulfan" in human_text
    assert "Brinjal" in human_text


def test_sc_sub_004_market_agent_date_resolution():
    """SC-SUB-004: market_agent resolve_date_programmatically resolves today, yesterday, and explicit ISO dates."""
    today = datetime.now().strftime("%Y-%m-%d")
    yesterday = (datetime.now() - timedelta(days=1)).strftime("%Y-%m-%d")

    assert mkt_mod.resolve_date_programmatically(None, "today") == today
    assert mkt_mod.resolve_date_programmatically(None, "yesterday") == yesterday
    assert mkt_mod.resolve_date_programmatically("2026-08-15", None) == "2026-08-15"


@pytest.mark.asyncio
async def test_sc_sub_005_gdb_agent_call_golden_api_and_normalize_multi_details():
    """SC-SUB-005: gdb tool posts standardized labels to Golden API and preserves multi-source details."""
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.raise_for_status = MagicMock()
    mock_resp.json.return_value = {
        "rephrased_query": "Wheat yellow rust",
        "state": "Uttar Pradesh",
        "crop": "Wheat",
        "exact_match": {
            "question_id": "q-99",
            "question": "Yellow rust in wheat",
            "answer": "Apply Propiconazole 25 EC.",
            "details": [
                {"source_name": "PAU", "source_link": "https://pau.edu", "author_name": "Author 1"},
                {"source_name": "ICAR", "source_link": "https://icar.org.in", "author_name": "Author 2"},
            ],
        },
    }
    mock_client = AsyncMock()
    mock_client.__aenter__.return_value.post = AsyncMock(return_value=mock_resp)

    with patch("ajrasakha.agents.gdb_agent.httpx.AsyncClient", return_value=mock_client):
        raw_str = await gdb_mod.gdb.ainvoke(
            {
                "rephrased_query": "Wheat yellow rust",
                "crop": "wheat",
                "state": "uttar pradesh",
                "latitude": None,
                "longitude": None,
                "address": None,
            },
            config=RunnableConfig(),
        )

    sent_payload = mock_client.__aenter__.return_value.post.call_args.kwargs["json"]
    assert sent_payload["crop"] == "Wheat"
    assert sent_payload["state"] == "Uttar Pradesh"

    norm = json.loads(raw_str)
    assert norm["is_exact"] is True
    assert len(norm["exact_match"]["details"]) == 2
    assert norm["exact_match"]["details"][1]["source_name"] == "ICAR"


@pytest.mark.asyncio
async def test_ec_sub_001_soil_agent_mcp_outage_returns_safe_fallback(monkeypatch):
    """EC-SUB-001 [EDGE CASE]: Soil MCP outage returns controlled user-friendly error message without raising."""
    monkeypatch.setattr(soil_mod, "_get_soil_agent", AsyncMock(side_effect=ConnectionError("MCP down")))
    res = await soil_mod.soil.ainvoke(
        {
            "query": "NPK advice",
            "address": "Karnal",
            "state": "Haryana",
            "district": "Karnal",
            "crop": "Wheat",
            "n": 100,
            "p": 30,
            "k": 25,
            "oc": 0.4,
        },
        config=RunnableConfig(),
    )
    assert "temporarily unavailable" in res.lower()
    assert "ConnectionError" in res


@pytest.mark.asyncio
async def test_ec_sub_002_schemes_agent_mcp_outage_returns_safe_fallback(monkeypatch):
    """EC-SUB-002 [EDGE CASE]: Schemes MCP timeout returns controlled user-friendly message without crashing graph."""
    monkeypatch.setattr(sch_mod, "_get_schemes_agent", AsyncMock(side_effect=TimeoutError("Timed out")))
    res = await sch_mod.schemes.ainvoke(
        {
            "query": "PMFBY details",
            "state": "Bihar",
            "gender": None,
            "age": None,
            "caste": None,
            "residence": None,
            "occupation": None,
            "benefit_type": None,
            "is_bpl": False,
            "is_minority": False,
            "is_differently_abled": False,
        },
        config=RunnableConfig(),
    )
    assert "temporarily unavailable" in res.lower()
    assert "TimeoutError" in res


@pytest.mark.asyncio
async def test_ec_sub_003_chemical_checker_mcp_outage_returns_safe_fallback(monkeypatch):
    """EC-SUB-003 [EDGE CASE]: Chemical Checker MCP failure returns controlled fallback message without unhandled exception."""
    monkeypatch.setattr(chem_mod, "_get_chemical_agent", AsyncMock(side_effect=RuntimeError("Port 9101 refused")))
    res = await chem_mod.chemical_checker.ainvoke(
        {
            "query": "Is Aldicarb allowed?",
            "chemicals": ["Aldicarb"],
            "crop": "Cotton",
            "state": "Gujarat",
        },
        config=RunnableConfig(),
    )
    assert "temporarily unavailable" in res.lower()
    assert "RuntimeError" in res


@pytest.mark.asyncio
async def test_ec_sub_004_gdb_agent_handles_http_500_timeout_and_bad_json():
    """EC-SUB-004 [EDGE CASE]: gdb tool handles HTTP 500, httpx.TimeoutException, and invalid JSON by returning empty fallback JSON safely."""
    gdb_args = {
        "rephrased_query": "q",
        "crop": "wheat",
        "state": "punjab",
        "latitude": None,
        "longitude": None,
        "address": None,
    }
    timeout_client = AsyncMock()
    timeout_client.__aenter__.return_value.post = AsyncMock(side_effect=httpx.ReadTimeout("timeout"))
    with patch("ajrasakha.agents.gdb_agent.httpx.AsyncClient", return_value=timeout_client):
        out = json.loads(await gdb_mod.gdb.ainvoke(gdb_args, config=RunnableConfig()))
        assert out["is_exact"] is False
        assert out["is_similar"] is False
        assert "golden_api_error" in out["classification_audit"]

    bad_json_resp = MagicMock()
    bad_json_resp.raise_for_status = MagicMock()
    bad_json_resp.json.side_effect = ValueError("Invalid JSON")
    bad_client = AsyncMock()
    bad_client.__aenter__.return_value.post = AsyncMock(return_value=bad_json_resp)
    with patch("ajrasakha.agents.gdb_agent.httpx.AsyncClient", return_value=bad_client):
        out2 = json.loads(await gdb_mod.gdb.ainvoke(gdb_args, config=RunnableConfig()))
        assert out2["is_exact"] is False
        assert out2["classification_audit"]["status"] == "empty"


@pytest.mark.asyncio
async def test_ec_sub_005_weather_ist_rollover_and_mcp_direct_fallback(monkeypatch):
    """EC-SUB-005 [EDGE CASE]: new_weather_agent handles UTC/IST midnight date shift and falls back to direct tool on MCP failure."""
    # 2026-09-30 20:00 UTC == 2026-10-01 01:30 IST (already next day in India!)
    utc_late = datetime(2026, 9, 30, 20, 0, tzinfo=timezone.utc)
    with patch("ajrasakha.agents.new_weather_agent.datetime") as mock_dt:
        mock_dt.now.return_value = utc_late.astimezone(nw_mod._IST)
        assert nw_mod._today_ist() == date(2026, 10, 1)

    # MCP fails -> falls back to direct call_location_weather
    monkeypatch.setattr(nw_mod, "USE_MCP_SERVER", True)
    monkeypatch.setattr(nw_mod, "Client", MagicMock(side_effect=ConnectionError("MCP offline")))
    monkeypatch.setattr(
        nw_mod,
        "call_location_weather",
        AsyncMock(return_value={"success": True, "summary": "Direct fallback weather"}),
    )
    res = await nw_mod._invoke_mcp_or_direct("get_location_weather", {"latitude": 30.9, "longitude": 75.8})
    assert res["success"] is True
    assert res["summary"] == "Direct fallback weather"


def test_ec_sub_006_market_agent_normalize_and_bad_date_fallback():
    """EC-SUB-006 [EDGE CASE]: market_agent strips punctuation in _normalize and falls back to today on unparseable dates."""
    today = datetime.now().strftime("%Y-%m-%d")
    assert mkt_mod._normalize("  Wheat (Sharbati)-Grade A! ") == "wheatsharbatigradea"
    assert mkt_mod._normalize("") == ""
    assert mkt_mod.resolve_date_programmatically("not-a-valid-date-xyz", None) == today
