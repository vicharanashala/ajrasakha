"""Phase 6D evaluation orchestrator."""

from __future__ import annotations

from enum import Enum
from typing import Any, Iterable, Mapping, Optional

from ajrasakha.evaluation.multilingual.deepeval_judge import DeepEvalConfig
from ajrasakha.evaluation.multilingual.deterministic_evaluators import (
    evaluate_disclaimer,
    evaluate_language_consistency,
    evaluate_retrieval,
    evaluate_response_language,
    evaluate_terminology,
)
from ajrasakha.evaluation.multilingual.schemas import (
    CriterionEvaluation,
    CriterionId,
    EvaluationStatus,
    ResponseEvaluation,
)
from ajrasakha.evaluation.multilingual.semantic_evaluator import (
    SemanticThresholds,
    evaluate_semantic,
)


class EvaluationMode(str, Enum):
    DETERMINISTIC_ONLY = "deterministic_only"
    SEMANTIC_REPLAY = "semantic_replay"
    SEMANTIC_LIVE = "semantic_live"
    DETERMINISTIC = "deterministic_only"
    REPLAY = "semantic_replay"
    LIVE = "semantic_live"


def _mapping(value: Any) -> dict[str, Any]:
    if isinstance(value, Mapping):
        return dict(value)
    if value is None:
        return {}
    if hasattr(value, "model_dump"):
        return value.model_dump(mode="json")
    return vars(value) if hasattr(value, "__dict__") else {}


def _text(value: Any) -> str:
    return str(value or "").strip()


def _error_result(
    criterion_id: CriterionId,
    evaluator_name: str,
    exc: BaseException,
) -> CriterionEvaluation:
    return CriterionEvaluation(
        criterion_id=criterion_id,
        status=EvaluationStatus.ERROR,
        passed=None,
        explanation=f"{evaluator_name} failed safely: {type(exc).__name__}: {exc}",
        detected_errors=[f"{type(exc).__name__}: {exc}"],
        evaluator_name=evaluator_name,
    )


def _mean_score(results: Iterable[CriterionEvaluation]) -> float | None:
    scores = [
        r.score
        for r in results
        if r.status == EvaluationStatus.PASS and r.score is not None
    ]
    if not scores:
        return None
    return round(sum(scores) / len(scores), 6)


def _resolve_expectations(scenario: Mapping[str, Any], expectations: Any) -> dict[str, Any]:
    resolved = _mapping(expectations)
    if resolved:
        return resolved
    for key in ("expectations", "scenario_expectations", "expected_results"):
        nested = scenario.get(key)
        if isinstance(nested, Mapping):
            return dict(nested)
    return {}


def build_evaluation_case(
    scenario: Any,
    captured: Any,
    expectations: Any = None,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    scenario_map = _mapping(scenario)
    captured_map = _mapping(captured)
    expectation_map = _resolve_expectations(scenario_map, expectations)

    case = dict(scenario_map)
    case.update(expectation_map)
    case.setdefault("scenario_id", captured_map.get("scenario_id"))
    case.setdefault("case_id", captured_map.get("test_case_id") or captured_map.get("case_id"))
    case.setdefault("domain", captured_map.get("domain"))
    case.setdefault("language", captured_map.get("language"))
    case.setdefault("script_language", captured_map.get("script_language"))
    case.setdefault("original_query", captured_map.get("original_query"))
    case.setdefault("query_text", captured_map.get("translated_query") or captured_map.get("original_query"))
    case.setdefault("expected_component", captured_map.get("expected_component"))
    case.setdefault("scenario_type", captured_map.get("expected_coverage"))
    case.setdefault("terminology_validation_required", expectation_map.get("terminology_validation_required"))
    case.setdefault("relevant_terminology", expectation_map.get("relevant_terminology", []))

    record = dict(captured_map)
    record.setdefault("final_answer_text", captured_map.get("response_text"))
    record.setdefault("query_text", case.get("query_text"))
    actual_language = (
        captured_map.get("detected_language")
        or captured_map.get("detected_response_language")
        or captured_map.get("vocal_language")
        or captured_map.get("response_language")
    )
    record.setdefault("vocal_language", actual_language)
    record.setdefault("script_language", captured_map.get("script_language"))
    tools_used = captured_map.get("tools_used")
    if not isinstance(tools_used, list):
        tools_used = []
    if captured_map.get("component_used"):
        component = captured_map["component_used"]
        if component not in tools_used:
            tools_used = [*tools_used, component]
    record.setdefault("tools_used", tools_used)

    return case, record, expectation_map


def evaluate_response(
    scenario: Any,
    captured: Any,
    *,
    scenario_expectations: Any = None,
    mode: str | EvaluationMode = EvaluationMode.DETERMINISTIC_ONLY,
    confirm_live: bool = False,
    replay_fixtures: Any = None,
    semantic_fixtures: Any = None,
    deepeval_config: Optional[DeepEvalConfig] = None,
    deepeval_components: Optional[dict[str, Any]] = None,
    glossary_entries: Optional[list[dict[str, Any]]] = None,
    glossary_path: Optional[str] = None,
    thresholds: Optional[SemanticThresholds] = None,
) -> ResponseEvaluation:
    """Run all applicable deterministic and optional semantic criteria."""
    mode_value = mode.value if isinstance(mode, EvaluationMode) else str(mode).strip().lower()
    aliases = {
        "deterministic": "deterministic_only",
        "replay": "semantic_replay",
        "live": "semantic_live",
    }
    mode_value = aliases.get(mode_value, mode_value)
    if mode_value not in {
        "deterministic_only",
        "deterministic",
        "semantic_replay",
        "replay",
        "semantic_live",
        "live",
    }:
        raise ValueError(
            "mode must be deterministic_only, semantic_replay, or semantic_live"
        )

    case, record, expectations = build_evaluation_case(
        scenario,
        captured,
        scenario_expectations,
    )
    results: list[CriterionEvaluation] = []
    evaluation_errors: list[str] = []

    deterministic_jobs = (
        (
            CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
            "deterministic_retrieval_evaluator",
            lambda: evaluate_retrieval(case, record, expectations),
        ),
        (
            CriterionId.RESPONSE_LANGUAGE,
            "deterministic_response_language_evaluator",
            lambda: evaluate_response_language(case, record),
        ),
        (
            CriterionId.TWO_HOUR_DISCLAIMER,
            "deterministic_disclaimer_evaluator",
            lambda: evaluate_disclaimer(case, record),
        ),
        (
            CriterionId.LANGUAGE_CONSISTENCY,
            "deterministic_language_consistency_evaluator",
            lambda: evaluate_language_consistency(case, record),
        ),
        (
            CriterionId.AGRICULTURAL_TERMINOLOGY,
            "deterministic_terminology_evaluator",
            lambda: (
                evaluate_terminology(case, record, glossary_path)
                if glossary_path
                else evaluate_terminology(case, record)
            ),
        ),
    )

    for criterion_id, evaluator_name, job in deterministic_jobs:
        try:
            result = job()
            if not isinstance(result, CriterionEvaluation):
                raise TypeError(
                    f"{evaluator_name} returned {type(result).__name__}, "
                    "expected CriterionEvaluation"
                )
            if result.criterion_id != criterion_id:
                raise ValueError(
                    f"{evaluator_name} returned criterion "
                    f"{result.criterion_id.value}, expected {criterion_id.value}"
                )
            results.append(result)
        except Exception as exc:
            result = _error_result(criterion_id, evaluator_name, exc)
            results.append(result)
            evaluation_errors.append(result.explanation)

    semantic_enabled = mode_value in {"semantic_replay", "replay", "semantic_live", "live"}
    if semantic_enabled:
        semantic_mode = "live" if mode_value in {"semantic_live", "live"} else "replay"
        try:
            semantic_results = evaluate_semantic(
                case,
                record,
                mode=semantic_mode,
                confirm_live=confirm_live,
                replay_fixtures=replay_fixtures,
                semantic_fixtures=semantic_fixtures,
                deepeval_config=deepeval_config,
                deepeval_components=deepeval_components,
                glossary_entries=glossary_entries,
                thresholds=thresholds,
            )
            for result in semantic_results:
                if not isinstance(result, CriterionEvaluation):
                    raise TypeError("semantic evaluator returned an invalid result")
                results.append(result)
        except Exception as exc:
            for criterion_id in (
                CriterionId.ANSWER_RELEVANCE,
                CriterionId.FACTUAL_FAITHFULNESS,
                CriterionId.AGRICULTURAL_CORRECTNESS,
                CriterionId.COMPLETENESS,
                CriterionId.PRACTICAL_USEFULNESS_CLARITY,
            ):
                result = _error_result(
                    criterion_id,
                    "deepeval_semantic_evaluator",
                    exc,
                )
                results.append(result)
                evaluation_errors.append(result.explanation)

    counts = {
        "passed": sum(r.status == EvaluationStatus.PASS for r in results),
        "failed": sum(r.status == EvaluationStatus.FAIL for r in results),
        "pending": sum(r.status == EvaluationStatus.PENDING for r in results),
        "not_applicable": sum(r.status == EvaluationStatus.NOT_APPLICABLE for r in results),
        "error": sum(r.status == EvaluationStatus.ERROR for r in results),
    }
    if len(results) != len({r.criterion_id for r in results}):
        raise ValueError("orchestrator produced duplicate criterion results")

    deterministic_ids = {
        CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
        CriterionId.RESPONSE_LANGUAGE,
        CriterionId.TWO_HOUR_DISCLAIMER,
        CriterionId.LANGUAGE_CONSISTENCY,
        CriterionId.AGRICULTURAL_TERMINOLOGY,
    }
    semantic_ids = {
        CriterionId.ANSWER_RELEVANCE,
        CriterionId.FACTUAL_FAITHFULNESS,
        CriterionId.AGRICULTURAL_CORRECTNESS,
        CriterionId.COMPLETENESS,
        CriterionId.PRACTICAL_USEFULNESS_CLARITY,
    }
    present_ids = {r.criterion_id for r in results}
    missing_deterministic = deterministic_ids - present_ids
    unexpected_ids = present_ids - deterministic_ids - (semantic_ids if semantic_enabled else set())
    missing_semantic = semantic_ids - present_ids if semantic_enabled else set()
    if missing_deterministic or missing_semantic or unexpected_ids:
        raise ValueError(
            "incomplete or unexpected orchestrated criteria: "
            f"missing_deterministic={sorted(i.value for i in missing_deterministic)}, "
            f"missing_semantic={sorted(i.value for i in missing_semantic)}, "
            f"unexpected={sorted(i.value for i in unexpected_ids)}"
        )

    if counts["error"]:
        overall = EvaluationStatus.ERROR
    elif counts["failed"]:
        overall = EvaluationStatus.FAIL
    elif counts["pending"]:
        overall = EvaluationStatus.PENDING
    else:
        applicable = [
            r for r in results
            if r.status not in {EvaluationStatus.NOT_APPLICABLE, EvaluationStatus.PENDING}
        ]
        overall = (
            EvaluationStatus.PASS
            if applicable and all(r.status == EvaluationStatus.PASS for r in applicable)
            else EvaluationStatus.NOT_APPLICABLE
        )

    criterion_errors = [
        r.explanation
        for r in results
        if r.status == EvaluationStatus.ERROR
    ]
    for error in criterion_errors:
        if error not in evaluation_errors:
            evaluation_errors.append(error)

    semantic_ids = {
        CriterionId.ANSWER_RELEVANCE,
        CriterionId.FACTUAL_FAITHFULNESS,
        CriterionId.AGRICULTURAL_CORRECTNESS,
        CriterionId.COMPLETENESS,
        CriterionId.PRACTICAL_USEFULNESS_CLARITY,
    }
    semantic_results = [r for r in results if r.criterion_id in semantic_ids]
    semantic_successful = (
        semantic_enabled
        and all(r.status == EvaluationStatus.PASS for r in semantic_results)
    )
    semantic_score = _mean_score(semantic_results) if semantic_successful else None

    all_applicable_pass = all(
        r.status in {EvaluationStatus.PASS, EvaluationStatus.NOT_APPLICABLE}
        for r in results
    )
    overall_score = _mean_score(results) if all_applicable_pass else None

    return ResponseEvaluation(
        scenario_id=_text(case.get("scenario_id")) or "unknown",
        execution_result_id=(
            _text(record.get("test_case_id"))
            or _text(record.get("case_id"))
            or None
        ),
        domain=_text(case.get("domain")) or "Unknown",
        expected_response_language=_text(
            case.get("expected_response_language")
            or case.get("language")
        ) or "English",
        detected_response_language=_text(
            record.get("detected_language")
            or record.get("detected_response_language")
            or record.get("response_language")
            or record.get("vocal_language")
        ) or None,
        criterion_results=results,
        overall_status=overall,
        passed_count=counts["passed"],
        failed_count=counts["failed"],
        pending_count=counts["pending"],
        not_applicable_count=counts["not_applicable"],
        error_count=counts["error"],
        evaluation_errors=evaluation_errors,
        evaluation_mode=mode_value,
        semantic_enabled=semantic_enabled,
        semantic_score=semantic_score,
        overall_score=overall_score,
    )


# Public compatibility names
evaluate_response_evaluation = evaluate_response
class EvaluationOrchestrator:
    def __init__(
        self,
        *,
        mode: str | EvaluationMode = EvaluationMode.DETERMINISTIC_ONLY,
        confirm_live: bool = False,
        replay_fixtures: Any = None,
        deepeval_config: Optional[DeepEvalConfig] = None,
        deepeval_components: Optional[dict[str, Any]] = None,
        glossary_entries: Optional[list[dict[str, Any]]] = None,
        thresholds: Optional[SemanticThresholds] = None,
        glossary_path: Optional[str] = None,
    ) -> None:
        self.mode = mode
        self.confirm_live = confirm_live
        self.replay_fixtures = replay_fixtures
        self.deepeval_config = deepeval_config
        self.deepeval_components = deepeval_components
        self.glossary_entries = glossary_entries
        self.thresholds = thresholds
        self.glossary_path = glossary_path

    def evaluate(
        self,
        scenario: Any,
        captured: Any,
        scenario_expectations: Any = None,
    ) -> ResponseEvaluation:
        return evaluate_response(
            scenario,
            captured,
            scenario_expectations=scenario_expectations,
            mode=self.mode,
            confirm_live=self.confirm_live,
            replay_fixtures=self.replay_fixtures,
            deepeval_config=self.deepeval_config,
            deepeval_components=self.deepeval_components,
            glossary_entries=self.glossary_entries,
            thresholds=self.thresholds,
            glossary_path=self.glossary_path,
        )

    __call__ = evaluate
