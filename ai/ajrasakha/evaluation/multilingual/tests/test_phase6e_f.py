"""Comprehensive Phase 6E pipeline tests and Phase 6F output tests."""

from __future__ import annotations

import csv
import io
import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from ajrasakha.evaluation.multilingual.evaluation_output import (
    EvaluationOutputError,
    EvaluationOutputWriter,
    build_evaluation_csv,
    build_evaluation_json,
    build_evaluation_summary,
    validate_evaluations,
)
from ajrasakha.evaluation.multilingual.evaluation_orchestrator import evaluate_response
from ajrasakha.evaluation.multilingual.schemas import (
    CriterionId,
    EvaluationStatus,
)


FIXTURES = {
    "weather-001": {
        "domain": "Weather",
        "language": "English",
        "answer_relevance": {"status": "passed", "score": 0.91},
        "factual_faithfulness": {"status": "passed", "score": 0.88},
        "agricultural_correctness": {"status": "passed", "score": 0.86},
        "completeness": {"status": "passed", "score": 0.84},
        "practical_usefulness_clarity": {"status": "passed", "score": 0.89},
    },
    "pest-001": {
        "domain": "Pest",
        "language": "Hindi",
        "answer_relevance": {"status": "passed", "score": 0.90},
        "factual_faithfulness": {"status": "needs_review", "score": None},
        "agricultural_correctness": {"status": "passed", "score": 0.82},
        "completeness": {"status": "passed", "score": 0.80},
        "practical_usefulness_clarity": {"status": "passed", "score": 0.87},
    },
    "government-001": {
        "domain": "Government Schemes",
        "language": "Kannada",
        "answer_relevance": {"status": "passed", "score": 0.88},
        "factual_faithfulness": {"status": "failed", "score": 0.35},
        "agricultural_correctness": {"status": "failed", "score": 0.40},
        "completeness": {"status": "passed", "score": 0.79},
        "practical_usefulness_clarity": {"status": "passed", "score": 0.81},
    },
    "soil-001": {
        "domain": "Soil",
        "language": "Tamil",
        "answer_relevance": {"status": "passed", "score": 0.92},
        "factual_faithfulness": {"status": "pending", "score": None},
        "agricultural_correctness": {"status": "passed", "score": 0.85},
        "completeness": {"status": "passed", "score": 0.83},
        "practical_usefulness_clarity": {"status": "passed", "score": 0.90},
    },
    "market-001": {
        "domain": "Market",
        "language": "Punjabi",
        "answer_relevance": {"status": "passed", "score": 0.87},
        "factual_faithfulness": {"status": "passed", "score": 0.89},
        "agricultural_correctness": {"status": "passed", "score": 0.84},
        "completeness": {"status": "passed", "score": 0.82},
        "practical_usefulness_clarity": {"status": "passed", "score": 0.88},
    },
}


def _scenario(scenario_id: str, domain: str, language: str, script: str):
    return {
        "scenario_id": scenario_id,
        "case_id": f"{scenario_id}__test",
        "domain": domain,
        "language": language,
        "script_language": script,
        "query_text": f"Synthetic {domain} question",
        "expected_component": (
            "weather_tool"
            if domain == "Weather"
            else "daily_price_tool"
            if domain == "Market"
            else "GDB"
        ),
        "scenario_type": "covered",
        "terminology_validation_required": False,
        "relevant_terminology": [],
        "requires_two_hour_disclaimer": False,
        "disclaimer_verification_status": "verified",
    }


def _captured(scenario_id: str, domain: str, language: str):
    component = (
        "weather_tool"
        if domain == "Weather"
        else "daily_price_tool"
        if domain == "Market"
        else "golden_dataset"
    )
    return {
        "test_case_id": f"{scenario_id}__test",
        "scenario_id": scenario_id,
        "domain": domain,
        "language": language,
        "response_language": language,
        "script_language": (
            "English"
            if language == "English"
            else {
                "Hindi": "Devanagari",
                "Kannada": "Kannada",
                "Tamil": "Tamil",
                "Punjabi": "Gurmukhi",
                "Telugu": "Telugu",
            }[language]
        ),
        "response_text": "यह सिंथेटिक उत्तर है।" if language == "Hindi" else "சென்னை பகுதியில் பரிசோதனை பதில்." if language == "Tamil" else "A synthetic offline agricultural answer.",
        "component_used": component,
        "gdb_retrieval_status": (
            "verified"
            if component == "golden_dataset"
            else "not_applicable"
        ),
        "gdb_ids": ["gdb-synthetic"] if component == "golden_dataset" else [],
        "execution_status": "success",
    }


@pytest.mark.parametrize(
    ("scenario_id", "domain", "language", "script"),
    [
        ("weather-001", "Weather", "English", "English"),
        ("pest-001", "Pest", "Hindi", "Devanagari"),
        ("government-001", "Government Schemes", "Kannada", "Kannada"),
        ("soil-001", "Soil", "Tamil", "Tamil"),
        ("market-001", "Market", "Punjabi", "Gurmukhi"),
        ("market-002", "Market", "Telugu", "Telugu"),
    ],
)
def test_cross_domain_language_orchestrator_integration(
    scenario_id,
    domain,
    language,
    script,
):
    scenario = _scenario(scenario_id, domain, language, script)
    captured = _captured(scenario_id, domain, language)
    fixture = {
        "answer_relevance": {"status": "passed", "score": 0.90},
        "factual_faithfulness": {"status": "pending", "score": None},
        "agricultural_correctness": {"status": "passed", "score": 0.82},
        "completeness": {"status": "passed", "score": 0.80},
        "practical_usefulness_clarity": {"status": "passed", "score": 0.86},
    }
    evaluation = evaluate_response(
        scenario,
        captured,
        mode="semantic_replay",
        replay_fixtures={scenario_id: fixture},
    )
    assert len(evaluation.criterion_results) == 10
    assert evaluation.execution_result_id == f"{scenario_id}__test"
    assert evaluation.overall_status in {
        EvaluationStatus.PASS,
        EvaluationStatus.PENDING,
        EvaluationStatus.FAIL,
    }
    EvaluationStatus(evaluation.overall_status.value)


def test_empty_missing_and_malformed_evaluation_data(tmp_path: Path):
    writer = EvaluationOutputWriter(tmp_path)
    valid, rejected = validate_evaluations(
        [
            {"scenario_id": "missing-record-fields"},
            {"scenario_id": "unknown", "criterion_results": "bad"},
        ]
    )
    assert valid == []
    assert len(rejected) == 2

    empty = writer.write(
        [],
        run_id="empty",
        evaluation_mode="deterministic_only",
    )
    assert empty["summary"]["total_evaluated_scenarios"] == 0


def test_output_json_unicode_csv_headers_and_summary(tmp_path: Path):
    evaluations = []
    for scenario_id, fixture in list(FIXTURES.items())[:3]:
        domain = fixture["domain"]
        language = fixture["language"]
        scenario = _scenario(scenario_id, domain, language, "Devanagari" if language == "Hindi" else "English")
        captured = _captured(scenario_id, domain, language)
        evaluation = evaluate_response(
            scenario,
            captured,
            mode="semantic_replay",
            replay_fixtures={scenario_id: fixture},
        )
        evaluations.append(evaluation)

    json_payload = build_evaluation_json(
        evaluations,
        run_id="synthetic-run",
        evaluation_mode="semantic_replay",
    )
    assert json_payload["metadata"]["evaluation_run_id"] == "synthetic-run"
    assert len(json_payload["evaluations"]) == 3

    csv_text = build_evaluation_csv(evaluations)
    reader = csv.DictReader(io.StringIO(csv_text))
    rows = list(reader)
    assert len(rows) == 3
    assert "retrieval_tool_behavior_status" in reader.fieldnames
    assert "practical_usefulness_clarity_status" in reader.fieldnames
    assert "answer_relevance_score" in reader.fieldnames

    summary = build_evaluation_summary(
        evaluations,
        run_id="synthetic-run",
        evaluation_mode="semantic_replay",
    )
    assert summary["total_evaluated_scenarios"] == 3
    for criterion in CriterionId:
        assert criterion.value in summary["criterion_metrics"]
    assert summary["domain_metrics"].get("Weather")
    assert summary["language_metrics"].get("English")
    assert "semantic_metrics" in summary


def test_output_writer_directory_unicode_atomic_and_existing_protection(tmp_path: Path):
    evaluation = evaluate_response(
        _scenario("pest-001", "Pest", "Hindi", "Devanagari"),
        _captured("pest-001", "Pest", "Hindi"),
        mode="deterministic_only",
    )
    writer = EvaluationOutputWriter(tmp_path)
    first = writer.write(
        [evaluation],
        run_id="run-1",
        evaluation_mode="deterministic_only",
    )
    assert Path(first["summary_path"]).exists()
    assert Path(first["scenarios_path"]).exists()
    assert Path(first["csv_path"]).exists()
    assert Path(first["evidence_path"]).exists()
    assert len(first["individual_scenario_paths"]) == 1

    summary_text = Path(first["summary_path"]).read_text(encoding="utf-8")
    assert "Ajrasakha" in summary_text

    with pytest.raises(EvaluationOutputError):
        writer.write(
            [evaluation],
            run_id="run-1",
            evaluation_mode="deterministic_only",
        )

    overwritten = writer.write(
        [evaluation],
        run_id="run-1",
        evaluation_mode="deterministic_only",
        overwrite=True,
    )
    assert Path(overwritten["summary_path"]).exists()


def test_duplicate_and_rejected_records_are_diagnostics(tmp_path: Path):
    evaluation = evaluate_response(
        _scenario("market-001", "Market", "Telugu", "Telugu"),
        _captured("market-001", "Market", "Telugu"),
        mode="deterministic_only",
    )
    valid, rejected = validate_evaluations([evaluation, evaluation])
    assert len(valid) == 1
    assert len(rejected) == 1
    assert "duplicate" in rejected[0]["diagnostic"]


def test_invalid_score_is_rejected_by_schema():
    from ajrasakha.evaluation.multilingual.schemas import CriterionEvaluation

    with pytest.raises(ValidationError):
        CriterionEvaluation(
            criterion_id=CriterionId.ANSWER_RELEVANCE,
            status=EvaluationStatus.PASS,
            passed=True,
            explanation="invalid score",
            evaluator_name="test",
            score=1.5,
        )


def test_cli_export_evaluation(tmp_path: Path, capsys):
    from ajrasakha.evaluation.multilingual.cli import main as cli_main

    evaluation = evaluate_response(
        _scenario("pest-001", "Pest", "Hindi", "Devanagari"),
        _captured("pest-001", "Pest", "Hindi"),
        mode="deterministic_only",
    )
    input_path = tmp_path / "evaluation_results.json"
    input_path.write_text(
        json.dumps([{
            "case_id": "pest-001__test",
            "response_evaluation": evaluation.model_dump(mode="json"),
        }], ensure_ascii=False),
        encoding="utf-8",
    )

    rc = cli_main([
        "export-evaluation",
        "--input",
        str(input_path),
        "--run-id",
        "synthetic-export",
        "--output-dir",
        str(tmp_path / "exports"),
        "--json",
    ])
    assert rc == 0
    capsys.readouterr()


def _full_semantic_evaluation(scenario_id: str = "score-case"):
    fixture = {
        "answer_relevance": {"status": "passed", "score": 0.9},
        "factual_faithfulness": {"status": "passed", "score": 0.9},
        "agricultural_correctness": {"status": "passed", "score": 0.9},
        "completeness": {"status": "passed", "score": 0.9},
        "practical_usefulness_clarity": {"status": "passed", "score": 0.9},
    }
    return evaluate_response(
        _scenario(scenario_id, "Weather", "English", "English"),
        _captured(scenario_id, "Weather", "English"),
        mode="semantic_replay",
        replay_fixtures={scenario_id: fixture},
    )


def _with_relevance_status(evaluation, status: EvaluationStatus, score: float):
    payload = evaluation.model_dump(mode="json")
    for result in payload["criterion_results"]:
        if result["criterion_id"] == CriterionId.ANSWER_RELEVANCE.value:
            result["status"] = status.value
            result["passed"] = (
                True
                if status == EvaluationStatus.PASS
                else False
                if status == EvaluationStatus.FAIL
                else None
            )
            result["score"] = score

    counts = {
        "PASS": 0,
        "FAIL": 0,
        "PENDING": 0,
        "ERROR": 0,
        "NOT_APPLICABLE": 0,
    }
    for result in payload["criterion_results"]:
        counts[result["status"]] += 1
    payload.update(
        passed_count=counts["PASS"],
        failed_count=counts["FAIL"],
        pending_count=counts["PENDING"],
        error_count=counts["ERROR"],
        not_applicable_count=counts["NOT_APPLICABLE"],
    )
    payload["overall_status"] = (
        "ERROR"
        if counts["ERROR"]
        else "FAIL"
        if counts["FAIL"]
        else "PENDING"
        if counts["PENDING"]
        else "PASS"
        if counts["PASS"]
        else "NOT_APPLICABLE"
    )
    return type(evaluation).model_validate(payload)


def test_validation_keeps_multilingual_and_distinct_executions():
    english = evaluate_response(
        _scenario("shared-scenario", "Weather", "English", "English"),
        _captured("shared-scenario", "Weather", "English"),
        mode="deterministic_only",
    )
    hindi_scenario = _scenario(
        "shared-scenario", "Weather", "Hindi", "Devanagari"
    )
    hindi_capture = _captured("shared-scenario", "Weather", "Hindi")
    hindi_scenario["case_id"] = "shared-scenario__hi"
    hindi_capture["test_case_id"] = "shared-scenario__hi"
    hindi = evaluate_response(
        hindi_scenario,
        hindi_capture,
        mode="deterministic_only",
    )
    separate_execution = english.model_copy(
        update={"execution_result_id": "shared-scenario__en_retry"}
    )

    valid, rejected = validate_evaluations(
        [
            english,
            hindi,
            separate_execution,
            english,
            {"response_evaluation": "malformed"},
        ]
    )

    assert len(valid) == 3
    assert [item["record_index"] for item in rejected] == ["3", "4"]
    assert "exact duplicate" in rejected[0]["diagnostic"]
    assert "response_evaluation must be an object" in rejected[1]["diagnostic"]
    assert {item.expected_response_language for item in valid} == {"English", "Hindi"}
    assert len({item.execution_result_id for item in valid}) == 3


def test_criterion_reporting_identifies_partial_missing_and_duplicate_criteria():
    deterministic = evaluate_response(
        _scenario("det-only", "Weather", "English", "English"),
        _captured("det-only", "Weather", "English"),
        mode="deterministic_only",
    )
    summary = build_evaluation_summary(
        [deterministic],
        run_id="criterion-report",
        evaluation_mode="deterministic_only",
    )

    assert len(summary["criterion_metrics"]) == 10
    assert summary["evaluation_completeness"] == {
        "complete_ten_criterion_evaluations": 0,
        "deterministic_only_partial_evaluations": 1,
        "other_partial_evaluations": 0,
    }
    for criterion in CriterionId:
        metrics = summary["criterion_metrics"][criterion.value]
        assert metrics["missing_count"] == int(
            criterion not in {
                CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
                CriterionId.RESPONSE_LANGUAGE,
                CriterionId.TWO_HOUR_DISCLAIMER,
                CriterionId.LANGUAGE_CONSISTENCY,
                CriterionId.AGRICULTURAL_TERMINOLOGY,
            }
        )
        assert "eligible_count" in metrics
        assert all(
            status in metrics
            for status in ("PASS", "FAIL", "PENDING", "ERROR", "NOT_APPLICABLE")
        )

    malformed_duplicate = deterministic.model_dump(mode="json")
    malformed_duplicate["criterion_results"].append(
        malformed_duplicate["criterion_results"][0]
    )
    valid, rejected = validate_evaluations([malformed_duplicate, deterministic])
    assert valid == [deterministic]
    assert len(rejected) == 1
    assert "duplicate criterion results" in rejected[0]["diagnostic"]


def test_semantic_means_include_only_successful_scores_and_count_all_statuses():
    base = _full_semantic_evaluation()
    evaluations = [
        _with_relevance_status(base, EvaluationStatus.PASS, 0.9),
        _with_relevance_status(base, EvaluationStatus.FAIL, 0.2),
        _with_relevance_status(base, EvaluationStatus.PENDING, 0.3),
        _with_relevance_status(base, EvaluationStatus.ERROR, 0.8),
        _with_relevance_status(base, EvaluationStatus.NOT_APPLICABLE, 0.7),
    ]

    metrics = build_evaluation_summary(
        evaluations,
        run_id="semantic-statuses",
        evaluation_mode="semantic_replay",
    )["semantic_metrics"]
    relevance = metrics["status_counts_by_dimension"][
        CriterionId.ANSWER_RELEVANCE.value
    ]
    assert {
        status: relevance[status]
        for status in ("PASS", "FAIL", "PENDING", "ERROR", "NOT_APPLICABLE")
    } == {
        "PASS": 1,
        "FAIL": 1,
        "PENDING": 1,
        "ERROR": 1,
        "NOT_APPLICABLE": 1,
    }
    assert relevance["eligible_score_count"] == 1
    assert metrics["successful_score_mean_by_dimension"][
        CriterionId.ANSWER_RELEVANCE.value
    ] == 0.9
    assert metrics["complete_semantic_evaluations"] == 5
    assert metrics["partial_semantic_evaluations"] == 0
    assert metrics["eligible_score_count"] == 21
    failed_json = build_evaluation_json(
        [evaluations[1]],
        run_id="failed-score",
        evaluation_mode="semantic_replay",
    )
    failed_csv = list(
        csv.DictReader(io.StringIO(build_evaluation_csv([evaluations[1]])))
    )[0]
    assert failed_json["evaluations"][0]["overall_semantic_score"] == 0.9
    assert failed_csv["answer_relevance_score"] == "0.2"
    assert failed_csv["overall_semantic_score"] == "0.9"


def test_empty_pass_fail_denominator_and_rejected_generator():
    evaluation = evaluate_response(
        _scenario("pending-only", "Weather", "English", "English"),
        _captured("pending-only", "Weather", "English"),
        mode="deterministic_only",
    )
    deterministic_payload = evaluation.model_dump(mode="json")
    deterministic_payload["criterion_results"] = [
        {
            **item,
            "status": "PENDING",
            "passed": None,
        }
        for item in deterministic_payload["criterion_results"]
    ]
    deterministic_payload.update(
        passed_count=0,
        failed_count=0,
        pending_count=5,
        error_count=0,
        not_applicable_count=0,
        overall_status="PENDING",
    )
    pending_deterministic = type(evaluation).model_validate(deterministic_payload)
    pending_semantic = _with_relevance_status(
        _full_semantic_evaluation("pending-only"),
        EvaluationStatus.PENDING,
        0.4,
    )

    rejected = ({"record_index": str(index), "diagnostic": "bad"} for index in range(2))
    summary = build_evaluation_summary(
        [pending_deterministic],
        run_id="no-eligible",
        evaluation_mode="deterministic_only",
        rejected=rejected,
    )
    criterion = summary["criterion_metrics"][
        CriterionId.RETRIEVAL_TOOL_BEHAVIOR.value
    ]
    assert criterion["eligible_count"] == 0
    assert criterion["pass_rate"] is None
    assert summary["rejected_record_count"] == len(summary["rejected_records"]) == 2
    semantic_summary = build_evaluation_summary(
        [pending_semantic],
        run_id="pending-semantic",
        evaluation_mode="semantic_replay",
    )
    assert semantic_summary["semantic_metrics"]["status_counts_by_dimension"][
        CriterionId.ANSWER_RELEVANCE.value
    ]["PENDING"] == 1


def test_dataset_metadata_and_export_counts_are_not_invented():
    evaluation = _full_semantic_evaluation("metadata-case")
    unknown = build_evaluation_json(
        [evaluation],
        run_id="metadata",
        evaluation_mode="semantic_replay",
    )["metadata"]
    known = build_evaluation_json(
        [evaluation],
        run_id="metadata",
        evaluation_mode="semantic_replay",
        dataset_metadata={
            "dataset_version": "actual-v2",
            "total_expected_test_cases": 180,
        },
    )["metadata"]

    assert unknown["dataset_version"] is None
    assert unknown["dataset_size"] is None
    assert known["dataset_version"] == "actual-v2"
    assert known["dataset_size"] == 180
    assert known["exported_evaluation_count"] == 1
    assert known["unique_scenario_count"] == 1
    assert known["unique_language_count"] == 1


def test_json_csv_evidence_consistency_preserves_unicode_and_escaping(
    tmp_path: Path,
):
    from ajrasakha.evaluation.multilingual.schemas import CriterionEvaluation

    evaluation = _full_semantic_evaluation("unicode-case")
    payload = evaluation.model_dump(mode="json")
    payload["scenario_id"] = 'weather, "தமிழ்"\ncase'
    criterion = payload["criterion_results"][0]
    criterion["explanation"] = 'उत्तर, "विशेष"\nदूसरी पंक्ति'
    criterion["supporting_evidence"] = [
        {
            "evidence_type": "test",
            "response_excerpt": "தமிழ் பதில், \"மேற்கோள்\"\nஇரண்டாவது வரி",
            "expected_value": None,
            "actual_value": None,
            "tool_invocation_metadata": {},
            "gdb_retrieval_metadata": {},
            "evidence_source": None,
            "original_query": None,
            "trusted_reference_excerpt": None,
            "identified_issue": None,
            "score": None,
        }
    ]
    evaluation = type(evaluation).model_validate(payload)

    json_payload = build_evaluation_json(
        [evaluation],
        run_id="unicode",
        evaluation_mode="semantic_replay",
    )
    csv_rows = list(csv.DictReader(io.StringIO(build_evaluation_csv([evaluation]))))
    criterion_statuses = json_payload["evaluations"][0]["criterion_statuses"]
    evidence = json_payload["evaluations"][0]["criterion_results"][0]

    assert len(criterion_statuses) == 10
    assert criterion_statuses[CriterionId.ANSWER_RELEVANCE.value] == "PASS"
    assert evidence["score"] is None
    assert evidence["explanation"] == 'उत्तर, "विशेष"\nदूसरी पंक्ति'
    assert evidence["supporting_evidence"][0]["response_excerpt"] == (
        'தமிழ் பதில், "மேற்கோள்"\nஇரண்டாவது வரி'
    )
    assert csv_rows[0]["scenario_id"] == 'weather, "தமிழ்"\ncase'
    assert csv_rows[0]["answer_relevance_status"] == "PASS"
    assert csv_rows[0]["answer_relevance_score"] == "0.9"
    assert csv_rows[0]["response_language_status"]
    assert csv_rows[0]["expected_language"] == "English"
    assert csv_rows[0]["detected_language"] == evaluation.detected_response_language
    assert CriterionEvaluation.model_validate(evidence).score is None
    valid_roundtrip, rejected_roundtrip = validate_evaluations(
        json_payload["evaluations"]
    )
    assert len(valid_roundtrip) == 1
    assert rejected_roundtrip == []

    written = EvaluationOutputWriter(tmp_path).write(
        [evaluation],
        run_id="unicode-export",
        evaluation_mode="semantic_replay",
    )
    evidence_export = json.loads(
        Path(written["evidence_path"]).read_text(encoding="utf-8")
    )[0]
    assert evidence_export["expected_response_language"] == "English"
    assert evidence_export["detected_response_language"] == (
        evaluation.detected_response_language
    )
    assert len(evidence_export["criterion_statuses"]) == 10
    assert evidence_export["criterion_statuses"][
        CriterionId.ANSWER_RELEVANCE.value
    ] == "PASS"
    assert evidence_export["criterion_results"][0]["score"] is None
    assert evidence_export["criterion_results"][0]["evidence"][0][
        "response_excerpt"
    ] == 'தமிழ் பதில், "மேற்கோள்"\nஇரண்டாவது வரி'


def test_safe_filenames_keep_collisions_and_executions_separate(tmp_path: Path):
    base = _full_semantic_evaluation("shared/scenario")
    colliding = base.model_copy(update={"scenario_id": "shared?scenario"})
    second_execution = base.model_copy(
        update={"execution_result_id": "shared/scenario__second"}
    )
    result = EvaluationOutputWriter(tmp_path).write(
        [base, colliding, second_execution],
        run_id="../outside",
        evaluation_mode="semantic_replay",
    )
    run_dir = Path(result["run_dir"])
    individual_files = [Path(path) for path in result["individual_scenario_paths"]]
    exported = json.loads(Path(result["scenarios_path"]).read_text(encoding="utf-8"))

    assert run_dir.parent == tmp_path.resolve()
    assert len({path.name for path in individual_files}) == 3
    assert all(path.parent.parent == run_dir for path in individual_files)
    assert {item["scenario_id"] for item in exported["evaluations"]} == {
        "shared/scenario",
        "shared?scenario",
    }
    assert len(exported["evaluations"]) == 3


def test_overwrite_removes_stale_files_and_failed_overwrite_preserves_export(
    tmp_path: Path, monkeypatch
):
    first = _full_semantic_evaluation("overwrite-one")
    second = _full_semantic_evaluation("overwrite-two")
    writer = EvaluationOutputWriter(tmp_path)
    original = writer.write(
        [first, second],
        run_id="overwrite",
        evaluation_mode="semantic_replay",
    )
    run_dir = Path(original["run_dir"])
    before = {
        path.relative_to(run_dir): path.read_bytes()
        for path in run_dir.rglob("*")
        if path.is_file()
    }
    with pytest.raises(EvaluationOutputError, match="Failed to serialize"):
        writer.write(
            [first],
            run_id="overwrite",
            evaluation_mode="semantic_replay",
            overwrite=True,
            dataset_metadata={"dataset_version": object()},
        )
    assert {
        path.relative_to(run_dir): path.read_bytes()
        for path in run_dir.rglob("*")
        if path.is_file()
    } == before

    import ajrasakha.evaluation.multilingual.evaluation_output as output_module

    real_write = output_module._atomic_write_text

    def fail_csv_write(path: Path, text: str):
        if path.name == "scenario_evaluations.csv":
            raise OSError("injected staged write failure")
        real_write(path, text)

    monkeypatch.setattr(output_module, "_atomic_write_text", fail_csv_write)
    with pytest.raises(EvaluationOutputError, match="injected staged write failure"):
        writer.write(
            [first],
            run_id="overwrite",
            evaluation_mode="semantic_replay",
            overwrite=True,
        )

    after_failure = {
        path.relative_to(run_dir): path.read_bytes()
        for path in run_dir.rglob("*")
        if path.is_file()
    }
    assert after_failure == before
    assert not list(tmp_path.glob(".*.staging-*"))
    assert not list(tmp_path.glob(".*.backup-*"))

    monkeypatch.setattr(output_module, "_atomic_write_text", real_write)
    replacement = writer.write(
        [first],
        run_id="overwrite",
        evaluation_mode="semantic_replay",
        overwrite=True,
    )
    assert len(replacement["individual_scenario_paths"]) == 1
    assert len(list((run_dir / "scenarios").glob("*.json"))) == 1


def test_cli_structured_input_partial_success_mode_and_run_id_validation(
    tmp_path: Path, capsys
):
    from ajrasakha.evaluation.multilingual.cli import main as cli_main

    evaluation = _full_semantic_evaluation("cli-structured")
    input_path = tmp_path / "structured.json"
    input_path.write_text(
        json.dumps(
            {
                "metadata": {
                    "dataset_version": "source-v3",
                    "dataset_size": 30,
                },
                "evaluations": [
                    {"response_evaluation": evaluation.model_dump(mode="json")},
                    {"response_evaluation": []},
                ],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    output_dir = tmp_path / "exports"
    args = [
        "export-evaluation",
        "--input",
        str(input_path),
        "--run-id",
        "structured-run",
        "--output-dir",
        str(output_dir),
        "--no-individual",
        "--mode",
        "semantic_replay",
        "--json",
    ]
    assert cli_main(args) == 2
    result = json.loads(capsys.readouterr().out)
    assert result["valid_count"] == 1
    assert result["rejected_count"] == 1
    assert len(result["generated_files"]) == 4
    assert result["summary"]["rejected_record_count"] == 1
    assert json.loads(Path(result["scenarios_path"]).read_text(encoding="utf-8"))[
        "metadata"
    ]["dataset_size"] == 30

    with pytest.raises(SystemExit) as invalid_mode:
        cli_main(args[:-2] + ["--mode", "live", "--json"])
    assert invalid_mode.value.code == 2
    capsys.readouterr()

    assert cli_main(
        [
            "export-evaluation",
            "--input",
            str(input_path),
            "--run-id",
            "..\\outside",
            "--output-dir",
            str(output_dir),
            "--json",
        ]
    ) == 1
    assert "Invalid run_id" in capsys.readouterr().err


@pytest.mark.parametrize(
    ("contents", "message"),
    [
        ("{bad json", "Invalid JSON"),
        ('{"results": []}', "must be a JSON array"),
        ('["malformed record"]', "All 1 evaluation records were rejected"),
    ],
)
def test_cli_rejects_invalid_export_inputs(
    tmp_path: Path, capsys, contents: str, message: str
):
    from ajrasakha.evaluation.multilingual.cli import main as cli_main

    input_path = tmp_path / "input.json"
    input_path.write_text(contents, encoding="utf-8")
    assert cli_main(
        [
            "export-evaluation",
            "--input",
            str(input_path),
            "--output-dir",
            str(tmp_path / "exports"),
        ]
    ) == 1
    assert message in capsys.readouterr().err

    assert cli_main(
        [
            "export-evaluation",
            "--input",
            str(tmp_path),
            "--output-dir",
            str(tmp_path / "exports"),
        ]
    ) == 1
    assert "not a regular file" in capsys.readouterr().err
    assert cli_main(
        [
            "export-evaluation",
            "--input",
            str(tmp_path / "missing.json"),
            "--output-dir",
            str(tmp_path / "exports"),
        ]
    ) == 1
    assert "not found" in capsys.readouterr().err


def test_cli_exports_runner_generated_consolidated_evaluations_without_mutation(
    tmp_path: Path, capsys
):
    from ajrasakha.evaluation.multilingual.cli import main as cli_main
    from ajrasakha.evaluation.multilingual.multilingual_runner import (
        run_multilingual_suite,
    )

    results_dir = tmp_path / "runner-results"
    run = run_multilingual_suite(
        mode="replay",
        case_ids=["weather-001__en"],
        mock_responses={
            "weather-001__en": {
                "status": "success",
                "response_text": "Monitor the crop and follow local guidance.",
                "component_used": "weather_tool",
            }
        },
        results_dir=results_dir,
        run_id="runner-run",
    )
    source_path = Path(run["paths"]["evaluation_results"])
    original = source_path.read_bytes()
    assert json.loads(original)[0]["response_evaluation"]["scenario_id"] == "weather-001"

    assert cli_main(
        [
            "export-evaluation",
            "--run-id",
            "runner-run",
            "--results-dir",
            str(results_dir),
            "--output-dir",
            str(tmp_path / "exports"),
            "--json",
        ]
    ) == 0
    result = json.loads(capsys.readouterr().out)
    exported = json.loads(Path(result["scenarios_path"]).read_text(encoding="utf-8"))
    assert result["valid_count"] == 1
    assert exported["metadata"]["dataset_size"] == 180
    assert exported["metadata"]["exported_evaluation_count"] == 1
    assert exported["metadata"]["unique_scenario_count"] == 1
    assert exported["metadata"]["unique_language_count"] == 1
    assert source_path.read_bytes() == original
