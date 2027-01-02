"""Scenario and edge-case tests for Live Weather Telemetry MCP Server (weather)."""

from __future__ import annotations

from unittest.mock import AsyncMock

import httpx
import pytest

from conftest import MCP_CONTAINERS_DIR, load_from_dir

weather_mod, _ = load_from_dir(MCP_CONTAINERS_DIR / "weather", "weather")


def _http_err(code: int) -> httpx.HTTPStatusError:
    req = httpx.Request("GET", "https://api.openweathermap.org/data/3.0/onecall")
    resp = httpx.Response(code, request=req, text=f"HTTP {code}")
    return httpx.HTTPStatusError(f"Error {code}", request=req, response=resp)


@pytest.mark.asyncio
async def test_sc_wth_001_current_weather_falls_back_from_owm_to_weatherapi(monkeypatch):
    """SC-WTH-001: get_current_weather automatically falls back to WeatherAPI when OpenWeatherMap fails."""
    monkeypatch.setattr(
        weather_mod,
        "_get_weather_from_openweathermap",
        AsyncMock(return_value={"success": False, "error": "OWM 401 unauthorized"}),
    )
    monkeypatch.setattr(
        weather_mod,
        "_get_weather_from_weatherapi",
        AsyncMock(return_value={"success": True, "source": "WeatherAPI", "temperature": 28.5}),
    )

    res = await weather_mod.get_current_weather(lat=30.9, lon=75.85)
    assert res["success"] is True
    assert res["source"] == "WeatherAPI"


@pytest.mark.asyncio
async def test_sc_wth_002_forecast_use_fallback_routes_directly_to_weatherapi_and_clamps_days(monkeypatch):
    """SC-WTH-002: get_weather_forecast routes directly to WeatherAPI when use_fallback=True and clamps days to 16."""
    captured = {}

    async def fake_wapi(**kwargs):
        captured.update(kwargs)
        return {"success": True, "days": kwargs["days"]}

    monkeypatch.setattr(weather_mod, "_get_forecast_from_weatherapi", fake_wapi)

    res = await weather_mod.get_weather_forecast(lat=28.61, lon=77.20, days=25, use_fallback=True)
    assert res["success"] is True
    assert captured["days"] == 16


@pytest.mark.asyncio
async def test_ec_wth_001_coordinate_bounds_xor_and_units_validation():
    """EC-WTH-001 [EDGE CASE]: Reject out-of-range lat/lon, single orphan coordinate, invalid units, and days < 1."""
    with pytest.raises(ValueError, match="Invalid latitude"):
        await weather_mod.get_current_weather(lat=95.0, lon=77.0)

    with pytest.raises(ValueError, match="Invalid longitude"):
        await weather_mod.get_current_weather(lat=28.0, lon=185.0)

    with pytest.raises(ValueError, match="Provide both 'lat' and 'lon'"):
        await weather_mod.get_current_weather(lat=28.0, lon=None)

    with pytest.raises(ValueError, match="Invalid units"):
        await weather_mod.get_current_weather(lat=28.0, lon=77.0, units="celsius")

    with pytest.raises(ValueError, match="days must be >= 1"):
        await weather_mod.get_weather_forecast(lat=28.0, lon=77.0, days=0)


@pytest.mark.asyncio
async def test_ec_wth_002_location_info_missing_api_key_and_invalid_type(monkeypatch):
    """EC-WTH-002 [EDGE CASE]: get_location_info fails cleanly when GEOAPIFY_API_KEY is unset or location_type is invalid."""
    monkeypatch.delenv("GEOAPIFY_API_KEY", raising=False)
    res_no_key = await weather_mod.get_location_info(lat=28.61, lon=77.20)
    assert res_no_key["success"] is False
    assert "GEOAPIFY_API_KEY" in res_no_key["error"]

    monkeypatch.setenv("GEOAPIFY_API_KEY", "dummy-geoapify-key")
    res_bad_type = await weather_mod.get_location_info(lat=28.61, lon=77.20, location_type="galaxy")
    assert res_bad_type["success"] is False
    assert "Invalid location_type" in res_bad_type["error"]


@pytest.mark.asyncio
async def test_ec_wth_003_retry_with_backoff_retries_502_and_skips_401(monkeypatch):
    """EC-WTH-003 [EDGE CASE]: retry_with_backoff retries transient 502 errors and fails immediately on 401."""
    monkeypatch.setattr(weather_mod.asyncio, "sleep", AsyncMock())

    attempts = 0

    async def transient_502():
        nonlocal attempts
        attempts += 1
        if attempts < 2:
            raise _http_err(502)
        return "ok"

    assert await weather_mod.retry_with_backoff(transient_502, max_retries=3) == "ok"
    assert attempts == 2

    unauth_attempts = 0

    async def fail_401():
        nonlocal unauth_attempts
        unauth_attempts += 1
        raise _http_err(401)

    with pytest.raises(httpx.HTTPStatusError):
        await weather_mod.retry_with_backoff(fail_401, max_retries=3)
    assert unauth_attempts == 1
