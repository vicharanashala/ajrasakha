from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import gap_report as gr
from api import app

SAMPLE = Path(__file__).resolve().parents[1] / "sample_data.json"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("GAP_REPORT_DIR", str(tmp_path))
    return TestClient(app)


@pytest.fixture
def ready(client, tmp_path, monkeypatch):
    monkeypatch.setattr("sys.argv", ["gap_report.py", "--input", str(SAMPLE),
                                     "--as-of", "2026-12-30", "--out", str(tmp_path)])
    gr.main()
    return client


def test_clear_message_before_the_first_report(client):
    response = client.get("/api/report")
    assert response.status_code == 404
    assert "gap_report.py" in response.json()["detail"]


def test_report_has_totals_heatmap_and_outreach(ready):
    data = ready.get("/api/report").json()
    assert (data["read"], data["real_gaps"]) == (44, 40)
    assert "Wheat" in data["crops"] and data["outreach"][0]["state"] == "Punjab"
    assert {"crop", "state", "domain", "gaps", "answers", "level"} == set(data["heatmap"]["cells"][0])


def test_gaps_are_ranked_and_can_be_filtered(ready):
    assert [g["rank"] for g in ready.get("/api/gaps?limit=3").json()["gaps"]] == [1, 2, 3]
    wheat = ready.get("/api/gaps?crop=Wheat&state=Haryana").json()
    assert wheat["total"] >= 1
    assert all(g["crop"] == "Wheat" and "Haryana" in g["states"] for g in wheat["gaps"])
    assert ready.get("/api/gaps?crop=Nothing").json() == {"total": 0, "gaps": []}


def test_bad_limit_is_refused(ready):
    assert ready.get("/api/gaps?limit=0").status_code == 422


def test_farmer_ids_are_never_served(ready):
    assert "F01" not in ready.get("/api/report").text + ready.get("/api/gaps?limit=200").text
