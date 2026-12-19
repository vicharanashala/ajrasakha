"""Unit tests for planner routing and plan execution (no live LLM)."""

import json

import pytest

from ajrasakha.agents.plan_executor import (
    build_reviewer_upload_calls,
    reviewer_direct_answer,
)
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from ajrasakha.agents.ajrasakha import (
    graph,
)
from ajrasakha.agents.synthesizer import _format_tool_results_for_synthesizer
from ajrasakha.agents.plan_executor import execute_plan_node
from ajrasakha.agents.planner import (
    clarify_node,
    is_greeting_message,
    planner_output_to_plan,
    route_after_planner,
    PlannerOutput,
    PlannerEntitiesOutput,
)
from ajrasakha.agents.state import AjraSakhaState
from langchain_core.runnables import RunnableConfig


@pytest.mark.asyncio
async def test_reviewer_upload_uses_rephrased_query_not_raw_user_text():
    rephrased = "How to control yellow rust on wheat in Punjab?"
    plan = {
        "weather": False,
        "mandi": False,
        "soil": False,
        "schemes": False,
        "chemical_checker": False,
        "knowledge_base": True,
        "is_complete": True,
        "rephrased_query": rephrased,
        "entities": {"crop": "wheat", "state": "Punjab", "district": "Ropar"},
    }
    raw_user = "ਪੰਜਾਬ ਵਿੱਚ ਕਣਕ ਤੇ ਪੀਲਾ ਜੰਗ ਨਿਵਾਰਣ?"
    calls = build_reviewer_upload_calls(
        plan,
        raw_user,
        {"state": "Punjab", "city": "Ropar"},
        location_tool_name="location_information_tool",
        reviewer_tool_name="upload_question_to_reviewer_system",
    )
    reviewer = next(c for c in calls if c["name"] == "upload_question_to_reviewer_system")
    assert reviewer["args"]["question"] == rephrased
    assert reviewer["args"]["question"] != raw_user


def test_multiple_crops_label_goes_to_reviewer_only():
    from ajrasakha.agents.plan_executor import _resolve_reviewer_location

    plan = {
        "knowledge_base": True,
        "is_complete": True,
        "is_multiple_crops": True,
        "domains": ["Nutrient Management"],
        "rephrased_query": "What is the fertilizer dose for wheat and mustard in Punjab?",
        "entities": {"crop": "all", "state": "Punjab", "district": "all"},
    }
    calls = build_reviewer_upload_calls(
        plan,
        plan["rephrased_query"],
        None,
        location_tool_name="location_information_tool",
        reviewer_tool_name="upload_question_to_reviewer_system",
        question_source="AJRASAKHA",
    )
    reviewer = next(c for c in calls if c["name"] == "upload_question_to_reviewer_system")
    assert reviewer["args"]["crop"] == "Multiple Crops"
    assert reviewer["args"]["details"]["crop"] == "Multiple Crops"

    specialist = _resolve_reviewer_location(plan, {}, stage="specialist_tool_batch")
    assert specialist.crop != "Multiple Crops"


@pytest.mark.asyncio
async def test_reviewer_upload_falls_back_to_user_query_without_rephrased():
    user_text = "Weather in Ropar and yellow rust on wheat"
    plan = {
        "weather": True,
        "mandi": False,
        "soil": False,
        "schemes": False,
        "chemical_checker": False,
        "knowledge_base": False,
        "is_complete": True,
        "entities": {"crop": "wheat", "state": "Punjab", "district": "Ropar"},
    }
    calls = build_reviewer_upload_calls(
        plan,
        user_text,
        {"state": "Punjab", "city": "Ropar"},
        location_tool_name="location_information_tool",
        reviewer_tool_name="upload_question_to_reviewer_system",
    )
    reviewer = next(c for c in calls if c["name"] == "upload_question_to_reviewer_system")
    assert reviewer["args"]["question"] == user_text


@pytest.mark.asyncio
@pytest.mark.parametrize("user_id", ["507f1f77bcf86cd799439011", "anonymous"])
async def test_reviewer_upload_only_includes_valid_ajrasakha_user_id(user_id):
    plan = {
        "weather": False,
        "mandi": False,
        "soil": False,
        "schemes": False,
        "chemical_checker": False,
        "knowledge_base": True,
        "is_complete": True,
        "entities": {"crop": "wheat", "state": "Punjab", "district": "Ropar"},
    }
    calls = build_reviewer_upload_calls(
        plan,
        "Yellow rust on wheat",
        {"state": "Punjab", "city": "Ropar"},
        location_tool_name="location_information_tool",
        reviewer_tool_name="upload_question_to_reviewer_system",
        question_source="AJRASAKHA",
        thread_id="conv-abc-123",
        user_id=user_id,
        message_id="msg-789",
    )
    reviewer = next(c for c in calls if c["name"] == "upload_question_to_reviewer_system")
    assert reviewer["args"]["thread_id"] == "conv-abc-123"
    if user_id == "anonymous":
        assert "user_id" not in reviewer["args"]
    else:
        assert reviewer["args"]["user_id"] == user_id
    assert reviewer["args"]["message_id"] == "msg-789"


@pytest.mark.asyncio
async def test_reviewer_upload_omits_identity_fields_for_non_ajrasakha():
    plan = {
        "weather": False,
        "mandi": False,
        "soil": False,
        "schemes": False,
        "chemical_checker": False,
        "knowledge_base": True,
        "is_complete": True,
        "entities": {"crop": "wheat", "state": "Punjab", "district": "Ropar"},
    }
    calls = build_reviewer_upload_calls(
        plan,
        "Yellow rust on wheat",
        {"state": "Punjab", "city": "Ropar"},
        location_tool_name="location_information_tool",
        reviewer_tool_name="upload_question_to_reviewer_system",
        question_source="WHATSAPP",
        thread_id="conv-abc-123",
        user_id="user-456",
        message_id="msg-789",
    )
    reviewer = next(c for c in calls if c["name"] == "upload_question_to_reviewer_system")
    assert reviewer["args"]["thread_id"] == "conv-abc-123"
    assert "user_id" not in reviewer["args"]
    assert "message_id" not in reviewer["args"]


@pytest.mark.asyncio
async def test_reviewer_upload_omits_thread_id_when_not_provided():
    plan = {
        "weather": False,
        "mandi": False,
        "soil": False,
        "schemes": False,
        "chemical_checker": False,
        "knowledge_base": True,
        "is_complete": True,
        "entities": {"crop": "wheat", "state": "Punjab", "district": "Ropar"},
    }
    calls = build_reviewer_upload_calls(
        plan,
        "Yellow rust on wheat",
        {"state": "Punjab", "city": "Ropar"},
        location_tool_name="location_information_tool",
        reviewer_tool_name="upload_question_to_reviewer_system",
        question_source="AJRASAKHA",
    )
    reviewer = next(c for c in calls if c["name"] == "upload_question_to_reviewer_system")
    assert "thread_id" not in reviewer["args"]


def test_planner_output_to_plan():
    out = PlannerOutput(
        weather=True,
        mandi=False,
        knowledge_base=True,
        is_complete=False,
        missing_info=["location"],
        follow_up_question="Which state are you in?",
        entities=PlannerEntitiesOutput(crop="tomato"),
    )
    plan = planner_output_to_plan(out)
    assert plan["weather"] is True
    assert plan["is_complete"] is False
    assert plan["entities"]["crop"] == "tomato"


def test_route_after_planner_incomplete():
    state: AjraSakhaState = {
        "messages": [],
        "location": None,
        "plan": {"is_complete": False, "follow_up_question": "Which crop?"},
    }
    assert route_after_planner(state) == "clarify"


def test_route_after_planner_complete():
    state: AjraSakhaState = {
        "messages": [],
        "location": None,
        "plan": {"is_complete": True},
    }
    assert route_after_planner(state) == "execute_plan"


def test_is_greeting_message():
    assert is_greeting_message("Namaste") is True
    assert is_greeting_message("What is the weather in Punjab?") is False


def test_merge_plan_replaces_stale_entities_on_new_planner_turn():
    from ajrasakha.agents.state import merge_plan

    old = {
        "reasoning": "old_turn",
        "entities": {"state": "Jammu and Kashmir", "crop": "wheat"},
        "is_complete": True,
    }
    new = {
        "reasoning": "greeting",
        "entities": {"crop": "all"},
        "is_greeting": True,
        "is_complete": True,
    }
    merged = merge_plan(old, new)
    assert merged["entities"] == {"crop": "all"}
    assert merged["entities"].get("state") is None


def test_reviewer_direct_answer():
    from langchain_core.messages import ToolMessage
    import json

    payload = json.dumps({"answer_text": "Expert answer about wheat rust control steps."})
    msg = ToolMessage(content=payload, tool_call_id="x", name="upload_question_to_reviewer_system")
    assert reviewer_direct_answer([msg]) is not None


def test_clarify_node_emits_follow_up():
    state: AjraSakhaState = {
        "messages": [HumanMessage(content="Leaves turning yellow")],
        "location": None,
        "plan": {
            "is_complete": False,
            "follow_up_question": "Which crop is it, and which part of the leaves are yellow?",
        },
    }
    out = clarify_node(state)
    assert "Which crop" in out["messages"][0].content


@pytest.mark.asyncio
async def test_execute_plan_skips_when_incomplete():
    state: AjraSakhaState = {
        "messages": [HumanMessage(content="What is today's onion price?")],
        "location": None,
        "plan": {"is_complete": False},
    }
    out = await execute_plan_node(state, RunnableConfig())
    assert out == {}


def test_format_tool_results_collects_after_tool_call_ai_message():
    """Regression: reverse scan used to skip ToolMessages before finding the AIMessage."""
    weather_text = "## Weather Summary\nTemperature: 39.3°C\nRainfall: NIL"
    messages = [
        HumanMessage(content="What is the weather in Ropar?"),
        AIMessage(
            content="",
            tool_calls=[{"name": "weather", "args": {}, "id": "1", "type": "tool_call"}],
        ),
        ToolMessage(content=weather_text, tool_call_id="1", name="weather"),
    ]
    block = _format_tool_results_for_synthesizer(messages)
    assert "39.3" in block
    assert "weather" in block.lower()
    assert block != "(No tool results)"


def test_format_tool_results_omits_gdb_author_and_source():
    """GDB JSON is not passed to tool-only synthesis; sources live in translate_answer."""
    gdb_payload = {
        "is_exact": True,
        "exact_match": {
            "question": "Q",
            "answer": "Expert answer text",
            "details": {
                "author_name": "Dr. Agri",
                "source_name": "SKUAST",
                "source_link": "https://example.com/doc",
            },
        },
    }
    messages = [
        HumanMessage(content="crop question"),
        ToolMessage(
            content=json.dumps(gdb_payload),
            tool_call_id="gdb-1",
            name="gdb",
        ),
        ToolMessage(content="Rain: 5mm", tool_call_id="w-1", name="weather"),
    ]
    block = _format_tool_results_for_synthesizer(messages)
    assert "Dr. Agri" not in block
    assert "SKUAST" not in block
    assert "Expert answer text" not in block
    assert "gdb" not in block.lower()
    assert "Rain: 5mm" in block


def test_planner_output_accepts_empty_objects_for_absent_values():
    from ajrasakha.agents.planner import PlannerOutput

    output = PlannerOutput(
        entities={"crop": "Paddy", "state": {}, "district": {}, "chemicals": {}, "places": {}},
        reasoning={},
        missing_info={},
    )

    assert output.entities.crop == "Paddy"
    assert output.entities.state is None
    assert output.entities.district is None
    assert output.entities.chemicals == []
    assert output.entities.places == []
    assert output.reasoning is None
    assert output.missing_info == []
