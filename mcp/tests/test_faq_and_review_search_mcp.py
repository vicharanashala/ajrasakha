"""Scenario and edge-case tests for FAQ & Agricultural Review Search MCP Servers."""

from __future__ import annotations

import json
from unittest.mock import MagicMock

import pytest

from conftest import MCP_CONTAINERS_DIR, load_from_dir

faq_mod, _ = load_from_dir(MCP_CONTAINERS_DIR / "faq", "faq", mock_pymongo=True)
rev_search_mod, _ = load_from_dir(
    MCP_CONTAINERS_DIR / "review-search-mcp", "review_search_mcp", mock_pymongo=True
)


@pytest.mark.asyncio
async def test_sc_faq_001_search_faq_ranks_by_cosine_similarity_and_filters_threshold(monkeypatch):
    """SC-FAQ-001: search_faq ranks matching FAQ entries descending by cosine similarity and excludes low-scoring entries."""
    fake_embedder = MagicMock()
    fake_embedder.get_text_embedding.return_value = [1.0, 0.0, 0.0]
    monkeypatch.setattr(faq_mod.Settings, "embed_model", fake_embedder)

    fake_collection = MagicMock()
    fake_collection.find.return_value = [
        {"title": "Leaf Folder Control", "link": "https://yt/1", "query": "leaf folder rice", "english_answer": "Use Cartap", "embedding": [0.95, 0.05, 0.0]},
        {"title": "Unrelated Tractor", "link": "https://yt/2", "query": "tractor", "english_answer": "Engine oil", "embedding": [0.0, 1.0, 0.0]},
    ]
    monkeypatch.setattr(faq_mod, "db_collection", fake_collection)

    res = await faq_mod.search_faq("How to control leaf folder in rice?", max_results=5, min_similarity=0.5)
    assert res["status"] == "success"
    assert res["total_results"] == 1
    assert res["results"][0]["title"] == "Leaf Folder Control"


def test_sc_faq_002_review_search_extracts_answer_and_metadata_fallbacks(monkeypatch):
    """SC-FAQ-002: search_reviews extracts answers via regex or aiInitialAnswer fallback and enriches crop/state."""
    docs = [
        {
            "_id": "q1",
            "question": "How to manage blight in potato in Punjab?",
            "text": "How to manage blight in potato?\n\nAnswer: Spray Mancozeb 75 WP at 2.5 g/liter.",
            "details": {},
            "embedding": [0.6, 0.8, 0.0],
        },
        {
            "_id": "q2",
            "question": "Yellow rust in wheat?",
            "text": "Yellow rust in wheat?",
            "aiInitialAnswer": "Spray Propiconazole 25 EC at 1 ml per liter of water.",
            "details": {"crop": "Wheat", "state": "Haryana", "district": "Karnal"},
            "embedding": [0.6, 0.8, 0.0],
        },
        {
            "_id": "q3",
            "question": "Too short answer",
            "text": "Q\n\nAnswer: ok",
            "details": {},
            "embedding": [0.6, 0.8, 0.0],
        },
    ]

    fake_coll = MagicMock()
    fake_coll.find.return_value = docs
    monkeypatch.setattr(rev_search_mod, "collection", fake_coll)
    monkeypatch.setattr(rev_search_mod, "users_collection", None)

    results = rev_search_mod.search_reviews("blight in potato", top_k=5)
    assert len(results) == 2
    assert "Mancozeb" in results[0]["answer"]
    assert results[0]["metadata"]["crop"] == "Potato"
    assert results[0]["metadata"]["state"] == "Punjab"
    assert "Propiconazole" in results[1]["answer"]
    assert results[1]["metadata"]["district"] == "Karnal"


@pytest.mark.asyncio
async def test_ec_faq_001_empty_query_and_zero_vector_cosine_safety():
    """EC-FAQ-001 [EDGE CASE]: Empty/whitespace queries return structured errors; zero vectors yield 0.0 similarity without ZeroDivisionError."""
    res_faq = await faq_mod.search_faq("   ")
    assert res_faq["status"] == "error"
    assert "empty" in res_faq["message"].lower()

    assert faq_mod.cosine_similarity([0.0, 0.0], [1.0, 0.0]) == 0.0

    res_rev = json.loads(await rev_search_mod.search_agricultural_reviews("   "))
    assert "error" in res_rev

    with pytest.raises(ValueError, match="empty"):
        rev_search_mod.generate_embedding("   ")


@pytest.mark.asyncio
async def test_ec_faq_002_clamps_bounds_and_handles_db_init_failure(monkeypatch):
    """EC-FAQ-002 [EDGE CASE]: max_results/min_similarity bounds clamp safely; DB connection failure returns structured error."""
    monkeypatch.setattr(faq_mod, "db_collection", None)
    monkeypatch.setattr(faq_mod, "initialize_connections", lambda: False)

    res = await faq_mod.search_faq("wheat", max_results=999, min_similarity=5.0)
    assert res["status"] == "error"
    assert "database" in res["message"].lower()
