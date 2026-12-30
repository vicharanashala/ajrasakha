"""Units and grades on /v1/mandi/{id}/prices/nearby (the endpoint test_api.py predates)."""
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock

from bson import ObjectId
from fastapi.testclient import TestClient

import main

client = TestClient(main.app)
HEADERS = {"X-API-Key": "test-key"}


def _setup(monkeypatch, listings, price_unit=None):
    pid, cid, mid = ObjectId(), ObjectId(), ObjectId()
    cols = {"available_mandi": MagicMock(), main.LISTINGS: MagicMock(), main.PRODUCTS: MagicMock(), main.CROPS: MagicMock()}
    cols["available_mandi"].count_documents.return_value = 1
    when = datetime.now(timezone.utc) - timedelta(days=1)
    cols[main.LISTINGS].aggregate.return_value = [
        {"_id": ObjectId(), "mandi_id": mid, "product_id": pid, "variety": "----", **extra,
         "latest": {"date": when, "modal_price": modal, "min_price": modal, "max_price": modal}}
        for extra, modal in listings
    ]
    cols[main.PRODUCTS].find.return_value.max_time_ms.return_value = [{"_id": pid, "crop_id": cid, "price_unit": price_unit}]
    cols[main.CROPS].find.return_value.max_time_ms.return_value = [{"_id": cid, "name": "Aster"}]
    db = MagicMock()
    db.__getitem__.side_effect = lambda k: cols[k]
    monkeypatch.setattr(main, "get_db", lambda: db)
    monkeypatch.setattr(main, "_API_KEYS", ["test-key"])
    return mid


def _rows(monkeypatch, listings, **kw):
    mid = _setup(monkeypatch, listings, **kw)
    r = client.get(f"/v1/mandi/{mid}/prices/nearby", headers=HEADERS)
    assert r.status_code == 200
    return r.json()["data"]


def test_same_crop_in_two_units_gives_two_rows(monkeypatch):
    rows = _rows(monkeypatch, [({}, 5000), ({"unit": "nag"}, 15)])
    assert sorted((r["unit"], r["modal"]) for r in rows) == [("Rs/nag", 15), ("Rs/quintal", 5000)]


def test_same_crop_in_two_grades_gives_two_rows(monkeypatch):
    rows = _rows(monkeypatch, [({"grade": "Grade A"}, 7500), ({"grade": "Grade B"}, 3125)])
    assert sorted((r["grade"], r["modal"]) for r in rows) == [("Grade A", 7500), ("Grade B", 3125)]


def test_a_listing_without_unit_or_grade_is_unchanged(monkeypatch):
    (row,) = _rows(monkeypatch, [({}, 2100)])
    assert (row["unit"], row["grade"], row["modal"]) == ("Rs/quintal", None, 2100)


def test_the_product_unit_is_used_when_the_listing_has_none(monkeypatch):
    (row,) = _rows(monkeypatch, [({}, 2100)], price_unit="Rs/kg")
    assert row["unit"] == "Rs/kg"
