"""Offline deterministic evaluators for Phase 6B."""

from __future__ import annotations

import json
import re
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable, Mapping

from ajrasakha.agents.language import detect_script, detect_script_language
from ajrasakha.evaluation.multilingual.schemas import (
    CriterionEvaluation,
    CriterionId,
    EvaluationEvidence,
    EvaluationStatus,
)
from ajrasakha.evaluation.multilingual.validators import (
    validate_language_switching,
    validate_response_language,
    validate_two_hour_disclaimer,
)


DEFAULT_GLOSSARY_PATH = Path(__file__).resolve().parent / "data" / "terminology_glossary.json"
SUPPORTED_LANGUAGES = ("English", "Hindi", "Kannada", "Tamil", "Punjabi", "Telugu")

SCRIPT_BY_LANGUAGE = {
    "English": "Latin",
    "Hindi": "Devanagari",
    "Kannada": "Kannada",
    "Tamil": "Tamil",
    "Punjabi": "Gurmukhi",
    "Telugu": "Telugu",
}

DOMAIN_COMPONENTS = {
    "Weather": "weather_tool",
    "Market": "daily_price_tool",
    "Pest": "golden_dataset",
    "Soil": "golden_dataset",
    "Government Schemes": "golden_dataset",
}


def _get(obj: Any, name: str, default: Any = None) -> Any:
    if isinstance(obj, Mapping):
        return obj.get(name, default)
    return getattr(obj, name, default)


def _mapping(obj: Any) -> dict[str, Any]:
    if isinstance(obj, Mapping):
        return dict(obj)
    if obj is None:
        return {}
    if hasattr(obj, "model_dump"):
        return obj.model_dump(mode="json")
    return vars(obj) if hasattr(obj, "__dict__") else {}


def _captured_text(captured: Any) -> str:
    return str(
        _get(captured, "response_text")
        or _get(captured, "final_answer_text")
        or ""
    ).strip()


def _criterion(
    criterion_id: CriterionId,
    status: EvaluationStatus,
    explanation: str,
    *,
    passed: bool | None = None,
    evidence: Iterable[EvaluationEvidence] = (),
    detected_errors: Iterable[str] = (),
    expected: Any = None,
    actual: Any = None,
    evaluator_name: str,
    confidence: float | None = None,
) -> CriterionEvaluation:
    return CriterionEvaluation(
        criterion_id=criterion_id,
        status=status,
        passed=passed,
        explanation=explanation,
        supporting_evidence=list(evidence),
        detected_errors=[str(error) for error in detected_errors],
        expected_value=expected,
        actual_value=actual,
        evaluator_name=evaluator_name,
        confidence=confidence,
    )


def _normalize_component(value: Any) -> str:
    raw = str(value or "").strip().casefold().replace("-", "_").replace(" ", "_")
    aliases = {
        "weather": "weather_tool",
        "weather_tool": "weather_tool",
        "daily_price": "daily_price_tool",
        "daily_price_tool": "daily_price_tool",
        "gdb": "golden_dataset",
        "golden_dataset": "golden_dataset",
    }
    return aliases.get(raw, raw)


def _normalize_status(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return ""
    return str(value).strip().casefold().replace("-", "_").replace(" ", "_")


def _normalize_tool_list(record: Mapping[str, Any]) -> list[str]:
    values: list[Any] = []
    component = record.get("component_used")
    if component is not None:
        values.append(component)
    tools = record.get("tools_used")
    if isinstance(tools, list):
        values.extend(tools)
    elif isinstance(tools, str):
        values.append(tools)
    retrieval_metadata = record.get("retrieval_metadata")
    if isinstance(retrieval_metadata, dict):
        metadata_tools = retrieval_metadata.get("tools_used")
        if isinstance(metadata_tools, list):
            values.extend(metadata_tools)
        elif isinstance(metadata_tools, str):
            values.append(metadata_tools)
    normalized: list[str] = []
    for value in values:
        item = _normalize_component(value)
        if item and item not in normalized:
            normalized.append(item)
    return normalized


def _gdb_verified_evidence(record: Mapping[str, Any]) -> tuple[bool, dict[str, Any]]:
    """Require an actual result/audit, never an ID alone."""
    metadata = record.get("retrieval_metadata")
    metadata = metadata if isinstance(metadata, dict) else {}

    audit = metadata.get("golden_retrieval_audit")
    if not isinstance(audit, dict):
        audit = record.get("golden_retrieval_audit")
    audit = audit if isinstance(audit, dict) else {}

    gdb_message = metadata.get("gdb_tool_message")
    if not isinstance(gdb_message, dict):
        gdb_message = record.get("gdb_tool_message")
    gdb_message = gdb_message if isinstance(gdb_message, dict) else {}

    exact_match = metadata.get("exact_match") or gdb_message.get("exact_match")
    if not isinstance(exact_match, dict):
        exact_match = record.get("exact_match")
    exact_match = exact_match if isinstance(exact_match, dict) else {}

    similar_match = metadata.get("similar_pair1") or gdb_message.get("similar_pair1")
    if not isinstance(similar_match, dict):
        similar_match = record.get("similar_pair1")
    similar_match = similar_match if isinstance(similar_match, dict) else {}

    audit_status = _normalize_status(audit.get("status"))
    selected_id = (
        audit.get("selected_question_id")
        or gdb_message.get("chosen_question_id")
        or exact_match.get("question_id")
        or similar_match.get("question_id")
    )
    selected_id = str(selected_id).strip() if isinstance(selected_id, str) else None
    audit_verified = audit_status in {"verified", "selected", "exact_match", "similar_match", "success", "succeeded"}
    message_verified = bool(
        isinstance(exact_match.get("answer"), str) and exact_match.get("answer", "").strip()
        or isinstance(similar_match.get("answer"), str) and similar_match.get("answer", "").strip()
    )
    evidence = {
        "audit_status": audit_status or None,
        "selected_question_id": selected_id,
        "has_exact_match": bool(exact_match),
        "has_similar_match": bool(similar_match),
        "has_question_answer_match": message_verified,
    }
    return audit_verified and bool(selected_id) and message_verified, evidence


def evaluate_retrieval(
    scenario: Any,
    captured: Any,
    scenario_expectations: Any = None,
) -> CriterionEvaluation:
    """Evaluate retrieval/tool behavior from captured metadata only."""
    case = _mapping(scenario)
    record = _mapping(captured)
    expectations = _mapping(scenario_expectations)
    domain = str(case.get("domain") or record.get("domain") or "").strip()
    scenario_type = _normalize_status(
        expectations.get("coverage_status")
        or case.get("scenario_type")
        or record.get("expected_coverage")
    )

    expected_component = (
        expectations.get("expected_component")
        or case.get("expected_component")
        or record.get("expected_component")
        or DOMAIN_COMPONENTS.get(domain)
    )
    expected = _normalize_component(expected_component)

    actual_tools = _normalize_tool_list(record)
    actual_component = record.get("component_used")
    gdb_status = _normalize_status(
        record.get("gdb_retrieval_status")
        or record.get("gdb_evidence_status")
    )
    gdb_ids = record.get("gdb_ids")
    if not isinstance(gdb_ids, list):
        gdb_ids = []
    metadata = record.get("retrieval_metadata")
    metadata = metadata if isinstance(metadata, dict) else {}

    tool_evidence = EvaluationEvidence(
        evidence_type="retrieval_metadata",
        expected_value=expected,
        actual_value=actual_tools,
        tool_invocation_metadata={
            "component_used": actual_component,
            "tools_used": actual_tools,
            "execution_status": record.get("execution_status"),
            "error_message": record.get("error_message"),
        },
        gdb_retrieval_metadata={
            "gdb_retrieval_status": gdb_status or None,
            "gdb_ids": gdb_ids,
            "retrieval_metadata": metadata,
        },
        evidence_source=_get(captured, "test_case_id", None),
    )

    if scenario_type == "uncovered":
        return _criterion(
            CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
            EvaluationStatus.NOT_APPLICABLE,
            "Retrieval verification is not applicable because the scenario is uncovered.",
            evidence=[tool_evidence],
            expected=expected,
            actual=actual_tools,
            evaluator_name="deterministic_retrieval_evaluator",
        )

    if not expected:
        return _criterion(
            CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
            EvaluationStatus.PENDING,
            "The expected specialist source could not be determined.",
            evidence=[tool_evidence],
            expected=None,
            actual=actual_tools,
            evaluator_name="deterministic_retrieval_evaluator",
        )

    if expected not in actual_tools:
        if not actual_tools:
            status = EvaluationStatus.PENDING
            explanation = "Tool/component invocation metadata is missing; retrieval cannot be verified."
            detected_errors = []
        else:
            status = EvaluationStatus.FAIL
            explanation = f"Expected {expected}, but none of the captured tools matched it."
            detected_errors = [f"wrong_tool:{','.join(actual_tools)}"]
        return _criterion(
            CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
            status,
            explanation,
            passed=False if status == EvaluationStatus.FAIL else None,
            evidence=[tool_evidence],
            detected_errors=detected_errors,
            expected=expected,
            actual=actual_tools,
            evaluator_name="deterministic_retrieval_evaluator",
        )

    if expected != "golden_dataset":
        if gdb_status in {"failed", "verified"} or gdb_ids:
            if gdb_status == "failed":
                return _criterion(
                    CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
                    EvaluationStatus.FAIL,
                    "A specialist-only scenario has contradictory GDB failure metadata.",
                    passed=False,
                    evidence=[tool_evidence],
                    detected_errors=["contradictory_gdb_metadata"],
                    expected=expected,
                    actual=actual_tools,
                    evaluator_name="deterministic_retrieval_evaluator",
                )
        return _criterion(
            CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
            EvaluationStatus.PASS,
            f"The captured {expected} invocation matches the scenario expectation.",
            passed=True,
            evidence=[tool_evidence],
            expected=expected,
            actual=actual_tools,
            evaluator_name="deterministic_retrieval_evaluator",
        )

    if gdb_status in {"failed", "error"}:
        return _criterion(
            CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
            EvaluationStatus.FAIL,
            "Golden Dataset retrieval explicitly failed.",
            passed=False,
            evidence=[tool_evidence],
            detected_errors=["gdb_retrieval_failed"],
            expected={"component": expected, "retrieval": "verified"},
            actual={"component": actual_tools, "gdb_status": gdb_status},
            evaluator_name="deterministic_retrieval_evaluator",
        )

    if gdb_status in {"", "unavailable", "pending_verification", "pending"}:
        verified, gdb_evidence = _gdb_verified_evidence(record)
        if verified:
            return _criterion(
                CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
                EvaluationStatus.PASS,
                "The Golden Dataset retrieval has verified matching question-answer evidence.",
                passed=True,
                evidence=[EvaluationEvidence(
                    evidence_type="verified_gdb_retrieval",
                    expected_value=expected,
                    actual_value=gdb_evidence,
                    tool_invocation_metadata={"tools_used": actual_tools},
                    gdb_retrieval_metadata=gdb_evidence,
                    evidence_source=_get(captured, "test_case_id", None),
                )],
                expected={"component": expected, "retrieval": "verified"},
                actual={"component": actual_tools, "gdb_evidence": gdb_evidence},
                evaluator_name="deterministic_retrieval_evaluator",
            )
        return _criterion(
            CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
            EvaluationStatus.PENDING,
            "Golden Dataset retrieval evidence is missing or awaiting verification; IDs alone are not proof.",
            evidence=[tool_evidence],
            expected={"component": expected, "retrieval": "verified"},
            actual={
                "component": actual_tools,
                "gdb_status": gdb_status or None,
                "gdb_ids": gdb_ids,
            },
            evaluator_name="deterministic_retrieval_evaluator",
        )

    if gdb_status in {"verified", "success", "succeeded"}:
        verified, gdb_evidence = _gdb_verified_evidence(record)
        if not verified:
            return _criterion(
                CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
                EvaluationStatus.PENDING,
                "A verified status is present but matching retrieval result evidence is absent.",
                evidence=[tool_evidence],
                expected={"component": expected, "retrieval": "verified"},
                actual={"gdb_status": gdb_status, "gdb_evidence": gdb_evidence},
                evaluator_name="deterministic_retrieval_evaluator",
            )
        return _criterion(
            CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
            EvaluationStatus.PASS,
            "The Golden Dataset retrieval is verified by real execution evidence.",
            passed=True,
            evidence=[tool_evidence],
            expected={"component": expected, "retrieval": "verified"},
            actual={"component": actual_tools, "gdb_status": gdb_status, "gdb_evidence": gdb_evidence},
            evaluator_name="deterministic_retrieval_evaluator",
        )

    return _criterion(
        CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
        EvaluationStatus.PENDING,
        f"Unknown GDB retrieval status {gdb_status!r}; no false success is inferred.",
        evidence=[tool_evidence],
        expected={"component": expected, "retrieval": "verified"},
        actual={"component": actual_tools, "gdb_status": gdb_status},
        evaluator_name="deterministic_retrieval_evaluator",
    )


def _convert_existing_result(
    old: Mapping[str, Any],
    evaluator_name: str,
    criterion_id: CriterionId,
) -> CriterionEvaluation:
    status = str(old.get("status") or "error").casefold()
    if status == "passed":
        phase_status = EvaluationStatus.PASS
        passed = True
    elif status == "failed":
        phase_status = EvaluationStatus.FAIL
        passed = False
    elif status in {"needs_review", "missing_evidence", "skipped"}:
        phase_status = EvaluationStatus.PENDING
        passed = None
    elif status == "na":
        phase_status = EvaluationStatus.NOT_APPLICABLE
        passed = None
    else:
        phase_status = EvaluationStatus.ERROR
        passed = None

    evidence = EvaluationEvidence(
        evidence_type="deterministic_validator",
        response_excerpt=(
            str((old.get("relevant_evidence") or {}).get("body_preview") or "")[:500]
            or None
        ),
        expected_value=old.get("expected"),
        actual_value=old.get("actual"),
        evidence_source=evaluator_name,
    )
    legacy_id = str(old.get("criterion") or "")
    legacy_to_phase6 = {
        "gdb_retrieval": CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
        "response_language": CriterionId.RESPONSE_LANGUAGE,
        "two_hour_disclaimer": CriterionId.TWO_HOUR_DISCLAIMER,
        "mid_answer_language_switching": CriterionId.LANGUAGE_CONSISTENCY,
    }
    if legacy_id:
        mapped = legacy_to_phase6.get(legacy_id)
        if mapped is None:
            raise ValueError(f"unknown legacy criterion identifier: {legacy_id!r}")
        if mapped != criterion_id:
            raise ValueError(
                f"legacy criterion {legacy_id!r} maps to {mapped.value}, "
                f"not requested criterion {criterion_id.value}"
            )
    return _criterion(
        criterion_id,
        phase_status,
        str(old.get("reason") or "No explanation was provided."),
        passed=passed,
        evidence=[evidence],
        detected_errors=[] if passed is not False else [str(old.get("reason") or "criterion_failed")],
        expected=old.get("expected"),
        actual=old.get("actual"),
        evaluator_name=evaluator_name,
    )


def evaluate_response_language(scenario: Any, captured: Any) -> CriterionEvaluation:
    case = _mapping(scenario)
    record = _mapping(captured)
    text = _captured_text(record if record else captured)
    expected = str(
        case.get("expected_response_language")
        or case.get("language")
        or ""
    ).strip()
    if expected not in SUPPORTED_LANGUAGES:
        return _criterion(
            CriterionId.RESPONSE_LANGUAGE,
            EvaluationStatus.PENDING,
            "Expected response language is missing or unsupported.",
            evidence=[EvaluationEvidence(
                evidence_type="response_language_expectation",
                response_excerpt=text[:500] or None,
                expected_value=expected or None,
                actual_value=None,
            )],
            expected=expected or None,
            actual=None,
            evaluator_name="deterministic_response_language_evaluator",
        )

    actual = record.get("detected_language") or record.get("detected_response_language")
    if actual is None:
        actual = record.get("vocal_language")
    if actual is None:
        actual = record.get("response_language")
    actual = str(actual).strip() if isinstance(actual, str) and actual.strip() else None

    evidence = EvaluationEvidence(
        evidence_type="response_language_detection",
        response_excerpt=text[:500] or None,
        expected_value=expected,
        actual_value=actual,
        evidence_source="captured response metadata and Unicode script detection",
    )

    if not text:
        return _criterion(
            CriterionId.RESPONSE_LANGUAGE,
            EvaluationStatus.PENDING,
            "Response text is missing, so actual language cannot be verified.",
            evidence=[evidence],
            expected=expected,
            actual=actual,
            evaluator_name="deterministic_response_language_evaluator",
        )

    alphabetic = len(re.findall(r"[^\W\d_]", text, flags=re.UNICODE))
    if alphabetic < 6:
        return _criterion(
            CriterionId.RESPONSE_LANGUAGE,
            EvaluationStatus.PENDING,
            "Response is too short or contains insufficient alphabetic evidence for reliable language detection.",
            evidence=[evidence],
            expected=expected,
            actual=actual,
            evaluator_name="deterministic_response_language_evaluator",
        )

    if actual is None:
        return _criterion(
            CriterionId.RESPONSE_LANGUAGE,
            EvaluationStatus.PENDING,
            "Actual response language was not detected; expected language is not used as detected language.",
            evidence=[evidence],
            expected=expected,
            actual=None,
            evaluator_name="deterministic_response_language_evaluator",
        )

    if actual not in SUPPORTED_LANGUAGES:
        return _criterion(
            CriterionId.RESPONSE_LANGUAGE,
            EvaluationStatus.PENDING,
            f"Detected language {actual!r} is outside the supported six-language contract.",
            evidence=[evidence],
            expected=expected,
            actual=actual,
            evaluator_name="deterministic_response_language_evaluator",
        )

    if actual.casefold() != expected.casefold():
        return _criterion(
            CriterionId.RESPONSE_LANGUAGE,
            EvaluationStatus.FAIL,
            f"Detected response language {actual} differs from expected language {expected}.",
            passed=False,
            evidence=[evidence],
            detected_errors=[f"language_mismatch:{actual}!={expected}"],
            expected=expected,
            actual=actual,
            evaluator_name="deterministic_response_language_evaluator",
        )

    script = detect_script(text)
    expected_script = SCRIPT_BY_LANGUAGE[expected]
    if script == "Latin" and expected_script != "Latin":
        return _criterion(
            CriterionId.RESPONSE_LANGUAGE,
            EvaluationStatus.FAIL,
            f"Detected language metadata is {actual}, but the response uses Latin script instead of {expected_script}.",
            passed=False,
            evidence=[evidence],
            detected_errors=[f"script_mismatch:{script}!={expected_script}"],
            expected={"language": expected, "script": expected_script},
            actual={"language": actual, "script": script},
            evaluator_name="deterministic_response_language_evaluator",
        )
    if expected_script == "Devanagari" and script != "Devanagari":
        return _criterion(
            CriterionId.RESPONSE_LANGUAGE,
            EvaluationStatus.FAIL,
            "The response script does not match the expected Hindi Devanagari script.",
            passed=False,
            evidence=[evidence],
            detected_errors=[f"script_mismatch:{script}!={expected_script}"],
            expected={"language": expected, "script": expected_script},
            actual={"language": actual, "script": script},
            evaluator_name="deterministic_response_language_evaluator",
        )
    if expected_script != "Latin" and script != expected_script:
        return _criterion(
            CriterionId.RESPONSE_LANGUAGE,
            EvaluationStatus.FAIL,
            f"Detected script {script} differs from expected script {expected_script}.",
            passed=False,
            evidence=[evidence],
            detected_errors=[f"script_mismatch:{script}!={expected_script}"],
            expected={"language": expected, "script": expected_script},
            actual={"language": actual, "script": script},
            evaluator_name="deterministic_response_language_evaluator",
        )

    return _criterion(
        CriterionId.RESPONSE_LANGUAGE,
        EvaluationStatus.PASS,
        f"Actual response language {actual} matches expected language {expected}.",
        passed=True,
        evidence=[evidence],
        expected=expected,
        actual=actual,
        evaluator_name="deterministic_response_language_evaluator",
    )


def evaluate_disclaimer(
    scenario: Any,
    captured: Any,
    *,
    now_ist: datetime | None = None,
) -> CriterionEvaluation:
    case = _mapping(scenario)
    record = _mapping(captured)
    text = _captured_text(record)
    record["final_answer_text"] = text
    required = case.get("requires_two_hour_disclaimer")
    if required is None:
        required = case.get("expect_two_hour_disclaimer")
    status = _normalize_status(case.get("disclaimer_verification_status"))

    if required is False:
        return _criterion(
            CriterionId.TWO_HOUR_DISCLAIMER,
            EvaluationStatus.NOT_APPLICABLE,
            "A two-hour disclaimer is not required by this scenario.",
            evidence=[EvaluationEvidence(
                evidence_type="disclaimer_expectation",
                response_excerpt=text[:500] or None,
                expected_value={"required": False},
                actual_value={"verification_status": status or None},
            )],
            expected=False,
            actual={"required": False},
            evaluator_name="deterministic_disclaimer_evaluator",
        )
    if required is None:
        return _criterion(
            CriterionId.TWO_HOUR_DISCLAIMER,
            EvaluationStatus.PENDING,
            "Disclaimer applicability could not be determined from scenario expectations.",
            evidence=[EvaluationEvidence(
                evidence_type="disclaimer_expectation",
                response_excerpt=text[:500] or None,
                expected_value=None,
                actual_value={"verification_status": status or None},
            )],
            expected=None,
            actual={"required": None, "verification_status": status or None},
            evaluator_name="deterministic_disclaimer_evaluator",
        )
    if required is not True:
        return _criterion(
            CriterionId.TWO_HOUR_DISCLAIMER,
            EvaluationStatus.ERROR,
            "Disclaimer requirement metadata is malformed; expected a boolean or null.",
            evidence=[EvaluationEvidence(
                evidence_type="disclaimer_expectation",
                actual_value=required,
            )],
            detected_errors=["malformed_disclaimer_requirement"],
            evaluator_name="deterministic_disclaimer_evaluator",
        )
    if status not in {"verified", "not_applicable"}:
        return _criterion(
            CriterionId.TWO_HOUR_DISCLAIMER,
            EvaluationStatus.PENDING,
            "A required disclaimer is awaiting verification or its localized translation is unverified.",
            evidence=[EvaluationEvidence(
                evidence_type="disclaimer_expectation",
                response_excerpt=text[:500] or None,
                expected_value={"required": True, "verification_status": "verified"},
                actual_value={"required": True, "verification_status": status or None},
            )],
            expected={"required": True, "verification_status": "verified"},
            actual={"required": True, "verification_status": status or None},
            evaluator_name="deterministic_disclaimer_evaluator",
        )

    record["vocal_language"] = (
        record.get("vocal_language")
        or record.get("detected_language")
        or record.get("response_language")
        or case.get("language")
        or case.get("expected_response_language")
    )
    record["script_language"] = record.get("script_language") or case.get("script_language")
    case.setdefault("expect_two_hour_disclaimer", required)
    if "scenario_type" not in case:
        coverage = case.get("coverage_status")
        if coverage:
            case["scenario_type"] = coverage
    old = validate_two_hour_disclaimer(case, record, now_ist=now_ist)
    return _convert_existing_result(
        old,
        "deterministic_disclaimer_evaluator",
        CriterionId.TWO_HOUR_DISCLAIMER,
    )


def evaluate_language_consistency(scenario: Any, captured: Any) -> CriterionEvaluation:
    case = _mapping(scenario)
    record = _mapping(captured)
    text = _captured_text(record)
    if not text:
        return _criterion(
            CriterionId.LANGUAGE_CONSISTENCY,
            EvaluationStatus.PENDING,
            "Response text is missing, so language consistency cannot be verified.",
            evidence=[EvaluationEvidence(
                evidence_type="missing_response_text",
                identified_issue="response_text is missing",
            )],
            evaluator_name="deterministic_language_consistency_evaluator",
        )
    record["final_answer_text"] = text
    actual_language = (
        record.get("detected_language")
        or record.get("detected_response_language")
        or record.get("vocal_language")
        or record.get("response_language")
    )
    record["vocal_language"] = actual_language if isinstance(actual_language, str) else None
    record["script_language"] = record.get("script_language") or case.get("script_language")
    old = validate_language_switching(case, record)
    return _convert_existing_result(
        old,
        "deterministic_language_consistency_evaluator",
        CriterionId.LANGUAGE_CONSISTENCY,
    )


def _verified_entry(entry: Mapping[str, Any]) -> bool:
    status = _normalize_status(entry.get("validation_status"))
    return status in {"validated", "verified"}


def evaluate_terminology(
    scenario: Any,
    captured: Any,
    glossary_path: str | Path = DEFAULT_GLOSSARY_PATH,
) -> CriterionEvaluation:
    """Evaluate only verified agricultural terminology entries."""
    case = _mapping(scenario)
    text = _captured_text(captured)

    required = case.get("terminology_validation_required")
    relevant = case.get("relevant_terminology")
    if not isinstance(relevant, list):
        relevant = []

    if required is False:
        return _criterion(
            CriterionId.AGRICULTURAL_TERMINOLOGY,
            EvaluationStatus.NOT_APPLICABLE,
            "Agricultural terminology verification is not required for this scenario.",
            evidence=[],
            expected=False,
            actual=None,
            evaluator_name="deterministic_terminology_evaluator",
        )
    if required is None:
        return _criterion(
            CriterionId.AGRICULTURAL_TERMINOLOGY,
            EvaluationStatus.PENDING,
            "Terminology verification applicability could not be determined.",
            evidence=[],
            evaluator_name="deterministic_terminology_evaluator",
        )
    if required is not True:
        return _criterion(
            CriterionId.AGRICULTURAL_TERMINOLOGY,
            EvaluationStatus.ERROR,
            "Terminology requirement metadata is malformed; expected a boolean.",
            evidence=[],
            detected_errors=["malformed_terminology_requirement"],
            evaluator_name="deterministic_terminology_evaluator",
        )

    glossary = Path(glossary_path)
    if not glossary.exists():
        return _criterion(
            CriterionId.AGRICULTURAL_TERMINOLOGY,
            EvaluationStatus.PENDING,
            "Agricultural terminology glossary is unavailable.",
            evidence=[EvaluationEvidence(
                evidence_type="missing_glossary",
                evidence_source=str(glossary),
            )],
            evaluator_name="deterministic_terminology_evaluator",
        )
    try:
        payload = json.loads(glossary.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return _criterion(
            CriterionId.AGRICULTURAL_TERMINOLOGY,
            EvaluationStatus.ERROR,
            f"Agricultural terminology glossary is malformed: {exc}",
            evidence=[EvaluationEvidence(
                evidence_type="malformed_glossary",
                evidence_source=str(glossary),
                identified_issue=str(exc),
            )],
            detected_errors=["malformed_glossary"],
            evaluator_name="deterministic_terminology_evaluator",
        )
    except OSError as exc:
        return _criterion(
            CriterionId.AGRICULTURAL_TERMINOLOGY,
            EvaluationStatus.PENDING,
            f"Agricultural terminology glossary could not be read: {exc}",
            evidence=[EvaluationEvidence(
                evidence_type="unreadable_glossary",
                evidence_source=str(glossary),
                identified_issue=str(exc),
            )],
            evaluator_name="deterministic_terminology_evaluator",
        )
    if not isinstance(payload, dict) or not isinstance(payload.get("terms"), list):
        return _criterion(
            CriterionId.AGRICULTURAL_TERMINOLOGY,
            EvaluationStatus.ERROR,
            "Agricultural terminology glossary has an invalid top-level structure.",
            evidence=[EvaluationEvidence(
                evidence_type="malformed_glossary",
                evidence_source=str(glossary),
            )],
            detected_errors=["malformed_glossary_structure"],
            evaluator_name="deterministic_terminology_evaluator",
        )

    entries = {
        str(entry.get("canonical_en") or "").strip().casefold(): entry
        for entry in (payload.get("terms") or [])
        if isinstance(entry, dict) and entry.get("canonical_en")
    }
    language = str(
        case.get("language")
        or case.get("expected_response_language")
        or _get(captured, "language")
        or ""
    ).strip()
    if language not in SUPPORTED_LANGUAGES:
        return _criterion(
            CriterionId.AGRICULTURAL_TERMINOLOGY,
            EvaluationStatus.PENDING,
            "Target language is missing or unsupported for terminology verification.",
            evidence=[],
            expected={"language": language or None, "relevant_terminology": relevant},
            evaluator_name="deterministic_terminology_evaluator",
        )
    if not relevant:
        return _criterion(
            CriterionId.AGRICULTURAL_TERMINOLOGY,
            EvaluationStatus.PENDING,
            "Terminology verification is required but no relevant glossary terms were identified.",
            evidence=[],
            expected={"language": language, "relevant_terminology": []},
            evaluator_name="deterministic_terminology_evaluator",
        )

    missing_entries: list[str] = []
    unverified_entries: list[str] = []
    errors: list[str] = []
    excerpts: list[EvaluationEvidence] = []

    for canonical in relevant:
        name = str(canonical).strip()
        entry = entries.get(name.casefold())
        if entry is None:
            missing_entries.append(name)
            continue
        if not _verified_entry(entry):
            unverified_entries.append(name)
            continue

        translations = entry.get("translations")
        approved = entry.get("accepted_transliterations") or []
        verified_translation = (
            translations.get(language)
            if isinstance(translations, dict)
            else None
        )
        if not isinstance(verified_translation, str) or not verified_translation.strip():
            unverified_entries.append(name)
            continue

        alternatives = [
            part.strip()
            for part in re.split(r"\s*/\s*", verified_translation)
            if part.strip()
        ]
        alternatives.extend(
            str(item).strip()
            for item in approved
            if isinstance(item, str) and item.strip()
        )
        matched = any(
            re.search(r"(?<!\w)" + re.escape(option) + r"(?!\w)", text, re.IGNORECASE)
            for option in alternatives
            if option
        )
        if matched:
            continue

        if re.search(r"(?<!\w)" + re.escape(name) + r"(?!\w)", text, re.IGNORECASE):
            # Canonical English is an allowable technical term, not an immediate failure.
            continue

        errors.append(name)
        excerpts.append(
            EvaluationEvidence(
                evidence_type="incorrect_terminology",
                response_excerpt=text[:500],
                expected_value={"canonical": name, "translations": alternatives},
                actual_value=None,
                evidence_source=str(entry.get("source_reference") or glossary_path),
            )
        )

    if missing_entries:
        return _criterion(
            CriterionId.AGRICULTURAL_TERMINOLOGY,
            EvaluationStatus.PENDING,
            "Verified glossary entries are unavailable for one or more relevant terms.",
            evidence=excerpts,
            detected_errors=[],
            expected={"missing_entries": missing_entries, "relevant_terminology": relevant},
            actual={"response_text_available": bool(text)},
            evaluator_name="deterministic_terminology_evaluator",
        )
    if unverified_entries and not errors:
        return _criterion(
            CriterionId.AGRICULTURAL_TERMINOLOGY,
            EvaluationStatus.PENDING,
            "Relevant terminology translations are null or not yet verified.",
            evidence=excerpts,
            expected={"unverified_entries": unverified_entries},
            actual={"response_text_available": bool(text)},
            evaluator_name="deterministic_terminology_evaluator",
        )
    if errors:
        return _criterion(
            CriterionId.AGRICULTURAL_TERMINOLOGY,
            EvaluationStatus.FAIL,
            "One or more verified agricultural terms use an incorrect or missing translation.",
            passed=False,
            evidence=excerpts,
            detected_errors=[f"incorrect_translation:{name}" for name in errors],
            expected={"translations_required": {name: entries[name.casefold()].get("translations", {}).get(language) for name in errors}},
            actual={"missing_or_incorrect_terms": errors},
            evaluator_name="deterministic_terminology_evaluator",
        )
    return _criterion(
        CriterionId.AGRICULTURAL_TERMINOLOGY,
        EvaluationStatus.PASS,
        "No verified agricultural terminology errors were detected.",
        passed=True,
        evidence=[],
        expected={"relevant_terminology": relevant, "language": language},
        actual={"verified_terms_checked": len(relevant)},
        evaluator_name="deterministic_terminology_evaluator",
    )


evaluate_retrieval_tool_behavior = evaluate_retrieval
evaluate_two_hour_disclaimer = evaluate_disclaimer
