"""Phase 7F: End-to-end integration, 180-case matrix, data-integrity, and CLI tests."""

from __future__ import annotations

import csv
import io
import json
from pathlib import Path

import pytest

from ajrasakha.evaluation.multilingual.cli import main as cli_main
from ajrasakha.evaluation.multilingual.evaluation_output import EvaluationOutputWriter
from ajrasakha.evaluation.multilingual.input_loader import DEFAULT_TRANSLATIONS_PATH
from ajrasakha.evaluation.multilingual.matrix_report import generate_matrix_reports_from_run
from ajrasakha.evaluation.multilingual.schemas import (
    CriterionEvaluation,
    CriterionId,
    DOMAINS,
    EvaluationEvidence,
    EvaluationStatus,
    ResponseEvaluation,
    TARGET_LANGUAGES,
)


def _load_180_dataset() -> list[dict]:
    return json.loads(DEFAULT_TRANSLATIONS_PATH.read_text(encoding="utf-8"))


def _make_eval(
    case: dict,
    *,
    status: EvaluationStatus = EvaluationStatus.PASS,
    detected_errors: list[str] | None = None,
    criterion_id: CriterionId = CriterionId.RESPONSE_LANGUAGE,
) -> ResponseEvaluation:
    passed = True if status == EvaluationStatus.PASS else False if status == EvaluationStatus.FAIL else None
    crit = CriterionEvaluation(
        criterion_id=criterion_id,
        status=status,
        passed=passed,
        explanation=f"{criterion_id.value} -> {status.value}",
        supporting_evidence=[
            EvaluationEvidence(
                evidence_type="synthetic_e2e",
                response_excerpt=case.get("query_text") or "Synthetic response",
            )
        ],
        detected_errors=detected_errors or [],
        evaluator_name="synthetic_e2e",
    )
    return ResponseEvaluation(
        scenario_id=case["scenario_id"],
        execution_result_id=case["case_id"],
        domain=case["domain"],
        expected_response_language=case["language"],
        detected_response_language=case["language"],
        criterion_results=[crit],
        overall_status=status,
        passed_count=1 if status == EvaluationStatus.PASS else 0,
        failed_count=1 if status == EvaluationStatus.FAIL else 0,
        pending_count=1 if status == EvaluationStatus.PENDING else 0,
        not_applicable_count=1 if status == EvaluationStatus.NOT_APPLICABLE else 0,
        error_count=1 if status == EvaluationStatus.ERROR else 0,
        evaluation_errors=["Simulated error"] if status == EvaluationStatus.ERROR else [],
        evaluation_mode="deterministic_only",
        semantic_enabled=False,
    )


def _write_phase6(tmp_path: Path, evals: list[ResponseEvaluation], run_id: str) -> Path:
    out = EvaluationOutputWriter(tmp_path / "phase6").write(
        evals,
        run_id=run_id,
        evaluation_mode="deterministic_only",
        overwrite=True,
        individual_scenarios=False,
    )
    return Path(out["run_dir"])


def test_7f_scenario_a_complete_180_all_pass(tmp_path: Path):
    dataset = _load_180_dataset()
    evals = [_make_eval(c, status=EvaluationStatus.PASS) for c in dataset]
    phase6_dir = _write_phase6(tmp_path, evals, "e2e_180_pass")

    out = generate_matrix_reports_from_run(phase6_dir, output_dir=tmp_path / "reports")
    report_dir = Path(out["output_dir"])
    data = json.loads((report_dir / "language_quality_matrix.json").read_text(encoding="utf-8"))

    assert data["overall_system_summary"]["expected_cases"] == 180
    assert data["overall_system_summary"]["evaluated_cases"] == 180
    assert data["overall_system_summary"]["passed_cases"] == 180
    assert data["overall_system_summary"]["failed_cases"] == 0
    assert data["overall_system_summary"]["pass_rate"] == 100.0
    assert data["data_quality_and_validation"]["data_integrity"]["passed"] is True

    matrix_rows = list(
        csv.DictReader(io.StringIO((report_dir / "language_domain_matrix.csv").read_text(encoding="utf-8")))
    )
    assert len(matrix_rows) == 30
    assert all(r["pass_rate"] == "100.0" for r in matrix_rows)


def test_7f_scenario_b_mixed_results_consistency_across_formats(tmp_path: Path):
    dataset = _load_180_dataset()
    evals = []
    for idx, c in enumerate(dataset):
        if c["language"] == "Hindi" and idx % 2 == 1:
            evals.append(
                _make_eval(
                    c,
                    status=EvaluationStatus.FAIL,
                    detected_errors=["script_mismatch:Latin!=Devanagari"],
                )
            )
        else:
            evals.append(_make_eval(c, status=EvaluationStatus.PASS))
    phase6_dir = _write_phase6(tmp_path, evals, "e2e_180_mixed")
    out = generate_matrix_reports_from_run(phase6_dir, output_dir=tmp_path / "reports")
    report_dir = Path(out["output_dir"])

    j_data = json.loads((report_dir / "language_quality_matrix.json").read_text(encoding="utf-8"))
    lang_rows = list(
        csv.DictReader(io.StringIO((report_dir / "language_summary.csv").read_text(encoding="utf-8")))
    )
    md_text = (report_dir / "language_quality_matrix.md").read_text(encoding="utf-8")

    # Verify JSON and CSV agree on every language
    for row in lang_rows:
        lang = row["language"]
        j_lang = j_data["language_summaries"][lang]
        assert int(row["passed_cases"]) == j_lang["passed_cases"]
        assert int(row["failed_cases"]) == j_lang["failed_cases"]
        assert float(row["pass_rate"]) == j_lang["pass_rate"]
    assert f"{j_data['overall_system_summary']['pass_rate']:.2f}%" in md_text


def test_7f_scenario_c_partial_run_with_pending_error_missing(tmp_path: Path):
    dataset = _load_180_dataset()
    evals = [
        _make_eval(dataset[0], status=EvaluationStatus.PASS),
        _make_eval(dataset[1], status=EvaluationStatus.FAIL, detected_errors=["script_mismatch:Latin!=Devanagari"]),
        _make_eval(dataset[2], status=EvaluationStatus.PENDING),
        _make_eval(dataset[3], status=EvaluationStatus.ERROR),
    ]
    phase6_dir = _write_phase6(tmp_path, evals, "e2e_partial")
    out = generate_matrix_reports_from_run(phase6_dir, output_dir=tmp_path / "reports")
    report_dir = Path(out["output_dir"])
    data = json.loads((report_dir / "language_quality_matrix.json").read_text(encoding="utf-8"))

    overall = data["overall_system_summary"]
    assert overall["expected_cases"] == 180
    assert overall["received_records"] == 4
    assert overall["evaluated_cases"] == 2
    assert overall["passed_cases"] == 1
    assert overall["failed_cases"] == 1
    assert overall["pending_cases"] == 1
    assert overall["error_cases"] == 1
    assert overall["missing_cases"] == 176
    assert overall["pass_rate"] == 50.0
    assert data["report_metadata"]["report_generation_status"] == "partial"


def test_7f_scenario_d_zero_evaluated_cases(tmp_path: Path):
    dataset = _load_180_dataset()
    evals = [
        _make_eval(dataset[0], status=EvaluationStatus.PENDING),
        _make_eval(dataset[1], status=EvaluationStatus.ERROR),
    ]
    phase6_dir = _write_phase6(tmp_path, evals, "e2e_zero_eval")
    out = generate_matrix_reports_from_run(phase6_dir, output_dir=tmp_path / "reports")
    report_dir = Path(out["output_dir"])
    data = json.loads((report_dir / "language_quality_matrix.json").read_text(encoding="utf-8"))
    md = (report_dir / "language_quality_matrix.md").read_text(encoding="utf-8")

    assert data["overall_system_summary"]["evaluated_cases"] == 0
    assert data["overall_system_summary"]["pass_rate"] is None
    assert "Insufficient completed evaluations" in md


def test_7f_scenario_e_cross_lingual_failure_and_evidence_traceability(tmp_path: Path):
    dataset = _load_180_dataset()
    scen_cases = [c for c in dataset if c["scenario_id"] == "weather-001"]
    assert len(scen_cases) == 6
    evals = [
        _make_eval(
            c,
            status=EvaluationStatus.FAIL if c["language"] in {"Hindi", "Tamil"} else EvaluationStatus.PASS,
            detected_errors=["script_mismatch:Latin!=Indic"] if c["language"] in {"Hindi", "Tamil"} else [],
        )
        for c in scen_cases
    ]
    phase6_dir = _write_phase6(tmp_path, evals, "e2e_cross_lingual")
    out = generate_matrix_reports_from_run(phase6_dir, output_dir=tmp_path / "reports")
    report_dir = Path(out["output_dir"])
    ev = json.loads((report_dir / "evidence.json").read_text(encoding="utf-8"))
    data = json.loads((report_dir / "language_quality_matrix.json").read_text(encoding="utf-8"))

    assert ev["unique_failed_cases"] == 2
    assert {item["case_id"] for item in ev["failed_case_evidence"]} == {"weather-001__hi", "weather-001__ta"}
    comp = next(c for c in data["failure_analysis"]["cross_lingual_comparison"] if c["scenario_id"] == "weather-001")
    assert comp["consistency_status"] == "inconsistent"
    assert comp["failing_languages"] == ["Hindi", "Tamil"]


def test_7f_cli_matrix_report_command(tmp_path: Path, capsys):
    dataset = _load_180_dataset()[:6]
    evals = [_make_eval(c, status=EvaluationStatus.PASS) for c in dataset]
    phase6_dir = _write_phase6(tmp_path, evals, "cli_run_01")
    reports_dir = tmp_path / "cli_reports"

    rc = cli_main(
        [
            "matrix-report",
            "--input",
            str(phase6_dir),
            "--output-dir",
            str(reports_dir),
            "--json",
        ]
    )
    assert rc == 0
    captured = json.loads(capsys.readouterr().out)
    assert captured["run_id"] == "cli_run_01"
    assert Path(captured["generated_files"]["language_quality_matrix.json"]).is_file()
    assert Path(captured["generated_files"]["language_quality_matrix.md"]).is_file()

    # Verify missing input returns non-zero exit code
    rc_err = cli_main(
        [
            "matrix-report",
            "--input",
            str(tmp_path / "does_not_exist"),
            "--output-dir",
            str(reports_dir),
        ]
    )
    assert rc_err == 1
