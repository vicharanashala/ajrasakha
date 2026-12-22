"""Phase 7E: Language Quality Matrix Reporting Engine (JSON, CSV, Markdown, Evidence)."""

from __future__ import annotations

import csv
import io
import json
import os
import shutil
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Mapping

from ajrasakha.evaluation.multilingual.criterion_analysis import (
    CRITERION_NAMES,
    analyze_criteria,
)
from ajrasakha.evaluation.multilingual.evaluation_output import (
    _atomic_write_text,
    _safe_filename,
)
from ajrasakha.evaluation.multilingual.failure_analysis import analyze_failures
from ajrasakha.evaluation.multilingual.input_loader import (
    DEFAULT_EXPECTATIONS_PATH,
    DEFAULT_TRANSLATIONS_PATH,
)
from ajrasakha.evaluation.multilingual.matrix import build_matrix_from_run
from ajrasakha.evaluation.multilingual.matrix_schemas import (
    CriterionAnalysisResult,
    DuplicatePolicy,
    FailureAnalysisResult,
    LanguageQualityMatrixResult,
)
from ajrasakha.evaluation.multilingual.reporting import DATASET_VERSION

DEFAULT_REPORTS_DIR = Path(__file__).resolve().parent / "reports"
REPORT_VERSION = "1.0.0"


class MatrixReportError(ValueError):
    """Raised when Phase 7E report generation or validation fails."""


def _csv_val(value: Any) -> str:
    if value is None:
        return ""
    return str(value)


def _fmt_rate(rate: float | None) -> str:
    return f"{rate:.2f}%" if rate is not None else "N/A"


def _validate_upstream_consistency(
    matrix_result: LanguageQualityMatrixResult,
    criterion_analysis: CriterionAnalysisResult,
    failure_analysis: FailureAnalysisResult,
) -> None:
    run_ids = {
        matrix_result.run_metadata.run_id,
        criterion_analysis.run_id,
        failure_analysis.run_id,
    }
    if len(run_ids) != 1:
        raise MatrixReportError(
            f"Run ID mismatch across Phase 7B/7C/7D inputs: {sorted(run_ids)}"
        )
    if not matrix_result.data_integrity.passed:
        raise MatrixReportError(
            "Cannot generate report: Phase 7B data integrity checks failed: "
            + "; ".join(matrix_result.data_integrity.errors)
        )
    if not criterion_analysis.reconciliation_passed:
        raise MatrixReportError(
            "Cannot generate report: Phase 7C criterion reconciliation failed."
        )
    if not failure_analysis.reconciliation_passed:
        raise MatrixReportError(
            "Cannot generate report: Phase 7D failure reconciliation failed."
        )


_EXPLICIT_PENDING_TRANSLATION_STATES = frozenset(
    {
        "needs_review",
        "pending",
        "pending_translation",
        "pending_verification",
        "pending_native_review",
        "draft",
    }
)
_REJECTED_OR_INVALID_TRANSLATION_STATES = frozenset(
    {"rejected", "invalid", "needs_correction"}
)


def _collect_warnings_and_limitations(
    matrix_result: LanguageQualityMatrixResult,
    criterion_analysis: CriterionAnalysisResult,
    failure_analysis: FailureAnalysisResult,
) -> tuple[list[str], list[str], dict[str, int]]:
    warnings = list(
        dict.fromkeys(
            [
                *matrix_result.warnings,
                *criterion_analysis.warnings,
                *failure_analysis.warnings,
            ]
        )
    )
    all_t_statuses = [
        r.translation_validation_status for r in matrix_result.normalized_records
    ] + [
        m.details.get("translation_status") for m in matrix_result.missing_cases
    ]
    source_english = sum(1 for st in all_t_statuses if st == "source_english")
    validated_translations = sum(1 for st in all_t_statuses if st == "validated")
    pending_translations = sum(
        1 for st in all_t_statuses if st in _EXPLICIT_PENDING_TRANSLATION_STATES
    )
    rejected_translations = sum(
        1 for st in all_t_statuses if st in _REJECTED_OR_INVALID_TRANSLATION_STATES
    )

    all_gdb_statuses = [
        r.gdb_verification_status for r in matrix_result.normalized_records
    ] + [
        m.details.get("gdb_verification_status") for m in matrix_result.missing_cases
    ]
    pending_gdb = sum(1 for st in all_gdb_statuses if st == "pending_verification")

    status_counts = {
        "source_english_count": source_english,
        "validated_translation_count": validated_translations,
        "pending_translation_validation_count": pending_translations,
        "rejected_or_invalid_translation_count": rejected_translations,
        "pending_gdb_verification_count": pending_gdb,
    }

    limitations: list[str] = []
    if matrix_result.dataset_coverage.is_partial_run:
        limitations.append(
            f"Partial evaluation run: {matrix_result.overall_summary.received_records}/"
            f"{matrix_result.overall_summary.expected_cases} expected cases received, "
            f"{matrix_result.overall_summary.missing_cases} missing."
        )
    if pending_translations > 0:
        limitations.append(
            f"{pending_translations} case(s) have pending native-language translation review "
            "(not treated as evaluation failures)."
        )
    if rejected_translations > 0:
        limitations.append(
            f"{rejected_translations} case(s) have rejected or invalid translations "
            "(tracked separately from pending translations)."
        )
    if pending_gdb > 0:
        limitations.append(
            f"{pending_gdb} case(s) have pending GDB ground-truth verification "
            "(not treated as retrieval failures)."
        )
    if matrix_result.overall_summary.pending_cases > 0:
        limitations.append(
            f"{matrix_result.overall_summary.pending_cases} case(s) have PENDING evaluation status."
        )
    if matrix_result.overall_summary.error_cases > 0:
        limitations.append(
            f"{matrix_result.overall_summary.error_cases} case(s) encountered runtime/evaluation ERROR."
        )
    if any(w.small_sample_warning for w in criterion_analysis.weakest_criteria):
        limitations.append(
            f"One or more criteria have fewer than {criterion_analysis.min_sample_size} evaluated cases."
        )
    return warnings, limitations, status_counts


def build_report_metadata(
    matrix_result: LanguageQualityMatrixResult,
    criterion_analysis: CriterionAnalysisResult,
    failure_analysis: FailureAnalysisResult,
    *,
    report_version: str = REPORT_VERSION,
    generated_at: datetime | None = None,
) -> dict[str, Any]:
    """Build authoritative report metadata section for JSON and metadata artifacts."""
    _validate_upstream_consistency(matrix_result, criterion_analysis, failure_analysis)
    ts = (generated_at or datetime.now(timezone.utc)).isoformat()
    warnings, limitations, status_counts = _collect_warnings_and_limitations(
        matrix_result, criterion_analysis, failure_analysis
    )
    overall = matrix_result.overall_summary
    dataset_cov_status = (
        "empty"
        if overall.received_records == 0
        else "complete"
        if overall.missing_cases == 0
        else "partial"
    )
    eval_comp_status = (
        "not_started"
        if overall.evaluated_cases == 0
        else "complete"
        if (overall.pending_cases == 0 and overall.error_cases == 0 and overall.missing_cases == 0)
        else "partial"
    )
    trans_status = (
        "has_rejected_or_invalid"
        if status_counts["rejected_or_invalid_translation_count"] > 0
        else "pending_review"
        if status_counts["pending_translation_validation_count"] > 0
        else "verified"
    )
    gdb_status = (
        "pending_verification"
        if status_counts["pending_gdb_verification_count"] > 0
        else "verified_or_not_applicable"
    )
    return {
        "project": "AjraSakha",
        "project_identifier": "ajrasakha-project-4",
        "report_version": report_version,
        "run_id": matrix_result.run_metadata.run_id,
        "generated_at": ts,
        "dataset_version": matrix_result.run_metadata.dataset_version or DATASET_VERSION,
        "evaluation_mode": matrix_result.run_metadata.evaluation_mode,
        "source_format": matrix_result.run_metadata.source_format,
        "languages_evaluated": list(matrix_result.languages),
        "domains_evaluated": list(matrix_result.domains),
        "expected_cases": matrix_result.overall_summary.expected_cases,
        "received_records": matrix_result.overall_summary.received_records,
        "report_generation_status": (
            "partial" if matrix_result.dataset_coverage.is_partial_run else "complete"
        ),
        "completeness_breakdown": {
            "dataset_coverage_status": dataset_cov_status,
            "evaluation_completion_status": eval_comp_status,
            "translation_validation_status": trans_status,
            "gdb_verification_status": gdb_status,
            "report_generation_status": "generated",
        },
        "warnings": warnings,
        "limitations": limitations,
    }


def build_matrix_json_report(
    matrix_result: LanguageQualityMatrixResult,
    criterion_analysis: CriterionAnalysisResult,
    failure_analysis: FailureAnalysisResult,
    *,
    report_version: str = REPORT_VERSION,
    generated_at: datetime | None = None,
) -> dict[str, Any]:
    """Build the comprehensive Phase 7E ``language_quality_matrix.json`` payload."""
    metadata = build_report_metadata(
        matrix_result,
        criterion_analysis,
        failure_analysis,
        report_version=report_version,
        generated_at=generated_at,
    )
    warnings, _, status_counts = _collect_warnings_and_limitations(
        matrix_result, criterion_analysis, failure_analysis
    )

    return {
        "report_metadata": metadata,
        "overall_system_summary": matrix_result.overall_summary.model_dump(mode="json"),
        "language_domain_matrix": {
            lang: {
                dom: matrix_result.matrix[lang][dom].model_dump(mode="json")
                for dom in matrix_result.domains
            }
            for lang in matrix_result.languages
        },
        "language_summaries": {
            lang: matrix_result.language_summaries[lang].model_dump(mode="json")
            for lang in matrix_result.languages
        },
        "domain_summaries": {
            dom: matrix_result.domain_summaries[dom].model_dump(mode="json")
            for dom in matrix_result.domains
        },
        "criterion_analysis": {
            "criterion_summary": {
                cid: item.model_dump(mode="json")
                for cid, item in criterion_analysis.criterion_summary.items()
            },
            "criterion_by_language": {
                lang: {
                    cid: item.model_dump(mode="json")
                    for cid, item in cmap.items()
                }
                for lang, cmap in criterion_analysis.criterion_by_language.items()
            },
            "criterion_by_domain": {
                dom: {
                    cid: item.model_dump(mode="json")
                    for cid, item in cmap.items()
                }
                for dom, cmap in criterion_analysis.criterion_by_domain.items()
            },
            "criterion_by_language_and_domain": {
                cid: {
                    lang: {
                        dom: item.model_dump(mode="json")
                        for dom, item in dmap.items()
                    }
                    for lang, dmap in lmap.items()
                }
                for cid, lmap in criterion_analysis.criterion_by_language_and_domain.items()
            },
            "semantic_score_statistics": {
                cid: item.model_dump(mode="json")
                for cid, item in criterion_analysis.semantic_score_statistics.items()
            },
            "weakest_criteria": [
                item.model_dump(mode="json")
                for item in criterion_analysis.weakest_criteria
            ],
            "supporting_case_ids": criterion_analysis.supporting_case_ids,
        },
        "failure_analysis": {
            "counting_methodology": failure_analysis.counting_methodology,
            "total_evaluated_cases": failure_analysis.total_evaluated_cases,
            "unique_failed_cases": failure_analysis.unique_failed_cases,
            "total_criterion_failure_occurrences": failure_analysis.total_criterion_failure_occurrences,
            "total_category_occurrences": failure_analysis.total_category_occurrences,
            "failure_category_summary": {
                cat: item.model_dump(mode="json")
                for cat, item in failure_analysis.failure_category_summary.items()
            },
            "failure_by_language": {
                lang: item.model_dump(mode="json")
                for lang, item in failure_analysis.failure_by_language.items()
            },
            "failure_by_domain": {
                dom: item.model_dump(mode="json")
                for dom, item in failure_analysis.failure_by_domain.items()
            },
            "failure_by_criterion": {
                cid: item.model_dump(mode="json")
                for cid, item in failure_analysis.failure_by_criterion.items()
            },
            "recurring_patterns": [
                p.model_dump(mode="json") for p in failure_analysis.recurring_patterns
            ],
            "cross_lingual_comparison": [
                c.model_dump(mode="json")
                for c in failure_analysis.cross_lingual_comparison
            ],
            "classified_failures": [
                cf.model_dump(mode="json") for cf in failure_analysis.classified_failures
            ],
            "unclassified_failures": [
                cf.model_dump(mode="json")
                for cf in failure_analysis.unclassified_failures
            ],
            "error_summary": failure_analysis.error_summary.model_dump(mode="json"),
            "evidence_references": {
                cid: [ref.model_dump(mode="json") for ref in refs]
                for cid, refs in failure_analysis.evidence_references.items()
            },
        },
        "data_quality_and_validation": {
            "dataset_coverage": matrix_result.dataset_coverage.model_dump(mode="json"),
            "data_integrity": matrix_result.data_integrity.model_dump(mode="json"),
            "criterion_reconciliation_passed": criterion_analysis.reconciliation_passed,
            "failure_reconciliation_passed": failure_analysis.reconciliation_passed,
            **status_counts,
            "unexpected_cases": [
                u.model_dump(mode="json") for u in matrix_result.unexpected_records
            ],
            "missing_cases": [
                m.model_dump(mode="json") for m in matrix_result.missing_cases
            ],
            "pending_cases": [
                p.model_dump(mode="json") for p in matrix_result.pending_cases
            ],
            "error_cases": [
                e.model_dump(mode="json") for e in matrix_result.error_cases
            ],
            "warnings": warnings,
        },
    }


def _render_csv(headers: list[str], rows: Iterable[list[Any]]) -> str:
    buf = io.StringIO(newline="")
    writer = csv.writer(buf)
    writer.writerow(headers)
    for row in rows:
        writer.writerow([_csv_val(v) for v in row])
    return buf.getvalue()


def build_matrix_csv_reports(
    matrix_result: LanguageQualityMatrixResult,
    criterion_analysis: CriterionAnalysisResult,
    failure_analysis: FailureAnalysisResult,
) -> dict[str, str]:
    """Build all 5 Phase 7E CSV reports from authoritative Phase 7B-7D outputs."""
    _validate_upstream_consistency(matrix_result, criterion_analysis, failure_analysis)

    bucket_cols = [
        "expected_cases",
        "received_records",
        "evaluated_cases",
        "passed_cases",
        "failed_cases",
        "pending_cases",
        "error_cases",
        "not_applicable_cases",
        "missing_cases",
        "pass_rate",
        "coverage_rate",
        "received_coverage_rate",
        "evaluation_completion_coverage",
    ]

    # 1. language_domain_matrix.csv (30 rows)
    matrix_rows = []
    for lang in matrix_result.languages:
        for dom in matrix_result.domains:
            cell = matrix_result.matrix[lang][dom]
            matrix_rows.append(
                [
                    lang,
                    dom,
                    cell.expected_cases,
                    cell.received_records,
                    cell.evaluated_cases,
                    cell.passed_cases,
                    cell.failed_cases,
                    cell.pending_cases,
                    cell.error_cases,
                    cell.not_applicable_cases,
                    cell.missing_cases,
                    cell.pass_rate,
                    cell.coverage_rate,
                    cell.received_coverage_rate,
                    cell.evaluation_completion_coverage,
                ]
            )
    matrix_csv = _render_csv(["language", "domain", *bucket_cols], matrix_rows)

    # 2. language_summary.csv (6 rows)
    lang_rows = []
    for lang in matrix_result.languages:
        s = matrix_result.language_summaries[lang]
        lang_rows.append(
            [
                lang,
                s.expected_cases,
                s.received_records,
                s.evaluated_cases,
                s.passed_cases,
                s.failed_cases,
                s.pending_cases,
                s.error_cases,
                s.not_applicable_cases,
                s.missing_cases,
                s.pass_rate,
                s.coverage_rate,
                s.received_coverage_rate,
                s.evaluation_completion_coverage,
            ]
        )
    lang_csv = _render_csv(["language", *bucket_cols], lang_rows)

    # 3. domain_summary.csv (5 rows)
    dom_rows = []
    for dom in matrix_result.domains:
        s = matrix_result.domain_summaries[dom]
        dom_rows.append(
            [
                dom,
                s.expected_cases,
                s.received_records,
                s.evaluated_cases,
                s.passed_cases,
                s.failed_cases,
                s.pending_cases,
                s.error_cases,
                s.not_applicable_cases,
                s.missing_cases,
                s.pass_rate,
                s.coverage_rate,
                s.received_coverage_rate,
                s.evaluation_completion_coverage,
            ]
        )
    dom_csv = _render_csv(["domain", *bucket_cols], dom_rows)

    # 4. criterion_analysis.csv (criterion x language x domain)
    crit_headers = [
        "criterion_id",
        "criterion_name",
        "language",
        "domain",
        "expected_evaluations",
        "received_evaluations",
        "applicable_evaluations",
        "evaluated_cases",
        "passed_evaluations",
        "failed_evaluations",
        "pending_evaluations",
        "error_evaluations",
        "not_applicable_evaluations",
        "missing_evaluations",
        "pass_rate",
        "coverage_rate",
        "evaluation_completion_coverage",
    ]
    crit_rows = []
    for cid, lang_map in criterion_analysis.criterion_by_language_and_domain.items():
        cname = CRITERION_NAMES.get(cid, cid.replace("_", " ").title())
        for lang in matrix_result.languages:
            for dom in matrix_result.domains:
                m = lang_map[lang][dom]
                crit_rows.append(
                    [
                        cid,
                        cname,
                        lang,
                        dom,
                        m.expected_evaluations,
                        m.received_evaluations,
                        m.applicable_evaluations,
                        m.evaluated_cases,
                        m.passed_evaluations,
                        m.failed_evaluations,
                        m.pending_evaluations,
                        m.error_evaluations,
                        m.not_applicable_evaluations,
                        m.missing_evaluations,
                        m.pass_rate,
                        m.coverage_rate,
                        m.evaluation_completion_coverage,
                    ]
                )
    crit_csv = _render_csv(crit_headers, crit_rows)

    # 5. failure_analysis.csv (one row per failure category)
    fail_headers = [
        "category",
        "total_occurrences",
        "unique_affected_cases",
        "percentage_of_classified_failures",
        "languages_affected",
        "domains_affected",
        "failed_criteria",
        "case_ids",
    ]
    fail_rows = []
    for cat_key, summary in failure_analysis.failure_category_summary.items():
        fail_rows.append(
            [
                cat_key,
                summary.total_occurrences,
                summary.unique_affected_cases,
                summary.percentage_of_classified_failures,
                ";".join(summary.languages_affected),
                ";".join(summary.domains_affected),
                ";".join(summary.failed_criteria),
                ";".join(summary.case_ids),
            ]
        )
    fail_csv = _render_csv(fail_headers, fail_rows)

    return {
        "language_domain_matrix.csv": matrix_csv,
        "language_summary.csv": lang_csv,
        "domain_summary.csv": dom_csv,
        "criterion_analysis.csv": crit_csv,
        "failure_analysis.csv": fail_csv,
    }


def build_evidence_report(
    matrix_result: LanguageQualityMatrixResult,
    failure_analysis: FailureAnalysisResult,
) -> dict[str, Any]:
    """Build traceable ``evidence.json`` linking failed/errored cases to evaluation evidence."""
    return {
        "run_id": matrix_result.run_metadata.run_id,
        "unique_failed_cases": failure_analysis.unique_failed_cases,
        "total_error_cases": failure_analysis.error_summary.total_error_cases,
        "failed_case_evidence": [
            {
                "run_id": cf.run_id,
                "case_id": cf.case_id,
                "scenario_id": cf.scenario_id,
                "language": cf.language,
                "domain": cf.domain,
                "overall_status": cf.overall_status.value,
                "failed_criteria": cf.failed_criteria,
                "failure_categories": [c.value for c in cf.failure_categories],
                "criterion_scores": cf.criterion_scores,
                "evaluator_reasons": cf.evaluator_reasons,
                "detected_errors": cf.detected_errors,
                "evidence_references": [
                    ref.model_dump(mode="json") for ref in cf.evidence_references
                ],
                "execution_error_details": cf.execution_error_details,
            }
            for cf in failure_analysis.classified_failures
        ],
        "error_cases": failure_analysis.error_summary.error_details,
    }


def build_matrix_markdown_report(
    matrix_result: LanguageQualityMatrixResult,
    criterion_analysis: CriterionAnalysisResult,
    failure_analysis: FailureAnalysisResult,
    *,
    generated_at: datetime | None = None,
) -> str:
    """Build the 12-section human-readable ``language_quality_matrix.md`` report."""
    metadata = build_report_metadata(
        matrix_result,
        criterion_analysis,
        failure_analysis,
        generated_at=generated_at,
    )
    overall = matrix_result.overall_summary
    coverage = matrix_result.dataset_coverage

    lines: list[str] = [
        f"# AjraSakha Language Quality Matrix Report — `{metadata['run_id']}`",
        "",
        f"- **Project:** {metadata['project']} ({metadata['project_identifier']})",
        f"- **Report Version:** {metadata['report_version']}",
        f"- **Dataset Version:** {metadata['dataset_version']}",
        f"- **Evaluation Mode:** `{metadata['evaluation_mode'] or 'unspecified'}`",
        f"- **Generated At:** {metadata['generated_at']}",
        f"- **Report Status:** `{metadata['report_generation_status']}` "
        f"(dataset=`{metadata['completeness_breakdown']['dataset_coverage_status']}`, "
        f"evaluation=`{metadata['completeness_breakdown']['evaluation_completion_status']}`, "
        f"translation=`{metadata['completeness_breakdown']['translation_validation_status']}`, "
        f"gdb=`{metadata['completeness_breakdown']['gdb_verification_status']}`)",
        "",
        "## 1. Project Overview",
        "",
        "This report summarizes AjraSakha's cross-lingual and multilingual evaluation performance "
        "across six target languages and five agricultural domains, based strictly on validated "
        "Phase 7A–7D evaluation outputs.",
        "",
        "## 2. Evaluation Coverage",
        "",
        f"- **Languages ({len(matrix_result.languages)}):** {', '.join(matrix_result.languages)}",
        f"- **Domains ({len(matrix_result.domains)}):** {', '.join(matrix_result.domains)}",
        f"- **Expected Cases:** {coverage.expected_cases}",
        f"- **Received Records:** {coverage.received_records}",
        f"- **Completed (Evaluated) Cases:** {coverage.evaluated_cases}",
        f"- **Pending Cases:** {coverage.pending_cases}",
        f"- **Error Cases:** {coverage.error_cases}",
        f"- **Not Applicable Cases:** {coverage.not_applicable_cases}",
        f"- **Missing Cases:** {coverage.missing_cases}",
        "",
        "## 3. Overall System Performance",
        "",
        f"- **Overall Pass Rate (Micro-Averaged):** **{_fmt_rate(overall.pass_rate)}** "
        f"({overall.passed_cases}/{overall.evaluated_cases} evaluated)",
        f"- **Received Dataset Coverage:** {_fmt_rate(overall.received_coverage_rate)} "
        f"({overall.received_records}/{overall.expected_cases} expected)",
        f"- **Evaluation Completion Coverage (Applicable Received):** {_fmt_rate(overall.evaluation_completion_coverage)}",
        f"- **Expected-Evaluated Coverage:** {_fmt_rate(overall.coverage_rate)}",
        f"- **Unexpected Records (Excluded from Official Metrics):** {coverage.unexpected_cases}",
        f"- **Passed:** {overall.passed_cases} | **Failed:** {overall.failed_cases} | "
        f"**Pending:** {overall.pending_cases} | **Error:** {overall.error_cases} | "
        f"**Missing:** {overall.missing_cases}",
        "",
        "## 4. Language Quality Matrix (6 × 5)",
        "",
        "| Language | " + " | ".join(matrix_result.domains) + " |",
        "| --- | " + " | ".join("---:" for _ in matrix_result.domains) + " |",
    ]

    for lang in matrix_result.languages:
        cells: list[str] = []
        for dom in matrix_result.domains:
            cell = matrix_result.matrix[lang][dom]
            if cell.evaluated_cases > 0 and cell.pass_rate is not None:
                cells.append(f"{cell.passed_cases}/{cell.evaluated_cases} ({cell.pass_rate:.2f}%)")
            else:
                cells.append("N/A")
        lines.append(f"| {lang} | " + " | ".join(cells) + " |")

    lines.extend(
        [
            "",
            "## 5. Language-wise Analysis",
            "",
            "| Language | Expected | Received | Evaluated | Passed | Failed | Pending | Error | Missing | Pass Rate | Coverage |",
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
    )
    for lang in matrix_result.languages:
        s = matrix_result.language_summaries[lang]
        lines.append(
            f"| {lang} | {s.expected_cases} | {s.received_records} | {s.evaluated_cases} | "
            f"{s.passed_cases} | {s.failed_cases} | {s.pending_cases} | {s.error_cases} | "
            f"{s.missing_cases} | {_fmt_rate(s.pass_rate)} | {_fmt_rate(s.coverage_rate)} |"
        )

    lines.extend(
        [
            "",
            "## 6. Domain-wise Analysis",
            "",
            "| Domain | Expected | Received | Evaluated | Passed | Failed | Pending | Error | Missing | Pass Rate | Coverage |",
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
    )
    for dom in matrix_result.domains:
        s = matrix_result.domain_summaries[dom]
        lines.append(
            f"| {dom} | {s.expected_cases} | {s.received_records} | {s.evaluated_cases} | "
            f"{s.passed_cases} | {s.failed_cases} | {s.pending_cases} | {s.error_cases} | "
            f"{s.missing_cases} | {_fmt_rate(s.pass_rate)} | {_fmt_rate(s.coverage_rate)} |"
        )

    lines.extend(
        [
            "",
            "## 7. Criterion-wise Analysis",
            "",
            "| Criterion | Evaluated | Passed | Failed | Pending | Error | N/A | Pass Rate | Coverage |",
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
    )
    for cid, item in criterion_analysis.criterion_summary.items():
        lines.append(
            f"| {item.criterion_name} (`{cid}`) | {item.evaluated_cases} | {item.passed_evaluations} | "
            f"{item.failed_evaluations} | {item.pending_evaluations} | {item.error_evaluations} | "
            f"{item.not_applicable_evaluations} | {_fmt_rate(item.pass_rate)} | {_fmt_rate(item.coverage_rate)} |"
        )

    sem_rows = [
        s for s in criterion_analysis.semantic_score_statistics.values() if s.valid_score_count > 0
    ]
    if sem_rows:
        lines.extend(
            [
                "",
                "### Semantic Score Summary (Separate from Deterministic Pass Rates)",
                "",
                "| Semantic Dimension | Threshold | Valid Scores | Mean | Median | Min | Max | Above | Below |",
                "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
            ]
        )
        for s in sem_rows:
            lines.append(
                f"| {s.criterion_name} | {s.configured_threshold:.2f} | {s.valid_score_count} | "
                f"{s.mean_score:.3f} | {s.median_score:.3f} | {s.min_score:.3f} | "
                f"{s.max_score:.3f} | {s.above_threshold_count} | {s.below_threshold_count} |"
            )

    lines.extend(
        [
            "",
            "## 8. Failure Analysis",
            "",
            f"- **Unique Failed Cases:** {failure_analysis.unique_failed_cases}",
            f"- **Criterion Failure Occurrences:** {failure_analysis.total_criterion_failure_occurrences}",
            f"- **Category Occurrences:** {failure_analysis.total_category_occurrences}",
            f"- **Runtime/Evaluation Error Cases (Separate):** {failure_analysis.error_summary.total_error_cases}",
            "",
        ]
    )
    if failure_analysis.failure_category_summary:
        lines.extend(
            [
                "| Failure Category | Occurrences | Unique Cases | Share | Affected Languages | Affected Domains | Sample Case IDs |",
                "| --- | ---: | ---: | ---: | --- | --- | --- |",
            ]
        )
        for cat_key, fsum in failure_analysis.failure_category_summary.items():
            share = _fmt_rate(fsum.percentage_of_classified_failures)
            sample_ids = ", ".join(fsum.case_ids[:5])
            lines.append(
                f"| `{cat_key}` | {fsum.total_occurrences} | {fsum.unique_affected_cases} | {share} | "
                f"{', '.join(fsum.languages_affected) or 'None'} | "
                f"{', '.join(fsum.domains_affected) or 'None'} | {sample_ids} |"
            )
    else:
        lines.append("No confirmed quality failures were recorded in this run.")

    lines.extend(["", "## 9. Recurring Failure Patterns", ""])
    if failure_analysis.recurring_patterns:
        for pat in failure_analysis.recurring_patterns:
            lines.append(
                f"- **{pat.pattern_id}** ({pat.unique_case_count} cases): {pat.pattern_description} "
                f"Cases: {', '.join(pat.supporting_case_ids[:5])}"
            )
    else:
        lines.append("No multi-case recurring failure patterns detected.")

    lines.extend(["", "## 10. Cross-lingual Comparison", ""])
    inconsistent = [
        c for c in failure_analysis.cross_lingual_comparison if c.consistency_status == "inconsistent"
    ]
    lines.append(
        f"- Total scenarios compared: {len(failure_analysis.cross_lingual_comparison)} "
        f"(inconsistent across languages: {len(inconsistent)})"
    )
    for comp in inconsistent[:10]:
        lines.append(
            f"  - `{comp.scenario_id}` ({comp.domain}): passing={comp.passing_languages}, "
            f"failing={comp.failing_languages}, criteria={comp.inconsistent_criteria}"
        )

    lines.extend(["", "## 11. Data Quality and Limitations", ""])
    if metadata["limitations"]:
        for lim in metadata["limitations"]:
            lines.append(f"- {lim}")
    else:
        lines.append("- No dataset or coverage limitations detected.")
    if metadata["warnings"]:
        lines.append("")
        lines.append("**Warnings:**")
        for warn in metadata["warnings"]:
            lines.append(f"- {warn}")

    lines.extend(["", "## 12. Conclusion", ""])
    if overall.evaluated_cases == 0:
        lines.append(
            "Insufficient completed evaluations exist in this run to assess multilingual pass rates."
        )
    else:
        lines.append(
            f"Across {overall.evaluated_cases} evaluated cases ({_fmt_rate(overall.coverage_rate)} "
            f"of {overall.expected_cases} expected), AjraSakha achieved a micro-averaged pass rate of "
            f"{_fmt_rate(overall.pass_rate)} with {failure_analysis.unique_failed_cases} unique failed case(s) "
            f"and {failure_analysis.error_summary.total_error_cases} runtime/evaluation error(s). "
            "Conclusions remain bounded by the disclosed coverage and external validation limitations."
        )
    lines.append("")
    return "\n".join(lines)


def generate_matrix_reports(
    matrix_result: LanguageQualityMatrixResult,
    criterion_analysis: CriterionAnalysisResult,
    failure_analysis: FailureAnalysisResult,
    *,
    output_dir: Path | str = DEFAULT_REPORTS_DIR,
    overwrite: bool = False,
    report_version: str = REPORT_VERSION,
    generated_at: datetime | None = None,
) -> dict[str, Any]:
    """Write all Phase 7E reports atomically to ``<output_dir>/run_<safe_run_id>/``."""
    _validate_upstream_consistency(matrix_result, criterion_analysis, failure_analysis)

    base_dir = Path(output_dir).resolve()
    run_id = matrix_result.run_metadata.run_id
    run_dir = base_dir / f"run_{_safe_filename(run_id)}"
    if run_dir.resolve(strict=False).parent != base_dir:
        raise MatrixReportError("Report output path escapes the configured output directory")
    if (run_dir.exists() or run_dir.is_symlink()) and not overwrite:
        raise MatrixReportError(f"Report output directory already exists: {run_dir}")

    ts = generated_at or datetime.now(timezone.utc)
    json_payload = build_matrix_json_report(
        matrix_result,
        criterion_analysis,
        failure_analysis,
        report_version=report_version,
        generated_at=ts,
    )
    csv_payloads = build_matrix_csv_reports(
        matrix_result, criterion_analysis, failure_analysis
    )
    md_text = build_matrix_markdown_report(
        matrix_result, criterion_analysis, failure_analysis, generated_at=ts
    )
    evidence_payload = build_evidence_report(matrix_result, failure_analysis)
    metadata_payload = {
        **json_payload["report_metadata"],
        "data_integrity": matrix_result.data_integrity.model_dump(mode="json"),
        "criterion_reconciliation_passed": criterion_analysis.reconciliation_passed,
        "failure_reconciliation_passed": failure_analysis.reconciliation_passed,
    }

    serialized_files: dict[str, str] = {
        "language_quality_matrix.json": json.dumps(json_payload, indent=2, ensure_ascii=False) + "\n",
        "language_quality_matrix.md": md_text,
        "evidence.json": json.dumps(evidence_payload, indent=2, ensure_ascii=False) + "\n",
        "report_metadata.json": json.dumps(metadata_payload, indent=2, ensure_ascii=False) + "\n",
        **csv_payloads,
    }

    staging_dir: Path | None = None
    backup_path: Path | None = None
    try:
        base_dir.mkdir(parents=True, exist_ok=True)
        staging_dir = Path(tempfile.mkdtemp(prefix=f".{run_dir.name}.staging-", dir=base_dir))
        for filename, content in serialized_files.items():
            _atomic_write_text(staging_dir / filename, content)

        if run_dir.exists() or run_dir.is_symlink():
            if not overwrite:
                raise MatrixReportError(f"Report output directory already exists: {run_dir}")
            backup_path = Path(tempfile.mkdtemp(prefix=f".{run_dir.name}.backup-", dir=base_dir))
            backup_path.rmdir()
            os.replace(run_dir, backup_path)
        try:
            os.replace(staging_dir, run_dir)
            staging_dir = None
        except Exception:
            if backup_path is not None and backup_path.exists():
                os.replace(backup_path, run_dir)
                backup_path = None
            raise

        if backup_path is not None:
            if backup_path.is_dir() and not backup_path.is_symlink():
                shutil.rmtree(backup_path)
            else:
                backup_path.unlink()
            backup_path = None
    except (OSError, TypeError, ValueError) as exc:
        if backup_path is not None and backup_path.exists() and not run_dir.exists():
            try:
                os.replace(backup_path, run_dir)
            except OSError:
                pass
        raise MatrixReportError(f"Failed to write Phase 7E reports: {exc}") from exc
    finally:
        if staging_dir is not None and staging_dir.exists():
            shutil.rmtree(staging_dir, ignore_errors=True)

    generated_files = {
        name: str(run_dir / name) for name in serialized_files
    }
    return {
        "run_id": run_id,
        "output_dir": str(run_dir),
        "generated_files": generated_files,
        "report_metadata": metadata_payload,
        "overall_summary": json_payload["overall_system_summary"],
    }


def generate_matrix_reports_from_run(
    input_path: Path | str,
    *,
    output_dir: Path | str = DEFAULT_REPORTS_DIR,
    overwrite: bool = False,
    expected_cases: Iterable[Mapping[str, Any]] | None = None,
    translations_path: Path | None = DEFAULT_TRANSLATIONS_PATH,
    expectations_path: Path | None = DEFAULT_EXPECTATIONS_PATH,
    duplicate_policy: DuplicatePolicy | str = DuplicatePolicy.ERROR,
    expected_run_id: str | None = None,
    thresholds_by_criterion: Mapping[str, float] | None = None,
    min_sample_size: int = 5,
    min_pattern_cases: int = 2,
    report_version: str = REPORT_VERSION,
    generated_at: datetime | None = None,
) -> dict[str, Any]:
    """End-to-end Phase 7A -> 7B -> 7C -> 7D -> 7E pipeline."""
    matrix_result = build_matrix_from_run(
        input_path,
        expected_cases=expected_cases,
        translations_path=translations_path,
        expectations_path=expectations_path,
        duplicate_policy=duplicate_policy,
        expected_run_id=expected_run_id,
    )
    criterion_analysis = analyze_criteria(
        matrix_result,
        thresholds_by_criterion=thresholds_by_criterion,
        min_sample_size=min_sample_size,
    )
    failure_analysis = analyze_failures(
        matrix_result,
        min_pattern_cases=min_pattern_cases,
    )
    return generate_matrix_reports(
        matrix_result,
        criterion_analysis,
        failure_analysis,
        output_dir=output_dir,
        overwrite=overwrite,
        report_version=report_version,
        generated_at=generated_at,
    )
