"""Follow-ups to an unanswered question, and planner replies without a plan."""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from langchain_core.messages import AIMessage, HumanMessage

from ajrasakha.agents import planner
from ajrasakha.agents.ajrasakha import empty_gdb_reply_node
from ajrasakha.agents.answer_footers import get_time_aware_expert_disclaimer
from ajrasakha.agents.planner import PlannerOutput, planner_node, route_after_planner
from ajrasakha.agents.state import merge_plan
from ajrasakha.agents.translate_answer import translate_answer_node

CONFIG = {"configurable": {}}
QUESTION = "How to control gulli danda in wheat?"
LOCATION = {"state": "Punjab", "district": "Rupnagar"}
PREV_PLAN = {
    "is_complete": True,
    "is_agriculture_related": True,
    "knowledge_base": True,
    "domain": "Plant Protection",
    "domains": ["Plant Protection"],
    "entities": {"crop": "Wheat", **LOCATION},
    "rephrased_query": QUESTION,
    "original_query_en": QUESTION,
    "vocal_language": "English",
    "script_language": "English",
    "reasoning": "first turn",
}
FOLLOW_UP = PlannerOutput(
    is_follow_up=True,
    follow_up_type="language_change",
    vocal_language="Hindi",
    script_language="Devanagari",
)


async def _plan(text, outputs, prev_plan):
    llm = MagicMock()
    llm.with_structured_output.return_value.ainvoke = AsyncMock(side_effect=outputs)
    messages = [HumanMessage(content=QUESTION), AIMessage(content="reply"), HumanMessage(content=text)]
    state = {"messages": messages, "plan": prev_plan, "location": LOCATION}
    with (
        patch.object(planner, "get_minimax_chat_model", return_value=llm),
        patch.object(planner, "resolve_user_id", return_value=None),
        patch.object(planner, "_llm_detect_language", return_value="Hindi"),
    ):
        plan = (await planner_node(state, CONFIG))["plan"]
    return plan, llm.with_structured_output.return_value.ainvoke.await_count


@pytest.mark.asyncio
async def test_follow_up_to_unanswered_question_searches_again():
    plan, _ = await _plan("इसे हिंदी में बताओ", [FOLLOW_UP], {**PREV_PLAN, "translate_path": "empty_gdb"})
    assert route_after_planner({"plan": plan}) == "execute_plan"
    assert plan["rephrased_query"] == QUESTION
    assert plan["entities"]["crop"] == "Wheat"
    assert plan["domains"] == ["Plant Protection"]

    # Still nothing in the knowledge base: the farmer gets the queue message, in Hindi.
    state = {"messages": [HumanMessage(content="इसे हिंदी में बताओ")], "plan": plan}
    empty = await empty_gdb_reply_node(state)
    state = {"messages": state["messages"] + empty["messages"], "plan": merge_plan(plan, empty["plan"])}
    reply = (await translate_answer_node(state, CONFIG))["messages"][0].content
    assert get_time_aware_expert_disclaimer("Devanagari", "Hindi") in reply


@pytest.mark.asyncio
async def test_follow_up_to_a_real_answer_is_still_transformed():
    plan, _ = await _plan("इसे हिंदी में बताओ", [FOLLOW_UP], {**PREV_PLAN, "translate_path": None})
    assert route_after_planner({"plan": plan}) == "follow_up"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("outputs", "calls", "reasoning"),
    [
        ([None, PlannerOutput(reasoning="planned", rephrased_query="q")], 2, "planned"),
        ([None, None], 2, "fallback_default"),
    ],
)
async def test_planner_survives_a_reply_without_a_plan(outputs, calls, reasoning):
    plan, count = await _plan("Should I spray fungicide on wheat now?", outputs, {})
    assert count == calls
    assert plan["reasoning"].startswith(reasoning)
