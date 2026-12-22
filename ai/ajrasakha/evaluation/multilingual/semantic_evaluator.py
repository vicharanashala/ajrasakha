"""Phase 6C semantic response evaluation."""

from __future__ import annotations

from enum import Enum
from pathlib import Path
from typing import Any, Mapping, Optional

from ajrasakha.evaluation.multilingual.deepeval_judge import (
    DeepEvalConfig,
    evaluate_case_semantic,
)
from ajrasakha.evaluation.multilingual.schemas import (
    CriterionEvaluation,
    CriterionId,
    EvaluationEvidence,
    EvaluationStatus,
)


class SemanticMode(str, Enum):
    OFFLINE = "offline"
    REPLAY = "replay"
    LIVE = "live"


class SemanticThresholds:
    """Configurable 0-1 thresholds.

    pass_threshold: inclusive PASS floor.
    acceptable_threshold: inclusive PENDING/acceptable floor; scores below it FAIL.
    """

    def __init__(
        self,
        *,
        pass_threshold: float = 0.80,
        acceptable_threshold: float = 0.60,
    ) -> None:
        values = {
            "pass_threshold": pass_threshold,
            "acceptable_threshold": acceptable_threshold,
        }
        for name, value in values.items():
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise ValueError(f"{name} must be numeric")
            numeric = float(value)
            if not 0 <= numeric <= 1:
                raise ValueError(f"{name} must be between 0 and 1")
        if acceptable_threshold > pass_threshold:
            raise ValueError(
                "acceptable_threshold must be less than or equal to pass_threshold"
            )
        self.pass_threshold = float(pass_threshold)
        self.acceptable_threshold = float(acceptable_threshold)

    def status_for_score(self, score: float) -> EvaluationStatus:
        if score >= self.pass_threshold:
            return EvaluationStatus.PASS
        if score >= self.acceptable_threshold:
            return EvaluationStatus.PENDING
        return EvaluationStatus.FAIL


SEMANTIC_CRITERIA = (
    CriterionId.ANSWER_RELEVANCE,
    CriterionId.FACTUAL_FAITHFULNESS,
    CriterionId.AGRICULTURAL_CORRECTNESS,
    CriterionId.COMPLETENESS,
    CriterionId.PRACTICAL_USEFULNESS_CLARITY,
)

DEFAULT_SEMANTIC_THRESHOLDS = SemanticThresholds()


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


def _get(obj: Any, name: str, default: Any = None) -> Any:
    if isinstance(obj, Mapping):
        return obj.get(name, default)
    return getattr(obj, name, default)


def _criterion(
    criterion_id: CriterionId,
    status: EvaluationStatus,
    explanation: str,
    *,
    passed: bool | None,
    score: float | None,
    evidence: EvaluationEvidence,
    detected_errors: list[str] | None = None,
    evaluator_name: str,
    confidence: float | None = None,
):
    return CriterionEvaluation(
        criterion_id=criterion_id,
        status=status,
        passed=passed,
        explanation=explanation,
        supporting_evidence=[evidence],
        detected_errors=detected_errors or [],
        expected_value="Semantic dimension verified against the original query and trusted context",
        actual_value=score,
        evaluator_name=evaluator_name,
        confidence=confidence,
        score=score,
    )


def _extract_context(scenario: Mapping[str, Any], captured: Mapping[str, Any]) -> str:
    max_context_chars = 4000
    def truncated(value: str) -> str:
        if len(value) <= max_context_chars:
            return value
        return value[:max_context_chars] + "\n[context truncated at 4000 characters]"

    for name in ("retrieval_context", "trusted_context", "reference_context"):
        value = captured.get(name) or scenario.get(name)
        if isinstance(value, str) and value.strip():
            return truncated(value.strip())
        if isinstance(value, list):
            parts = [str(item).strip() for item in value if str(item).strip()]
            if parts:
                return truncated("\n".join(parts))

    metadata = captured.get("retrieval_metadata")
    if isinstance(metadata, dict):
        audit = metadata.get("golden_retrieval_audit")
        audit_status = str(audit.get("status") or "").strip().casefold() if isinstance(audit, dict) else ""
        verified_retrieval = audit_status in {"verified", "selected", "exact_match", "similar_match", "success", "succeeded"}
        gdb_message = metadata.get("gdb_tool_message")
        if verified_retrieval and isinstance(gdb_message, dict):
            for key in ("exact_match", "similar_pair1", "selected_match"):
                match = gdb_message.get(key)
                if isinstance(match, dict):
                    question = _text(match.get("question"))
                    answer = _text(match.get("answer"))
                    if answer:
                        context = f"Q: {question}\nA: {answer}" if question else answer
                        return truncated(context)
        context = metadata.get("retrieval_context") or metadata.get("reference_context")
        if isinstance(context, str) and context.strip():
            return truncated(context.strip())
    raw = captured.get("raw_response")
    if isinstance(raw, dict):
        for key in ("retrieval_context", "reference_context"):
            context = raw.get(key)
            if isinstance(context, str) and context.strip():
                return truncated(context.strip())
    return ""


def _fixture_lookup(
    fixtures: Any,
    scenario_id: str,
    case_id: str,
) -> Any:
    if fixtures is None:
        return None
    if isinstance(fixtures, Mapping):
        matches = [
            fixtures[key]
            for key in (case_id, scenario_id)
            if key and key in fixtures
        ]
        if len(matches) > 1 and matches[0] is not matches[1]:
            raise ValueError("duplicate fixture identifiers resolve to conflicting fixtures")
        if matches:
            return matches[0]
        if "criteria" in fixtures or "metrics" in fixtures:
            return fixtures
        for key in ("fixture", "semantic", "evaluation"):
            if key in fixtures:
                nested = fixtures[key]
                if isinstance(nested, Mapping):
                    result = _fixture_lookup(nested, scenario_id, case_id)
                    if result is not None:
                        return result
                elif nested is not None:
                    raise ValueError(f"unsupported {key} fixture wrapper")
    if isinstance(fixtures, list):
        matches = []
        for fixture in fixtures:
            if isinstance(fixture, Mapping):
                if fixture.get("case_id") == case_id or fixture.get("scenario_id") == scenario_id:
                    matches.append(fixture)
        if len(matches) > 1:
            raise ValueError("duplicate fixture records found for the scenario")
        if matches:
            return matches[0]
    return None


def _fixture_dimension(fixture: Mapping[str, Any], names: tuple[str, ...]) -> Any:
    representations: list[Any] = []
    containers: list[Mapping[str, Any]] = []
    for key in ("criteria", "metrics"):
        value = fixture.get(key)
        if isinstance(value, Mapping):
            containers.append(value)
        elif value is not None:
            raise ValueError(f"{key} fixture field must be an object")
    containers.append(fixture)
    for container in containers:
        for name in names:
            if name in container:
                representations.append(container[name])
    if len(representations) > 1:
        first = representations[0]
        if any(item != first for item in representations[1:]):
            raise ValueError("conflicting duplicate representations found for semantic metric")
    return representations[0] if representations else None


def _validate_score(value: Any) -> tuple[float | None, str | None]:
    if value is None:
        return None, None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None, "score must be a numeric value, not a boolean or string"
    score = float(value)
    if not 0 <= score <= 1:
        return None, "score must be between 0 and 1"
    return score, None


def _normalize_status(value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        return "unknown"
    normalized = value.strip().casefold()
    aliases = {
        "pass": "passed",
        "passed": "passed",
        "success": "passed",
        "succeeded": "passed",
        "strong": "passed",
        "fail": "failed",
        "failed": "failed",
        "poor": "failed",
        "weak": "failed",
        "pending": "pending",
        "needs_review": "pending",
        "missing_evidence": "pending",
        "skipped": "pending",
        "error": "error",
    }
    return aliases.get(normalized)


def _evaluate_fixture_dimension(
    criterion_id: CriterionId,
    dimension: Any,
    *,
    query: str,
    response_excerpt: str,
    reference: str,
    evaluator_name: str,
    thresholds: SemanticThresholds,
) -> CriterionEvaluation:
    if dimension is None:
        return _criterion(
            criterion_id,
            EvaluationStatus.PENDING,
            "Replay fixture does not contain this semantic dimension.",
            passed=None,
            score=None,
            evidence=EvaluationEvidence(
                evidence_type="semantic_replay_fixture",
                response_excerpt=response_excerpt[:500] or None,
                original_query=query or None,
                trusted_reference_excerpt=reference[:500] or None,
                identified_issue="missing replay fixture",
            ),
            evaluator_name=evaluator_name,
        )

    if not isinstance(dimension, Mapping):
        return _criterion(
            criterion_id,
            EvaluationStatus.ERROR,
            "Malformed replay fixture result: dimension must be an object.",
            passed=None,
            score=None,
            evidence=EvaluationEvidence(
                evidence_type="semantic_replay_fixture",
                original_query=query or None,
                actual_value=dimension,
                identified_issue="malformed replay fixture",
            ),
            evaluator_name=evaluator_name,
            detected_errors=["malformed_judge_output"],
        )

    raw_status_value = dimension.get("status")
    raw_status = _normalize_status(raw_status_value)
    score, score_error = _validate_score(dimension.get("score"))
    contradiction = bool(dimension.get("contradiction") or dimension.get("has_contradiction"))
    missing_context = bool(dimension.get("missing_context") or dimension.get("missing_reference"))
    issue = _text(dimension.get("reason") or dimension.get("explanation") or dimension.get("issue"))

    if "contradict" in issue.casefold():
        contradiction = True
    if score_error:
        status = EvaluationStatus.ERROR
        passed = None
        issue = issue or score_error
    elif raw_status_value is not None and raw_status is None:
        status = EvaluationStatus.ERROR
        passed = None
        issue = issue or f"Unknown semantic fixture status: {raw_status_value!r}"
    elif contradiction:
        status = EvaluationStatus.FAIL
        passed = False
    elif missing_context or raw_status == "pending":
        status = EvaluationStatus.PENDING
        passed = None
    elif raw_status == "error":
        status = EvaluationStatus.ERROR
        passed = None
    elif raw_status == "failed":
        status = EvaluationStatus.FAIL
        passed = False
        if score is not None and score >= thresholds.pass_threshold:
            status = EvaluationStatus.ERROR
            passed = None
            issue = issue or "Contradictory fixture: failed status with a passing score."
    elif score is not None:
        status = thresholds.status_for_score(score)
        passed = True if status == EvaluationStatus.PASS else False if status == EvaluationStatus.FAIL else None
        if raw_status == "passed" and status != EvaluationStatus.PASS:
            status = EvaluationStatus.ERROR
            passed = None
            issue = issue or "Contradictory fixture: passed status with a non-pass score."
        elif raw_status == "pending" and status == EvaluationStatus.PASS:
            status = EvaluationStatus.ERROR
            passed = None
            issue = issue or "Contradictory fixture: pending status with a passing score."
        elif raw_status == "failed" and status != EvaluationStatus.FAIL:
            status = EvaluationStatus.ERROR
            passed = None
            issue = issue or "Contradictory fixture: failed status with a non-fail score."
    elif raw_status == "passed":
        status = EvaluationStatus.PENDING
        passed = None
        issue = issue or "Passed status is not sufficient without a valid semantic score."
    else:
        status = EvaluationStatus.ERROR
        passed = None
        if not issue:
            issue = "Replay fixture omitted status and score."

    return _criterion(
        criterion_id,
        status,
        issue or f"Semantic replay result: {status.value}.",
        passed=passed,
        score=score,
        evidence=EvaluationEvidence(
            evidence_type="semantic_replay_fixture",
            response_excerpt=response_excerpt[:500] or None,
            original_query=query or None,
            trusted_reference_excerpt=reference[:500] or None,
            identified_issue=issue or None,
            score=score,
        ),
        evaluator_name=evaluator_name,
        confidence=_validate_score(dimension.get("confidence"))[0],
        detected_errors=[issue] if status == EvaluationStatus.FAIL and issue else (
            ["malformed_judge_output"] if status == EvaluationStatus.ERROR else []
        ),
    )


def _live_metric(
    metric: Any,
    *,
    criterion_id: CriterionId,
    query: str,
    response_excerpt: str,
    reference: str,
    thresholds: SemanticThresholds,
) -> CriterionEvaluation:
    if metric is None:
        return _criterion(
            criterion_id,
            EvaluationStatus.PENDING,
            "Live judge did not return this semantic dimension.",
            passed=None,
            score=None,
            evidence=EvaluationEvidence(
                evidence_type="live_deepeval",
                response_excerpt=response_excerpt[:500] or None,
                original_query=query or None,
                trusted_reference_excerpt=reference[:500] or None,
                identified_issue="missing live semantic dimension",
            ),
            evaluator_name="deepeval_semantic_evaluator",
        )
    if not isinstance(metric, Mapping):
        return _criterion(
            criterion_id,
            EvaluationStatus.ERROR,
            "Malformed live judge result: metric must be an object.",
            passed=None,
            score=None,
            evidence=EvaluationEvidence(
                evidence_type="live_deepeval",
                original_query=query or None,
                response_excerpt=response_excerpt[:500] or None,
                trusted_reference_excerpt=reference[:500] or None,
                identified_issue="malformed live judge output",
            ),
            evaluator_name="deepeval_semantic_evaluator",
            detected_errors=["malformed_judge_output"],
        )

    score, score_error = _validate_score(metric.get("score"))
    raw_status_value = metric.get("status")
    raw_status = _normalize_status(raw_status_value)
    reason = _text(metric.get("reason") or metric.get("explanation"))
    relevant = metric.get("relevant_evidence")
    contradiction = bool(isinstance(relevant, Mapping) and relevant.get("contradiction"))
    if "contradict" in reason.casefold():
        contradiction = True

    if score_error:
        status = EvaluationStatus.ERROR
        passed = None
        reason = reason or score_error
    elif raw_status_value is not None and raw_status is None:
        status = EvaluationStatus.ERROR
        passed = None
        reason = reason or f"Unknown DeepEval status alias: {raw_status_value!r}"
    elif raw_status == "error":
        status = EvaluationStatus.ERROR
        passed = None
    elif contradiction or raw_status == "failed":
        if raw_status == "failed" and score is not None and score >= thresholds.pass_threshold:
            status = EvaluationStatus.ERROR
            passed = None
            reason = reason or "Contradictory judge output: failed status with passing score"
        else:
            status = EvaluationStatus.FAIL
            passed = False
    elif raw_status == "pending":
        status = EvaluationStatus.PENDING
        passed = None
    elif raw_status == "passed":
        if score is None:
            status = EvaluationStatus.PENDING
            passed = None
            reason = reason or "Passed status lacks a valid score"
        elif score >= thresholds.pass_threshold:
            status = EvaluationStatus.PASS
            passed = True
        else:
            status = EvaluationStatus.ERROR
            passed = None
            reason = reason or "Contradictory judge output: passed status with non-pass score"
    elif score is not None:
        status = thresholds.status_for_score(score)
        passed = True if status == EvaluationStatus.PASS else False if status == EvaluationStatus.FAIL else None
    else:
        status = EvaluationStatus.PENDING
        passed = None

    return _criterion(
        criterion_id,
        status,
        reason or f"Live semantic judge result: {status.value}.",
        passed=passed,
        score=score,
        evidence=EvaluationEvidence(
            evidence_type="live_deepeval",
            response_excerpt=response_excerpt[:500] or None,
            original_query=query or None,
            trusted_reference_excerpt=reference[:500] or None,
            identified_issue=reason or None,
            score=score,
        ),
        evaluator_name="deepeval_semantic_evaluator",
        detected_errors=[reason] if status == EvaluationStatus.FAIL and reason else (
            ["malformed_judge_output"] if status == EvaluationStatus.ERROR else []
        ),
    )


def evaluate_semantic(
    scenario: Any,
    captured: Any,
    *,
    mode: str | SemanticMode = SemanticMode.OFFLINE,
    confirm_live: bool = False,
    replay_fixtures: Any = None,
    semantic_fixtures: Any = None,
    deepeval_config: Optional[DeepEvalConfig] = None,
    deepeval_components: Optional[dict[str, Any]] = None,
    glossary_entries: Optional[list[dict[str, Any]]] = None,
    thresholds: Optional[SemanticThresholds] = None,
) -> list[CriterionEvaluation]:
    """Evaluate five semantic dimensions without live calls unless explicitly enabled."""
    scenario_map = _mapping(scenario)
    captured_map = _mapping(captured)
    mode_value = mode.value if isinstance(mode, SemanticMode) else str(mode).strip().lower()
    if mode_value not in {"offline", "replay", "live"}:
        raise ValueError("mode must be one of: offline, replay, live")

    scenario_id = _text(scenario_map.get("scenario_id") or captured_map.get("scenario_id"))
    case_id = _text(scenario_map.get("case_id") or captured_map.get("test_case_id"))
    query = _text(
        scenario_map.get("query_text")
        or scenario_map.get("question_en")
        or scenario_map.get("original_query")
        or captured_map.get("translated_query")
        or captured_map.get("original_query")
    )
    response = _text(captured_map.get("response_text") or captured_map.get("final_answer_text"))
    reference = _extract_context(scenario_map, captured_map)
    thresholds = thresholds or DEFAULT_SEMANTIC_THRESHOLDS

    if not response:
        return [
            _criterion(
                criterion,
                EvaluationStatus.PENDING,
                "Cannot evaluate this semantic dimension because the actual response is missing.",
                passed=None,
                score=None,
                evidence=EvaluationEvidence(
                    evidence_type="missing_response",
                    original_query=query or None,
                    trusted_reference_excerpt=reference[:500] or None,
                    identified_issue="response_text is missing",
                ),
                evaluator_name="offline_semantic_evaluator",
            )
            for criterion in SEMANTIC_CRITERIA
        ]

    fixtures = replay_fixtures if replay_fixtures is not None else semantic_fixtures
    if mode_value == "offline":
        return [
            _criterion(
                criterion,
                EvaluationStatus.PENDING,
                "OFFLINE mode does not invoke an external judge and has no replay fixture evaluation contract.",
                passed=None,
                score=None,
                evidence=EvaluationEvidence(
                    evidence_type="offline_semantic_mode",
                    response_excerpt=response[:500],
                    original_query=query or None,
                    trusted_reference_excerpt=reference[:500] or None,
                    identified_issue="offline semantic evidence unavailable",
                ),
                evaluator_name="offline_semantic_evaluator",
            )
            for criterion in SEMANTIC_CRITERIA
        ]

    if mode_value == "replay":
        if fixtures is None:
            return [
                _criterion(
                    criterion,
                    EvaluationStatus.PENDING,
                    "Semantic replay fixture is unavailable; deterministic-only evidence is insufficient.",
                    passed=None,
                    score=None,
                    evidence=EvaluationEvidence(
                        evidence_type="semantic_replay_fixture",
                        response_excerpt=response[:500],
                        original_query=query or None,
                        trusted_reference_excerpt=reference[:500] or None,
                        identified_issue="missing semantic replay fixture",
                    ),
                    evaluator_name="offline_semantic_evaluator",
                )
                for criterion in SEMANTIC_CRITERIA
            ]
        try:
            fixture = _fixture_lookup(fixtures, scenario_id, case_id)
        except Exception as exc:
            return [
                _criterion(
                    criterion,
                    EvaluationStatus.ERROR,
                    f"Malformed replay fixture lookup: {type(exc).__name__}: {exc}",
                    passed=None,
                    score=None,
                    evidence=EvaluationEvidence(
                        evidence_type="semantic_replay_fixture",
                        original_query=query or None,
                        response_excerpt=response[:500],
                        identified_issue=str(exc),
                    ),
                    evaluator_name="offline_semantic_evaluator",
                    detected_errors=["malformed_judge_output"],
                )
                for criterion in SEMANTIC_CRITERIA
            ]
        if fixture is None:
            return [
                _criterion(
                    criterion,
                    EvaluationStatus.PENDING,
                    f"No replay fixture was found for scenario {scenario_id or case_id}.",
                    passed=None,
                    score=None,
                    evidence=EvaluationEvidence(
                        evidence_type="semantic_replay_fixture",
                        original_query=query or None,
                        response_excerpt=response[:500],
                        trusted_reference_excerpt=reference[:500] or None,
                        identified_issue="missing replay fixture",
                    ),
                    evaluator_name="offline_semantic_evaluator",
                )
                for criterion in SEMANTIC_CRITERIA
            ]
        if not isinstance(fixture, Mapping):
            return [
                _criterion(
                    criterion,
                    EvaluationStatus.ERROR,
                    "Malformed replay fixture: top-level fixture must be an object.",
                    passed=None,
                    score=None,
                    evidence=EvaluationEvidence(
                        evidence_type="semantic_replay_fixture",
                        original_query=query or None,
                        identified_issue="malformed replay fixture",
                    ),
                    evaluator_name="offline_semantic_evaluator",
                    detected_errors=["malformed_judge_output"],
                )
                for criterion in SEMANTIC_CRITERIA
            ]

        names = {
            CriterionId.ANSWER_RELEVANCE: ("answer_relevance", "answer_relevancy"),
            CriterionId.FACTUAL_FAITHFULNESS: ("factual_faithfulness", "faithfulness"),
            CriterionId.AGRICULTURAL_CORRECTNESS: ("agricultural_correctness",),
            CriterionId.COMPLETENESS: ("completeness",),
            CriterionId.PRACTICAL_USEFULNESS_CLARITY: ("practical_usefulness_clarity", "practical_usefulness", "clarity"),
        }
        replay_results: list[CriterionEvaluation] = []
        for criterion in SEMANTIC_CRITERIA:
            try:
                dimension = _fixture_dimension(fixture, names[criterion])
            except Exception as exc:
                replay_results.append(
                    _criterion(
                        criterion,
                        EvaluationStatus.ERROR,
                        f"Malformed replay metric mapping: {type(exc).__name__}: {exc}",
                        passed=None,
                        score=None,
                        evidence=EvaluationEvidence(
                            evidence_type="semantic_replay_fixture",
                            original_query=query or None,
                            response_excerpt=response[:500],
                            identified_issue=str(exc),
                        ),
                        evaluator_name="offline_semantic_evaluator",
                        detected_errors=["malformed_judge_output"],
                    )
                )
                continue
            replay_results.append(
                _evaluate_fixture_dimension(
                    criterion,
                    dimension,
                    query=query,
                    response_excerpt=response,
                    reference=reference,
                    evaluator_name="offline_semantic_evaluator",
                    thresholds=thresholds,
                )
            )
        return replay_results

    if not confirm_live:
        return [
            _criterion(
                criterion,
                EvaluationStatus.PENDING,
                "Live semantic evaluation is disabled; explicit confirm_live=True is required.",
                passed=None,
                score=None,
                evidence=EvaluationEvidence(
                    evidence_type="live_semantic_guard",
                    original_query=query or None,
                    response_excerpt=response[:500],
                    trusted_reference_excerpt=reference[:500] or None,
                    identified_issue="live evaluation not confirmed",
                ),
                evaluator_name="deepeval_semantic_evaluator",
            )
            for criterion in SEMANTIC_CRITERIA
        ]

    case = dict(scenario_map)
    case.setdefault("case_id", case_id)
    case.setdefault("scenario_id", scenario_id)
    case.setdefault("query_text", query)
    case.setdefault("language", _text(captured_map.get("response_language") or scenario_map.get("language")))
    case.setdefault("script_language", _text(captured_map.get("script_language") or scenario_map.get("script_language")))

    record = dict(captured_map)
    record["final_answer_text"] = record.get("final_answer_text") or response
    record["query_text"] = record.get("query_text") or query
    if reference and "retrieval_context" not in record:
        record["retrieval_context"] = [reference]

    try:
        judge = evaluate_case_semantic(
            case,
            record,
            config=deepeval_config,
            components=deepeval_components,
            glossary_entries=glossary_entries,
        )
    except Exception as exc:
        safe_reason = f"{type(exc).__name__}: {exc}"
        return [
            _criterion(
                criterion,
                EvaluationStatus.ERROR,
                f"Live semantic evaluator failed safely: {safe_reason}",
                passed=None,
                score=None,
                evidence=EvaluationEvidence(
                    evidence_type="live_deepeval",
                    original_query=query or None,
                    response_excerpt=response[:500],
                    trusted_reference_excerpt=reference[:500] or None,
                    identified_issue=safe_reason,
                ),
                evaluator_name="deepeval_semantic_evaluator",
                detected_errors=["live_evaluator_error"],
            )
            for criterion in SEMANTIC_CRITERIA
        ]

    if not isinstance(judge, Mapping):
        judge = {}
    metrics = judge.get("metrics")
    if not isinstance(metrics, Mapping):
        metrics = {}

    answer_relevance = _live_metric(
        metrics.get("answer_relevancy"),
        criterion_id=CriterionId.ANSWER_RELEVANCE,
        query=query,
        response_excerpt=response,
        reference=reference,
        thresholds=thresholds,
    )
    faithfulness = _live_metric(
        metrics.get("faithfulness"),
        criterion_id=CriterionId.FACTUAL_FAITHFULNESS,
        query=query,
        response_excerpt=response,
        reference=reference,
        thresholds=thresholds,
    )
    agricultural = _criterion(
        CriterionId.AGRICULTURAL_CORRECTNESS,
        EvaluationStatus.PENDING,
        "Agricultural correctness is not equivalent to the existing terminology metric and requires dedicated verified evidence.",
        passed=None,
        score=None,
        evidence=EvaluationEvidence(
            evidence_type="live_deepeval",
            original_query=query or None,
            response_excerpt=response[:500],
            trusted_reference_excerpt=reference[:500] or None,
            identified_issue="dedicated agricultural correctness metric unavailable",
        ),
        evaluator_name="deepeval_semantic_evaluator",
    )

    completeness = _criterion(
        CriterionId.COMPLETENESS,
        EvaluationStatus.PENDING,
        "Completeness requires a dedicated live semantic judgment; the existing DeepEval integration did not provide one.",
        passed=None,
        score=None,
        evidence=EvaluationEvidence(
            evidence_type="live_deepeval",
            original_query=query or None,
            response_excerpt=response[:500],
            trusted_reference_excerpt=reference[:500] or None,
            identified_issue="dedicated completeness metric unavailable",
        ),
        evaluator_name="deepeval_semantic_evaluator",
    )
    usefulness = _criterion(
        CriterionId.PRACTICAL_USEFULNESS_CLARITY,
        EvaluationStatus.PENDING,
        "Practical usefulness and clarity require a dedicated live semantic judgment; the existing DeepEval integration did not provide one.",
        passed=None,
        score=None,
        evidence=EvaluationEvidence(
            evidence_type="live_deepeval",
            original_query=query or None,
            response_excerpt=response[:500],
            trusted_reference_excerpt=reference[:500] or None,
            identified_issue="dedicated usefulness metric unavailable",
        ),
        evaluator_name="deepeval_semantic_evaluator",
    )
    return [
        answer_relevance,
        faithfulness,
        agricultural,
        completeness,
        usefulness,
    ]


class SemanticEvaluator:
    def __init__(
        self,
        *,
        mode: str | SemanticMode = SemanticMode.OFFLINE,
        confirm_live: bool = False,
        replay_fixtures: Any = None,
        deepeval_config: Optional[DeepEvalConfig] = None,
        deepeval_components: Optional[dict[str, Any]] = None,
        glossary_entries: Optional[list[dict[str, Any]]] = None,
        thresholds: Optional[SemanticThresholds] = None,
    ) -> None:
        self.mode = mode
        self.confirm_live = confirm_live
        self.replay_fixtures = replay_fixtures
        self.deepeval_config = deepeval_config
        self.deepeval_components = deepeval_components
        self.glossary_entries = glossary_entries
        self.thresholds = thresholds

    def evaluate(self, scenario: Any, captured: Any) -> list[CriterionEvaluation]:
        return evaluate_semantic(
            scenario,
            captured,
            mode=self.mode,
            confirm_live=self.confirm_live,
            replay_fixtures=self.replay_fixtures,
            deepeval_config=self.deepeval_config,
            deepeval_components=self.deepeval_components,
            glossary_entries=self.glossary_entries,
            thresholds=self.thresholds,
        )

    __call__ = evaluate
