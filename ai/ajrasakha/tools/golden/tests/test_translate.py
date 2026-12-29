"""Unit scenarios for ajrasakha.tools.golden.translate (c7aff9dca & offline resilience)."""

from __future__ import annotations

import importlib.util
import sys
import types
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from langchain_anthropic import ChatAnthropic

TRANSLATE_PATH = Path(__file__).resolve().parents[1] / "translate.py"
_SPEC = importlib.util.spec_from_file_location("golden_translate_under_test", TRANSLATE_PATH)
assert _SPEC and _SPEC.loader
gtrans = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(gtrans)


def test_sc_gold_trans_001_get_translation_model_returns_plain_chat_anthropic(monkeypatch):
    """SC-GOLD-TRANS-001: get_translation_model returns an unbound ChatAnthropic instance without deprecated anthropic_kwargs."""
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    llm = gtrans.get_translation_model(model="claude-sonnet-4-6", timeout=15.0)
    assert isinstance(llm, ChatAnthropic)
    assert llm.model == "claude-sonnet-4-6"
    assert llm.max_tokens == 4096


@pytest.mark.asyncio
async def test_sc_gold_trans_002_async_translate_injects_local_names_and_returns_translation(monkeypatch):
    """SC-GOLD-TRANS-002: async translate_to_english resolves local aliases and sends language hint without live API calls."""
    fake_llm = MagicMock()
    fake_llm.ainvoke = AsyncMock(return_value=MagicMock(content="  Brinjal pest control advice  "))

    monkeypatch.setattr(gtrans, "ENABLE_LOCAL_ALIASES", True)
    fake_mcp = types.SimpleNamespace(
        resolve_local_names_batch=AsyncMock(
            return_value=("baigana pest control", [("baigana", "Brinjal", "eggplant")])
        )
    )
    monkeypatch.setitem(sys.modules, "mcp_client", fake_mcp)

    with patch.object(gtrans, "get_translation_model", return_value=fake_llm):
        result = await gtrans.translate_to_english(
            "baigana pest control",
            source_language="Hindi",
            resolve_local_names=True,
        )

    assert result == "Brinjal pest control advice"
    sent_messages = fake_llm.ainvoke.call_args.args[0]
    assert "from Hindi to English" in sent_messages[1].content
    assert '"baigana" = Brinjal (eggplant)' in sent_messages[1].content


def test_ec_gold_trans_001_sync_translate_handles_blank_and_timeout_safely(monkeypatch):
    """EC-GOLD-TRANS-001 [EDGE CASE]: translate_to_english_sync skips empty inputs and avoids deprecated bind kwargs."""
    assert gtrans.translate_to_english_sync("   ") == ""

    fake_llm = MagicMock()
    fake_llm.invoke.return_value = MagicMock(content="Wheat leaf rust symptoms")
    monkeypatch.setattr(gtrans, "ENABLE_LOCAL_ALIASES", False)

    with patch.object(gtrans, "ChatAnthropic", return_value=fake_llm) as mock_cls:
        out = gtrans.translate_to_english_sync("Gehu me rog", api_key="test-key", resolve_local_names=False)

    assert out == "Wheat leaf rust symptoms"
    assert mock_cls.called
    assert fake_llm.bind.call_count == 0
