"""Embedding transport for Golden DB vector retrieval."""

from __future__ import annotations

import asyncio
import math
import os
from urllib.parse import urlsplit

import httpx

DEEPINFRA_ENDPOINT = "https://api.deepinfra.com/v1/openai/embeddings"
DEEPINFRA_MODEL = "BAAI/bge-large-en-v1.5"
LEGACY_ENDPOINT = "http://100.100.108.44:6001/embed"


class EmbeddingError(RuntimeError):
    """An embedding request failed."""


def _read_vector(response: httpx.Response, *, deepinfra: bool, dimensions: int) -> list[float]:
    try:
        data = response.json()
        vector = data["data"][0]["embedding"] if deepinfra else data["embedding"]
        valid = isinstance(vector, list) and any(vector) and all(
            type(value) in (float, int) and math.isfinite(value) for value in vector
        )
    except (ValueError, TypeError, KeyError, IndexError, OverflowError):
        valid = False
    if not valid:
        raise EmbeddingError("Embedding response contains an invalid vector")
    if len(vector) != dimensions:
        raise EmbeddingError(f"Embedding has {len(vector)} dimensions, expected {dimensions}")
    return vector


async def embed_text(text: str) -> list[float]:
    """Embed the original query with the configured Golden DB provider."""
    provider = os.getenv("GOLDEN_EMBEDDING_PROVIDER", "self_hosted")
    if provider not in ("deepinfra", "self_hosted"):
        raise EmbeddingError("GOLDEN_EMBEDDING_PROVIDER must be deepinfra or self_hosted")
    deepinfra = provider == "deepinfra"
    endpoint = os.getenv("GOLDEN_EMBEDDING_ENDPOINT") or (
        DEEPINFRA_ENDPOINT if deepinfra else LEGACY_ENDPOINT
    )
    try:
        dimensions = int(os.getenv("GOLDEN_EMBEDDING_DIMENSIONS", "1024"))
        timeout = float(os.getenv("GOLDEN_EMBEDDING_TIMEOUT_S", "15"))
    except ValueError:
        raise EmbeddingError("Embedding dimensions and timeout must be numeric") from None
    if not math.isfinite(timeout) or timeout <= 0:
        raise EmbeddingError("GOLDEN_EMBEDDING_TIMEOUT_S must be positive and finite")

    headers = {}
    payload = {"text": text}
    if deepinfra:
        key = os.getenv("GOLDEN_EMBEDDING_API_KEY")
        model = os.getenv("GOLDEN_EMBEDDING_MODEL", DEEPINFRA_MODEL)
        if not key:
            raise EmbeddingError("GOLDEN_EMBEDDING_API_KEY is required")
        if urlsplit(endpoint).scheme != "https" or not urlsplit(endpoint).hostname:
            raise EmbeddingError("DeepInfra requires an HTTPS endpoint")
        if model != DEEPINFRA_MODEL:
            raise EmbeddingError(f"GOLDEN_EMBEDDING_MODEL must be {DEEPINFRA_MODEL}")
        if dimensions != 1024:
            raise EmbeddingError("GOLDEN_EMBEDDING_DIMENSIONS must be 1024")
        headers["Authorization"] = f"Bearer {key}"
        payload = {"model": model, "input": text, "encoding_format": "float"}
    elif dimensions <= 0:
        raise EmbeddingError("GOLDEN_EMBEDDING_DIMENSIONS must be positive")

    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    async with httpx.AsyncClient() as client:
        for attempt in range(3):
            remaining = deadline - loop.time()
            if remaining <= 0:
                raise EmbeddingError("Embedding request exceeded its timeout budget")
            delay = 0.1 * 2**attempt
            try:
                async with asyncio.timeout(remaining):
                    response = await client.post(
                        endpoint, headers=headers, json=payload, timeout=remaining
                    )
            except TimeoutError:
                raise EmbeddingError("Embedding request exceeded its timeout budget") from None
            except httpx.RequestError:
                error = EmbeddingError("Embedding request failed")
            else:
                status = response.status_code
                if response.is_success:
                    return _read_vector(response, deepinfra=deepinfra, dimensions=dimensions)
                error = EmbeddingError(f"Embedding request failed (HTTP {status})")
                if status != 429 and status < 500:
                    raise error
                retry_after = response.headers.get("Retry-After", "")
                if retry_after.isascii() and retry_after.isdecimal():
                    delay = max(delay, float(retry_after))
            if attempt == 2:
                raise error
            if delay >= deadline - loop.time():
                raise EmbeddingError("Embedding request exceeded its timeout budget")
            await asyncio.sleep(delay)
