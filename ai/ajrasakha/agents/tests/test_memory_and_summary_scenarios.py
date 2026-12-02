"""Scenario and edge-case tests for summary_agent and long-term memory store loading."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from langchain_core.messages import AIMessage, HumanMessage
from langchain_core.runnables import RunnableConfig

from ajrasakha.agents import memory as mem_mod
from ajrasakha.agents import summary_agent as sum_mod


@pytest.mark.asyncio
async def test_sc_mem_001_summary_agent_summarizes_mixed_message_formats(monkeypatch):
    """SC-MEM-001: summary_agent summarizes multi-turn BaseMessage and dict conversations via compiled graph."""
    fake_llm = SimpleNamespace(
        ainvoke=AsyncMock(
            return_value=AIMessage(
                content="Farmer in Ludhiana grows wheat and asked about yellow rust; Propiconazole 25 EC advised."
            )
        )
    )
    monkeypatch.setattr("ajrasakha.agents.config.get_minimax_chat_model", lambda **kw: fake_llm)

    res = await sum_mod.graph.ainvoke({
        "messages": [
            HumanMessage(content="I am in Ludhiana growing wheat."),
            AIMessage(content="How can I help with your wheat crop?"),
            {"role": "user", "content": "Yellow rust on leaves."},
        ]
    })
    assert "Ludhiana" in res["summary"]
    assert "Propiconazole" in res["summary"]


@pytest.mark.asyncio
async def test_sc_mem_002_memory_loads_async_store_with_search_fallback():
    """SC-MEM-002: load_long_term_summary prefers thread item via aget and falls back to asearch (max 3 entries)."""
    store = MagicMock()
    store.aget = AsyncMock(return_value=SimpleNamespace(value={"summary": "Thread-level wheat summary"}))
    cfg = RunnableConfig(configurable={"thread_id": "t-1", "user_id": "u-1"})
    out = await mem_mod.load_long_term_summary(store, cfg)
    assert out == "Thread-level wheat summary"

    # Fallback to asearch when aget returns None, capped at 3
    store2 = MagicMock()
    store2.aget = AsyncMock(return_value=None)
    store2.asearch = AsyncMock(
        return_value=[
            SimpleNamespace(value={"summary": "S1"}),
            SimpleNamespace(value={"text": "S2"}),
            SimpleNamespace(value={"content": "S3"}),
            SimpleNamespace(value={"value": "S4_ignored"}),
        ]
    )
    out2 = await mem_mod.load_long_term_summary(store2, cfg)
    assert out2 == "S1\nS2\nS3"


@pytest.mark.asyncio
async def test_ec_mem_001_summary_agent_empty_history_and_null_llm_fallback(monkeypatch):
    """EC-MEM-001 [EDGE CASE]: summary_agent handles empty threads and trims raw text (<=110 words) if LLM returns null/empty/'[]'."""
    empty_res = await sum_mod.summarize_history({"messages": []})
    assert "No prior conversation" in empty_res["summary"]

    for bad_payload in ("", "[]", "None", "null"):
        fake_llm = SimpleNamespace(ainvoke=AsyncMock(return_value=AIMessage(content=bad_payload)))
        monkeypatch.setattr("ajrasakha.agents.config.get_minimax_chat_model", lambda **kw: fake_llm)
        long_text = " ".join(f"word{i}" for i in range(150))
        res = await sum_mod.summarize_history({"messages": [HumanMessage(content=long_text)]})
        assert res["summary"].startswith("Farmer conversation context:")
        assert len(res["summary"].split()) <= 115


@pytest.mark.asyncio
async def test_ec_mem_002_summary_agent_extracts_list_content_blocks(monkeypatch):
    """EC-MEM-002 [EDGE CASE]: summary_agent flattens Anthropic/OpenAI list-of-dicts AIMessage content blocks cleanly."""
    fake_llm = SimpleNamespace(
        ainvoke=AsyncMock(
            return_value=AIMessage(
                content=[
                    {"type": "text", "text": "Farmer grows cotton in Bathinda."},
                    {"type": "text", "text": "Needs whitefly advisory."},
                ]
            )
        )
    )
    monkeypatch.setattr("ajrasakha.agents.config.get_minimax_chat_model", lambda **kw: fake_llm)

    res = await sum_mod.summarize_history({"messages": [HumanMessage(content="Cotton whitefly help")]})
    assert "Farmer grows cotton in Bathinda." in res["summary"]
    assert "Needs whitefly advisory." in res["summary"]


@pytest.mark.asyncio
async def test_ec_mem_003_memory_handles_none_and_sync_only_store():
    """EC-MEM-003 [EDGE CASE]: load_long_term_summary handles store=None, sync-only BaseStore, and malformed values."""
    cfg = RunnableConfig(configurable={"thread_id": "t-sync", "user_id": "u-sync"})
    assert await mem_mod.load_long_term_summary(None, cfg) == ""

    sync_store = SimpleNamespace(
        get=lambda ns, tid: SimpleNamespace(value="Sync thread summary"),
        search=lambda ns, limit=5: [],
    )
    assert await mem_mod.load_long_term_summary(sync_store, cfg) == "Sync thread summary"

    assert mem_mod._coerce_store_text(None) == ""
    assert mem_mod._coerce_store_text({"other": 123}) == ""
    assert mem_mod._coerce_store_text(12345) == ""
