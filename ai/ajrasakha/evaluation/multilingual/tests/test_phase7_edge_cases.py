"""Part 2: Comprehensive edge-case tests for Phase 7A-7E."""

from __future__ import annotations

import csv
import io
import json
from pathlib import Path

import pytest

from ajrasakha.evaluation.multilingual.criterion_analysis import (
    CriterionAnalysisError,
    analyze_criteria,
)
from ajrasakha.evaluation.multilingual.failure_analysis import analyze_failures
from ajrasakha.evaluation.multilingual.input_loader import DEFAULT_TRANSLATIONS_PATH
from ajrasakha.evaluation.multilingual.matrix import (
    aggregate_language_quality_matrix,
    build_matrix_from_run,
)
from ajrasakha.evaluation.multilingual.matrix_input import MatrixInputError, load_phase6_run
from ajrasakha.evaluation.multilingual.matrix_report import (
    MatrixReportError,
    build_matrix_csv_reports,
    generate_matrix_reports,
)
from ajrasakha.evaluation.multilingual.matrix_schemas import (
    ExpectedCaseSpec,
    FailureCategory,
    NormalizedEvaluationRecord,
    Phase7AInputBundle,
    RunMetadata,
)
from ajrasakha.evaluation.multilingual.schemas import (
    CriterionEvaluation,
    CriterionId,
    EvaluationEvidence,
    EvaluationStatus,
    make_case_id,
)


def _load_180() -> list[dict]:
    return json.loads(DEFAULT_TRANSLATIONS_PATH.read_text(encoding="utf-8"))


def _norm(
    scenario_id: str,
    domain: str,
    language: str,
    overall: EvaluationStatus,
    *,
    criteria: list[CriterionEvaluation] | None = None,
    run_id: str = "edge_run",
) -> NormalizedEvaluationRecord:
    crits = criteria or []
    return NormalizedEvaluationRecord(
        run_id=run_id,
        case_id=make_case_id(scenario_id, language),
        scenario_id=scenario_id,
        language=language,
        domain=domain,
        overall_status=overall,
        criterion_results=crits,
        criterion_statuses={c.criterion_id.value: c.status for c in crits},
        criterion_scores={c.criterion_id.value: c.score for c in crits},
        criterion_reasons={c.criterion_id.value: c.explanation for c in crits},
        evaluation_evidence={c.criterion_id.value: c.supporting_evidence for c in crits},
        passed_count=sum(1 for c in crits if c.status == EvaluationStatus.PASS),
        failed_count=sum(1 for c in crits if c.status == EvaluationStatus.FAIL),
        pending_count=sum(1 for c in crits if c.status == EvaluationStatus.PENDING),
        not_applicable_count=sum(1 for c in crits if c.status == EvaluationStatus.NOT_APPLICABLE),
        error_count=sum(1 for c in crits if c.status == EvaluationStatus.ERROR),
        evaluation_errors=["Simulated error"] if overall == EvaluationStatus.ERROR else [],
    )


# ---------------------------------------------------------------------------
# A. Input & Data-Integrity Edge Cases
# ---------------------------------------------------------------------------


def test_edge_empty_expected_dataset_and_invalid_csv(tmp_path: Path):
    run_dir = tmp_path / "empty_exp"
    run_dir.mkdir()
    (run_dir / "scenario_evaluations.json").write_text(
        json.dumps({"metadata": {"evaluation_run_id": "r1"}, "evaluations": []}),
        encoding="utf-8",
    )
    bundle = load_phase6_run(run_dir, expected_cases=[])
    assert bundle.expected_cases == []
    assert bundle.records == []

    bad_csv = tmp_path / "bad.csv"
    bad_csv.write_text("col1,col2\n1,2\n", encoding="utf-8")
    with pytest.raises(MatrixInputError, match="missing required columns"):
        load_phase6_run(bad_csv)


def test_edge_malformed_timestamp_and_invalid_evidence(tmp_path: Path):
    run_dir = tmp_path / "bad_ts"
    run_dir.mkdir()
    (run_dir / "scenario_evaluations.json").write_text(
        json.dumps(
            {
                "metadata": {
                    "evaluation_run_id": "r_ts",
                    "evaluation_timestamp": "not-a-timestamp",
                },
                "evaluations": [],
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(MatrixInputError, match="invalid ISO-8601 timestamp"):
        load_phase6_run(run_dir)

    (run_dir / "scenario_evaluations.json").write_text(
        json.dumps(
            {
                "metadata": {"evaluation_run_id": "r_ev"},
                "evaluations": [
                    {
                        "scenario_id": "weather-001",
                        "domain": "Weather",
                        "expected_response_language": "English",
                        "overall_status": "FAIL",
                        "failed_count": 1,
                        "criterion_results": [
                            {
                                "criterion_id": "response_language",
                                "status": "FAIL",
                                "passed": False,
                                "explanation": "bad",
                                "evaluator_name": "test",
                                "supporting_evidence": [{"evidence_type": ""}],
                            }
                        ],
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(MatrixInputError, match="invalid evaluation record"):
        load_phase6_run(run_dir)


# ---------------------------------------------------------------------------
# B. Aggregation & Metric Edge Cases
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "status",
    [
        EvaluationStatus.PENDING,
        EvaluationStatus.ERROR,
        EvaluationStatus.NOT_APPLICABLE,
    ],
)
def test_edge_all_180_non_evaluated_statuses(status: EvaluationStatus):
    dataset = _load_180()
    expected = [
        ExpectedCaseSpec(
            case_id=c["case_id"],
            scenario_id=c["scenario_id"],
            language=c["language"],
            domain=c["domain"],
        )
        for c in dataset
    ]
    records = [_norm(c["scenario_id"], c["domain"], c["language"], status) for c in dataset]
    res = aggregate_language_quality_matrix(
        Phase7AInputBundle(
            run_metadata=RunMetadata(run_id=f"all_{status.value}", source_path="mem"),
            records=records,
            expected_cases=expected,
        )
    )
    assert res.overall_summary.expected_cases == 180
    assert res.overall_summary.received_records == 180
    assert res.overall_summary.evaluated_cases == 0
    assert res.overall_summary.pass_rate is None
    assert res.overall_summary.received_coverage_rate == 100.0
    assert res.overall_summary.coverage_rate == 0.0
    if status == EvaluationStatus.NOT_APPLICABLE:
        assert res.overall_summary.evaluation_completion_coverage is None
    else:
        assert res.overall_summary.evaluation_completion_coverage == 0.0


def test_edge_single_completed_evaluation_and_50_percent_coverage():
    dataset = _load_180()
    expected = [
        ExpectedCaseSpec(
            case_id=c["case_id"],
            scenario_id=c["scenario_id"],
            language=c["language"],
            domain=c["domain"],
        )
        for c in dataset[:2]
    ]
    records = [_norm(dataset[0]["scenario_id"], dataset[0]["domain"], dataset[0]["language"], EvaluationStatus.PASS)]
    res = aggregate_language_quality_matrix(
        Phase7AInputBundle(
            run_metadata=RunMetadata(run_id="one_eval", source_path="mem"),
            records=records,
            expected_cases=expected,
        )
    )
    assert res.overall_summary.received_coverage_rate == 50.0
    assert res.overall_summary.coverage_rate == 50.0
    assert res.overall_summary.evaluation_completion_coverage == 100.0
    assert res.overall_summary.pass_rate == 100.0


# ---------------------------------------------------------------------------
# C. Criterion Analysis Edge Cases
# ---------------------------------------------------------------------------


def test_edge_criterion_boundary_thresholds_equal_rates_and_invalid_scores():
    r1 = _norm(
        "weather-001", "Weather", "English", EvaluationStatus.FAIL,
        criteria=[
            CriterionEvaluation(
                criterion_id=CriterionId.ANSWER_RELEVANCE,
                status=EvaluationStatus.PASS,
                passed=True,
                explanation="ok",
                evaluator_name="test",
                score=0.0,
            ),
            CriterionEvaluation(
                criterion_id=CriterionId.FACTUAL_FAITHFULNESS,
                status=EvaluationStatus.FAIL,
                passed=False,
                explanation="fail",
                evaluator_name="test",
                score=1.0,
            ),
        ],
    )
    matrix = aggregate_language_quality_matrix(
        Phase7AInputBundle(
            run_metadata=RunMetadata(run_id="crit_edge", source_path="mem"),
            records=[r1],
        )
    )
    c_res = analyze_criteria(
        matrix,
        thresholds_by_criterion={
            CriterionId.ANSWER_RELEVANCE.value: 0.0,
            CriterionId.FACTUAL_FAITHFULNESS.value: 1.0,
        },
        min_sample_size=2,
    )
    rel_stats = c_res.semantic_score_statistics[CriterionId.ANSWER_RELEVANCE.value]
    assert rel_stats.above_threshold_count == 1
    faith_stats = c_res.semantic_score_statistics[CriterionId.FACTUAL_FAITHFULNESS.value]
    assert faith_stats.above_threshold_count == 1
    assert c_res.weakest_criteria[0].small_sample_warning is True

    with pytest.raises(CriterionAnalysisError, match="threshold"):
        analyze_criteria(matrix, thresholds_by_criterion={"answer_relevance": -0.1})


# ---------------------------------------------------------------------------
# D & E. Failure Analysis & Reporting Edge Cases (CSV escaping, Atomic Rollback)
# ---------------------------------------------------------------------------


def test_edge_csv_special_chars_and_atomic_write_rollback(tmp_path: Path, monkeypatch):
    r1 = _norm(
        "pest-001", "Pest", "Tamil", EvaluationStatus.FAIL,
        criteria=[
            CriterionEvaluation(
                criterion_id=CriterionId.AGRICULTURAL_TERMINOLOGY,
                status=EvaluationStatus.FAIL,
                passed=False,
                explanation='Term "urea", mismatch;\nmultiline',
                detected_errors=["incorrect_translation:urea"],
                supporting_evidence=[
                    EvaluationEvidence(
                        evidence_type="incorrect_terminology",
                        response_excerpt='தமிழ் "யூரியா", உரம்\nவரியில்',
                    )
                ],
                evaluator_name="test",
            )
        ],
    )
    matrix = aggregate_language_quality_matrix(
        Phase7AInputBundle(
            run_metadata=RunMetadata(run_id="csv_special", source_path="mem"),
            records=[r1],
        )
    )
    crit = analyze_criteria(matrix)
    fail = analyze_failures(matrix)
    csvs = build_matrix_csv_reports(matrix, crit, fail)
    rows = list(csv.DictReader(io.StringIO(csvs["failure_analysis.csv"])))
    assert len(rows) == 1
    assert rows[0]["category"] == FailureCategory.TERMINOLOGY_ERROR.value

    # First write succeeds
    out = generate_matrix_reports(matrix, crit, fail, output_dir=tmp_path)
    run_dir = Path(out["output_dir"])
    sentinel = run_dir / "language_quality_matrix.md"
    original_md = sentinel.read_text(encoding="utf-8")

    # Simulate failure during overwrite -> previous valid report must remain intact
    def _boom(*args, **kwargs):
        raise OSError("Simulated disk failure")

    monkeypatch.setattr("ajrasakha.evaluation.multilingual.matrix_report._atomic_write_text", _boom)
    with pytest.raises(MatrixReportError, match="Simulated disk failure"):
        generate_matrix_reports(matrix, crit, fail, output_dir=tmp_path, overwrite=True)
    assert sentinel.read_text(encoding="utf-8") == original_md


def test_actual_project_dataset_validation_and_report_generation():
    from ajrasakha.evaluation.multilingual.dataset_validation import (
        write_actual_dataset_validation_reports,
    )

    json_path, md_path, report = write_actual_dataset_validation_reports()
    assert json_path.is_file()
    assert md_path.is_file()
    assert report["structural_validation_passed"] is True
    assert report["scenarios"]["total"] == 30
    assert report["translations"]["total"] == 180
    assert report["expected_results_180"]["total"] == 180
