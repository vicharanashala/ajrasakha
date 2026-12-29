"""Tests for recent Golden API, V1 crop prefilter, and embedding verification updates (a814e4b07)."""

from __future__ import annotations

import json
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from pymongo.errors import OperationFailure

from .. import golden_api, golden_core, verify_golden_embeddings


def test_sc_gold_api_001_operation_failure_31082_returns_503():
    """SC-GOLD-API-001: MongoDB SearchNotEnabled (code 31082) returns HTTP 503 with clear Atlas Search message."""
    exc = OperationFailure("Atlas Search not enabled", code=31082)
    with patch.object(golden_api, "gdb_search", AsyncMock(side_effect=exc)):
        client = TestClient(golden_api.app, raise_server_exceptions=False)
        res = client.post(
            "/v1/gdb/search",
            json={"rephrased_query": "How to manage wheat rust?", "crop": "Wheat", "state": "Punjab"},
        )

    assert res.status_code == 503
    assert "Atlas Search and Vector Search enabled" in res.json()["detail"]


def test_ec_gold_api_001_other_operation_failure_reraises():
    """EC-GOLD-API-001 [EDGE CASE]: Non-31082 OperationFailure errors are not masked as 503."""
    exc = OperationFailure("Unauthorized", code=13)
    with patch.object(golden_api, "gdb_search", AsyncMock(side_effect=exc)):
        client = TestClient(golden_api.app, raise_server_exceptions=False)
        res = client.post(
            "/v1/gdb/search",
            json={"rephrased_query": "How to manage wheat rust?", "crop": "Wheat", "state": "Punjab"},
        )

    assert res.status_code == 500


@pytest.mark.asyncio
async def test_sc_gold_core_001_v1_embedding_field_uses_equality_crop_prefilter():
    """SC-GOLD-CORE-001: vector_rag_search uses equality crop filter for V1 'embedding' and $regex for V2 'question_embedding'."""
    captured_filters: list[dict] = []

    async def fake_vector_search_questions(*, query_vector, k, meta_filter, embedding_field):
        captured_filters.append(dict(meta_filter))
        return []

    with (
        patch.object(golden_core, "_embed_text", AsyncMock(return_value=[0.1] * 1024)),
        patch.object(golden_core, "_vector_search_questions", side_effect=fake_vector_search_questions),
    ):
        await golden_core.vector_rag_search(
            "aphids in mustard",
            "mustard",
            "all",
            embedding_field="embedding",
            use_keyword_crop_match=True,
        )
        await golden_core.vector_rag_search(
            "aphids in mustard",
            "mustard",
            "all",
            embedding_field="question_embedding",
            use_keyword_crop_match=True,
        )

    assert len(captured_filters) == 2
    assert captured_filters[0]["details.normalised_crop"] == "Mustard"
    assert captured_filters[1]["details.normalised_crop"] == {"$options": "i", "$regex": "Mustard"}


def test_sc_gold_emb_verify_001_load_samples_prompts_and_dimension_mismatch(tmp_path, capsys):
    """SC-GOLD-EMB-VERIFY-001: verify_golden_embeddings validates JSONL samples, model prompts, and reports dimension mismatches."""
    export_path = tmp_path / "export.jsonl"
    export_path.write_text(
        json.dumps(
            {
                "field": "embedding",
                "vector": [1.0] * 768,
                "inputs": {"query": "When should I irrigate wheat?"},
                "cohort": "smoke",
            }
        )
        + "\n",
        encoding="utf-8",
    )

    samples = verify_golden_embeddings.load_samples(str(export_path), limit=10)
    assert len(samples) == 1

    bge_prompts = verify_golden_embeddings.prompts("BAAI/bge-large-en-v1.5")
    assert "no_prefix" in bge_prompts and "retrieval_query" in bge_prompts

    gemma_prompts = verify_golden_embeddings.prompts("google/embeddinggemma-300m")
    assert "retrieval_document" in gemma_prompts

    verify_golden_embeddings.compare("BAAI/bge-large-en-v1.5", "main", samples, local_files_only=True)
    out = json.loads(capsys.readouterr().out.strip())
    assert out["status"] == "dimension_mismatch"
    assert out["stored_dimensions"] == 768
    assert out["candidate_dimensions"] == 1024
