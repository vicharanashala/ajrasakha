"""Pydantic schemas for Phase 7A (Input Integration) and Phase 7B (Aggregation Engine)."""

from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, StrictStr, field_validator

from ajrasakha.evaluation.multilingual.schemas import (
    CriterionEvaluation,
    DOMAINS,
    EvaluationEvidence,
    EvaluationStatus,
    TARGET_LANGUAGES,
)


class DuplicatePolicy(str, Enum):
    """Policy for handling duplicate case records during Phase 7A input loading."""

    ERROR = "error"
    DEDUPLICATE_IDENTICAL = "deduplicate_identical"


class NormalizedEvaluationRecord(BaseModel):
    """Normalized Phase 6 evaluation record for Phase 7A/7B processing."""

    model_config = ConfigDict(extra="forbid")

    run_id: StrictStr
    case_id: StrictStr
    scenario_id: StrictStr
    execution_result_id: StrictStr | None = None
    language: StrictStr
    domain: StrictStr
    overall_status: EvaluationStatus
    criterion_results: list[CriterionEvaluation] = Field(default_factory=list)
    criterion_statuses: dict[str, EvaluationStatus] = Field(default_factory=dict)
    criterion_scores: dict[str, float | None] = Field(default_factory=dict)
    criterion_reasons: dict[str, str] = Field(default_factory=dict)
    failure_categories: list[str] = Field(default_factory=list)
    evaluation_evidence: dict[str, list[EvaluationEvidence]] = Field(default_factory=dict)
    execution_status: StrictStr | None = None
    translation_validation_status: StrictStr | None = None
    gdb_verification_status: StrictStr | None = None
    detected_response_language: StrictStr | None = None
    evaluation_mode: StrictStr | None = None
    semantic_enabled: bool = False
    overall_score: float | None = None
    semantic_score: float | None = None
    passed_count: int = 0
    failed_count: int = 0
    pending_count: int = 0
    not_applicable_count: int = 0
    error_count: int = 0
    evaluation_errors: list[str] = Field(default_factory=list)
    evaluation_timestamp: datetime | None = None
    source_location: StrictStr | None = None

    @field_validator("language")
    @classmethod
    def validate_language(cls, value: str) -> str:
        if value not in TARGET_LANGUAGES:
            raise ValueError(f"invalid language {value!r}; expected one of {TARGET_LANGUAGES}")
        return value

    @field_validator("domain")
    @classmethod
    def validate_domain(cls, value: str) -> str:
        if value not in DOMAINS:
            raise ValueError(f"invalid domain {value!r}; expected one of {DOMAINS}")
        return value


class ExpectedCaseSpec(BaseModel):
    """Expected dataset test case specification for coverage comparison."""

    model_config = ConfigDict(extra="forbid")

    case_id: StrictStr
    scenario_id: StrictStr
    language: StrictStr
    domain: StrictStr
    translation_status: StrictStr | None = None
    gdb_verification_status: StrictStr | None = None


class RunMetadata(BaseModel):
    """Run-level metadata extracted from Phase 6 outputs."""

    model_config = ConfigDict(extra="forbid")

    run_id: StrictStr
    evaluation_mode: StrictStr | None = None
    evaluation_timestamp: datetime | None = None
    dataset_version: StrictStr | None = None
    dataset_size: int | None = None
    source_format: StrictStr = "json"
    source_path: StrictStr
    generated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class Phase7AInputBundle(BaseModel):
    """Validated, normalized output of Phase 7A input integration."""

    model_config = ConfigDict(extra="forbid")

    run_metadata: RunMetadata
    records: list[NormalizedEvaluationRecord] = Field(default_factory=list)
    expected_cases: list[ExpectedCaseSpec] = Field(default_factory=list)
    duplicate_policy: DuplicatePolicy = DuplicatePolicy.ERROR
    identical_duplicates_removed: int = 0
    warnings: list[str] = Field(default_factory=list)
    rejected_records_in_source: list[dict[str, Any]] = Field(default_factory=list)


class AggregationBucket(BaseModel):
    """Shared metrics structure for cells, languages, domains, and overall summary."""

    model_config = ConfigDict(extra="forbid")

    expected_cases: int = 0
    received_records: int = 0
    evaluated_cases: int = 0
    passed_cases: int = 0
    failed_cases: int = 0
    pending_cases: int = 0
    error_cases: int = 0
    not_applicable_cases: int = 0
    missing_cases: int = 0
    pass_rate: float | None = None
    coverage_rate: float | None = None
    received_coverage_rate: float | None = None
    evaluation_completion_coverage: float | None = None


class MatrixCell(AggregationBucket):
    """Single (language, domain) cell in the 6 x 5 Language Quality Matrix."""

    language: StrictStr
    domain: StrictStr
    case_ids: list[str] = Field(default_factory=list)
    missing_case_ids: list[str] = Field(default_factory=list)


class LanguageSummary(AggregationBucket):
    """Aggregated performance summary for one target language."""

    language: StrictStr


class DomainSummary(AggregationBucket):
    """Aggregated performance summary for one agricultural domain."""

    domain: StrictStr


class OverallSummary(AggregationBucket):
    """Micro-averaged overall system summary across all records."""

    macro_language_pass_rate: float | None = None
    macro_cell_pass_rate: float | None = None


class CriterionMetrics(BaseModel):
    """Aggregated metrics for a single evaluation criterion."""

    model_config = ConfigDict(extra="forbid")

    criterion_id: StrictStr
    applicable_evaluations: int = 0
    evaluated_cases: int = 0
    passed: int = 0
    failed: int = 0
    pending: int = 0
    error: int = 0
    not_applicable: int = 0
    missing: int = 0
    pass_rate: float | None = None
    coverage_rate: float | None = None


class CriterionAggregation(BaseModel):
    """Criterion-wise aggregation across overall, languages, and domains."""

    model_config = ConfigDict(extra="forbid")

    overall: dict[str, CriterionMetrics] = Field(default_factory=dict)
    by_language: dict[str, dict[str, CriterionMetrics]] = Field(default_factory=dict)
    by_domain: dict[str, dict[str, CriterionMetrics]] = Field(default_factory=dict)


class CaseStatusEntry(BaseModel):
    """Traceability entry for missing, pending, errored, or failed cases."""

    model_config = ConfigDict(extra="forbid")

    case_id: StrictStr
    scenario_id: StrictStr
    language: StrictStr
    domain: StrictStr
    status: StrictStr
    details: dict[str, Any] = Field(default_factory=dict)


class DatasetCoverageSummary(BaseModel):
    """Comparison of received evaluation records against expected dataset."""

    model_config = ConfigDict(extra="forbid")

    expected_cases: int = 0
    received_records: int = 0
    missing_cases: int = 0
    evaluated_cases: int = 0
    pending_cases: int = 0
    error_cases: int = 0
    not_applicable_cases: int = 0
    unexpected_cases: int = 0
    unexpected_case_ids: list[str] = Field(default_factory=list)
    is_partial_run: bool = False


class DataIntegrityReport(BaseModel):
    """Reconciliation checks ensuring matrix totals are mathematically consistent."""

    model_config = ConfigDict(extra="forbid")

    passed: bool
    checks: dict[str, bool] = Field(default_factory=dict)
    errors: list[str] = Field(default_factory=list)


class LanguageQualityMatrixResult(BaseModel):
    """Complete Phase 7B aggregation output ready for Phase 7C-7F reporting."""

    model_config = ConfigDict(extra="forbid")

    run_metadata: RunMetadata
    dataset_coverage: DatasetCoverageSummary
    languages: list[str] = Field(default_factory=lambda: list(TARGET_LANGUAGES))
    domains: list[str] = Field(default_factory=lambda: list(DOMAINS))
    matrix: dict[str, dict[str, MatrixCell]] = Field(default_factory=dict)
    language_summaries: dict[str, LanguageSummary] = Field(default_factory=dict)
    domain_summaries: dict[str, DomainSummary] = Field(default_factory=dict)
    overall_summary: OverallSummary
    criterion_aggregation: CriterionAggregation
    missing_cases: list[CaseStatusEntry] = Field(default_factory=list)
    pending_cases: list[CaseStatusEntry] = Field(default_factory=list)
    error_cases: list[CaseStatusEntry] = Field(default_factory=list)
    failed_cases: list[CaseStatusEntry] = Field(default_factory=list)
    data_integrity: DataIntegrityReport
    warnings: list[str] = Field(default_factory=list)
    normalized_records: list[NormalizedEvaluationRecord] = Field(default_factory=list)
    unexpected_records: list[NormalizedEvaluationRecord] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Phase 7C: Criterion-Level Analysis Schemas
# ---------------------------------------------------------------------------


class CriterionSummaryItem(BaseModel):
    """Detailed criterion-level statistics across the run."""

    model_config = ConfigDict(extra="forbid")

    criterion_id: StrictStr
    criterion_name: StrictStr
    total_expected_evaluations: int | None = None
    received_evaluations: int = 0
    applicable_evaluations: int = 0
    evaluated_cases: int = 0
    passed_evaluations: int = 0
    failed_evaluations: int = 0
    pending_evaluations: int = 0
    error_evaluations: int = 0
    not_applicable_evaluations: int = 0
    missing_evaluations: int = 0
    pass_rate: float | None = None
    coverage_rate: float | None = None
    evaluation_completion_coverage: float | None = None


class CriterionSliceMetrics(BaseModel):
    """Criterion performance within a language, domain, or language-domain slice."""

    model_config = ConfigDict(extra="forbid")

    criterion_id: StrictStr
    expected_evaluations: int | None = None
    received_evaluations: int = 0
    applicable_evaluations: int = 0
    evaluated_cases: int = 0
    passed_evaluations: int = 0
    failed_evaluations: int = 0
    pending_evaluations: int = 0
    error_evaluations: int = 0
    not_applicable_evaluations: int = 0
    missing_evaluations: int = 0
    pass_rate: float | None = None
    coverage_rate: float | None = None
    evaluation_completion_coverage: float | None = None


class SemanticScoreStatistics(BaseModel):
    """Separate numerical score statistics for a semantic evaluation dimension."""

    model_config = ConfigDict(extra="forbid")

    criterion_id: StrictStr
    criterion_name: StrictStr
    configured_threshold: float
    valid_score_count: int = 0
    mean_score: float | None = None
    median_score: float | None = None
    min_score: float | None = None
    max_score: float | None = None
    score_distribution: dict[str, int] = Field(default_factory=dict)
    above_threshold_count: int = 0
    below_threshold_count: int = 0
    pending_score_evaluations: int = 0
    error_score_evaluations: int = 0


class WeakestCriterionEntry(BaseModel):
    """Failure ranking entry for a criterion with sample-size transparency."""

    model_config = ConfigDict(extra="forbid")

    criterion_id: StrictStr
    criterion_name: StrictStr
    evaluated_cases: int = 0
    failed_cases: int = 0
    failure_rate: float
    small_sample_warning: bool = False
    languages_most_affected: list[str] = Field(default_factory=list)
    domains_most_affected: list[str] = Field(default_factory=list)
    failing_case_ids: list[str] = Field(default_factory=list)


class CriterionAnalysisResult(BaseModel):
    """Complete Phase 7C criterion-level analysis output."""

    model_config = ConfigDict(extra="forbid")

    run_id: StrictStr
    criterion_summary: dict[str, CriterionSummaryItem] = Field(default_factory=dict)
    criterion_by_language: dict[str, dict[str, CriterionSliceMetrics]] = Field(default_factory=dict)
    criterion_by_domain: dict[str, dict[str, CriterionSliceMetrics]] = Field(default_factory=dict)
    criterion_by_language_and_domain: dict[str, dict[str, dict[str, CriterionSliceMetrics]]] = Field(
        default_factory=dict
    )
    semantic_score_statistics: dict[str, SemanticScoreStatistics] = Field(default_factory=dict)
    weakest_criteria: list[WeakestCriterionEntry] = Field(default_factory=list)
    supporting_case_ids: dict[str, list[str]] = Field(default_factory=dict)
    min_sample_size: int = 5
    reconciliation_passed: bool = True
    warnings: list[str] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Phase 7D: Failure Analysis Schemas
# ---------------------------------------------------------------------------


class FailureCategory(str, Enum):
    """Canonical failure categories for Phase 7D root-cause classification."""

    RETRIEVAL_MISS = "retrieval_miss"
    PLANNER_MISROUTE = "planner_misroute"
    TRANSLATION_ERROR = "translation_error"
    DISCLAIMER_ERROR = "disclaimer_error"
    CODE_SWITCHING = "code_switching"
    TERMINOLOGY_ERROR = "terminology_error"
    RESPONSE_QUALITY_ERROR = "response_quality_error"
    RUNTIME_ERROR = "runtime_error"
    UNKNOWN = "unknown"


class EvidenceReference(BaseModel):
    """Traceable reference to evaluator evidence for a failed criterion."""

    model_config = ConfigDict(extra="forbid")

    criterion_id: StrictStr
    evaluator_reason: StrictStr
    expected_value: Any = None
    actual_value: Any = None
    evidence_types: list[str] = Field(default_factory=list)
    identified_issues: list[str] = Field(default_factory=list)
    response_excerpts: list[str] = Field(default_factory=list)
    gdb_retrieval_metadata: list[dict[str, Any]] = Field(default_factory=list)
    tool_invocation_metadata: list[dict[str, Any]] = Field(default_factory=list)
    evidence_missing: bool = False


class ClassifiedFailureCase(BaseModel):
    """Structured failure record for one unique failed test case."""

    model_config = ConfigDict(extra="forbid")

    run_id: StrictStr
    case_id: StrictStr
    scenario_id: StrictStr
    language: StrictStr
    domain: StrictStr
    overall_status: EvaluationStatus
    failed_criteria: list[str] = Field(default_factory=list)
    failure_categories: list[FailureCategory] = Field(default_factory=list)
    criterion_scores: dict[str, float | None] = Field(default_factory=dict)
    evaluator_reasons: dict[str, str] = Field(default_factory=dict)
    detected_errors: dict[str, list[str]] = Field(default_factory=dict)
    evidence_references: list[EvidenceReference] = Field(default_factory=list)
    execution_error_details: list[str] = Field(default_factory=list)


class FailureCategorySummary(BaseModel):
    """Distribution metrics for one failure category."""

    model_config = ConfigDict(extra="forbid")

    category: FailureCategory
    total_occurrences: int = 0
    unique_affected_cases: int = 0
    languages_affected: list[str] = Field(default_factory=list)
    domains_affected: list[str] = Field(default_factory=list)
    failed_criteria: list[str] = Field(default_factory=list)
    percentage_of_classified_failures: float | None = None
    case_ids: list[str] = Field(default_factory=list)


class LanguageFailureSummary(BaseModel):
    """Failure distribution for a single target language."""

    model_config = ConfigDict(extra="forbid")

    language: StrictStr
    evaluated_cases: int = 0
    failed_cases: int = 0
    unique_failed_cases: int = 0
    failure_rate: float | None = None
    failure_categories: dict[str, int] = Field(default_factory=dict)
    most_frequently_failing_criteria: list[str] = Field(default_factory=list)
    most_affected_domains: list[str] = Field(default_factory=list)
    failing_case_ids: list[str] = Field(default_factory=list)


class DomainFailureSummary(BaseModel):
    """Failure distribution for a single agricultural domain."""

    model_config = ConfigDict(extra="forbid")

    domain: StrictStr
    evaluated_cases: int = 0
    failed_cases: int = 0
    unique_failed_cases: int = 0
    failure_rate: float | None = None
    failure_categories: dict[str, int] = Field(default_factory=dict)
    most_frequently_failing_criteria: list[str] = Field(default_factory=list)
    affected_languages: list[str] = Field(default_factory=list)
    failing_case_ids: list[str] = Field(default_factory=list)


class CriterionFailureSummary(BaseModel):
    """Failure distribution for a single evaluation criterion."""

    model_config = ConfigDict(extra="forbid")

    criterion_id: StrictStr
    evaluated_cases: int = 0
    failed_occurrences: int = 0
    unique_failed_cases: int = 0
    failure_rate: float | None = None
    failure_categories: dict[str, int] = Field(default_factory=dict)
    affected_languages: list[str] = Field(default_factory=list)
    affected_domains: list[str] = Field(default_factory=list)
    failing_case_ids: list[str] = Field(default_factory=list)


class RecurringFailurePattern(BaseModel):
    """Systemic failure pattern supported by multiple independent cases."""

    model_config = ConfigDict(extra="forbid")

    pattern_id: StrictStr
    pattern_type: StrictStr
    pattern_description: StrictStr
    category: FailureCategory | None = None
    criterion_id: StrictStr | None = None
    scenario_id: StrictStr | None = None
    affected_languages: list[str] = Field(default_factory=list)
    affected_domains: list[str] = Field(default_factory=list)
    unique_case_count: int = 0
    supporting_case_ids: list[str] = Field(default_factory=list)
    evidence_reasons: list[str] = Field(default_factory=list)


class ScenarioCrossLingualComparison(BaseModel):
    """Cross-lingual comparison for one canonical scenario across available languages."""

    model_config = ConfigDict(extra="forbid")

    scenario_id: StrictStr
    domain: StrictStr
    available_languages: list[str] = Field(default_factory=list)
    language_statuses: dict[str, EvaluationStatus] = Field(default_factory=dict)
    passing_languages: list[str] = Field(default_factory=list)
    failing_languages: list[str] = Field(default_factory=list)
    pending_languages: list[str] = Field(default_factory=list)
    error_languages: list[str] = Field(default_factory=list)
    not_applicable_languages: list[str] = Field(default_factory=list)
    missing_languages: list[str] = Field(default_factory=list)
    consistency_status: StrictStr
    inconsistent_criteria: list[str] = Field(default_factory=list)


class ErrorSummary(BaseModel):
    """Runtime/evaluation errors tracked separately from quality failures."""

    model_config = ConfigDict(extra="forbid")

    total_error_cases: int = 0
    error_case_ids: list[str] = Field(default_factory=list)
    by_language: dict[str, int] = Field(default_factory=dict)
    by_domain: dict[str, int] = Field(default_factory=dict)
    error_details: list[dict[str, Any]] = Field(default_factory=list)


class FailureAnalysisResult(BaseModel):
    """Complete Phase 7D failure analysis output ready for Phase 7E reporting."""

    model_config = ConfigDict(extra="forbid")

    run_id: StrictStr
    counting_methodology: StrictStr
    total_evaluated_cases: int = 0
    unique_failed_cases: int = 0
    total_criterion_failure_occurrences: int = 0
    total_category_occurrences: int = 0
    classified_failures: list[ClassifiedFailureCase] = Field(default_factory=list)
    failure_category_summary: dict[str, FailureCategorySummary] = Field(default_factory=dict)
    failure_by_language: dict[str, LanguageFailureSummary] = Field(default_factory=dict)
    failure_by_domain: dict[str, DomainFailureSummary] = Field(default_factory=dict)
    failure_by_criterion: dict[str, CriterionFailureSummary] = Field(default_factory=dict)
    recurring_patterns: list[RecurringFailurePattern] = Field(default_factory=list)
    cross_lingual_comparison: list[ScenarioCrossLingualComparison] = Field(default_factory=list)
    unclassified_failures: list[ClassifiedFailureCase] = Field(default_factory=list)
    error_summary: ErrorSummary
    evidence_references: dict[str, list[EvidenceReference]] = Field(default_factory=dict)
    pending_case_count: int = 0
    not_applicable_case_count: int = 0
    reconciliation_passed: bool = True
    warnings: list[str] = Field(default_factory=list)
