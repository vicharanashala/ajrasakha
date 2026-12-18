"""Tests for assemble_answer_body node (deterministic body assembly, no LLM)."""

from __future__ import annotations

import json

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from ajrasakha.agents.assemble_answer_body import assemble_answer_body_node
from ajrasakha.agents.state import AjraSakhaState, TRANSLATE_PATH_EMPTY_GDB


def _gdb_json(**overrides) -> str:
    base = {
        "is_exact": True,
        "is_similar": False,
        "exact_match": {"question": "Q", "answer": "Expert wheat guide."},
    }
    base.update(overrides)
    return json.dumps(base)


@pytest.mark.asyncio
async def test_assemble_answer_body_gdb_only_sets_expert_text():
    state: AjraSakhaState = {
        "messages": [
            HumanMessage(content="Wheat?"),
            ToolMessage(content=_gdb_json(), tool_call_id="c1", name="gdb"),
        ],
        "plan": {},
    }
    result = await assemble_answer_body_node(state, {})
    assert result["messages"][0].content == "Expert wheat guide."
    assert result["plan"].get("gdb_has_data") is True
