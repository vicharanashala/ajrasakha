"""Bodhan translation: language codes, chunking and when to fall back."""

import asyncio

import httpx
import pytest

from ajrasakha.agents import bodhan_translate as bt


@pytest.mark.parametrize(
    ("vocal", "script", "expected"),
    [
        ("Hindi", "Devanagari", ("hi", "native")),
        ("Punjabi", "English", ("pa", "roman")),
        ("Manipuri (Meitei)", "Meitei Mayek", ("mni", "native")),
        ("Sindhi", "Perso-Arabic", ("sd-Arab", "native")),
        ("Bhojpuri", "Devanagari", None),
        ("English", "Devanagari", None),
    ],
)
def test_target_codes(vocal, script, expected):
    assert bt.bodhan_target(vocal, script) == expected


@pytest.fixture(autouse=True)
def _enabled_and_not_rate_limited(monkeypatch):
    monkeypatch.setattr(bt, "BODHAN_TRANSLATE_ENABLED", True)
    monkeypatch.setattr(bt, "_blocked_until", 0.0)


def _run(monkeypatch, text, handler):
    monkeypatch.setattr(bt, "BODHAN_TRANSLATE_API_KEY", "test-key")
    real_client = httpx.AsyncClient
    monkeypatch.setattr(
        bt.httpx,
        "AsyncClient",
        lambda **kwargs: real_client(transport=httpx.MockTransport(handler), **kwargs),
    )
    return asyncio.run(bt.translate_with_bodhan(text, "Hindi", "Devanagari"))


def _reply(content, finish_reason="stop"):
    choice = {"message": {"content": content}, "finish_reason": finish_reason}
    return httpx.Response(200, json={"choices": [choice]})


def test_long_text_is_sent_in_pieces_and_keeps_its_lines(monkeypatch):
    text = "\n".join(f"- point {i} " + "x" * 100 for i in range(30)) + "\n\nEnd."
    sent = []

    def handler(request):
        import json

        content = json.loads(request.content)["messages"][0]["content"]
        sent.append(content)
        return _reply(content.upper())

    assert _run(monkeypatch, text, handler) == text.upper()
    assert len(sent) > 1
    assert all(len(piece) <= bt._CHUNK_CHARS for piece in sent)


@pytest.mark.parametrize(
    "response",
    [httpx.Response(429), _reply("only one line"), _reply("a\nb", finish_reason="length")],
)
def test_falls_back_on_error_or_missing_text(monkeypatch, response):
    assert _run(monkeypatch, "one\ntwo", lambda request: response) is None


def test_not_called_when_disabled(monkeypatch):
    calls = []
    monkeypatch.setattr(bt, "BODHAN_TRANSLATE_ENABLED", False)
    assert _run(monkeypatch, "one", lambda request: calls.append(request)) is None
    assert calls == []


def test_rate_limit_stops_further_calls_until_it_ends(monkeypatch):
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(429, headers={"retry-after": "46"})

    now = 1000.0
    monkeypatch.setattr(bt.time, "monotonic", lambda: now)
    assert _run(monkeypatch, "one", handler) is None
    assert bt._blocked_until == 1046.0
    assert asyncio.run(bt.translate_with_bodhan("one", "Hindi", "Devanagari")) is None
    assert len(calls) == 1
