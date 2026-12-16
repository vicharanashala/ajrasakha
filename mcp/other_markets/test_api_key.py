"""The data.gov.in key must come from the environment and never show up in errors."""
import asyncio
import sys
import types

import httpx
import pytest

# The browser and aiohttp packages are not needed to test the key handling.
for _name in ("aiohttp", "yarl", "playwright", "playwright.async_api"):
    try:
        __import__(_name)
    except ImportError:
        sys.modules[_name] = types.ModuleType(_name)
sys.modules["playwright.async_api"].__dict__.setdefault("async_playwright", None)

import market_data_gov as mdg
import server


def test_no_key_in_the_source():
    import pathlib
    import re
    for name in ("server.py", "market_data_gov.py"):
        assert not re.search(r"[0-9a-f]{40,}", pathlib.Path(__file__).with_name(name).read_text())


def test_missing_key_is_a_clear_error(monkeypatch):
    monkeypatch.setattr(mdg, "API_KEY", "")
    assert "DATA_GOV_IN_API_KEY" in asyncio.run(mdg._request({}))["error"]
    monkeypatch.delenv("DATA_GOV_IN_API_KEY", raising=False)
    assert "DATA_GOV_IN_API_KEY" in asyncio.run(getattr(server.get_daily_market_prices, "fn", server.get_daily_market_prices)(limit=1))["error"]


def test_key_is_hidden_in_errors(monkeypatch):
    secret = "s3cretKEY123"
    monkeypatch.setattr(mdg, "API_KEY", secret)
    monkeypatch.setattr(mdg, "RETRIES", 1)

    class Boom:
        def __init__(self, *a, **k): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url, params=None):
            raise httpx.ConnectError(f"failed for {url}?api-key={secret}&format=json")

    monkeypatch.setattr(mdg.httpx, "AsyncClient", Boom)
    out = asyncio.run(mdg._request({}))
    assert secret not in str(out) and not out["success"]
    assert secret not in mdg._redact(f"https://x?api-key={secret}&a=1") and "api-key=***" in mdg._redact(f"?api-key={secret}")
