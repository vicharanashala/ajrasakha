"""Offline integration tests for Phase 3E unified evaluation pipeline and CLI."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from ajrasakha.agents.answer_footers import FOOTER_SEPARATOR
from ajrasakha.evaluation.multilingual import pipeline as pl
from ajrasakha.evaluation.multilingual.deepeval_judge import DeepEvalConfig
from ajrasakha.evaluation.multilingual.pipeline import (
    evaluate_single_case_record,
    filter_cases,
    get_evaluated_results_path,
    get_summary_path,
    main,
    run_evaluation_pipeline_async,
)
from ajrasakha.evaluation.multilingual.runner import RunnerConfig, get_raw_responses_path
from ajrasakha.evaluation.multilingual.schemas import LANGUAGE_SCRIPTS
from ajrasakha.evaluation.multilingual.tests.test_deepeval_judge import _make_fake_components


def _make_case(
    *,
    case_id: str,
    scenario_id: str = "pest-001",
    domain: str = "Pest",
    language: str = "English",
    query_text: str | None = "How to manage fall armyworm in maize?",
    expected_gdb: bool = True,
    expected_gdb_question_id: str | None = "pending",
    scenario_type: str = "pending_verification",
    expect_two_hour_disclaimer: bool | None = False,
) -> dict[str, Any]:
    return {
        "case_id": case_id,
        "scenario_id": scenario_id,
        "domain": domain,
        "subcategory": "Fall armyworm management",
        "crop": "Maize",
        "location": {"state": "Madhya Pradesh", "district": "Chhindwara"},
        "language": language,
        "script_language": LANGUAGE_SCRIPTS[language],
        "query_text": query_text,
        "expected_component": "GDB" if expected_gdb else "Weather tool",
        "expected_gdb": expected_gdb,
        "expected_gdb_question_id": expected_gdb_question_id,
        "expected_behaviour": "Provide IPM guidance.",
        "evaluation_notes": "Check GDB retrieval and language.",
        "scenario_type": scenario_type,
        "expect_two_hour_disclaimer": expect_two_hour_disclaimer,
        "translation_status": "source_english" if language == "English" else "validated",
        "requires_external_validation": True,
    }


def _make_mock_transport(answers_by_query: dict[str, tuple[str, str]]) -> httpx.MockTransport:
    thread_queries: dict[str, str] = {}

    def _handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if request.method == "POST" and path == "/threads":
            body = json.loads(request.content.decode("utf-8"))
            return httpx.Response(201, json={"thread_id": body["thread_id"]})

        if request.method == "POST" and path.endswith("/runs/stream"):
            tid = path.split("/")[2]
            body = json.loads(request.content.decode("utf-8"))
            q = body["input"]["messages"][0]["content"]
            thread_queries[tid] = q
            ans, qid = answers_by_query[q]
            state_values = {
                "messages": [
                    {"type": "human", "content": q},
                    {"type": "ai", "content": "", "tool_calls": [{"id": "tc1", "name": "gdb", "args": {}}]},
                    {
                        "type": "tool",
                        "name": "gdb",
                        "tool_call_id": "tc1",
                        "content": json.dumps(
                            {
                                "is_exact": True,
                                "is_similar": False,
                                "chosen_question_id": qid,
                                "exact_match": {
                                    "question_id": qid,
                                    "question": "How to manage fall armyworm in maize?",
                                    "answer": "Monitor maize fields regularly and apply recommended IPM.",
                                },
                            }
                        ),
                    },
                    {"type": "ai", "content": ans},
                ],
                "plan": {
                    "domain": "Plant Protection",
                    "domains": ["Plant Protection"],
                    "vocal_language": "Hindi" if "मक्का" in q else "English",
                    "script_language": "Devanagari" if "मक्का" in q else "English",
                    "tools_used": ["knowledge_base"],
                },
                "golden_retrieval_audit": {
                    "status": "selected",
                    "selected_question_id": qid,
                },
            }
            sse = (
                f"event: values\n"
                f"data: {json.dumps(state_values, ensure_ascii=False)}\n\n"
                f"event: end\n"
                f'data: {{"status":"success"}}\n\n'
            )
            return httpx.Response(200, text=sse)

        if request.method == "GET" and path.endswith("/state"):
            tid = path.split("/")[2]
            q = thread_queries[tid]
            ans, qid = answers_by_query[q]
            state_values = {
                "messages": [
                    {"type": "human", "content": q},
                    {"type": "ai", "content": "", "tool_calls": [{"id": "tc1", "name": "gdb", "args": {}}]},
                    {
                        "type": "tool",
                        "name": "gdb",
                        "tool_call_id": "tc1",
                        "content": json.dumps(
                            {
                                "is_exact": True,
                                "is_similar": False,
                                "chosen_question_id": qid,
                                "exact_match": {
                                    "question_id": qid,
                                    "question": "How to manage fall armyworm in maize?",
                                    "answer": "Monitor maize fields regularly and apply recommended IPM.",
                                },
                            }
                        ),
                    },
                    {"type": "ai", "content": ans},
                ],
                "plan": {
                    "domain": "Plant Protection",
                    "domains": ["Plant Protection"],
                    "vocal_language": "Hindi" if "मक्का" in q else "English",
                    "script_language": "Devanagari" if "मक्का" in q else "English",
                    "tools_used": ["knowledge_base"],
                },
                "golden_retrieval_audit": {
                    "status": "selected",
                    "selected_question_id": qid,
                },
            }
            return httpx.Response(200, json={"values": state_values})

        return httpx.Response(404, json={"detail": "Not found"})

    return httpx.MockTransport(_handler)


@pytest.mark.asyncio
async def test_full_pipeline_mocked_live_with_deterministic_and_semantic(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "offline-test-key")
    cases = [
        _make_case(
            case_id="pest-001__en",
            language="English",
            query_text="How to manage fall armyworm in maize?",
            expected_gdb_question_id="gdb-101",
            scenario_type="covered",
        ),
        _make_case(
            case_id="pest-001__hi",
            language="Hindi",
            query_text="मक्का में फॉल आर्मीवर्म का नियंत्रण कैसे करें?",
        ),
        _make_case(
            case_id="pest-001__ta",
            language="Tamil",
            query_text=None,
        ),
    ]
    cases[2]["translation_status"] = "needs_review"

    transport = _make_mock_transport(
        {
            "How to manage fall armyworm in maize?": (
                f"Monitor maize fields regularly for fall armyworm.\n{FOOTER_SEPARATOR}\nSources:\n- KVK",
                "gdb-101",
            ),
            "मक्का में फॉल आर्मीवर्म का नियंत्रण कैसे करें?": (
                f"मक्का की फसल में फॉल आर्मीवर्म की नियमित निगरानी करें।\n{FOOTER_SEPARATOR}\nSources:\n- KVK",
                "gdb-101",
            ),
        }
    )

    glossary = [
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

    cfg = RunnerConfig(
        mode="live",
        confirm_live=True,
        run_id="pipe_live_mock",
        reports_dir=tmp_path,
    )
    out = await run_evaluation_pipeline_async(
        cases,
        cfg,
        enable_semantic=True,
        deepeval_config=DeepEvalConfig(),
        deepeval_components=_make_fake_components(),
        glossary_entries=glossary,
        transport=transport,
    )

    assert len(out["records"]) == 3
    by_id = {r["case_id"]: r for r in out["records"]}

    required_keys = {
        "case_id",
        "scenario_id",
        "domain",
        "language",
        "query_text",
        "final_answer_text",
        "gdb_retrieval",
        "response_language",
        "two_hour_disclaimer",
        "mid_answer_language_switching",
        "agricultural_terminology",
        "faithfulness_score",
        "answer_relevancy_score",
        "naturalness_score",
        "deterministic",
        "semantic",
        "overall_status",
    }
    for rec in out["records"]:
        assert required_keys <= set(rec.keys())

    assert by_id["pest-001__en"]["overall_status"] == "passed"
    assert by_id["pest-001__en"]["faithfulness_score"] == pytest.approx(0.85)

    assert by_id["pest-001__hi"]["overall_status"] == "passed"
    assert by_id["pest-001__hi"]["gdb_retrieval"]["status"] == "passed"
    assert by_id["pest-001__hi"]["gdb_retrieval"]["expected"] == "baseline:gdb-101"

    assert by_id["pest-001__ta"]["execution_status"] == "skipped_untranslated"
    assert by_id["pest-001__ta"]["overall_status"] == "skipped"
    assert by_id["pest-001__ta"]["faithfulness_score"] is None

    eval_path = get_evaluated_results_path(cfg)
    summary_path = get_summary_path(cfg)
    assert eval_path.exists()
    assert summary_path.exists()

    lines = [json.loads(line) for line in eval_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    assert len(lines) == 3
    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    assert summary["total_cases"] == 3
    assert summary["status_counts"] == {"passed": 2, "skipped": 1}
    assert "Pest" in summary["language_quality_matrix"]


@pytest.mark.asyncio
async def test_pipeline_replay_mode_evaluates_saved_responses_without_network(tmp_path: Path):
    cfg = RunnerConfig(mode="replay", run_id="saved_run", reports_dir=tmp_path)
    raw_path = get_raw_responses_path(cfg)
    raw_path.parent.mkdir(parents=True, exist_ok=True)
    saved_records = [
        {
            "case_id": "pest-001__en",
            "scenario_id": "pest-001",
            "language": "English",
            "domain": "Pest",
            "status": "success",
            "error": None,
            "thread_id": "999000000001-2026-12-06",
            "final_answer_text": f"Monitor maize fields regularly.\n{FOOTER_SEPARATOR}\nSources:\n- KVK",
            "chosen_question_id": "gdb-101",
            "gdb_tool_message": {"chosen_question_id": "gdb-101"},
            "golden_retrieval_audit": {"selected_question_id": "gdb-101"},
            "tools_used": ["gdb"],
            "executed_at": "2026-12-06T08:30:00+00:00",
        },
        {
            "case_id": "pest-001__hi",
            "scenario_id": "pest-001",
            "language": "Hindi",
            "domain": "Pest",
            "status": "success",
            "error": None,
            "thread_id": "999000000002-2026-12-06",
            "final_answer_text": f"मक्का में फॉल आर्मीवर्म की निगरानी करें।\n{FOOTER_SEPARATOR}\nSources:\n- KVK",
            "chosen_question_id": "gdb-999",
            "gdb_tool_message": {"chosen_question_id": "gdb-999"},
            "golden_retrieval_audit": {"selected_question_id": "gdb-999"},
            "tools_used": ["gdb"],
            "executed_at": "2026-12-06T08:30:00+00:00",
        },
    ]
    raw_path.write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in saved_records) + "\n",
        encoding="utf-8",
    )

    cases = [
        _make_case(
            case_id="pest-001__en",
            language="English",
            expected_gdb_question_id="gdb-101",
            scenario_type="covered",
        ),
        _make_case(
            case_id="pest-001__hi",
            language="Hindi",
            query_text="मक्का में फॉल आर्मीवर्म?",
        ),
    ]
    out = await run_evaluation_pipeline_async(cases, cfg, enable_semantic=False)
    by_id = {r["case_id"]: r for r in out["records"]}

    assert by_id["pest-001__en"]["overall_status"] == "passed"
    assert by_id["pest-001__hi"]["overall_status"] == "failed"
    assert by_id["pest-001__hi"]["gdb_retrieval"]["status"] == "failed"
    assert by_id["pest-001__hi"]["semantic"]["overall_status"] == "skipped"


@pytest.mark.asyncio
async def test_pipeline_isolates_per_case_exception_and_preserves_other_results(tmp_path: Path, monkeypatch):
    cfg = RunnerConfig(mode="replay", run_id="fault_isolation", reports_dir=tmp_path)
    raw_path = get_raw_responses_path(cfg)
    raw_path.parent.mkdir(parents=True, exist_ok=True)
    raw_path.write_text(
        "\n".join(
            [
                json.dumps(
                    {
                        "case_id": "weather-001__en",
                        "scenario_id": "weather-001",
                        "language": "English",
                        "domain": "Weather",
                        "status": "success",
                        "final_answer_text": "Light rain expected tomorrow.",
                        "tools_used": ["weather"],
                        "executed_at": "2026-12-06T08:30:00+00:00",
                    }
                ),
                json.dumps(
                    {
                        "case_id": "weather-002__en",
                        "scenario_id": "weather-002",
                        "language": "English",
                        "domain": "Weather",
                        "status": "success",
                        "final_answer_text": "Clear skies expected.",
                        "tools_used": ["weather"],
                        "executed_at": "2026-12-06T08:30:00+00:00",
                    }
                ),
            ]
        )
        + "\n",
        encoding="utf-8",
    )

    real_eval = pl.evaluate_single_case_record

    def _boom_on_first(case, *args, **kwargs):
        if case.get("case_id") == "weather-001__en":
            raise ValueError("Simulated per-case bug")
        return real_eval(case, *args, **kwargs)

    monkeypatch.setattr(pl, "evaluate_single_case_record", _boom_on_first)

    cases = [
        _make_case(
            case_id="weather-001__en",
            scenario_id="weather-001",
            domain="Weather",
            expected_gdb=False,
            expected_gdb_question_id=None,
            scenario_type="covered",
        ),
        _make_case(
            case_id="weather-002__en",
            scenario_id="weather-002",
            domain="Weather",
            expected_gdb=False,
            expected_gdb_question_id=None,
            scenario_type="covered",
        ),
    ]
    out = await run_evaluation_pipeline_async(cases, cfg)
    by_id = {r["case_id"]: r for r in out["records"]}
    assert by_id["weather-001__en"]["overall_status"] == "error"
    assert "Simulated per-case bug" in by_id["weather-001__en"]["execution_error"]
    assert by_id["weather-002__en"]["overall_status"] == "passed"

    saved_lines = get_evaluated_results_path(cfg).read_text(encoding="utf-8").splitlines()
    assert len(saved_lines) == 2


def test_missing_execution_record_never_passes():
    case = _make_case(case_id="market-001__en", domain="Market", expected_gdb=False, expected_gdb_question_id=None, scenario_type="covered")
    res = evaluate_single_case_record(case, None, enable_semantic=False)
    assert res["execution_status"] == "missing"
    assert res["overall_status"] == "skipped"


def test_cli_blocks_live_without_confirm_and_runs_replay(tmp_path: Path, capsys):
    dataset_path = tmp_path / "dataset.json"
    dataset_path.write_text(
        json.dumps(
            [
                _make_case(
                    case_id="weather-001__en",
                    scenario_id="weather-001",
                    domain="Weather",
                    expected_gdb=False,
                    expected_gdb_question_id=None,
                    scenario_type="covered",
                )
            ]
        ),
        encoding="utf-8",
    )

    rc_blocked = main(
        [
            "--dataset",
            str(dataset_path),
            "--reports-dir",
            str(tmp_path / "reports"),
            "--run-id",
            "cli_test",
            "--mode",
            "live",
        ]
    )
    assert rc_blocked == 2
    err = capsys.readouterr().err
    assert "confirm_live" in err

    rc_replay = main(
        [
            "--dataset",
            str(dataset_path),
            "--reports-dir",
            str(tmp_path / "reports"),
            "--run-id",
            "cli_test",
            "--json",
        ]
    )
    assert rc_replay == 0
    out_json = json.loads(capsys.readouterr().out)
    assert out_json["mode"] == "replay"
    assert out_json["total_cases"] == 1
    assert out_json["status_counts"] == {"skipped": 1}


def test_cli_offline_tests_flag_dispatches_pytest(monkeypatch):
    recorded: dict[str, Any] = {}

    class _FakeProc:
        returncode = 0

    def _fake_run(cmd, check=False):
        recorded["cmd"] = cmd
        return _FakeProc()

    monkeypatch.setattr(pl.subprocess, "run", _fake_run)
    rc = main(["--offline-tests"])
    assert rc == 0
    assert "-m" in recorded["cmd"]
    assert "pytest" in recorded["cmd"]


def test_filter_cases_filters_by_language_domain_and_max():
    cases = [
        _make_case(case_id="w1__en", scenario_id="w1", domain="Weather", language="English"),
        _make_case(case_id="w1__hi", scenario_id="w1", domain="Weather", language="Hindi"),
        _make_case(case_id="p1__hi", scenario_id="p1", domain="Pest", language="Hindi"),
    ]
    filtered = filter_cases(cases, languages=["Hindi"], domains=["Weather"], max_cases=1)
    assert [c["case_id"] for c in filtered] == ["w1__hi"]


def test_matrix_aggregation_across_all_five_domains_and_six_languages():
    from ajrasakha.evaluation.multilingual.pipeline import build_evaluation_summary

    domains = ("Weather", "Pest", "Government Schemes", "Soil", "Market")
    languages = ("English", "Hindi", "Kannada", "Tamil", "Punjabi", "Telugu")
    records: list[dict[str, Any]] = []
    for dom in domains:
        for idx, lang in enumerate(languages):
            status = "passed" if idx == 0 else ("skipped" if idx % 2 == 1 else "needs_review")
            records.append(
                {
                    "case_id": f"{dom.lower()}__{lang.lower()}",
                    "domain": dom,
                    "language": lang,
                    "overall_status": status,
                }
            )

    summary = build_evaluation_summary(
        records,
        run_id="matrix_test",
        mode="replay",
        semantic_enabled=False,
    )
    assert summary["total_cases"] == 30
    assert summary["evaluation_scope"] == "deterministic_only"
    assert set(summary["language_quality_matrix"].keys()) == set(domains)
    for dom in domains:
        assert set(summary["language_quality_matrix"][dom].keys()) == set(languages)
    assert summary["status_counts"] == {"passed": 5, "skipped": 15, "needs_review": 10}


@pytest.mark.parametrize("language", ["English", "Hindi", "Kannada", "Tamil", "Punjabi", "Telugu"])
def test_disclaimer_catalog_all_six_languages_and_time_variants(language: str):
    from datetime import datetime, timezone
    from ajrasakha.agents.translation_catalog import (
        get_early_morning_disclaimer,
        get_late_night_disclaimer,
        get_testing_disclaimer,
        get_two_hour_disclaimer,
    )
    from ajrasakha.evaluation.multilingual.validators import validate_two_hour_disclaimer

    script = LANGUAGE_SCRIPTS[language]
    testing = get_testing_disclaimer(script, language)
    case = _make_case(
        case_id=f"disc__{language}",
        language=language,
        scenario_type="uncovered",
        expect_two_hour_disclaimer=True,
    )

    for dt_utc, getter in (
        (datetime(2026, 12, 6, 8, 30, tzinfo=timezone.utc), get_two_hour_disclaimer),      # 14:00 IST
        (datetime(2026, 12, 6, 17, 0, tzinfo=timezone.utc), get_late_night_disclaimer),     # 22:30 IST
        (datetime(2026, 12, 6, 20, 30, tzinfo=timezone.utc), get_early_morning_disclaimer), # 02:00 IST
    ):
        text = f"{getter(script, language)}\n\n{FOOTER_SEPARATOR}\n\n{testing}"
        res = validate_two_hour_disclaimer(
            case,
            {"final_answer_text": text, "translate_path": "empty_gdb", "executed_at": dt_utc.isoformat()},
        )
        assert res["status"] == "passed"


def test_integration_verifier_enforces_opt_in_and_reports_blockers_without_network(tmp_path: Path):
    from ajrasakha.evaluation.multilingual.integration_verifier import (
        assess_integration_prerequisites,
        run_controlled_integration,
    )
    from ajrasakha.evaluation.multilingual.runner import LiveExecutionBlockedError

    prereqs = assess_integration_prerequisites()
    assert prereqs["total_scenarios"] == 30
    assert prereqs["total_cases"] == 180
    assert prereqs["verified_gdb_count"] == 0
    assert prereqs["validated_indic_count"] == 0
    assert prereqs["reviewer_write_mode"] == "disabled"

    with pytest.raises(LiveExecutionBlockedError, match="confirm_live=True"):
        run_controlled_integration(confirm_live=False, reports_dir=tmp_path)

    def unreachable_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("Connection refused")

    report = run_controlled_integration(
        confirm_live=True,
        reports_dir=tmp_path,
        base_url="http://127.0.0.1:2026",
        transport=httpx.MockTransport(unreachable_handler),
    )
    assert report["routing_verification"]["status"] == "blocked"
    assert report["gdb_retrieval"]["status"] == "blocked"
    assert report["cross_lingual_parity"]["status"] == "blocked"
    assert report["indic_responses"]["status"] == "blocked"
    assert report["deepeval_smoke"]["executed"] is False


@pytest.mark.asyncio
async def test_all_eight_reports_pass_rates_error_scrubbing_and_outcomes(tmp_path: Path):
    from ajrasakha.evaluation.multilingual.reporting import compute_pass_rate

    assert compute_pass_rate(0, 0) is None
    assert compute_pass_rate(3, 1) == 75.0

    cfg = RunnerConfig(mode="replay", run_id="reports_full", reports_dir=tmp_path)
    raw_path = get_raw_responses_path(cfg)
    raw_path.parent.mkdir(parents=True, exist_ok=True)
    raw_records = [
        {
            "run_id": "reports_full",
            "case_id": "pest-001__en",
            "scenario_id": "pest-001",
            "language": "English",
            "domain": "Pest",
            "status": "success",
            "error": None,
            "initial_error": "HTTP 503 with key sk-secret123456789",
            "retry_count": 1,
            "retry_succeeded": True,
            "resumed": False,
            "thread_id": "910000000001-2026-12-09",
            "final_answer_text": "Monitor maize fields regularly for fall armyworm.",
            "chosen_question_id": "gdb-101",
            "gdb_tool_message": {"chosen_question_id": "gdb-101"},
            "golden_retrieval_audit": {"selected_question_id": "gdb-101"},
            "tools_used": ["gdb"],
            "executed_at": "2026-12-09T08:30:00+00:00",
        },
        {
            "run_id": "reports_full",
            "case_id": "pest-001__hi",
            "scenario_id": "pest-001",
            "language": "Hindi",
            "domain": "Pest",
            "status": "error",
            "error": "TimeoutException: timed out using x-api-key=supersecret",
            "error_category": "timeout",
            "exception_type": "ReadTimeout",
            "retry_count": 2,
            "retry_succeeded": False,
            "resumed": True,
            "thread_id": "910000000002-2026-12-09",
            "final_answer_text": None,
            "tools_used": [],
            "executed_at": "2026-12-09T08:30:00+00:00",
        },
    ]
    raw_path.write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in raw_records) + "\n",
        encoding="utf-8",
    )

    cases = [
        _make_case(
            case_id="pest-001__en",
            language="English",
            expected_gdb_question_id="gdb-101",
            scenario_type="covered",
        ),
        _make_case(
            case_id="pest-001__hi",
            language="Hindi",
            query_text="मक्का में फॉल आर्मीवर्म?",
        ),
    ]
    out = await run_evaluation_pipeline_async(cases, cfg, enable_semantic=False)
    for key in (
        "evaluated_results_path",
        "summary_path",
        "language_quality_matrix_json_path",
        "language_quality_matrix_csv_path",
        "criterion_report_path",
        "error_report_path",
        "coverage_report_path",
        "final_report_md_path",
    ):
        assert Path(out[key]).exists()

    summary = out["summary"]
    assert summary["pass_rates"]["overall_eligible"]["pass_rate"] == 100.0
    assert summary["pass_rates"]["semantic"]["pass_rate"] is None
    assert summary["pass_rates"]["semantic"]["pass_rate_display"] == "N/A"
    assert out["records"][0]["evaluation_outcome"] == "deterministic_only_pass"
    assert out["records"][1]["evaluation_outcome"] == "error"

    err_report = out["error_report"]
    assert err_report["total_error_entries"] == 2
    serialized_err = json.dumps(err_report)
    assert "sk-secret123456789" not in serialized_err
    assert "supersecret" not in serialized_err
    assert "[REDACTED]" in serialized_err

    crit_report = out["criterion_report"]
    assert set(crit_report["criteria"].keys()) == {
        "gdb_retrieval_accuracy",
        "cross_lingual_gdb_parity",
        "response_language",
        "two_hour_disclaimer",
        "mid_answer_language_switching",
        "agricultural_terminology",
        "faithfulness",
        "answer_relevancy",
        "cross_lingual_naturalness",
    }


def test_cli_edge_cases_max_cases_zero_and_nonzero_exit_on_failure(tmp_path: Path):
    dataset_path = tmp_path / "dataset.json"
    dataset_path.write_text(
        json.dumps(
            [
                _make_case(
                    case_id="pest-001__en",
                    scenario_id="pest-001",
                    domain="Pest",
                    expected_gdb=True,
                    expected_gdb_question_id="gdb-101",
                    scenario_type="covered",
                )
            ]
        ),
        encoding="utf-8",
    )

    # max_cases=0 produces 0 cases and exits 0 cleanly
    rc_zero = main(
        [
            "--dataset",
            str(dataset_path),
            "--reports-dir",
            str(tmp_path / "reports"),
            "--run-id",
            "zero_cases",
            "--max-cases",
            "0",
        ]
    )
    assert rc_zero == 0

    # Failed case in replay causes CLI to return exit code 1
    cfg = RunnerConfig(mode="replay", run_id="fail_exit", reports_dir=tmp_path / "reports")
    raw_path = get_raw_responses_path(cfg)
    raw_path.parent.mkdir(parents=True, exist_ok=True)
    raw_path.write_text(
        json.dumps(
            {
                "run_id": "fail_exit",
                "case_id": "pest-001__en",
                "scenario_id": "pest-001",
                "language": "English",
                "domain": "Pest",
                "status": "success",
                "final_answer_text": "Monitor maize.",
                "chosen_question_id": "wrong-id",
                "gdb_tool_message": {"chosen_question_id": "wrong-id"},
                "golden_retrieval_audit": {"selected_question_id": "wrong-id"},
                "tools_used": ["gdb"],
                "executed_at": "2026-12-09T08:30:00+00:00",
            }
        )
        + "\n",
        encoding="utf-8",
    )
    rc_fail = main(
        [
            "--dataset",
            str(dataset_path),
            "--reports-dir",
            str(tmp_path / "reports"),
            "--run-id",
            "fail_exit",
        ]
    )
    assert rc_fail == 1
