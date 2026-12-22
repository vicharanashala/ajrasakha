"""Schema and validation helpers for Phase 2 multilingual scenarios."""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any


DOMAINS = (
    "Weather",
    "Pest",
    "Government Schemes",
    "Soil",
    "Market",
)

DOMAIN_ROUTING = {
    "Weather": {"Weather tool": False},
    "Pest": {"GDB": True},
    # Phase 4 authoritative expectations route Government Schemes through GDB;
    # retain the legacy specialist label for Phase 2–3 compatibility.
    "Government Schemes": {"Government Schemes tool": False, "GDB": True},
    "Soil": {"Soil tool": False, "GDB": True},
    "Market": {"Daily Price tool": False},
}
EXPECTED_COMPONENTS = tuple(
    dict.fromkeys(
        component
        for routes in DOMAIN_ROUTING.values()
        for component in routes
    )
)

SCENARIO_TYPES = ("covered", "uncovered", "pending_verification")

REQUIRED_FIELDS = (
    "scenario_id",
    "domain",
    "subcategory",
    "crop",
    "location",
    "question_en",
    "expected_component",
    "expected_gdb",
    "expected_gdb_question_id",
    "expected_response_language",
    "expected_behaviour",
    "evaluation_notes",
    "scenario_type",
    "requires_external_validation",
)


def validate_scenarios(scenarios: Iterable[Any]) -> list[str]:
    """Return schema and cross-field validation errors."""
    errors: list[str] = []
    if isinstance(scenarios, (str, bytes, Mapping)):
        return ["scenarios must be an iterable of scenario dictionaries"]

    try:
        iterator = iter(scenarios)
    except TypeError:
        return ["scenarios must be an iterable of scenario dictionaries"]

    items: list[Any] = []
    try:
        items.extend(iterator)
    except Exception as exc:
        errors.append(
            f"could not read all scenarios: {type(exc).__name__}: {exc}"
        )

    if len(items) != 30:
        errors.append(f"expected 30 scenarios, found {len(items)}")

    counts = {domain: 0 for domain in DOMAINS}
    ids: set[str] = set()

    for index, scenario in enumerate(items, start=1):
        label = f"scenario[{index}]"
        if not isinstance(scenario, dict):
            errors.append(f"{label}: scenario must be a dictionary")
            continue

        missing = [field for field in REQUIRED_FIELDS if field not in scenario]
        if missing:
            errors.append(f"{label}: missing required fields: {', '.join(missing)}")

        scenario_id = scenario.get("scenario_id")
        if "scenario_id" in scenario and (
            not isinstance(scenario_id, str) or not scenario_id.strip()
        ):
            errors.append(f"{label}: scenario_id must be a non-empty string")
        elif isinstance(scenario_id, str) and scenario_id in ids:
            errors.append(f"{label}: duplicate scenario_id {scenario_id}")
        elif isinstance(scenario_id, str):
            ids.add(scenario_id)

        domain = scenario.get("domain")
        domain_is_valid = isinstance(domain, str) and domain in DOMAINS
        if "domain" in scenario and not domain_is_valid:
            errors.append(f"{label}: invalid domain {domain!r}")
        elif domain_is_valid:
            counts[domain] += 1

        if "subcategory" in scenario and (
            not isinstance(scenario["subcategory"], str)
            or not scenario["subcategory"].strip()
        ):
            errors.append(f"{label}: subcategory must be a non-empty string")

        if "crop" in scenario:
            crop = scenario["crop"]
            if crop is not None and (
                not isinstance(crop, str) or not crop.strip()
            ):
                errors.append(f"{label}: crop must be a non-empty string or null")

        if "location" in scenario:
            location = scenario["location"]
            if location is not None:
                if not isinstance(location, dict):
                    errors.append(f"{label}: location must be a dictionary or null")
                else:
                    for field in ("state", "district"):
                        value = location.get(field)
                        if not isinstance(value, str) or not value.strip():
                            errors.append(
                                f"{label}: location.{field} must be a non-empty string"
                            )

        for field in (
            "question_en",
            "expected_behaviour",
            "evaluation_notes",
        ):
            if field in scenario and (
                not isinstance(scenario[field], str) or not scenario[field].strip()
            ):
                errors.append(f"{label}: {field} must be a non-empty string")

        component = scenario.get("expected_component")
        if "expected_component" in scenario and component not in EXPECTED_COMPONENTS:
            errors.append(f"{label}: invalid expected_component {component!r}")

        expected_gdb = scenario.get("expected_gdb")
        if "expected_gdb" in scenario and not isinstance(expected_gdb, bool):
            errors.append(f"{label}: expected_gdb must be a boolean")

        scenario_type = scenario.get("scenario_type")
        if "scenario_type" in scenario and scenario_type not in SCENARIO_TYPES:
            errors.append(f"{label}: invalid scenario_type {scenario_type!r}")

        if "expected_response_language" in scenario and (
            scenario["expected_response_language"] != "English"
        ):
            errors.append(
                f"{label}: expected_response_language must be 'English'"
            )

        if "requires_external_validation" in scenario and not isinstance(
            scenario["requires_external_validation"], bool
        ):
            errors.append(f"{label}: requires_external_validation must be a boolean")

        if domain_is_valid:
            component_gdb_routes = DOMAIN_ROUTING[domain]
            if "expected_component" in scenario and (
                not isinstance(component, str) or component not in component_gdb_routes
            ):
                errors.append(
                    f"{label}: component {component!r} is not valid for domain "
                    f"{domain!r}; expected one of {tuple(component_gdb_routes)}"
                )
            if "expected_gdb" in scenario and isinstance(expected_gdb, bool):
                allowed_gdb_values = set(component_gdb_routes.values())
                if expected_gdb not in allowed_gdb_values:
                    errors.append(
                        f"{label}: domain {domain!r} does not support "
                        f"expected_gdb={expected_gdb}"
                    )
                elif isinstance(component, str) and component in component_gdb_routes:
                    if expected_gdb != component_gdb_routes[component]:
                        errors.append(
                            f"{label}: expected_gdb must be "
                            f"{component_gdb_routes[component]} for component "
                            f"{component!r}"
                        )

        if "expected_gdb_question_id" in scenario:
            gdb_id = scenario["expected_gdb_question_id"]
            if gdb_id is not None and (
                not isinstance(gdb_id, str) or not gdb_id.strip()
            ):
                errors.append(
                    f"{label}: expected_gdb_question_id must be null or a "
                    "non-empty string"
                )

            if isinstance(expected_gdb, bool):
                if not expected_gdb and gdb_id is not None:
                    errors.append(
                        f"{label}: non-GDB scenarios must have a null "
                        "expected_gdb_question_id"
                    )
                elif expected_gdb and gdb_id is None:
                    if scenario_type != "pending_verification":
                        errors.append(
                            f"{label}: a null GDB ID requires "
                            "scenario_type='pending_verification'"
                        )
                elif expected_gdb and isinstance(gdb_id, str):
                    if gdb_id.strip().casefold() == "pending":
                        if scenario_type != "pending_verification":
                            errors.append(
                                f"{label}: a pending GDB ID requires "
                                "scenario_type='pending_verification'"
                            )

    for domain, count in counts.items():
        if count != 6:
            errors.append(f"domain {domain}: expected 6 scenarios, found {count}")

    return errors


def load_scenarios(path: Path) -> list[dict[str, Any]]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, list):
        raise ValueError("scenario file must contain a JSON array")
    return payload


# ---------------------------------------------------------------------------
# Phase 6A evaluation schemas
# ---------------------------------------------------------------------------

from datetime import datetime, timezone
from enum import Enum
from typing import Any

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictFloat,
    StrictStr,
    field_validator,
    model_validator,
)


class CriterionId(str, Enum):
    RETRIEVAL_TOOL_BEHAVIOR = "retrieval_tool_behavior"
    RESPONSE_LANGUAGE = "response_language"
    TWO_HOUR_DISCLAIMER = "two_hour_disclaimer"
    LANGUAGE_CONSISTENCY = "language_consistency"
    AGRICULTURAL_TERMINOLOGY = "agricultural_terminology"
    ANSWER_RELEVANCE = "answer_relevance"
    FACTUAL_FAITHFULNESS = "factual_faithfulness"
    AGRICULTURAL_CORRECTNESS = "agricultural_correctness"
    COMPLETENESS = "completeness"
    PRACTICAL_USEFULNESS_CLARITY = "practical_usefulness_clarity"


# Compatibility aliases for integrations that use the existing validator names.
CRITERION_RETRIEVAL_TOOL_BEHAVIOR = CriterionId.RETRIEVAL_TOOL_BEHAVIOR
CRITERION_RESPONSE_LANGUAGE = CriterionId.RESPONSE_LANGUAGE
CRITERION_TWO_HOUR_DISCLAIMER = CriterionId.TWO_HOUR_DISCLAIMER
CRITERION_LANGUAGE_CONSISTENCY = CriterionId.LANGUAGE_CONSISTENCY
CRITERION_AGRICULTURAL_TERMINOLOGY = CriterionId.AGRICULTURAL_TERMINOLOGY
CRITERION_ANSWER_RELEVANCE = CriterionId.ANSWER_RELEVANCE
CRITERION_FACTUAL_FAITHFULNESS = CriterionId.FACTUAL_FAITHFULNESS
CRITERION_AGRICULTURAL_CORRECTNESS = CriterionId.AGRICULTURAL_CORRECTNESS
CRITERION_COMPLETENESS = CriterionId.COMPLETENESS
CRITERION_PRACTICAL_USEFULNESS_CLARITY = CriterionId.PRACTICAL_USEFULNESS_CLARITY


class EvaluationStatus(str, Enum):
    PASS = "PASS"
    FAIL = "FAIL"
    PENDING = "PENDING"
    ERROR = "ERROR"
    NOT_APPLICABLE = "NOT_APPLICABLE"


class EvaluationEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")

    evidence_type: StrictStr
    response_excerpt: StrictStr | None = None
    expected_value: Any = None
    actual_value: Any = None
    tool_invocation_metadata: dict[str, Any] = Field(default_factory=dict)
    gdb_retrieval_metadata: dict[str, Any] = Field(default_factory=dict)
    evidence_source: StrictStr | None = None
    original_query: StrictStr | None = None
    trusted_reference_excerpt: StrictStr | None = None
    identified_issue: StrictStr | None = None
    score: StrictFloat | None = Field(default=None, ge=0.0, le=1.0)

    @field_validator("score", mode="before")
    @classmethod
    def reject_boolean_score(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("scores must be numeric, booleans are not accepted")
        return value

    @field_validator("evidence_type", mode="before")
    @classmethod
    def clean_evidence_type(cls, value: Any) -> str:
        if not isinstance(value, str) or not value.strip():
            raise ValueError("evidence_type must be a non-empty string")
        return value.strip()


class CriterionEvaluation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    criterion_id: CriterionId
    status: EvaluationStatus
    passed: bool | None = None
    explanation: StrictStr
    supporting_evidence: list[EvaluationEvidence] = Field(default_factory=list)
    detected_errors: list[StrictStr] = Field(default_factory=list)
    expected_value: Any = None
    actual_value: Any = None
    evaluator_name: StrictStr
    confidence: StrictFloat | None = Field(default=None, ge=0.0, le=1.0)
    score: StrictFloat | None = Field(default=None, ge=0.0, le=1.0)

    @field_validator("confidence", "score", mode="before")
    @classmethod
    def reject_boolean_numeric_score(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("scores and confidence must be numeric, booleans are not accepted")
        return value

    @model_validator(mode="after")
    def validate_status_outcome(self) -> "CriterionEvaluation":
        if self.status == EvaluationStatus.PASS and self.passed is not True:
            raise ValueError("PASS status requires passed=True")
        if self.status == EvaluationStatus.FAIL and self.passed is not False:
            raise ValueError("FAIL status requires passed=False")
        if self.status in {
            EvaluationStatus.PENDING,
            EvaluationStatus.ERROR,
            EvaluationStatus.NOT_APPLICABLE,
        } and self.passed is not None:
            raise ValueError(
                f"{self.status.value} status must use passed=None"
            )
        return self


class ResponseEvaluation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scenario_id: StrictStr
    execution_result_id: StrictStr | None = None
    domain: StrictStr
    expected_response_language: StrictStr
    detected_response_language: StrictStr | None = None
    evaluation_timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    criterion_results: list[CriterionEvaluation] = Field(default_factory=list)
    overall_status: EvaluationStatus
    passed_count: int = 0
    failed_count: int = 0
    pending_count: int = 0
    not_applicable_count: int = 0
    error_count: int = 0
    evaluation_errors: list[StrictStr] = Field(default_factory=list)
    evaluation_mode: StrictStr | None = None
    semantic_enabled: bool = False
    overall_score: StrictFloat | None = Field(default=None, ge=0.0, le=1.0)
    semantic_score: StrictFloat | None = Field(default=None, ge=0.0, le=1.0)

    @field_validator("overall_score", "semantic_score", mode="before")
    @classmethod
    def reject_boolean_aggregate_score(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("aggregate scores must be numeric, booleans are not accepted")
        return value

    @model_validator(mode="after")
    def validate_response_evaluation(self) -> "ResponseEvaluation":
        ids = [item.criterion_id for item in self.criterion_results]
        if len(ids) != len(set(ids)):
            raise ValueError("duplicate criterion results are not allowed")

        actual = {
            "passed": sum(r.status == EvaluationStatus.PASS for r in self.criterion_results),
            "failed": sum(r.status == EvaluationStatus.FAIL for r in self.criterion_results),
            "pending": sum(r.status == EvaluationStatus.PENDING for r in self.criterion_results),
            "not_applicable": sum(r.status == EvaluationStatus.NOT_APPLICABLE for r in self.criterion_results),
            "error": sum(r.status == EvaluationStatus.ERROR for r in self.criterion_results),
        }
        declared = {
            "passed": self.passed_count,
            "failed": self.failed_count,
            "pending": self.pending_count,
            "not_applicable": self.not_applicable_count,
            "error": self.error_count,
        }
        if declared != actual:
            raise ValueError(
                f"inconsistent criterion counts: declared={declared}, actual={actual}"
            )

        applicable = [
            r for r in self.criterion_results
            if r.status not in {EvaluationStatus.NOT_APPLICABLE, EvaluationStatus.PENDING}
        ]
        if actual["error"]:
            expected_status = EvaluationStatus.ERROR
        elif actual["failed"]:
            expected_status = EvaluationStatus.FAIL
        elif actual["pending"]:
            expected_status = EvaluationStatus.PENDING
        elif applicable and all(r.status == EvaluationStatus.PASS for r in applicable):
            expected_status = EvaluationStatus.PASS
        elif not applicable:
            expected_status = EvaluationStatus.NOT_APPLICABLE
        else:
            expected_status = EvaluationStatus.PENDING

        if self.overall_status != expected_status:
            raise ValueError(
                f"contradictory overall status {self.overall_status.value}: "
                f"expected {expected_status.value}"
            )
        return self


TARGET_LANGUAGES: tuple[str, ...] = (
    "English",
    "Hindi",
    "Kannada",
    "Tamil",
    "Punjabi",
    "Telugu",
)

LANGUAGE_CODES: dict[str, str] = {
    "English": "en",
    "Hindi": "hi",
    "Kannada": "kn",
    "Tamil": "ta",
    "Punjabi": "pa",
    "Telugu": "te",
}

LANGUAGE_SCRIPTS: dict[str, str] = {
    "English": "English",
    "Hindi": "Devanagari",
    "Kannada": "Kannada",
    "Tamil": "Tamil",
    "Punjabi": "Gurmukhi",
    "Telugu": "Telugu",
}

TRANSLATION_STATUSES: tuple[str, ...] = (
    "source_english",
    "validated",
    "needs_review",
)

LOCALIZED_REQUIRED_FIELDS: tuple[str, ...] = (
    "case_id",
    "scenario_id",
    "domain",
    "subcategory",
    "crop",
    "location",
    "language",
    "script_language",
    "query_text",
    "expected_component",
    "expected_gdb",
    "expected_gdb_question_id",
    "expected_behaviour",
    "evaluation_notes",
    "scenario_type",
    "expect_two_hour_disclaimer",
    "translation_status",
    "requires_external_validation",
)


def make_case_id(scenario_id: str, language: str) -> str:
    """Build deterministic case_id such as ``weather-001__hi``."""
    code = LANGUAGE_CODES.get(language)
    if not code:
        raise ValueError(f"Unsupported target language: {language!r}")
    return f"{scenario_id}__{code}"


def build_localized_cases_from_scenarios(
    scenarios: Iterable[dict[str, Any]],
    *,
    languages: tuple[str, ...] = TARGET_LANGUAGES,
) -> list[dict[str, Any]]:
    """Expand the 30 English scenarios into 180 localized test case records.

    Non-English ``query_text`` values are left ``None`` with
    ``translation_status="needs_review"`` until native-speaker / agri-team
    translations are provided.
    """
    cases: list[dict[str, Any]] = []
    for scenario in scenarios:
        scenario_id = scenario["scenario_id"]
        scenario_type = scenario["scenario_type"]
        if scenario_type == "uncovered":
            expect_two_hour: bool | None = True
        elif scenario_type == "covered":
            expect_two_hour = False
        else:
            expect_two_hour = None

        for language in languages:
            is_english = language == "English"
            cases.append(
                {
                    "case_id": make_case_id(scenario_id, language),
                    "scenario_id": scenario_id,
                    "domain": scenario["domain"],
                    "subcategory": scenario["subcategory"],
                    "crop": scenario.get("crop"),
                    "location": scenario.get("location"),
                    "language": language,
                    "script_language": LANGUAGE_SCRIPTS[language],
                    "query_text": scenario["question_en"] if is_english else None,
                    "expected_component": scenario["expected_component"],
                    "expected_gdb": scenario["expected_gdb"],
                    "expected_gdb_question_id": scenario.get("expected_gdb_question_id"),
                    "expected_behaviour": scenario["expected_behaviour"],
                    "evaluation_notes": scenario["evaluation_notes"],
                    "scenario_type": scenario_type,
                    "expect_two_hour_disclaimer": expect_two_hour,
                    "translation_status": "source_english" if is_english else "needs_review",
                    "requires_external_validation": scenario["requires_external_validation"],
                }
            )
    return cases


def validate_localized_cases(
    cases: Iterable[Any],
    *,
    expected_count: int = 180,
) -> list[str]:
    """Validate structure and consistency of the 180-case localized dataset."""
    errors: list[str] = []
    if isinstance(cases, (str, bytes, Mapping)):
        return ["cases must be an iterable of case dictionaries"]

    try:
        items = list(cases)
    except TypeError:
        return ["cases must be an iterable of case dictionaries"]

    if expected_count and len(items) != expected_count:
        errors.append(f"expected {expected_count} localized cases, found {len(items)}")

    seen_case_ids: set[str] = set()
    scenario_langs: dict[str, set[str]] = {}

    for idx, case in enumerate(items, start=1):
        label = f"case[{idx}]"
        if not isinstance(case, dict):
            errors.append(f"{label}: case must be a dictionary")
            continue

        missing = [f for f in LOCALIZED_REQUIRED_FIELDS if f not in case]
        if missing:
            errors.append(f"{label}: missing required fields: {', '.join(missing)}")

        case_id = case.get("case_id")
        if not isinstance(case_id, str) or not case_id.strip():
            errors.append(f"{label}: case_id must be a non-empty string")
        elif case_id in seen_case_ids:
            errors.append(f"{label}: duplicate case_id {case_id}")
        else:
            seen_case_ids.add(case_id)

        scenario_id = case.get("scenario_id")
        language = case.get("language")
        if not isinstance(scenario_id, str) or not scenario_id.strip():
            errors.append(f"{label}: scenario_id must be a non-empty string")
        if language not in TARGET_LANGUAGES:
            errors.append(f"{label}: invalid language {language!r}")
        elif isinstance(scenario_id, str) and scenario_id.strip():
            scenario_langs.setdefault(scenario_id, set()).add(language)

        script_lang = case.get("script_language")
        if language in LANGUAGE_SCRIPTS and script_lang not in {LANGUAGE_SCRIPTS[language], "English"}:
            errors.append(
                f"{label}: script_language {script_lang!r} is not valid for {language!r}"
            )

        domain = case.get("domain")
        if domain not in DOMAINS:
            errors.append(f"{label}: invalid domain {domain!r}")

        t_status = case.get("translation_status")
        if t_status not in TRANSLATION_STATUSES:
            errors.append(f"{label}: invalid translation_status {t_status!r}")

        query_text = case.get("query_text")
        if query_text is not None and (not isinstance(query_text, str) or not query_text.strip()):
            errors.append(f"{label}: query_text must be null or a non-empty string")
        if query_text is None and t_status == "validated":
            errors.append(f"{label}: validated case cannot have null query_text")

        t_method = case.get("translation_method")
        t_review_state = case.get("translation_review_state")
        if t_status == "validated" and (
            t_method == "machine_draft" or t_review_state == "needs_native_review"
        ):
            errors.append(
                f"{label}: machine_draft / needs_native_review translation cannot be marked validated"
            )

        expect_2hr = case.get("expect_two_hour_disclaimer")
        if expect_2hr is not None and not isinstance(expect_2hr, bool):
            errors.append(f"{label}: expect_two_hour_disclaimer must be boolean or null")

    for sid, langs in scenario_langs.items():
        if langs != set(TARGET_LANGUAGES):
            missing_langs = sorted(set(TARGET_LANGUAGES) - langs)
            errors.append(f"scenario {sid}: missing languages {', '.join(missing_langs)}")

    return errors


def load_localized_cases(path: Path) -> list[dict[str, Any]]:
    """Load localized test cases JSON array from disk."""
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, list):
        raise ValueError("localized cases file must contain a JSON array")
    return payload
