"""Unified evaluation pipeline and CLI for AjraSakha Project 4 (Phase 3E).

Integrates:
- Dataset loading (``schemas.load_localized_cases``)
- Phase 3A execution / replay (``runner.run_cases_async``)
- Phase 3B deterministic validators (``validators.evaluate_case_deterministic``)
- Phase 3C optional DeepEval semantic judge (``deepeval_judge.evaluate_case_semantic``)
- Incremental JSONL persistence (``evaluated_results.jsonl``) and summary output
  (``summary.json``) ready for Phase 4 Language Quality Matrix generation.

Safety:
- ``mode="replay"`` is ALWAYS the default.
- Live LangGraph execution requires both ``mode="live"`` and ``confirm_live=True``.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import subprocess
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Optional

import httpx

from ajrasakha.evaluation.multilingual.deepeval_judge import (
    DEFAULT_THRESHOLDS,
    DeepEvalConfig,
    evaluate_case_semantic,
    run_semantic_provider_smoke_test,
)
from ajrasakha.evaluation.multilingual.reporting import (
    DATASET_VERSION,
    _rate_block,
    build_coverage_report,
    build_criterion_report,
    build_error_report,
    build_language_quality_matrix,
    compute_evaluation_outcome,
    render_final_report_md,
    render_language_quality_matrix_csv,
)
from ajrasakha.evaluation.multilingual.runner import (
    DEFAULT_REPORTS_DIR,
    LiveExecutionBlockedError,
    RunnerConfig,
    assert_live_execution_allowed,
    get_raw_responses_path,
    load_jsonl_records,
    run_cases_async,
)
from ajrasakha.evaluation.multilingual.schemas import load_localized_cases
from ajrasakha.evaluation.multilingual.validators import (
    evaluate_case_deterministic,
    load_permitted_glossary_terms,
)

DEFAULT_DATASET_PATH = Path(__file__).resolve().parent / "data" / "translations_180.json"


def _disabled_semantic_result(config: DeepEvalConfig) -> dict[str, Any]:
    specs = (
        ("faithfulness", "FaithfulnessMetric"),
        ("answer_relevancy", "AnswerRelevancyMetric"),
        ("agricultural_terminology", "GEval:AgriculturalTerminology"),
        ("cross_lingual_naturalness", "GEval:CrossLingualNaturalness"),
    )
    return {
        "case_id": None,
        "overall_status": "skipped",
        "metrics": {
            dim: {
                "metric_name": name,
                "dimension": dim,
                "status": "skipped",
                "score": None,
                "threshold": config.threshold_for(dim),
                "passed": None,
                "reason": "Semantic evaluation disabled (enable with --semantic / enable_semantic=True).",
                "relevant_evidence": {},
            }
            for dim, name in specs
        },
    }


def _compute_overall_status(
    *,
    execution_record: Optional[dict[str, Any]],
    deterministic: dict[str, Any],
    semantic: dict[str, Any],
    enable_semantic: bool = False,
) -> str:
    if execution_record is None:
        return "skipped"

    exec_status = str(execution_record.get("status") or "").strip()
    if exec_status == "skipped_untranslated":
        return "skipped"
    if exec_status == "error":
        return "error"

    det_statuses = [
        str(v.get("status") or "")
        for v in (deterministic.get("criteria") or {}).values()
        if isinstance(v, dict)
    ]
    sem_statuses = [
        str(v.get("status") or "")
        for v in (semantic.get("metrics") or {}).values()
        if isinstance(v, dict)
    ]
    all_statuses = det_statuses + sem_statuses

    if "error" in all_statuses:
        return "error"
    if "failed" in all_statuses:
        return "failed"
    if "needs_review" in all_statuses or "missing_evidence" in all_statuses:
        return "needs_review"

    applicable_det = [s for s in det_statuses if s != "na"]
    applicable_sem = [s for s in sem_statuses if s != "skipped"]
    if not applicable_det and not applicable_sem:
        return "skipped"
    if all(s == "skipped" for s in applicable_det) and not applicable_sem:
        return "skipped"
    if enable_semantic and not applicable_sem:
        return "needs_review"

    return "passed"


def evaluate_single_case_record(
    case: dict[str, Any],
    execution_record: Optional[dict[str, Any]],
    *,
    baseline_record: Optional[dict[str, Any]] = None,
    permitted_terms: Iterable[str] = (),
    enable_semantic: bool = False,
    deepeval_config: Optional[DeepEvalConfig] = None,
    deepeval_components: Optional[dict[str, Any]] = None,
    glossary_entries: Optional[list[dict[str, Any]]] = None,
) -> dict[str, Any]:
    """Evaluate one localized case and return a unified structured record."""
    cfg = deepeval_config or DeepEvalConfig()
    rec = execution_record if isinstance(execution_record, dict) else {}

    deterministic = evaluate_case_deterministic(
        case,
        rec,
        baseline_record=baseline_record,
        permitted_terms=permitted_terms,
    )

    if enable_semantic and execution_record is not None and rec.get("status") not in {
        "skipped_untranslated",
        "error",
    }:
        semantic = evaluate_case_semantic(
            case,
            rec,
            config=cfg,
            components=deepeval_components,
            glossary_entries=glossary_entries,
        )
    else:
        semantic = _disabled_semantic_result(cfg)
        semantic["case_id"] = case.get("case_id")
        if execution_record is None or rec.get("status") in {"skipped_untranslated", "error"}:
            reason = (
                f"Semantic evaluation skipped because execution status is "
                f"{rec.get('status') or 'missing'}."
            )
            for m in semantic["metrics"].values():
                m["reason"] = reason

    det_criteria = deterministic.get("criteria") or {}
    sem_metrics = semantic.get("metrics") or {}

    overall_status = _compute_overall_status(
        execution_record=execution_record,
        deterministic=deterministic,
        semantic=semantic,
        enable_semantic=enable_semantic,
    )
    evaluation_outcome = compute_evaluation_outcome(
        execution_record=execution_record,
        deterministic=deterministic,
        semantic=semantic,
        overall_status=overall_status,
        enable_semantic=enable_semantic,
    )

    return {
        "case_id": case.get("case_id"),
        "scenario_id": case.get("scenario_id"),
        "domain": case.get("domain"),
        "language": case.get("language"),
        "query_text": case.get("query_text"),
        "final_answer_text": rec.get("final_answer_text"),
        "execution_status": rec.get("status") if execution_record is not None else "missing",
        "execution_error": rec.get("error"),
        "thread_id": rec.get("thread_id"),
        "evaluation_scope": "deterministic_and_semantic" if enable_semantic else "deterministic_only",
        "evaluation_outcome": evaluation_outcome,
        "deterministic_overall_status": deterministic.get("overall_status"),
        "semantic_overall_status": semantic.get("overall_status"),
        "gdb_retrieval": det_criteria.get("gdb_retrieval"),
        "response_language": det_criteria.get("response_language"),
        "two_hour_disclaimer": det_criteria.get("two_hour_disclaimer"),
        "mid_answer_language_switching": det_criteria.get("mid_answer_language_switching"),
        "agricultural_terminology": sem_metrics.get("agricultural_terminology"),
        "faithfulness_score": (sem_metrics.get("faithfulness") or {}).get("score"),
        "answer_relevancy_score": (sem_metrics.get("answer_relevancy") or {}).get("score"),
        "naturalness_score": (sem_metrics.get("cross_lingual_naturalness") or {}).get("score"),
        "deterministic": deterministic,
        "semantic": semantic,
        "overall_status": overall_status,
        "evaluated_at": datetime.now(timezone.utc).isoformat(),
    }


def get_evaluated_results_path(config: RunnerConfig) -> Path:
    """Return ``reports/{run_id}/evaluated_results.jsonl``."""
    return Path(config.reports_dir) / config.run_id / "evaluated_results.jsonl"


def get_summary_path(config: RunnerConfig) -> Path:
    """Return ``reports/{run_id}/summary.json``."""
    return Path(config.reports_dir) / config.run_id / "summary.json"


def _append_jsonl(path: Path, record: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, ensure_ascii=False, default=str) + "\n")
        handle.flush()


def build_evaluation_summary(
    records: list[dict[str, Any]],
    *,
    run_id: str,
    mode: str,
    semantic_enabled: bool,
    dataset_total_cases: Optional[int] = None,
    selected_cases: Optional[int] = None,
    dataset_version: str = DATASET_VERSION,
) -> dict[str, Any]:
    """Aggregate evaluated records into counts, pass rates, and domain×language matrix stats."""
    status_counts: dict[str, int] = defaultdict(int)
    outcome_counts: dict[str, int] = defaultdict(int)
    by_language: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    by_domain: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    matrix: dict[str, dict[str, dict[str, int]]] = defaultdict(
        lambda: defaultdict(lambda: defaultdict(int))
    )

    det_passed = 0
    det_failed = 0
    sem_passed = 0
    sem_failed = 0
    comp_passed = 0
    comp_failed = 0
    overall_passed = 0
    overall_failed = 0
    executed_cases = 0
    det_only_cases = 0
    complete_eval_cases = 0

    for rec in records:
        st = str(rec.get("overall_status") or "error")
        outcome = str(rec.get("evaluation_outcome") or st)
        lang = str(rec.get("language") or "Unknown")
        dom = str(rec.get("domain") or "Unknown")
        status_counts[st] += 1
        outcome_counts[outcome] += 1
        by_language[lang][st] += 1
        by_domain[dom][st] += 1
        matrix[dom][lang][st] += 1

        if rec.get("execution_status") not in {None, "missing", "skipped_untranslated"}:
            executed_cases += 1

        if rec.get("evaluation_scope") == "deterministic_only":
            det_only_cases += 1
        elif rec.get("semantic_overall_status") not in {None, "skipped"}:
            complete_eval_cases += 1

        det_st = str(rec.get("deterministic_overall_status") or "")
        if det_st == "passed":
            det_passed += 1
        elif det_st == "failed":
            det_failed += 1

        sem_st = str(rec.get("semantic_overall_status") or "")
        if sem_st == "passed":
            sem_passed += 1
        elif sem_st == "failed":
            sem_failed += 1

        if rec.get("evaluation_scope") == "deterministic_and_semantic" and sem_st not in {"", "skipped"}:
            if st == "passed":
                comp_passed += 1
            elif st == "failed":
                comp_failed += 1

        if st == "passed":
            overall_passed += 1
        elif st == "failed":
            overall_failed += 1

    return {
        "run_id": run_id,
        "dataset_version": dataset_version,
        "mode": mode,
        "semantic_enabled": semantic_enabled,
        "evaluation_scope": "deterministic_and_semantic" if semantic_enabled else "deterministic_only",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "dataset_total_cases": dataset_total_cases if dataset_total_cases is not None else len(records),
        "selected_cases": selected_cases if selected_cases is not None else len(records),
        "executed_cases": executed_cases,
        "total_cases": len(records),
        "deterministic_only_cases": det_only_cases,
        "complete_evaluation_cases": complete_eval_cases,
        "status_counts": dict(status_counts),
        "outcome_counts": dict(outcome_counts),
        "pass_rates": {
            "deterministic": _rate_block(det_passed, det_failed),
            "semantic": _rate_block(sem_passed, sem_failed),
            "complete_evaluation": _rate_block(comp_passed, comp_failed),
            "overall_eligible": _rate_block(overall_passed, overall_failed),
        },
        "by_language": {k: dict(v) for k, v in by_language.items()},
        "by_domain": {k: dict(v) for k, v in by_domain.items()},
        "language_quality_matrix": {
            dom: {lang: dict(counts) for lang, counts in langs.items()}
            for dom, langs in matrix.items()
        },
    }


def filter_cases(
    cases: Iterable[dict[str, Any]],
    *,
    languages: Optional[Iterable[str]] = None,
    domains: Optional[Iterable[str]] = None,
    scenario_ids: Optional[Iterable[str]] = None,
    case_ids: Optional[Iterable[str]] = None,
    max_cases: Optional[int] = None,
) -> list[dict[str, Any]]:
    """Filter localized cases by language, domain, scenario_id, or case_id."""
    lang_set = {x.strip().casefold() for x in languages if x and x.strip()} if languages else None
    dom_set = {x.strip().casefold() for x in domains if x and x.strip()} if domains else None
    scen_set = {x.strip() for x in scenario_ids if x and x.strip()} if scenario_ids else None
    cid_set = {x.strip() for x in case_ids if x and x.strip()} if case_ids else None

    filtered: list[dict[str, Any]] = []
    for c in cases:
        if lang_set and str(c.get("language") or "").strip().casefold() not in lang_set:
            continue
        if dom_set and str(c.get("domain") or "").strip().casefold() not in dom_set:
            continue
        if scen_set and str(c.get("scenario_id") or "").strip() not in scen_set:
            continue
        if cid_set and str(c.get("case_id") or "").strip() not in cid_set:
            continue
        filtered.append(c)
        if max_cases is not None and len(filtered) >= max(0, max_cases):
            break
    return filtered


async def run_evaluation_pipeline_async(
    cases: Iterable[dict[str, Any]],
    runner_config: RunnerConfig,
    *,
    enable_semantic: bool = False,
    deepeval_config: Optional[DeepEvalConfig] = None,
    deepeval_components: Optional[dict[str, Any]] = None,
    glossary_entries: Optional[list[dict[str, Any]]] = None,
    transport: Optional[httpx.AsyncBaseTransport] = None,
    overwrite_evaluated: bool = True,
    all_dataset_cases: Optional[Iterable[dict[str, Any]]] = None,
) -> dict[str, Any]:
    """Run the full Phase 3A -> 3B -> 3C evaluation pipeline and save all reports."""
    if runner_config.mode == "live":
        assert_live_execution_allowed(runner_config)

    case_list = list(cases)
    dataset_list = list(all_dataset_cases) if all_dataset_cases is not None else case_list
    execution_records = await run_cases_async(
        case_list,
        runner_config,
        transport=transport,
    )
    records_by_case_id = {
        str(r["case_id"]): r for r in execution_records if isinstance(r, dict) and r.get("case_id")
    }

    # Index English baseline records by scenario_id (also check raw_responses.jsonl in case --language filtered English out)
    english_baselines: dict[str, dict[str, Any]] = {}
    all_raw_records, _ = load_jsonl_records(
        get_raw_responses_path(runner_config),
        deduplicate=True,
        run_id=runner_config.run_id,
    )
    for r in list(all_raw_records) + list(execution_records):
        if (
            isinstance(r, dict)
            and r.get("language") == "English"
            and r.get("status") == "success"
            and r.get("scenario_id")
        ):
            english_baselines[str(r["scenario_id"])] = r

    permitted_terms = load_permitted_glossary_terms()
    evaluated_path = get_evaluated_results_path(runner_config)
    summary_path = get_summary_path(runner_config)
    if overwrite_evaluated and evaluated_path.exists():
        evaluated_path.unlink()

    evaluated_records: list[dict[str, Any]] = []
    for case in case_list:
        cid = str(case.get("case_id") or "")
        sid = str(case.get("scenario_id") or "")
        exec_rec = records_by_case_id.get(cid)
        baseline = None if case.get("language") == "English" else english_baselines.get(sid)

        try:
            evaluated = evaluate_single_case_record(
                case,
                exec_rec,
                baseline_record=baseline,
                permitted_terms=permitted_terms,
                enable_semantic=enable_semantic,
                deepeval_config=deepeval_config,
                deepeval_components=deepeval_components,
                glossary_entries=glossary_entries,
            )
        except Exception as exc:
            evaluated = {
                "case_id": cid or None,
                "scenario_id": sid or None,
                "domain": case.get("domain"),
                "language": case.get("language"),
                "query_text": case.get("query_text"),
                "final_answer_text": exec_rec.get("final_answer_text") if exec_rec else None,
                "execution_status": exec_rec.get("status") if exec_rec else "missing",
                "execution_error": f"Pipeline evaluation error ({type(exc).__name__}): {exc}",
                "thread_id": exec_rec.get("thread_id") if exec_rec else None,
                "gdb_retrieval": None,
                "response_language": None,
                "two_hour_disclaimer": None,
                "mid_answer_language_switching": None,
                "agricultural_terminology": None,
                "faithfulness_score": None,
                "answer_relevancy_score": None,
                "naturalness_score": None,
                "deterministic": None,
                "semantic": None,
                "overall_status": "error",
                "evaluated_at": datetime.now(timezone.utc).isoformat(),
            }

        evaluated_records.append(evaluated)
        _append_jsonl(evaluated_path, evaluated)

    summary = build_evaluation_summary(
        evaluated_records,
        run_id=runner_config.run_id,
        mode=runner_config.mode,
        semantic_enabled=enable_semantic,
        dataset_total_cases=len(dataset_list),
        selected_cases=len(case_list),
    )
    matrix_report = build_language_quality_matrix(
        evaluated_records,
        planned_cases=dataset_list,
        run_id=runner_config.run_id,
        mode=runner_config.mode,
        semantic_enabled=enable_semantic,
    )
    criterion_report = build_criterion_report(
        evaluated_records,
        run_id=runner_config.run_id,
        mode=runner_config.mode,
        semantic_enabled=enable_semantic,
    )
    error_report = build_error_report(
        evaluated_records,
        execution_records_by_id=records_by_case_id,
        run_id=runner_config.run_id,
        mode=runner_config.mode,
        semantic_enabled=enable_semantic,
    )
    coverage_report = build_coverage_report(
        all_dataset_cases=dataset_list,
        selected_cases=case_list,
        evaluated_records=evaluated_records,
        run_id=runner_config.run_id,
        mode=runner_config.mode,
        semantic_enabled=enable_semantic,
    )
    final_md = render_final_report_md(
        summary=summary,
        matrix_report=matrix_report,
        criterion_report=criterion_report,
        error_report=error_report,
        coverage_report=coverage_report,
    )

    run_dir = summary_path.parent
    run_dir.mkdir(parents=True, exist_ok=True)
    summary_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")

    matrix_json_path = run_dir / "language_quality_matrix.json"
    matrix_csv_path = run_dir / "language_quality_matrix.csv"
    criterion_path = run_dir / "criterion_report.json"
    error_path = run_dir / "error_report.json"
    coverage_path = run_dir / "coverage_report.json"
    final_md_path = run_dir / "final_report.md"

    matrix_json_path.write_text(json.dumps(matrix_report, indent=2, ensure_ascii=False), encoding="utf-8")
    matrix_csv_path.write_text(render_language_quality_matrix_csv(matrix_report), encoding="utf-8")
    criterion_path.write_text(json.dumps(criterion_report, indent=2, ensure_ascii=False), encoding="utf-8")
    error_path.write_text(json.dumps(error_report, indent=2, ensure_ascii=False), encoding="utf-8")
    coverage_path.write_text(json.dumps(coverage_report, indent=2, ensure_ascii=False), encoding="utf-8")
    final_md_path.write_text(final_md, encoding="utf-8")

    return {
        "summary": summary,
        "records": evaluated_records,
        "language_quality_matrix": matrix_report,
        "criterion_report": criterion_report,
        "error_report": error_report,
        "coverage_report": coverage_report,
        "evaluated_results_path": str(evaluated_path),
        "summary_path": str(summary_path),
        "language_quality_matrix_json_path": str(matrix_json_path),
        "language_quality_matrix_csv_path": str(matrix_csv_path),
        "criterion_report_path": str(criterion_path),
        "error_report_path": str(error_path),
        "coverage_report_path": str(coverage_path),
        "final_report_md_path": str(final_md_path),
    }


def run_evaluation_pipeline(
    cases: Iterable[dict[str, Any]],
    runner_config: RunnerConfig,
    **kwargs: Any,
) -> dict[str, Any]:
    """Synchronous wrapper around ``run_evaluation_pipeline_async``."""
    return asyncio.run(run_evaluation_pipeline_async(cases, runner_config, **kwargs))


def build_arg_parser() -> argparse.ArgumentParser:
    """Build CLI argument parser for the multilingual evaluation suite."""
    parser = argparse.ArgumentParser(
        prog="python -m ajrasakha.evaluation.multilingual",
        description="AjraSakha Project 4 Multilingual Evaluation Pipeline (Phases 3A-3E)",
    )
    parser.add_argument(
        "--offline-tests",
        action="store_true",
        help="Run the offline pytest suite for ajrasakha/evaluation/multilingual/tests/ and exit.",
    )
    parser.add_argument(
        "--dataset",
        type=Path,
        default=DEFAULT_DATASET_PATH,
        help="Path to localized 180-case JSON dataset (default: data/translations_180.json).",
    )
    parser.add_argument(
        "--run-id",
        default=datetime.now(timezone.utc).strftime("run_%Y%m%dT%H%M%SZ"),
        help="Run identifier under --reports-dir (used for replay and output files).",
    )
    parser.add_argument(
        "--reports-dir",
        type=Path,
        default=DEFAULT_REPORTS_DIR,
        help="Base directory for raw_responses.jsonl, evaluated_results.jsonl, and summary.json.",
    )
    parser.add_argument(
        "--mode",
        choices=("replay", "live"),
        default="replay",
        help="Execution mode: 'replay' (default, offline saved responses) or 'live' (requires --confirm-live).",
    )
    parser.add_argument(
        "--confirm-live",
        action="store_true",
        help="Explicit opt-in required when --mode live is used.",
    )
    parser.add_argument(
        "--reviewer-write-mode",
        choices=("disabled", "mock", "staging"),
        default="disabled",
        help="Reviewer write policy for live evaluation (default: disabled).",
    )
    parser.add_argument(
        "--allow-reviewer-writes",
        action="store_true",
        help="Separate explicit opt-in required when --reviewer-write-mode staging is used.",
    )
    parser.add_argument(
        "--reviewer-staging-url",
        default=None,
        help="Explicit non-production staging reviewer endpoint URL.",
    )
    parser.add_argument(
        "--semantic",
        action="store_true",
        help="Enable optional DeepEval semantic evaluation (requires eval dependencies and provider credentials).",
    )
    parser.add_argument(
        "--semantic-smoke-test",
        action="store_true",
        help="Run the opt-in single-case DeepEval provider smoke test (requires --confirm-smoke-test).",
    )
    parser.add_argument(
        "--confirm-smoke-test",
        action="store_true",
        help="Explicit confirmation required to run --semantic-smoke-test against a real provider.",
    )
    parser.add_argument(
        "--controlled-integration",
        action="store_true",
        help="Run opt-in Phase 3D controlled live integration check (requires --confirm-live).",
    )
    parser.add_argument(
        "--deepeval-model",
        default=None,
        help="Optional judge model identifier for DeepEval.",
    )
    parser.add_argument(
        "--deepeval-provider",
        choices=("openai", "gemini"),
        default="openai",
        help="LLM provider used as the DeepEval judge (default: openai).",
    )
    parser.add_argument(
        "--api-key-env",
        default=None,
        help="Override the judge API-key environment variable (defaults by provider).",
    )
    parser.add_argument(
        "--language",
        action="append",
        default=None,
        help="Filter by target language (repeatable, e.g. --language Hindi).",
    )
    parser.add_argument(
        "--domain",
        action="append",
        default=None,
        help="Filter by domain (repeatable, e.g. --domain Pest).",
    )
    parser.add_argument(
        "--scenario-id",
        action="append",
        default=None,
        help="Filter by scenario_id (repeatable, e.g. --scenario-id pest-001).",
    )
    parser.add_argument(
        "--max-cases",
        type=int,
        default=None,
        help="Maximum number of filtered cases to process.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Print final summary JSON to stdout.",
    )
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    """CLI entrypoint for running offline tests, replay evaluation, or opt-in live runs."""
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.offline_tests:
        tests_dir = Path(__file__).resolve().parent / "tests"
        proc = subprocess.run(
            [sys.executable, "-m", "pytest", str(tests_dir), "-v"],
            check=False,
        )
        return proc.returncode

    if args.semantic_smoke_test:
        deepeval_cfg = DeepEvalConfig(
            model=args.deepeval_model,
            provider=args.deepeval_provider,
            api_key_env=args.api_key_env,
        )
        smoke_res = run_semantic_provider_smoke_test(
            confirm=bool(args.confirm_smoke_test),
            config=deepeval_cfg,
        )
        print(json.dumps(smoke_res, indent=2, ensure_ascii=False))
        return 0 if smoke_res.get("executed") else 2

    if args.controlled_integration:
        from ajrasakha.evaluation.multilingual.integration_verifier import (
            run_controlled_integration,
        )

        try:
            int_res = run_controlled_integration(
                confirm_live=bool(args.confirm_live),
                confirm_semantic_smoke=bool(args.confirm_smoke_test),
                reports_dir=args.reports_dir,
            )
        except LiveExecutionBlockedError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 2
        print(json.dumps(int_res, indent=2, ensure_ascii=False))
        return 0 if int_res["routing_verification"]["status"] == "executed" else 2

    runner_config = RunnerConfig(
        mode=args.mode,
        confirm_live=bool(args.confirm_live),
        run_id=args.run_id,
        reports_dir=args.reports_dir,
        max_cases=args.max_cases,
        reviewer_write_mode=args.reviewer_write_mode,
        allow_reviewer_writes=bool(args.allow_reviewer_writes),
        reviewer_staging_url=args.reviewer_staging_url,
    )
    try:
        if runner_config.mode == "live":
            assert_live_execution_allowed(runner_config)
    except LiveExecutionBlockedError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    all_cases = load_localized_cases(args.dataset)
    selected_cases = filter_cases(
        all_cases,
        languages=args.language,
        domains=args.domain,
        scenario_ids=args.scenario_id,
        max_cases=args.max_cases,
    )

    deepeval_cfg = DeepEvalConfig(
        model=args.deepeval_model,
        provider=args.deepeval_provider,
        api_key_env=args.api_key_env,
    )

    result = run_evaluation_pipeline(
        selected_cases,
        runner_config,
        enable_semantic=bool(args.semantic),
        deepeval_config=deepeval_cfg,
        all_dataset_cases=all_cases,
    )
    if args.json:
        print(json.dumps(result["summary"], indent=2, ensure_ascii=False))
    else:
        summary = result["summary"]
        print(
            f"Run '{summary['run_id']}' ({summary['mode']}, semantic={summary['semantic_enabled']}): "
            f"{summary['total_cases']} cases -> {summary['status_counts']}"
        )
        print(f"Results: {result['evaluated_results_path']}")
        print(f"Summary: {result['summary_path']}")

    has_failures_or_errors = any(
        r.get("overall_status") in {"failed", "error"} for r in result["records"]
    )
    return 1 if has_failures_or_errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
