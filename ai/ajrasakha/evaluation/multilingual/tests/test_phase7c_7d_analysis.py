"""Comprehensive offline tests for Phase 7C (Criterion Analysis) and Phase 7D (Failure Analysis)."""

from __future__ import annotations

from pathlib import Path

import pytest

from ajrasakha.evaluation.multilingual.criterion_analysis import (
    CriterionAnalysisError,
    analyze_criteria,
)
from ajrasakha.evaluation.multilingual.evaluation_output import EvaluationOutputWriter
from ajrasakha.evaluation.multilingual.failure_analysis import (
    FailureAnalysisError,
    analyze_failures,
)
from ajrasakha.evaluation.multilingual.matrix import build_matrix_from_run
from ajrasakha.evaluation.multilingual.matrix_schemas import (
    ExpectedCaseSpec,
    FailureCategory,
    NormalizedEvaluationRecord,
    Phase7AInputBundle,
    RunMetadata,
)
from ajrasakha.evaluation.multilingual.matrix import aggregate_language_quality_matrix
from ajrasakha.evaluation.multilingual.schemas import (
    CriterionEvaluation,
    CriterionId,
    EvaluationEvidence,
    EvaluationStatus,
    ResponseEvaluation,
    make_case_id,
)


def _crit(
    cid: CriterionId,
    status: EvaluationStatus,
    *,
    score: float | None = None,
    detected_errors: list[str] | None = None,
    with_evidence: bool = True,
    evidence_type: str = "unit_test",
    expected_value: str | None = None,
    actual_value: str | None = None,
    identified_issue: str | None = None,
) -> CriterionEvaluation:
    passed = True if status == EvaluationStatus.PASS else False if status == EvaluationStatus.FAIL else None
    ev = (
        [
            EvaluationEvidence(
                evidence_type=evidence_type,
                response_excerpt="Synthetic response excerpt",
                expected_value=expected_value,
                actual_value=actual_value,
                identified_issue=identified_issue,
            )
        ]
        if with_evidence
        else []
    )
    return CriterionEvaluation(
        criterion_id=cid,
        status=status,
        passed=passed,
        explanation=f"{cid.value} -> {status.value}",
        supporting_evidence=ev,
        detected_errors=detected_errors or [],
        expected_value=expected_value,
        actual_value=actual_value,
        evaluator_name="synthetic_eval",
        score=score,
    )


def _build_bundle(
    records: list[NormalizedEvaluationRecord],
    *,
    run_id: str = "run_7cd",
) -> Phase7AInputBundle:
    expected = [
        ExpectedCaseSpec(
            case_id=r.case_id,
            scenario_id=r.scenario_id,
            language=r.language,
            domain=r.domain,
        )
        for r in records
    ]
    return Phase7AInputBundle(
        run_metadata=RunMetadata(run_id=run_id, source_path="synthetic"),
        records=records,
        expected_cases=expected,
    )


def _norm_record(
    scenario_id: str,
    domain: str,
    language: str,
    criteria: list[CriterionEvaluation],
    *,
    run_id: str = "run_7cd",
) -> NormalizedEvaluationRecord:
    counts = {
        EvaluationStatus.PASS: sum(1 for c in criteria if c.status == EvaluationStatus.PASS),
        EvaluationStatus.FAIL: sum(1 for c in criteria if c.status == EvaluationStatus.FAIL),
        EvaluationStatus.PENDING: sum(1 for c in criteria if c.status == EvaluationStatus.PENDING),
        EvaluationStatus.NOT_APPLICABLE: sum(1 for c in criteria if c.status == EvaluationStatus.NOT_APPLICABLE),
        EvaluationStatus.ERROR: sum(1 for c in criteria if c.status == EvaluationStatus.ERROR),
    }
    if counts[EvaluationStatus.ERROR]:
        overall = EvaluationStatus.ERROR
    elif counts[EvaluationStatus.FAIL]:
        overall = EvaluationStatus.FAIL
    elif counts[EvaluationStatus.PENDING]:
        overall = EvaluationStatus.PENDING
    elif counts[EvaluationStatus.PASS]:
        overall = EvaluationStatus.PASS
    else:
        overall = EvaluationStatus.NOT_APPLICABLE

    return NormalizedEvaluationRecord(
        run_id=run_id,
        case_id=make_case_id(scenario_id, language),
        scenario_id=scenario_id,
        language=language,
        domain=domain,
        overall_status=overall,
        criterion_results=criteria,
        criterion_statuses={c.criterion_id.value: c.status for c in criteria},
        criterion_scores={c.criterion_id.value: c.score for c in criteria},
        criterion_reasons={c.criterion_id.value: c.explanation for c in criteria},
        evaluation_evidence={c.criterion_id.value: c.supporting_evidence for c in criteria},
        passed_count=counts[EvaluationStatus.PASS],
        failed_count=counts[EvaluationStatus.FAIL],
        pending_count=counts[EvaluationStatus.PENDING],
        not_applicable_count=counts[EvaluationStatus.NOT_APPLICABLE],
        error_count=counts[EvaluationStatus.ERROR],
        evaluation_errors=["Synthetic runtime error"] if overall == EvaluationStatus.ERROR else [],
    )


# ---------------------------------------------------------------------------
# Phase 7C: Criterion-Level Analysis Tests
# ---------------------------------------------------------------------------


def test_7c_all_passing_and_all_failing():
    rec_pass = _norm_record(
        "weather-001", "Weather", "English",
        [_crit(CriterionId.RESPONSE_LANGUAGE, EvaluationStatus.PASS)],
    )
    res_pass = analyze_criteria(aggregate_language_quality_matrix(_build_bundle([rec_pass])))
    assert res_pass.reconciliation_passed is True
    assert res_pass.criterion_summary[CriterionId.RESPONSE_LANGUAGE.value].pass_rate == 100.0
    assert res_pass.weakest_criteria == []

    rec_fail = _norm_record(
        "weather-001", "Weather", "English",
        [_crit(CriterionId.RESPONSE_LANGUAGE, EvaluationStatus.FAIL)],
    )
    res_fail = analyze_criteria(aggregate_language_quality_matrix(_build_bundle([rec_fail])))
    assert res_fail.criterion_summary[CriterionId.RESPONSE_LANGUAGE.value].pass_rate == 0.0
    assert len(res_fail.weakest_criteria) == 1
    assert res_fail.weakest_criteria[0].failure_rate == 100.0
    assert res_fail.weakest_criteria[0].small_sample_warning is True


def test_7c_mixed_statuses_missing_pending_error_na_zero_applicable():
    r1 = _norm_record(
        "pest-001", "Pest", "Hindi",
        [
            _crit(CriterionId.RETRIEVAL_TOOL_BEHAVIOR, EvaluationStatus.PASS),
            _crit(CriterionId.RESPONSE_LANGUAGE, EvaluationStatus.FAIL),
            _crit(CriterionId.TWO_HOUR_DISCLAIMER, EvaluationStatus.PENDING),
            _crit(CriterionId.LANGUAGE_CONSISTENCY, EvaluationStatus.ERROR),
            _crit(CriterionId.AGRICULTURAL_TERMINOLOGY, EvaluationStatus.NOT_APPLICABLE),
        ],
    )
    r2 = _norm_record(
        "pest-002", "Pest", "Tamil",
        [
            _crit(CriterionId.RETRIEVAL_TOOL_BEHAVIOR, EvaluationStatus.FAIL),
            _crit(CriterionId.RESPONSE_LANGUAGE, EvaluationStatus.PASS),
            _crit(CriterionId.TWO_HOUR_DISCLAIMER, EvaluationStatus.NOT_APPLICABLE),
        ],
    )
    matrix_res = aggregate_language_quality_matrix(_build_bundle([r1, r2]))
    c_res = analyze_criteria(matrix_res, min_sample_size=2)

    assert c_res.reconciliation_passed is True
    # Retrieval: 1 pass, 1 fail -> 50.0%
    ret = c_res.criterion_summary[CriterionId.RETRIEVAL_TOOL_BEHAVIOR.value]
    assert ret.pass_rate == 50.0
    assert ret.evaluated_cases == 2
    # Disclaimer: 1 pending, 1 N/A -> 0 evaluated -> pass_rate None
    disc = c_res.criterion_summary[CriterionId.TWO_HOUR_DISCLAIMER.value]
    assert disc.evaluated_cases == 0
    assert disc.pass_rate is None
    assert disc.pending_evaluations == 1
    assert disc.not_applicable_evaluations == 1
    # Terminology: 1 N/A, 1 missing -> 0 applicable -> pass_rate None, coverage_rate None
    term = c_res.criterion_summary[CriterionId.AGRICULTURAL_TERMINOLOGY.value]
    assert term.applicable_evaluations == 0
    assert term.missing_evaluations == 1
    assert term.pass_rate is None
    assert term.coverage_rate is None
    # Language, domain, and 3D slices
    assert c_res.criterion_by_language["Hindi"][CriterionId.RESPONSE_LANGUAGE.value].pass_rate == 0.0
    assert c_res.criterion_by_language["Tamil"][CriterionId.RESPONSE_LANGUAGE.value].pass_rate == 100.0
    assert c_res.criterion_by_domain["Pest"][CriterionId.RETRIEVAL_TOOL_BEHAVIOR.value].pass_rate == 50.0
    assert c_res.criterion_by_language_and_domain[CriterionId.RESPONSE_LANGUAGE.value]["Hindi"]["Pest"].pass_rate == 0.0
    assert c_res.criterion_by_language_and_domain[CriterionId.RESPONSE_LANGUAGE.value]["English"]["Weather"].pass_rate is None


def test_7c_semantic_score_statistics_and_custom_thresholds():
    records = [
        _norm_record(
            "soil-001", "Soil", "English",
            [
                _crit(CriterionId.ANSWER_RELEVANCE, EvaluationStatus.PASS, score=0.90),
                _crit(CriterionId.FACTUAL_FAITHFULNESS, EvaluationStatus.FAIL, score=0.50),
            ],
        ),
        _norm_record(
            "soil-002", "Soil", "Hindi",
            [
                _crit(CriterionId.ANSWER_RELEVANCE, EvaluationStatus.PASS, score=0.80),
                _crit(CriterionId.FACTUAL_FAITHFULNESS, EvaluationStatus.PENDING, score=None),
            ],
        ),
        _norm_record(
            "soil-003", "Soil", "Kannada",
            [
                _crit(CriterionId.ANSWER_RELEVANCE, EvaluationStatus.FAIL, score=0.40),
                _crit(CriterionId.FACTUAL_FAITHFULNESS, EvaluationStatus.ERROR, score=None),
            ],
        ),
    ]
    matrix_res = aggregate_language_quality_matrix(_build_bundle(records))
    c_res = analyze_criteria(
        matrix_res,
        thresholds_by_criterion={
            CriterionId.ANSWER_RELEVANCE.value: 0.75,
            CriterionId.FACTUAL_FAITHFULNESS.value: 0.85,
        },
    )
    rel = c_res.semantic_score_statistics[CriterionId.ANSWER_RELEVANCE.value]
    assert rel.configured_threshold == 0.75
    assert rel.valid_score_count == 3
    assert rel.mean_score == 0.7
    assert rel.median_score == 0.8
    assert rel.min_score == 0.4
    assert rel.max_score == 0.9
    assert rel.above_threshold_count == 2
    assert rel.below_threshold_count == 1

    faith = c_res.semantic_score_statistics[CriterionId.FACTUAL_FAITHFULNESS.value]
    assert faith.configured_threshold == 0.85
    assert faith.valid_score_count == 1
    assert faith.pending_score_evaluations == 1
    assert faith.error_score_evaluations == 1
    assert faith.below_threshold_count == 1


def test_7c_invalid_criterion_and_threshold_validation():
    rec = _norm_record("weather-001", "Weather", "English", [])
    rec.criterion_statuses["nonexistent_criterion"] = EvaluationStatus.PASS
    matrix_res = aggregate_language_quality_matrix(_build_bundle([rec]))
    with pytest.raises(CriterionAnalysisError, match="Invalid criterion_id"):
        analyze_criteria(matrix_res)

    valid_rec = _norm_record("weather-001", "Weather", "English", [])
    valid_matrix = aggregate_language_quality_matrix(_build_bundle([valid_rec]))
    with pytest.raises(CriterionAnalysisError, match="threshold"):
        analyze_criteria(valid_matrix, thresholds_by_criterion={"answer_relevance": 1.5})


# ---------------------------------------------------------------------------
# Phase 7D: Failure Analysis Tests
# ---------------------------------------------------------------------------


def test_7d_all_failure_categories_and_multiple_criteria_per_case():
    r1 = _norm_record(
        "pest-001", "Pest", "Hindi",
        [
            _crit(CriterionId.RETRIEVAL_TOOL_BEHAVIOR, EvaluationStatus.FAIL, detected_errors=["gdb_retrieval_failed"]),
            _crit(CriterionId.AGRICULTURAL_TERMINOLOGY, EvaluationStatus.FAIL, detected_errors=["incorrect_translation:urea"]),
        ],
    )
    r2 = _norm_record(
        "weather-001", "Weather", "Punjabi",
        [
            _crit(CriterionId.RETRIEVAL_TOOL_BEHAVIOR, EvaluationStatus.FAIL, detected_errors=["wrong_tool:daily_price"]),
            _crit(CriterionId.TWO_HOUR_DISCLAIMER, EvaluationStatus.FAIL),
        ],
    )
    r3 = _norm_record(
        "market-001", "Market", "Tamil",
        [
            _crit(CriterionId.RESPONSE_LANGUAGE, EvaluationStatus.FAIL, detected_errors=["language_mismatch:English!=Tamil"]),
            _crit(CriterionId.LANGUAGE_CONSISTENCY, EvaluationStatus.FAIL),
            _crit(CriterionId.ANSWER_RELEVANCE, EvaluationStatus.FAIL, score=0.3),
        ],
    )
    r4 = _norm_record(
        "soil-001", "Soil", "Telugu",
        [_crit(CriterionId.RETRIEVAL_TOOL_BEHAVIOR, EvaluationStatus.FAIL, with_evidence=False)],
    )
    r5 = _norm_record(
        "government-001", "Government Schemes", "Kannada",
        [_crit(CriterionId.RESPONSE_LANGUAGE, EvaluationStatus.ERROR, detected_errors=["live_evaluator_error"])],
    )
    r6 = _norm_record(
        "weather-002", "Weather", "English",
        [_crit(CriterionId.RESPONSE_LANGUAGE, EvaluationStatus.PENDING)],
    )
    r7 = _norm_record(
        "market-002", "Market", "English",
        [_crit(CriterionId.TWO_HOUR_DISCLAIMER, EvaluationStatus.NOT_APPLICABLE)],
    )

    matrix_res = aggregate_language_quality_matrix(_build_bundle([r1, r2, r3, r4, r5, r6, r7]))
    f_res = analyze_failures(matrix_res)

    assert f_res.reconciliation_passed is True
    # Only r1, r2, r3, r4 have overall_status == FAIL
    assert f_res.unique_failed_cases == 4
    assert f_res.total_criterion_failure_occurrences == 8
    assert f_res.error_summary.total_error_cases == 1
    assert f_res.pending_case_count == 1
    assert f_res.not_applicable_case_count == 1

    cats = set(f_res.failure_category_summary.keys())
    assert {
        FailureCategory.RETRIEVAL_MISS.value,
        FailureCategory.TERMINOLOGY_ERROR.value,
        FailureCategory.PLANNER_MISROUTE.value,
        FailureCategory.DISCLAIMER_ERROR.value,
        FailureCategory.TRANSLATION_ERROR.value,
        FailureCategory.CODE_SWITCHING.value,
        FailureCategory.RESPONSE_QUALITY_ERROR.value,
        FailureCategory.UNKNOWN.value,
    }.issubset(cats)
    assert len(f_res.unclassified_failures) == 1
    assert f_res.unclassified_failures[0].case_id == "soil-001__te"
    assert any("Missing supporting evidence" in w for w in f_res.warnings)


def test_7d_recurring_patterns_and_cross_lingual_comparison():
    # Scenario weather-001 fails in Hindi and Punjabi, passes in English and Tamil (4 of 6 languages)
    records = [
        _norm_record("weather-001", "Weather", "English", [_crit(CriterionId.TWO_HOUR_DISCLAIMER, EvaluationStatus.PASS)]),
        _norm_record("weather-001", "Weather", "Tamil", [_crit(CriterionId.TWO_HOUR_DISCLAIMER, EvaluationStatus.PASS)]),
        _norm_record("weather-001", "Weather", "Hindi", [_crit(CriterionId.TWO_HOUR_DISCLAIMER, EvaluationStatus.FAIL)]),
        _norm_record("weather-001", "Weather", "Punjabi", [_crit(CriterionId.TWO_HOUR_DISCLAIMER, EvaluationStatus.FAIL)]),
        # Scenario pest-001 fails in all available languages
        _norm_record("pest-001", "Pest", "Hindi", [_crit(CriterionId.AGRICULTURAL_TERMINOLOGY, EvaluationStatus.FAIL)]),
        _norm_record("pest-001", "Pest", "Kannada", [_crit(CriterionId.AGRICULTURAL_TERMINOLOGY, EvaluationStatus.FAIL)]),
    ]
    matrix_res = aggregate_language_quality_matrix(_build_bundle(records))
    f_res = analyze_failures(matrix_res, min_pattern_cases=2)

    pattern_ids = {p.pattern_id for p in f_res.recurring_patterns}
    assert f"criterion_cross_language:{CriterionId.TWO_HOUR_DISCLAIMER.value}" in pattern_ids
    assert "scenario_multi_language:weather-001" in pattern_ids
    assert "scenario_multi_language:pest-001" in pattern_ids

    comp_map = {c.scenario_id: c for c in f_res.cross_lingual_comparison}
    w_comp = comp_map["weather-001"]
    assert w_comp.available_languages == ["English", "Hindi", "Tamil", "Punjabi"]
    assert len(w_comp.missing_languages) == 2
    assert w_comp.consistency_status == "inconsistent"
    assert CriterionId.TWO_HOUR_DISCLAIMER.value in w_comp.inconsistent_criteria

    p_comp = comp_map["pest-001"]
    assert p_comp.consistency_status == "all_failing"


def test_7d_duplicate_record_rejected():
    rec = _norm_record("weather-001", "Weather", "English", [_crit(CriterionId.RESPONSE_LANGUAGE, EvaluationStatus.FAIL)])
    matrix_res = aggregate_language_quality_matrix(_build_bundle([rec]))
    matrix_res.normalized_records.append(rec)
    with pytest.raises(FailureAnalysisError, match="Duplicate case_id"):
        analyze_failures(matrix_res)


def test_7c_7d_integration_with_phase6_output_writer(tmp_path: Path):
    evals = [
        ResponseEvaluation(
            scenario_id="weather-001",
            execution_result_id="weather-001__en",
            domain="Weather",
            expected_response_language="English",
            criterion_results=[
                _crit(CriterionId.RESPONSE_LANGUAGE, EvaluationStatus.PASS),
                _crit(CriterionId.ANSWER_RELEVANCE, EvaluationStatus.PASS, score=0.92),
            ],
            overall_status=EvaluationStatus.PASS,
            passed_count=2,
            evaluation_mode="semantic_replay",
            semantic_enabled=True,
        ),
        ResponseEvaluation(
            scenario_id="weather-001",
            execution_result_id="weather-001__hi",
            domain="Weather",
            expected_response_language="Hindi",
            criterion_results=[
                _crit(CriterionId.RESPONSE_LANGUAGE, EvaluationStatus.FAIL, detected_errors=["script_mismatch:Latin!=Devanagari"]),
                _crit(CriterionId.ANSWER_RELEVANCE, EvaluationStatus.PASS, score=0.84),
            ],
            overall_status=EvaluationStatus.FAIL,
            passed_count=1,
            failed_count=1,
            evaluation_mode="semantic_replay",
            semantic_enabled=True,
        ),
    ]
    out = EvaluationOutputWriter(tmp_path).write(
        evals,
        run_id="integ_7cd",
        evaluation_mode="semantic_replay",
        overwrite=True,
    )
    matrix_res = build_matrix_from_run(Path(out["run_dir"]))
    c_res = analyze_criteria(matrix_res)
    f_res = analyze_failures(matrix_res)

    assert c_res.run_id == "integ_7cd"
    assert c_res.semantic_score_statistics[CriterionId.ANSWER_RELEVANCE.value].mean_score == 0.88
    assert f_res.unique_failed_cases == 1
    assert f_res.failure_category_summary[FailureCategory.TRANSLATION_ERROR.value].unique_affected_cases == 1
