"""Phase 7B: Language Quality Matrix Aggregation Engine."""

from __future__ import annotations

from collections import defaultdict
from pathlib import Path
from typing import Any, Iterable, Mapping

from ajrasakha.evaluation.multilingual.input_loader import (
    DEFAULT_EXPECTATIONS_PATH,
    DEFAULT_TRANSLATIONS_PATH,
)
from ajrasakha.evaluation.multilingual.matrix_input import (
    MatrixInputError,
    load_phase6_run,
)
from ajrasakha.evaluation.multilingual.matrix_schemas import (
    AggregationBucket,
    CaseStatusEntry,
    CriterionAggregation,
    CriterionMetrics,
    DataIntegrityReport,
    DatasetCoverageSummary,
    DomainSummary,
    DuplicatePolicy,
    ExpectedCaseSpec,
    LanguageQualityMatrixResult,
    LanguageSummary,
    MatrixCell,
    NormalizedEvaluationRecord,
    OverallSummary,
    Phase7AInputBundle,
)
from ajrasakha.evaluation.multilingual.schemas import (
    CriterionId,
    DOMAINS,
    EvaluationStatus,
    TARGET_LANGUAGES,
)


class MatrixAggregationError(ValueError):
    """Raised when Phase 7B aggregation or data reconciliation fails."""


def compute_pass_rate(passed: int, failed: int) -> float | None:
    """Return ``(passed / (passed + failed)) * 100`` rounded to 2 decimals, or ``None``."""
    evaluated = passed + failed
    if evaluated <= 0:
        return None
    return round((passed / evaluated) * 100.0, 2)


def compute_coverage_rate(numerator: int, expected: int) -> float | None:
    """Return ``(numerator / expected) * 100`` rounded to 2 decimals, or ``None``."""
    if expected <= 0:
        return None
    return round((numerator / expected) * 100.0, 2)


def _aggregate_bucket(
    records: list[NormalizedEvaluationRecord],
    expected_specs: list[ExpectedCaseSpec],
    *,
    has_expected_dataset: bool,
) -> tuple[dict[str, Any], list[str]]:
    passed = sum(1 for r in records if r.overall_status == EvaluationStatus.PASS)
    failed = sum(1 for r in records if r.overall_status == EvaluationStatus.FAIL)
    pending = sum(1 for r in records if r.overall_status == EvaluationStatus.PENDING)
    error = sum(1 for r in records if r.overall_status == EvaluationStatus.ERROR)
    not_applicable = sum(
        1 for r in records if r.overall_status == EvaluationStatus.NOT_APPLICABLE
    )
    evaluated = passed + failed
    received = len(records)

    received_case_ids = {r.case_id for r in records}
    received_pairs = {(r.scenario_id, r.language) for r in records}

    if has_expected_dataset:
        expected_count = len(expected_specs)
        missing_case_ids = [
            spec.case_id
            for spec in expected_specs
            if spec.case_id not in received_case_ids
            and (spec.scenario_id, spec.language) not in received_pairs
        ]
        missing_count = len(missing_case_ids)
    else:
        expected_count = received
        missing_case_ids = []
        missing_count = 0

    pass_rate = compute_pass_rate(passed, failed)
    coverage_rate = compute_coverage_rate(evaluated, expected_count)
    received_coverage_rate = compute_coverage_rate(received, expected_count)
    evaluation_completion_coverage = compute_coverage_rate(
        evaluated, passed + failed + pending + error
    )

    return (
        {
            "expected_cases": expected_count,
            "received_records": received,
            "evaluated_cases": evaluated,
            "passed_cases": passed,
            "failed_cases": failed,
            "pending_cases": pending,
            "error_cases": error,
            "not_applicable_cases": not_applicable,
            "missing_cases": missing_count,
            "pass_rate": pass_rate,
            "coverage_rate": coverage_rate,
            "received_coverage_rate": received_coverage_rate,
            "evaluation_completion_coverage": evaluation_completion_coverage,
        },
        missing_case_ids,
    )


def _aggregate_criteria_for_records(
    records: list[NormalizedEvaluationRecord],
    criterion_ids: list[str],
) -> dict[str, CriterionMetrics]:
    out: dict[str, CriterionMetrics] = {}
    for cid in criterion_ids:
        passed = failed = pending = error = not_applicable = missing = 0
        for rec in records:
            status = rec.criterion_statuses.get(cid)
            if status is None:
                missing += 1
            elif status == EvaluationStatus.PASS:
                passed += 1
            elif status == EvaluationStatus.FAIL:
                failed += 1
            elif status == EvaluationStatus.PENDING:
                pending += 1
            elif status == EvaluationStatus.ERROR:
                error += 1
            elif status == EvaluationStatus.NOT_APPLICABLE:
                not_applicable += 1
        applicable = passed + failed + pending + error
        evaluated = passed + failed
        out[cid] = CriterionMetrics(
            criterion_id=cid,
            applicable_evaluations=applicable,
            evaluated_cases=evaluated,
            passed=passed,
            failed=failed,
            pending=pending,
            error=error,
            not_applicable=not_applicable,
            missing=missing,
            pass_rate=compute_pass_rate(passed, failed),
            coverage_rate=compute_coverage_rate(evaluated, applicable),
        )
    return out


def _reconcile(
    *,
    records: list[NormalizedEvaluationRecord],
    matrix: dict[str, dict[str, MatrixCell]],
    language_summaries: dict[str, LanguageSummary],
    domain_summaries: dict[str, DomainSummary],
    overall_summary: OverallSummary,
) -> DataIntegrityReport:
    errors: list[str] = []

    sum_lang_expected = sum(s.expected_cases for s in language_summaries.values())
    sum_dom_expected = sum(s.expected_cases for s in domain_summaries.values())
    sum_lang_evaluated = sum(s.evaluated_cases for s in language_summaries.values())
    sum_dom_evaluated = sum(s.evaluated_cases for s in domain_summaries.values())
    sum_cell_received = sum(
        cell.received_records
        for row in matrix.values()
        for cell in row.values()
    )

    check_lang_expected = sum_lang_expected == overall_summary.expected_cases
    if not check_lang_expected:
        errors.append(
            f"Language expected_cases sum ({sum_lang_expected}) != overall ({overall_summary.expected_cases})"
        )

    check_dom_expected = sum_dom_expected == overall_summary.expected_cases
    if not check_dom_expected:
        errors.append(
            f"Domain expected_cases sum ({sum_dom_expected}) != overall ({overall_summary.expected_cases})"
        )

    check_lang_eval = sum_lang_evaluated == overall_summary.evaluated_cases
    if not check_lang_eval:
        errors.append(
            f"Language evaluated_cases sum ({sum_lang_evaluated}) != overall ({overall_summary.evaluated_cases})"
        )

    check_dom_eval = sum_dom_evaluated == overall_summary.evaluated_cases
    if not check_dom_eval:
        errors.append(
            f"Domain evaluated_cases sum ({sum_dom_evaluated}) != overall ({overall_summary.evaluated_cases})"
        )

    buckets_to_check: list[tuple[str, AggregationBucket]] = [("overall", overall_summary)]
    for lang, s in language_summaries.items():
        buckets_to_check.append((f"language:{lang}", s))
    for dom, s in domain_summaries.items():
        buckets_to_check.append((f"domain:{dom}", s))
    for lang, row in matrix.items():
        for dom, cell in row.items():
            buckets_to_check.append((f"cell:{lang}:{dom}", cell))

    check_pass_fail_eq_eval = True
    for name, bucket in buckets_to_check:
        if bucket.passed_cases + bucket.failed_cases != bucket.evaluated_cases:
            check_pass_fail_eq_eval = False
            errors.append(
                f"{name}: passed ({bucket.passed_cases}) + failed ({bucket.failed_cases}) "
                f"!= evaluated ({bucket.evaluated_cases})"
            )

    check_no_multi_cell = sum_cell_received == overall_summary.received_records == len(records)
    if not check_no_multi_cell:
        errors.append(
            f"Cell received_records sum ({sum_cell_received}) != overall ({overall_summary.received_records}) "
            f"or input records ({len(records)})"
        )

    check_valid_mapping = all(
        r.language in TARGET_LANGUAGES and r.domain in DOMAINS for r in records
    )
    if not check_valid_mapping:
        errors.append("One or more records have invalid language or domain mapping")

    check_no_invalid_records = len({r.case_id for r in records}) == len(records)
    if not check_no_invalid_records:
        errors.append("Duplicate case_ids detected during reconciliation")

    checks = {
        "language_expected_equals_overall": check_lang_expected,
        "domain_expected_equals_overall": check_dom_expected,
        "language_evaluated_equals_overall": check_lang_eval,
        "domain_evaluated_equals_overall": check_dom_eval,
        "passed_plus_failed_equals_evaluated": check_pass_fail_eq_eval,
        "no_case_in_multiple_cells": check_no_multi_cell,
        "every_case_maps_to_one_language_and_domain": check_valid_mapping,
        "no_duplicate_or_invalid_records": check_no_invalid_records,
    }
    return DataIntegrityReport(passed=not errors, checks=checks, errors=errors)


def aggregate_language_quality_matrix(
    bundle: Phase7AInputBundle,
) -> LanguageQualityMatrixResult:
    """Aggregate normalized Phase 7A evaluation records into the 6x5 Language Quality Matrix."""
    records = list(bundle.records)
    seen_case_ids: set[str] = set()
    seen_pairs: set[tuple[str, str]] = set()
    for rec in records:
        if rec.case_id in seen_case_ids or (rec.scenario_id, rec.language) in seen_pairs:
            raise MatrixAggregationError(
                f"Duplicate record detected in aggregation input for case_id={rec.case_id!r} "
                f"(scenario={rec.scenario_id!r}, language={rec.language!r})"
            )
        seen_case_ids.add(rec.case_id)
        seen_pairs.add((rec.scenario_id, rec.language))

    has_expected_dataset = len(bundle.expected_cases) > 0
    expected_by_cell: dict[tuple[str, str], list[ExpectedCaseSpec]] = defaultdict(list)
    expected_by_lang: dict[str, list[ExpectedCaseSpec]] = defaultdict(list)
    expected_by_dom: dict[str, list[ExpectedCaseSpec]] = defaultdict(list)
    expected_case_ids: set[str] = set()
    expected_pairs: set[tuple[str, str]] = set()

    for spec in bundle.expected_cases:
        if spec.case_id in expected_case_ids:
            raise MatrixAggregationError(
                f"Duplicate expected case_id {spec.case_id!r} in expected dataset"
            )
        if (spec.scenario_id, spec.language) in expected_pairs:
            raise MatrixAggregationError(
                f"Duplicate expected (scenario_id, language) pair "
                f"({spec.scenario_id!r}, {spec.language!r}) in expected dataset"
            )
        expected_by_cell[(spec.language, spec.domain)].append(spec)
        expected_by_lang[spec.language].append(spec)
        expected_by_dom[spec.domain].append(spec)
        expected_case_ids.add(spec.case_id)
        expected_pairs.add((spec.scenario_id, spec.language))

    if has_expected_dataset:
        official_records: list[NormalizedEvaluationRecord] = []
        unexpected_records: list[NormalizedEvaluationRecord] = []
        for rec in records:
            if rec.case_id in expected_case_ids or (rec.scenario_id, rec.language) in expected_pairs:
                official_records.append(rec)
            else:
                unexpected_records.append(rec)
    else:
        official_records = list(records)
        unexpected_records = []

    records = official_records

    records_by_cell: dict[tuple[str, str], list[NormalizedEvaluationRecord]] = defaultdict(list)
    records_by_lang: dict[str, list[NormalizedEvaluationRecord]] = defaultdict(list)
    records_by_dom: dict[str, list[NormalizedEvaluationRecord]] = defaultdict(list)
    for rec in records:
        records_by_cell[(rec.language, rec.domain)].append(rec)
        records_by_lang[rec.language].append(rec)
        records_by_dom[rec.domain].append(rec)

    matrix: dict[str, dict[str, MatrixCell]] = {}
    cell_pass_rates: list[float] = []
    for lang in TARGET_LANGUAGES:
        matrix[lang] = {}
        for dom in DOMAINS:
            cell_records = records_by_cell.get((lang, dom), [])
            cell_expected = expected_by_cell.get((lang, dom), [])
            stats, missing_ids = _aggregate_bucket(
                cell_records,
                cell_expected,
                has_expected_dataset=has_expected_dataset,
            )
            cell = MatrixCell(
                language=lang,
                domain=dom,
                case_ids=[r.case_id for r in cell_records],
                missing_case_ids=missing_ids,
                **stats,
            )
            matrix[lang][dom] = cell
            if cell.pass_rate is not None:
                cell_pass_rates.append(cell.pass_rate)

    language_summaries: dict[str, LanguageSummary] = {}
    lang_pass_rates: list[float] = []
    for lang in TARGET_LANGUAGES:
        stats, _ = _aggregate_bucket(
            records_by_lang.get(lang, []),
            expected_by_lang.get(lang, []),
            has_expected_dataset=has_expected_dataset,
        )
        summary = LanguageSummary(language=lang, **stats)
        language_summaries[lang] = summary
        if summary.pass_rate is not None:
            lang_pass_rates.append(summary.pass_rate)

    domain_summaries: dict[str, DomainSummary] = {}
    for dom in DOMAINS:
        stats, _ = _aggregate_bucket(
            records_by_dom.get(dom, []),
            expected_by_dom.get(dom, []),
            has_expected_dataset=has_expected_dataset,
        )
        domain_summaries[dom] = DomainSummary(domain=dom, **stats)

    overall_stats, overall_missing_ids = _aggregate_bucket(
        records,
        bundle.expected_cases,
        has_expected_dataset=has_expected_dataset,
    )
    overall_summary = OverallSummary(
        **overall_stats,
        macro_language_pass_rate=(
            round(sum(lang_pass_rates) / len(lang_pass_rates), 2)
            if lang_pass_rates
            else None
        ),
        macro_cell_pass_rate=(
            round(sum(cell_pass_rates) / len(cell_pass_rates), 2)
            if cell_pass_rates
            else None
        ),
    )

    criterion_ids = [c.value for c in CriterionId]
    for rec in records:
        for cid in rec.criterion_statuses:
            if cid not in criterion_ids:
                criterion_ids.append(cid)

    criterion_agg = CriterionAggregation(
        overall=_aggregate_criteria_for_records(records, criterion_ids),
        by_language={
            lang: _aggregate_criteria_for_records(
                records_by_lang.get(lang, []), criterion_ids
            )
            for lang in TARGET_LANGUAGES
        },
        by_domain={
            dom: _aggregate_criteria_for_records(
                records_by_dom.get(dom, []), criterion_ids
            )
            for dom in DOMAINS
        },
    )

    expected_by_id = {spec.case_id: spec for spec in bundle.expected_cases}
    missing_entries = [
        CaseStatusEntry(
            case_id=cid,
            scenario_id=expected_by_id[cid].scenario_id,
            language=expected_by_id[cid].language,
            domain=expected_by_id[cid].domain,
            status="MISSING",
            details={
                "translation_status": expected_by_id[cid].translation_status,
                "gdb_verification_status": expected_by_id[cid].gdb_verification_status,
            },
        )
        for cid in overall_missing_ids
        if cid in expected_by_id
    ]

    pending_entries: list[CaseStatusEntry] = []
    error_entries: list[CaseStatusEntry] = []
    failed_entries: list[CaseStatusEntry] = []
    for rec in records:
        if rec.overall_status == EvaluationStatus.PENDING:
            pending_entries.append(
                CaseStatusEntry(
                    case_id=rec.case_id,
                    scenario_id=rec.scenario_id,
                    language=rec.language,
                    domain=rec.domain,
                    status="PENDING",
                    details={
                        "pending_criteria": [
                            cid
                            for cid, st in rec.criterion_statuses.items()
                            if st == EvaluationStatus.PENDING
                        ],
                        "translation_validation_status": rec.translation_validation_status,
                    },
                )
            )
        elif rec.overall_status == EvaluationStatus.ERROR:
            error_entries.append(
                CaseStatusEntry(
                    case_id=rec.case_id,
                    scenario_id=rec.scenario_id,
                    language=rec.language,
                    domain=rec.domain,
                    status="ERROR",
                    details={
                        "error_criteria": [
                            cid
                            for cid, st in rec.criterion_statuses.items()
                            if st == EvaluationStatus.ERROR
                        ],
                        "evaluation_errors": rec.evaluation_errors,
                    },
                )
            )
        elif rec.overall_status == EvaluationStatus.FAIL:
            failed_entries.append(
                CaseStatusEntry(
                    case_id=rec.case_id,
                    scenario_id=rec.scenario_id,
                    language=rec.language,
                    domain=rec.domain,
                    status="FAIL",
                    details={
                        "failed_criteria": [
                            cid
                            for cid, st in rec.criterion_statuses.items()
                            if st == EvaluationStatus.FAIL
                        ],
                        "failure_categories": rec.failure_categories,
                    },
                )
            )

    unexpected_count = len(unexpected_records)
    unexpected_case_ids = [r.case_id for r in unexpected_records]
    warnings = list(bundle.warnings)
    if unexpected_count > 0:
        warnings.append(
            f"{unexpected_count} unexpected record(s) did not match the expected dataset inventory "
            f"and were excluded from official metrics: {unexpected_case_ids}"
        )

    dataset_coverage = DatasetCoverageSummary(
        expected_cases=overall_summary.expected_cases,
        received_records=overall_summary.received_records,
        missing_cases=overall_summary.missing_cases,
        evaluated_cases=overall_summary.evaluated_cases,
        pending_cases=overall_summary.pending_cases,
        error_cases=overall_summary.error_cases,
        not_applicable_cases=overall_summary.not_applicable_cases,
        unexpected_cases=unexpected_count,
        unexpected_case_ids=unexpected_case_ids,
        is_partial_run=(
            overall_summary.missing_cases > 0
            or overall_summary.pending_cases > 0
            or overall_summary.error_cases > 0
            or (has_expected_dataset and overall_summary.received_records < overall_summary.expected_cases)
        ),
    )

    integrity = _reconcile(
        records=records,
        matrix=matrix,
        language_summaries=language_summaries,
        domain_summaries=domain_summaries,
        overall_summary=overall_summary,
    )
    if not integrity.passed:
        raise MatrixAggregationError(
            "Matrix data integrity reconciliation failed: " + "; ".join(integrity.errors)
        )

    return LanguageQualityMatrixResult(
        run_metadata=bundle.run_metadata,
        dataset_coverage=dataset_coverage,
        languages=list(TARGET_LANGUAGES),
        domains=list(DOMAINS),
        matrix=matrix,
        language_summaries=language_summaries,
        domain_summaries=domain_summaries,
        overall_summary=overall_summary,
        criterion_aggregation=criterion_agg,
        missing_cases=missing_entries,
        pending_cases=pending_entries,
        error_cases=error_entries,
        failed_cases=failed_entries,
        data_integrity=integrity,
        warnings=warnings,
        normalized_records=records,
        unexpected_records=unexpected_records,
    )


def build_matrix_from_run(
    input_path: Path | str,
    *,
    expected_cases: Iterable[Mapping[str, Any]] | None = None,
    translations_path: Path | None = DEFAULT_TRANSLATIONS_PATH,
    expectations_path: Path | None = DEFAULT_EXPECTATIONS_PATH,
    duplicate_policy: DuplicatePolicy | str = DuplicatePolicy.ERROR,
    expected_run_id: str | None = None,
) -> LanguageQualityMatrixResult:
    """Convenience entrypoint: load Phase 6 run (7A) and aggregate into the matrix (7B)."""
    bundle = load_phase6_run(
        input_path,
        expected_cases=expected_cases,
        translations_path=translations_path,
        expectations_path=expectations_path,
        duplicate_policy=duplicate_policy,
        expected_run_id=expected_run_id,
    )
    return aggregate_language_quality_matrix(bundle)
