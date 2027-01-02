"""Tests for the follow-up node."""

from unittest.mock import MagicMock

import pytest
from langchain_core.messages import AIMessage, HumanMessage

from ajrasakha.agents.follow_up_node import (
    _previous_ai_answer,
    _latest_human_text,
    _type_instruction,
    follow_up_node,
)
from ajrasakha.agents.prompts import FOLLOW_UP_SYSTEM_PROMPT
from ajrasakha.agents.state import AjraSakhaState


# -------- Helpers --------

class TestHelpers:
    def test_previous_ai_answer_finds_last_farmer_facing_ai(self):
        msgs = [
            HumanMessage(content="Q1"),
            AIMessage(content="A1"),
            HumanMessage(content="Q2"),
            AIMessage(content="A2"),
        ]
        assert _previous_ai_answer(msgs) == "A2"

    def test_previous_ai_answer_skips_tool_call_ais(self):
        msgs = [
            HumanMessage(content="Q1"),
            AIMessage(content=""),
            HumanMessage(content="Q2"),
            AIMessage(content="A2"),
        ]
        msgs[1].tool_calls = [{"id": "1", "name": "weather", "args": {}}]
        assert _previous_ai_answer(msgs) == "A2"

    def test_previous_ai_answer_empty_when_no_ai(self):
        msgs = [HumanMessage(content="Q1")]
        assert _previous_ai_answer(msgs) == ""

    def test_latest_human_text_returns_farmer_text(self):
        msgs = [
            AIMessage(content="A1"),
            HumanMessage(content="latest question"),
        ]
        assert _latest_human_text(msgs) == "latest question"

    def test_latest_human_text_empty(self):
        assert _latest_human_text([]) == ""

    def test_type_instruction_known_types(self):
        assert "Translate" in _type_instruction("language_change")
        assert "Reformat" in _type_instruction("format_change")
        assert "Expand" in _type_instruction("detail_request")
        assert "simpler words" in _type_instruction("simplify")
        assert "tone" in _type_instruction("tone_change")
        assert "Rephrase" in _type_instruction("rephrase")
        assert "never for a place named in the message" in _type_instruction("location_change")

    def test_type_instruction_unknown_falls_back(self):
        instr = _type_instruction("unknown_type")
        assert "Apply" in instr


# -------- follow_up_node: missing input --------

@pytest.mark.asyncio
async def test_follow_up_node_returns_placeholder_when_no_previous_answer():
    state: AjraSakhaState = {
        "messages": [HumanMessage(content="translate to Hindi")],
        "location": None,
        "plan": {
            "is_follow_up": True,
            "follow_up_type": "language_change",
            "main_question": "Some question",
            "vocal_language": "Hindi",
            "script_language": "Devanagari",
        },
    }
    out = await follow_up_node(state, {})
    assert "messages" in out
    assert len(out["messages"]) == 1
    msg = out["messages"][0]
    assert isinstance(msg, AIMessage)
    assert "previous answer" in msg.content.lower() or "could not find" in msg.content.lower()
    assert out["plan"]["translate_path"] is None
    assert out["plan"]["gdb_has_data"] is False


@pytest.mark.asyncio
async def test_follow_up_node_returns_placeholder_when_no_follow_up_text():
    """Edge case: previous answer exists but no follow-up text (shouldn't happen, but safe)."""
    state: AjraSakhaState = {
        "messages": [AIMessage(content="Previous answer")],
        "location": None,
        "plan": {
            "is_follow_up": True,
            "follow_up_type": "language_change",
            "main_question": "Some question",
            "vocal_language": "Hindi",
            "script_language": "Devanagari",
        },
    }
    out = await follow_up_node(state, {})
    assert "messages" in out
    msg = out["messages"][0]
    assert "previous answer" in msg.content.lower()


# -------- follow_up_node: LLM call --------

@pytest.mark.asyncio
async def test_follow_up_node_returns_llm_answer(monkeypatch):
    """When inputs are present, the node calls the LLM and returns its answer."""
    from ajrasakha.agents import follow_up_node as fu_module

    async def fake_ainvoke(messages, **kwargs):
        class _Resp:
            content = "Translated answer: keep NPK at recommended dose."
        return _Resp()

    mock_model = MagicMock()
    mock_model.ainvoke = fake_ainvoke
    monkeypatch.setattr(fu_module, "get_minimax_chat_model", lambda **kw: mock_model)

    state: AjraSakhaState = {
        "messages": [
            HumanMessage(content="how to control aphids on cotton in Punjab?"),
            AIMessage(content="Use imidacloprid 17.8% SL at 100 ml/acre."),
            HumanMessage(content="translate to Hindi"),
        ],
        "location": None,
        "plan": {
            "is_follow_up": True,
            "follow_up_type": "language_change",
            "main_question": "How to control aphids on cotton in Punjab?",
            "vocal_language": "Hindi",
            "script_language": "Devanagari",
        },
    }
    out = await follow_up_node(state, {})
    msg = out["messages"][0]
    assert "Translated answer" in msg.content
    assert out["plan"]["gdb_has_data"] is False
    assert out["plan"]["translate_path"] is None


# -------- follow_up_node: no hard language directive in system prompt --------

@pytest.mark.asyncio
async def test_follow_up_node_does_not_pin_language_directive(monkeypatch):
    """Regression for the Telugu case.

    The system prompt must NOT say "write in Hindi using Devanagari" when the
    farmer types in Hinglish but asks for Telugu. The LLM must be free to pick
    the target language from the follow-up text itself.

    We capture the messages passed to the LLM.ainvoke and assert the
    system content does NOT contain a hard OUTPUT LANGUAGE directive.
    """
    from ajrasakha.agents import follow_up_node as fu_module

    captured: dict = {}

    class _Resp:
        content = "Some body in any language picks."

    async def fake_ainvoke(messages, **kwargs):
        captured["messages"] = messages
        return _Resp()

    mock_model = MagicMock()
    mock_model.ainvoke = fake_ainvoke
    monkeypatch.setattr(fu_module, "get_minimax_chat_model", lambda **kw: mock_model)

    state: AjraSakhaState = {
        "messages": [
            HumanMessage(content="How to grow barley?"),
            AIMessage(content="Use quality seed."),
            HumanMessage(content="Muje telgu mai batao yaar"),
        ],
        "location": None,
        "plan": {
            "is_follow_up": True,
            "follow_up_type": "language_change",
            "main_question": "How to grow barley?",
            "vocal_language": "Hindi",     # input language — NOT the target
            "script_language": "English",  # input script — NOT the target
        },
    }
    await follow_up_node(state, {})
    sys_msg = captured["messages"][0]
    sys_text = sys_msg.content.lower()
    assert "output language" not in sys_text
    assert "write in hindi" not in sys_text
    assert "devanagari" not in sys_text


@pytest.mark.asyncio
async def test_follow_up_node_passes_the_profile_location_note(monkeypatch):
    from ajrasakha.agents import follow_up_node as fu_module

    captured: dict = {}

    class _Resp:
        content = "Answer for Jammu."

    async def fake_ainvoke(messages, **kwargs):
        captured["messages"] = messages
        return _Resp()

    mock_model = MagicMock()
    mock_model.ainvoke = fake_ainvoke
    monkeypatch.setattr(fu_module, "get_minimax_chat_model", lambda **kw: mock_model)

    note = "The below answer is provided for the location: Jammu and Kashmir, Jammu."
    plan = {
        "is_follow_up": True,
        "follow_up_type": "location_change",
        "main_question": "How do I control yellow rust in wheat?",
        "profile_location_prefix": note,
    }
    messages = [
        HumanMessage(content="How do I control yellow rust in wheat?"),
        AIMessage(content="Spray propiconazole."),
        HumanMessage(content="What about in Jammu?"),
    ]
    await follow_up_node({"messages": messages, "location": None, "plan": plan}, {})
    assert f"LOCATION NOTE:\n{note}" in captured["messages"][1].content

    plan["profile_location_prefix"] = None
    await follow_up_node({"messages": messages, "location": None, "plan": plan}, {})
    assert "LOCATION NOTE" not in captured["messages"][1].content


# -------- follow_up_node: LLM failure fallback --------

@pytest.mark.asyncio
async def test_follow_up_node_falls_back_to_previous_answer_on_timeout(monkeypatch):
    """On LLM failure, return the previous answer so the farmer still gets something."""
    from ajrasakha.agents import follow_up_node as fu_module

    async def fake_ainvoke(messages, **kwargs):
        raise RuntimeError("simulated timeout")

    mock_model = MagicMock()
    mock_model.ainvoke = fake_ainvoke
    monkeypatch.setattr(fu_module, "get_minimax_chat_model", lambda **kw: mock_model)

    state: AjraSakhaState = {
        "messages": [
            HumanMessage(content="how to control aphids on cotton?"),
            AIMessage(content="Use imidacloprid at 100 ml/acre."),
            HumanMessage(content="translate to Hindi"),
        ],
        "location": None,
        "plan": {
            "is_follow_up": True,
            "follow_up_type": "language_change",
            "main_question": "How to control aphids?",
            "vocal_language": "Hindi",
            "script_language": "Devanagari",
        },
    }
    out = await follow_up_node(state, {})
    msg = out["messages"][0]
    # Fallback returns the previous answer verbatim.
    assert "imidacloprid" in msg.content


# -------- follow_up_node: empty LLM output --------

@pytest.mark.asyncio
async def test_follow_up_node_falls_back_when_llm_returns_empty(monkeypatch):
    from ajrasakha.agents import follow_up_node as fu_module

    async def fake_ainvoke(messages, **kwargs):
        class _Resp:
            content = "   "
        return _Resp()

    mock_model = MagicMock()
    mock_model.ainvoke = fake_ainvoke
    monkeypatch.setattr(fu_module, "get_minimax_chat_model", lambda **kw: mock_model)

    state: AjraSakhaState = {
        "messages": [
            HumanMessage(content="how to control aphids on cotton?"),
            AIMessage(content="Use imidacloprid at 100 ml/acre."),
            HumanMessage(content="translate to Hindi"),
        ],
        "location": None,
        "plan": {
            "is_follow_up": True,
            "follow_up_type": "language_change",
            "main_question": "How to control aphids?",
            "vocal_language": "Hindi",
            "script_language": "Devanagari",
        },
    }
    out = await follow_up_node(state, {})
    msg = out["messages"][0]
    assert "imidacloprid" in msg.content


# -------- prompt content sanity --------

def test_follow_up_system_prompt_forbids_tool_calls_and_inventing():
    """The follow-up LLM must be told NOT to call tools and NOT to invent facts."""
    # Whitespace-tolerant check: collapse all whitespace including newlines.
    import re
    compact = re.sub(r"\s+", " ", FOLLOW_UP_SYSTEM_PROMPT.lower())
    # Must forbid calling tools (substring may have line breaks in source).
    assert "do not call tools" in compact
    # Must forbid inventing new facts.
    assert "do not invent" in compact or "must not invent" in compact
    # Must instruct to use only the previous answer content.
    assert "previous answer" in compact
    # Must forbid adding disclaimers/source citations (system appends them).
    assert "do not add disclaimers" in compact
