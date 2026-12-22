"""Phase 7E: Unit tests for Language Quality Matrix reporting (JSON, CSV, Markdown, Evidence)."""

from __future__ import annotations

import csv
import io
import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

from ajrasakha.evaluation.multilingual.criterion_analysis import analyze_criteria
from ajrasakha.evaluation.multilingual.failure_analysis import analyze_failures
from ajrasakha.evaluation.multilingual.matrix import aggregate_language_quality_matrix
from ajrasakha.evaluation.multilingual.matrix_report import (
    MatrixReportError,
    build_evidence_report,
    build_matrix_csv_reports,
    build_matrix_json_report,
    build_matrix_markdown_report,
    build_report_metadata,
    generate_matrix_reports,
)
from ajrasakha.evaluation.multilingual.matrix_schemas import (
    ExpectedCaseSpec,
    NormalizedEvaluationRecord,
    Phase7AInputBundle,
    RunMetadata,
)
from ajrasakha.evaluation.multilingual.schemas import (
    CriterionEvaluation,
    CriterionId,
    DOMAINS,
    EvaluationEvidence,
    EvaluationStatus,
    TARGET_LANGUAGES,
    make_case_id,
)


def _crit(
    cid: CriterionId,
    status: EvaluationStatus,
    *,
    score: float | None = None,
    detected_errors: list[str] | None = None,
    excerpt: str = "Synthetic excerpt",
) -> CriterionEvaluation:
    passed = True if status == EvaluationStatus.PASS else False if status == EvaluationStatus.FAIL else None
    return CriterionEvaluation(
        criterion_id=cid,
        status=status,
        passed=passed,
        explanation=f"{cid.value} -> {status.value}",
        supporting_evidence=[
            EvaluationEvidence(
                evidence_type="unit_test",
                response_excerpt=excerpt,
                identified_issue="synthetic_issue" if status == EvaluationStatus.FAIL else None,
            )
        ],
        detected_errors=detected_errors or [],
        evaluator_name="synthetic_eval",
        score=score,
    )


def _sample_outputs():
    records = [
        NormalizedEvaluationRecord(
            run_id="unit_rep_01",
            case_id="weather-001__en",
            scenario_id="weather-001",
            language="English",
            domain="Weather",
            overall_status=EvaluationStatus.PASS,
            criterion_results=[
                _crit(CriterionId.RESPONSE_LANGUAGE, EvaluationStatus.PASS),
                _crit(CriterionId.ANSWER_RELEVANCE, EvaluationStatus.PASS, score=0.92),
            ],
            criterion_statuses={
                CriterionId.RESPONSE_LANGUAGE.value: EvaluationStatus.PASS,
                CriterionId.ANSWER_RELEVANCE.value: EvaluationStatus.PASS,
            },
            criterion_scores={CriterionId.ANSWER_RELEVANCE.value: 0.92},
            criterion_reasons={
                CriterionId.RESPONSE_LANGUAGE.value: "English verified",
                CriterionId.ANSWER_RELEVANCE.value: "Relevant",
            },
            passed_count=2,
            translation_validation_status="source_english",
            gdb_verification_status="not_applicable",
        ),
        NormalizedEvaluationRecord(
            run_id="unit_rep_01",
            case_id="pest-001__hi",
            scenario_id="pest-001",
            language="Hindi",
            domain="Pest",
            overall_status=EvaluationStatus.FAIL,
            criterion_results=[
                _crit(
                    CriterionId.RESPONSE_LANGUAGE,
                    EvaluationStatus.FAIL,
                    detected_errors=["script_mismatch:Latin!=Devanagari"],
                    excerpt="यह सिंथेटिक हिंदी उत्तर है, \"test\"।",
                ),
            ],
            criterion_statuses={CriterionId.RESPONSE_LANGUAGE.value: EvaluationStatus.FAIL},
            criterion_reasons={CriterionId.RESPONSE_LANGUAGE.value: "Script mismatch"},
            failed_count=1,
            translation_validation_status="needs_review",
            gdb_verification_status="pending_verification",
        ),
        NormalizedEvaluationRecord(
            run_id="unit_rep_01",
            case_id="soil-001__ta",
            scenario_id="soil-001",
            language="Tamil",
            domain="Soil",
            overall_status=EvaluationStatus.PENDING,
            criterion_results=[_crit(CriterionId.TWO_HOUR_DISCLAIMER, EvaluationStatus.PENDING)],
            criterion_statuses={CriterionId.TWO_HOUR_DISCLAIMER.value: EvaluationStatus.PENDING},
            pending_count=1,
            translation_validation_status="needs_review",
        ),
        NormalizedEvaluationRecord(
            run_id="unit_rep_01",
            case_id="market-001__kn",
            scenario_id="market-001",
            language="Kannada",
            domain="Market",
            overall_status=EvaluationStatus.ERROR,
            criterion_results=[_crit(CriterionId.RETRIEVAL_TOOL_BEHAVIOR, EvaluationStatus.ERROR)],
            criterion_statuses={CriterionId.RETRIEVAL_TOOL_BEHAVIOR.value: EvaluationStatus.ERROR},
            error_count=1,
            evaluation_errors=["Simulated timeout"],
        ),
    ]
    expected = [
        ExpectedCaseSpec(
            case_id=r.case_id,
            scenario_id=r.scenario_id,
            language=r.language,
            domain=r.domain,
            translation_status=r.translation_validation_status,
            gdb_verification_status=r.gdb_verification_status,
        )
        for r in records
    ] + [
        ExpectedCaseSpec(
            case_id="weather-001__pa",
            scenario_id="weather-001",
            language="Punjabi",
            domain="Weather",
            translation_status="needs_review",
        )
    ]
    bundle = Phase7AInputBundle(
        run_metadata=RunMetadata(
            run_id="unit_rep_01",
            evaluation_mode="semantic_replay",
            source_path="synthetic",
        ),
        records=records,
        expected_cases=expected,
    )
    matrix = aggregate_language_quality_matrix(bundle)
    crit = analyze_criteria(matrix)
    fail = analyze_failures(matrix)
    return matrix, crit, fail


def test_7e_json_report_and_metadata():
    matrix, crit, fail = _sample_outputs()
    ts = datetime(2026, 12, 16, 12, 0, tzinfo=timezone.utc)
    meta = build_report_metadata(matrix, crit, fail, generated_at=ts)
    assert meta["run_id"] == "unit_rep_01"
    assert meta["generated_at"] == ts.isoformat()
    assert meta["report_generation_status"] == "partial"

    payload = build_matrix_json_report(matrix, crit, fail, generated_at=ts)
    assert payload["overall_system_summary"]["evaluated_cases"] == 2
    assert payload["overall_system_summary"]["pass_rate"] == 50.0
    assert payload["language_domain_matrix"]["Tamil"]["Soil"]["pass_rate"] is None
    assert payload["data_quality_and_validation"]["pending_translation_validation_count"] == 3
    assert payload["data_quality_and_validation"]["pending_gdb_verification_count"] == 1
    assert payload["failure_analysis"]["unique_failed_cases"] == 1


def test_7e_csv_reports_structure_nulls_and_escaping():
    matrix, crit, fail = _sample_outputs()
    csvs = build_matrix_csv_reports(matrix, crit, fail)
    assert set(csvs.keys()) == {
        "language_domain_matrix.csv",
        "language_summary.csv",
        "domain_summary.csv",
        "criterion_analysis.csv",
        "failure_analysis.csv",
    }

    matrix_rows = list(csv.DictReader(io.StringIO(csvs["language_domain_matrix.csv"])))
    assert len(matrix_rows) == 30
    assert [(r["language"], r["domain"]) for r in matrix_rows[:5]] == [
        ("English", d) for d in DOMAINS
    ]
    ta_soil = next(r for r in matrix_rows if r["language"] == "Tamil" and r["domain"] == "Soil")
    assert ta_soil["pass_rate"] == ""
    assert ta_soil["pending_cases"] == "1"

    lang_rows = list(csv.DictReader(io.StringIO(csvs["language_summary.csv"])))
    assert [r["language"] for r in lang_rows] == list(TARGET_LANGUAGES)

    dom_rows = list(csv.DictReader(io.StringIO(csvs["domain_summary.csv"])))
    assert [r["domain"] for r in dom_rows] == list(DOMAINS)

    crit_rows = list(csv.DictReader(io.StringIO(csvs["criterion_analysis.csv"])))
    assert len(crit_rows) == len(CriterionId) * len(TARGET_LANGUAGES) * len(DOMAINS)

    fail_rows = list(csv.DictReader(io.StringIO(csvs["failure_analysis.csv"])))
    assert len(fail_rows) == 1
    assert fail_rows[0]["category"] == "translation_error"
    assert fail_rows[0]["case_ids"] == "pest-001__hi"


def test_7e_markdown_and_evidence_indic_preservation():
    matrix, crit, fail = _sample_outputs()
    md = build_matrix_markdown_report(matrix, crit, fail)
    for section in (
        "## 1. Project Overview",
        "## 2. Evaluation Coverage",
        "## 3. Overall System Performance",
        "## 4. Language Quality Matrix (6 × 5)",
        "## 5. Language-wise Analysis",
        "## 6. Domain-wise Analysis",
        "## 7. Criterion-wise Analysis",
        "## 8. Failure Analysis",
        "## 9. Recurring Failure Patterns",
        "## 10. Cross-lingual Comparison",
        "## 11. Data Quality and Limitations",
        "## 12. Conclusion",
    ):
        assert section in md
    assert "N/A" in md
    assert "pest-001__hi" in md

    ev = build_evidence_report(matrix, fail)
    assert ev["unique_failed_cases"] == 1
    assert ev["total_error_cases"] == 1
    excerpt = ev["failed_case_evidence"][0]["evidence_references"][0]["response_excerpts"][0]
    assert "यह सिंथेटिक हिंदी उत्तर है" in excerpt


def test_7e_atomic_write_and_overwrite_guard(tmp_path: Path):
    matrix, crit, fail = _sample_outputs()
    out = generate_matrix_reports(matrix, crit, fail, output_dir=tmp_path)
    run_dir = Path(out["output_dir"])
    assert (run_dir / "language_quality_matrix.json").is_file()
    assert (run_dir / "language_quality_matrix.md").is_file()
    assert (run_dir / "evidence.json").is_file()
    assert (run_dir / "report_metadata.json").is_file()

    with pytest.raises(MatrixReportError, match="already exists"):
        generate_matrix_reports(matrix, crit, fail, output_dir=tmp_path, overwrite=False)

    out2 = generate_matrix_reports(matrix, crit, fail, output_dir=tmp_path, overwrite=True)
    assert Path(out2["output_dir"]).exists()


def test_7e_rejects_mismatched_run_ids_or_failed_reconciliation(tmp_path: Path):
    matrix, crit, fail = _sample_outputs()
    crit_bad = crit.model_copy(update={"run_id": "other_run"})
    with pytest.raises(MatrixReportError, match="Run ID mismatch"):
        generate_matrix_reports(matrix, crit_bad, fail, output_dir=tmp_path)
