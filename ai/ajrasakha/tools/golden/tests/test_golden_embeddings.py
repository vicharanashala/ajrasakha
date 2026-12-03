import asyncio
import json

import httpx
import pytest

from .. import golden_core, golden_embeddings as embeddings


VECTOR = [3.0, 4.0] + [0.0] * 1022


@pytest.fixture(autouse=True)
def embedding_env(monkeypatch):
    for suffix in ("PROVIDER", "ENDPOINT", "API_KEY", "MODEL", "DIMENSIONS", "TIMEOUT_S"):
        monkeypatch.delenv(f"GOLDEN_EMBEDDING_{suffix}", raising=False)
    monkeypatch.setenv("GOLDEN_EMBEDDING_PROVIDER", "deepinfra")
    monkeypatch.setenv("GOLDEN_EMBEDDING_API_KEY", "test-token")


def mock_client(monkeypatch, handler):
    client = httpx.AsyncClient
    monkeypatch.setattr(
        embeddings.httpx, "AsyncClient",
        lambda **kwargs: client(transport=httpx.MockTransport(handler), **kwargs),
    )


def test_golden_uses_deepinfra_without_changing_text_or_vector(monkeypatch):
    text = "  When should I irrigate?\n"

    def handler(request):
        assert request.method == "POST"
        assert str(request.url) == embeddings.DEEPINFRA_ENDPOINT
        assert request.headers["Authorization"] == "Bearer test-token"
        assert json.loads(request.content) == {
            "model": "BAAI/bge-large-en-v1.5", "input": text, "encoding_format": "float",
        }
        return httpx.Response(200, json={"data": [{"embedding": VECTOR, "index": 0}]})

    mock_client(monkeypatch, handler)
    assert asyncio.run(golden_core._embed_text(text)) == VECTOR


def test_unconfigured_provider_keeps_legacy_transport(monkeypatch):
    monkeypatch.delenv("GOLDEN_EMBEDDING_PROVIDER")
    monkeypatch.setenv("GOLDEN_EMBEDDING_ENDPOINT", "http://legacy.example/embed")

    def handler(request):
        assert str(request.url) == "http://legacy.example/embed"
        assert "Authorization" not in request.headers
        assert json.loads(request.content) == {"text": "query"}
        return httpx.Response(200, json={"embedding": VECTOR})

    mock_client(monkeypatch, handler)
    assert asyncio.run(embeddings.embed_text("query")) == VECTOR


@pytest.mark.parametrize(("status", "attempts"), [(401, 1), (400, 1), (429, 3), (503, 3)])
def test_http_failures_are_bounded_and_sanitized(monkeypatch, status, attempts):
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(status, text="sensitive data")

    mock_client(monkeypatch, handler)
    with pytest.raises(embeddings.EmbeddingError, match=rf"\(HTTP {status}\)$"):
        asyncio.run(embeddings.embed_text("query"))
    assert len(calls) == attempts


def test_transient_network_error_can_recover(monkeypatch):
    calls = []

    def handler(request):
        calls.append(request)
        if len(calls) == 1:
            raise httpx.ConnectError("network failure", request=request)
        return httpx.Response(200, json={"data": [{"embedding": VECTOR}]})

    mock_client(monkeypatch, handler)
    assert asyncio.run(embeddings.embed_text("query")) == VECTOR
    assert len(calls) == 2


def test_timeout_budget_caps_retry_wait(monkeypatch):
    monkeypatch.setenv("GOLDEN_EMBEDDING_TIMEOUT_S", "0.05")
    mock_client(monkeypatch, lambda _: httpx.Response(429, headers={"Retry-After": "60"}))
    with pytest.raises(embeddings.EmbeddingError, match="timeout budget"):
        asyncio.run(embeddings.embed_text("query"))


@pytest.mark.parametrize("data", [{}, {"data": []}, {"data": [{"embedding": [0.0] * 1024}]},
                                 {"data": [{"embedding": [True] * 1024}]}])
def test_invalid_vectors(monkeypatch, data):
    mock_client(monkeypatch, lambda _: httpx.Response(200, json=data))
    with pytest.raises(embeddings.EmbeddingError, match="invalid vector"):
        asyncio.run(embeddings.embed_text("query"))


def test_dimension_mismatch(monkeypatch):
    mock_client(monkeypatch, lambda _: httpx.Response(200, json={"data": [{"embedding": [1.0] * 768}]}))
    with pytest.raises(embeddings.EmbeddingError, match="768 dimensions, expected 1024"):
        asyncio.run(embeddings.embed_text("query"))


@pytest.mark.parametrize(("suffix", "value", "message"), [
    ("API_KEY", "", "API_KEY is required"),
    ("ENDPOINT", "http://legacy.example/embed", "HTTPS endpoint"),
    ("MODEL", "unknown-model", "MODEL must be"),
    ("DIMENSIONS", "768", "DIMENSIONS must be 1024"),
    ("TIMEOUT_S", "nan", "positive and finite"),
])
def test_invalid_config_fails_before_http(monkeypatch, suffix, value, message):
    monkeypatch.setenv(f"GOLDEN_EMBEDDING_{suffix}", value)
    mock_client(monkeypatch, lambda _: pytest.fail("Unexpected HTTP request"))
    with pytest.raises(embeddings.EmbeddingError, match=message):
        asyncio.run(embeddings.embed_text("query"))
