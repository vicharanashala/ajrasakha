"""is_agri goes from the planner's decision to the reviewer system's request."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from ajrasakha.agents import plan_executor
from ajrasakha.tools.reviewer import reviewer_system_tool as reviewer

TOOL_NAME = "upload_question_to_reviewer_system"
UPLOAD = {
    "question": "How to control aphids?",
    "state_name": "Punjab",
    "crop": "Mustard",
    "details": {
        "state": "Punjab", "district": "Ropar", "crop": "Mustard",
        "season": "General", "domain": ["Plant Protection"],
    },
    "source": "AJRASAKHA",
    "thread_id": "t-1",
}


def _plan(**fields):
    return {"domain": "General", "entities": {"state": "Punjab", "crop": "all"}, **fields}


@pytest.mark.parametrize(
    ("fields", "expected"),
    [
        ({"is_agriculture_related": True}, True),
        ({"is_agriculture_related": False}, False),
        ({"is_agriculture_related": True, "is_greeting": True}, False),
        ({}, True),
    ],
)
async def test_both_upload_paths_send_the_planner_decision(fields, expected, monkeypatch):
    monkeypatch.setattr(
        plan_executor, "get_reviewer_tool", AsyncMock(return_value=SimpleNamespace(name=TOOL_NAME))
    )
    common = {"question_source": "WHATSAPP", "thread_id": "t-1"}
    reviewer_only = plan_executor.build_reviewer_upload_calls(
        _plan(**fields), "question", {}, reviewer_tool_name=TOOL_NAME, **common
    )
    after_search = await plan_executor.build_reviewer_upload_with_tools_used(
        _plan(**fields), "question", {}, [], **common
    )
    assert reviewer_only[0]["args"]["is_agri"] is expected
    assert after_search[0]["args"]["is_agri"] is expected


@pytest.mark.parametrize("value", [True, False])
def test_reviewer_tool_sends_is_agri(value, monkeypatch):
    post = MagicMock()
    post.return_value.status_code = 201
    post.return_value.json.return_value = {}
    monkeypatch.setattr(reviewer.requests, "post", post)
    assert reviewer.upload_question_to_reviewer_system(**UPLOAD, is_agri=value)["status"] == "success"
    assert post.call_args.kwargs["json"]["is_agri"] is value


def test_reviewer_tool_leaves_is_agri_out_when_the_caller_does_not_know(monkeypatch):
    post = MagicMock()
    post.return_value.status_code = 201
    post.return_value.json.return_value = {}
    monkeypatch.setattr(reviewer.requests, "post", post)
    reviewer.upload_question_to_reviewer_system(**UPLOAD)
    assert "is_agri" not in post.call_args.kwargs["json"]
