"""Offline tests for Phase 6C semantic evaluation and Phase 6D orchestration."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from ajrasakha.evaluation.multilingual.evaluation_orchestrator import (
    EvaluationMode,
    EvaluationOrchestrator,
    evaluate_response,
)
from ajrasakha.evaluation.multilingual.result_storage import ResultStorage
from ajrasakha.evaluation.multilingual.response_capture import CaptureBatchResult
from ajrasakha.evaluation.multilingual.schemas import (
    CriterionEvaluation,
    CriterionId,
    EvaluationStatus,
    ResponseEvaluation,
)
from ajrasakha.evaluation.multilingual.semantic_evaluator import (
    SemanticEvaluator,
    SemanticMode,
    evaluate_semantic,
)


SEMANTIC_FIXTURE = {
    "answer_relevance": {"status": "passed", "score": 0.92},
    "factual_faithfulness": {"status": "passed", "score": 0.88},
    "agricultural_correctness": {"status": "passed", "score": 0.85},
    "completeness": {"status": "passed", "score": 0.82},
    "practical_usefulness_clarity": {"status": "passed", "score": 0.90},
}


def _scenario():
    return {
        "scenario_id": "pest-001",
        "case_id": "pest-001__en",
        "domain": "Pest",
        "language": "English",
        "script_language": "English",
        "query_text": "How should I monitor maize for fall armyworm?",
        "expected_component": "GDB",
        "scenario_type": "covered",
        "terminology_validation_required": False,
        "relevant_terminology": [],
        "requires_two_hour_disclaimer": False,
        "disclaimer_verification_status": "verified",
    }


def _captured():
    return {
        "test_case_id": "pest-001__en",
        "scenario_id": "pest-001",
        "domain": "Pest",
        "language": "English",
        "response_language": "English",
        "script_language": "English",
        "response_text": "Inspect maize whorls weekly and follow local KVK IPM guidance.",
        "component_used": "golden_dataset",
        "gdb_retrieval_status": "verified",
        "gdb_ids": ["gdb-101"],
        "retrieval_metadata": {
            "golden_retrieval_audit": {
                "status": "selected",
                "selected_question_id": "gdb-101",
            },
            "gdb_tool_message": {
                "exact_match": {
                    "question_id": "gdb-101",
                    "answer": "Inspect maize whorls weekly.",
                }
            },
        },
        "execution_status": "success",
    }


def test_semantic_replay_all_five_dimensions():
    results = evaluate_semantic(
        _scenario(),
        _captured(),
        mode=SemanticMode.REPLAY,
        replay_fixtures={"pest-001__en": SEMANTIC_FIXTURE},
    )
    assert len(results) == 5
    assert all(result.status == EvaluationStatus.PASS for result in results)
    assert all(result.score is not None for result in results)


def test_semantic_missing_fixture_pending_and_missing_response():
    pending = evaluate_semantic(_scenario(), _captured(), mode="replay")
    assert all(result.status == EvaluationStatus.PENDING for result in pending)
    missing = evaluate_semantic(_scenario(), {"response_text": ""})
    assert all(result.status == EvaluationStatus.PENDING for result in missing)


def test_semantic_contradiction_and_malformed_fixture():
    fixture = {
        "answer_relevance": {"status": "passed", "score": 1.0},
        "factual_faithfulness": {
            "status": "passed",
            "score": 1.0,
            "contradiction": True,
            "reason": "Contradicts trusted GDB context.",
        },
    }
    results = evaluate_semantic(
        _scenario(),
        _captured(),
        mode="replay",
        replay_fixtures={"pest-001": fixture},
    )
    by_id = {r.criterion_id: r for r in results}
    assert by_id[CriterionId.FACTUAL_FAITHFULNESS].status == EvaluationStatus.FAIL
    assert by_id[CriterionId.COMPLETENESS].status == EvaluationStatus.PENDING

    malformed = evaluate_semantic(
        _scenario(),
        _captured(),
        mode="replay",
        replay_fixtures={"pest-001": {"answer_relevance": "bad"}},
    )
    assert any(r.status == EvaluationStatus.ERROR for r in malformed)


def test_semantic_live_requires_confirmation_and_mocked_judge(monkeypatch):
    disabled = evaluate_semantic(
        _scenario(),
        _captured(),
        mode="live",
        confirm_live=False,
    )
    assert all(r.status == EvaluationStatus.PENDING for r in disabled)

    monkeypatch.setattr(
        "ajrasakha.evaluation.multilingual.semantic_evaluator.evaluate_case_semantic",
        lambda *args, **kwargs: {
            "overall_status": "passed",
            "metrics": {
                "answer_relevancy": {"status": "passed", "score": 0.9, "reason": "Relevant."},
                "faithfulness": {"status": "missing_evidence", "score": None, "reason": "No context."},
                "agricultural_terminology": {"status": "passed", "score": 0.8, "reason": "Correct."},
            },
        },
    )
    enabled = evaluate_semantic(
        _scenario(),
        _captured(),
        mode="live",
        confirm_live=True,
    )
    by_id = {r.criterion_id: r for r in enabled}
    assert by_id[CriterionId.ANSWER_RELEVANCE].status == EvaluationStatus.PASS
    assert by_id[CriterionId.FACTUAL_FAITHFULNESS].status == EvaluationStatus.PENDING
    assert by_id[CriterionId.COMPLETENESS].status == EvaluationStatus.PENDING


def test_semantic_score_validation():
    from ajrasakha.evaluation.multilingual.semantic_evaluator import SemanticThresholds

    thresholds = SemanticThresholds(pass_threshold=0.8)
    assert thresholds.status_for_score(0.9) == EvaluationStatus.PASS
    assert thresholds.status_for_score(0.7) == EvaluationStatus.PENDING
    assert thresholds.status_for_score(0.4) == EvaluationStatus.FAIL
    with pytest.raises(ValueError):
        SemanticThresholds(pass_threshold=1.1)
    with pytest.raises(ValueError):
        SemanticThresholds(pass_threshold=0.7, acceptable_threshold=0.8)
    with pytest.raises(ValueError):
        SemanticThresholds(pass_threshold=True)
    with pytest.raises(ValueError):
        SemanticThresholds(pass_threshold=0.8, acceptable_threshold=True)
    assert thresholds.status_for_score(0.80) == EvaluationStatus.PASS
    assert thresholds.status_for_score(0.60) == EvaluationStatus.PENDING


def test_replay_score_status_contradictions_and_invalid_scores():
    cases = [
        (
            {"status": "passed", "score": 0.20},
            EvaluationStatus.ERROR,
        ),
        (
            {"status": "failed", "score": 0.95},
            EvaluationStatus.ERROR,
        ),
        (
            {"status": "pending", "score": 0.95},
            EvaluationStatus.PENDING,
        ),
        (
            {"status": "passed"},
            EvaluationStatus.PENDING,
        ),
        (
            {"status": "unknown", "score": 0.90},
            EvaluationStatus.ERROR,
        ),
        (
            {"status": "passed", "score": True},
            EvaluationStatus.ERROR,
        ),
        (
            {"status": "passed", "score": 1.20},
            EvaluationStatus.ERROR,
        ),
    ]
    for dimension, expected in cases:
        fixture = {"answer_relevance": dimension}
        result = evaluate_semantic(
            _scenario(),
            _captured(),
            mode="replay",
            replay_fixtures={"pest-001": fixture},
        )
        assert result[0].status == expected


def test_replay_duplicate_and_agricultural_mapping():
    duplicate_fixture = {
        "criteria": {"answer_relevance": {"status": "passed", "score": 0.90}},
        "metrics": {"answer_relevancy": {"status": "passed", "score": 0.90}},
    }
    result = evaluate_semantic(
        _scenario(),
        _captured(),
        mode="replay",
        replay_fixtures={"pest-001": duplicate_fixture},
    )
    assert result[0].status == EvaluationStatus.PASS

    terminology_only = {
        "answer_relevance": {"status": "passed", "score": 0.90},
        "agricultural_terminology": {"status": "passed", "score": 0.95},
    }
    result = evaluate_semantic(
        _scenario(),
        _captured(),
        mode="replay",
        replay_fixtures={"pest-001": terminology_only},
    )
    by_id = {item.criterion_id: item for item in result}
    assert by_id[CriterionId.AGRICULTURAL_CORRECTNESS].status == EvaluationStatus.PENDING


def test_orchestrator_all_ten_and_one_deterministic_failure():
    response = evaluate_response(
        _scenario(),
        _captured(),
        mode=EvaluationMode.SEMANTIC_REPLAY,
        replay_fixtures={"pest-001": SEMANTIC_FIXTURE},
    )
    assert len(response.criterion_results) == 10
    assert response.overall_status == EvaluationStatus.PASS
    assert response.passed_count == 8

    bad = dict(_captured())
    bad["component_used"] = "daily_price_tool"
    failed = evaluate_response(
        _scenario(),
        bad,
        mode=EvaluationMode.DETERMINISTIC_ONLY,
    )
    assert failed.overall_status == EvaluationStatus.FAIL
    assert failed.failed_count >= 1


def test_orchestrator_pending_replay_and_live_guard():
    pending = evaluate_response(
        _scenario(),
        _captured(),
        mode="semantic_replay",
    )
    assert pending.overall_status == EvaluationStatus.PENDING

    live_guard = evaluate_response(
        _scenario(),
        _captured(),
        mode="semantic_live",
        confirm_live=False,
    )
    assert live_guard.overall_status == EvaluationStatus.PENDING


def test_orchestrator_evaluator_exception(monkeypatch):
    monkeypatch.setattr(
        "ajrasakha.evaluation.multilingual.evaluation_orchestrator.evaluate_response_language",
        lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("boom")),
    )
    response = evaluate_response(_scenario(), _captured(), mode="deterministic_only")
    assert response.overall_status == EvaluationStatus.ERROR
    assert response.error_count >= 1
    assert any(item.status == EvaluationStatus.ERROR for item in response.criterion_results)


def test_orchestrator_serialization_and_storage(tmp_path: Path):
    response = evaluate_response(
        _scenario(),
        _captured(),
        mode="deterministic_only",
    )
    restored = ResponseEvaluation.model_validate_json(response.model_dump_json())
    assert restored == response

    storage = ResultStorage(tmp_path)
    batch = CaptureBatchResult(
        results=[],
        errors=[],
        start_time="2026-01-01T00:00:00Z",
        end_time="2026-01-01T00:00:01Z",
        total_input_cases=0,
        total_duration=0.0,
    )
    stored = storage.save_run(
        batch,
        execution_mode="replay",
        run_id="phase6-test",
        evaluations=[response],
    )
    loaded = storage.load_evaluations("phase6-test")
    assert len(loaded) == 1
    assert loaded[0].scenario_id == "pest-001"
