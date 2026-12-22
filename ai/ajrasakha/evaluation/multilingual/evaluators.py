"""Public import surface for Phase 6B deterministic evaluators."""

from .deterministic_evaluators import (
    evaluate_disclaimer,
    evaluate_language_consistency,
    evaluate_retrieval,
    evaluate_retrieval_tool_behavior,
    evaluate_response_language,
    evaluate_terminology,
    evaluate_two_hour_disclaimer,
)


class RetrievalEvaluator:
    def __call__(self, scenario, captured, scenario_expectations=None):
        return evaluate_retrieval(scenario, captured, scenario_expectations)


class ResponseLanguageEvaluator:
    def __call__(self, scenario, captured):
        return evaluate_response_language(scenario, captured)


class DisclaimerEvaluator:
    def __call__(self, scenario, captured, now_ist=None):
        return evaluate_disclaimer(scenario, captured, now_ist=now_ist)


class LanguageConsistencyEvaluator:
    def __call__(self, scenario, captured):
        return evaluate_language_consistency(scenario, captured)


class AgriculturalTerminologyEvaluator:
    def __call__(self, scenario, captured, glossary_path=None):
        if glossary_path is None:
            return evaluate_terminology(scenario, captured)
        return evaluate_terminology(scenario, captured, glossary_path)


__all__ = [
    "RetrievalEvaluator",
    "ResponseLanguageEvaluator",
    "DisclaimerEvaluator",
    "LanguageConsistencyEvaluator",
    "AgriculturalTerminologyEvaluator",
    "evaluate_retrieval",
    "evaluate_retrieval_tool_behavior",
    "evaluate_response_language",
    "evaluate_disclaimer",
    "evaluate_two_hour_disclaimer",
    "evaluate_language_consistency",
    "evaluate_terminology",
]
