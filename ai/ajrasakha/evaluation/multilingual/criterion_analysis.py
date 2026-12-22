"""Phase 7C: Criterion-Level Analysis for AjraSakha Project 4."""

from __future__ import annotations

import statistics
from collections import Counter, defaultdict
from typing import Mapping

from ajrasakha.evaluation.multilingual.matrix import (
    compute_coverage_rate,
    compute_pass_rate,
)
from ajrasakha.evaluation.multilingual.matrix_schemas import (
    CriterionAnalysisResult,
    CriterionSliceMetrics,
    CriterionSummaryItem,
    LanguageQualityMatrixResult,
    NormalizedEvaluationRecord,
    SemanticScoreStatistics,
    WeakestCriterionEntry,
)
from ajrasakha.evaluation.multilingual.schemas import (
    CriterionId,
    DOMAINS,
    EvaluationStatus,
    TARGET_LANGUAGES,
)
from ajrasakha.evaluation.multilingual.semantic_evaluator import (
    DEFAULT_SEMANTIC_THRESHOLDS,
    SEMANTIC_CRITERIA,
)


CRITERION_NAMES: dict[str, str] = {
    CriterionId.RETRIEVAL_TOOL_BEHAVIOR.value: "Retrieval & Tool Behavior",
    CriterionId.RESPONSE_LANGUAGE.value: "Response Language",
    CriterionId.TWO_HOUR_DISCLAIMER.value: "Two-Hour Disclaimer",
    CriterionId.LANGUAGE_CONSISTENCY.value: "Language Consistency",
    CriterionId.AGRICULTURAL_TERMINOLOGY.value: "Agricultural Terminology",
    CriterionId.ANSWER_RELEVANCE.value: "Answer Relevance",
    CriterionId.FACTUAL_FAITHFULNESS.value: "Factual Faithfulness",
    CriterionId.AGRICULTURAL_CORRECTNESS.value: "Agricultural Correctness",
    CriterionId.COMPLETENESS.value: "Completeness",
    CriterionId.PRACTICAL_USEFULNESS_CLARITY.value: "Practical Usefulness & Clarity",
}


class CriterionAnalysisError(ValueError):
    """Raised when Phase 7C criterion analysis or reconciliation fails."""


def _criterion_name(criterion_id: str) -> str:
    return CRITERION_NAMES.get(
        criterion_id,
        criterion_id.replace("_", " ").title(),
    )


def _count_slice(
    records: list[NormalizedEvaluationRecord],
    criterion_id: str,
    expected_evaluations: int | None,
) -> dict[str, int | float | None]:
    passed = failed = pending = error = not_applicable = missing = 0
    for rec in records:
        status = rec.criterion_statuses.get(criterion_id)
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
    received = passed + failed + pending + error + not_applicable
    applicable = passed + failed + pending + error
    evaluated = passed + failed
    completion_cov = compute_coverage_rate(evaluated, applicable)
    return {
        "expected_evaluations": expected_evaluations,
        "received_evaluations": received,
        "applicable_evaluations": applicable,
        "evaluated_cases": evaluated,
        "passed_evaluations": passed,
        "failed_evaluations": failed,
        "pending_evaluations": pending,
        "error_evaluations": error,
        "not_applicable_evaluations": not_applicable,
        "missing_evaluations": missing,
        "pass_rate": compute_pass_rate(passed, failed),
        "coverage_rate": completion_cov,
        "evaluation_completion_coverage": completion_cov,
    }


def _score_bucket(score: float) -> str:
    if score < 0.2:
        return "0.0-0.2"
    if score < 0.4:
        return "0.2-0.4"
    if score < 0.6:
        return "0.4-0.6"
    if score < 0.8:
        return "0.6-0.8"
    return "0.8-1.0"


def _compute_semantic_statistics(
    records: list[NormalizedEvaluationRecord],
    thresholds_by_criterion: Mapping[str, float] | None = None,
) -> dict[str, SemanticScoreStatistics]:
    thresholds_map = dict(thresholds_by_criterion or {})
    default_threshold = DEFAULT_SEMANTIC_THRESHOLDS.pass_threshold
    stats_out: dict[str, SemanticScoreStatistics] = {}

    for criterion in SEMANTIC_CRITERIA:
        cid = criterion.value
        threshold = float(thresholds_map.get(cid, default_threshold))
        if not 0.0 <= threshold <= 1.0:
            raise CriterionAnalysisError(
                f"Configured threshold for {cid!r} must be between 0.0 and 1.0, got {threshold}"
            )
        scores: list[float] = []
        pending_count = 0
        error_count = 0
        distribution: dict[str, int] = {
            "0.0-0.2": 0,
            "0.2-0.4": 0,
            "0.4-0.6": 0,
            "0.6-0.8": 0,
            "0.8-1.0": 0,
        }
        above = 0
        below = 0

        for rec in records:
            status = rec.criterion_statuses.get(cid)
            if status is None:
                continue
            if status == EvaluationStatus.PENDING:
                pending_count += 1
            elif status == EvaluationStatus.ERROR:
                error_count += 1

            score = rec.criterion_scores.get(cid)
            if score is not None:
                scores.append(score)
                distribution[_score_bucket(score)] += 1
                if score >= threshold:
                    above += 1
                else:
                    below += 1

        stats_out[cid] = SemanticScoreStatistics(
            criterion_id=cid,
            criterion_name=_criterion_name(cid),
            configured_threshold=threshold,
            valid_score_count=len(scores),
            mean_score=round(sum(scores) / len(scores), 6) if scores else None,
            median_score=round(statistics.median(scores), 6) if scores else None,
            min_score=min(scores) if scores else None,
            max_score=max(scores) if scores else None,
            score_distribution=distribution,
            above_threshold_count=above,
            below_threshold_count=below,
            pending_score_evaluations=pending_count,
            error_score_evaluations=error_count,
        )

    return stats_out


def analyze_criteria(
    matrix_result: LanguageQualityMatrixResult,
    *,
    thresholds_by_criterion: Mapping[str, float] | None = None,
    min_sample_size: int = 5,
) -> CriterionAnalysisResult:
    """Perform Phase 7C criterion-level analysis on Phase 7B matrix results."""
    if min_sample_size < 1:
        raise CriterionAnalysisError("min_sample_size must be at least 1")

    records = list(matrix_result.normalized_records)
    valid_criterion_ids = {c.value for c in CriterionId}
    criterion_ids = [c.value for c in CriterionId]
    for rec in records:
        if rec.language not in TARGET_LANGUAGES:
            raise CriterionAnalysisError(f"Invalid language in record {rec.case_id!r}: {rec.language!r}")
        if rec.domain not in DOMAINS:
            raise CriterionAnalysisError(f"Invalid domain in record {rec.case_id!r}: {rec.domain!r}")
        for cid in rec.criterion_statuses:
            if cid not in valid_criterion_ids:
                raise CriterionAnalysisError(f"Invalid criterion_id {cid!r} in record {rec.case_id!r}")
            if cid not in criterion_ids:
                criterion_ids.append(cid)

    records_by_lang: dict[str, list[NormalizedEvaluationRecord]] = defaultdict(list)
    records_by_dom: dict[str, list[NormalizedEvaluationRecord]] = defaultdict(list)
    records_by_cell: dict[tuple[str, str], list[NormalizedEvaluationRecord]] = defaultdict(list)
    for rec in records:
        records_by_lang[rec.language].append(rec)
        records_by_dom[rec.domain].append(rec)
        records_by_cell[(rec.language, rec.domain)].append(rec)

    # Expected criterion applicability cannot be assumed uniform across all scenarios/modes.
    overall_expected = None

    criterion_summary: dict[str, CriterionSummaryItem] = {}
    criterion_by_language: dict[str, dict[str, CriterionSliceMetrics]] = {
        lang: {} for lang in TARGET_LANGUAGES
    }
    criterion_by_domain: dict[str, dict[str, CriterionSliceMetrics]] = {
        dom: {} for dom in DOMAINS
    }
    criterion_by_lang_dom: dict[str, dict[str, dict[str, CriterionSliceMetrics]]] = {}
    supporting_case_ids: dict[str, list[str]] = {}
    weakest_entries: list[WeakestCriterionEntry] = []
    warnings: list[str] = []

    for cid in criterion_ids:
        overall_counts = _count_slice(records, cid, overall_expected)
        criterion_summary[cid] = CriterionSummaryItem(
            criterion_id=cid,
            criterion_name=_criterion_name(cid),
            total_expected_evaluations=overall_counts["expected_evaluations"],  # type: ignore[arg-type]
            received_evaluations=overall_counts["received_evaluations"],  # type: ignore[arg-type]
            applicable_evaluations=overall_counts["applicable_evaluations"],  # type: ignore[arg-type]
            evaluated_cases=overall_counts["evaluated_cases"],  # type: ignore[arg-type]
            passed_evaluations=overall_counts["passed_evaluations"],  # type: ignore[arg-type]
            failed_evaluations=overall_counts["failed_evaluations"],  # type: ignore[arg-type]
            pending_evaluations=overall_counts["pending_evaluations"],  # type: ignore[arg-type]
            error_evaluations=overall_counts["error_evaluations"],  # type: ignore[arg-type]
            not_applicable_evaluations=overall_counts["not_applicable_evaluations"],  # type: ignore[arg-type]
            missing_evaluations=overall_counts["missing_evaluations"],  # type: ignore[arg-type]
            pass_rate=overall_counts["pass_rate"],  # type: ignore[arg-type]
            coverage_rate=overall_counts["coverage_rate"],  # type: ignore[arg-type]
            evaluation_completion_coverage=overall_counts["evaluation_completion_coverage"],  # type: ignore[arg-type]
        )

        for lang in TARGET_LANGUAGES:
            lang_counts = _count_slice(records_by_lang[lang], cid, None)
            criterion_by_language[lang][cid] = CriterionSliceMetrics(
                criterion_id=cid,
                **lang_counts,  # type: ignore[arg-type]
            )

        for dom in DOMAINS:
            dom_counts = _count_slice(records_by_dom[dom], cid, None)
            criterion_by_domain[dom][cid] = CriterionSliceMetrics(
                criterion_id=cid,
                **dom_counts,  # type: ignore[arg-type]
            )

        criterion_by_lang_dom[cid] = {}
        for lang in TARGET_LANGUAGES:
            criterion_by_lang_dom[cid][lang] = {}
            for dom in DOMAINS:
                cell_counts = _count_slice(records_by_cell[(lang, dom)], cid, None)
                criterion_by_lang_dom[cid][lang][dom] = CriterionSliceMetrics(
                    criterion_id=cid,
                    **cell_counts,  # type: ignore[arg-type]
                )

        failing_recs = [
            rec for rec in records if rec.criterion_statuses.get(cid) == EvaluationStatus.FAIL
        ]
        supporting_case_ids[cid] = [rec.case_id for rec in failing_recs]

        evaluated = int(overall_counts["evaluated_cases"] or 0)
        failed = int(overall_counts["failed_evaluations"] or 0)
        if evaluated > 0 and failed > 0:
            failure_rate = round((failed / evaluated) * 100.0, 2)
            lang_fail_counts = Counter(rec.language for rec in failing_recs)
            dom_fail_counts = Counter(rec.domain for rec in failing_recs)
            small_sample = evaluated < min_sample_size
            if small_sample:
                warnings.append(
                    f"Criterion {cid!r} has a small evaluated sample size ({evaluated} < {min_sample_size})."
                )
            weakest_entries.append(
                WeakestCriterionEntry(
                    criterion_id=cid,
                    criterion_name=_criterion_name(cid),
                    evaluated_cases=evaluated,
                    failed_cases=failed,
                    failure_rate=failure_rate,
                    small_sample_warning=small_sample,
                    languages_most_affected=[
                        lang for lang, _ in lang_fail_counts.most_common()
                    ],
                    domains_most_affected=[
                        dom for dom, _ in dom_fail_counts.most_common()
                    ],
                    failing_case_ids=[rec.case_id for rec in failing_recs],
                )
            )

    weakest_entries.sort(
        key=lambda item: (-item.failure_rate, -item.failed_cases, item.criterion_id)
    )

    # Reconcile criterion totals across language, domain, and 3D slices
    reconciled = True
    for cid in criterion_ids:
        summary_item = criterion_summary[cid]
        for attr in (
            "passed_evaluations",
            "failed_evaluations",
            "pending_evaluations",
            "error_evaluations",
            "not_applicable_evaluations",
            "missing_evaluations",
        ):
            total_val = getattr(summary_item, attr)
            lang_sum = sum(getattr(criterion_by_language[l][cid], attr) for l in TARGET_LANGUAGES)
            dom_sum = sum(getattr(criterion_by_domain[d][cid], attr) for d in DOMAINS)
            cell_sum = sum(
                getattr(criterion_by_lang_dom[cid][l][d], attr)
                for l in TARGET_LANGUAGES
                for d in DOMAINS
            )
            if not (total_val == lang_sum == dom_sum == cell_sum):
                reconciled = False
                raise CriterionAnalysisError(
                    f"Criterion reconciliation failed for {cid!r}.{attr}: "
                    f"total={total_val}, lang_sum={lang_sum}, dom_sum={dom_sum}, cell_sum={cell_sum}"
                )

    semantic_stats = _compute_semantic_statistics(
        records, thresholds_by_criterion=thresholds_by_criterion
    )

    return CriterionAnalysisResult(
        run_id=matrix_result.run_metadata.run_id,
        criterion_summary=criterion_summary,
        criterion_by_language=criterion_by_language,
        criterion_by_domain=criterion_by_domain,
        criterion_by_language_and_domain=criterion_by_lang_dom,
        semantic_score_statistics=semantic_stats,
        weakest_criteria=weakest_entries,
        supporting_case_ids=supporting_case_ids,
        min_sample_size=min_sample_size,
        reconciliation_passed=reconciled,
        warnings=warnings,
    )
