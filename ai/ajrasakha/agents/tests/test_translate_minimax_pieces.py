"""MiniMax translation: pieces, retries, and what happens when a piece fails."""

import asyncio
import logging
from unittest.mock import AsyncMock

import pytest
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage
from langgraph.graph import END, START, MessagesState, StateGraph

from ajrasakha.agents import translate_answer as ta

LONG_TEXT = "\n\n".join(f"Point {i}: " + "x" * 600 for i in range(4))


class FakeLLM:
    def __init__(self, reply):
        self.reply = reply
        self.pieces = []

    async def ainvoke(self, messages, config=None):
        piece = messages[1].content.split("\n\n", 1)[1]
        self.pieces.append(piece)
        content, finish_reason = self.reply(piece, self.pieces.count(piece))
        return AIMessage(content=content, response_metadata={"finish_reason": finish_reason})


@pytest.fixture(autouse=True)
def _no_bodhan_no_delay(monkeypatch):
    monkeypatch.setattr(ta, "translate_with_bodhan", AsyncMock(return_value=None))
    monkeypatch.setattr(ta, "_RETRY_DELAY_SECONDS", 0)


def _translate(monkeypatch, reply, text=LONG_TEXT):
    llm = FakeLLM(reply)
    options = {}

    def factory(**overrides):
        options.update(overrides)
        return llm

    monkeypatch.setattr(ta, "get_minimax_chat_model", factory)
    return asyncio.run(ta._translate_body(text, "Punjabi", "Gurmukhi", {})), llm, options


def test_long_answer_is_translated_in_pieces_and_joined_in_order(monkeypatch):
    result, llm, options = _translate(monkeypatch, lambda piece, _: (piece.upper(), "stop"))
    assert result == LONG_TEXT.upper()
    assert len(llm.pieces) == 4
    assert options["max_tokens"] == ta.MINIMAX_TRANSLATE_MAX_TOKENS


@pytest.mark.parametrize("bad", [("", "length"), ("HALF A DO", "length"), ("", "stop")])
def test_failed_piece_is_tried_again(monkeypatch, bad):
    def reply(piece, attempt):
        return bad if "Point 2" in piece and attempt == 1 else (piece.upper(), "stop")

    result, llm, _ = _translate(monkeypatch, reply)
    assert result == LONG_TEXT.upper()
    assert len(llm.pieces) == 5


def test_only_the_failed_piece_stays_in_english_and_it_is_logged(monkeypatch, caplog):
    def reply(piece, _):
        return ("CUT OFF", "length") if "Point 2" in piece else (piece.upper(), "stop")

    with caplog.at_level(logging.ERROR, logger=ta.logger.name):
        result, _, _ = _translate(monkeypatch, reply)
    assert "Point 2" in result and "CUT OFF" not in result
    assert "POINT 1" in result and "POINT 3" in result
    assert "1 of 4 pieces stay in English" in caplog.text


@pytest.mark.parametrize("keep_tags", [True, False])
def test_pieces_are_not_streamed_to_the_farmer(monkeypatch, keep_tags):
    def factory(**overrides):
        return GenericFakeChatModel(
            messages=iter([AIMessage(content="translated words")]),
            tags=overrides["tags"] if keep_tags else None,
        )

    monkeypatch.setattr(ta, "get_minimax_chat_model", factory)

    async def node(state, config):
        await ta._translate_body("short text", "Punjabi", "Gurmukhi", config)
        return {}

    builder = StateGraph(MessagesState)
    builder.add_node("translate_answer", node)
    builder.add_edge(START, "translate_answer")
    builder.add_edge("translate_answer", END)
    graph = builder.compile()

    async def collect():
        return [m async for m in graph.astream({"messages": []}, stream_mode="messages")]

    # Without the tag the text is streamed, which shows that this test can fail.
    assert bool(asyncio.run(collect())) is not keep_tags
