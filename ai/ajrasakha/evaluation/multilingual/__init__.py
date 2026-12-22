"""Multilingual evaluation suite (AjraSakha Project 4)."""

from .evaluation_orchestrator import EvaluationMode, EvaluationOrchestrator
from .schemas import ResponseEvaluation, CriterionEvaluation, EvaluationStatus
from .semantic_evaluator import SemanticEvaluator, SemanticMode, evaluate_semantic
from .evaluation_output import (
    EvaluationOutputError,
    EvaluationOutputWriter,
    build_evaluation_csv,
    build_evaluation_json,
    build_evaluation_summary,
)
from .matrix import (
    MatrixAggregationError,
    aggregate_language_quality_matrix,
    build_matrix_from_run,
)
from .criterion_analysis import CriterionAnalysisError, analyze_criteria
from .failure_analysis import FailureAnalysisError, analyze_failures
from .matrix_input import MatrixInputError, load_phase6_run
from .matrix_report import (
    MatrixReportError,
    build_evidence_report,
    build_matrix_csv_reports,
    build_matrix_json_report,
    build_matrix_markdown_report,
    build_report_metadata,
    generate_matrix_reports,
    generate_matrix_reports_from_run,
)
from .matrix_schemas import (
    CriterionAnalysisResult,
    DuplicatePolicy,
    FailureAnalysisResult,
    FailureCategory,
    LanguageQualityMatrixResult,
)
