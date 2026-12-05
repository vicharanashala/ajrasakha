"""Scenario and edge-case tests for plan_executor, assemble_answer_body, translate_answer, tools_node, and answer_shortener."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from openai import APITimeoutError
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.runnables import RunnableConfig

from ajrasakha.agents import ajrasakha as aj_mod
from ajrasakha.agents import assemble_answer_body as aab_mod
from ajrasakha.agents import plan_executor as pe_mod
from ajrasakha.agents import translate_answer as ta_mod
from ajrasakha.agents.answer_footers import FOOTER_SEPARATOR
from ajrasakha.agents.state import TRANSLATE_PATH_EMPTY_GDB
from ajrasakha.tools.answer_shortener.extraction import split_source_into_segments
from ajrasakha.tools.answer_shortener.service import (
    AnswerBodyMissingError,
    AnswerShorteningService,
    TargetRequiresExpansionError,
)


def test_sc_exec_001_actual_tools_used_filters_empty_and_unavailable():
    """SC-EXEC-001: compute_actual_tools_used counts only tools returning valid data and excludes NO_RELEVANT_CONTENT or unavailable weather."""
    messages = [
        HumanMessage(content="Old turn"),
        ToolMessage(content=json.dumps({"is_exact": True}), tool_call_id="old1", name="gdb"),
        HumanMessage(content="Current query"),
        ToolMessage(content="NO_RELEVANT_CONTENT", tool_call_id="c1", name="gdb"),
        ToolMessage(content=json.dumps({"success": False}), tool_call_id="c2", name="new_weather"),
        ToolMessage(content=json.dumps({"action": "get_today_price", "price_records": [{"modal_price": 2100}]}), tool_call_id="c3", name="daily_price"),
    ]
    tools = pe_mod.compute_actual_tools_used(messages)
    assert tools == ["mandi"]


@pytest.mark.asyncio
async def test_sc_exec_002_reviewer_direct_answer_respects_language_match(monkeypatch):
    """SC-EXEC-002: execute_plan_node skips synthesis for reviewer_direct_answer only when answer matches farmer language."""
    class _TwoStepToolNode:
        async def ainvoke(self, state, config=None):
            last_ai = state["messages"][-1]
            msgs = []
            for tc in last_ai.tool_calls:
                if tc["name"] == "upload_question_to_reviewer_system":
                    msgs.append(ToolMessage(
                        content=json.dumps({"answer_text": "Apply 20 kg Zinc Sulphate per hectare before sowing."}),
                        tool_call_id=tc["id"],
                        name=tc["name"],
                    ))
                else:
                    msgs.append(ToolMessage(content="NO_RELEVANT_CONTENT", tool_call_id=tc["id"], name=tc["name"]))
            return {"messages": msgs, "location": state.get("location")}

    monkeypatch.setattr(pe_mod, "get_location_tool", AsyncMock(return_value=SimpleNamespace(name="location_information_tool")))
    monkeypatch.setattr(pe_mod, "get_reviewer_tool", AsyncMock(return_value=SimpleNamespace(name="upload_question_to_reviewer_system")))
    monkeypatch.setattr(pe_mod, "get_main_tool_node", AsyncMock(return_value=_TwoStepToolNode()))

    plan = {
        "is_complete": True,
        "is_agriculture_related": True,
        "knowledge_base": True,
        "entities": {"crop": "Wheat", "state": "Punjab", "district": "Ludhiana"},
        "rephrased_query": "Zinc deficiency in wheat?",
    }
    cfg = RunnableConfig(configurable={"question_source": "AJRASAKHA", "user_id": "u1", "thread_id": "t1", "message_id": "m1"})

    # English query + English reviewer answer -> direct answer fast path
    res_en = await pe_mod.execute_plan_node({"messages": [HumanMessage(content="How to fix zinc deficiency in wheat?")], "plan": plan, "location": {"state": "Punjab"}}, cfg)
    assert res_en["plan"]["skip_synthesize"] is True
    assert "Zinc Sulphate" in res_en["messages"][-1].content

    # Hindi Devanagari query + English reviewer answer -> language mismatch, does NOT short-circuit
    res_hi = await pe_mod.execute_plan_node({"messages": [HumanMessage(content="गेहूं में जिंक की कमी कैसे ठीक करें?")], "plan": plan, "location": {"state": "Punjab"}}, cfg)
    assert not (res_hi.get("plan") or {}).get("skip_synthesize")


@pytest.mark.asyncio
async def test_sc_exec_003_greeting_synthesis_and_failure_fallback(monkeypatch):
    """SC-EXEC-003: assemble_answer_body synthesizes greeting and falls back to empty_gdb_reply if greeting LLM fails."""
    good_llm = SimpleNamespace(ainvoke=AsyncMock(return_value=SimpleNamespace(content="Namaste! How can I help with your farming today?")))
    monkeypatch.setattr(aab_mod, "get_minimax_chat_model", lambda **kw: good_llm)

    state = {
        "messages": [HumanMessage(content="Namaste")],
        "plan": {"is_greeting": True, "vocal_language": "English", "script_language": "English"},
        "location": None,
    }
    res = await aab_mod.assemble_answer_body_node(state, RunnableConfig())
    assert "Namaste!" in res["messages"][0].content

    bad_llm = SimpleNamespace(ainvoke=AsyncMock(side_effect=RuntimeError("LLM down")))
    monkeypatch.setattr(aab_mod, "get_minimax_chat_model", lambda **kw: bad_llm)
    res_fb = await aab_mod.assemble_answer_body_node(state, RunnableConfig())
    assert res_fb["plan"]["translate_path"] == TRANSLATE_PATH_EMPTY_GDB


@pytest.mark.asyncio
async def test_sc_exec_004_crop_advisory_without_gdb_defers_to_expert_queue():
    """SC-EXEC-004: Crop disease/pest advisory with no GDB hit defers to 2-hour expert queue even if weather tool returned data."""
    weather_payload = json.dumps({"success": True, "data_type": "current_aws", "result": {"success": True, "station": {"name": "Ludhiana", "temperature_c": "30", "weather_message": "Clear"}}})
    state = {
        "messages": [
            HumanMessage(content="How to spray fungicide for leaf rust in wheat after rain?"),
            AIMessage(content="", tool_calls=[{"id": "w1", "name": "new_weather", "args": {}}]),
            ToolMessage(content=weather_payload, tool_call_id="w1", name="new_weather"),
        ],
        "plan": {
            "domain": "Plant Protection",
            "domains": ["Plant Protection"],
            "weather": True,
            "rephrased_query": "How to spray fungicide for leaf rust in wheat after rain?",
            "entities": {"crop": "Wheat", "state": "Punjab"},
        },
        "location": {"state": "Punjab"},
    }
    res = await aab_mod.assemble_answer_body_node(state, RunnableConfig())
    assert res["plan"]["translate_path"] == TRANSLATE_PATH_EMPTY_GDB


@pytest.mark.asyncio
async def test_ec_exec_001_legacy_tools_node_synthesizes_error_tool_messages(monkeypatch):
    """EC-EXEC-001 [EDGE CASE]: tools_node catches ToolNode exceptions and emits matching ToolMessage per tool_call_id."""
    broken_tool_node = SimpleNamespace(ainvoke=AsyncMock(side_effect=RuntimeError("MCP socket closed")))
    monkeypatch.setattr(aj_mod, "get_main_tool_node", AsyncMock(return_value=broken_tool_node))

    ai_msg = AIMessage(
        content="",
        tool_calls=[
            {"id": "tc_1", "name": "gdb", "args": {}},
            {"id": "tc_2", "name": "new_weather", "args": {}},
        ],
    )
    res = await aj_mod.tools_node({"messages": [HumanMessage(content="Q"), ai_msg], "location": {"state": "Punjab"}}, RunnableConfig())
    assert len(res["messages"]) == 2
    assert [m.tool_call_id for m in res["messages"]] == ["tc_1", "tc_2"]
    assert "RuntimeError" in res["messages"][0].content


def test_ec_exec_002_route_after_execute_ignores_previous_turn_unavailable_weather():
    """EC-EXEC-002 [EDGE CASE]: route_after_execute scopes unavailable-weather checks to the current turn only."""
    state = {
        "messages": [
            HumanMessage(content="Weather in Bathinda?"),
            ToolMessage(content=json.dumps({"success": False}), tool_call_id="old_w", name="new_weather"),
            AIMessage(content="Weather unavailable."),
            HumanMessage(content="How to control wheat aphids?"),
            ToolMessage(
                content=json.dumps({"is_exact": True, "exact_match": {"question": "Aphids", "answer": "Spray Imidacloprid."}}),
                tool_call_id="new_g",
                name="gdb",
            ),
        ],
        "plan": {"weather": True, "knowledge_base": True},
    }
    assert pe_mod.route_after_execute(state) == "assemble_answer_body"


@pytest.mark.asyncio
async def test_ec_exec_003_translate_answer_timeout_falls_back_to_english_body(monkeypatch):
    """EC-EXEC-003 [EDGE CASE]: translate_answer_node falls back to untranslated body + footers on OpenAI/MiniMax APITimeoutError."""
    monkeypatch.setattr(ta_mod, "_translate_body", AsyncMock(side_effect=APITimeoutError(request=MagicMock())))

    body = "Spray Propiconazole 25 EC at 200 ml/acre."
    state = {
        "messages": [HumanMessage(content="गेहूं में रतुआ रोग?"), AIMessage(content=body)],
        "plan": {"vocal_language": "Hindi", "script_language": "Devanagari", "translate_path": None},
    }
    res = await ta_mod.translate_answer_node(state, RunnableConfig())
    final = res["messages"][0].content
    assert body in final
    assert FOOTER_SEPARATOR in final


def test_ec_exec_004_daily_price_declined_prevents_expert_queue():
    """EC-EXEC-004 [EDGE CASE]: daily_price unsupported/clarify responses are detected by _daily_price_declined so they bypass 2-hour queue."""
    msgs = [
        HumanMessage(content="Predict wheat price tomorrow"),
        ToolMessage(
            content=json.dumps({"status": "unsupported", "message": "I cannot predict future prices."}),
            tool_call_id="dp1",
            name="daily_price",
        ),
    ]
    assert aab_mod._daily_price_declined(msgs) is True


def test_sc_short_001_answer_shortener_segment_splitting_preserves_sentences():
    """SC-SHORT-001: answer_shortener split_source_into_segments breaks multi-sentence advisories into indexed ExtractionSegments."""
    text = "Yellow rust affects wheat leaves in cool humid weather. Spray Propiconazole 25 EC at 200 ml/acre. Repeat after 15 days if needed."
    segments = split_source_into_segments(text)
    assert len(segments) >= 3
    assert all(seg.text.strip() for seg in segments)
    assert segments[0].segment_id == "s0001"


@pytest.mark.asyncio
async def test_ec_short_001_answer_shortener_rejects_footer_only_and_expansion():
    """EC-SHORT-001 [EDGE CASE]: AnswerShorteningService raises AnswerBodyMissingError on footer-only input and TargetRequiresExpansionError when target exceeds source."""
    fake_gateway = SimpleNamespace(generate=AsyncMock(return_value="1"))
    service = AnswerShorteningService(fake_gateway, model="claude-test")
    with pytest.raises(AnswerBodyMissingError):
        await service.shorten(
            original_query="How to manage aphids?",
            answer="👤 Answered by: Dr. Sharma\n📚 Sources: PAU",
            expected_character_count=100,
        )
    with pytest.raises(TargetRequiresExpansionError):
        await service.shorten(
            original_query="How to manage aphids?",
            answer="Spray neem oil.",
            expected_character_count=500,
        )
