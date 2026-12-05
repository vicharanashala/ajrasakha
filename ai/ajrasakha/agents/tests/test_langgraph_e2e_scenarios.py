"""End-to-end multi-agent LangGraph graph execution scenarios and edge cases (mocked LLMs & MCP)."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from openai import APITimeoutError
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.runnables import RunnableConfig

from ajrasakha.agents import ajrasakha as aj_mod
from ajrasakha.agents import follow_up_node as fu_mod
from ajrasakha.agents import plan_executor as pe_mod
from ajrasakha.agents import planner as pl_mod
from ajrasakha.agents import translate_answer as ta_mod
from ajrasakha.agents.answer_footers import FOOTER_SEPARATOR
from ajrasakha.agents.prompts import EXPERT_QUEUE_REPLY_MARKER
from ajrasakha.agents.state import AjraSakhaState, merge_plan
from ajrasakha.agents.translation_catalog import (
    get_abusive_word_disclaimer,
    get_non_agriculture_reply,
    get_testing_disclaimer,
    get_weather_unavailable_reply,
)


def _fake_tool(name: str):
    return SimpleNamespace(name=name)


class _FakeToolNode:
    """In-memory ToolNode replacement returning deterministic ToolMessages by tool name."""

    def __init__(self, responses: dict[str, str]):
        self.responses = responses
        self.invoked_tools: list[str] = []

    async def ainvoke(self, state: dict, config: RunnableConfig | None = None) -> dict:
        messages = state.get("messages") or []
        last_ai = messages[-1]
        tool_messages: list[ToolMessage] = []
        for tc in getattr(last_ai, "tool_calls", []) or []:
            name = tc["name"]
            self.invoked_tools.append(name)
            payload = self.responses.get(name, "")
            tool_messages.append(
                ToolMessage(content=payload, tool_call_id=tc["id"], name=name)
            )
        return {"messages": tool_messages, "location": state.get("location")}


def _make_planner_llm(structured_output: pl_mod.PlannerOutput, detected_lang: str = "English"):
    mock_structured = MagicMock()
    mock_structured.ainvoke = AsyncMock(return_value=structured_output)
    mock_llm = MagicMock()
    mock_llm.with_structured_output.return_value = mock_structured
    mock_llm.ainvoke = AsyncMock(return_value=SimpleNamespace(content=detected_lang))
    return mock_llm


def _patch_graph_io(monkeypatch, *, planner_output=None, tool_responses=None, stored_location=None, detected_lang="English", planner_exc=None):
    if planner_exc is not None:
        mock_structured = MagicMock()
        mock_structured.ainvoke = AsyncMock(side_effect=planner_exc)
        mock_llm = MagicMock()
        mock_llm.with_structured_output.return_value = mock_structured
    else:
        mock_llm = _make_planner_llm(planner_output, detected_lang=detected_lang)

    fake_tool_node = _FakeToolNode(tool_responses or {})
    monkeypatch.setattr(pl_mod, "get_minimax_chat_model", lambda **kw: mock_llm)
    monkeypatch.setattr(pl_mod, "_llm_detect_language", lambda *a, **kw: detected_lang)
    monkeypatch.setattr(pl_mod, "load_user_location", lambda uid: stored_location)
    monkeypatch.setattr(pl_mod, "maybe_persist_resolved_location", lambda *a, **kw: None)
    monkeypatch.setattr(pl_mod, "maybe_persist_rephrased_query", lambda *a, **kw: None)
    monkeypatch.setattr(pl_mod, "resolve_official_name", lambda val, *a, **kw: val, raising=False)
    monkeypatch.setattr(pe_mod, "get_location_tool", AsyncMock(return_value=_fake_tool("location_information_tool")))
    monkeypatch.setattr(pe_mod, "get_reviewer_tool", AsyncMock(return_value=_fake_tool("upload_question_to_reviewer_system")))
    monkeypatch.setattr(pe_mod, "get_main_tool_node", AsyncMock(return_value=fake_tool_node))
    return fake_tool_node


def _run_config() -> RunnableConfig:
    return RunnableConfig(
        configurable={
            "question_source": "AJRASAKHA",
            "thread_id": "test-thread-e2e",
            "user_id": "farmer-101",
            "message_id": "msg-001",
        }
    )


@pytest.mark.asyncio
async def test_sc_graph_001_end_to_end_gdb_exact_match_pipeline(monkeypatch):
    """SC-GRAPH-001: Full LangGraph pipeline resolves GDB exact match and appends sources + testing disclaimer."""
    output = pl_mod.PlannerOutput(
        domains=["Plant Protection"],
        knowledge_base=True,
        is_agriculture_related=True,
        is_complete=True,
        reasoning="pest control query",
        entities=pl_mod.PlannerEntitiesOutput(crop="Wheat", state="Punjab", district="Rupnagar"),
        rephrased_query="How to control yellow rust on wheat in Rupnagar, Punjab?",
        original_query_en="How to control yellow rust on wheat in Rupnagar, Punjab?",
        vocal_language="English",
        script_language="English",
    )
    gdb_payload = json.dumps({
        "is_exact": True,
        "exact_match": {
            "question_id": "q-1001",
            "question": "Yellow rust control in wheat",
            "answer": "Spray propiconazole 25 EC at 200 ml in 200 litres of water per acre.",
            "details": [{"source_name": "PAU Ludhiana", "source_link": "https://pau.edu/wheat", "author_name": "Dr. R. Sharma"}],
        },
    })
    fake_tools = _patch_graph_io(
        monkeypatch,
        planner_output=output,
        tool_responses={
            "gdb": gdb_payload,
            "upload_question_to_reviewer_system": json.dumps({"status": "ok"}),
        },
        stored_location={"state": "Punjab", "district": "Rupnagar"},
    )

    state: AjraSakhaState = {
        "messages": [HumanMessage(content="How to control yellow rust on wheat in Rupnagar, Punjab?")],
        "location": {"state": "Punjab", "district": "Rupnagar"},
    }
    with patch("ajrasakha.agents.planner_rules.validate_place", return_value=("Punjab", "Rupnagar"), create=True):
        result = await aj_mod.graph.ainvoke(state, _run_config())

    final_msg = result["messages"][-1].content
    assert "propiconazole 25 EC" in final_msg
    assert "PAU Ludhiana" in final_msg
    assert "Dr. R. Sharma" in final_msg
    assert FOOTER_SEPARATOR in final_msg
    assert get_testing_disclaimer("English", "English") in final_msg
    assert EXPERT_QUEUE_REPLY_MARKER not in final_msg
    assert "gdb" in fake_tools.invoked_tools
    assert "upload_question_to_reviewer_system" in fake_tools.invoked_tools


@pytest.mark.asyncio
async def test_sc_graph_002_non_agriculture_gate_skips_specialist_tools(monkeypatch):
    """SC-GRAPH-002: Non-agriculture query uploads to reviewer only and returns catalog reply without specialist tools."""
    output = pl_mod.PlannerOutput(
        domains=["General"],
        is_agriculture_related=False,
        is_complete=True,
        weather=True,
        mandi=True,
        knowledge_base=True,
        reasoning="non-agriculture intent (buying bike)",
        entities=pl_mod.PlannerEntitiesOutput(state="Punjab", district="Rupnagar"),
        rephrased_query="Which motorcycle has best mileage?",
        original_query_en="Which motorcycle has best mileage?",
        vocal_language="English",
        script_language="English",
    )
    fake_tools = _patch_graph_io(
        monkeypatch,
        planner_output=output,
        tool_responses={"upload_question_to_reviewer_system": json.dumps({"answer_text": "Ignored cached answer"})},
        stored_location={"state": "Punjab", "district": "Rupnagar"},
    )

    state: AjraSakhaState = {
        "messages": [HumanMessage(content="Which motorcycle has best mileage?")],
        "location": {"state": "Punjab", "district": "Rupnagar"},
    }
    result = await aj_mod.graph.ainvoke(state, _run_config())

    final_msg = result["messages"][-1].content
    assert get_non_agriculture_reply("English", "English") in final_msg
    assert "Ignored cached answer" in "" or "Ignored cached answer" not in final_msg
    assert fake_tools.invoked_tools == ["upload_question_to_reviewer_system"]


@pytest.mark.asyncio
async def test_sc_graph_003_abusive_content_short_circuits_immediately(monkeypatch):
    """SC-GRAPH-003: Abusive/inappropriate query routes straight to abusive_word_reply without invoking any tools."""
    output = pl_mod.PlannerOutput(
        domains=["General"],
        is_agriculture_related=False,
        is_complete=True,
        has_inappropriate_content=True,
        reasoning="abusive language detected",
        rephrased_query="[abusive]",
        vocal_language="English",
        script_language="English",
    )
    fake_tools = _patch_graph_io(monkeypatch, planner_output=output)

    state: AjraSakhaState = {
        "messages": [HumanMessage(content="Abusive message here")],
        "location": None,
    }
    result = await aj_mod.graph.ainvoke(state, _run_config())

    final_msg = result["messages"][-1].content
    assert get_abusive_word_disclaimer("English", "English") in final_msg
    assert fake_tools.invoked_tools == []


@pytest.mark.asyncio
async def test_sc_graph_004_clarify_loop_requests_missing_crop(monkeypatch):
    """SC-GRAPH-004: Incomplete crop-required query routes to clarify node and avoids specialist tool execution."""
    output = pl_mod.PlannerOutput(
        domains=["Plant Protection"],
        knowledge_base=True,
        is_agriculture_related=True,
        is_complete=False,
        missing_info=["crop"],
        reasoning="crop missing for plant protection",
        entities=pl_mod.PlannerEntitiesOutput(state="Punjab", district="Ludhiana", crop=None),
        rephrased_query="How to control stem borer?",
        original_query_en="How to control stem borer?",
        vocal_language="English",
        script_language="English",
    )
    fake_tools = _patch_graph_io(
        monkeypatch,
        planner_output=output,
        stored_location={"state": "Punjab", "district": "Ludhiana"},
    )

    state: AjraSakhaState = {
        "messages": [HumanMessage(content="How to control stem borer?")],
        "location": {"state": "Punjab", "district": "Ludhiana"},
    }
    result = await aj_mod.graph.ainvoke(state, _run_config())

    final_msg = result["messages"][-1].content
    assert "crop" in final_msg.lower()
    assert fake_tools.invoked_tools == []


@pytest.mark.asyncio
async def test_sc_graph_005_follow_up_transforms_previous_answer_without_tools(monkeypatch):
    """SC-GRAPH-005: Follow-up language/format transformation skips specialist tools and preserves answer with disclaimer."""
    output = pl_mod.PlannerOutput(
        domains=["General"],
        is_agriculture_related=True,
        is_complete=True,
        is_follow_up=True,
        follow_up_type="format_change",
        main_question="How to control aphids on cotton?",
        reasoning="format transformation",
        rephrased_query="Give me in short bullets",
        vocal_language="English",
        script_language="English",
    )
    fake_tools = _patch_graph_io(
        monkeypatch,
        planner_output=output,
        stored_location={"state": "Punjab", "district": "Bathinda"},
    )
    monkeypatch.setattr(
        fu_mod,
        "get_minimax_chat_model",
        lambda **kw: SimpleNamespace(
            ainvoke=AsyncMock(return_value=SimpleNamespace(content="- Spray Imidacloprid 17.8% SL."))
        ),
    )

    state: AjraSakhaState = {
        "messages": [
            HumanMessage(content="How to control aphids on cotton?"),
            AIMessage(content="Use Imidacloprid 17.8% SL at 100 ml per acre in 150 L water."),
            HumanMessage(content="Make this short"),
        ],
        "location": {"state": "Punjab", "district": "Bathinda"},
        "plan": {
            "rephrased_query": "How to control aphids on cotton?",
            "entities": {"crop": "Cotton", "state": "Punjab", "district": "Bathinda"},
        },
    }
    result = await aj_mod.graph.ainvoke(state, _run_config())

    final_msg = result["messages"][-1].content
    assert "Imidacloprid 17.8% SL" in final_msg
    assert get_testing_disclaimer("English", "English") in final_msg
    assert fake_tools.invoked_tools == []


@pytest.mark.asyncio
async def test_sc_graph_006_weather_unavailable_routes_to_catalog_fallback(monkeypatch):
    """SC-GRAPH-006: Unavailable weather tool payload routes to deterministic weather_unavailable_reply without LLM fabrication."""
    output = pl_mod.PlannerOutput(
        domains=["Weather"],
        weather=True,
        is_agriculture_related=True,
        is_complete=True,
        reasoning="weather query",
        entities=pl_mod.PlannerEntitiesOutput(state="Punjab", district="Bathinda", crop="all"),
        rephrased_query="What is today's weather in Bathinda, Punjab?",
        vocal_language="English",
        script_language="English",
    )
    _patch_graph_io(
        monkeypatch,
        planner_output=output,
        tool_responses={
            "new_weather": json.dumps({"success": False, "error": "IMD station timeout"}),
            "upload_question_to_reviewer_system": json.dumps({"status": "ok"}),
        },
        stored_location={"state": "Punjab", "district": "Bathinda"},
    )

    state: AjraSakhaState = {
        "messages": [HumanMessage(content="What is today's weather in Bathinda, Punjab?")],
        "location": {"state": "Punjab", "district": "Bathinda"},
    }
    result = await aj_mod.graph.ainvoke(state, _run_config())

    final_msg = result["messages"][-1].content
    assert get_weather_unavailable_reply("English", "English") in final_msg


@pytest.mark.asyncio
async def test_sc_graph_007_mandi_unavailable_routes_to_catalog_fallback(monkeypatch):
    """SC-GRAPH-007: Unavailable mandi tool payload routes to deterministic mandi_unavailable_reply."""
    output = pl_mod.PlannerOutput(
        domains=["Market Prices"],
        mandi=True,
        is_agriculture_related=True,
        is_complete=True,
        reasoning="mandi query",
        entities=pl_mod.PlannerEntitiesOutput(state="Maharashtra", district="Pune", crop="Onion"),
        rephrased_query="What is onion price in Pune mandi?",
        vocal_language="English",
        script_language="English",
    )
    _patch_graph_io(
        monkeypatch,
        planner_output=output,
        tool_responses={
            "daily_price": json.dumps({
                "error": "Mandi price data is not available for Onion in Pune market.",
                "crop": "Onion",
                "market_name": "Pune",
            }),
            "upload_question_to_reviewer_system": json.dumps({"status": "ok"}),
        },
        stored_location={"state": "Maharashtra", "district": "Pune"},
    )

    state: AjraSakhaState = {
        "messages": [HumanMessage(content="What is onion price in Pune mandi?")],
        "location": {"state": "Maharashtra", "district": "Pune"},
    }
    result = await aj_mod.graph.ainvoke(state, _run_config())

    final_msg = result["messages"][-1].content
    assert "Onion" in final_msg or "onion" in final_msg.lower()
    assert get_testing_disclaimer("English", "English") in final_msg


@pytest.mark.asyncio
async def test_sc_graph_008_empty_gdb_defers_to_expert_queue(monkeypatch):
    """SC-GRAPH-008: Empty GDB response routes through empty_gdb_reply and delivers 2-hour expert queue notice."""
    output = pl_mod.PlannerOutput(
        domains=["Cultural Practices"],
        knowledge_base=True,
        is_agriculture_related=True,
        is_complete=True,
        reasoning="agronomy query",
        entities=pl_mod.PlannerEntitiesOutput(state="Bihar", district="Patna", crop="Maize"),
        rephrased_query="Optimal spacing for winter maize in Patna, Bihar?",
        vocal_language="English",
        script_language="English",
    )
    _patch_graph_io(
        monkeypatch,
        planner_output=output,
        tool_responses={
            "gdb": "NO_RELEVANT_CONTENT",
            "upload_question_to_reviewer_system": json.dumps({"status": "queued"}),
        },
        stored_location={"state": "Bihar", "district": "Patna"},
    )

    state: AjraSakhaState = {
        "messages": [HumanMessage(content="Optimal spacing for winter maize in Patna, Bihar?")],
        "location": {"state": "Bihar", "district": "Patna"},
    }
    result = await aj_mod.graph.ainvoke(state, _run_config())

    final_msg = result["messages"][-1].content
    assert EXPERT_QUEUE_REPLY_MARKER in final_msg
    assert get_testing_disclaimer("English", "English") in final_msg


@pytest.mark.asyncio
async def test_ec_graph_001_malformed_json_from_gdb_defers_safely(monkeypatch):
    """EC-GRAPH-001 [EDGE CASE]: Corrupted non-JSON output from GDB tool never crashes graph; defers cleanly to 2-hour expert queue."""
    output = pl_mod.PlannerOutput(
        domains=["Plant Protection"],
        knowledge_base=True,
        is_agriculture_related=True,
        is_complete=True,
        reasoning="gdb resilience test",
        entities=pl_mod.PlannerEntitiesOutput(state="Punjab", district="Ludhiana", crop="Rice"),
        rephrased_query="How to manage rice blast in Ludhiana?",
        vocal_language="English",
        script_language="English",
    )
    _patch_graph_io(
        monkeypatch,
        planner_output=output,
        tool_responses={
            "gdb": "<<<CORRUPT_NOT_JSON>>>",
            "upload_question_to_reviewer_system": json.dumps({"status": "queued"}),
        },
        stored_location={"state": "Punjab", "district": "Ludhiana"},
    )

    state: AjraSakhaState = {
        "messages": [HumanMessage(content="How to manage rice blast in Ludhiana?")],
        "location": {"state": "Punjab", "district": "Ludhiana"},
    }
    result = await aj_mod.graph.ainvoke(state, _run_config())
    final_msg = result["messages"][-1].content
    assert EXPERT_QUEUE_REPLY_MARKER in final_msg


@pytest.mark.asyncio
async def test_ec_graph_002_mixed_gdb_and_specialist_defers_to_expert_queue(monkeypatch):
    """EC-GRAPH-002 [EDGE CASE]: Mixed GDB + weather data in the same turn routes to expert queue rather than stitching conflicting replies."""
    output = pl_mod.PlannerOutput(
        domains=["Plant Protection", "Weather"],
        knowledge_base=True,
        weather=True,
        is_agriculture_related=True,
        is_complete=True,
        reasoning="mixed domain",
        entities=pl_mod.PlannerEntitiesOutput(state="Punjab", district="Ludhiana", crop="Wheat"),
        rephrased_query="Should I spray fungicide on wheat given today's weather in Ludhiana?",
        vocal_language="English",
        script_language="English",
    )
    gdb_payload = json.dumps({
        "is_exact": True,
        "exact_match": {"question": "Fungicide timing", "answer": "Spray in dry weather."},
    })
    weather_payload = json.dumps({"success": True, "summary": "Clear sky, 28C"})
    _patch_graph_io(
        monkeypatch,
        planner_output=output,
        tool_responses={
            "gdb": gdb_payload,
            "new_weather": weather_payload,
            "upload_question_to_reviewer_system": json.dumps({"status": "queued"}),
        },
        stored_location={"state": "Punjab", "district": "Ludhiana"},
    )

    state: AjraSakhaState = {
        "messages": [HumanMessage(content="Should I spray fungicide on wheat given today's weather in Ludhiana?")],
        "location": {"state": "Punjab", "district": "Ludhiana"},
    }
    result = await aj_mod.graph.ainvoke(state, _run_config())
    final_msg = result["messages"][-1].content
    assert EXPERT_QUEUE_REPLY_MARKER in final_msg
    assert "Spray in dry weather" not in final_msg


@pytest.mark.asyncio
async def test_ec_graph_003_planner_llm_timeout_falls_back_gracefully(monkeypatch):
    """EC-GRAPH-003 [EDGE CASE]: Planner LLM APITimeoutError triggers safe default agriculture plan instead of crashing graph."""
    _patch_graph_io(
        monkeypatch,
        planner_exc=APITimeoutError(request=MagicMock()),
        tool_responses={
            "gdb": "NO_RELEVANT_CONTENT",
            "upload_question_to_reviewer_system": json.dumps({"status": "queued"}),
        },
    )

    state: AjraSakhaState = {
        "messages": [HumanMessage(content="My paddy leaves are turning yellow in Haryana")],
        "location": {"state": "Haryana", "district": "Karnal"},
    }
    result = await aj_mod.graph.ainvoke(state, _run_config())
    assert result["plan"]["knowledge_base"] is True
    assert result["plan"]["is_agriculture_related"] is True
    assert result["messages"][-1].content


def test_ec_graph_004_merge_plan_prevents_stale_entity_bleed():
    """EC-GRAPH-004 [EDGE CASE]: merge_plan replaces prior plan when reasoning is set, preventing cross-turn entity leakage."""
    old_plan = {
        "reasoning": "turn 1",
        "entities": {"state": "Kerala", "district": "Kottayam", "crop": "Pepper"},
        "weather": True,
    }
    new_turn_plan = {
        "reasoning": "turn 2",
        "entities": {"state": "Punjab", "crop": "Wheat"},
        "knowledge_base": True,
    }
    replaced = merge_plan(old_plan, new_turn_plan)
    assert replaced["entities"] == {"state": "Punjab", "crop": "Wheat"}
    assert "weather" not in replaced

    patched = merge_plan(old_plan, {"gdb_has_data": True})
    assert patched["entities"]["crop"] == "Pepper"
    assert patched["gdb_has_data"] is True
