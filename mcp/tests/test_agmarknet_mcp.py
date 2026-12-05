"""Scenario and edge-case tests for Agmarknet APMC Mandi MCP Server (agmarknet-mcp)."""

from __future__ import annotations

from datetime import date as date_type
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

from conftest import MCP_CONTAINERS_DIR, load_from_dir

agmarknet_mod, _ = load_from_dir(MCP_CONTAINERS_DIR / "agmarknet-mcp", "server_agmarknet")


def _http_status_error(code: int, text: str = "error") -> httpx.HTTPStatusError:
    req = httpx.Request("GET", "https://api.agmarknet.gov.in/v1/dashboard-data/")
    resp = httpx.Response(code, request=req, text=text)
    return httpx.HTTPStatusError(f"HTTP {code}", request=req, response=resp)


@pytest.mark.asyncio
async def test_sc_agm_001_resolve_dashboard_filters_success(monkeypatch):
    """SC-AGM-001: Resolve human-readable state, district, and market names to numeric Agmarknet IDs."""
    payload = {
        "status": True,
        "data": {
            "state_data": [{"state_name": "Kerala", "state_id": 12}],
            "market_data": [
                {"state_id": 12, "district_id": 101, "district_name": "Alappuzha", "id": 5001, "mkt_name": "Aroor APMC"},
                {"state_id": 12, "district_id": 102, "district_name": "Ernakulam", "id": 5002, "mkt_name": "Kochi Market"},
            ],
        },
    }
    monkeypatch.setattr(agmarknet_mod, "_request", AsyncMock(return_value=payload))

    res = await agmarknet_mod.get_dashboard_filters(
        state_name="kerala",
        district_name="alappuzha",
        market_name="aroor apmc",
    )

    assert res["success"] is True
    assert res["state"] == {"name": "Kerala", "id": 12}
    assert res["district"] == {"name": "alappuzha", "id": 101}
    assert res["market"] == {"name": "Aroor APMC", "id": 5001}


@pytest.mark.asyncio
async def test_sc_agm_002_get_dashboard_data_encodes_filters_and_defaults_today(monkeypatch):
    """SC-AGM-002: get_dashboard_data JSON-encodes list filters and defaults date to today's ISO date."""
    captured = {}

    async def fake_request(path, params=None):
        captured["path"] = path
        captured["params"] = params
        return {"status": True, "data": {"records": [{"cmdt_name": "Wheat", "modal_price": 2400}]}}

    monkeypatch.setattr(agmarknet_mod, "_request", fake_request)

    res = await agmarknet_mod.get_dashboard_data(
        dashboard="marketwise_price_arrival",
        group=[1],
        commodity=[10, 11],
        state=6,
        district=[21],
        market=[301],
        limit=25,
    )

    assert res["status"] is True
    assert captured["path"] == "dashboard-data/"
    assert captured["params"]["date"] == date_type.today().isoformat()
    assert captured["params"]["commodity"] == "[10, 11]"
    assert captured["params"]["district"] == "[21]"


@pytest.mark.asyncio
async def test_sc_agm_003_dynamic_price_arrival_multi_page_filtering(monkeypatch):
    """SC-AGM-003: marketwise_price_arrival_dynamic paginates and filters by commodity, group, and trend."""
    pages = {
        1: {
            "pagination": {"total_count": "3", "next_page": "https://api.agmarknet.gov.in/page=2"},
            "data": {
                "records": [
                    {"cmdt_name": "Wheat", "cmdt_grp_name": "Cereals", "trend": "up"},
                    {"cmdt_name": "Tomato", "cmdt_grp_name": "Vegetables", "trend": "down"},
                ]
            },
        },
        2: {
            "pagination": {"total_count": "3", "next_page": None},
            "data": {
                "records": [
                    {"cmdt_name": "Durum Wheat", "cmdt_grp_name": "Cereals", "trend": "up"},
                ]
            },
        },
    }

    async def fake_get_dashboard_data(**kwargs):
        return pages[kwargs["page"]]

    monkeypatch.setattr(agmarknet_mod, "get_dashboard_data", fake_get_dashboard_data)

    res = await agmarknet_mod.marketwise_price_arrival_dynamic(
        date="2026-03-01",
        commodity_contains="wheat",
        commodity_group_contains="cereal",
        trend="UP",
        max_pages=5,
    )

    assert res["status"] == "success"
    assert res["meta"]["pages_fetched"] == 2
    assert res["meta"]["matched_count"] == 2
    assert res["meta"]["unique_commodities"] == ["Durum Wheat", "Wheat"]


@pytest.mark.asyncio
async def test_ec_agm_001_invalid_limit_raises_value_error():
    """EC-AGM-001 [EDGE CASE]: get_dashboard_data rejects limit < 1 with explicit ValueError."""
    with pytest.raises(ValueError, match="limit must be >= 1"):
        await agmarknet_mod.get_dashboard_data(dashboard="marketwise_price_arrival", limit=0)


@pytest.mark.asyncio
async def test_ec_agm_002_retry_on_429_and_5xx_fast_fail_on_404(monkeypatch):
    """EC-AGM-002 [EDGE CASE]: Retry 429/5xx with backoff, but never retry non-429 4xx client errors."""
    monkeypatch.setattr(agmarknet_mod.asyncio, "sleep", AsyncMock())

    calls_429 = 0

    async def flaky_429():
        nonlocal calls_429
        calls_429 += 1
        if calls_429 < 3:
            raise _http_status_error(429)
        return "recovered"

    assert await agmarknet_mod._retry_with_backoff(flaky_429, max_retries=3) == "recovered"
    assert calls_429 == 3

    calls_404 = 0

    async def fast_fail_404():
        nonlocal calls_404
        calls_404 += 1
        raise _http_status_error(404)

    with pytest.raises(httpx.HTTPStatusError):
        await agmarknet_mod._retry_with_backoff(fast_fail_404, max_retries=3)
    assert calls_404 == 1


@pytest.mark.asyncio
async def test_ec_agm_003_filter_unknown_state_returns_available_states(monkeypatch):
    """EC-AGM-003 [EDGE CASE]: Unknown state name returns helpful error and available_states list."""
    payload = {
        "status": True,
        "data": {
            "state_data": [{"state_name": "Punjab", "state_id": 1}, {"state_name": "Haryana", "state_id": 2}],
            "market_data": [],
        },
    }
    monkeypatch.setattr(agmarknet_mod, "_request", AsyncMock(return_value=payload))

    res = await agmarknet_mod.get_dashboard_filters(state_name="Atlantis")
    assert res["success"] is True
    assert "not found" in res["state"]["error"]
    assert [s["name"] for s in res["available_states"]] == ["Punjab", "Haryana"]


@pytest.mark.asyncio
async def test_ec_agm_004_http_and_network_errors_return_structured_failure(monkeypatch):
    """EC-AGM-004 [EDGE CASE]: Upstream HTTP 500 or ConnectError returns structured failure dict without crashing."""
    monkeypatch.setattr(agmarknet_mod, "_request", AsyncMock(side_effect=_http_status_error(503, "Service Unavailable")))
    res_http = await agmarknet_mod.get_dashboard_data(dashboard="marketwise_price_arrival")
    assert res_http["success"] is False
    assert res_http["error"] == "api_error"
    assert res_http["status_code"] == 503

    monkeypatch.setattr(agmarknet_mod, "_request", AsyncMock(side_effect=httpx.ConnectError("DNS failed")))
    res_net = await agmarknet_mod.agmarknet_get("dashboard-filters/")
    assert res_net["success"] is False
    assert res_net["error"] == "request_failed"
    assert "DNS failed" in res_net["detail"]


@pytest.mark.asyncio
async def test_ec_agm_005_dynamic_pagination_halts_on_upstream_error(monkeypatch):
    """EC-AGM-005 [EDGE CASE]: Dynamic multi-page fetch aborts cleanly and propagates error if page 2 fails."""
    responses = [
        {"pagination": {"next_page": "p2"}, "data": {"records": [{"cmdt_name": "Rice"}]}},
        {"success": False, "error": "api_error", "status_code": 502},
    ]

    async def fake_get_dashboard_data(**kwargs):
        return responses[kwargs["page"] - 1]

    monkeypatch.setattr(agmarknet_mod, "get_dashboard_data", fake_get_dashboard_data)
    res = await agmarknet_mod.marketwise_price_arrival_dynamic(max_pages=4)
    assert res["success"] is False
    assert res["status_code"] == 502
