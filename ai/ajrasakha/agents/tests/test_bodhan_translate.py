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
