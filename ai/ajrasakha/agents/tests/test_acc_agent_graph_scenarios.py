"""Scenario and edge-case tests for ACC voice telephony multi-agent subgraph & LGD normalization."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from ajrasakha.agents.acc_agent import graph as acc_graph_mod
from ajrasakha.agents.acc_agent import lgd_location as acc_lgd_mod
from ajrasakha.agents.acc_agent import nodes as acc_nodes


@pytest.mark.asyncio
async def test_sc_acc_001_farmer_details_stops_after_extract(monkeypatch):
    """SC-ACC-001: ACC graph with extraction_type='farmer_details' stops at END after extract without running tools."""
    fake_llm = SimpleNamespace(
        ainvoke=AsyncMock(
            return_value=SimpleNamespace(
                content=json.dumps({
                    "name": "Sukhdev Singh",
                    "state": "Punjab",
                    "district": "Ludhiana",
                    "primary_crop": "Wheat",
                })
            )
        )
    )
    monkeypatch.setattr(acc_nodes, "get_minimax_chat_model", lambda **kw: fake_llm)
    monkeypatch.setattr(acc_nodes, "normalize_location_from_lgd", AsyncMock(return_value=("Punjab", "Ludhiana")))
    monkeypatch.setattr(acc_nodes, "forward_geocode", AsyncMock(return_value={"latitude": 30.9, "longitude": 75.8}))
    planner_spy = AsyncMock()
    monkeypatch.setattr(acc_nodes, "planner_node", planner_spy)

    fresh = acc_graph_mod._create_fresh_graph()
    assert acc_graph_mod.route_after_extraction({"extraction_type": "farmer_details"}) == "end"

    out = await fresh.ainvoke({
        "transcript": "My name is Sukhdev Singh from Ludhiana, Punjab. I grow wheat.",
        "extraction_type": "farmer_details",
    })
    assert out["extracted_name"] == "Sukhdev Singh"
    assert out["extracted_state"] == "Punjab"
    assert "selected_tools" not in out
    planner_spy.assert_not_awaited()


@pytest.mark.asyncio
async def test_sc_acc_002_query_details_routes_to_planner(monkeypatch):
    """SC-ACC-002: ACC graph routes query_details/all extractions to planner after extract."""
    assert acc_graph_mod.route_after_extraction({"extraction_type": "query_details"}) == "planner"
    assert acc_graph_mod.route_after_extraction({"extraction_type": "all"}) == "planner"

    fake_planner_llm = SimpleNamespace(
        ainvoke=AsyncMock(
            return_value=SimpleNamespace(content=json.dumps({"tools": ["gdb", "weather"]}))
        )
    )
    monkeypatch.setattr(acc_nodes, "get_minimax_chat_model", lambda **kw: fake_planner_llm)
    plan_res = await acc_nodes.planner_node({
        "extracted_queries": [
            {"query": "Whitefly in cotton", "crop": "Cotton", "standardized_domains": ["Insect - Pest Management"]},
            {"query": "Rain today?", "crop": None, "standardized_domains": ["Climate, Weather & Stress Management"]},
        ]
    })
    assert plan_res["selected_tools"] == ["gdb", "weather"]


@pytest.mark.asyncio
async def test_sc_acc_003_extract_node_prioritizes_stored_location(monkeypatch):
    """SC-ACC-003: extract_node preserves stored profile state/district when transcript omits explicit location."""
    fake_llm = SimpleNamespace(
        ainvoke=AsyncMock(
            return_value=SimpleNamespace(
                content=json.dumps({
                    "queries": [{"query": "Bollworm management", "crop": "Cotton", "standardized_domains": ["Insect - Pest Management"]}],
                    "state": None,
                    "district": None,
                })
            )
        )
    )
    monkeypatch.setattr(acc_nodes, "get_minimax_chat_model", lambda **kw: fake_llm)
    monkeypatch.setattr(acc_nodes, "normalize_location_from_lgd", AsyncMock(return_value=("Maharashtra", "Yavatmal")))
    monkeypatch.setattr(acc_nodes, "forward_geocode", AsyncMock(return_value={"latitude": 20.38, "longitude": 78.12}))

    out = await acc_nodes.extract_node({
        "transcript": "Caller asks about bollworm in cotton.",
        "extraction_type": "query_details",
        "location": {"state": "Maharashtra", "district": "Yavatmal"},
    })
    assert out["extracted_state"] == "Maharashtra"
    assert out["extracted_district"] == "Yavatmal"
    assert out["extracted_queries"][0]["crop"] == "Cotton"


@pytest.mark.asyncio
async def test_sc_acc_004_planner_node_invalid_json_falls_back_to_gdb(monkeypatch):
    """SC-ACC-004: ACC planner_node falls back safely to ['gdb'] when MiniMax returns invalid JSON."""
    fake_llm = SimpleNamespace(
        ainvoke=AsyncMock(return_value=SimpleNamespace(content="NOT VALID JSON"))
    )
    monkeypatch.setattr(acc_nodes, "get_minimax_chat_model", lambda **kw: fake_llm)
    res = await acc_nodes.planner_node({
        "extracted_queries": [{"query": "How to sow mustard?", "crop": "Mustard", "standardized_domains": ["Cultural Practices"]}]
    })
    assert res["selected_tools"] == ["gdb"]


@pytest.mark.asyncio
async def test_ec_acc_001_tool_execution_isolates_single_tool_failure(monkeypatch):
    """EC-ACC-001 [EDGE CASE]: Failure in one ACC tool (e.g. weather timeout) does not abort sibling tools in the same run."""
    gdb_mock = AsyncMock(return_value=json.dumps({"is_exact": True, "exact_match": {"answer": "Use neem oil."}}))
    weather_mock = AsyncMock(side_effect=RuntimeError("Weather service timeout"))

    monkeypatch.setattr(acc_nodes, "gdb", SimpleNamespace(ainvoke=gdb_mock))
    monkeypatch.setattr(acc_nodes, "weather", SimpleNamespace(ainvoke=weather_mock))

    state = {
        "selected_tools": ["gdb", "weather"],
        "extracted_state": "Punjab",
        "extracted_district": "Ludhiana",
        "extracted_queries": [
            {"query": "Aphids on mustard", "crop": "Mustard", "standardized_domains": ["Insect - Pest Management"]},
            {"query": "Rain forecast", "crop": None, "standardized_domains": ["Climate, Weather & Stress Management"]},
        ],
    }
    res = await acc_nodes.tool_execution_node(state)
    q0_resp = res["query_tool_responses"][0]["tool_responses"]
    q1_resp = res["query_tool_responses"][1]["tool_responses"]
    assert "Use neem oil." in q0_resp["gdb"]
    assert "Error:" in q1_resp["weather"]


@pytest.mark.asyncio
async def test_ec_acc_002_extract_node_empty_transcript_and_fenced_json(monkeypatch):
    """EC-ACC-002 [EDGE CASE]: extract_node returns {} on empty transcript and strips markdown code fences from JSON."""
    assert await acc_nodes.extract_node({"transcript": ""}) == {}

    fenced = '```json\n{"queries": [{"query": "Leaf spot in groundnut", "crop": "Groundnut", "standardized_domains": ["Plant Pathology"]}], "state": "Gujarat", "district": "Rajkot"}\n```'
    fake_llm = SimpleNamespace(ainvoke=AsyncMock(return_value=SimpleNamespace(content=fenced)))
    monkeypatch.setattr(acc_nodes, "get_minimax_chat_model", lambda **kw: fake_llm)
    monkeypatch.setattr(acc_nodes, "normalize_location_from_lgd", AsyncMock(return_value=("Gujarat", "Rajkot")))
    monkeypatch.setattr(acc_nodes, "forward_geocode", AsyncMock(return_value={"latitude": 22.3, "longitude": 70.8}))

    out = await acc_nodes.extract_node({"transcript": "Groundnut leaf spot in Rajkot", "extraction_type": "query_details"})
    assert out["extracted_state"] == "Gujarat"
    assert out["extracted_queries"][0]["crop"] == "Groundnut"


@pytest.mark.asyncio
async def test_ec_acc_003_lgd_aliases_fuzzy_and_api_unavailable_fail_open(monkeypatch):
    """EC-ACC-003 [EDGE CASE]: ACC LGD normalizer resolves renamed cities, fuzzy typos, and fails open if LGD API is down."""
    official_states = ["Punjab", "Uttar Pradesh", "Karnataka"]
    official_districts = ["Rupnagar", "Ludhiana", "Prayagraj", "Bengaluru Urban"]

    assert acc_lgd_mod.resolve_official_name("Ropar", official_districts, entity_type="district", aliases=acc_lgd_mod._DISTRICT_ALIASES) == "Rupnagar"
    assert acc_lgd_mod.resolve_official_name("Allahabad", official_districts, entity_type="district", aliases=acc_lgd_mod._DISTRICT_ALIASES) == "Prayagraj"
    assert acc_lgd_mod.resolve_official_name("Ludhiyana", official_districts, entity_type="district", aliases=acc_lgd_mod._DISTRICT_ALIASES) == "Ludhiana"
    assert acc_lgd_mod.resolve_official_name("all", official_states, entity_type="state") is None

    # Fail open when LGD fetch fails
    monkeypatch.setattr(acc_lgd_mod._lgd_normalizer, "_fetch_records", AsyncMock(side_effect=RuntimeError("data.gov.in 503")))
    acc_lgd_mod._lgd_normalizer._cache.clear()
    st, dist = await acc_lgd_mod.normalize_location_from_lgd("Punjab", "CustomTown")
    assert st == "Punjab"
    assert dist == "CustomTown"
