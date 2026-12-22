"""Pydantic schemas and validation/report helpers for Phase 4 Tasks 4A and 4B."""

from __future__ import annotations

import json
from collections import Counter
from collections.abc import Iterable, Mapping
from enum import Enum
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictStr, field_validator, model_validator

from ajrasakha.evaluation.multilingual.schemas import (
    DOMAINS,
    LANGUAGE_SCRIPTS,
    TARGET_LANGUAGES,
)


class ExpectedComponent(str, Enum):
    weather_tool = "weather_tool"
    daily_price_tool = "daily_price_tool"
    golden_dataset = "golden_dataset"


class CoverageStatus(str, Enum):
    covered = "covered"
    uncovered = "uncovered"
    pending_verification = "pending_verification"


class GDBVerificationStatus(str, Enum):
    verified = "verified"
    pending_verification = "pending_verification"
    not_applicable = "not_applicable"


class RuntimeVerificationStatus(str, Enum):
    verified = "verified"
    pending_verification = "pending_verification"
    not_applicable = "not_applicable"


class TranslationVerificationStatus(str, Enum):
    verified = "verified"
    pending_translation = "pending_translation"
    pending_verification = "pending_verification"
    pending_native_review = "pending_native_review"
    draft = "draft"
    needs_correction = "needs_correction"
    not_applicable = "not_applicable"


class TerminologyVerificationStatus(str, Enum):
    verified = "verified"
    pending_verification = "pending_verification"
    not_applicable = "not_applicable"


class DisclaimerVerificationStatus(str, Enum):
    verified = "verified"
    pending_verification = "pending_verification"
    not_applicable = "not_applicable"


class ValidationStatus(str, Enum):
    verified = "verified"
    pending_verification = "pending_verification"
    needs_review = "needs_review"
    invalid = "invalid"


DOMAIN_COMPONENTS = {
    "Weather": ExpectedComponent.weather_tool,
    "Pest": ExpectedComponent.golden_dataset,
    "Government Schemes": ExpectedComponent.golden_dataset,
    "Soil": ExpectedComponent.golden_dataset,
    "Market": ExpectedComponent.daily_price_tool,
}


def _clean_required_text(value: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError("must be a non-empty, non-whitespace string")
    return value.strip()


class BaseExpectedRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    scenario_id: StrictStr
    domain: StrictStr
    expected_component: ExpectedComponent
    coverage_status: CoverageStatus
    validation_status: ValidationStatus = Field(alias="verification_status")
    verification_notes: StrictStr
    source_reference: StrictStr

    _clean_scenario_id = field_validator("scenario_id", "verification_notes", "source_reference", mode="before")(
        lambda value: _clean_required_text(value)
    )

    @model_validator(mode="after")
    def validate_domain_component(self) -> "BaseExpectedRecord":
        if self.domain not in DOMAINS:
            raise ValueError(f"invalid domain {self.domain!r}")
        if self.expected_component != DOMAIN_COMPONENTS[self.domain]:
            raise ValueError(
                f"component {self.expected_component.value!r} is not valid for domain {self.domain!r}"
            )
        if " and " in self.source_reference.lower() or self.source_reference.startswith(("http://", "https://")):
            raise ValueError("source_reference must be one exact repository-relative path or reference")
        if self.source_reference:
            repo = Path(__file__).resolve().parents[4]
            candidates = (
                repo / self.source_reference,
                repo / "ajrasakha" / self.source_reference,
            )
            if not any(candidate.is_file() for candidate in candidates):
                raise ValueError(f"source_reference does not identify a known repository file: {self.source_reference}")
        return self


class ScenarioExpectedResult(BaseExpectedRecord):
    expected_retrieval_behavior: StrictStr
    required_information: list[StrictStr] = Field(min_length=1)
    required_answer_elements: list[StrictStr] = Field(min_length=1)
    safety_and_uncertainty_constraints: list[StrictStr] = Field(min_length=1)
    unavailable_source_behavior: StrictStr
    evidence_needed_for_coverage: list[StrictStr] = Field(min_length=1)

    expected_gdb_id: StrictStr | None = None
    gdb_verification_status: GDBVerificationStatus
    gdb_evidence_required: list[StrictStr] = Field(default_factory=list)

    runtime_verification_status: RuntimeVerificationStatus
    runtime_evidence_required: StrictStr

    expert_follow_up_required: StrictBool | None = None
    requires_two_hour_disclaimer: StrictBool | None = None
    expected_disclaimer_language: StrictStr | None = None
    disclaimer_verification_status: DisclaimerVerificationStatus

    terminology_validation_required: StrictBool
    terminology_verification_status: TerminologyVerificationStatus
    relevant_terminology: list[StrictStr] = Field(default_factory=list)
    translation_verification_status: TranslationVerificationStatus = (
        TranslationVerificationStatus.pending_verification
    )

    allow_language_switching: StrictBool = False

    _clean_retrieval = field_validator(
        "expected_retrieval_behavior",
        "unavailable_source_behavior",
        "runtime_evidence_required",
        mode="before",
    )(lambda value: _clean_required_text(value))

    @model_validator(mode="after")
    def validate_scenario_consistency(self) -> "ScenarioExpectedResult":
        if self.allow_language_switching:
            raise ValueError("scenario-level language switching is prohibited")

        if self.domain in {"Weather", "Market"}:
            if self.gdb_verification_status != GDBVerificationStatus.not_applicable:
                raise ValueError("Weather and Market GDB verification status must be not_applicable")
            if self.expected_gdb_id is not None:
                raise ValueError("Weather and Market scenarios must not contain an expected_gdb_id")
        else:
            if self.gdb_verification_status == GDBVerificationStatus.not_applicable:
                raise ValueError("Pest, Soil and Government Schemes require GDB verification status")
            if self.gdb_verification_status == GDBVerificationStatus.verified:
                if self.expected_gdb_id is None:
                    raise ValueError("verified GDB records must contain an exact expected_gdb_id")
            elif self.expected_gdb_id is not None:
                raise ValueError("pending GDB records must not contain an unverified ID")

        if self.coverage_status == CoverageStatus.covered:
            if self.validation_status != ValidationStatus.verified:
                raise ValueError("covered source evidence must have verified validation_status")
        elif self.coverage_status == CoverageStatus.uncovered:
            if self.validation_status != ValidationStatus.verified:
                raise ValueError("confirmed uncovered source evidence must have verified validation_status")
        elif self.validation_status not in {
            ValidationStatus.pending_verification,
            ValidationStatus.needs_review,
        }:
            raise ValueError("pending coverage must use pending_verification or needs_review")

        if self.expert_follow_up_required is None:
            if self.requires_two_hour_disclaimer is not None:
                raise ValueError("disclaimer requirement cannot be determined without expert-follow-up determination")
            if self.disclaimer_verification_status != DisclaimerVerificationStatus.pending_verification:
                raise ValueError("undetermined expert follow-up must keep disclaimer verification pending")
        elif self.expert_follow_up_required:
            if self.requires_two_hour_disclaimer is not True:
                raise ValueError("expert-follow-up scenarios must require the two-hour disclaimer")
            if self.expected_disclaimer_language is None:
                raise ValueError("expert-follow-up scenarios require an expected disclaimer language")
        else:
            if self.requires_two_hour_disclaimer is not False:
                raise ValueError("scenarios without expert follow-up must set requires_two_hour_disclaimer=false")
            if self.expected_disclaimer_language is not None:
                raise ValueError("scenarios without expert follow-up must not define a disclaimer language")

        return self


class LanguageExpectedResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scenario_id: StrictStr
    test_case_id: StrictStr
    domain: StrictStr
    language: StrictStr
    expected_response_language: StrictStr
    expected_response_script: StrictStr
    translated_query_reference: StrictStr
    translation_verification_status: TranslationVerificationStatus
    terminology_validation_required: StrictBool
    terminology_verification_status: TerminologyVerificationStatus
    relevant_terminology: list[StrictStr] = Field(default_factory=list)
    expert_follow_up_required: StrictBool | None = None
    requires_two_hour_disclaimer: StrictBool | None = None
    expected_disclaimer_language: StrictStr | None = None
    disclaimer_verification_status: DisclaimerVerificationStatus
    language_specific_expected_behavior: StrictStr
    validation_status: ValidationStatus
    source_reference: StrictStr

    @field_validator(
        "scenario_id",
        "test_case_id",
        "translated_query_reference",
        "language_specific_expected_behavior",
        "source_reference",
        mode="before",
    )
    @classmethod
    def clean_required(cls, value: str) -> str:
        return _clean_required_text(value)

    @model_validator(mode="after")
    def validate_language_record(self) -> "LanguageExpectedResult":
        if self.domain not in DOMAINS:
            raise ValueError(f"invalid domain {self.domain!r}")
        if self.language not in TARGET_LANGUAGES:
            raise ValueError(f"invalid target language {self.language!r}")
        if self.expected_response_language != self.language:
            raise ValueError("expected_response_language must match the target language")
        approved_script = "Latin" if self.language == "English" else LANGUAGE_SCRIPTS[self.language]
        if self.expected_response_script not in {approved_script, "English"}:
            raise ValueError(
                f"expected_response_script must be {approved_script!r} "
                f"for {self.language!r}"
            )
        if self.expected_response_language != self.language:
            raise ValueError("expected_response_language must match the target language")
        approved_script = "Latin" if self.language == "English" else LANGUAGE_SCRIPTS[self.language]
        if self.expected_response_script not in {approved_script, "English"}:
            raise ValueError(
                f"expected_response_script must be {approved_script!r} "
                f"for {self.language!r}"
            )
        if self.expert_follow_up_required is None:
            if self.requires_two_hour_disclaimer is not None:
                raise ValueError("disclaimer cannot be determined without expert-follow-up determination")
        elif self.expert_follow_up_required:
            if self.requires_two_hour_disclaimer is not True:
                raise ValueError("expert-follow-up language records require the disclaimer")
        elif self.requires_two_hour_disclaimer is not False:
            raise ValueError("language records without expert follow-up must set disclaimer=false")
        return self


class ExpectedResult(BaseModel):
    """Backward-compatible language-record model used by existing Phase 4C/4D tooling."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    scenario_id: StrictStr
    test_case_id: StrictStr
    domain: StrictStr
    language: StrictStr
    source_query_reference: StrictStr
    expected_component: ExpectedComponent
    coverage_status: CoverageStatus
    expected_gdb_id: StrictStr | None = None
    expected_retrieval_behavior: StrictStr
    gdb_verification_status: GDBVerificationStatus
    expected_response_language: StrictStr
    expected_response_script: StrictStr
    allow_language_switching: StrictBool = False
    expert_follow_up_required: StrictBool | None = None
    language_specific_expected_behavior: StrictStr = "Answer in the target language without unintended switching."
    requires_two_hour_disclaimer: StrictBool | None = None
    expected_disclaimer_language: StrictStr | None = None
    disclaimer_verification_status: DisclaimerVerificationStatus
    terminology_validation_required: StrictBool
    terminology_verification_status: TerminologyVerificationStatus
    relevant_terminology: list[StrictStr] = Field(default_factory=list)
    translation_verification_status: TranslationVerificationStatus
    validation_status: ValidationStatus = Field(alias="verification_status")
    verification_notes: StrictStr
    source_reference: StrictStr

    @field_validator(
        "scenario_id",
        "test_case_id",
        "source_query_reference",
        "expected_retrieval_behavior",
        "verification_notes",
        "source_reference",
        mode="before",
    )
    @classmethod
    def clean_expected_result_text(cls, value: str) -> str:
        return _clean_required_text(value)

    @model_validator(mode="after")
    def validate_compatibility_record(self) -> "ExpectedResult":
        if self.domain not in DOMAINS:
            raise ValueError(f"invalid domain {self.domain!r}")
        if self.expected_component != DOMAIN_COMPONENTS[self.domain]:
            raise ValueError(
                f"component {self.expected_component.value!r} is not valid for domain {self.domain!r}"
            )
        if self.language not in TARGET_LANGUAGES:
            raise ValueError(f"invalid target language {self.language!r}")
        if self.allow_language_switching:
            raise ValueError("language switching is prohibited")
        if self.expert_follow_up_required is None:
            if self.requires_two_hour_disclaimer is not None:
                raise ValueError("disclaimer cannot be determined without expert-follow-up determination")
        elif self.expert_follow_up_required:
            if self.requires_two_hour_disclaimer is not True:
                raise ValueError("expert-follow-up language records require the disclaimer")
            if self.expected_disclaimer_language != self.language:
                raise ValueError("expert-follow-up disclaimer language must match the target language")
        elif self.requires_two_hour_disclaimer is not False:
            raise ValueError("language records without expert follow-up must set disclaimer=false")
        if self.domain in {"Weather", "Market"}:
            if self.gdb_verification_status != GDBVerificationStatus.not_applicable:
                raise ValueError("Weather and Market GDB verification status must be not_applicable")
            if self.expected_gdb_id is not None:
                raise ValueError("Weather and Market scenarios must not contain an expected_gdb_id")
        elif self.gdb_verification_status == GDBVerificationStatus.verified:
            if self.expected_gdb_id is None:
                raise ValueError("verified GDB records must contain an exact expected_gdb_id")
        elif self.expected_gdb_id is not None:
            raise ValueError("pending GDB records must not contain an unverified ID")
        return self


def _safe_iter(records: Iterable[object] | object) -> tuple[list[Any] | None, str | None]:
    if isinstance(records, (str, bytes, Mapping)):
        return None, "records must be a non-string iterable of dictionaries"
    try:
        return list(records), None  # consume once
    except (TypeError, AttributeError):
        return None, "records must be a non-string iterable of dictionaries"


def validate_expected_results(records: Iterable[object]) -> list[str]:
    items, container_error = _safe_iter(records)
    if container_error:
        return [container_error]
    assert items is not None

    errors: list[str] = []
    seen: set[str] = set()
    for index, item in enumerate(items, start=1):
        label = f"expected_result[{index}]"
        if not isinstance(item, dict):
            errors.append(f"{label}: record must be a dictionary")
            continue
        try:
            record = ScenarioExpectedResult.model_validate(item)
        except Exception as exc:
            if not hasattr(exc, "errors"):
                errors.append(f"{label}: {exc}")
                continue
            for detail in exc.errors():
                loc = ".".join(str(part) for part in detail["loc"])
                errors.append(f"{label}.{loc}: {detail['msg']}")
            continue
        if record.scenario_id in seen:
            errors.append(f"{label}: duplicate scenario_id {record.scenario_id}")
        seen.add(record.scenario_id)
    return errors


def validate_language_expected_results(records: Iterable[object]) -> list[str]:
    items, container_error = _safe_iter(records)
    if container_error:
        return [container_error]
    assert items is not None

    errors: list[str] = []
    seen_case_ids: set[str] = set()
    seen_pairs: set[tuple[str, str]] = set()
    for index, item in enumerate(items, start=1):
        label = f"language_expected_result[{index}]"
        if not isinstance(item, dict):
            errors.append(f"{label}: record must be a dictionary")
            continue
        try:
            record = LanguageExpectedResult.model_validate(item)
        except Exception as exc:
            if not hasattr(exc, "errors"):
                errors.append(f"{label}: {exc}")
                continue
            for detail in exc.errors():
                loc = ".".join(str(part) for part in detail["loc"])
                errors.append(f"{label}.{loc}: {detail['msg']}")
            continue
        if record.test_case_id in seen_case_ids:
            errors.append(f"{label}: duplicate test_case_id {record.test_case_id}")
        seen_case_ids.add(record.test_case_id)
        pair = (record.scenario_id, record.language)
        if pair in seen_pairs:
            errors.append(f"{label}: duplicate (scenario_id, language) pair {pair}")
        seen_pairs.add(pair)
    return errors


def validate_scenario_expectations(
    source_scenarios: Iterable[object],
    mapped_scenarios: Iterable[object],
) -> list[str]:
    source, source_error = _safe_iter(source_scenarios)
    mapped, mapped_error = _safe_iter(mapped_scenarios)
    if source_error:
        return [source_error]
    if mapped_error:
        return [mapped_error]
    assert source is not None and mapped is not None

    errors: list[str] = []
    source_ids = {
        item["scenario_id"]
        for item in source
        if isinstance(item, dict)
        and isinstance(item.get("scenario_id"), str)
        and item["scenario_id"].strip()
    }
    mapped_ids = [
        item["scenario_id"]
        for item in mapped
        if isinstance(item, dict)
        and isinstance(item.get("scenario_id"), str)
        and item["scenario_id"].strip()
    ]

    missing = sorted(source_ids - set(mapped_ids))
    unexpected = sorted(set(mapped_ids) - source_ids)
    if missing:
        errors.append(f"missing scenario IDs: {', '.join(missing)}")
    if unexpected:
        errors.append(f"unexpected scenario IDs: {', '.join(unexpected)}")
    if len(mapped) != 30:
        errors.append(f"expected 30 mapped scenarios, found {len(mapped)}")
    if len(set(mapped_ids)) != len(mapped_ids):
        errors.append("duplicate scenario_id values found in mapping")

    counts = Counter(item.get("domain") for item in mapped if isinstance(item, dict))
    for domain in DOMAINS:
        if counts[domain] != 6:
            errors.append(f"domain {domain}: expected 6 scenarios, found {counts[domain]}")

    errors.extend(validate_expected_results(mapped))
    return errors


def build_phase4_report(
    source_scenarios: list[dict],
    mapped_scenarios: list[dict],
    language_scenarios: Iterable[object] = (),
) -> dict:
    schema_errors = validate_expected_results(mapped_scenarios)
    mapping_errors = validate_scenario_expectations(source_scenarios, mapped_scenarios)
    language_items, language_error = _safe_iter(language_scenarios)
    language_errors = (
        [language_error] if language_error else validate_language_expected_results(language_items or [])
    )

    source_ids = {item["scenario_id"] for item in source_scenarios if isinstance(item, dict)}
    mapped_ids = [item["scenario_id"] for item in mapped_scenarios if isinstance(item, dict)]
    missing_ids = sorted(source_ids - set(mapped_ids))
    unexpected_ids = sorted(set(mapped_ids) - source_ids)
    pending = sum(item["coverage_status"] == "pending_verification" for item in mapped_scenarios)

    implementation_failed = bool(schema_errors or mapping_errors or language_errors)
    evidence_pending = (
        pending
        or any(item["gdb_verification_status"] == "pending_verification" for item in mapped_scenarios)
        or any(item["runtime_verification_status"] == "pending_verification" for item in mapped_scenarios)
        or any(item["terminology_verification_status"] == "pending_verification" for item in mapped_scenarios)
        or any(item["disclaimer_verification_status"] == "pending_verification" for item in mapped_scenarios)
    )
    overall_status = "failed" if implementation_failed else (
        "passed_with_pending_verification" if evidence_pending else "passed"
    )

    outstanding = [
        {
            "scenario_id": item["scenario_id"],
            "gdb_verification_status": item["gdb_verification_status"],
            "runtime_verification_status": item["runtime_verification_status"],
            "translation_verification_status": item["translation_verification_status"],
            "terminology_verification_status": item["terminology_verification_status"],
            "disclaimer_verification_status": item["disclaimer_verification_status"],
            "expert_follow_up_required": item["expert_follow_up_required"],
            "evidence_needed_for_coverage": item["evidence_needed_for_coverage"],
            "gdb_evidence_required": item["gdb_evidence_required"],
            "runtime_evidence_required": item["runtime_evidence_required"],
        }
        for item in mapped_scenarios
        if (
            item["coverage_status"] == "pending_verification"
            or item["gdb_verification_status"] == "pending_verification"
            or item["runtime_verification_status"] == "pending_verification"
            or item["terminology_verification_status"] == "pending_verification"
            or item["disclaimer_verification_status"] == "pending_verification"
        )
    ]

    return {
        "scenario_mapping": {
            "total_source_scenarios": len(source_scenarios),
            "total_mapped_scenarios": len(mapped_scenarios),
            "unique_scenario_count": len(set(mapped_ids)),
            "missing_scenario_ids": missing_ids,
            "unexpected_scenario_ids": unexpected_ids,
            "domain_wise_counts": dict(Counter(item["domain"] for item in mapped_scenarios)),
            "component_wise_counts": dict(Counter(item["expected_component"] for item in mapped_scenarios)),
        },
        "coverage": {
            "covered_scenario_count": sum(item["coverage_status"] == "covered" for item in mapped_scenarios),
            "uncovered_scenario_count": sum(item["coverage_status"] == "uncovered" for item in mapped_scenarios),
            "pending_scenario_count": pending,
        },
        "gdb": {
            "verified_record_id_count": sum(item["gdb_verification_status"] == "verified" for item in mapped_scenarios),
            "pending_verification_count": sum(item["gdb_verification_status"] == "pending_verification" for item in mapped_scenarios),
            "not_applicable_count": sum(item["gdb_verification_status"] == "not_applicable" for item in mapped_scenarios),
            "missing_evidence_count": sum(
                item["gdb_verification_status"] == "pending_verification"
                and bool(item["gdb_evidence_required"])
                for item in mapped_scenarios
            ),
        },
        "verification_dimensions": {
            "runtime": dict(Counter(item["runtime_verification_status"] for item in mapped_scenarios)),
            "translation": dict(Counter(item["translation_verification_status"] for item in mapped_scenarios)),
            "terminology": dict(Counter(item["terminology_verification_status"] for item in mapped_scenarios)),
            "disclaimer": dict(Counter(item["disclaimer_verification_status"] for item in mapped_scenarios)),
            "expert_follow_up_determination": dict(Counter(
                "pending" if item["expert_follow_up_required"] is None else str(item["expert_follow_up_required"]).lower()
                for item in mapped_scenarios
            )),
            "confirmed_disclaimer_required_count": sum(
                item["requires_two_hour_disclaimer"] is True for item in mapped_scenarios
            ),
        },
        "readiness": {
            "schema_implementation_status": "failed" if schema_errors else "passed",
            "mapping_implementation_status": "failed" if mapping_errors else "passed",
            "test_status": "passed" if not schema_errors and not mapping_errors and not language_errors else "failed",
            "evidence_verification_status": "pending_verification" if evidence_pending else "verified",
            "overall_phase4a_4b_readiness": overall_status,
        },
        "schema_validation_errors": schema_errors,
        "mapping_validation_errors": mapping_errors,
        "language_validation_errors": language_errors,
        "outstanding_evidence": outstanding,
    }


def render_markdown_report(report: dict) -> str:
    sm = report["scenario_mapping"]
    coverage = report["coverage"]
    gdb = report["gdb"]
    dimensions = report["verification_dimensions"]
    readiness = report["readiness"]
    lines = [
        "# Phase 4 Tasks 4A and 4B Report",
        "",
        f"- Overall readiness: `{readiness['overall_phase4a_4b_readiness']}`",
        f"- Schema implementation: `{readiness['schema_implementation_status']}`",
        f"- Mapping implementation: `{readiness['mapping_implementation_status']}`",
        f"- Test status: `{readiness['test_status']}`",
        f"- Evidence verification: `{readiness['evidence_verification_status']}`",
        "",
        "## Scenario mapping",
        "",
        f"- Source scenarios: {sm['total_source_scenarios']}",
        f"- Mapped scenarios: {sm['total_mapped_scenarios']}",
        f"- Unique scenarios: {sm['unique_scenario_count']}",
        f"- Missing IDs: {sm['missing_scenario_ids']}",
        f"- Unexpected IDs: {sm['unexpected_scenario_ids']}",
        "",
        "### Domain counts",
        "",
    ]
    lines.extend(f"- {key}: {value}" for key, value in sorted(sm["domain_wise_counts"].items()))
    lines.extend(["", "### Component counts", ""])
    lines.extend(f"- {key}: {value}" for key, value in sorted(sm["component_wise_counts"].items()))
    lines.extend([
        "",
        "## Coverage",
        "",
        f"- Covered: {coverage['covered_scenario_count']}",
        f"- Uncovered: {coverage['uncovered_scenario_count']}",
        f"- Pending: {coverage['pending_scenario_count']}",
        "",
        "## GDB verification",
        "",
        f"- Verified IDs: {gdb['verified_record_id_count']}",
        f"- Pending: {gdb['pending_verification_count']}",
        f"- Not applicable: {gdb['not_applicable_count']}",
        f"- Missing evidence entries: {gdb['missing_evidence_count']}",
        "",
        "## Other verification dimensions",
        "",
        f"- Runtime: {dimensions['runtime']}",
        f"- Translation: {dimensions['translation']}",
        f"- Terminology: {dimensions['terminology']}",
        f"- Disclaimer: {dimensions['disclaimer']}",
        f"- Expert-follow-up determination: {dimensions['expert_follow_up_determination']}",
        f"- Confirmed required disclaimers: {dimensions['confirmed_disclaimer_required_count']}",
        "",
        "## Outstanding evidence",
        "",
    ])
    if report["outstanding_evidence"]:
        lines.extend(
            f"- `{item['scenario_id']}`: GDB={item['gdb_verification_status']}; "
            f"runtime={item['runtime_verification_status']}; "
            f"terminology={item['terminology_verification_status']}; "
            f"disclaimer={item['disclaimer_verification_status']}"
            for item in report["outstanding_evidence"]
        )
    else:
        lines.append("- None")
    lines.extend([
        "",
        "## Validation errors",
        "",
        f"- Schema: {report['schema_validation_errors']}",
        f"- Mapping: {report['mapping_validation_errors']}",
        f"- Language: {report['language_validation_errors']}",
        "",
    ])
    return "\n".join(lines)


if __name__ == "__main__":
    base = Path(__file__).resolve().parent
    source = json.loads((base / "data" / "scenarios_30.json").read_text(encoding="utf-8"))
    mapped = json.loads((base / "data" / "scenario_expectations.json").read_text(encoding="utf-8"))
    report = build_phase4_report(source, mapped)
    reports = base / "reports"
    reports.mkdir(parents=True, exist_ok=True)
    (reports / "phase4_task4a_4b_report.json").write_text(
        json.dumps(report, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    (reports / "phase4_task4a_4b_report.md").write_text(
        render_markdown_report(report),
        encoding="utf-8",
    )
