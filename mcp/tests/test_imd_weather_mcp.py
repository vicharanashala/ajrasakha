"""Scenario and edge-case tests for IMD Weather Observation MCP Server (imd_weather)."""

from __future__ import annotations

from unittest.mock import MagicMock

import pytest
import requests

from conftest import MCP_CONTAINERS_DIR, load_from_dir

imd_mcp_mod, imd_siblings = load_from_dir(MCP_CONTAINERS_DIR / "imd_weather", "mcp_app")
imd_svc_mod = imd_siblings["service"]
imd_common_mod = imd_siblings["common"]


def _build_mock_service():
    svc = imd_svc_mod.LatLonWeatherService(
        city_base="http://mock-city/api",
        mausam_base="http://mock-mausam/api",
    )
    return svc


def test_sc_imd_001_resolve_state_sid_iso_and_aliases():
    """SC-IMD-001: resolve_state_sid maps ISO3166-2-lvl4 codes and state aliases (Orissa, Pondicherry, NCT) accurately."""
    svc = _build_mock_service()
    assert svc.resolve_state_sid(None, {"ISO3166-2-lvl4": "IN-PB"}) == 34
    assert svc.resolve_state_sid("Orissa") == 10
    assert svc.resolve_state_sid("Pondicherry") == 33
    assert svc.resolve_state_sid("NCT of Delhi") == 7
    assert svc.resolve_state_sid("Unknownland") is None


def test_sc_imd_002_nearest_forecast_and_aws_station_selection(monkeypatch):
    """SC-IMD-002: Forecast and AWS endpoints pick the closest station via Haversine distance."""
    svc = _build_mock_service()

    def fake_get_json(base, path, params=None):
        if "cityweather_loc.php" in path:
            return [
                {"Station_Name": "FarStation", "Latitude": "28.0", "Longitude": "77.0", "Todays_Forecast": "Cloudy"},
                {"Station_Name": "Ludhiana", "Latitude": "30.90", "Longitude": "75.85", "Todays_Forecast": "Clear", "Day_2_Max_Temp": "32"},
            ]
        if "aws_data_api.php" in path:
            return [
                {"STATION": "Patiala_AWS", "Latitude": "30.33", "Longitude": "76.38", "CURR_TEMP": "29.5"},
                {"STATION": "Ludhiana_AWS", "Latitude": "30.91", "Longitude": "75.86", "CURR_TEMP": "31.0"},
            ]
        return []

    monkeypatch.setattr(svc, "_get_json", fake_get_json)

    fc = svc.get_forecast_bundle(30.901, 75.857)
    assert fc["success"] is True
    assert fc["today"]["station"] == "Ludhiana"
    assert len(fc["forecast"]) == 6
    assert fc["today"]["distance_to_station_km"] < 2.0

    aws = svc.get_nearest_aws(30.901, 75.857, "Punjab", {"ISO3166-2-lvl4": "IN-PB"})
    assert aws["success"] is True
    assert aws["imd_state_sid"] == 34
    assert aws["station"]["name"] == "Ludhiana_AWS"


def test_sc_imd_003_fetch_by_type_supports_all_aliases_and_district_lookup(monkeypatch):
    """SC-IMD-003: fetch_by_type handles aliases (live, warnings, sub-rainfall, full) and resolves district OBJ_ID."""
    svc = _build_mock_service()

    monkeypatch.setattr(
        svc,
        "reverse_geocode",
        lambda lat, lon: {
            "state": "Punjab",
            "district_guess": "District Rupnagar",
            "raw_address": {"ISO3166-2-lvl4": "IN-PB"},
        },
    )

    def fake_get_json(base, path, params=None):
        if "districtwise_rainfall_api.php" in path and not params:
            return [{"OBJ_ID": "412", "State": "PUNJAB", "District": "RUPNAGAR"}]
        if "warnings_district_api.php" in path:
            return [{"district": "RUPNAGAR", "day1_warning": "No Warning"}]
        if "districtwise_rainfall_api.php" in path and params == {"id": 412}:
            return [{"OBJ_ID": "412", "actual_mm": 12.4}]
        if "api_5d_subdivisional_rf.php" in path:
            return [{"SUBDIV": "Punjab", "date_obs": "2026-07-01", "day1_distribution": "Fairly Widespread"}]
        return []

    monkeypatch.setattr(svc, "_get_json", fake_get_json)

    dist_res = svc.fetch_by_type(30.96, 76.53, "district-all")
    assert dist_res["success"] is True
    assert dist_res["district_obj_id"] == 412
    assert dist_res["matched_district"] == "RUPNAGAR"

    sub_rf = svc.fetch_by_type(0.0, 0.0, "sub-rainfall")
    assert sub_rf["success"] is True
    assert sub_rf["data_type"] == "subdivision_rainfall"
    assert sub_rf["result"]["total_subdivisions"] == 1


@pytest.mark.asyncio
async def test_sc_imd_004_mcp_tool_wrapper_forwards_to_service(monkeypatch):
    """SC-IMD-004: imd_weather MCP tool wrapper delegates to LatLonWeatherService.fetch_by_type."""
    fake_svc = MagicMock()
    fake_svc.fetch_by_type.return_value = {"success": True, "data_type": "forecast", "result": {"today": {}}}
    monkeypatch.setattr(imd_mcp_mod, "get_service", lambda: fake_svc)

    res = await imd_mcp_mod.imd_weather(latitude=28.61, longitude=77.20, data_type="forecast")
    assert res["success"] is True
    fake_svc.fetch_by_type.assert_called_once_with(28.61, 77.20, "forecast")


def test_ec_imd_001_unknown_data_type_and_reverse_geocode_outage(monkeypatch):
    """EC-IMD-001 [EDGE CASE]: Invalid data_type returns supported list; Nominatim outage returns clean failure."""
    svc = _build_mock_service()
    bad = svc.fetch_by_type(28.6, 77.2, "satellite_radar")
    assert bad["success"] is False
    assert "Unknown data_type" in bad["error"]

    monkeypatch.setattr(svc, "reverse_geocode", MagicMock(side_effect=requests.Timeout("Nominatim 504")))
    outage = svc.fetch_by_type(28.6, 77.2, "current")
    assert outage["success"] is False
    assert "Reverse geocode failed" in outage["error"]


def test_ec_imd_002_bundle_isolates_partial_subsystem_failures(monkeypatch):
    """EC-IMD-002 [EDGE CASE]: In bundle mode, forecast still succeeds even when Nominatim & district resolution fail."""
    svc = _build_mock_service()
    monkeypatch.setattr(svc, "reverse_geocode", MagicMock(side_effect=RuntimeError("OSM down")))
    monkeypatch.setattr(svc, "get_forecast_bundle", lambda lat, lon: {"success": True, "today": {"station": "Delhi"}})

    res = svc.bundle(28.61, 77.20)
    assert res["forecast"]["success"] is True
    assert "error" in res["geocode"]
    assert res["nearest_aws"]["success"] is False


def test_ec_imd_003_ttl_cache_prevents_redundant_fetches_and_expires(monkeypatch):
    """EC-IMD-003 [EDGE CASE]: _TTLCache serves cached data within TTL and reloads after expiry."""
    now = [100.0]
    monkeypatch.setattr(imd_svc_mod.time, "monotonic", lambda: now[0])

    calls = 0

    def loader():
        nonlocal calls
        calls += 1
        return [{"calls": calls}]

    cache = imd_svc_mod._TTLCache(ttl_seconds=60.0)
    assert cache.get(loader) == [{"calls": 1}]
    now[0] = 130.0
    assert cache.get(loader) == [{"calls": 1}]
    now[0] = 161.0
    assert cache.get(loader) == [{"calls": 2}]


@pytest.mark.asyncio
async def test_ec_imd_004_mcp_tool_catches_unexpected_service_exception(monkeypatch):
    """EC-IMD-004 [EDGE CASE]: imd_weather MCP tool catches unhandled service exceptions and returns {success: False}."""
    fake_svc = MagicMock()
    fake_svc.fetch_by_type.side_effect = ValueError("corrupted upstream json")
    monkeypatch.setattr(imd_mcp_mod, "get_service", lambda: fake_svc)

    res = await imd_mcp_mod.imd_weather(latitude=28.61, longitude=77.20, data_type="bundle")
    assert res["success"] is False
    assert "corrupted upstream json" in res["error"]
