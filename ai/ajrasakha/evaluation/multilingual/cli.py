"""Task 5F: User-friendly Command-Line Interface for the Phase 5 Multilingual Test Runner."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Optional

from ajrasakha.evaluation.multilingual.input_loader import (
    DEFAULT_EXPECTATIONS_PATH,
    DEFAULT_SCENARIOS_PATH,
    DEFAULT_TRANSLATIONS_PATH,
    InputValidationError,
    load_unified_test_cases,
)
from ajrasakha.evaluation.multilingual.reporting import scrub_secrets
from ajrasakha.evaluation.multilingual.evaluation_orchestrator import EvaluationMode
from ajrasakha.evaluation.multilingual.result_storage import (
    DEFAULT_RESULTS_DIR,
    ResultStorage,
    ResultStorageError,
)
from ajrasakha.evaluation.multilingual.runner import (
    LiveExecutionBlockedError,
    RunnerConfig,
    assert_live_execution_allowed,
)
from ajrasakha.evaluation.multilingual.schemas import DOMAINS, TARGET_LANGUAGES


def _select_cases(test_cases, *, languages=None, domains=None, scenario_ids=None, case_ids=None):
    lang_set = {x.strip().casefold() for x in languages if x and x.strip()} if languages else None
    dom_set = {x.strip().casefold() for x in domains if x and x.strip()} if domains else None
    scen_set = {x.strip().casefold() for x in scenario_ids if x and x.strip()} if scenario_ids else None
    cid_set = {x.strip().casefold() for x in case_ids if x and x.strip()} if case_ids else None
    out = []
    for tc in test_cases:
        if lang_set and tc.language.strip().casefold() not in lang_set:
            continue
        if dom_set and tc.domain.strip().casefold() not in dom_set:
            continue
        if scen_set and tc.scenario_id.strip().casefold() not in scen_set:
            continue
        if cid_set and tc.case_id.strip().casefold() not in cid_set:
            continue
        out.append(tc)
    return out


def _validate_filter_values(
    values: Optional[list[str]],
    allowed: tuple[str, ...],
    kind: str,
) -> Optional[str]:
    if not values:
        return None
    allowed_map = {a.casefold(): a for a in allowed}
    invalid = [v for v in values if v and v.strip().casefold() not in allowed_map]
    if invalid:
        return f"Invalid {kind} filter(s): {invalid}. Allowed: {list(allowed)}"
    return None


def _load_mock_file(path: Optional[Path]) -> dict[Any, Any]:
    if path is None:
        return {}
    if not path.exists():
        raise FileNotFoundError(f"Mock responses file not found: {path}")
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError(f"Mock responses file {path} must contain a JSON object")
    return payload


def build_cli_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m ajrasakha.evaluation.multilingual.cli",
        description="AjraSakha Project 4 Multilingual Testing Suite CLI (Phase 5).",
        epilog=(
            "Examples:\n"
            "  python -m ajrasakha.evaluation.multilingual.cli validate\n"
            "  python -m ajrasakha.evaluation.multilingual.cli list --language Hindi --domain Pest\n"
            "  python -m ajrasakha.evaluation.multilingual.cli run --mode replay --max-cases 5\n"
            "  python -m ajrasakha.evaluation.multilingual.cli runs\n"
            "  python -m ajrasakha.evaluation.multilingual.cli inspect --run-id run_001 --show-failed\n"
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    sub = parser.add_subparsers(dest="command", required=True)

    # 1. run
    p_run = sub.add_parser("run", help="Execute multilingual test cases in replay or live mode.")
    p_run.add_argument("--mode", choices=("replay", "live"), default="replay", help="Execution mode (default: replay).")
    p_run.add_argument("--confirm-live", action="store_true", help="Explicit opt-in required for --mode live.")
    p_run.add_argument("--mock-file", type=Path, default=None, help="Optional JSON file mapping case_id to mock responses.")
    p_run.add_argument("--language", action="append", default=None, help="Filter by language (repeatable).")
    p_run.add_argument("--domain", action="append", default=None, help="Filter by domain (repeatable).")
    p_run.add_argument("--scenario-id", action="append", default=None, help="Filter by scenario_id (repeatable).")
    p_run.add_argument("--case-id", action="append", default=None, help="Filter by test case_id (repeatable).")
    p_run.add_argument("--max-cases", type=int, default=None, help="Maximum number of selected cases to run.")
    p_run.add_argument("--semantic", action="store_true", help="Enable optional DeepEval semantic metrics.")
    p_run.add_argument("--run-id", default=None, help="Explicit run identifier (auto-generated if omitted).")
    p_run.add_argument("--results-dir", type=Path, default=DEFAULT_RESULTS_DIR, help="Directory for stored run outputs.")
    p_run.add_argument("--max-retries", type=int, default=0, help="Max transient retries per case (default: 0).")
    p_run.add_argument("--scenarios", type=Path, default=DEFAULT_SCENARIOS_PATH, help="Path to scenarios JSON.")
    p_run.add_argument("--translations", type=Path, default=DEFAULT_TRANSLATIONS_PATH, help="Path to translations JSON.")
    p_run.add_argument("--expectations", type=Path, default=DEFAULT_EXPECTATIONS_PATH, help="Path to expectations JSON.")
    p_run.add_argument("--json", action="store_true", help="Print JSON output.")

    # 2. list
    p_list = sub.add_parser("list", help="List available scenarios, languages, and translation coverage.")
    p_list.add_argument("--language", action="append", default=None, help="Filter by language (repeatable).")
    p_list.add_argument("--domain", action="append", default=None, help="Filter by domain (repeatable).")
    p_list.add_argument("--scenario-id", action="append", default=None, help="Filter by scenario_id (repeatable).")
    p_list.add_argument("--case-id", action="append", default=None, help="Filter by test case_id (repeatable).")
    p_list.add_argument("--scenarios", type=Path, default=DEFAULT_SCENARIOS_PATH)
    p_list.add_argument("--translations", type=Path, default=DEFAULT_TRANSLATIONS_PATH)
    p_list.add_argument("--expectations", type=Path, default=DEFAULT_EXPECTATIONS_PATH)
    p_list.add_argument("--json", action="store_true", help="Print JSON output.")

    # 3. validate
    p_val = sub.add_parser("validate", help="Validate scenarios, translations, and expectations without running queries.")
    p_val.add_argument("--scenarios", type=Path, default=DEFAULT_SCENARIOS_PATH)
    p_val.add_argument("--translations", type=Path, default=DEFAULT_TRANSLATIONS_PATH)
    p_val.add_argument("--expectations", type=Path, default=DEFAULT_EXPECTATIONS_PATH)
    p_val.add_argument("--json", action="store_true", help="Print JSON output.")

    # 4. runs
    p_runs = sub.add_parser("runs", help="List previously stored execution runs.")
    p_runs.add_argument("--results-dir", type=Path, default=DEFAULT_RESULTS_DIR)
    p_runs.add_argument("--json", action="store_true", help="Print JSON output.")

    # 5. inspect
    p_insp = sub.add_parser("inspect", help="Inspect a stored run's summary, metrics, failed cases, or matrix.")
    p_insp.add_argument("--run-id", required=True, help="Stored run ID to inspect.")
    p_insp.add_argument("--results-dir", type=Path, default=DEFAULT_RESULTS_DIR)
    p_insp.add_argument("--show-failed", action="store_true", help="Include failed/error cases.")
    p_insp.add_argument("--show-matrix", action="store_true", help="Include Language Quality Matrix.")
    p_insp.add_argument("--show-eval", action="store_true", help="Include evaluation results.")
    p_insp.add_argument("--case-id", action="append", default=None, help="Filter inspected records by case_id (repeatable).")
    p_insp.add_argument("--json", action="store_true", help="Print JSON output.")

    # 6. export-evaluation
    p_export = sub.add_parser(
        "export-evaluation",
        help="Export Phase 6 consolidated evaluation results to JSON and CSV.",
        epilog=(
            "Exit codes: 0 = complete success, 2 = partial success (one or more "
            "records rejected), 1 = failure."
        ),
    )
    p_export.add_argument("--input", dest="input_path", type=Path, default=None, help="Evaluation JSON file.")
    p_export.add_argument("--run-id", default=None, help="Stored run ID to export.")
    p_export.add_argument("--results-dir", type=Path, default=DEFAULT_RESULTS_DIR)
    p_export.add_argument("--output-dir", type=Path, default=None)
    p_export.add_argument(
        "--mode",
        choices=tuple(dict.fromkeys(mode.value for mode in EvaluationMode)),
        default=EvaluationMode.DETERMINISTIC_ONLY.value,
        help="Evaluation mode label (not the runner's execution mode).",
    )
    p_export.add_argument("--no-individual", action="store_true", help="Do not write individual scenario files.")
    p_export.add_argument("--overwrite", action="store_true", help="Allow replacing an existing output run.")
    p_export.add_argument("--json", action="store_true", help="Print JSON output.")

    # 7. matrix-report (Phase 7E)
    p_matrix = sub.add_parser(
        "matrix-report",
        help="Generate Phase 7E Language Quality Matrix reports (JSON, CSV, Markdown) from Phase 6 outputs.",
    )
    p_matrix.add_argument("--run-id", default=None, help="Run ID to locate Phase 6 exports under results-dir/phase6_exports.")
    p_matrix.add_argument("--input", dest="input_path", type=Path, default=None, help="Path to Phase 6 run directory or evaluation file.")
    p_matrix.add_argument("--results-dir", type=Path, default=DEFAULT_RESULTS_DIR)
    p_matrix.add_argument("--output-dir", type=Path, default=None, help="Base directory for generated Phase 7E reports.")
    p_matrix.add_argument("--translations", type=Path, default=DEFAULT_TRANSLATIONS_PATH)
    p_matrix.add_argument("--expectations", type=Path, default=DEFAULT_EXPECTATIONS_PATH)
    p_matrix.add_argument(
        "--duplicate-policy",
        choices=("error", "deduplicate_identical"),
        default="error",
        help="Duplicate record handling policy (default: error).",
    )
    p_matrix.add_argument("--overwrite", action="store_true", help="Allow replacing an existing report directory.")
    p_matrix.add_argument("--json", action="store_true", help="Print JSON output.")

    return parser


def _cmd_validate(args: argparse.Namespace) -> int:
    bundle = load_unified_test_cases(
        scenarios_path=args.scenarios,
        translations_path=args.translations,
        expectations_path=args.expectations,
        strict=False,
    )
    summary = bundle.summary.model_dump(mode="json")
    if args.json:
        print(json.dumps(summary, indent=2, ensure_ascii=False))
    else:
        print(f"Validation valid={summary['is_valid']}")
        print(f"Scenarios: {summary['scenarios_loaded']} (unique={summary['unique_scenarios']})")
        print(
            f"Translations: {summary['translation_records_found']} "
            f"(verified={summary['verified_translations']}, pending={summary['pending_translations']}, "
            f"missing={summary['missing_translations']})"
        )
        print(
            f"Expectations: {summary['expectations_loaded']} "
            f"(missing_expectations={summary.get('missing_expectations', 0)})"
        )
        print(f"Language counts: {summary.get('language_counts', {})}")
        if summary["errors"]:
            print("Errors:")
            for err in summary["errors"]:
                print(f"  - {err}")
    is_complete = (
        bundle.summary.is_valid
        and bundle.summary.missing_translations == 0
        and bundle.summary.missing_expectations == 0
    )
    return 0 if is_complete else 1


def _cmd_list(args: argparse.Namespace) -> int:
    lang_err = _validate_filter_values(args.language, TARGET_LANGUAGES, "language")
    dom_err = _validate_filter_values(args.domain, DOMAINS, "domain")
    if lang_err or dom_err:
        print(f"ERROR: {lang_err or dom_err}", file=sys.stderr)
        return 1

    bundle = load_unified_test_cases(
        scenarios_path=args.scenarios,
        translations_path=args.translations,
        expectations_path=args.expectations,
        strict=False,
    )
    selected = _select_cases(
        bundle.test_cases,
        languages=args.language,
        domains=args.domain,
        scenario_ids=args.scenario_id,
        case_ids=args.case_id,
    )
    usable = sum(
        1
        for c in selected
        if c.translation_state in {"verified", "pending"} and bool(c.translated_query)
    )
    pending = sum(1 for c in selected if c.translation_state == "pending")
    missing = sum(1 for c in selected if c.translation_state == "missing")
    invalid_count = sum(
        1
        for err in bundle.summary.errors
        if "duplicate" in err or "invalid language" in err or "invalid script_language" in err
    )
    payload = {
        "total_source_scenarios": bundle.summary.unique_scenarios,
        "available_languages": list(TARGET_LANGUAGES),
        "available_domains": list(DOMAINS),
        "total_selected_cases": len(selected),
        "total_valid_test_cases": len(selected),
        "usable_translation_cases": usable,
        "verified_translations": sum(1 for c in selected if c.translation_state == "verified"),
        "pending_translations": pending,
        "pending_translation_cases": pending,
        "missing_translations": missing,
        "missing_translation_cases": missing,
        "invalid_cases": invalid_count,
        "case_ids": [c.case_id for c in selected],
    }
    if args.json:
        print(json.dumps(payload, indent=2, ensure_ascii=False))
    else:
        print(f"Source scenarios: {payload['total_source_scenarios']}")
        print(f"Languages: {', '.join(payload['available_languages'])}")
        print(f"Domains: {', '.join(payload['available_domains'])}")
        print(
            f"Selected cases: {payload['total_valid_test_cases']} "
            f"(verified={payload['verified_translations']}, pending={payload['pending_translations']}, "
            f"missing={payload['missing_translations']})"
        )
    return 0 if bundle.summary.is_valid else 1


def _cmd_runs(args: argparse.Namespace) -> int:
    from ajrasakha.evaluation.multilingual.multilingual_runner import list_stored_runs

    runs = list_stored_runs(results_dir=args.results_dir)
    if args.json:
        print(json.dumps(runs, indent=2, ensure_ascii=False))
    else:
        if not runs:
            print(f"No stored runs found in {args.results_dir}")
            return 0
        for r in runs:
            if r.get("status") == "corrupted_or_incomplete":
                print(f"{r.get('run_id')} | status=corrupted_or_incomplete | error={r.get('error')}")
            else:
                print(
                    f"{r.get('run_id')} | mode={r.get('execution_mode')} | start={r.get('start_time')} | "
                    f"attempted={r.get('total_attempted')} | ok={r.get('successful_count')} | "
                    f"partial={r.get('partial_count')} | failed={r.get('failed_count')} | skipped={r.get('skipped_count')}"
                )
    return 0


def _cmd_inspect(args: argparse.Namespace) -> int:
    from ajrasakha.evaluation.multilingual.multilingual_runner import inspect_stored_run

    try:
        data = inspect_stored_run(args.run_id, results_dir=args.results_dir)
    except ResultStorageError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    cid_set = {c.strip().casefold() for c in args.case_id if c and c.strip()} if args.case_id else None
    eval_records = data.get("evaluation_results") or []
    if cid_set:
        eval_records = [e for e in eval_records if str(e.get("case_id", "")).casefold() in cid_set]

    if args.json:
        out: dict[str, Any] = {"summary": data["summary"]}
        if args.show_failed:
            out["failed_cases"] = [
                r
                for r in data["results"]
                if r.get("execution_status") in {"failed", "blocked"}
                and (not cid_set or str(r.get("test_case_id", "")).casefold() in cid_set)
            ]
            out["errors"] = [
                e
                for e in data["errors"]
                if not cid_set or str(e.get("case_id", "")).casefold() in cid_set
            ]
        if args.show_matrix:
            out["language_quality_matrix"] = data["language_quality_matrix"]
        if args.show_eval:
            out["evaluation_results"] = eval_records
        print(json.dumps(out, indent=2, ensure_ascii=False))
        return 0

    s = data["summary"]
    print(f"Run ID: {s.get('run_id')} (mode={s.get('execution_mode')})")
    print(
        f"Attempted={s.get('total_attempted')} | Success={s.get('successful_count')} | "
        f"Partial={s.get('partial_count')} | Failed={s.get('failed_count')} | Skipped={s.get('skipped_count')}"
    )
    print(f"By language: {s.get('by_language')}")
    print(f"By domain: {s.get('by_domain')}")
    if args.show_failed:
        failed = [
            r
            for r in data["results"]
            if r.get("execution_status") in {"failed", "blocked"}
            and (not cid_set or str(r.get("test_case_id", "")).casefold() in cid_set)
        ]
        print(f"Failed cases ({len(failed)}):")
        for f in failed:
            print(f"  - {f.get('test_case_id')}: {f.get('error_message')}")
    if args.show_matrix:
        print(f"Matrix languages: {(data.get('language_quality_matrix') or {}).get('languages')}")
    if args.show_eval:
        print(f"Evaluation records ({len(eval_records)}):")
        for ev in eval_records:
            print(f"  - {ev.get('case_id')}: overall={ev.get('overall_status')}")
    return 0


def _cmd_export_evaluation(args: argparse.Namespace) -> int:
    from ajrasakha.evaluation.multilingual.evaluation_output import (
        EvaluationOutputError,
        EvaluationOutputWriter,
    )

    try:
        if args.input_path:
            input_path = Path(args.input_path)
        elif args.run_id:
            validated_run_id = ResultStorage(args.results_dir)._validate_run_id(
                args.run_id
            )
            input_path = (
                args.results_dir / validated_run_id / "evaluation_results.json"
            )
        else:
            raise ValueError("--input or --run-id is required")

        if not input_path.is_file():
            if input_path.exists():
                raise ValueError(f"Evaluation input is not a regular file: {input_path}")
            raise FileNotFoundError(f"Evaluation input file not found: {input_path}")
        payload = json.loads(input_path.read_text(encoding="utf-8"))

        dataset_metadata: dict[str, Any] = {}
        if isinstance(payload, list):
            evaluations = payload
        elif isinstance(payload, dict) and isinstance(payload.get("evaluations"), list):
            evaluations = payload["evaluations"]
            supplied_metadata = payload.get("metadata", {})
            if not isinstance(supplied_metadata, dict):
                raise ValueError("evaluation input metadata must be a JSON object")
            dataset_metadata.update(supplied_metadata)
        else:
            raise ValueError(
                "evaluation input must be a JSON array or an object containing "
                "an 'evaluations' array"
            )

        if args.run_id:
            validated_run_id = ResultStorage(args.results_dir)._validate_run_id(
                args.run_id
            )
            run_summary_path = (
                args.results_dir / validated_run_id / "run_summary.json"
            )
            if run_summary_path.exists():
                if not run_summary_path.is_file():
                    raise ValueError(
                        f"Run metadata is not a regular file: {run_summary_path}"
                    )
                run_metadata = json.loads(
                    run_summary_path.read_text(encoding="utf-8")
                )
                if not isinstance(run_metadata, dict):
                    raise ValueError(
                        f"Run metadata must contain a JSON object: {run_summary_path}"
                    )
                dataset_metadata = {**run_metadata, **dataset_metadata}

        output_base = args.output_dir or (args.results_dir / "phase6_exports")
        export_run_id = args.run_id or input_path.stem
        result = EvaluationOutputWriter(output_base).write(
            evaluations,
            run_id=export_run_id,
            evaluation_mode=args.mode,
            overwrite=args.overwrite,
            individual_scenarios=not args.no_individual,
            dataset_metadata=dataset_metadata,
        )
    except json.JSONDecodeError as exc:
        print(
            f"ERROR: Invalid JSON in evaluation input or run metadata: {scrub_secrets(exc)}",
            file=sys.stderr,
        )
        return 1
    except (
        OSError,
        ResultStorageError,
        EvaluationOutputError,
        ValueError,
    ) as exc:
        print(f"ERROR: {scrub_secrets(exc)}", file=sys.stderr)
        return 1

    exit_code = 2 if result["rejected_count"] else 0
    if args.json:
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        state = "Partial success" if exit_code == 2 else "Complete success"
        print(f"{state}: {result['valid_count']} valid evaluation(s), "
              f"{result['rejected_count']} rejected record(s)")
        print(f"Output directory: {result['output_dir']}")
        print("Generated files:")
        for path in result["generated_files"]:
            print(f"  - {path}")
        if result["rejected_records"]:
            for record in result["rejected_records"]:
                print(
                    f"Rejected record {record['record_index']}: {record['diagnostic']}",
                    file=sys.stderr,
                )
    return exit_code


def _cmd_matrix_report(args: argparse.Namespace) -> int:
    from ajrasakha.evaluation.multilingual.criterion_analysis import CriterionAnalysisError
    from ajrasakha.evaluation.multilingual.evaluation_output import _safe_filename
    from ajrasakha.evaluation.multilingual.failure_analysis import FailureAnalysisError
    from ajrasakha.evaluation.multilingual.matrix import MatrixAggregationError
    from ajrasakha.evaluation.multilingual.matrix_input import MatrixInputError
    from ajrasakha.evaluation.multilingual.matrix_report import (
        DEFAULT_REPORTS_DIR,
        MatrixReportError,
        generate_matrix_reports_from_run,
    )

    try:
        if args.input_path:
            input_path = Path(args.input_path)
        elif args.run_id:
            validated_run_id = ResultStorage(args.results_dir)._validate_run_id(args.run_id)
            candidate_export = args.results_dir / "phase6_exports" / f"run_{_safe_filename(validated_run_id)}"
            candidate_direct = args.results_dir / f"run_{_safe_filename(validated_run_id)}"
            input_path = candidate_export if candidate_export.exists() else candidate_direct
        else:
            raise ValueError("--input or --run-id is required")

        output_base = args.output_dir or DEFAULT_REPORTS_DIR
        result = generate_matrix_reports_from_run(
            input_path,
            output_dir=output_base,
            overwrite=bool(args.overwrite),
            translations_path=args.translations,
            expectations_path=args.expectations,
            duplicate_policy=args.duplicate_policy,
            expected_run_id=args.run_id,
        )
    except (
        OSError,
        ValueError,
        ResultStorageError,
        MatrixInputError,
        MatrixAggregationError,
        CriterionAnalysisError,
        FailureAnalysisError,
        MatrixReportError,
    ) as exc:
        print(f"ERROR: {scrub_secrets(exc)}", file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        meta = result["report_metadata"]
        overall = result["overall_summary"]
        print(f"Language Quality Matrix report generated: {result['output_dir']}")
        print(
            f"Run: {result['run_id']} | Status: {meta['report_generation_status']} | "
            f"Evaluated: {overall['evaluated_cases']}/{overall['expected_cases']} | "
            f"Pass Rate: {overall['pass_rate'] if overall['pass_rate'] is not None else 'N/A'}"
        )
        print("Generated files:")
        for name, path in result["generated_files"].items():
            print(f"  - {name}: {path}")
        if meta.get("warnings"):
            print("Warnings:")
            for w in meta["warnings"]:
                print(f"  - {w}")
    return 0


def _cmd_run(args: argparse.Namespace) -> int:
    lang_err = _validate_filter_values(args.language, TARGET_LANGUAGES, "language")
    dom_err = _validate_filter_values(args.domain, DOMAINS, "domain")
    if lang_err or dom_err:
        print(f"ERROR: {lang_err or dom_err}", file=sys.stderr)
        return 1

    if args.mode == "live":
        try:
            cfg = RunnerConfig(
                mode="live",
                confirm_live=bool(args.confirm_live),
                reviewer_write_mode="disabled",
                max_retries=max(0, args.max_retries),
            )
            assert_live_execution_allowed(cfg)
        except LiveExecutionBlockedError as exc:
            print(f"ERROR: {scrub_secrets(exc)}", file=sys.stderr)
            return 2

    try:
        mocks = _load_mock_file(args.mock_file) if args.mode == "replay" else {}
    except (OSError, ValueError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    if not args.json:
        mode_banner = "REPLAY (OFFLINE)" if args.mode == "replay" else "LIVE (OPT-IN)"
        print(f"=== AjraSakha Multilingual Test Runner — Mode: {mode_banner} ===")

    def _progress(idx: int, total: int, cid: str) -> None:
        if not args.json:
            print(f"[{idx}/{total}] Running {cid}...", file=sys.stderr)

    try:
        from ajrasakha.evaluation.multilingual.multilingual_runner import run_multilingual_suite

        out = run_multilingual_suite(
            mode=args.mode,
            confirm_live=bool(args.confirm_live),
            languages=args.language,
            domains=args.domain,
            scenario_ids=args.scenario_id,
            case_ids=args.case_id,
            max_cases=args.max_cases,
            mock_responses=mocks,
            scenarios_path=args.scenarios,
            translations_path=args.translations,
            expectations_path=args.expectations,
            results_dir=args.results_dir,
            run_id=args.run_id,
            enable_semantic=bool(args.semantic),
            max_retries=max(0, args.max_retries),
            on_progress=_progress,
        )
    except LiveExecutionBlockedError as exc:
        print(f"ERROR: {scrub_secrets(exc)}", file=sys.stderr)
        return 2
    except (InputValidationError, ResultStorageError, Exception) as exc:
        print(f"ERROR: {scrub_secrets(exc)}", file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps({"run_id": out["run_id"], "summary": out["summary"], "paths": out["paths"]}, indent=2, ensure_ascii=False))
    else:
        s = out["summary"]
        print(f"Run stored: {out['run_dir']}")
        print(
            f"Summary: attempted={s['total_attempted']}, success={s['successful_count']}, "
            f"partial={s['partial_count']}, failed={s['failed_count']}, skipped={s['skipped_count']}"
        )
    return 0


def main(argv: Optional[list[str]] = None) -> int:
    parser = build_cli_parser()
    args = parser.parse_args(argv)
    if args.command == "validate":
        return _cmd_validate(args)
    if args.command == "list":
        return _cmd_list(args)
    if args.command == "runs":
        return _cmd_runs(args)
    if args.command == "inspect":
        return _cmd_inspect(args)
    if args.command == "export-evaluation":
        return _cmd_export_evaluation(args)
    if args.command == "matrix-report":
        return _cmd_matrix_report(args)
    if args.command == "run":
        return _cmd_run(args)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
