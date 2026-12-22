"""Task 5A: Input Integration — load and validate scenarios, translations, and Phase 4 expectations."""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, StrictStr

from ajrasakha.evaluation.multilingual.expected_results_schema import (
    CoverageStatus,
    ExpectedComponent,
    GDBVerificationStatus,
    ScenarioExpectedResult,
    ValidationStatus,
    validate_scenario_expectations,
)
from ajrasakha.evaluation.multilingual.schemas import (
    LANGUAGE_SCRIPTS,
    TARGET_LANGUAGES,
    make_case_id,
    validate_scenarios,
)

DEFAULT_DATA_DIR = Path(__file__).resolve().parent / "data"
DEFAULT_SCENARIOS_PATH = DEFAULT_DATA_DIR / "scenarios_30.json"
DEFAULT_TRANSLATIONS_PATH = DEFAULT_DATA_DIR / "translations_180.json"
DEFAULT_EXPECTATIONS_PATH = DEFAULT_DATA_DIR / "scenario_expectations.json"

TranslationState = Literal["verified", "pending", "missing"]


class InputValidationError(ValueError):
    """Raised when strict input loading fails on missing, malformed, or invalid files."""


class NormalizedTestCase(BaseModel):
    """Unified Phase 5 test case combining Phase 2 scenario/translation and Phase 4 expectation."""

    model_config = ConfigDict(extra="forbid")

    case_id: StrictStr
    scenario_id: StrictStr
    domain: StrictStr
    subcategory: Optional[StrictStr] = None
    language: StrictStr
    script_language: StrictStr
    original_query: StrictStr
    translated_query: Optional[StrictStr] = None
    crop: Optional[StrictStr] = None
    location: Optional[dict[str, Any]] = None
    expected_component: ExpectedComponent
    expected_coverage: CoverageStatus
    expected_gdb_status: GDBVerificationStatus
    expected_validation_status: ValidationStatus
    translation_status: StrictStr
    translation_state: TranslationState
    translation_method: Optional[StrictStr] = None
    translation_review_state: Optional[StrictStr] = None


class InputLoadSummary(BaseModel):
    """Coverage and validation summary for loaded Phase 5 inputs."""

    model_config = ConfigDict(extra="forbid")

    scenarios_loaded: int
    unique_scenarios: int
    translation_records_found: int
    valid_scenario_language_pairs: int
    max_expected_cases: int = 180
    verified_translations: int
    pending_translations: int
    missing_translations: int
    expectations_loaded: int
    missing_expectations: int = 0
    incomplete_scenarios: list[str] = Field(default_factory=list)
    language_counts: dict[str, int] = Field(default_factory=dict)
    errors: list[str] = Field(default_factory=list)
    is_valid: bool


class InputBundle(BaseModel):
    """Complete validated input bundle for Phase 5 execution adapters."""

    model_config = ConfigDict(extra="forbid")

    test_cases: list[NormalizedTestCase]
    summary: InputLoadSummary


def _read_json_list(path: Path, label: str) -> tuple[list[Any], list[str]]:
    """Safely read a JSON array file, returning ``(items, errors)``."""
    if not path.exists():
        return [], [f"{label}: file not found: {path}"]
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as exc:
        return [], [f"{label}: unable to read {path}: {exc}"]
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        return [], [f"{label}: malformed JSON in {path}: {exc}"]
    if not isinstance(payload, list):
        return [], [f"{label}: {path} must contain a JSON array"]
    return payload, []


def _classify_translation_state(record: Optional[dict[str, Any]]) -> TranslationState:
    if record is None:
        return "missing"
    query = record.get("query_text")
    if not isinstance(query, str) or not query.strip():
        return "missing"
    t_status = str(record.get("translation_status") or "").strip()
    t_method = str(record.get("translation_method") or "").strip()
    t_review = str(record.get("translation_review_state") or "").strip()
    if t_status == "source_english":
        return "verified"
    if (
        t_status == "validated"
        and t_method != "machine_draft"
        and t_review != "needs_native_review"
    ):
        lang = str(record.get("language") or "").strip()
        if lang == "English":
            return "verified"
        reviewed_by = record.get("reviewed_by")
        if isinstance(reviewed_by, str) and reviewed_by.strip():
            return "verified"
    return "pending"


def load_and_validate_scenarios(
    scenarios_path: Path = DEFAULT_SCENARIOS_PATH,
) -> tuple[list[dict[str, Any]], list[str]]:
    """Load and validate the 30 canonical English scenarios."""
    items, errors = _read_json_list(scenarios_path, "scenarios")
    if errors:
        return [], errors
    errors.extend(validate_scenarios(items))
    valid_dicts: list[dict[str, Any]] = []
    seen_sids: set[str] = set()
    for s in items:
        if not isinstance(s, dict):
            continue
        sid = s.get("scenario_id")
        if not isinstance(sid, str) or not sid.strip():
            continue
        if sid in seen_sids:
            continue
        seen_sids.add(sid)
        valid_dicts.append(s)
    return valid_dicts, errors


def load_and_validate_translations(
    translations_path: Path = DEFAULT_TRANSLATIONS_PATH,
    *,
    scenarios: Optional[list[dict[str, Any]]] = None,
) -> tuple[dict[tuple[str, str], dict[str, Any]], list[str]]:
    """Load and validate multilingual translation records keyed by ``(scenario_id, language)``."""
    items, errors = _read_json_list(translations_path, "translations")
    if errors:
        return {}, errors

    if len(items) > 180:
        errors.append(f"translations: expected at most 180 cases, found {len(items)}")

    scenario_ids = (
        {str(s["scenario_id"]) for s in scenarios if isinstance(s, dict) and s.get("scenario_id")}
        if scenarios is not None
        else None
    )

    by_pair: dict[tuple[str, str], dict[str, Any]] = {}
    seen_case_ids: set[str] = set()

    for idx, rec in enumerate(items, start=1):
        label = f"translation[{idx}]"
        if not isinstance(rec, dict):
            errors.append(f"{label}: record must be a dictionary")
            continue

        cid = rec.get("case_id")
        if not isinstance(cid, str) or not cid.strip():
            errors.append(f"{label}: case_id must be a non-empty string")
        elif cid in seen_case_ids:
            errors.append(f"{label}: duplicate case_id {cid!r}")
        else:
            seen_case_ids.add(cid)

        sid = rec.get("scenario_id")
        lang = rec.get("language")
        if not isinstance(sid, str) or not sid.strip():
            errors.append(f"{label}: scenario_id must be a non-empty string")
            continue
        if lang not in TARGET_LANGUAGES:
            errors.append(f"{label}: invalid language {lang!r}")
            continue
        if scenario_ids is not None and sid not in scenario_ids:
            errors.append(f"{label}: unknown scenario_id {sid!r} not in source scenarios")

        pair = (sid, str(lang))
        if pair in by_pair:
            errors.append(f"{label}: duplicate (scenario_id, language) combination {pair}")
            continue

        script_lang = rec.get("script_language")
        expected_script = LANGUAGE_SCRIPTS[str(lang)]
        if script_lang not in {expected_script, "English"}:
            errors.append(
                f"{label}: invalid script_language {script_lang!r} for language {lang!r} "
                f"(expected {expected_script!r})"
            )
            continue

        t_status = str(rec.get("translation_status") or "").strip()
        if t_status not in {"source_english", "validated", "needs_review"}:
            errors.append(f"{label}: invalid translation_status {t_status!r}")
        if (
            t_status == "validated"
            and (
                rec.get("translation_method") == "machine_draft"
                or rec.get("translation_review_state") == "needs_native_review"
            )
        ):
            errors.append(f"{label}: machine_draft / needs_native_review cannot be marked validated")

        by_pair[pair] = rec

    if scenarios is not None:
        for s in scenarios:
            sid = str(s.get("scenario_id") or "")
            if not sid:
                continue
            for lang in TARGET_LANGUAGES:
                if (sid, lang) not in by_pair:
                    errors.append(f"translations: missing (scenario_id, language) pair ({sid!r}, {lang!r})")

    return by_pair, errors


def load_and_validate_expectations(
    expectations_path: Path = DEFAULT_EXPECTATIONS_PATH,
    *,
    scenarios: Optional[list[dict[str, Any]]] = None,
) -> tuple[dict[str, ScenarioExpectedResult], list[str]]:
    """Load and validate Phase 4 scenario expectations keyed by ``scenario_id``."""
    items, errors = _read_json_list(expectations_path, "expectations")
    if errors:
        return {}, errors

    if scenarios is not None:
        errors.extend(validate_scenario_expectations(scenarios, items))
    else:
        from ajrasakha.evaluation.multilingual.expected_results_schema import validate_expected_results

        errors.extend(validate_expected_results(items))

    by_sid: dict[str, ScenarioExpectedResult] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        try:
            parsed = ScenarioExpectedResult.model_validate(item)
            by_sid[parsed.scenario_id] = parsed
        except Exception:
            # Detailed validation errors are already recorded by validate_scenario_expectations
            continue

    return by_sid, errors


def load_unified_test_cases(
    *,
    scenarios_path: Path = DEFAULT_SCENARIOS_PATH,
    translations_path: Path = DEFAULT_TRANSLATIONS_PATH,
    expectations_path: Path = DEFAULT_EXPECTATIONS_PATH,
    strict: bool = False,
) -> InputBundle:
    """Load, cross-validate, and normalize scenarios, translations, and expectations.

    Note: Pending/unverified translations are preserved (not fabricated or rejected);
    structural/schema/file errors are collected in ``bundle.summary.errors`` (or raised
    as ``InputValidationError`` when ``strict=True``).
    """
    scenarios, scenario_errors = load_and_validate_scenarios(scenarios_path)
    translations_by_pair, translation_errors = load_and_validate_translations(
        translations_path,
        scenarios=scenarios if scenarios else None,
    )
    expectations_by_sid, expectation_errors = load_and_validate_expectations(
        expectations_path,
        scenarios=scenarios if scenarios else None,
    )

    all_errors = [*scenario_errors, *translation_errors, *expectation_errors]
    if strict and all_errors:
        raise InputValidationError("; ".join(all_errors))

    test_cases: list[NormalizedTestCase] = []
    verified_count = 0
    pending_count = 0
    missing_count = 0
    lang_counts: Counter[str] = Counter()

    incomplete_scenarios: list[str] = []
    missing_expectations = 0

    for scenario in scenarios:
        sid = str(scenario["scenario_id"])
        exp = expectations_by_sid.get(sid)
        if exp is None:
            missing_expectations += 1
            incomplete_scenarios.append(sid)
            continue

        for lang in TARGET_LANGUAGES:
            t_rec = translations_by_pair.get((sid, lang))
            t_state = _classify_translation_state(t_rec)
            if t_state == "verified":
                verified_count += 1
            elif t_state == "pending":
                pending_count += 1
            else:
                missing_count += 1

            query_val = t_rec.get("query_text") if isinstance(t_rec, dict) else None
            translated_query = str(query_val).strip() if isinstance(query_val, str) and query_val.strip() else None
            case_id = (
                str(t_rec.get("case_id"))
                if isinstance(t_rec, dict) and t_rec.get("case_id")
                else make_case_id(sid, lang)
            )
            t_status = (
                str(t_rec.get("translation_status"))
                if isinstance(t_rec, dict) and t_rec.get("translation_status")
                else "missing"
            )
            script = (
                str(t_rec.get("script_language"))
                if isinstance(t_rec, dict) and t_rec.get("script_language")
                else LANGUAGE_SCRIPTS[lang]
            )
            lang_counts[lang] += 1

            test_cases.append(
                NormalizedTestCase(
                    case_id=case_id,
                    scenario_id=sid,
                    domain=str(scenario["domain"]),
                    subcategory=scenario.get("subcategory"),
                    language=lang,
                    script_language=script,
                    original_query=str(scenario["question_en"]),
                    translated_query=translated_query,
                    crop=scenario.get("crop"),
                    location=scenario.get("location"),
                    expected_component=exp.expected_component,
                    expected_coverage=exp.coverage_status,
                    expected_gdb_status=exp.gdb_verification_status,
                    expected_validation_status=exp.validation_status,
                    translation_status=t_status,
                    translation_state=t_state,
                    translation_method=t_rec.get("translation_method") if isinstance(t_rec, dict) else None,
                    translation_review_state=t_rec.get("translation_review_state") if isinstance(t_rec, dict) else None,
                )
            )

    unique_sids = {str(s["scenario_id"]) for s in scenarios if s.get("scenario_id")}
    summary = InputLoadSummary(
        scenarios_loaded=len(scenarios),
        unique_scenarios=len(unique_sids),
        translation_records_found=len(translations_by_pair),
        valid_scenario_language_pairs=len(test_cases),
        max_expected_cases=180,
        verified_translations=verified_count,
        pending_translations=pending_count,
        missing_translations=missing_count,
        expectations_loaded=len(expectations_by_sid),
        missing_expectations=missing_expectations,
        incomplete_scenarios=incomplete_scenarios,
        language_counts=dict(lang_counts),
        errors=all_errors,
        is_valid=len(all_errors) == 0,
    )
    return InputBundle(test_cases=test_cases, summary=summary)
