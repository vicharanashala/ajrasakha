"""Part 4: Regression & edge-case tests for Phase 7 data integrity, metrics, and classification."""

from __future__ import annotations

import csv
import io
import json
from pathlib import Path

import pytest

from ajrasakha.evaluation.multilingual.criterion_analysis import analyze_criteria
from ajrasakha.evaluation.multilingual.evaluation_output import EvaluationOutputWriter
from ajrasakha.evaluation.multilingual.failure_analysis import (
    FailureAnalysisError,
    analyze_failures,
)
from ajrasakha.evaluation.multilingual.matrix import (
    MatrixAggregationError,
    aggregate_language_quality_matrix,
    build_matrix_from_run,
)
from ajrasakha.evaluation.multilingual.matrix_input import MatrixInputError, load_phase6_run
from ajrasakha.evaluation.multilingual.matrix_report import generate_matrix_reports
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
    ResponseEvaluation,
    make_case_id,
)


def _eval_rec(
    scenario_id: str,
    domain: str,
    language: str,
    *,
    status: EvaluationStatus = EvaluationStatus.PASS,
    criterion_id: CriterionId = CriterionId.RESPONSE_LANGUAGE,
    detected_errors: list[str] | None = None,
    evidence: list[EvaluationEvidence] | None = None,
    expected_value: str | None = None,
    actual_value: str | None = None,
    score: float | None = None,
    case_id: str | None = None,
) -> ResponseEvaluation:
    passed = True if status == EvaluationStatus.PASS else False if status == EvaluationStatus.FAIL else None
    crit = CriterionEvaluation(
        criterion_id=criterion_id,
        status=status,
        passed=passed,
        explanation=f"{criterion_id.value} -> {status.value}",
        supporting_evidence=evidence if evidence is not None else [],
        detected_errors=detected_errors or [],
        expected_value=expected_value,
        actual_value=actual_value,
        evaluator_name="synthetic_eval",
        score=score,
    )
    return ResponseEvaluation(
        scenario_id=scenario_id,
        execution_result_id=case_id or make_case_id(scenario_id, language),
        domain=domain,
        expected_response_language=language,
        detected_response_language=language,
        criterion_results=[crit],
        overall_status=status,
        passed_count=1 if status == EvaluationStatus.PASS else 0,
        failed_count=1 if status == EvaluationStatus.FAIL else 0,
        pending_count=1 if status == EvaluationStatus.PENDING else 0,
        not_applicable_count=1 if status == EvaluationStatus.NOT_APPLICABLE else 0,
        error_count=1 if status == EvaluationStatus.ERROR else 0,
        evaluation_errors=["Evaluator timeout"] if status == EvaluationStatus.ERROR else [],
        evaluation_mode="deterministic_only",
    )


def _write_run(tmp_path: Path, evals: list[ResponseEvaluation], run_id: str) -> Path:
    out = EvaluationOutputWriter(tmp_path).write(
        evals,
        run_id=run_id,
        evaluation_mode="deterministic_only",
        overwrite=True,
        individual_scenarios=False,
    )
    return Path(out["run_dir"])


# ---------------------------------------------------------------------------
# Data Integrity Tests
# ---------------------------------------------------------------------------


def test_duplicate_expected_case_id_and_pair_rejected(tmp_path: Path):
    run_dir = _write_run(
        tmp_path,
        [_eval_rec("weather-001", "Weather", "English")],
        "dup_exp",
    )
    dup_case = [
        {"case_id": "weather-001__en", "scenario_id": "weather-001", "language": "English", "domain": "Weather"},
        {"case_id": "weather-001__en", "scenario_id": "weather-002", "language": "English", "domain": "Weather"},
    ]
    with pytest.raises(MatrixInputError, match="Duplicate expected case_id"):
        load_phase6_run(run_dir, expected_cases=dup_case)

    dup_pair = [
        {"case_id": "c1", "scenario_id": "weather-001", "language": "English", "domain": "Weather"},
        {"case_id": "c2", "scenario_id": "weather-001", "language": "English", "domain": "Weather"},
    ]
    with pytest.raises(MatrixInputError, match="Duplicate expected \\(scenario_id, language\\)"):
        load_phase6_run(run_dir, expected_cases=dup_pair)


def test_unexpected_records_excluded_from_official_metrics(tmp_path: Path):
    expected = [
        {"case_id": "weather-001__en", "scenario_id": "weather-001", "language": "English", "domain": "Weather"},
        {"case_id": "weather-001__hi", "scenario_id": "weather-001", "language": "Hindi", "domain": "Weather"},
    ]
    evals = [
        _eval_rec("weather-001", "Weather", "English", status=EvaluationStatus.PASS),
        _eval_rec("unexpected-999", "Pest", "Tamil", status=EvaluationStatus.FAIL),
    ]
    run_dir = _write_run(tmp_path, evals, "unexpected_run")
    res = build_matrix_from_run(run_dir, expected_cases=expected)

    assert res.overall_summary.expected_cases == 2
    assert res.overall_summary.received_records == 1
    assert res.overall_summary.missing_cases == 1
    assert res.overall_summary.passed_cases == 1
    assert res.overall_summary.failed_cases == 0
    assert res.overall_summary.received_coverage_rate == 50.0
    assert res.overall_summary.pass_rate == 100.0
    assert res.dataset_coverage.unexpected_cases == 1
    assert res.dataset_coverage.unexpected_case_ids == ["unexpected-999__ta"]
    assert len(res.unexpected_records) == 1
    assert res.data_integrity.passed is True


def test_csv_quoted_embedded_newlines_and_indic_unicode(tmp_path: Path):
    run_dir = tmp_path / "csv_multiline"
    run_dir.mkdir()
    csv_path = run_dir / "scenario_evaluations.csv"
    buf = io.StringIO(newline="")
    writer = csv.writer(buf)
    writer.writerow(
        [
            "scenario_id",
            "execution_id",
            "domain",
            "expected_language",
            "detected_language",
            "evaluation_mode",
            "overall_status",
            "response_language_status",
            "evaluation_timestamp",
        ]
    )
    writer.writerow(
        [
            "pest-001",
            "pest-001__hi",
            "Pest",
            "Hindi",
            "Hindi",
            "deterministic_only\nwith_newline",
            "PASS",
            "PASS",
            "2026-12-17T10:00:00+00:00",
        ]
    )
    csv_path.write_text(buf.getvalue(), encoding="utf-8")

    bundle = load_phase6_run(csv_path)
    assert len(bundle.records) == 1
    assert bundle.records[0].evaluation_mode == "deterministic_only\nwith_newline"
    assert bundle.records[0].language == "Hindi"


def test_nested_outer_field_conflict_rejected(tmp_path: Path):
    run_dir = tmp_path / "nested_conflict"
    run_dir.mkdir()
    inner = _eval_rec("weather-001", "Weather", "English").model_dump(mode="json")
    outer = {
        "scenario_id": "weather-001",
        "domain": "Pest",  # conflicts with inner Weather
        "response_evaluation": inner,
    }
    (run_dir / "scenario_evaluations.json").write_text(
        json.dumps({"metadata": {"evaluation_run_id": "r1"}, "evaluations": [outer]}),
        encoding="utf-8",
    )
    with pytest.raises(MatrixInputError, match="conflicts with nested response_evaluation"):
        load_phase6_run(run_dir)


# ---------------------------------------------------------------------------
# Metric Definitions & Translation/GDB Status Tests
# ---------------------------------------------------------------------------


def test_received_vs_evaluation_completion_coverage_and_status_separation(tmp_path: Path):
    expected = [
        ExpectedCaseSpec(
            case_id="weather-001__en",
            scenario_id="weather-001",
            language="English",
            domain="Weather",
            translation_status="source_english",
            gdb_verification_status="not_applicable",
        ),
        ExpectedCaseSpec(
            case_id="weather-001__hi",
            scenario_id="weather-001",
            language="Hindi",
            domain="Weather",
            translation_status="needs_review",
            gdb_verification_status="pending_verification",
        ),
        ExpectedCaseSpec(
            case_id="weather-001__ta",
            scenario_id="weather-001",
            language="Tamil",
            domain="Weather",
            translation_status="rejected",
            gdb_verification_status="not_applicable",
        ),
        ExpectedCaseSpec(
            case_id="weather-001__kn",
            scenario_id="weather-001",
            language="Kannada",
            domain="Weather",
            translation_status="validated",
            gdb_verification_status="not_applicable",
        ),
    ]
    records = [
        NormalizedEvaluationRecord(
            run_id="cov_run",
            case_id="weather-001__en",
            scenario_id="weather-001",
            language="English",
            domain="Weather",
            overall_status=EvaluationStatus.PASS,
            translation_validation_status="source_english",
            gdb_verification_status="not_applicable",
        ),
        NormalizedEvaluationRecord(
            run_id="cov_run",
            case_id="weather-001__hi",
            scenario_id="weather-001",
            language="Hindi",
            domain="Weather",
            overall_status=EvaluationStatus.PENDING,
            translation_validation_status="needs_review",
            gdb_verification_status="pending_verification",
        ),
        NormalizedEvaluationRecord(
            run_id="cov_run",
            case_id="weather-001__ta",
            scenario_id="weather-001",
            language="Tamil",
            domain="Weather",
            overall_status=EvaluationStatus.ERROR,
            translation_validation_status="rejected",
            gdb_verification_status="not_applicable",
            evaluation_errors=["Timeout"],
        ),
    ]
    bundle = Phase7AInputBundle(
        run_metadata=RunMetadata(run_id="cov_run", source_path="mem"),
        records=records,
        expected_cases=expected,
    )
    matrix = aggregate_language_quality_matrix(bundle)
    assert matrix.overall_summary.expected_cases == 4
    assert matrix.overall_summary.received_records == 3
    assert matrix.overall_summary.missing_cases == 1
    assert matrix.overall_summary.evaluated_cases == 1
    assert matrix.overall_summary.received_coverage_rate == 75.0
    assert matrix.overall_summary.evaluation_completion_coverage == 33.33  # 1 / (1+0+1+1)
    assert matrix.overall_summary.coverage_rate == 25.0  # 1 / 4

    crit = analyze_criteria(matrix)
    fail = analyze_failures(matrix)
    out = generate_matrix_reports(matrix, crit, fail, output_dir=tmp_path)
    j = json.loads(Path(out["generated_files"]["language_quality_matrix.json"]).read_text(encoding="utf-8"))
    dq = j["data_quality_and_validation"]
    assert dq["source_english_count"] == 1
    assert dq["validated_translation_count"] == 1
    assert dq["pending_translation_validation_count"] == 1
    assert dq["rejected_or_invalid_translation_count"] == 1
    assert dq["pending_gdb_verification_count"] == 1
    assert j["report_metadata"]["completeness_breakdown"]["translation_validation_status"] == "has_rejected_or_invalid"
    assert j["report_metadata"]["completeness_breakdown"]["gdb_verification_status"] == "pending_verification"


# ---------------------------------------------------------------------------
# Evidence-Based Failure Classification & Cross-Lingual Tests
# ---------------------------------------------------------------------------


def test_evidence_based_classification_avoids_forcing_categories():
    # 1. GDB in expected_value WITHOUT retrieval failure evidence -> UNKNOWN (not forced RETRIEVAL_MISS)
    r_ambig_ret = NormalizedEvaluationRecord(
        run_id="cls_run",
        case_id="pest-001__en",
        scenario_id="pest-001",
        language="English",
        domain="Pest",
        overall_status=EvaluationStatus.FAIL,
        criterion_results=[
            CriterionEvaluation(
                criterion_id=CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
                status=EvaluationStatus.FAIL,
                passed=False,
                explanation="Failed",
                expected_value="GDB",
                actual_value="GDB",
                supporting_evidence=[EvaluationEvidence(evidence_type="generic_note")],
                evaluator_name="test",
            )
        ],
        criterion_statuses={CriterionId.RETRIEVAL_TOOL_BEHAVIOR.value: EvaluationStatus.FAIL},
        failed_count=1,
    )
    # 2. RESPONSE_LANGUAGE without mismatch evidence -> UNKNOWN (not forced TRANSLATION_ERROR)
    r_ambig_lang = NormalizedEvaluationRecord(
        run_id="cls_run",
        case_id="weather-001__hi",
        scenario_id="weather-001",
        language="Hindi",
        domain="Weather",
        overall_status=EvaluationStatus.FAIL,
        criterion_results=[
            CriterionEvaluation(
                criterion_id=CriterionId.RESPONSE_LANGUAGE,
                status=EvaluationStatus.FAIL,
                passed=False,
                explanation="Failed without mismatch evidence",
                supporting_evidence=[],
                evaluator_name="test",
            )
        ],
        criterion_statuses={CriterionId.RESPONSE_LANGUAGE.value: EvaluationStatus.FAIL},
        failed_count=1,
    )
    # 3. Genuine retrieval miss with gdb_retrieval_metadata retrieved=False
    r_real_ret = NormalizedEvaluationRecord(
        run_id="cls_run",
        case_id="pest-002__ta",
        scenario_id="pest-002",
        language="Tamil",
        domain="Pest",
        overall_status=EvaluationStatus.FAIL,
        criterion_results=[
            CriterionEvaluation(
                criterion_id=CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
                status=EvaluationStatus.FAIL,
                passed=False,
                explanation="GDB returned no match",
                supporting_evidence=[
                    EvaluationEvidence(
                        evidence_type="verified_gdb_retrieval",
                        gdb_retrieval_metadata={"retrieved": False},
                    )
                ],
                evaluator_name="test",
            )
        ],
        criterion_statuses={CriterionId.RETRIEVAL_TOOL_BEHAVIOR.value: EvaluationStatus.FAIL},
        failed_count=1,
    )
    bundle = Phase7AInputBundle(
        run_metadata=RunMetadata(run_id="cls_run", source_path="mem"),
        records=[r_ambig_ret, r_ambig_lang, r_real_ret],
    )
    matrix = aggregate_language_quality_matrix(bundle)
    fail = analyze_failures(matrix)
    by_id = {cf.case_id: cf for cf in fail.classified_failures}
    assert by_id["pest-001__en"].failure_categories == [FailureCategory.UNKNOWN]
    assert by_id["weather-001__hi"].failure_categories == [FailureCategory.UNKNOWN]
    assert by_id["pest-002__ta"].failure_categories == [FailureCategory.RETRIEVAL_MISS]


def test_cross_lingual_domain_inconsistency_rejected():
    r1 = NormalizedEvaluationRecord(
        run_id="cl_err",
        case_id="weather-001__en",
        scenario_id="weather-001",
        language="English",
        domain="Weather",
        overall_status=EvaluationStatus.PASS,
    )
    r2 = NormalizedEvaluationRecord(
        run_id="cl_err",
        case_id="weather-001__hi",
        scenario_id="weather-001",
        language="Hindi",
        domain="Pest",  # inconsistent domain for same scenario_id
        overall_status=EvaluationStatus.PASS,
    )
    bundle = Phase7AInputBundle(
        run_metadata=RunMetadata(run_id="cl_err", source_path="mem"),
        records=[r1, r2],
    )
    matrix = aggregate_language_quality_matrix(bundle)
    with pytest.raises(FailureAnalysisError, match="Inconsistent domains"):
        analyze_failures(matrix)
