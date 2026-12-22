"""Offline unit tests for Phase 3C DeepEval semantic judge integration.

All tests use synthetic data and mocked DeepEval metric/test-case boundaries.
No live LangGraph, database, WhatsApp, or paid LLM API calls are made.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from ajrasakha.agents.answer_footers import FOOTER_SEPARATOR
from ajrasakha.evaluation.multilingual import deepeval_judge as dj
from ajrasakha.evaluation.multilingual.deepeval_judge import (
    DeepEvalConfig,
    evaluate_case_full,
    evaluate_case_semantic,
    extract_normalized_retrieval_context,
    extract_relevant_glossary_terms,
    extract_retrieval_context,
    has_judge_credentials,
    run_semantic_provider_smoke_test,
)
from ajrasakha.evaluation.multilingual.pipeline import evaluate_single_case_record


class _FakeLLMTestCase:
    def __init__(self, **kwargs: Any) -> None:
        self.kwargs = kwargs
        for k, v in kwargs.items():
            setattr(self, k, v)


class _FakeLLMTestCaseParams:
    INPUT = "input"
    ACTUAL_OUTPUT = "actual_output"
    EXPECTED_OUTPUT = "expected_output"
    RETRIEVAL_CONTEXT = "retrieval_context"


def _make_fake_components(
    *,
    scores: dict[str, float] | None = None,
    reasons: dict[str, str] | None = None,
    error_metrics: set[str] | None = None,
    captured_calls: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    scores = scores or {}
    reasons = reasons or {}
    error_metrics = error_metrics or set()
    captured = captured_calls if captured_calls is not None else []

    class _BaseFakeMetric:
        metric_key: str = ""

        def __init__(self, **kwargs: Any) -> None:
            self.kwargs = kwargs
            self.threshold = float(kwargs.get("threshold", 0.7))
            self.score: float | None = None
            self.reason: str = ""
            self.success: bool | None = None

        def measure(self, test_case: _FakeLLMTestCase) -> float:
            key = self.kwargs.get("name") or self.metric_key
            captured.append(
                {
                    "metric_key": key,
                    "kwargs": self.kwargs,
                    "test_case": test_case.kwargs,
                }
            )
            if key in error_metrics:
                raise RuntimeError(f"Simulated LLM error in {key}")
            val = float(scores.get(key, 0.85))
            self.score = val
            self.success = val >= self.threshold
            self.reason = reasons.get(key, f"{key} evaluated cleanly.")
            return val

    class _FakeFaithfulness(_BaseFakeMetric):
        metric_key = "FaithfulnessMetric"

    class _FakeRelevancy(_BaseFakeMetric):
        metric_key = "AnswerRelevancyMetric"

    class _FakeGEval(_BaseFakeMetric):
        metric_key = "GEval"

    class _FakeGeminiModel:
        def __init__(self, **kwargs: Any) -> None:
            self.kwargs = kwargs

    return {
        "FaithfulnessMetric": _FakeFaithfulness,
        "AnswerRelevancyMetric": _FakeRelevancy,
        "GEval": _FakeGEval,
        "LLMTestCase": _FakeLLMTestCase,
        "LLMTestCaseParams": _FakeLLMTestCaseParams,
        "GeminiModel": _FakeGeminiModel,
    }


def _sample_case(
    *,
    language: str = "Hindi",
    script_language: str = "Devanagari",
    crop: str | None = "Maize",
    query_text: str | None = "मक्का में फॉल आर्मीवर्म की रोकथाम कैसे करें?",
) -> dict[str, Any]:
    return {
        "case_id": "pest-001__hi",
        "scenario_id": "pest-001",
        "domain": "Pest",
        "subcategory": "Fall armyworm management",
        "crop": crop,
        "location": {"state": "Madhya Pradesh", "district": "Chhindwara"},
        "language": language,
        "script_language": script_language,
        "query_text": query_text,
        "expected_component": "GDB",
        "expected_gdb": True,
        "expected_gdb_question_id": "gdb-101",
        "scenario_type": "covered",
        "expect_two_hour_disclaimer": False,
    }


def _sample_record(
    *,
    answer_body: str = "मक्का की फसल में फॉल आर्मीवर्म के नियंत्रण के लिए खेत की नियमित निगरानी करें।",
    with_footer: bool = True,
    with_gdb_context: bool = True,
) -> dict[str, Any]:
    full_answer = (
        f"{answer_body}\n{FOOTER_SEPARATOR}\nSources:\n- KVK Advisory"
        if with_footer
        else answer_body
    )
    gdb_msg = (
        {
            "exact_match": {
                "question": "How to manage fall armyworm in maize?",
                "answer": "Monitor maize fields regularly and adopt recommended IPM practices.",
            }
        }
        if with_gdb_context
        else None
    )
    return {
        "final_answer_text": full_answer,
        "vocal_language": "Hindi",
        "script_language": "Devanagari",
        "gdb_tool_message": gdb_msg,
        "chosen_question_id": "gdb-101" if with_gdb_context else None,
        "messages": [],
    }


def test_metric_input_preparation_strips_footer_and_extracts_context(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-key-not-used-offline")
    case = _sample_case(language="English", script_language="English", query_text="How to manage fall armyworm in maize?")
    record = _sample_record(
        answer_body="Monitor maize fields regularly for early larval damage.",
        with_footer=True,
        with_gdb_context=True,
    )
    record["messages"] = [
        {"type": "tool", "name": "weather", "content": "Light rain expected tomorrow."}
    ]

    contexts = extract_retrieval_context(case, record)
    assert len(contexts) == 2
    assert "Monitor maize fields regularly" in contexts[0]
    assert "Light rain expected tomorrow." in contexts[1]

    captured: list[dict[str, Any]] = []
    fake_components = _make_fake_components(captured_calls=captured)
    glossary = [
        {
            "canonical_en": "Maize",
            "category": "crop",
            "translations": {"Hindi": None},
            "validation_status": "validated",
        },
        {
            "canonical_en": "Fall armyworm",
            "category": "pest",
            "translations": {"Hindi": None},
            "validation_status": "validated",
        },
    ]

    res = evaluate_case_semantic(
        case,
        record,
        config=DeepEvalConfig(model="mock-judge"),
        components=fake_components,
        glossary_entries=glossary,
    )
    assert res["overall_status"] == "passed"
    assert len(captured) == 4
    for call in captured:
        assert FOOTER_SEPARATOR not in call["test_case"]["actual_output"]
        assert "KVK Advisory" not in call["test_case"]["actual_output"]


def test_missing_reference_context_does_not_pass_faithfulness(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-key-not-used-offline")
    case = _sample_case(language="English", script_language="English", query_text="What is the forecast?")
    record = _sample_record(
        answer_body="Clear skies are expected.",
        with_gdb_context=False,
    )
    fake_components = _make_fake_components()

    res = evaluate_case_semantic(
        case,
        record,
        components=fake_components,
        glossary_entries=[],
    )
    faith = res["metrics"]["faithfulness"]
    assert faith["metric_name"] == "FaithfulnessMetric"
    assert faith["status"] == "missing_evidence"
    assert faith["passed"] is None
    assert "missing reference" in faith["reason"].lower() or "unavailable" in faith["reason"].lower()


def test_missing_language_information_skips_language_metrics(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-key-not-used-offline")
    case = _sample_case(language="", script_language="", query_text="Test query")
    record = _sample_record(answer_body="Test answer", with_gdb_context=True)
    record["vocal_language"] = None
    record["script_language"] = None

    fake_components = _make_fake_components()
    res = evaluate_case_semantic(
        case,
        record,
        components=fake_components,
        glossary_entries=[],
    )
    assert res["metrics"]["agricultural_terminology"]["status"] == "skipped"
    assert res["metrics"]["agricultural_terminology"]["passed"] is None
    assert res["metrics"]["cross_lingual_naturalness"]["status"] == "skipped"
    assert res["metrics"]["cross_lingual_naturalness"]["passed"] is None


def test_unverified_glossary_entries_return_needs_review_and_never_pass(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-key-not-used-offline")
    case = _sample_case(language="Hindi", script_language="Devanagari")
    record = _sample_record(with_gdb_context=True)

    unverified_glossary = [
        {
            "canonical_en": "Maize",
            "category": "crop",
            "translations": {"Hindi": None},
            "validation_status": "pending_expert_validation",
        },
        {
            "canonical_en": "Fall armyworm",
            "category": "pest",
            "translations": {"Hindi": "फॉल आर्मीवर्म"},
            "validation_status": "pending_expert_validation",
        },
    ]

    term_info = extract_relevant_glossary_terms(
        case, glossary_entries=unverified_glossary, language="Hindi"
    )
    assert set(term_info["unverified_terms"]) == {"Maize", "Fall armyworm"}
    assert term_info["verified_mappings"] == []

    fake_components = _make_fake_components()
    res = evaluate_case_semantic(
        case,
        record,
        components=fake_components,
        glossary_entries=unverified_glossary,
    )
    term_metric = res["metrics"]["agricultural_terminology"]
    assert term_metric["status"] == "needs_review"
    assert term_metric["passed"] is None
    assert "unverified" in term_metric["reason"].lower()
    assert res["overall_status"] == "needs_review"


def test_verified_glossary_entries_execute_geval_and_return_structured_output(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-key-not-used-offline")
    case = _sample_case(language="Hindi", script_language="Devanagari")
    record = _sample_record(with_gdb_context=True)

    verified_glossary = [
        {
            "canonical_en": "Maize",
            "category": "crop",
            "translations": {"Hindi": "मक्का"},
            "validation_status": "validated",
        },
        {
            "canonical_en": "Fall armyworm",
            "category": "pest",
            "translations": {"Hindi": "फॉल आर्मीवर्म"},
            "validation_status": "validated",
        },
    ]
    fake_components = _make_fake_components(
        scores={
            "FaithfulnessMetric": 0.92,
            "AnswerRelevancyMetric": 0.88,
            "AgriculturalTerminology": 0.90,
            "CrossLingualNaturalness": 0.60,
        }
    )

    res = evaluate_case_semantic(
        case,
        record,
        config=DeepEvalConfig(naturalness_threshold=0.75),
        components=fake_components,
        glossary_entries=verified_glossary,
    )

    assert res["overall_status"] == "failed"
    for metric_res in res["metrics"].values():
        assert {
            "metric_name",
            "dimension",
            "status",
            "score",
            "threshold",
            "passed",
            "reason",
            "relevant_evidence",
        } <= set(metric_res.keys())

    assert res["metrics"]["faithfulness"]["status"] == "passed"
    assert res["metrics"]["faithfulness"]["score"] == pytest.approx(0.92)
    assert res["metrics"]["agricultural_terminology"]["status"] == "passed"
    assert res["metrics"]["cross_lingual_naturalness"]["status"] == "failed"
    assert res["metrics"]["cross_lingual_naturalness"]["passed"] is False


def test_metric_exception_returns_error_without_crashing(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-key-not-used-offline")
    case = _sample_case(language="English", script_language="English", query_text="How to manage maize pest?")
    record = _sample_record(answer_body="Monitor maize regularly.", with_gdb_context=True)
    fake_components = _make_fake_components(error_metrics={"AnswerRelevancyMetric"})

    res = evaluate_case_semantic(
        case,
        record,
        components=fake_components,
        glossary_entries=[],
    )
    assert res["overall_status"] == "error"
    rel = res["metrics"]["answer_relevancy"]
    assert rel["status"] == "error"
    assert rel["passed"] is None
    assert rel["score"] is None
    assert "RuntimeError" == rel["relevant_evidence"]["error_type"]
    assert res["metrics"]["faithfulness"]["status"] == "passed"


def test_missing_optional_deepeval_dependency_returns_skipped(monkeypatch):
    def _raise_import_error():
        raise ImportError("No module named 'deepeval'")

    monkeypatch.setattr(dj, "_load_deepeval_components", _raise_import_error)
    assert dj.is_deepeval_available() is False

    res = evaluate_case_semantic(_sample_case(), _sample_record())
    assert res["overall_status"] == "skipped"
    assert len(res["metrics"]) == 4
    for metric_res in res["metrics"].values():
        assert metric_res["status"] == "skipped"
        assert metric_res["passed"] is None
        assert "deepeval" in metric_res["reason"].lower()


def test_missing_api_credentials_returns_skipped(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    cfg = DeepEvalConfig(api_key_env="OPENAI_API_KEY")
    assert has_judge_credentials(cfg) is False

    res = evaluate_case_semantic(
        _sample_case(),
        _sample_record(),
        config=cfg,
        components=_make_fake_components(),
    )
    assert res["overall_status"] == "skipped"
    for metric_res in res["metrics"].values():
        assert metric_res["status"] == "skipped"
        assert "OPENAI_API_KEY" in metric_res["reason"]


def test_gemini_provider_uses_gemini_model_and_provider_key(monkeypatch):
    monkeypatch.setenv("GOOGLE_API_KEY", "test-gemini-key")
    cfg = DeepEvalConfig(provider="gemini", model="gemini-test")
    captured_calls: list[dict[str, Any]] = []
    components = _make_fake_components(captured_calls=captured_calls)

    result = evaluate_case_semantic(
        _sample_case(),
        _sample_record(with_gdb_context=True),
        config=cfg,
        components=components,
        glossary_entries=[],
    )

    assert result["overall_status"] in {"passed", "needs_review"}
    judge_model = captured_calls[0]["kwargs"]["model"]
    assert isinstance(judge_model, components["GeminiModel"])
    assert judge_model.kwargs == {"model": "gemini-test", "api_key": "test-gemini-key"}


def test_gemini_provider_uses_google_api_key_by_default(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setenv("GOOGLE_API_KEY", "test-gemini-key")
    assert has_judge_credentials(DeepEvalConfig(provider="gemini")) is True


def test_evaluate_case_full_keeps_deterministic_and_semantic_separate(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-key-not-used-offline")
    case = _sample_case(language="Hindi", script_language="Devanagari")
    record = _sample_record(with_gdb_context=True)
    record["tools_used"] = ["gdb"]

    full = evaluate_case_full(
        case,
        record,
        deepeval_components=_make_fake_components(),
        glossary_entries=[
            {
                "canonical_en": "Maize",
                "category": "crop",
                "translations": {"Hindi": "मक्का"},
                "validation_status": "validated",
            },
            {
                "canonical_en": "Fall armyworm",
                "category": "pest",
                "translations": {"Hindi": "फॉल आर्मीवर्म"},
                "validation_status": "validated",
            },
        ],
    )
    assert set(full.keys()) == {
        "case_id",
        "scenario_id",
        "language",
        "domain",
        "deterministic",
        "semantic",
    }
    assert "criteria" in full["deterministic"]
    assert "metrics" in full["semantic"]
    assert full["deterministic"]["criteria"]["gdb_retrieval"]["status"] == "passed"
    assert full["semantic"]["metrics"]["faithfulness"]["status"] == "passed"


def test_retrieval_context_handles_plural_dict_list_and_excludes_assistant_messages():
    case = _sample_case(language="English", script_language="English")
    record = {
        "gdb_tool_messages": [
            '{"selected_match": {"question": "Maize pest?", "answer": "Use pheromone traps."}}',
            [{"type": "text", "text": '{"similar_pair1": {"question": "Q2", "answer": "Scout weekly."}}'}],
        ],
        "messages": [
            {"type": "human", "content": "Maize pest?"},
            {"type": "ai", "content": "Previous AI answer must NOT be retrieval context."},
            {"type": "tool", "name": "upload_question_to_reviewer_system", "content": "Uploaded"},
            {"type": "tool", "name": "weather", "content": [{"type": "text", "text": "Humidity 75%."}]},
        ],
    }
    info = extract_normalized_retrieval_context(case, record)
    assert info["status"] == "valid_context"
    assert len(info["contexts"]) == 3
    assert any("Use pheromone traps." in c for c in info["contexts"])
    assert any("Scout weekly." in c for c in info["contexts"])
    assert any("Humidity 75%." in c for c in info["contexts"])
    assert all("Previous AI answer" not in c for c in info["contexts"])
    assert all("Uploaded" not in c for c in info["contexts"])


def test_retrieval_context_distinguishes_malformed_and_gdb_not_applicable():
    malformed_info = extract_normalized_retrieval_context(
        _sample_case(),
        {"gdb_tool_messages": ["{not-valid-json"], "gdb_evidence_status": "malformed"},
    )
    assert malformed_info["status"] == "malformed_evidence"
    assert malformed_info["contexts"] == []

    weather_case = _sample_case()
    weather_case["domain"] = "Weather"
    weather_case["expected_gdb"] = False
    na_info = extract_normalized_retrieval_context(weather_case, {"messages": []})
    assert na_info["status"] == "gdb_not_applicable"


def test_metric_constructor_exception_isolated_to_single_metric(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-key-not-used-offline")
    fake = _make_fake_components()

    class _BrokenFaithfulness:
        def __init__(self, **kwargs: Any) -> None:
            raise ValueError("Invalid metric constructor argument")

    fake["FaithfulnessMetric"] = _BrokenFaithfulness
    case = _sample_case(language="English", script_language="English", query_text="Maize pest?")
    record = _sample_record(answer_body="Monitor maize crop weekly.", with_gdb_context=True)

    res = evaluate_case_semantic(case, record, components=fake, glossary_entries=[])
    assert res["overall_status"] == "error"
    assert res["metrics"]["faithfulness"]["status"] == "error"
    assert res["metrics"]["faithfulness"]["relevant_evidence"]["error_stage"] == "initialization"
    assert res["metrics"]["faithfulness"]["relevant_evidence"]["error_type"] == "ValueError"
    assert res["metrics"]["answer_relevancy"]["status"] == "passed"


def test_glossary_localized_matching_transliterations_and_no_false_substrings():
    glossary = [
        {
            "canonical_en": "Maize",
            "category": "crop",
            "translations": {"Hindi": "मक्का"},
            "transliterations": {"Hindi": "मेज़"},
            "validation_status": "validated",
        },
        {
            "canonical_en": "Rice",
            "category": "crop",
            "translations": {"Hindi": "धान"},
            "validation_status": "validated",
        },
    ]
    # Query only mentions localized Hindi term मक्का (not English "Maize"); must not false-match "Rice" inside "Price"
    case = {
        "case_id": "pest-loc__hi",
        "domain": "Pest",
        "crop": None,
        "subcategory": "Price check",
        "question_en": "Price check question",
        "query_text": "मक्का की फसल में कीट नियंत्रण कैसे करें?",
        "language": "Hindi",
        "script_language": "Devanagari",
    }
    term_info = extract_relevant_glossary_terms(case, glossary_entries=glossary, language="Hindi")
    assert term_info["evaluated_terms"] == ["Maize"]
    assert len(term_info["verified_mappings"]) == 1
    assert term_info["verified_mappings"][0]["target_term"] == "मक्का"
    assert term_info["verified_mappings"][0]["transliteration"] == "मेज़"


def test_long_answer_preserved_without_truncation_and_footer_stripped(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-key-not-used-offline")
    long_body = ("Monitor maize leaves carefully for fall armyworm larvae. " * 25).strip()
    assert len(long_body) > 1000
    captured: list[dict[str, Any]] = []
    fake = _make_fake_components(captured_calls=captured)

    res = evaluate_case_semantic(
        _sample_case(language="English", script_language="English", query_text="Maize pest?"),
        _sample_record(answer_body=long_body, with_footer=True, with_gdb_context=True),
        components=fake,
        glossary_entries=[{"canonical_en": "Maize", "category": "crop", "translations": {}, "validation_status": "validated"}],
    )
    assert res["overall_status"] == "passed"
    assert all(c["test_case"]["actual_output"] == long_body for c in captured)


def test_pipeline_integration_does_not_treat_all_skipped_semantic_as_passed(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    case = _sample_case(language="English", script_language="English", query_text="How to manage maize pest?")
    record = _sample_record(
        answer_body="Monitor maize fields regularly for fall armyworm.",
        with_footer=False,
        with_gdb_context=True,
    )
    record["status"] = "success"
    record["tools_used"] = ["gdb"]

    # Deterministic-only mode -> passed
    det_only = evaluate_single_case_record(case, record, enable_semantic=False)
    assert det_only["evaluation_scope"] == "deterministic_only"
    assert det_only["overall_status"] == "passed"

    # Semantic enabled, but credentials missing -> all semantic metrics skipped -> overall MUST NOT be "passed"
    sem_skipped = evaluate_single_case_record(
        case,
        record,
        enable_semantic=True,
        deepeval_config=DeepEvalConfig(api_key_env="OPENAI_API_KEY"),
        deepeval_components=_make_fake_components(),
    )
    assert sem_skipped["evaluation_scope"] == "deterministic_and_semantic"
    assert sem_skipped["semantic_overall_status"] == "skipped"
    assert sem_skipped["overall_status"] == "needs_review"


def test_smoke_test_disabled_by_default_and_never_runs_without_confirmation():
    res = run_semantic_provider_smoke_test(confirm=False)
    assert res["executed"] is False
    assert "opt-in" in res["reason"].lower()
