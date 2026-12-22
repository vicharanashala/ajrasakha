"""Phase 7D: Failure Analysis for AjraSakha Project 4."""

from __future__ import annotations

from collections import Counter, defaultdict
from typing import Any

from ajrasakha.evaluation.multilingual.matrix_schemas import (
    ClassifiedFailureCase,
    CriterionFailureSummary,
    DomainFailureSummary,
    ErrorSummary,
    EvidenceReference,
    FailureAnalysisResult,
    FailureCategory,
    FailureCategorySummary,
    LanguageFailureSummary,
    LanguageQualityMatrixResult,
    NormalizedEvaluationRecord,
    RecurringFailurePattern,
    ScenarioCrossLingualComparison,
)
from ajrasakha.evaluation.multilingual.schemas import (
    CriterionEvaluation,
    CriterionId,
    DOMAINS,
    EvaluationStatus,
    TARGET_LANGUAGES,
)

_EXPLICIT_CATEGORY_VALUES = {cat.value: cat for cat in FailureCategory}

_CRITERION_TO_CATEGORY: dict[CriterionId, FailureCategory] = {
    CriterionId.TWO_HOUR_DISCLAIMER: FailureCategory.DISCLAIMER_ERROR,
    CriterionId.LANGUAGE_CONSISTENCY: FailureCategory.CODE_SWITCHING,
    CriterionId.AGRICULTURAL_TERMINOLOGY: FailureCategory.TERMINOLOGY_ERROR,
    CriterionId.RESPONSE_LANGUAGE: FailureCategory.TRANSLATION_ERROR,
    CriterionId.ANSWER_RELEVANCE: FailureCategory.RESPONSE_QUALITY_ERROR,
    CriterionId.FACTUAL_FAITHFULNESS: FailureCategory.RESPONSE_QUALITY_ERROR,
    CriterionId.AGRICULTURAL_CORRECTNESS: FailureCategory.RESPONSE_QUALITY_ERROR,
    CriterionId.COMPLETENESS: FailureCategory.RESPONSE_QUALITY_ERROR,
    CriterionId.PRACTICAL_USEFULNESS_CLARITY: FailureCategory.RESPONSE_QUALITY_ERROR,
}

_MAX_EXCERPT_LEN = 300


class FailureAnalysisError(ValueError):
    """Raised when Phase 7D failure analysis validation or reconciliation fails."""


def _truncate(text: str | None) -> str | None:
    if text is None:
        return None
    cleaned = text.strip()
    if len(cleaned) <= _MAX_EXCERPT_LEN:
        return cleaned
    return cleaned[: _MAX_EXCERPT_LEN - 3] + "..."


def _classify_criterion_failure(crit: CriterionEvaluation) -> list[FailureCategory]:
    """Classify a single failed CriterionEvaluation using structured evidence only."""
    categories: list[FailureCategory] = []

    def _add(cat: FailureCategory) -> None:
        if cat not in categories:
            categories.append(cat)

    # 1. Inspect explicit detected_errors and evidence identified_issue tags
    tags = list(crit.detected_errors) + [
        ev.identified_issue
        for ev in crit.supporting_evidence
        if ev.identified_issue
    ]
    for tag in tags:
        norm = str(tag).strip().lower()
        if norm in _EXPLICIT_CATEGORY_VALUES:
            _add(_EXPLICIT_CATEGORY_VALUES[norm])
        elif norm.startswith("wrong_tool:"):
            _add(FailureCategory.PLANNER_MISROUTE)
        elif norm in {"gdb_retrieval_failed", "contradictory_gdb_metadata", "missing_retrieval"}:
            _add(FailureCategory.RETRIEVAL_MISS)
        elif norm.startswith(("language_mismatch:", "script_mismatch:")) or norm == "incorrect_translation":
            _add(FailureCategory.TRANSLATION_ERROR)
        elif norm.startswith("incorrect_translation:") or norm in {
            "malformed_terminology_requirement",
            "malformed_glossary",
            "malformed_glossary_structure",
        }:
            _add(FailureCategory.TERMINOLOGY_ERROR)
        elif norm == "malformed_disclaimer_requirement":
            _add(FailureCategory.DISCLAIMER_ERROR)
        elif norm in {"live_evaluator_error", "malformed_judge_output", "evaluator_timeout"}:
            _add(FailureCategory.RUNTIME_ERROR)

    if categories:
        return categories

    # If no detected_errors and no supporting_evidence exist, never force a category.
    if not crit.supporting_evidence:
        _add(FailureCategory.UNKNOWN)
        return categories

    # 2. Evidence-backed structured criterion mapping
    ev_types = {ev.evidence_type for ev in crit.supporting_evidence}
    if crit.criterion_id == CriterionId.RETRIEVAL_TOOL_BEHAVIOR:
        has_gdb_failure_evidence = any(
            ev.evidence_type in {"verified_gdb_retrieval", "retrieval_metadata"}
            and (
                bool(ev.identified_issue)
                or (ev.gdb_retrieval_metadata and not ev.gdb_retrieval_metadata.get("retrieved", True))
            )
            for ev in crit.supporting_evidence
        )
        has_tool_mismatch = any(
            bool(ev.tool_invocation_metadata)
            and ev.expected_value is not None
            and ev.actual_value is not None
            and ev.expected_value != ev.actual_value
            for ev in crit.supporting_evidence
        ) or (
            crit.actual_value is not None
            and crit.expected_value is not None
            and crit.actual_value != crit.expected_value
            and "retrieval_metadata" in ev_types
        )
        if has_gdb_failure_evidence:
            _add(FailureCategory.RETRIEVAL_MISS)
        elif has_tool_mismatch:
            _add(FailureCategory.PLANNER_MISROUTE)
        else:
            _add(FailureCategory.UNKNOWN)
        return categories

    if crit.criterion_id == CriterionId.RESPONSE_LANGUAGE:
        has_lang_evidence = any(
            ev.evidence_type in {"response_language_detection", "response_language_expectation", "translation_validation"}
            and (
                (ev.expected_value is not None and ev.actual_value is not None and ev.expected_value != ev.actual_value)
                or bool(ev.identified_issue)
            )
            for ev in crit.supporting_evidence
        )
        _add(FailureCategory.TRANSLATION_ERROR if has_lang_evidence else FailureCategory.UNKNOWN)
        return categories

    mapped = _CRITERION_TO_CATEGORY.get(crit.criterion_id)
    if mapped is not None:
        _add(mapped)
        return categories

    _add(FailureCategory.UNKNOWN)
    return categories


def _build_evidence_reference(crit: CriterionEvaluation) -> EvidenceReference:
    excerpts: list[str] = []
    ev_types: list[str] = []
    issues: list[str] = []
    gdb_meta: list[dict[str, Any]] = []
    tool_meta: list[dict[str, Any]] = []

    for ev in crit.supporting_evidence:
        ev_types.append(ev.evidence_type)
        if ev.response_excerpt:
            truncated = _truncate(ev.response_excerpt)
            if truncated:
                excerpts.append(truncated)
        if ev.identified_issue:
            issues.append(ev.identified_issue)
        if ev.gdb_retrieval_metadata:
            gdb_meta.append(dict(ev.gdb_retrieval_metadata))
        if ev.tool_invocation_metadata:
            tool_meta.append(dict(ev.tool_invocation_metadata))

    return EvidenceReference(
        criterion_id=crit.criterion_id.value,
        evaluator_reason=crit.explanation,
        expected_value=crit.expected_value,
        actual_value=crit.actual_value,
        evidence_types=ev_types,
        identified_issues=issues,
        response_excerpts=excerpts,
        gdb_retrieval_metadata=gdb_meta,
        tool_invocation_metadata=tool_meta,
        evidence_missing=len(crit.supporting_evidence) == 0,
    )


def _detect_recurring_patterns(
    classified_failures: list[ClassifiedFailureCase],
    error_cases: list[NormalizedEvaluationRecord],
    *,
    min_pattern_cases: int,
    min_pattern_languages: int,
    min_pattern_domains: int,
) -> list[RecurringFailurePattern]:
    patterns: list[RecurringFailurePattern] = []

    # 1. Criterion failing across multiple languages
    by_criterion: dict[str, list[ClassifiedFailureCase]] = defaultdict(list)
    for cf in classified_failures:
        for cid in cf.failed_criteria:
            by_criterion[cid].append(cf)
    for cid, cases in sorted(by_criterion.items()):
        langs = sorted({c.language for c in cases})
        doms = sorted({c.domain for c in cases})
        if len(cases) >= min_pattern_cases and len(langs) >= min_pattern_languages and len(doms) >= min_pattern_domains:
            patterns.append(
                RecurringFailurePattern(
                    pattern_id=f"criterion_cross_language:{cid}",
                    pattern_type="criterion_cross_language",
                    pattern_description=f"Criterion '{cid}' failed across {len(langs)} languages ({len(cases)} cases).",
                    criterion_id=cid,
                    affected_languages=langs,
                    affected_domains=doms,
                    unique_case_count=len(cases),
                    supporting_case_ids=[c.case_id for c in cases],
                    evidence_reasons=[
                        c.evaluator_reasons[cid]
                        for c in cases
                        if cid in c.evaluator_reasons
                    ][:5],
                )
            )

    # 2. Language + FailureCategory repeated failures
    by_lang_cat: dict[tuple[str, FailureCategory], list[ClassifiedFailureCase]] = defaultdict(list)
    for cf in classified_failures:
        for cat in cf.failure_categories:
            by_lang_cat[(cf.language, cat)].append(cf)
    for (lang, cat), cases in sorted(by_lang_cat.items(), key=lambda x: (x[0][0], x[0][1].value)):
        if len(cases) >= min_pattern_cases:
            patterns.append(
                RecurringFailurePattern(
                    pattern_id=f"language_category:{lang}:{cat.value}",
                    pattern_type="language_category",
                    pattern_description=f"Language '{lang}' experienced {len(cases)} '{cat.value}' failures.",
                    category=cat,
                    affected_languages=[lang],
                    affected_domains=sorted({c.domain for c in cases}),
                    unique_case_count=len(cases),
                    supporting_case_ids=[c.case_id for c in cases],
                    evidence_reasons=[
                        next(iter(c.evaluator_reasons.values()), "")
                        for c in cases
                        if c.evaluator_reasons
                    ][:5],
                )
            )

    # 3. Domain + FailureCategory repeated failures
    by_dom_cat: dict[tuple[str, FailureCategory], list[ClassifiedFailureCase]] = defaultdict(list)
    for cf in classified_failures:
        for cat in cf.failure_categories:
            by_dom_cat[(cf.domain, cat)].append(cf)
    for (dom, cat), cases in sorted(by_dom_cat.items(), key=lambda x: (x[0][0], x[0][1].value)):
        if len(cases) >= min_pattern_cases:
            patterns.append(
                RecurringFailurePattern(
                    pattern_id=f"domain_category:{dom}:{cat.value}",
                    pattern_type="domain_category",
                    pattern_description=f"Domain '{dom}' experienced {len(cases)} '{cat.value}' failures.",
                    category=cat,
                    affected_languages=sorted({c.language for c in cases}),
                    affected_domains=[dom],
                    unique_case_count=len(cases),
                    supporting_case_ids=[c.case_id for c in cases],
                    evidence_reasons=[
                        next(iter(c.evaluator_reasons.values()), "")
                        for c in cases
                        if c.evaluator_reasons
                    ][:5],
                )
            )

    # 4. Scenario failing across multiple language variants
    by_scenario: dict[str, list[ClassifiedFailureCase]] = defaultdict(list)
    for cf in classified_failures:
        by_scenario[cf.scenario_id].append(cf)
    for sid, cases in sorted(by_scenario.items()):
        langs = sorted({c.language for c in cases})
        if len(cases) >= min_pattern_cases and len(langs) >= min_pattern_languages:
            patterns.append(
                RecurringFailurePattern(
                    pattern_id=f"scenario_multi_language:{sid}",
                    pattern_type="scenario_multi_language",
                    pattern_description=f"Scenario '{sid}' failed across {len(langs)} language variants.",
                    scenario_id=sid,
                    affected_languages=langs,
                    affected_domains=sorted({c.domain for c in cases}),
                    unique_case_count=len(cases),
                    supporting_case_ids=[c.case_id for c in cases],
                    evidence_reasons=[
                        next(iter(c.evaluator_reasons.values()), "")
                        for c in cases
                        if c.evaluator_reasons
                    ][:5],
                )
            )

    # 5. Runtime error cluster
    if len(error_cases) >= min_pattern_cases:
        patterns.append(
            RecurringFailurePattern(
                pattern_id="runtime_error_cluster",
                pattern_type="runtime_error_cluster",
                pattern_description=f"{len(error_cases)} cases encountered runtime/evaluation errors.",
                category=FailureCategory.RUNTIME_ERROR,
                affected_languages=sorted({r.language for r in error_cases}),
                affected_domains=sorted({r.domain for r in error_cases}),
                unique_case_count=len(error_cases),
                supporting_case_ids=[r.case_id for r in error_cases],
                evidence_reasons=[
                    err
                    for r in error_cases
                    for err in r.evaluation_errors
                ][:5],
            )
        )

    return patterns


def _build_cross_lingual_comparisons(
    records: list[NormalizedEvaluationRecord],
) -> list[ScenarioCrossLingualComparison]:
    by_scenario: dict[str, list[NormalizedEvaluationRecord]] = defaultdict(list)
    for rec in records:
        by_scenario[rec.scenario_id].append(rec)

    comparisons: list[ScenarioCrossLingualComparison] = []
    for sid in sorted(by_scenario):
        recs = by_scenario[sid]
        domains_found = {r.domain for r in recs}
        if len(domains_found) > 1:
            raise FailureAnalysisError(
                f"Inconsistent domains for scenario_id={sid!r}: {sorted(domains_found)}"
            )
        domain = recs[0].domain
        lang_map: dict[str, NormalizedEvaluationRecord] = {}
        for r in recs:
            if r.language in lang_map:
                raise FailureAnalysisError(
                    f"Duplicate (scenario_id, language) entry ({sid!r}, {r.language!r}) "
                    "in cross-lingual comparison"
                )
            lang_map[r.language] = r
        available_langs = [l for l in TARGET_LANGUAGES if l in lang_map]
        missing_langs = [l for l in TARGET_LANGUAGES if l not in lang_map]
        language_statuses = {l: lang_map[l].overall_status for l in available_langs}

        passing = [l for l in available_langs if language_statuses[l] == EvaluationStatus.PASS]
        failing = [l for l in available_langs if language_statuses[l] == EvaluationStatus.FAIL]
        pending = [l for l in available_langs if language_statuses[l] == EvaluationStatus.PENDING]
        errored = [l for l in available_langs if language_statuses[l] == EvaluationStatus.ERROR]
        na = [l for l in available_langs if language_statuses[l] == EvaluationStatus.NOT_APPLICABLE]

        if passing and failing:
            consistency = "inconsistent"
        elif passing and not failing:
            consistency = "all_passing"
        elif failing and not passing:
            consistency = "all_failing"
        else:
            consistency = "no_completed_evaluations"

        crit_pass: set[str] = set()
        crit_fail: set[str] = set()
        for r in recs:
            for cid, st in r.criterion_statuses.items():
                if st == EvaluationStatus.PASS:
                    crit_pass.add(cid)
                elif st == EvaluationStatus.FAIL:
                    crit_fail.add(cid)
        inconsistent_criteria = sorted(crit_pass & crit_fail)

        comparisons.append(
            ScenarioCrossLingualComparison(
                scenario_id=sid,
                domain=domain,
                available_languages=available_langs,
                language_statuses=language_statuses,
                passing_languages=passing,
                failing_languages=failing,
                pending_languages=pending,
                error_languages=errored,
                not_applicable_languages=na,
                missing_languages=missing_langs,
                consistency_status=consistency,
                inconsistent_criteria=inconsistent_criteria,
            )
        )
    return comparisons


def analyze_failures(
    matrix_result: LanguageQualityMatrixResult,
    *,
    min_pattern_cases: int = 2,
    min_pattern_languages: int = 2,
    min_pattern_domains: int = 1,
) -> FailureAnalysisResult:
    """Perform Phase 7D failure classification, distribution, and pattern analysis."""
    if min_pattern_cases < 2:
        raise FailureAnalysisError("min_pattern_cases must be at least 2")
    if min_pattern_languages < 1:
        raise FailureAnalysisError("min_pattern_languages must be at least 1")
    if min_pattern_domains < 1:
        raise FailureAnalysisError("min_pattern_domains must be at least 1")

    records = list(matrix_result.normalized_records)
    seen_case_ids: set[str] = set()
    valid_criterion_ids = {c.value for c in CriterionId}
    for rec in records:
        if rec.case_id in seen_case_ids:
            raise FailureAnalysisError(f"Duplicate case_id detected in failure analysis: {rec.case_id!r}")
        seen_case_ids.add(rec.case_id)
        if rec.language not in TARGET_LANGUAGES:
            raise FailureAnalysisError(f"Invalid language {rec.language!r} for case {rec.case_id!r}")
        if rec.domain not in DOMAINS:
            raise FailureAnalysisError(f"Invalid domain {rec.domain!r} for case {rec.case_id!r}")
        for cid in rec.criterion_statuses:
            if cid not in valid_criterion_ids:
                raise FailureAnalysisError(f"Invalid criterion_id {cid!r} for case {rec.case_id!r}")

    classified_failures: list[ClassifiedFailureCase] = []
    unclassified_failures: list[ClassifiedFailureCase] = []
    evidence_references: dict[str, list[EvidenceReference]] = {}
    warnings: list[str] = []

    category_occurrences: Counter[FailureCategory] = Counter()
    category_cases: dict[FailureCategory, set[str]] = defaultdict(set)
    category_langs: dict[FailureCategory, set[str]] = defaultdict(set)
    category_doms: dict[FailureCategory, set[str]] = defaultdict(set)
    category_criteria: dict[FailureCategory, set[str]] = defaultdict(set)

    criterion_fail_occurrences: Counter[str] = Counter()
    criterion_fail_cases: dict[str, set[str]] = defaultdict(set)
    criterion_fail_cats: dict[str, Counter[str]] = defaultdict(Counter)
    criterion_fail_langs: dict[str, set[str]] = defaultdict(set)
    criterion_fail_doms: dict[str, set[str]] = defaultdict(set)

    total_criterion_failures = 0

    for rec in records:
        if rec.overall_status != EvaluationStatus.FAIL:
            continue

        failed_crits = [
            c for c in rec.criterion_results if c.status == EvaluationStatus.FAIL
        ]
        failed_crit_ids = [c.criterion_id.value for c in failed_crits]
        total_criterion_failures += len(failed_crit_ids)

        case_categories: list[FailureCategory] = []
        case_reasons: dict[str, str] = {}
        case_scores: dict[str, float | None] = {}
        case_refs: list[EvidenceReference] = []

        for crit in failed_crits:
            cid = crit.criterion_id.value
            case_reasons[cid] = crit.explanation
            case_scores[cid] = crit.score
            ref = _build_evidence_reference(crit)
            case_refs.append(ref)
            if ref.evidence_missing:
                warnings.append(
                    f"Missing supporting evidence for failed criterion {cid!r} in case {rec.case_id!r}."
                )

            crit_cats = _classify_criterion_failure(crit)
            criterion_fail_occurrences[cid] += 1
            criterion_fail_cases[cid].add(rec.case_id)
            criterion_fail_langs[cid].add(rec.language)
            criterion_fail_doms[cid].add(rec.domain)

            for cat in crit_cats:
                if cat not in case_categories:
                    case_categories.append(cat)
                criterion_fail_cats[cid][cat.value] += 1
                category_occurrences[cat] += 1
                category_cases[cat].add(rec.case_id)
                category_langs[cat].add(rec.language)
                category_doms[cat].add(rec.domain)
                category_criteria[cat].add(cid)

        if not failed_crits:
            case_categories = [FailureCategory.UNKNOWN]
            category_occurrences[FailureCategory.UNKNOWN] += 1
            category_cases[FailureCategory.UNKNOWN].add(rec.case_id)
            category_langs[FailureCategory.UNKNOWN].add(rec.language)
            category_doms[FailureCategory.UNKNOWN].add(rec.domain)
            warnings.append(
                f"Failed case {rec.case_id!r} has no failed criterion_results; classified as 'unknown'."
            )

        cf = ClassifiedFailureCase(
            run_id=rec.run_id,
            case_id=rec.case_id,
            scenario_id=rec.scenario_id,
            language=rec.language,
            domain=rec.domain,
            overall_status=rec.overall_status,
            failed_criteria=failed_crit_ids,
            failure_categories=case_categories,
            criterion_scores=case_scores,
            evaluator_reasons=case_reasons,
            detected_errors={c.criterion_id.value: list(c.detected_errors) for c in failed_crits if c.detected_errors},
            evidence_references=case_refs,
            execution_error_details=list(rec.evaluation_errors),
        )
        classified_failures.append(cf)
        evidence_references[rec.case_id] = case_refs
        if FailureCategory.UNKNOWN in case_categories:
            unclassified_failures.append(cf)

    total_category_occ = sum(category_occurrences.values())
    failure_category_summary: dict[str, FailureCategorySummary] = {}
    for cat, occ in sorted(
        category_occurrences.items(),
        key=lambda item: (-item[1], item[0].value),
    ):
        pct = (
            round((occ / total_category_occ) * 100.0, 2)
            if total_category_occ > 0
            else None
        )
        failure_category_summary[cat.value] = FailureCategorySummary(
            category=cat,
            total_occurrences=occ,
            unique_affected_cases=len(category_cases[cat]),
            languages_affected=sorted(category_langs[cat]),
            domains_affected=sorted(category_doms[cat]),
            failed_criteria=sorted(category_criteria[cat]),
            percentage_of_classified_failures=pct,
            case_ids=sorted(category_cases[cat]),
        )

    failure_by_language: dict[str, LanguageFailureSummary] = {}
    for lang in TARGET_LANGUAGES:
        lang_bucket = matrix_result.language_summaries[lang]
        lang_failures = [cf for cf in classified_failures if cf.language == lang]
        cat_counts: Counter[str] = Counter()
        crit_counts: Counter[str] = Counter()
        dom_counts: Counter[str] = Counter()
        for cf in lang_failures:
            for cat in cf.failure_categories:
                cat_counts[cat.value] += 1
            for cid in cf.failed_criteria:
                crit_counts[cid] += 1
            dom_counts[cf.domain] += 1
        evaluated = lang_bucket.evaluated_cases
        failed_count = len(lang_failures)
        failure_by_language[lang] = LanguageFailureSummary(
            language=lang,
            evaluated_cases=evaluated,
            failed_cases=failed_count,
            unique_failed_cases=failed_count,
            failure_rate=round((failed_count / evaluated) * 100.0, 2) if evaluated > 0 else None,
            failure_categories=dict(cat_counts),
            most_frequently_failing_criteria=[c for c, _ in crit_counts.most_common()],
            most_affected_domains=[d for d, _ in dom_counts.most_common()],
            failing_case_ids=[cf.case_id for cf in lang_failures],
        )

    failure_by_domain: dict[str, DomainFailureSummary] = {}
    for dom in DOMAINS:
        dom_bucket = matrix_result.domain_summaries[dom]
        dom_failures = [cf for cf in classified_failures if cf.domain == dom]
        cat_counts = Counter()
        crit_counts = Counter()
        lang_counts: Counter[str] = Counter()
        for cf in dom_failures:
            for cat in cf.failure_categories:
                cat_counts[cat.value] += 1
            for cid in cf.failed_criteria:
                crit_counts[cid] += 1
            lang_counts[cf.language] += 1
        evaluated = dom_bucket.evaluated_cases
        failed_count = len(dom_failures)
        failure_by_domain[dom] = DomainFailureSummary(
            domain=dom,
            evaluated_cases=evaluated,
            failed_cases=failed_count,
            unique_failed_cases=failed_count,
            failure_rate=round((failed_count / evaluated) * 100.0, 2) if evaluated > 0 else None,
            failure_categories=dict(cat_counts),
            most_frequently_failing_criteria=[c for c, _ in crit_counts.most_common()],
            affected_languages=[l for l, _ in lang_counts.most_common()],
            failing_case_ids=[cf.case_id for cf in dom_failures],
        )

    failure_by_criterion: dict[str, CriterionFailureSummary] = {}
    for crit_id_enum in CriterionId:
        cid = crit_id_enum.value
        crit_metrics = matrix_result.criterion_aggregation.overall.get(cid)
        evaluated = crit_metrics.evaluated_cases if crit_metrics else 0
        occ = criterion_fail_occurrences.get(cid, 0)
        failure_by_criterion[cid] = CriterionFailureSummary(
            criterion_id=cid,
            evaluated_cases=evaluated,
            failed_occurrences=occ,
            unique_failed_cases=len(criterion_fail_cases[cid]),
            failure_rate=round((occ / evaluated) * 100.0, 2) if evaluated > 0 else None,
            failure_categories=dict(criterion_fail_cats[cid]),
            affected_languages=sorted(criterion_fail_langs[cid]),
            affected_domains=sorted(criterion_fail_doms[cid]),
            failing_case_ids=sorted(criterion_fail_cases[cid]),
        )

    error_records = [r for r in records if r.overall_status == EvaluationStatus.ERROR]
    error_summary = ErrorSummary(
        total_error_cases=len(error_records),
        error_case_ids=[r.case_id for r in error_records],
        by_language=dict(Counter(r.language for r in error_records)),
        by_domain=dict(Counter(r.domain for r in error_records)),
        error_details=[
            {
                "case_id": r.case_id,
                "scenario_id": r.scenario_id,
                "language": r.language,
                "domain": r.domain,
                "evaluation_errors": r.evaluation_errors,
            }
            for r in error_records
        ],
    )

    recurring_patterns = _detect_recurring_patterns(
        classified_failures,
        error_records,
        min_pattern_cases=min_pattern_cases,
        min_pattern_languages=min_pattern_languages,
        min_pattern_domains=min_pattern_domains,
    )
    cross_lingual_comparison = _build_cross_lingual_comparisons(records)

    # Reconciliation checks
    reconciled = (
        len(classified_failures) == matrix_result.overall_summary.failed_cases
        and sum(s.failed_cases for s in failure_by_language.values()) == len(classified_failures)
        and sum(s.failed_cases for s in failure_by_domain.values()) == len(classified_failures)
        and error_summary.total_error_cases == matrix_result.overall_summary.error_cases
    )
    if not reconciled:
        raise FailureAnalysisError(
            "Failure analysis reconciliation failed against Phase 7B matrix totals."
        )

    methodology = (
        "unique_failed_cases counts unique case_ids with overall_status=FAIL; "
        "total_criterion_failure_occurrences counts individual FAIL criteria across failed cases; "
        "total_category_occurrences counts category classifications across failed criteria "
        "(percentage_of_classified_failures = category_occurrences / total_category_occurrences * 100). "
        "PENDING, ERROR, NOT_APPLICABLE, and MISSING cases are excluded from quality failure counts."
    )

    return FailureAnalysisResult(
        run_id=matrix_result.run_metadata.run_id,
        counting_methodology=methodology,
        total_evaluated_cases=matrix_result.overall_summary.evaluated_cases,
        unique_failed_cases=len(classified_failures),
        total_criterion_failure_occurrences=total_criterion_failures,
        total_category_occurrences=total_category_occ,
        classified_failures=classified_failures,
        failure_category_summary=failure_category_summary,
        failure_by_language=failure_by_language,
        failure_by_domain=failure_by_domain,
        failure_by_criterion=failure_by_criterion,
        recurring_patterns=recurring_patterns,
        cross_lingual_comparison=cross_lingual_comparison,
        unclassified_failures=unclassified_failures,
        error_summary=error_summary,
        evidence_references=evidence_references,
        pending_case_count=matrix_result.overall_summary.pending_cases,
        not_applicable_case_count=matrix_result.overall_summary.not_applicable_cases,
        reconciliation_passed=reconciled,
        warnings=warnings,
    )
