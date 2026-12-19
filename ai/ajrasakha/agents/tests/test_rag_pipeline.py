"""The knowledge base only pipeline: routing, redirects, retrieval and upload."""

import csv
from unittest.mock import AsyncMock, patch

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from ajrasakha.agents import plan_executor
from ajrasakha.agents.ajrasakha import graph
from ajrasakha.agents.planner import route_after_planner
from ajrasakha.agents.translation_catalog import OFFICIAL_LANGUAGES, get_catalog
from ajrasakha.agents.ui_redirect import load_redirect_messages, redirect_column, ui_redirect_node

_PLAN = {
    "is_complete": True,
    "is_agriculture_related": True,
    "domains": ["Varieties"],
    "entities": {"crop": "Paddy", "state": "Punjab", "district": "Rupnagar"},
    "rephrased_query": "Which paddy variety should I grow?",
}


@pytest.mark.parametrize(
    ("domains", "expected"),
    [
        (["Weather"], "weather_redirect"),
        (["Market Prices", "Varieties"], "mandi_redirect"),
        (["Varieties", "Weather"], None),
        (["Sowing Time and Weather"], None),
        (["Government Schemes"], None),
    ],
)
def test_only_the_primary_domain_redirects(domains, expected):
    assert redirect_column({"domains": domains}) == expected


def test_redirect_comes_before_the_crop_question():
    assert route_after_planner({"plan": {"domains": ["Market Prices"], "is_complete": False}}) == "ui_redirect"


@pytest.mark.parametrize("domains", [["Government Schemes"], ["Soil Testing"], ["Varieties"]])
def test_other_farming_questions_go_to_the_knowledge_base(domains):
    assert route_after_planner({"plan": {**_PLAN, "domains": domains}}) == "execute_plan"


def test_redirect_messages_cover_every_catalog_language():
    messages = load_redirect_messages()
    assert set(messages) == set(get_catalog())
    assert {vocal for _, vocal in messages} == set(OFFICIAL_LANGUAGES)
    for row in messages.values():
        assert "Forecast" in row["weather_redirect"]
        assert "Mandi prices" in row["mandi_redirect"]


def test_redirect_reply_uses_the_farmer_language():
    plan = {"domains": ["Weather"], "script_language": "Devanagari", "vocal_language": "Hindi"}
    config = {"configurable": {"question_source": "WHATSAPP"}}
    content = ui_redirect_node({"plan": plan, "messages": []}, config)["messages"][0].content
    assert content.startswith(load_redirect_messages()[("Devanagari", "Hindi")]["weather_redirect"])
    assert "#open-tab" not in content


@pytest.mark.parametrize(
    ("domain", "link"),
    [("Weather", "[Forecast](#open-tab-forecast)"), ("Market Prices", "[Mandi prices](#open-tab-mandi-prices)")],
)
def test_web_app_reply_links_to_the_tab(domain, link):
    config = {"configurable": {"question_source": "AJRASAKHA"}}
    result = ui_redirect_node({"plan": {"domains": [domain]}, "messages": []}, config)
    assert link in result["messages"][0].content


def test_graph_has_no_live_tool_nodes():
    nodes = set(graph.get_graph().nodes)
    assert {"planner", "ui_redirect", "execute_plan", "translate_answer"} <= nodes
    assert not nodes & {"weather_unavailable_reply", "mandi_unavailable_reply"}


@pytest.mark.asyncio
@pytest.mark.parametrize(("answer", "next_node"), [("Sow PR 126.", "assemble_answer_body"), ("", "empty_gdb_reply")])
async def test_every_searched_question_is_uploaded(answer, next_node):
    calls = []

    async def fake_run(tool_calls, *_args):
        call = tool_calls[0]
        calls.append(call)
        content = "{}"
        if call["name"] == "gdb" and answer:
            content = '{"is_exact": true, "exact_match": {"answer": "%s"}}' % answer
        return [AIMessage(content="", tool_calls=tool_calls), ToolMessage(content=content, name=call["name"], tool_call_id=call["id"])]

    upload = [{"name": "upload_question_to_reviewer_system", "args": {}, "id": "u", "type": "tool_call"}]
    state = {"plan": _PLAN, "messages": [HumanMessage(content="Which paddy variety should I grow?")]}
    with (
        patch.object(plan_executor, "_run_tool_calls", side_effect=fake_run),
        patch.object(plan_executor, "build_reviewer_upload_with_tools_used", new_callable=AsyncMock, return_value=upload) as build,
    ):
        out = await plan_executor.execute_plan_node(state, {"configurable": {}})

    assert [c["name"] for c in calls] == ["gdb", "upload_question_to_reviewer_system"]
    assert calls[0]["args"]["state"] == "Punjab"
    assert build.await_args.kwargs["tools_used"] == (["knowledge_base"] if answer else [])
    assert plan_executor.route_after_execute({**state, "messages": state["messages"] + out["messages"]}) == next_node
