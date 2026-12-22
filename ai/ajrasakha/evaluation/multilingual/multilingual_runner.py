"""Task 5E: Main Multilingual Test Runner integrating Phase 2-4 and Tasks 5A-5D."""

from __future__ import annotations

import asyncio
import json
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Callable, Iterable, Optional

import httpx

from ajrasakha.evaluation.multilingual.deepeval_judge import (
    DeepEvalConfig,
    evaluate_case_semantic,
)
from ajrasakha.evaluation.multilingual.execution_adapter import (
    ExecutionAdapter,
    ExecutionMode,
    LiveExecutionAdapter,
    ReplayExecutionAdapter,
)
from ajrasakha.evaluation.multilingual.input_loader import (
    DEFAULT_EXPECTATIONS_PATH,
    DEFAULT_SCENARIOS_PATH,
    DEFAULT_TRANSLATIONS_PATH,
    InputBundle,
    NormalizedTestCase,
    load_unified_test_cases,
)
from ajrasakha.evaluation.multilingual.reporting import (
    build_language_quality_matrix,
    compute_pass_rate,
    scrub_secrets,
)
from ajrasakha.evaluation.multilingual.response_capture import (
    CaptureBatchResult,
    CapturedTestResult,
    ExecutionErrorRecord,
    execute_and_capture_case,
)
from ajrasakha.evaluation.multilingual.result_storage import (
    DEFAULT_RESULTS_DIR,
    ResultStorage,
    ResultStorageError,
    RunSummary,
    _atomic_write_json,
    _read_json,
)
from ajrasakha.evaluation.multilingual.runner import (
    LiveExecutionBlockedError,
    RunnerConfig,
    assert_live_execution_allowed,
)
from ajrasakha.evaluation.multilingual.validators import (
    evaluate_case_deterministic,
    load_permitted_glossary_terms,
)
from ajrasakha.evaluation.multilingual.evaluation_orchestrator import evaluate_response
from ajrasakha.evaluation.multilingual.schemas import ResponseEvaluation


def select_test_cases(
    test_cases: Iterable[NormalizedTestCase],
    *,
    languages: Optional[Iterable[str]] = None,
    domains: Optional[Iterable[str]] = None,
    scenario_ids: Optional[Iterable[str]] = None,
    case_ids: Optional[Iterable[str]] = None,
    max_cases: Optional[int] = None,
) -> list[NormalizedTestCase]:
    """Filter normalized test cases by language, domain, scenario_id, or case_id."""
    if max_cases is not None:
        if max_cases < 0:
            raise ValueError("max_cases must be >= 0")
        if max_cases == 0:
            return []

    lang_set = {x.strip().casefold() for x in languages if x and x.strip()} if languages else None
    dom_set = {x.strip().casefold() for x in domains if x and x.strip()} if domains else None
    scen_set = {x.strip().casefold() for x in scenario_ids if x and x.strip()} if scenario_ids else None
    cid_set = {x.strip().casefold() for x in case_ids if x and x.strip()} if case_ids else None

    selected: list[NormalizedTestCase] = []
    for tc in test_cases:
        if lang_set and tc.language.strip().casefold() not in lang_set:
            continue
        if dom_set and tc.domain.strip().casefold() not in dom_set:
            continue
        if scen_set and tc.scenario_id.strip().casefold() not in scen_set:
            continue
        if cid_set and tc.case_id.strip().casefold() not in cid_set:
            continue
        selected.append(tc)
        if max_cases is not None and len(selected) >= max_cases:
            break
    return selected


def _to_validator_case_dict(tc: NormalizedTestCase) -> dict[str, Any]:
    expected_gdb = tc.expected_component.value == "golden_dataset"
    return {
        "case_id": tc.case_id,
        "scenario_id": tc.scenario_id,
        "domain": tc.domain,
        "subcategory": tc.subcategory,
        "crop": tc.crop,
        "location": tc.location,
        "language": tc.language,
        "script_language": tc.script_language,
        "question_en": tc.original_query,
        "query_text": tc.translated_query,
        "expected_component": (
            "GDB"
            if expected_gdb
            else ("Weather tool" if tc.expected_component.value == "weather_tool" else "Daily Price tool")
        ),
        "expected_gdb": expected_gdb,
        "expected_gdb_question_id": "pending" if tc.expected_gdb_status.value == "pending_verification" else None,
        "scenario_type": tc.expected_coverage.value,
        "expect_two_hour_disclaimer": None,
        "translation_status": tc.translation_status,
    }


def _to_validator_record_dict(cap: CapturedTestResult) -> dict[str, Any]:
    meta = cap.retrieval_metadata if isinstance(cap.retrieval_metadata, dict) else {}
    tools_used: list[str] = [cap.component_used] if cap.component_used else []
    gdb_msg: Optional[dict[str, Any]] = meta.get("gdb_tool_message")
    audit: Optional[dict[str, Any]] = meta.get("golden_retrieval_audit")
    if gdb_msg is None and cap.gdb_ids:
        gdb_msg = {"chosen_question_id": cap.gdb_ids[0]}
    if audit is None and cap.gdb_ids:
        audit = {"status": "selected", "selected_question_id": cap.gdb_ids[0]}

    record: dict[str, Any] = {
        "case_id": cap.test_case_id,
        "scenario_id": cap.scenario_id,
        "language": cap.language,
        "domain": cap.domain,
        "query_text": cap.translated_query,
        "final_answer_text": cap.response_text,
        "vocal_language": cap.response_language,
        "script_language": cap.script_language,
        "status": "success" if cap.execution_status in {"success", "partial"} else cap.execution_status,
        "error": cap.error_message,
        "tools_used": tools_used,
        "chosen_question_id": cap.gdb_ids[0] if cap.gdb_ids else None,
        "gdb_tool_message": gdb_msg,
        "golden_retrieval_audit": audit,
        "executed_at": cap.execution_timestamp,
        "plan": (
            meta.get("plan")
            if meta.get("plan") is not None
            else ({"knowledge_base": True} if "gdb" in tools_used else None)
        ),
    }
    for key in (
        "exact_match",
        "similar_pair1",
        "is_exact",
        "is_similar",
        "gdb_evidence_status",
        "translate_path",
        "needs_relevance_disclaimer",
    ):
        if key in meta:
            record[key] = meta[key]
    return record


def _evaluate_captured_case(
    tc: NormalizedTestCase,
    cap: CapturedTestResult,
    *,
    baseline_cap: Optional[CapturedTestResult] = None,
    permitted_terms: Iterable[str] = (),
    enable_semantic: bool = False,
    deepeval_config: Optional[DeepEvalConfig] = None,
    deepeval_components: Optional[dict[str, Any]] = None,
    glossary_entries: Optional[list[dict[str, Any]]] = None,
    replay_fixtures: Optional[dict[Any, Any]] = None,
    confirm_live: bool = False,
) -> dict[str, Any]:
    """Run Phase 3B deterministic and optional Phase 3C semantic evaluation on a captured result."""
    case_dict = _to_validator_case_dict(tc)
    rec_dict = _to_validator_record_dict(cap)
    base_dict = _to_validator_record_dict(baseline_cap) if baseline_cap is not None else None

    if cap.execution_status in {"skipped", "blocked", "failed"}:
        return {
            "case_id": cap.test_case_id,
            "scenario_id": cap.scenario_id,
            "domain": cap.domain,
            "language": cap.language,
            "query_text": cap.translated_query,
            "execution_status": cap.execution_status,
            "overall_status": cap.execution_status,
            "deterministic": None,
            "semantic": None,
            "evaluation_error": None,
        }

    eval_error: Optional[str] = None
    try:
        deterministic = evaluate_case_deterministic(
            case_dict,
            rec_dict,
            baseline_record=base_dict,
            permitted_terms=permitted_terms,
        )
    except Exception as exc:
        deterministic = {
            "case_id": cap.test_case_id,
            "overall_status": "error",
            "criteria": {},
        }
        eval_error = scrub_secrets(f"Deterministic evaluation error ({type(exc).__name__}): {exc}")

    semantic: Optional[dict[str, Any]] = None
    if enable_semantic:
        try:
            semantic = evaluate_case_semantic(
                case_dict,
                rec_dict,
                config=deepeval_config or DeepEvalConfig(),
                components=deepeval_components,
                glossary_entries=glossary_entries,
            )
        except Exception as exc:
            semantic = {"case_id": cap.test_case_id, "overall_status": "error", "metrics": {}}
            sem_err = scrub_secrets(f"Semantic evaluation error ({type(exc).__name__}): {exc}")
            eval_error = f"{eval_error}; {sem_err}" if eval_error else sem_err

    det_st = str(deterministic.get("overall_status") or "error")
    sem_st = str((semantic or {}).get("overall_status") or "skipped")
    if eval_error or det_st == "error" or sem_st == "error":
        overall = "error"
    elif det_st == "failed" or sem_st == "failed":
        overall = "failed"
    elif det_st in {"missing_evidence", "needs_review"} or sem_st in {"missing_evidence", "needs_review"}:
        overall = "needs_review"
    elif enable_semantic and sem_st == "skipped":
        overall = "needs_review"
    else:
        overall = "passed"

    consolidated = None
    try:
        consolidated_mode = "semantic_live" if (enable_semantic and confirm_live) else (
            "semantic_replay" if enable_semantic else "deterministic_only"
        )
        consolidated = evaluate_response(
            tc,
            cap,
            scenario_expectations=None,
            mode=consolidated_mode,
            confirm_live=confirm_live,
            replay_fixtures=replay_fixtures,
            deepeval_config=deepeval_config,
            deepeval_components=deepeval_components,
            glossary_entries=glossary_entries,
        )
    except Exception as exc:
        consolidated_error = scrub_secrets(
            f"Phase 6 evaluation orchestrator error ({type(exc).__name__}): {exc}"
        )
        eval_error = f"{eval_error}; {consolidated_error}" if eval_error else consolidated_error

    return {
        "case_id": cap.test_case_id,
        "scenario_id": cap.scenario_id,
        "domain": cap.domain,
        "language": cap.language,
        "query_text": cap.translated_query,
        "execution_status": cap.execution_status,
        "overall_status": overall,
        "deterministic": deterministic,
        "semantic": semantic,
        "evaluation_error": eval_error,
        "response_evaluation": consolidated.model_dump(mode="json") if consolidated is not None else None,
        "evaluation_mode": (
            "semantic_live" if (enable_semantic and confirm_live)
            else "semantic_replay" if enable_semantic
            else "deterministic_only"
        ),
    }


async def run_multilingual_suite_async(
    *,
    mode: ExecutionMode = "replay",
    confirm_live: bool = False,
    languages: Optional[Iterable[str]] = None,
    domains: Optional[Iterable[str]] = None,
    scenario_ids: Optional[Iterable[str]] = None,
    case_ids: Optional[Iterable[str]] = None,
    max_cases: Optional[int] = None,
    mock_responses: Optional[dict[Any, Any]] = None,
    scenarios_path: Path = DEFAULT_SCENARIOS_PATH,
    translations_path: Path = DEFAULT_TRANSLATIONS_PATH,
    expectations_path: Path = DEFAULT_EXPECTATIONS_PATH,
    results_dir: Path = DEFAULT_RESULTS_DIR,
    run_id: Optional[str] = None,
    runner_config: Optional[RunnerConfig] = None,
    transport: Optional[httpx.AsyncBaseTransport] = None,
    enable_semantic: bool = False,
    deepeval_config: Optional[DeepEvalConfig] = None,
    deepeval_components: Optional[dict[str, Any]] = None,
    glossary_entries: Optional[list[dict[str, Any]]] = None,
    replay_fixtures: Optional[dict[Any, Any]] = None,
    max_retries: int = 0,
    backoff_seconds: float = 0.0,
    on_progress: Optional[Callable[[int, int, str], None]] = None,
) -> dict[str, Any]:
    """Execute the complete Phase 5 multilingual test suite end-to-end."""
    if mode == "live":
        live_cfg = runner_config or RunnerConfig(
            mode="live",
            confirm_live=confirm_live,
            reviewer_write_mode="disabled",
            max_retries=max_retries,
        )
        assert_live_execution_allowed(live_cfg)
        adapter: ExecutionAdapter = LiveExecutionAdapter(
            live_cfg,
            transport=transport,
        )
        # LiveExecutionAdapter already performs bounded retries using live_cfg.max_retries.
        capture_max_retries = 0
    else:
        adapter = ReplayExecutionAdapter(mock_responses=mock_responses or {})
        capture_max_retries = max_retries

    bundle: InputBundle = load_unified_test_cases(
        scenarios_path=scenarios_path,
        translations_path=translations_path,
        expectations_path=expectations_path,
        strict=True,
    )
    selected = select_test_cases(
        bundle.test_cases,
        languages=languages,
        domains=domains,
        scenario_ids=scenario_ids,
        case_ids=case_ids,
        max_cases=max_cases,
    )

    start_time = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    start_mono = time.monotonic()

    results: list[CapturedTestResult] = []
    errors: list[ExecutionErrorRecord] = []
    seen_ids: set[str] = set()
    duplicates: list[str] = []

    total_selected = len(selected)
    for idx, tc in enumerate(selected, start=1):
        if tc.case_id in seen_ids:
            duplicates.append(tc.case_id)
            continue
        seen_ids.add(tc.case_id)
        if on_progress is not None:
            on_progress(idx, total_selected, tc.case_id)

        cap, err_rec = await execute_and_capture_case(
            tc,
            adapter,
            max_retries=capture_max_retries,
            backoff_seconds=backoff_seconds,
        )
        results.append(cap)
        if err_rec is not None:
            errors.append(err_rec)

    end_time = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    total_duration = round(time.monotonic() - start_mono, 4)

    batch = CaptureBatchResult(
        results=results,
        errors=errors,
        duplicate_case_ids=duplicates,
        start_time=start_time,
        end_time=end_time,
        total_input_cases=total_selected,
        total_duration=total_duration,
    )

    # Evaluate captured responses deterministically (+ optional DeepEval)
    english_baselines: dict[str, CapturedTestResult] = {}
    duplicate_baselines: list[str] = []
    for r in results:
        if r.language == "English" and r.execution_status in {"success", "partial"}:
            if r.scenario_id in english_baselines:
                duplicate_baselines.append(r.scenario_id)
            else:
                english_baselines[r.scenario_id] = r
    tc_by_id = {tc.case_id: tc for tc in selected}
    permitted_terms = load_permitted_glossary_terms()

    eval_records: list[dict[str, Any]] = []
    consolidated_evaluations: list[Any] = []
    for cap in results:
        tc = tc_by_id[cap.test_case_id]
        baseline = None if tc.language == "English" else english_baselines.get(tc.scenario_id)
        record = _evaluate_captured_case(
            tc,
            cap,
            baseline_cap=baseline,
            permitted_terms=permitted_terms,
            enable_semantic=enable_semantic,
            deepeval_config=deepeval_config,
            deepeval_components=deepeval_components,
            glossary_entries=glossary_entries,
            confirm_live=confirm_live,
            replay_fixtures=replay_fixtures,
        )
        eval_records.append(record)
        response_evaluation = record.get("response_evaluation")
        if isinstance(response_evaluation, dict):
            consolidated_evaluations.append(
                ResponseEvaluation.model_validate(response_evaluation)
            )

    storage = ResultStorage(results_dir=results_dir)
    stored = storage.save_run(
        batch,
        execution_mode=mode,
        run_id=run_id,
        evaluations=consolidated_evaluations,
    )
    run_dir = Path(stored.run_dir)

    matrix_report = build_language_quality_matrix(
        eval_records,
        planned_cases=[tc.model_dump(mode="json") for tc in selected],
        run_id=stored.run_id,
        mode=mode,
        semantic_enabled=enable_semantic,
    )

    eval_path = run_dir / "evaluation_results.json"
    matrix_path = run_dir / "language_quality_matrix.json"
    _atomic_write_json(eval_path, eval_records)
    _atomic_write_json(matrix_path, matrix_report)

    # Enrich run_summary.json with Task 5E metrics while preserving Task 5D RunSummary fields
    base_summary = storage.load_summary(stored.run_id)
    by_language: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    by_domain: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    by_component: Counter[str] = Counter()

    for cap in results:
        by_language[cap.language][cap.execution_status] += 1
        by_domain[cap.domain][cap.execution_status] += 1
        if cap.component_used:
            by_component[cap.component_used] += 1

    pending_count = sum(1 for tc in selected if tc.translation_state == "pending")
    missing_trans_count = sum(1 for tc in selected if tc.translation_state == "missing")
    pending_ver_count = sum(
        1 for tc in selected if tc.expected_gdb_status.value == "pending_verification"
    )
    eval_count = sum(1 for e in eval_records if e.get("deterministic") is not None)
    eval_passed = sum(1 for e in eval_records if e.get("overall_status") == "passed")
    eval_failed = sum(1 for e in eval_records if e.get("overall_status") == "failed")
    eval_skipped = sum(1 for e in eval_records if e.get("overall_status") in {"skipped", "blocked"})
    eval_needs_review = sum(1 for e in eval_records if e.get("overall_status") == "needs_review")
    eval_error = sum(1 for e in eval_records if e.get("overall_status") == "error")
    exec_ok = base_summary.successful_count + base_summary.partial_count
    exec_success_rate = compute_pass_rate(exec_ok, base_summary.failed_count)
    eval_coverage = (
        round((eval_count / total_selected) * 100.0, 2) if total_selected > 0 else None
    )

    extended_summary = {
        **base_summary.model_dump(mode="json"),
        "dataset_version": getattr(bundle.summary, "dataset_version", None),
        "total_source_scenarios": bundle.summary.unique_scenarios,
        "total_expected_test_cases": bundle.summary.valid_scenario_language_pairs,
        "pending_count": pending_count,
        "evaluation_count": eval_count,
        "evaluation_attempted": eval_count,
        "evaluation_passed": eval_passed,
        "evaluation_failed": eval_failed,
        "evaluation_skipped": eval_skipped,
        "evaluation_needs_review": eval_needs_review,
        "evaluation_error": eval_error,
        "duplicate_baselines": duplicate_baselines,
        "execution_duration": total_duration,
        "by_language": {k: dict(v) for k, v in by_language.items()},
        "by_domain": {k: dict(v) for k, v in by_domain.items()},
        "by_component": dict(by_component),
        "execution_success_rate": exec_success_rate,
        "evaluation_coverage": eval_coverage,
        "missing_translation_count": missing_trans_count,
        "pending_verification_count": pending_ver_count,
    }
    _atomic_write_json(Path(stored.run_summary_path), extended_summary)

    return {
        "run_id": stored.run_id,
        "run_dir": str(run_dir),
        "summary": extended_summary,
        "results": [r.model_dump(mode="json") for r in results],
        "errors": [e.model_dump(mode="json") for e in errors],
        "evaluation_results": eval_records,
        "language_quality_matrix": matrix_report,
        "paths": {
            "test_results": stored.test_results_path,
            "execution_errors": stored.execution_errors_path,
            "run_summary": stored.run_summary_path,
            "evaluation_results": str(eval_path),
            "language_quality_matrix": str(matrix_path),
        },
    }


def run_multilingual_suite(**kwargs: Any) -> dict[str, Any]:
    """Synchronous wrapper around ``run_multilingual_suite_async``."""
    return asyncio.run(run_multilingual_suite_async(**kwargs))


def list_stored_runs(results_dir: Path = DEFAULT_RESULTS_DIR) -> list[dict[str, Any]]:
    """Return summaries for all stored runs under ``results_dir``, including corrupted/incomplete ones."""
    base = Path(results_dir)
    if not base.exists():
        return []
    runs: list[dict[str, Any]] = []
    for entry in sorted(base.iterdir()):
        if not entry.is_dir():
            continue
        summary_file = entry / "run_summary.json"
        if not summary_file.exists():
            runs.append(
                {
                    "run_id": entry.name,
                    "status": "corrupted_or_incomplete",
                    "error": f"Missing run_summary.json in {entry}",
                }
            )
            continue
        try:
            data = _read_json(summary_file)
            if isinstance(data, dict):
                RunSummary.model_validate(data)
                runs.append(data)
            else:
                runs.append(
                    {
                        "run_id": entry.name,
                        "status": "corrupted_or_incomplete",
                        "error": f"Expected JSON object in {summary_file}",
                    }
                )
        except Exception as exc:
            runs.append(
                {
                    "run_id": entry.name,
                    "status": "corrupted_or_incomplete",
                    "error": str(exc),
                }
            )
    return runs


def inspect_stored_run(run_id: str, results_dir: Path = DEFAULT_RESULTS_DIR) -> dict[str, Any]:
    """Load summary, results, errors, evaluation results, and matrix for ``run_id``."""
    storage = ResultStorage(results_dir=results_dir)
    loaded = storage.load_run(run_id)
    run_dir = Path(results_dir) / run_id
    summary_raw = _read_json(run_dir / "run_summary.json")
    eval_path = run_dir / "evaluation_results.json"
    matrix_path = run_dir / "language_quality_matrix.json"
    return {
        "summary": summary_raw,
        "results": [r.model_dump(mode="json") for r in loaded.results],
        "errors": [e.model_dump(mode="json") for e in loaded.errors],
        "evaluation_results": _read_json(eval_path) if eval_path.exists() else [],
        "language_quality_matrix": _read_json(matrix_path) if matrix_path.exists() else {},
    }
