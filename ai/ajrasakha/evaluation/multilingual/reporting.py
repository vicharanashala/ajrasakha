"""Reporting, pass-rate, Language Quality Matrix, criterion, error, and coverage builders (Phase 3E)."""

from __future__ import annotations

import csv
import io
import json
import re
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Optional

from ajrasakha.evaluation.multilingual.schemas import DOMAINS, TARGET_LANGUAGES

DATASET_VERSION = "multilingual-v1.0 (30 scenarios x 6 languages = 180 cases)"

_SECRET_PATTERNS = (
    re.compile(r"(sk-[A-Za-z0-9_-]{8,})"),
    re.compile(r"(x-api-key\s*[:=]\s*)\S+", re.IGNORECASE),
    re.compile(r"(Bearer\s+)[A-Za-z0-9._-]+", re.IGNORECASE),
    re.compile(r"(api[_-]?key\s*[:=]\s*)\S+", re.IGNORECASE),
)


def scrub_secrets(text: Any) -> str:
    """Redact API keys/tokens from diagnostic strings before writing reports."""
    raw = str(text or "")
    for pat in _SECRET_PATTERNS:
        raw = pat.sub(r"[REDACTED]", raw)
    return raw


def compute_pass_rate(passed: int, failed: int) -> Optional[float]:
    """Return ``passed / (passed + failed) * 100`` or ``None`` when no eligible cases exist."""
    eligible = passed + failed
    if eligible <= 0:
        return None
    return round((passed / eligible) * 100.0, 2)


def _rate_block(passed: int, failed: int) -> dict[str, Any]:
    eligible = passed + failed
    rate = compute_pass_rate(passed, failed)
    return {
        "passed": passed,
        "failed": failed,
        "eligible_cases": eligible,
        "pass_rate": rate,
        "pass_rate_display": f"{rate:.2f}%" if rate is not None else "N/A",
    }


def compute_evaluation_outcome(
    *,
    execution_record: Optional[dict[str, Any]],
    deterministic: dict[str, Any],
    semantic: dict[str, Any],
    overall_status: str,
    enable_semantic: bool,
) -> str:
    """Classify case into explicit Phase 3E outcome labels."""
    if overall_status == "error":
        return "error"
    if overall_status == "blocked":
        return "blocked"
    if overall_status == "failed":
        return "failed"
    if overall_status == "skipped":
        return "skipped"

    det_status = str(deterministic.get("overall_status") or "")
    sem_status = str(semantic.get("overall_status") or "")

    if not enable_semantic:
        if det_status == "passed":
            return "deterministic_only_pass"
        if det_status in {"missing_evidence", "needs_review"}:
            return "needs_review"
        return det_status or "partial_evaluation"

    # Semantic enabled
    if det_status == "passed" and sem_status == "passed":
        return "complete_pass"
    if sem_status == "skipped":
        return "partial_evaluation"
    if det_status in {"missing_evidence", "needs_review"} or sem_status in {
        "missing_evidence",
        "needs_review",
    }:
        return "needs_review"
    return "partial_evaluation"


def build_language_quality_matrix(
    records: list[dict[str, Any]],
    *,
    planned_cases: Optional[Iterable[dict[str, Any]]] = None,
    run_id: str,
    mode: str,
    semantic_enabled: bool,
    dataset_version: str = DATASET_VERSION,
) -> dict[str, Any]:
    """Build 6-language x 5-domain Language Quality Matrix with pass rates and coverage."""
    planned_list = list(planned_cases) if planned_cases is not None else []
    planned_counts: dict[tuple[str, str], int] = defaultdict(int)
    available_counts: dict[tuple[str, str], int] = defaultdict(int)

    for c in planned_list:
        lang = str(c.get("language") or "Unknown")
        dom = str(c.get("domain") or "Unknown")
        planned_counts[(lang, dom)] += 1
        if isinstance(c.get("query_text"), str) and c["query_text"].strip():
            available_counts[(lang, dom)] += 1

    rec_by_cell: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    extra_langs: list[str] = []
    extra_doms: list[str] = []
    for r in records:
        lang = str(r.get("language") or "Unknown")
        dom = str(r.get("domain") or "Unknown")
        rec_by_cell[(lang, dom)].append(r)
        if lang not in TARGET_LANGUAGES and lang not in extra_langs:
            extra_langs.append(lang)
        if dom not in DOMAINS and dom not in extra_doms:
            extra_doms.append(dom)

    languages = list(TARGET_LANGUAGES) + extra_langs
    domains = list(DOMAINS) + extra_doms

    matrix: dict[str, dict[str, dict[str, Any]]] = {}
    for lang in languages:
        matrix[lang] = {}
        for dom in domains:
            cell_recs = rec_by_cell.get((lang, dom), [])
            planned = planned_counts.get((lang, dom), len(cell_recs))
            available = available_counts.get(
                (lang, dom),
                sum(
                    1
                    for r in cell_recs
                    if isinstance(r.get("query_text"), str) and r["query_text"].strip()
                ),
            )
            executed = sum(
                1
                for r in cell_recs
                if r.get("execution_status") not in {None, "missing", "skipped_untranslated"}
            )
            passed = sum(1 for r in cell_recs if r.get("overall_status") == "passed")
            failed = sum(1 for r in cell_recs if r.get("overall_status") == "failed")
            needs_review = sum(
                1
                for r in cell_recs
                if r.get("overall_status") in {"needs_review", "missing_evidence"}
            )
            skipped = sum(1 for r in cell_recs if r.get("overall_status") == "skipped")
            errors = sum(1 for r in cell_recs if r.get("overall_status") == "error")
            blocked = sum(1 for r in cell_recs if r.get("overall_status") == "blocked")
            eligible = passed + failed
            rate = compute_pass_rate(passed, failed)
            denom = planned if planned > 0 else len(cell_recs)
            coverage = round((executed / denom) * 100.0, 2) if denom > 0 else None

            matrix[lang][dom] = {
                "planned_cases": planned,
                "available_cases": available,
                "executed_cases": executed,
                "passed": passed,
                "failed": failed,
                "needs_review": needs_review,
                "skipped": skipped,
                "errors": errors,
                "blocked": blocked,
                "eligible_cases": eligible,
                "pass_rate": rate,
                "pass_rate_display": f"{rate:.2f}%" if rate is not None else "N/A",
                "evaluation_coverage": coverage,
                "evaluation_coverage_display": f"{coverage:.2f}%" if coverage is not None else "N/A",
            }

    return {
        "run_id": run_id,
        "dataset_version": dataset_version,
        "execution_mode": mode,
        "evaluation_scope": "deterministic_and_semantic" if semantic_enabled else "deterministic_only",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "languages": languages,
        "domains": domains,
        "matrix": matrix,
    }


def render_language_quality_matrix_csv(matrix_report: dict[str, Any]) -> str:
    """Render Language Quality Matrix cells as CSV."""
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "language",
            "domain",
            "planned_cases",
            "available_cases",
            "executed_cases",
            "passed",
            "failed",
            "needs_review",
            "skipped",
            "errors",
            "blocked",
            "eligible_cases",
            "pass_rate",
            "evaluation_coverage",
        ]
    )
    matrix = matrix_report.get("matrix") or {}
    for lang in matrix_report.get("languages") or []:
        for dom in matrix_report.get("domains") or []:
            cell = (matrix.get(lang) or {}).get(dom) or {}
            writer.writerow(
                [
                    lang,
                    dom,
                    cell.get("planned_cases", 0),
                    cell.get("available_cases", 0),
                    cell.get("executed_cases", 0),
                    cell.get("passed", 0),
                    cell.get("failed", 0),
                    cell.get("needs_review", 0),
                    cell.get("skipped", 0),
                    cell.get("errors", 0),
                    cell.get("blocked", 0),
                    cell.get("eligible_cases", 0),
                    cell.get("pass_rate_display", "N/A"),
                    cell.get("evaluation_coverage_display", "N/A"),
                ]
            )
    return buf.getvalue()


CRITERION_SPECS: tuple[tuple[str, str, str], ...] = (
    ("gdb_retrieval_accuracy", "deterministic", "gdb_retrieval"),
    ("cross_lingual_gdb_parity", "deterministic", "gdb_retrieval"),
    ("response_language", "deterministic", "response_language"),
    ("two_hour_disclaimer", "deterministic", "two_hour_disclaimer"),
    ("mid_answer_language_switching", "deterministic", "mid_answer_language_switching"),
    ("agricultural_terminology", "semantic", "agricultural_terminology"),
    ("faithfulness", "semantic", "faithfulness"),
    ("answer_relevancy", "semantic", "answer_relevancy"),
    ("cross_lingual_naturalness", "semantic", "cross_lingual_naturalness"),
)


def build_criterion_report(
    records: list[dict[str, Any]],
    *,
    run_id: str,
    mode: str,
    semantic_enabled: bool,
    dataset_version: str = DATASET_VERSION,
) -> dict[str, Any]:
    """Aggregate all 9 evaluation criteria with applicability-aware pass rates & coverage."""
    criteria_out: dict[str, dict[str, Any]] = {}
    total = len(records)

    for report_key, source_kind, source_key in CRITERION_SPECS:
        counts = defaultdict(int)
        for rec in records:
            if source_kind == "deterministic":
                crit = ((rec.get("deterministic") or {}).get("criteria") or {}).get(source_key) or {}
            else:
                crit = ((rec.get("semantic") or {}).get("metrics") or {}).get(source_key) or {}

            st = str(crit.get("status") or "skipped")
            if report_key == "cross_lingual_gdb_parity":
                lang = str(rec.get("language") or "")
                expected_str = str(crit.get("expected") or "")
                if lang == "English" or (st == "na"):
                    st = "na"
                elif not expected_str.startswith("baseline:") and st == "missing_evidence":
                    st = "missing_evidence"

            counts[st] += 1

        passed = counts["passed"]
        failed = counts["failed"]
        needs_review = counts["needs_review"]
        skipped = counts["skipped"]
        missing_evidence = counts["missing_evidence"]
        errors = counts["error"]
        na = counts["na"]
        eligible = passed + failed
        rate = compute_pass_rate(passed, failed)
        applicable = max(0, total - na)
        coverage = round((eligible / applicable) * 100.0, 2) if applicable > 0 else None

        criteria_out[report_key] = {
            "passed": passed,
            "failed": failed,
            "needs_review": needs_review,
            "skipped": skipped,
            "missing_evidence": missing_evidence,
            "errors": errors,
            "na": na,
            "eligible_cases": eligible,
            "pass_rate": rate,
            "pass_rate_display": f"{rate:.2f}%" if rate is not None else "N/A",
            "coverage": coverage,
            "coverage_display": f"{coverage:.2f}%" if coverage is not None else "N/A",
        }

    return {
        "run_id": run_id,
        "dataset_version": dataset_version,
        "execution_mode": mode,
        "evaluation_scope": "deterministic_and_semantic" if semantic_enabled else "deterministic_only",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "total_cases": total,
        "criteria": criteria_out,
    }


def _classify_error_category(rec: dict[str, Any], exec_rec: Optional[dict[str, Any]]) -> str:
    if exec_rec and exec_rec.get("error_category"):
        return str(exec_rec["error_category"])
    exec_status = str(rec.get("execution_status") or "")
    if exec_status == "skipped_untranslated":
        return "missing_translation"
    if rec.get("overall_status") == "error":
        sem_metrics = ((rec.get("semantic") or {}).get("metrics") or {}).values()
        for m in sem_metrics:
            if isinstance(m, dict) and m.get("status") == "error":
                stage = (m.get("relevant_evidence") or {}).get("error_stage")
                return "DeepEval_initialization_error" if stage == "initialization" else "DeepEval_execution_error"
        det_criteria = ((rec.get("deterministic") or {}).get("criteria") or {}).values()
        for c in det_criteria:
            if isinstance(c, dict) and c.get("status") == "error":
                return "validation_error"
        return "execution_error"
    if rec.get("overall_status") in {"missing_evidence", "needs_review"}:
        gdb = rec.get("gdb_retrieval") or {}
        if isinstance(gdb, dict) and gdb.get("status") == "missing_evidence":
            return "missing_ground_truth"
    return "validation_error"


def build_error_report(
    records: list[dict[str, Any]],
    *,
    execution_records_by_id: Optional[dict[str, dict[str, Any]]] = None,
    run_id: str,
    mode: str,
    semantic_enabled: bool,
    dataset_version: str = DATASET_VERSION,
) -> dict[str, Any]:
    """Build detailed, secret-scrubbed error and retry-diagnostic report."""
    exec_map = execution_records_by_id or {}
    entries: list[dict[str, Any]] = []
    category_counts: dict[str, int] = defaultdict(int)

    for rec in records:
        cid = str(rec.get("case_id") or "")
        exec_rec = exec_map.get(cid)
        overall = str(rec.get("overall_status") or "")
        has_retry_history = bool(exec_rec and exec_rec.get("initial_error"))
        if overall not in {"error", "failed", "blocked"} and not has_retry_history:
            continue

        failed_criteria: list[str] = []
        failed_stage = "execution"
        diagnostic_parts: list[str] = []
        exception_type = exec_rec.get("exception_type") if exec_rec else None

        for cname, cval in ((rec.get("deterministic") or {}).get("criteria") or {}).items():
            if isinstance(cval, dict) and cval.get("status") in {"failed", "error"}:
                failed_criteria.append(cname)
                failed_stage = "deterministic_validation"
                diagnostic_parts.append(f"{cname}: {cval.get('reason')}")
        for mname, mval in ((rec.get("semantic") or {}).get("metrics") or {}).items():
            if isinstance(mval, dict) and mval.get("status") in {"failed", "error"}:
                failed_criteria.append(mname)
                failed_stage = "semantic_evaluation"
                ev = mval.get("relevant_evidence") or {}
                if not exception_type and ev.get("error_type"):
                    exception_type = ev.get("error_type")
                diagnostic_parts.append(f"{mname}: {mval.get('reason')}")

        category = _classify_error_category(rec, exec_rec)
        category_counts[category] += 1

        err_msg = (
            rec.get("execution_error")
            or (exec_rec.get("error") if exec_rec else None)
            or (exec_rec.get("initial_error") if exec_rec else None)
            or "; ".join(diagnostic_parts)
        )
        missing_ev = [
            cname
            for cname, cval in ((rec.get("deterministic") or {}).get("criteria") or {}).items()
            if isinstance(cval, dict) and cval.get("status") == "missing_evidence"
        ]

        entries.append(
            {
                "case_id": cid or None,
                "scenario_id": rec.get("scenario_id"),
                "domain": rec.get("domain"),
                "language": rec.get("language"),
                "component": (exec_rec or {}).get("tools_used") or None,
                "execution_mode": mode,
                "execution_status": rec.get("execution_status"),
                "failed_stage": failed_stage,
                "failed_criterion": failed_criteria or None,
                "error_category": category,
                "error_message": scrub_secrets(err_msg) if err_msg else None,
                "exception_type": exception_type,
                "retry_count": (exec_rec or {}).get("retry_count", 0),
                "retry_succeeded": bool((exec_rec or {}).get("retry_succeeded", False)),
                "resumed": bool((exec_rec or {}).get("resumed", False)),
                "missing_evidence": missing_ev,
                "diagnostic": scrub_secrets(" | ".join(diagnostic_parts)) if diagnostic_parts else None,
            }
        )

    return {
        "run_id": run_id,
        "dataset_version": dataset_version,
        "execution_mode": mode,
        "evaluation_scope": "deterministic_and_semantic" if semantic_enabled else "deterministic_only",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "total_error_entries": len(entries),
        "category_counts": dict(category_counts),
        "entries": entries,
    }


def build_coverage_report(
    *,
    all_dataset_cases: Iterable[dict[str, Any]],
    selected_cases: Iterable[dict[str, Any]],
    evaluated_records: list[dict[str, Any]],
    run_id: str,
    mode: str,
    semantic_enabled: bool,
    dataset_version: str = DATASET_VERSION,
) -> dict[str, Any]:
    """Summarize dataset translation coverage, GDB ground-truth readiness, and execution coverage."""
    all_list = list(all_dataset_cases)
    sel_list = list(selected_cases)

    non_en = [c for c in all_list if c.get("language") != "English"]
    drafts = [c for c in non_en if isinstance(c.get("query_text"), str) and c["query_text"].strip()]
    validated = [c for c in non_en if c.get("translation_status") == "validated"]

    gdb_cases = [c for c in all_list if c.get("expected_gdb")]
    pending_gdb_scenarios: dict[str, dict[str, Any]] = {}
    verified_gdb_scenarios: set[str] = set()
    for c in gdb_cases:
        sid = str(c.get("scenario_id") or "")
        qid = c.get("expected_gdb_question_id")
        if qid in (None, "", "pending"):
            pending_gdb_scenarios[sid] = {
                "scenario_id": sid,
                "domain": c.get("domain"),
                "expected_gdb_behaviour": c.get("expected_behaviour"),
                "missing_id": qid,
                "required_action": "Verify authoritative GDB question_id via read-only GDB lookup.",
            }
        else:
            verified_gdb_scenarios.add(sid)

    return {
        "run_id": run_id,
        "dataset_version": dataset_version,
        "execution_mode": mode,
        "evaluation_scope": "deterministic_and_semantic" if semantic_enabled else "deterministic_only",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "dataset_total_cases": len(all_list),
        "selected_cases": len(sel_list),
        "evaluated_cases": len(evaluated_records),
        "translations": {
            "english_source_cases": sum(1 for c in all_list if c.get("language") == "English"),
            "indic_total_slots": len(non_en),
            "indic_drafts_populated": len(drafts),
            "indic_validated": len(validated),
            "indic_pending_native_review": len(non_en) - len(validated),
        },
        "gdb_ground_truth": {
            "gdb_scenarios_verified": len(verified_gdb_scenarios),
            "gdb_scenarios_pending_verification": len(pending_gdb_scenarios),
            "pending_scenarios": list(pending_gdb_scenarios.values()),
        },
    }


def render_final_report_md(
    *,
    summary: dict[str, Any],
    matrix_report: dict[str, Any],
    criterion_report: dict[str, Any],
    error_report: dict[str, Any],
    coverage_report: dict[str, Any],
) -> str:
    """Render concise human-readable markdown summary for the run."""
    lines = [
        f"# AjraSakha Multilingual Evaluation Report — `{summary['run_id']}`",
        "",
        f"- **Dataset version:** {summary.get('dataset_version')}",
        f"- **Execution mode:** `{summary.get('mode')}`",
        f"- **Evaluation scope:** `{summary.get('evaluation_scope')}`",
        f"- **Generated at:** {summary.get('generated_at')}",
        "",
        "## Overall Summary & Pass Rates",
        "",
        f"- Total dataset cases: {summary.get('dataset_total_cases', summary.get('total_cases'))}",
        f"- Selected cases: {summary.get('selected_cases', summary.get('total_cases'))}",
        f"- Executed cases: {summary.get('executed_cases', 0)}",
        f"- Status counts: `{json.dumps(summary.get('status_counts', {}))}`",
        f"- Deterministic pass rate: **{summary['pass_rates']['deterministic']['pass_rate_display']}** "
        f"({summary['pass_rates']['deterministic']['passed']}/{summary['pass_rates']['deterministic']['eligible_cases']})",
        f"- Semantic pass rate: **{summary['pass_rates']['semantic']['pass_rate_display']}** "
        f"({summary['pass_rates']['semantic']['passed']}/{summary['pass_rates']['semantic']['eligible_cases']})",
        f"- Complete evaluation pass rate: **{summary['pass_rates']['complete_evaluation']['pass_rate_display']}**",
        f"- Overall eligible pass rate: **{summary['pass_rates']['overall_eligible']['pass_rate_display']}**",
        "",
        "## Criterion-Wise Results",
        "",
        "| Criterion | Passed | Failed | Needs Review | Skipped | Missing Evidence | Errors | N/A | Pass Rate | Coverage |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for cname, cdata in (criterion_report.get("criteria") or {}).items():
        lines.append(
            f"| {cname} | {cdata['passed']} | {cdata['failed']} | {cdata['needs_review']} | "
            f"{cdata['skipped']} | {cdata['missing_evidence']} | {cdata['errors']} | {cdata['na']} | "
            f"{cdata['pass_rate_display']} | {cdata['coverage_display']} |"
        )

    lines.extend(
        [
            "",
            "## Coverage & Readiness",
            "",
            f"- Indic drafts populated: {coverage_report['translations']['indic_drafts_populated']}/{coverage_report['translations']['indic_total_slots']}",
            f"- Indic native-reviewed & validated: {coverage_report['translations']['indic_validated']}/{coverage_report['translations']['indic_total_slots']}",
            f"- GDB scenarios pending ground-truth verification: {coverage_report['gdb_ground_truth']['gdb_scenarios_pending_verification']}",
            f"- Recorded error/diagnostic entries: {error_report['total_error_entries']}",
            "",
        ]
    )
    return "\n".join(lines)
