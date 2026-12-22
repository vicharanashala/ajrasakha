"""Comprehensive offline tests for Phase 7A (Input Integration) and Phase 7B (Aggregation)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from ajrasakha.evaluation.multilingual.evaluation_output import EvaluationOutputWriter
from ajrasakha.evaluation.multilingual.input_loader import DEFAULT_TRANSLATIONS_PATH
from ajrasakha.evaluation.multilingual.matrix import (
    MatrixAggregationError,
    aggregate_language_quality_matrix,
    build_matrix_from_run,
)
from ajrasakha.evaluation.multilingual.matrix_input import MatrixInputError, load_phase6_run
from ajrasakha.evaluation.multilingual.matrix_schemas import (
    DuplicatePolicy,
    ExpectedCaseSpec,
    Phase7AInputBundle,
    RunMetadata,
)
from ajrasakha.evaluation.multilingual.schemas import (
    CriterionEvaluation,
    CriterionId,
    DOMAINS,
    EvaluationEvidence,
    EvaluationStatus,
    ResponseEvaluation,
    TARGET_LANGUAGES,
    make_case_id,
)


def _make_criterion(
    cid: CriterionId,
    status: EvaluationStatus,
    *,
    score: float | None = None,
    with_evidence: bool = True,
) -> CriterionEvaluation:
    passed = True if status == EvaluationStatus.PASS else False if status == EvaluationStatus.FAIL else None
    evidence = (
        [
            EvaluationEvidence(
                evidence_type="test_evidence",
                response_excerpt="Synthetic excerpt",
                identified_issue="synthetic_issue" if status in {EvaluationStatus.FAIL, EvaluationStatus.ERROR} else None,
            )
        ]
        if with_evidence
        else []
    )
    return CriterionEvaluation(
        criterion_id=cid,
        status=status,
        passed=passed,
        explanation=f"Synthetic {status.value} for {cid.value}",
        supporting_evidence=evidence,
        detected_errors=[f"err_{cid.value}"] if status in {EvaluationStatus.FAIL, EvaluationStatus.ERROR} else [],
        evaluator_name="synthetic_evaluator",
        score=score,
    )


def _make_response_eval(
    scenario_id: str,
    domain: str,
    language: str,
    *,
    overall_status: EvaluationStatus = EvaluationStatus.PASS,
    na_criterion: CriterionId | None = None,
    with_evidence: bool = True,
    case_id: str | None = None,
) -> ResponseEvaluation:
    cid = case_id or make_case_id(scenario_id, language)
    det_criteria = [
        CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
        CriterionId.RESPONSE_LANGUAGE,
        CriterionId.TWO_HOUR_DISCLAIMER,
        CriterionId.LANGUAGE_CONSISTENCY,
        CriterionId.AGRICULTURAL_TERMINOLOGY,
    ]
    criteria: list[CriterionEvaluation] = []
    for idx, crit_id in enumerate(det_criteria):
        if crit_id == na_criterion:
            c_status = EvaluationStatus.NOT_APPLICABLE
        elif idx == 0 and overall_status in {
            EvaluationStatus.FAIL,
            EvaluationStatus.PENDING,
            EvaluationStatus.ERROR,
            EvaluationStatus.NOT_APPLICABLE,
        }:
            c_status = overall_status
        elif overall_status == EvaluationStatus.NOT_APPLICABLE:
            c_status = EvaluationStatus.NOT_APPLICABLE
        else:
            c_status = EvaluationStatus.PASS
        criteria.append(_make_criterion(crit_id, c_status, with_evidence=with_evidence))

    return ResponseEvaluation(
        scenario_id=scenario_id,
        execution_result_id=cid,
        domain=domain,
        expected_response_language=language,
        detected_response_language=language,
        criterion_results=criteria,
        overall_status=overall_status,
        passed_count=sum(1 for c in criteria if c.status == EvaluationStatus.PASS),
        failed_count=sum(1 for c in criteria if c.status == EvaluationStatus.FAIL),
        pending_count=sum(1 for c in criteria if c.status == EvaluationStatus.PENDING),
        not_applicable_count=sum(1 for c in criteria if c.status == EvaluationStatus.NOT_APPLICABLE),
        error_count=sum(1 for c in criteria if c.status == EvaluationStatus.ERROR),
        evaluation_errors=["Synthetic runtime error"] if overall_status == EvaluationStatus.ERROR else [],
        evaluation_mode="deterministic_only",
        semantic_enabled=False,
    )


def _write_phase6_dir(
    tmp_path: Path,
    evaluations: list[ResponseEvaluation],
    *,
    run_id: str = "test_run_001",
) -> Path:
    out = EvaluationOutputWriter(tmp_path).write(
        evaluations,
        run_id=run_id,
        evaluation_mode="deterministic_only",
        overwrite=True,
        individual_scenarios=False,
    )
    return Path(out["run_dir"])


def _load_180_dataset() -> list[dict]:
    return json.loads(DEFAULT_TRANSLATIONS_PATH.read_text(encoding="utf-8"))


# ---------------------------------------------------------------------------
# Phase 7A: Input Integration Tests
# ---------------------------------------------------------------------------


def test_7a_valid_phase6_json_directory(tmp_path: Path):
    evals = [
        _make_response_eval("weather-001", "Weather", "English", overall_status=EvaluationStatus.PASS),
        _make_response_eval("pest-001", "Pest", "Hindi", overall_status=EvaluationStatus.FAIL),
    ]
    run_dir = _write_phase6_dir(tmp_path, evals, run_id="run_valid_01")
    bundle = load_phase6_run(run_dir)
    assert bundle.run_metadata.run_id == "run_valid_01"
    assert len(bundle.records) == 2
    assert bundle.records[0].case_id == "weather-001__en"
    assert bundle.records[1].overall_status == EvaluationStatus.FAIL
    assert bundle.records[1].failure_categories


def test_7a_valid_partial_run(tmp_path: Path):
    evals = [_make_response_eval("weather-001", "Weather", "English")]
    run_dir = _write_phase6_dir(tmp_path, evals, run_id="run_partial_01")
    bundle = load_phase6_run(run_dir)
    assert len(bundle.records) == 1
    assert len(bundle.expected_cases) == 180


def test_7a_missing_evaluation_file(tmp_path: Path):
    with pytest.raises(MatrixInputError, match="does not exist"):
        load_phase6_run(tmp_path / "nonexistent_dir")

    empty_dir = tmp_path / "empty_run"
    empty_dir.mkdir()
    with pytest.raises(MatrixInputError, match="No Phase 6 evaluation file found"):
        load_phase6_run(empty_dir)


def test_7a_invalid_json(tmp_path: Path):
    run_dir = tmp_path / "run_bad_json"
    run_dir.mkdir()
    (run_dir / "scenario_evaluations.json").write_text("{not valid json", encoding="utf-8")
    with pytest.raises(MatrixInputError, match="Invalid JSON syntax"):
        load_phase6_run(run_dir)


def test_7a_missing_required_fields(tmp_path: Path):
    run_dir = tmp_path / "run_missing_fields"
    run_dir.mkdir()
    (run_dir / "scenario_evaluations.json").write_text(
        json.dumps({"metadata": {"evaluation_run_id": "r1"}, "evaluations": [{"scenario_id": "weather-001"}]}),
        encoding="utf-8",
    )
    with pytest.raises(MatrixInputError, match="invalid evaluation record"):
        load_phase6_run(run_dir)


@pytest.mark.parametrize(
    ("field", "bad_value", "expected_msg"),
    [
        ("expected_response_language", "French", "invalid language"),
        ("domain", "SpaceFarming", "invalid domain"),
        ("overall_status", "UNKNOWN_STATUS", "invalid evaluation record"),
    ],
)
def test_7a_invalid_language_domain_status(tmp_path: Path, field: str, bad_value: str, expected_msg: str):
    base = _make_response_eval("weather-001", "Weather", "English").model_dump(mode="json")
    base[field] = bad_value
    run_dir = tmp_path / f"run_bad_{field}"
    run_dir.mkdir()
    (run_dir / "scenario_evaluations.json").write_text(
        json.dumps({"metadata": {"evaluation_run_id": "r1"}, "evaluations": [base]}),
        encoding="utf-8",
    )
    with pytest.raises(MatrixInputError, match=expected_msg):
        load_phase6_run(run_dir)


def test_7a_duplicate_identical_records_policy(tmp_path: Path):
    rec = _make_response_eval("weather-001", "Weather", "English").model_dump(mode="json")
    run_dir = tmp_path / "run_dup_identical"
    run_dir.mkdir()
    (run_dir / "scenario_evaluations.json").write_text(
        json.dumps({"metadata": {"evaluation_run_id": "r1"}, "evaluations": [rec, rec]}),
        encoding="utf-8",
    )
    with pytest.raises(MatrixInputError, match="Duplicate evaluation record"):
        load_phase6_run(run_dir, duplicate_policy=DuplicatePolicy.ERROR)

    bundle = load_phase6_run(run_dir, duplicate_policy=DuplicatePolicy.DEDUPLICATE_IDENTICAL)
    assert len(bundle.records) == 1
    assert bundle.identical_duplicates_removed == 1
    assert any("Deduplicated identical duplicate" in w for w in bundle.warnings)


def test_7a_conflicting_duplicate_records_always_rejected(tmp_path: Path):
    rec1 = _make_response_eval("weather-001", "Weather", "English", overall_status=EvaluationStatus.PASS).model_dump(mode="json")
    rec2 = _make_response_eval("weather-001", "Weather", "English", overall_status=EvaluationStatus.FAIL).model_dump(mode="json")
    run_dir = tmp_path / "run_dup_conflict"
    run_dir.mkdir()
    (run_dir / "scenario_evaluations.json").write_text(
        json.dumps({"metadata": {"evaluation_run_id": "r1"}, "evaluations": [rec1, rec2]}),
        encoding="utf-8",
    )
    for policy in (DuplicatePolicy.ERROR, DuplicatePolicy.DEDUPLICATE_IDENTICAL):
        with pytest.raises(MatrixInputError, match="Conflicting duplicate"):
            load_phase6_run(run_dir, duplicate_policy=policy)


def test_7a_duplicate_criterion_records_rejected(tmp_path: Path):
    rec = _make_response_eval("weather-001", "Weather", "English").model_dump(mode="json")
    rec["criterion_results"].append(rec["criterion_results"][0])
    rec["passed_count"] += 1
    run_dir = tmp_path / "run_dup_crit"
    run_dir.mkdir()
    (run_dir / "scenario_evaluations.json").write_text(
        json.dumps({"metadata": {"evaluation_run_id": "r1"}, "evaluations": [rec]}),
        encoding="utf-8",
    )
    with pytest.raises(MatrixInputError, match="duplicate criterion results"):
        load_phase6_run(run_dir)


def test_7a_inconsistent_run_ids(tmp_path: Path):
    evals = [_make_response_eval("weather-001", "Weather", "English")]
    run_dir = _write_phase6_dir(tmp_path, evals, run_id="run_A")
    summary_path = run_dir / "evaluation_summary.json"
    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    summary["run_id"] = "run_B"
    summary_path.write_text(json.dumps(summary), encoding="utf-8")

    with pytest.raises(MatrixInputError, match="Inconsistent run_id"):
        load_phase6_run(run_dir)

    summary["run_id"] = "run_A"
    summary_path.write_text(json.dumps(summary), encoding="utf-8")
    with pytest.raises(MatrixInputError, match="Inconsistent run_id"):
        load_phase6_run(run_dir, expected_run_id="run_C")


def test_7a_stale_summary_warns_and_uses_detailed_records(tmp_path: Path):
    evals = [_make_response_eval("weather-001", "Weather", "English")]
    run_dir = _write_phase6_dir(tmp_path, evals, run_id="run_stale")
    summary_path = run_dir / "evaluation_summary.json"
    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    summary["total_evaluated_scenarios"] = 99
    summary_path.write_text(json.dumps(summary), encoding="utf-8")

    bundle = load_phase6_run(run_dir)
    assert len(bundle.records) == 1
    assert any("Summary count mismatch" in w for w in bundle.warnings)


def test_7a_missing_scenario_records_and_malformed_criteria(tmp_path: Path):
    run_dir = tmp_path / "run_malformed"
    run_dir.mkdir()
    (run_dir / "scenario_evaluations.json").write_text(
        json.dumps({"metadata": {"evaluation_run_id": "r1"}, "bad_key": []}),
        encoding="utf-8",
    )
    with pytest.raises(MatrixInputError, match="evaluations"):
        load_phase6_run(run_dir)

    rec = _make_response_eval("weather-001", "Weather", "English").model_dump(mode="json")
    rec["criterion_results"] = "not-a-list"
    (run_dir / "scenario_evaluations.json").write_text(
        json.dumps({"metadata": {"evaluation_run_id": "r1"}, "evaluations": [rec]}),
        encoding="utf-8",
    )
    with pytest.raises(MatrixInputError, match="invalid evaluation record"):
        load_phase6_run(run_dir)


def test_7a_pending_error_and_missing_optional_evidence(tmp_path: Path):
    evals = [
        _make_response_eval("weather-001", "Weather", "Hindi", overall_status=EvaluationStatus.PENDING, with_evidence=False),
        _make_response_eval("pest-001", "Pest", "Tamil", overall_status=EvaluationStatus.ERROR, with_evidence=False),
    ]
    run_dir = _write_phase6_dir(tmp_path, evals, run_id="run_pend_err")
    (run_dir / "evidence.json").unlink()
    bundle = load_phase6_run(run_dir)
    assert len(bundle.records) == 2
    assert bundle.records[0].overall_status == EvaluationStatus.PENDING
    assert bundle.records[0].translation_validation_status == "needs_review"
    assert bundle.records[1].overall_status == EvaluationStatus.ERROR


def test_7a_csv_import(tmp_path: Path):
    evals = [
        _make_response_eval("weather-001", "Weather", "English", overall_status=EvaluationStatus.PASS),
        _make_response_eval("pest-001", "Pest", "Hindi", overall_status=EvaluationStatus.FAIL),
    ]
    run_dir = _write_phase6_dir(tmp_path, evals, run_id="run_csv")
    (run_dir / "scenario_evaluations.json").unlink()
    bundle = load_phase6_run(run_dir)
    assert bundle.run_metadata.source_format == "csv"
    assert len(bundle.records) == 2
    assert any("secondary CSV format" in w for w in bundle.warnings)


# ---------------------------------------------------------------------------
# Phase 7B: Aggregation Tests
# ---------------------------------------------------------------------------


def test_7b_complete_180_case_dataset_all_passing(tmp_path: Path):
    dataset = _load_180_dataset()
    evals = [
        _make_response_eval(
            c["scenario_id"],
            c["domain"],
            c["language"],
            overall_status=EvaluationStatus.PASS,
            case_id=c["case_id"],
        )
        for c in dataset
    ]
    run_dir = _write_phase6_dir(tmp_path, evals, run_id="run_180_pass")
    result = build_matrix_from_run(run_dir)

    assert result.data_integrity.passed is True
    assert result.overall_summary.expected_cases == 180
    assert result.overall_summary.received_records == 180
    assert result.overall_summary.evaluated_cases == 180
    assert result.overall_summary.passed_cases == 180
    assert result.overall_summary.failed_cases == 0
    assert result.overall_summary.missing_cases == 0
    assert result.overall_summary.pass_rate == 100.0
    assert result.overall_summary.coverage_rate == 100.0
    assert result.dataset_coverage.is_partial_run is False

    for lang in TARGET_LANGUAGES:
        assert result.language_summaries[lang].expected_cases == 30
        assert result.language_summaries[lang].pass_rate == 100.0
    for dom in DOMAINS:
        assert result.domain_summaries[dom].expected_cases == 36
        assert result.domain_summaries[dom].pass_rate == 100.0
    for lang in TARGET_LANGUAGES:
        for dom in DOMAINS:
            cell = result.matrix[lang][dom]
            assert cell.expected_cases == 6
            assert cell.evaluated_cases == 6
            assert cell.pass_rate == 100.0


def test_7b_all_failing_and_mixed(tmp_path: Path):
    dataset = _load_180_dataset()
    evals_fail = [
        _make_response_eval(
            c["scenario_id"], c["domain"], c["language"],
            overall_status=EvaluationStatus.FAIL, case_id=c["case_id"],
        )
        for c in dataset
    ]
    res_fail = build_matrix_from_run(_write_phase6_dir(tmp_path / "f", evals_fail, run_id="r_fail"))
    assert res_fail.overall_summary.pass_rate == 0.0
    assert res_fail.overall_summary.failed_cases == 180
    assert len(res_fail.failed_cases) == 180


def test_7b_example1_pass4_fail1_pending1(tmp_path: Path):
    dataset = _load_180_dataset()
    cell_cases = [c for c in dataset if c["language"] == "English" and c["domain"] == "Weather"]
    assert len(cell_cases) == 6
    statuses = [
        EvaluationStatus.PASS,
        EvaluationStatus.PASS,
        EvaluationStatus.PASS,
        EvaluationStatus.PASS,
        EvaluationStatus.FAIL,
        EvaluationStatus.PENDING,
    ]
    evals = [
        _make_response_eval(c["scenario_id"], c["domain"], c["language"], overall_status=st, case_id=c["case_id"])
        for c, st in zip(cell_cases, statuses)
    ]
    res = build_matrix_from_run(_write_phase6_dir(tmp_path, evals, run_id="ex1"))
    cell = res.matrix["English"]["Weather"]
    assert cell.evaluated_cases == 5
    assert cell.passed_cases == 4
    assert cell.failed_cases == 1
    assert cell.pending_cases == 1
    assert cell.pass_rate == 80.0
    assert cell.coverage_rate == 83.33


def test_7b_example2_zero_evaluated_pending4_missing2(tmp_path: Path):
    dataset = _load_180_dataset()
    cell_cases = [c for c in dataset if c["language"] == "Hindi" and c["domain"] == "Pest"][:4]
    evals = [
        _make_response_eval(c["scenario_id"], c["domain"], c["language"], overall_status=EvaluationStatus.PENDING, case_id=c["case_id"])
        for c in cell_cases
    ]
    res = build_matrix_from_run(_write_phase6_dir(tmp_path, evals, run_id="ex2"))
    cell = res.matrix["Hindi"]["Pest"]
    assert cell.expected_cases == 6
    assert cell.received_records == 4
    assert cell.evaluated_cases == 0
    assert cell.pending_cases == 4
    assert cell.missing_cases == 2
    assert cell.pass_rate is None
    assert cell.coverage_rate == 0.0
    assert cell.received_coverage_rate == 66.67


def test_7b_example3_pass3_fail1_error1_missing1(tmp_path: Path):
    dataset = _load_180_dataset()
    cell_cases = [c for c in dataset if c["language"] == "Tamil" and c["domain"] == "Soil"][:5]
    statuses = [
        EvaluationStatus.PASS,
        EvaluationStatus.PASS,
        EvaluationStatus.PASS,
        EvaluationStatus.FAIL,
        EvaluationStatus.ERROR,
    ]
    evals = [
        _make_response_eval(c["scenario_id"], c["domain"], c["language"], overall_status=st, case_id=c["case_id"])
        for c, st in zip(cell_cases, statuses)
    ]
    res = build_matrix_from_run(_write_phase6_dir(tmp_path, evals, run_id="ex3"))
    cell = res.matrix["Tamil"]["Soil"]
    assert cell.evaluated_cases == 4
    assert cell.passed_cases == 3
    assert cell.failed_cases == 1
    assert cell.error_cases == 1
    assert cell.missing_cases == 1
    assert cell.pass_rate == 75.0


def test_7b_not_applicable_criterion_and_criterion_aggregation(tmp_path: Path):
    evals = [
        _make_response_eval(
            "weather-001", "Weather", "English",
            overall_status=EvaluationStatus.PASS,
            na_criterion=CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
        ),
        _make_response_eval(
            "weather-002", "Weather", "English",
            overall_status=EvaluationStatus.FAIL,
        ),
    ]
    res = build_matrix_from_run(_write_phase6_dir(tmp_path, evals, run_id="na_crit"))
    crit = res.criterion_aggregation.overall[CriterionId.RETRIEVAL_TOOL_BEHAVIOR.value]
    assert crit.not_applicable == 1
    assert crit.failed == 1
    assert crit.passed == 0
    assert crit.applicable_evaluations == 1
    assert crit.pass_rate == 0.0
    assert res.criterion_aggregation.by_language["English"][CriterionId.RESPONSE_LANGUAGE.value].pass_rate == 100.0
    assert res.criterion_aggregation.by_domain["Weather"][CriterionId.RESPONSE_LANGUAGE.value].pass_rate == 100.0


def test_7b_micro_averaging_differs_from_macro(tmp_path: Path):
    dataset = _load_180_dataset()
    en_cases = [c for c in dataset if c["language"] == "English"][:10]
    hi_cases = [c for c in dataset if c["language"] == "Hindi"][:2]
    evals = [
        _make_response_eval(c["scenario_id"], c["domain"], c["language"], overall_status=EvaluationStatus.PASS, case_id=c["case_id"])
        for c in en_cases
    ] + [
        _make_response_eval(c["scenario_id"], c["domain"], c["language"], overall_status=EvaluationStatus.FAIL, case_id=c["case_id"])
        for c in hi_cases
    ]
    res = build_matrix_from_run(_write_phase6_dir(tmp_path, evals, run_id="micro_vs_macro"))
    # Micro: 10 / 12 = 83.33%, Macro language: (100 + 0) / 2 = 50.0%
    assert res.overall_summary.pass_rate == 83.33
    assert res.overall_summary.macro_language_pass_rate == 50.0


def test_7b_empty_input_and_missing_cases(tmp_path: Path):
    run_dir = tmp_path / "run_empty"
    run_dir.mkdir()
    (run_dir / "scenario_evaluations.json").write_text(
        json.dumps({"metadata": {"evaluation_run_id": "r_empty"}, "evaluations": []}),
        encoding="utf-8",
    )
    res = build_matrix_from_run(run_dir)
    assert res.overall_summary.expected_cases == 180
    assert res.overall_summary.received_records == 0
    assert res.overall_summary.missing_cases == 180
    assert res.overall_summary.pass_rate is None
    assert res.overall_summary.coverage_rate == 0.0
    assert len(res.missing_cases) == 180


def test_7b_partial_language_and_domain_runs(tmp_path: Path):
    dataset = _load_180_dataset()
    hindi_only = [c for c in dataset if c["language"] == "Hindi"]
    evals = [
        _make_response_eval(c["scenario_id"], c["domain"], c["language"], overall_status=EvaluationStatus.PASS, case_id=c["case_id"])
        for c in hindi_only
    ]
    res = build_matrix_from_run(_write_phase6_dir(tmp_path, evals, run_id="hindi_only"))
    assert res.language_summaries["Hindi"].received_records == 30
    assert res.language_summaries["Hindi"].missing_cases == 0
    assert res.language_summaries["English"].received_records == 0
    assert res.language_summaries["English"].missing_cases == 30
    assert res.overall_summary.missing_cases == 150


def test_7b_duplicate_protection_in_aggregation():
    bundle = Phase7AInputBundle(
        run_metadata=RunMetadata(run_id="r_dup", source_path="mem"),
        records=[],
        expected_cases=[
            ExpectedCaseSpec(case_id="weather-001__en", scenario_id="weather-001", language="English", domain="Weather")
        ],
    )
    rec = load_phase6_run_rec = None
    # Construct two identical NormalizedEvaluationRecords directly
    from ajrasakha.evaluation.multilingual.matrix_schemas import NormalizedEvaluationRecord

    nrec = NormalizedEvaluationRecord(
        run_id="r_dup",
        case_id="weather-001__en",
        scenario_id="weather-001",
        language="English",
        domain="Weather",
        overall_status=EvaluationStatus.PASS,
    )
    bundle.records = [nrec, nrec]
    with pytest.raises(MatrixAggregationError, match="Duplicate record"):
        aggregate_language_quality_matrix(bundle)
