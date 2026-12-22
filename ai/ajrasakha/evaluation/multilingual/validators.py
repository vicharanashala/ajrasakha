"""Deterministic validators for AjraSakha multilingual evaluation (Phase 3B).

Covers the first four project evaluation criteria:
1. Golden Dataset (GDB) retrieval accuracy & cross-lingual parity
2. Response language / script matching
3. Localized two-hour expert-queue disclaimer (including IST time variants)
4. Mid-answer language / script switching

All validators return structured result dictionaries containing:
``criterion``, ``status``, ``passed``, ``expected``, ``actual``, ``reason``,
and ``relevant_evidence``.
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable, Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from ajrasakha.agents.answer_footers import (
    EXPERT_PREFIX_EN,
    FOOTER_SEPARATOR,
    SOURCES_HEADER_EN,
)

try:
    ASIA_KOLKATA = ZoneInfo("Asia/Kolkata")
except ZoneInfoNotFoundError:
    ASIA_KOLKATA = timezone(timedelta(hours=5, minutes=30), name="Asia/Kolkata")
from ajrasakha.agents.language import (
    detect_script,
    detect_script_language,
)
from ajrasakha.agents.translation_catalog import (
    get_catalog,
    get_early_morning_disclaimer,
    get_late_night_disclaimer,
    get_testing_disclaimer,
    get_two_hour_disclaimer,
)
from ajrasakha.evaluation.multilingual.schemas import LANGUAGE_SCRIPTS

DEFAULT_GLOSSARY_PATH = Path(__file__).resolve().parent / "data" / "terminology_glossary.json"

# Mirror the 12 Indic script Unicode ranges from ajrasakha.agents.language
_SCRIPT_CHAR_PATTERNS: dict[str, re.Pattern[str]] = {
    "Devanagari": re.compile(r"[\u0900-\u097F]"),
    "Bengali-Assamese": re.compile(r"[\u0980-\u09FF]"),
    "Gurmukhi": re.compile(r"[\u0A00-\u0A7F]"),
    "Gujarati": re.compile(r"[\u0A80-\u0AFF]"),
    "Odia": re.compile(r"[\u0B00-\u0B7F]"),
    "Tamil": re.compile(r"[\u0B80-\u0BFF]"),
    "Telugu": re.compile(r"[\u0C00-\u0C7F]"),
    "Kannada": re.compile(r"[\u0C80-\u0CFF]"),
    "Malayalam": re.compile(r"[\u0D00-\u0D7F]"),
    "Perso-Arabic": re.compile(r"[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]"),
    "Ol Chiki": re.compile(r"[\u1C50-\u1C7F]"),
    "Meitei Mayek": re.compile(r"[\uABC0-\uABFF\uAAE0-\uAAFF]"),
    "Latin": re.compile(r"[A-Za-z]"),
}

_URL_RE = re.compile(r"https?://\S+|www\.\S+", re.IGNORECASE)
_EMAIL_RE = re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b")
_LATIN_WORD_RE = re.compile(r"[A-Za-z][A-Za-z0-9'-]*")
_ANY_WORD_RE = re.compile(r"[^\s.,;:!?()\[\]{}\"'`|/\\—–-]+")
_SENTENCE_SPLIT_RE = re.compile(r"[\n।.!?]+")
_WARNING_NOTICE_RE = re.compile(r"^\s*⚠️.*$", re.MULTILINE)

_DEFAULT_PERMITTED_LATIN_TOKENS: frozenset[str] = frozenset(
    {
        "ajrasakha",
        "annam",
        "annam.ai",
        "imd",
        "enam",
        "agmarknet",
        "apmc",
        "apmcs",
        "kvk",
        "icar",
        "fpo",
        "fpos",
        "msp",
        "kcc",
        "pm",
        "pm-kisan",
        "pmkisan",
        "pmfby",
        "pm-fby",
        "npk",
        "dap",
        "mop",
        "ssp",
        "fym",
        "oc",
        "ec",
        "ph",
        "ipm",
        "pop",
        "sms",
        "gps",
        "url",
        "csc",
        "kg",
        "ha",
        "g",
        "gm",
        "ml",
        "l",
        "ltr",
        "mg",
        "mm",
        "cm",
        "km",
        "c",
        "f",
        "rs",
        "inr",
    }
)


def _make_result(
    *,
    criterion: str,
    status: str,
    passed: Optional[bool],
    expected: Any,
    actual: Any,
    reason: str,
    relevant_evidence: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    return {
        "criterion": criterion,
        "status": status,
        "passed": passed,
        "expected": expected,
        "actual": actual,
        "reason": reason,
        "relevant_evidence": relevant_evidence or {},
    }


def _norm(text: Any) -> str:
    return str(text or "").replace("\r\n", "\n").strip()


def _resolve_language_pair(
    case: dict[str, Any],
    execution_record: dict[str, Any],
) -> tuple[str, str]:
    """Return ``(script_language, vocal_language)`` for catalog & script checks."""
    vocal = str(
        case.get("language")
        or case.get("vocal_language")
        or execution_record.get("vocal_language")
        or "English"
    ).strip()
    script = str(
        case.get("script_language")
        or LANGUAGE_SCRIPTS.get(vocal)
        or execution_record.get("script_language")
        or "English"
    ).strip()
    return script, vocal


def split_answer_body_and_footer(
    text: str,
    *,
    script_language: Optional[str] = None,
    vocal_language: Optional[str] = None,
) -> tuple[str, str]:
    """Separate farmer-facing answer body from sources/testing footer.

    Note that ``testing_disclaimer`` itself contains ``FOOTER_SEPARATOR``, so
    splitting on the *first* occurrence of ``FOOTER_SEPARATOR`` ensures the
    entire footer (sources + testing disclaimer) is removed cleanly.
    """
    raw = _norm(text)
    if not raw:
        return "", ""

    if FOOTER_SEPARATOR in raw:
        body, footer = raw.split(FOOTER_SEPARATOR, 1)
        return body.strip(), (FOOTER_SEPARATOR + "\n" + footer).strip()

    # Fallback when separator is absent: locate earliest known footer marker
    cut_positions: list[int] = []
    for marker in (EXPERT_PREFIX_EN, SOURCES_HEADER_EN):
        idx = raw.find(marker)
        if idx >= 0:
            cut_positions.append(idx)

    warn_match = _WARNING_NOTICE_RE.search(raw)
    if warn_match:
        cut_positions.append(warn_match.start())

    if script_language and vocal_language:
        testing = _norm(get_testing_disclaimer(script_language, vocal_language))
        if testing:
            first_line = testing.splitlines()[0].strip()
            if first_line:
                idx = raw.find(first_line)
                if idx >= 0:
                    cut_positions.append(idx)

    if cut_positions:
        idx = min(cut_positions)
        return raw[:idx].strip(), raw[idx:].strip()

    return raw, ""


def _strip_urls_and_technical_noise(
    text: str,
    *,
    permitted_terms: Iterable[str] = (),
) -> str:
    """Remove URLs, emails, digits, and permitted acronyms for script counting."""
    cleaned = _URL_RE.sub(" ", text)
    cleaned = _EMAIL_RE.sub(" ", cleaned)
    for term in permitted_terms:
        t = str(term or "").strip()
        if t and re.fullmatch(r"[A-Za-z0-9._/\-\s]+", t):
            cleaned = re.sub(rf"\b{re.escape(t)}\b", " ", cleaned, flags=re.IGNORECASE)
    return cleaned


def _count_scripts(text: str) -> dict[str, int]:
    return {
        script: len(pattern.findall(text))
        for script, pattern in _SCRIPT_CHAR_PATTERNS.items()
    }


def _is_pending_or_missing_gdb_id(value: Any) -> bool:
    if value is None:
        return True
    s = str(value).strip()
    return not s or s.casefold() == "pending"


def _extract_gdb_evidence(execution_record: dict[str, Any]) -> dict[str, Any]:
    gdb_msg = execution_record.get("gdb_tool_message")
    gdb_dict = gdb_msg if isinstance(gdb_msg, dict) else {}
    audit = execution_record.get("golden_retrieval_audit")
    audit_dict = audit if isinstance(audit, dict) else {}

    exact_match = execution_record.get("exact_match") or gdb_dict.get("exact_match")
    similar_pair1 = execution_record.get("similar_pair1") or gdb_dict.get("similar_pair1")

    tool_chosen_id = (
        execution_record.get("chosen_question_id")
        or gdb_dict.get("chosen_question_id")
        or (exact_match.get("question_id") if isinstance(exact_match, dict) else None)
        or (similar_pair1.get("question_id") if isinstance(similar_pair1, dict) else None)
    )
    tool_chosen_id = str(tool_chosen_id).strip() if tool_chosen_id else None

    audit_selected_id = audit_dict.get("selected_question_id")
    audit_selected_id = str(audit_selected_id).strip() if audit_selected_id else None

    evaluations = audit_dict.get("evaluations")
    candidate_ids: list[str] = []
    if isinstance(evaluations, list):
        for ev in evaluations:
            if isinstance(ev, dict) and ev.get("question_id"):
                candidate_ids.append(str(ev["question_id"]).strip())

    return {
        "gdb_tool_present": isinstance(gdb_msg, dict) and bool(gdb_dict),
        "audit_present": isinstance(audit, dict) and bool(audit_dict),
        "tool_chosen_id": tool_chosen_id,
        "audit_selected_id": audit_selected_id,
        "audit_status": audit_dict.get("status"),
        "is_exact": execution_record.get("is_exact")
        if execution_record.get("is_exact") is not None
        else gdb_dict.get("is_exact"),
        "is_similar": execution_record.get("is_similar")
        if execution_record.get("is_similar") is not None
        else gdb_dict.get("is_similar"),
        "candidate_ids": candidate_ids,
        "tools_used": execution_record.get("tools_used") or [],
    }


# =============================================================================
# CRITERION 1: GDB RETRIEVAL
# =============================================================================


_SPECIALIST_ONLY_DOMAINS: frozenset[str] = frozenset({"Weather", "Market"})
_SPECIALIST_ONLY_COMPONENTS: frozenset[str] = frozenset({"Weather tool", "Daily Price tool"})
_ROUTING_SENSITIVE_DOMAINS: frozenset[str] = frozenset({"Government Schemes", "Soil"})


def _resolve_gdb_applicability(
    case: dict[str, Any],
    execution_record: dict[str, Any],
    ev: dict[str, Any],
) -> tuple[str, str]:
    """Determine GDB applicability from dataset metadata and verified Planner Graph routing.

    Returns ``(decision, reason)`` where ``decision`` is one of:
    - ``"applicable"``: GDB retrieval should be evaluated.
    - ``"na"``: Specialist-tool-only routing is confirmed; GDB is genuinely N/A.
    - ``"needs_review"``: Routing is unverified or diverges from dataset expectation.
    """
    expected_gdb = bool(case.get("expected_gdb", False))
    domain = str(case.get("domain") or "").strip()
    expected_component = str(case.get("expected_component") or "").strip()

    plan = execution_record.get("plan")
    plan_dict = plan if isinstance(plan, dict) else {}
    tools_used = {str(t).strip().lower() for t in (ev.get("tools_used") or []) if t}
    has_gdb_runtime = (
        plan_dict.get("knowledge_base") is True
        or "gdb" in tools_used
        or "knowledge_base" in tools_used
        or ev["gdb_tool_present"]
        or ev["audit_present"]
    )

    if expected_gdb:
        return "applicable", "Scenario expects GDB retrieval."

    if domain in _SPECIALIST_ONLY_DOMAINS and expected_component in _SPECIALIST_ONLY_COMPONENTS:
        if has_gdb_runtime:
            return (
                "needs_review",
                f"Dataset marks {domain!r} ({expected_component!r}) as non-GDB, "
                "but runtime evidence shows GDB/knowledge_base activity.",
            )
        return (
            "na",
            f"GDB retrieval is not applicable for specialist-only {domain!r} ({expected_component!r}).",
        )

    if domain in _ROUTING_SENSITIVE_DOMAINS:
        if has_gdb_runtime:
            return (
                "needs_review",
                f"Dataset marks {domain!r} ({expected_component!r}) as non-GDB, "
                "but Planner Graph routed through knowledge_base/GDB at runtime.",
            )
        specialist_confirmed = (
            plan_dict.get("knowledge_base") is False
            and (
                bool(plan_dict.get("schemes"))
                or bool(plan_dict.get("soil"))
                or bool(tools_used & {"schemes", "soil", "soil_server", "soil_soil_server"})
            )
        ) or (
            "schemes" in tools_used or "soil" in tools_used
        )
        if specialist_confirmed:
            return (
                "na",
                f"Runtime confirms specialist-only routing for {domain!r} ({expected_component!r}); GDB is N/A.",
            )
        return (
            "needs_review",
            f"Routing for {domain!r} ({expected_component!r}) could not be verified as specialist-only "
            "(planner.py may override schemes/soil to knowledge_base=True).",
        )

    return (
        "needs_review",
        f"Unverified routing for domain={domain!r}, expected_component={expected_component!r}.",
    )


def validate_gdb_retrieval(
    case: dict[str, Any],
    execution_record: dict[str, Any],
    *,
    baseline_record: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Validate Criterion 1: Golden Dataset retrieval & cross-lingual parity."""
    expected_component = case.get("expected_component")
    expected_id_raw = case.get("expected_gdb_question_id")
    ev = _extract_gdb_evidence(execution_record)

    applicability, app_reason = _resolve_gdb_applicability(case, execution_record, ev)
    if applicability == "na":
        return _make_result(
            criterion="gdb_retrieval",
            status="na",
            passed=None,
            expected={"expected_gdb": False, "expected_component": expected_component},
            actual={"tools_used": ev["tools_used"], "chosen_question_id": ev["tool_chosen_id"]},
            reason=app_reason,
            relevant_evidence=ev,
        )
    if applicability == "needs_review":
        return _make_result(
            criterion="gdb_retrieval",
            status="needs_review",
            passed=None,
            expected={"expected_gdb": bool(case.get("expected_gdb", False)), "expected_component": expected_component},
            actual={"tools_used": ev["tools_used"], "chosen_question_id": ev["tool_chosen_id"]},
            reason=app_reason,
            relevant_evidence=ev,
        )

    actual_id = ev["tool_chosen_id"] or ev["audit_selected_id"]
    audit_agrees = (
        ev["tool_chosen_id"] is None
        or ev["audit_selected_id"] is None
        or ev["tool_chosen_id"] == ev["audit_selected_id"]
    )

    baseline_id: Optional[str] = None
    if isinstance(baseline_record, dict):
        base_ev = _extract_gdb_evidence(baseline_record)
        baseline_id = base_ev["tool_chosen_id"] or base_ev["audit_selected_id"]

    # Case A: Verified expected GDB question ID is present in the scenario
    if not _is_pending_or_missing_gdb_id(expected_id_raw):
        expected_id = str(expected_id_raw).strip()

        if not ev["gdb_tool_present"] and not ev["audit_present"]:
            return _make_result(
                criterion="gdb_retrieval",
                status="missing_evidence",
                passed=None,
                expected=expected_id,
                actual=None,
                reason="GDB tool payload and golden_retrieval_audit are both missing from execution record.",
                relevant_evidence=ev,
            )

        if actual_id is None:
            return _make_result(
                criterion="gdb_retrieval",
                status="failed",
                passed=False,
                expected=expected_id,
                actual=None,
                reason="GDB ran but returned no matched question_id.",
                relevant_evidence={
                    **ev,
                    "expected_in_candidates": expected_id in ev["candidate_ids"],
                },
            )

        if not audit_agrees:
            return _make_result(
                criterion="gdb_retrieval",
                status="failed",
                passed=False,
                expected=expected_id,
                actual=actual_id,
                reason=(
                    f"GDB ToolMessage chosen_question_id ({ev['tool_chosen_id']}) disagrees "
                    f"with golden_retrieval_audit.selected_question_id ({ev['audit_selected_id']})."
                ),
                relevant_evidence=ev,
            )

        if actual_id != expected_id:
            return _make_result(
                criterion="gdb_retrieval",
                status="failed",
                passed=False,
                expected=expected_id,
                actual=actual_id,
                reason=f"Retrieved GDB ID {actual_id!r} does not match expected {expected_id!r}.",
                relevant_evidence={
                    **ev,
                    "expected_in_candidates": expected_id in ev["candidate_ids"],
                },
            )

        parity_ok = True if baseline_id is None else (actual_id == baseline_id)
        if not parity_ok:
            return _make_result(
                criterion="gdb_retrieval",
                status="failed",
                passed=False,
                expected=expected_id,
                actual=actual_id,
                reason=f"Matched expected ID {expected_id!r}, but English baseline retrieved {baseline_id!r}.",
                relevant_evidence={**ev, "baseline_question_id": baseline_id},
            )

        return _make_result(
            criterion="gdb_retrieval",
            status="passed",
            passed=True,
            expected=expected_id,
            actual=actual_id,
            reason="Retrieved GDB question_id matches expected ID and audit.",
            relevant_evidence={**ev, "baseline_question_id": baseline_id},
        )

    # Case B: Expected GDB ID is missing or 'pending' in the dataset
    if not audit_agrees:
        return _make_result(
            criterion="gdb_retrieval",
            status="failed",
            passed=False,
            expected="pending_verification",
            actual=actual_id,
            reason=(
                f"GDB ToolMessage ({ev['tool_chosen_id']}) disagrees with "
                f"golden_retrieval_audit ({ev['audit_selected_id']})."
            ),
            relevant_evidence=ev,
        )

    if baseline_id is not None:
        if actual_id is None:
            return _make_result(
                criterion="gdb_retrieval",
                status="failed",
                passed=False,
                expected=f"baseline:{baseline_id}",
                actual=None,
                reason=f"English baseline retrieved {baseline_id!r}, but this query retrieved nothing.",
                relevant_evidence={**ev, "baseline_question_id": baseline_id},
            )
        if actual_id != baseline_id:
            return _make_result(
                criterion="gdb_retrieval",
                status="failed",
                passed=False,
                expected=f"baseline:{baseline_id}",
                actual=actual_id,
                reason=(
                    f"Cross-lingual retrieval mismatch: retrieved {actual_id!r}, "
                    f"while English baseline retrieved {baseline_id!r}."
                ),
                relevant_evidence={**ev, "baseline_question_id": baseline_id},
            )
        return _make_result(
            criterion="gdb_retrieval",
            status="passed",
            passed=True,
            expected=f"baseline:{baseline_id}",
            actual=actual_id,
            reason=(
                "Retrieved GDB ID matches English baseline parity "
                "(dataset expected_gdb_question_id is still pending verification)."
            ),
            relevant_evidence={**ev, "baseline_question_id": baseline_id},
        )

    return _make_result(
        criterion="gdb_retrieval",
        status="missing_evidence",
        passed=None,
        expected=expected_id_raw,
        actual=actual_id,
        reason="expected_gdb_question_id is pending/null and no English baseline ID is available.",
        relevant_evidence=ev,
    )


# =============================================================================
# CRITERION 2: RESPONSE LANGUAGE
# =============================================================================


def validate_response_language(
    case: dict[str, Any],
    execution_record: dict[str, Any],
    *,
    min_script_ratio: float = 0.70,
    min_alpha_chars: int = 3,
    permitted_terms: Iterable[str] = (),
    glossary_path: Path = DEFAULT_GLOSSARY_PATH,
) -> dict[str, Any]:
    """Validate Criterion 2: Final answer body matches expected language/script.

    Limitation: Unicode script detection verifies script consistency (e.g., Devanagari
    for Hindi, Tamil for Tamil) and strips URLs, numbers, and whitelisted agricultural
    acronyms/terms; it does not prove semantic language correctness (for example,
    Marathi and Hindi share the Devanagari script).
    """
    script_lang, vocal_lang = _resolve_language_pair(case, execution_record)
    expected_script = "Latin" if script_lang == "English" else script_lang

    raw_answer = _norm(execution_record.get("final_answer_text"))
    if not raw_answer:
        return _make_result(
            criterion="response_language",
            status="missing_evidence",
            passed=None,
            expected={"language": vocal_lang, "script": expected_script},
            actual=None,
            reason="final_answer_text is missing or empty.",
            relevant_evidence={},
        )

    body, footer = split_answer_body_and_footer(
        raw_answer,
        script_language=script_lang,
        vocal_language=vocal_lang,
    )
    if not body:
        return _make_result(
            criterion="response_language",
            status="missing_evidence",
            passed=None,
            expected={"language": vocal_lang, "script": expected_script},
            actual=None,
            reason="Answer body is empty after removing footer.",
            relevant_evidence={"footer_detected": bool(footer)},
        )

    extra_terms = list(load_permitted_glossary_terms(glossary_path))
    extra_terms.extend(permitted_terms)
    if case.get("crop"):
        extra_terms.append(str(case["crop"]))
    location = case.get("location")
    if isinstance(location, dict):
        for loc_val in location.values():
            if loc_val:
                extra_terms.append(str(loc_val))
    cleaned = _strip_urls_and_technical_noise(body, permitted_terms=extra_terms)

    counts = _count_scripts(cleaned)
    total_letters = sum(counts.values())
    detected_script = detect_script(cleaned)
    detected_script_label = detect_script_language(cleaned)

    if total_letters == 0:
        return _make_result(
            criterion="response_language",
            status="missing_evidence",
            passed=None,
            expected={"language": vocal_lang, "script": expected_script},
            actual={"detected_script": detected_script, "letter_count": 0},
            reason="No alphabetic script characters remain after removing URLs, numbers, and technical acronyms.",
            relevant_evidence={"body_preview": body[:200], "counts": counts},
        )

    target_chars = counts.get(expected_script, 0)
    target_ratio = target_chars / total_letters

    # Very short / nearly empty answers (< min_alpha_chars): fail on wrong script,
    # otherwise mark needs_review when < 2 letters (too short to verify reliably).
    if total_letters < min_alpha_chars:
        if target_chars < total_letters:
            return _make_result(
                criterion="response_language",
                status="failed",
                passed=False,
                expected={"language": vocal_lang, "script": expected_script},
                actual={
                    "detected_script": detected_script,
                    "detected_script_label": detected_script_label,
                    "target_script_ratio": round(target_ratio, 4),
                },
                reason=f"Short response contains unexpected script {detected_script!r} instead of {expected_script!r}.",
                relevant_evidence={"counts": counts, "total_letters": total_letters},
            )
        return _make_result(
            criterion="response_language",
            status="needs_review",
            passed=None,
            expected={"language": vocal_lang, "script": expected_script},
            actual={
                "detected_script": detected_script,
                "detected_script_label": detected_script_label,
                "target_script_ratio": round(target_ratio, 4),
            },
            reason=(
                f"Response has only {total_letters} alphabetic character(s) (< min_alpha_chars={min_alpha_chars}); "
                "too short to reliably confirm language."
            ),
            relevant_evidence={"counts": counts, "total_letters": total_letters},
        )

    if expected_script == "Latin":
        non_latin = total_letters - target_chars
        passed = detected_script == "Latin" and target_ratio >= min_script_ratio
        reason = (
            f"Response uses Latin script ({target_ratio:.1%}) matching {vocal_lang}."
            if passed
            else f"Expected Latin script for {vocal_lang}, detected {detected_script!r} "
            f"(Latin ratio {target_ratio:.1%}, non-Latin letters={non_latin})."
        )
    else:
        passed = detected_script == expected_script and target_ratio >= min_script_ratio
        reason = (
            f"Response uses {expected_script} script ({target_ratio:.1%}) for {vocal_lang}."
            if passed
            else f"Expected {expected_script} script for {vocal_lang}, detected {detected_script!r} "
            f"(target script ratio {target_ratio:.1%} < {min_script_ratio:.0%})."
        )

    return _make_result(
        criterion="response_language",
        status="passed" if passed else "failed",
        passed=passed,
        expected={"language": vocal_lang, "script": expected_script},
        actual={
            "detected_script": detected_script,
            "detected_script_label": detected_script_label,
            "target_script_ratio": round(target_ratio, 4),
            "plan_vocal_language": execution_record.get("vocal_language"),
            "plan_script_language": execution_record.get("script_language"),
        },
        reason=reason,
        relevant_evidence={
            "counts": {k: v for k, v in counts.items() if v > 0},
            "total_letters": total_letters,
            "footer_stripped": bool(footer),
        },
    )


# =============================================================================
# CRITERION 3: LOCALIZED TWO-HOUR DISCLAIMER
# =============================================================================


def _parse_ist_hour(
    execution_record: dict[str, Any],
    *,
    now_ist: Optional[datetime] = None,
) -> tuple[Optional[int], str]:
    """Resolve IST hour in ``Asia/Kolkata`` without silently assuming naive timezone.

    Returns ``(ist_hour, timestamp_status)`` where ``timestamp_status`` is one of
    ``"ok"``, ``"missing"``, ``"invalid"``, or ``"naive_timezone"``.
    """
    if now_ist is not None:
        if now_ist.tzinfo is None:
            return None, "naive_timezone"
        return now_ist.astimezone(ASIA_KOLKATA).hour, "ok"

    ts = execution_record.get("executed_at")
    if not isinstance(ts, str) or not ts.strip():
        return None, "missing"
    try:
        dt = datetime.fromisoformat(ts.strip().replace("Z", "+00:00"))
    except ValueError:
        return None, "invalid"
    if dt.tzinfo is None:
        return None, "naive_timezone"
    return dt.astimezone(ASIA_KOLKATA).hour, "ok"


def _expected_expert_variants_for_pair(
    script_language: str,
    vocal_language: str,
    *,
    ist_hour: Optional[int],
) -> tuple[str, dict[str, str]]:
    variants = {
        "two_hour": _norm(get_two_hour_disclaimer(script_language, vocal_language)),
        "late_night": _norm(get_late_night_disclaimer(script_language, vocal_language)),
        "early_morning": _norm(get_early_morning_disclaimer(script_language, vocal_language)),
    }
    if ist_hour is not None and 22 <= ist_hour <= 23:
        preferred = "late_night"
    elif ist_hour is not None and 0 <= ist_hour <= 5:
        preferred = "early_morning"
    else:
        preferred = "two_hour"
    return preferred, variants


def _find_any_catalog_expert_disclaimer(response_norm: str) -> list[dict[str, str]]:
    """Detect any language's 2-hour / late-night / early-morning catalog disclaimer."""
    hits: list[dict[str, str]] = []
    for (script, vocal), row in get_catalog().items():
        for variant_name, field_name in (
            ("two_hour", "two_hour_disclaimer"),
            ("late_night", "late_night_disclaimer"),
            ("early_morning", "early_morning_disclaimer"),
        ):
            text = _norm(getattr(row, field_name, ""))
            if text and text in response_norm:
                hits.append(
                    {
                        "script_language": script,
                        "vocal_language": vocal,
                        "variant": variant_name,
                    }
                )
    return hits


def validate_two_hour_disclaimer(
    case: dict[str, Any],
    execution_record: dict[str, Any],
    *,
    now_ist: Optional[datetime] = None,
) -> dict[str, Any]:
    """Validate Criterion 3: Localized two-hour (or IST night/morning) disclaimer."""
    script_lang, vocal_lang = _resolve_language_pair(case, execution_record)
    raw_answer = _norm(execution_record.get("final_answer_text"))
    if not raw_answer:
        return _make_result(
            criterion="two_hour_disclaimer",
            status="missing_evidence",
            passed=None,
            expected=None,
            actual=None,
            reason="final_answer_text is missing or empty.",
            relevant_evidence={},
        )

    translate_path = execution_record.get("translate_path")
    needs_rel_disc = bool(execution_record.get("needs_relevance_disclaimer"))
    runtime_expects_2hr = (translate_path == "empty_gdb") or needs_rel_disc

    case_expectation = case.get("expect_two_hour_disclaimer")
    scenario_type = case.get("scenario_type")
    if isinstance(case_expectation, bool):
        expected_required = case_expectation
        expectation_source = "case.expect_two_hour_disclaimer"
    elif scenario_type == "uncovered":
        expected_required = True
        expectation_source = "case.scenario_type=uncovered"
    elif scenario_type == "covered":
        expected_required = False
        expectation_source = "case.scenario_type=covered"
    else:
        expected_required = runtime_expects_2hr
        expectation_source = "runtime_state"

    catalog = get_catalog()
    if (script_lang, vocal_lang) not in catalog:
        return _make_result(
            criterion="two_hour_disclaimer",
            status="missing_evidence",
            passed=None,
            expected={"language": vocal_lang, "script": script_lang},
            actual=None,
            reason=f"Official translation catalog has no entry for ({script_lang}, {vocal_lang}).",
            relevant_evidence={},
        )

    ist_hour, timestamp_status = _parse_ist_hour(execution_record, now_ist=now_ist)
    preferred_variant, expected_variants = _expected_expert_variants_for_pair(
        script_lang,
        vocal_lang,
        ist_hour=ist_hour,
    )
    expected_testing = _norm(get_testing_disclaimer(script_lang, vocal_lang))
    testing_present = bool(expected_testing and expected_testing in raw_answer)

    matched_expected_variant: Optional[str] = None
    for v_name, v_text in expected_variants.items():
        if v_text and v_text in raw_answer:
            matched_expected_variant = v_name
            break

    all_catalog_hits = _find_any_catalog_expert_disclaimer(raw_answer)
    wrong_lang_hits = [
        h
        for h in all_catalog_hits
        if (h["script_language"], h["vocal_language"]) != (script_lang, vocal_lang)
    ]

    evidence = {
        "expectation_source": expectation_source,
        "translate_path": translate_path,
        "needs_relevance_disclaimer": needs_rel_disc,
        "ist_hour": ist_hour,
        "timestamp_status": timestamp_status,
        "preferred_variant": preferred_variant,
        "matched_expected_variant": matched_expected_variant,
        "testing_disclaimer_present": testing_present,
        "all_catalog_disclaimer_hits": all_catalog_hits,
    }

    if not expected_required:
        if matched_expected_variant or all_catalog_hits:
            return _make_result(
                criterion="two_hour_disclaimer",
                status="failed",
                passed=False,
                expected={"required": False},
                actual={"found_variants": all_catalog_hits or [matched_expected_variant]},
                reason="Two-hour expert disclaimer appeared even though it was not expected.",
                relevant_evidence=evidence,
            )
        return _make_result(
            criterion="two_hour_disclaimer",
            status="passed",
            passed=True,
            expected={"required": False},
            actual={"disclaimer_present": False, "testing_disclaimer_present": testing_present},
            reason="Two-hour disclaimer was not expected and is absent.",
            relevant_evidence=evidence,
        )

    # Expected == True
    if matched_expected_variant is not None:
        if timestamp_status != "ok":
            return _make_result(
                criterion="two_hour_disclaimer",
                status="needs_review",
                passed=None,
                expected={
                    "required": True,
                    "language": vocal_lang,
                    "script": script_lang,
                    "variant": "requires_timezone_aware_timestamp",
                },
                actual={"matched_variant": matched_expected_variant, "timestamp_status": timestamp_status},
                reason=(
                    f"Found {matched_expected_variant} disclaimer for ({script_lang}, {vocal_lang}), "
                    f"but IST time window could not be verified (timestamp_status={timestamp_status!r})."
                ),
                relevant_evidence=evidence,
            )
        if ist_hour is not None and matched_expected_variant != preferred_variant:
            return _make_result(
                criterion="two_hour_disclaimer",
                status="failed",
                passed=False,
                expected={
                    "required": True,
                    "language": vocal_lang,
                    "script": script_lang,
                    "variant": preferred_variant,
                },
                actual={"matched_variant": matched_expected_variant},
                reason=(
                    f"Found {matched_expected_variant} disclaimer for ({script_lang}, {vocal_lang}), "
                    f"but IST hour {ist_hour} requires {preferred_variant}."
                ),
                relevant_evidence=evidence,
            )
        return _make_result(
            criterion="two_hour_disclaimer",
            status="passed",
            passed=True,
            expected={
                "required": True,
                "language": vocal_lang,
                "script": script_lang,
                "variant": preferred_variant,
            },
            actual={
                "matched_variant": matched_expected_variant,
                "language": vocal_lang,
                "script": script_lang,
            },
            reason=f"Exact localized {matched_expected_variant} disclaimer present for ({script_lang}, {vocal_lang}).",
            relevant_evidence=evidence,
        )

    if wrong_lang_hits:
        return _make_result(
            criterion="two_hour_disclaimer",
            status="failed",
            passed=False,
            expected={"required": True, "language": vocal_lang, "script": script_lang},
            actual={"wrong_language_hits": wrong_lang_hits},
            reason=(
                f"Expected localized disclaimer for ({script_lang}, {vocal_lang}), "
                f"but found disclaimer in {wrong_lang_hits[0]['vocal_language']} "
                f"({wrong_lang_hits[0]['script_language']})."
            ),
            relevant_evidence=evidence,
        )

    reason = (
        "Found testing disclaimer only; required localized two-hour disclaimer is missing."
        if testing_present
        else f"Required localized two-hour disclaimer for ({script_lang}, {vocal_lang}) is missing."
    )
    return _make_result(
        criterion="two_hour_disclaimer",
        status="failed",
        passed=False,
        expected={"required": True, "language": vocal_lang, "script": script_lang},
        actual={"disclaimer_present": False, "testing_disclaimer_present": testing_present},
        reason=reason,
        relevant_evidence=evidence,
    )


# =============================================================================
# CRITERION 4: MID-ANSWER LANGUAGE SWITCHING
# =============================================================================


def load_permitted_glossary_terms(
    glossary_path: Path = DEFAULT_GLOSSARY_PATH,
) -> set[str]:
    """Load canonical English and validated terms from terminology_glossary.json."""
    terms: set[str] = set(_DEFAULT_PERMITTED_LATIN_TOKENS)
    if not glossary_path.exists():
        return terms
    try:
        payload = json.loads(glossary_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return terms
    for entry in payload.get("terms") or []:
        if not isinstance(entry, dict):
            continue
        canonical = entry.get("canonical_en")
        if isinstance(canonical, str) and canonical.strip():
            for word in _LATIN_WORD_RE.findall(canonical):
                terms.add(word.lower())
        translations = entry.get("translations") or {}
        if isinstance(translations, dict):
            for val in translations.values():
                if isinstance(val, str) and val.strip():
                    for word in _LATIN_WORD_RE.findall(val):
                        terms.add(word.lower())
    return terms


def _max_consecutive_foreign(tokens: list[str], foreign_set: set[str]) -> int:
    best = 0
    cur = 0
    for tok in tokens:
        if tok.lower() in foreign_set:
            cur += 1
            best = max(best, cur)
        else:
            cur = 0
    return best


def validate_language_switching(
    case: dict[str, Any],
    execution_record: dict[str, Any],
    *,
    permitted_terms: Iterable[str] = (),
    glossary_path: Path = DEFAULT_GLOSSARY_PATH,
    max_foreign_token_ratio: float = 0.15,
    consecutive_foreign_threshold: int = 3,
    sentence_foreign_ratio_threshold: float = 0.40,
    min_foreign_word_len: int = 3,
    min_word_tokens: int = 2,
) -> dict[str, Any]:
    """Validate Criterion 4: No unexpected mid-answer language/script switching."""
    script_lang, vocal_lang = _resolve_language_pair(case, execution_record)
    expected_script = "Latin" if script_lang == "English" else script_lang

    raw_answer = _norm(execution_record.get("final_answer_text"))
    if not raw_answer:
        return _make_result(
            criterion="mid_answer_language_switching",
            status="missing_evidence",
            passed=None,
            expected={"language": vocal_lang, "script": expected_script},
            actual=None,
            reason="final_answer_text is missing or empty.",
            relevant_evidence={},
        )

    body, footer = split_answer_body_and_footer(
        raw_answer,
        script_language=script_lang,
        vocal_language=vocal_lang,
    )
    if not body:
        return _make_result(
            criterion="mid_answer_language_switching",
            status="missing_evidence",
            passed=None,
            expected={"language": vocal_lang, "script": expected_script},
            actual=None,
            reason="Answer body is empty after removing footer.",
            relevant_evidence={"footer_stripped": bool(footer)},
        )

    whitelist = load_permitted_glossary_terms(glossary_path)
    for item in permitted_terms:
        for w in _LATIN_WORD_RE.findall(str(item or "")):
            whitelist.add(w.lower())
    if case.get("crop"):
        for w in _LATIN_WORD_RE.findall(str(case["crop"])):
            whitelist.add(w.lower())
    location = case.get("location")
    if isinstance(location, dict):
        for loc_val in location.values():
            for w in _LATIN_WORD_RE.findall(str(loc_val or "")):
                whitelist.add(w.lower())

    sentences = [s.strip() for s in _SENTENCE_SPLIT_RE.split(body) if s.strip()]
    flagged_segments: list[dict[str, Any]] = []
    review_segments: list[dict[str, Any]] = []
    total_word_tokens = 0
    total_unexpected_foreign_tokens = 0

    for idx, sentence in enumerate(sentences, start=1):
        cleaned_sentence = _URL_RE.sub(" ", sentence)
        cleaned_sentence = _EMAIL_RE.sub(" ", cleaned_sentence)
        words = _ANY_WORD_RE.findall(cleaned_sentence)
        alpha_words = [
            w for w in words if any(p.search(w) for p in _SCRIPT_CHAR_PATTERNS.values())
        ]
        if not alpha_words:
            continue
        total_word_tokens += len(alpha_words)

        if expected_script == "Latin":
            other_indic_words = [
                w
                for w in alpha_words
                if any(
                    pat.search(w)
                    for name, pat in _SCRIPT_CHAR_PATTERNS.items()
                    if name != "Latin"
                )
            ]
            if other_indic_words:
                total_unexpected_foreign_tokens += len(other_indic_words)
                flagged_segments.append(
                    {
                        "sentence_index": idx,
                        "sentence": sentence,
                        "foreign_tokens": other_indic_words,
                        "issue": "unexpected_indic_script_in_english",
                    }
                )
            continue

        # Native Indic script body
        other_indic_words = [
            w
            for w in alpha_words
            if any(
                pat.search(w)
                for name, pat in _SCRIPT_CHAR_PATTERNS.items()
                if name not in {expected_script, "Latin"}
            )
        ]
        unexpected_latin_words = [
            w
            for w in alpha_words
            if _LATIN_WORD_RE.fullmatch(w)
            and len(w) >= min_foreign_word_len
            and w.lower() not in whitelist
        ]

        if other_indic_words:
            total_unexpected_foreign_tokens += len(other_indic_words)
            flagged_segments.append(
                {
                    "sentence_index": idx,
                    "sentence": sentence,
                    "foreign_tokens": other_indic_words,
                    "issue": "unexpected_other_indic_script",
                }
            )

        if unexpected_latin_words:
            total_unexpected_foreign_tokens += len(unexpected_latin_words)
            foreign_set = {w.lower() for w in unexpected_latin_words}
            max_run = _max_consecutive_foreign(alpha_words, foreign_set)
            sent_ratio = len(unexpected_latin_words) / len(alpha_words)
            if (
                max_run >= consecutive_foreign_threshold
                or (len(unexpected_latin_words) >= 2 and sent_ratio >= sentence_foreign_ratio_threshold)
            ):
                flagged_segments.append(
                    {
                        "sentence_index": idx,
                        "sentence": sentence,
                        "foreign_tokens": unexpected_latin_words,
                        "max_consecutive_foreign": max_run,
                        "sentence_foreign_ratio": round(sent_ratio, 4),
                        "issue": "unexpected_latin_code_switch",
                    }
                )
            elif max_run >= 2 or len(unexpected_latin_words) >= 2:
                review_segments.append(
                    {
                        "sentence_index": idx,
                        "sentence": sentence,
                        "foreign_tokens": unexpected_latin_words,
                        "max_consecutive_foreign": max_run,
                        "sentence_foreign_ratio": round(sent_ratio, 4),
                        "issue": "short_foreign_phrase_needs_review",
                    }
                )

    if total_word_tokens == 0:
        return _make_result(
            criterion="mid_answer_language_switching",
            status="missing_evidence",
            passed=None,
            expected={"language": vocal_lang, "script": expected_script},
            actual=None,
            reason="No alphabetic word tokens remain in answer body after removing footer, URLs, and numbers.",
            relevant_evidence={"footer_stripped": bool(footer)},
        )

    if total_word_tokens < min_word_tokens and not flagged_segments:
        return _make_result(
            criterion="mid_answer_language_switching",
            status="needs_review",
            passed=None,
            expected={"language": vocal_lang, "script": expected_script},
            actual={
                "total_word_tokens": total_word_tokens,
                "unexpected_foreign_tokens": total_unexpected_foreign_tokens,
            },
            reason=(
                f"Answer body has only {total_word_tokens} word token(s) (< min_word_tokens={min_word_tokens}); "
                "too short to reliably assess mid-answer language switching."
            ),
            relevant_evidence={
                "total_word_tokens": total_word_tokens,
                "review_segments": review_segments,
                "footer_stripped": bool(footer),
            },
        )

    overall_ratio = (
        total_unexpected_foreign_tokens / total_word_tokens
        if total_word_tokens > 0
        else 0.0
    )

    has_switching = bool(flagged_segments) or (
        overall_ratio > max_foreign_token_ratio and total_unexpected_foreign_tokens >= 3
    )

    if has_switching and not flagged_segments:
        flagged_segments.append(
            {
                "sentence_index": None,
                "sentence": body[:240],
                "foreign_tokens": [],
                "issue": "excessive_overall_foreign_token_ratio",
            }
        )

    if has_switching:
        return _make_result(
            criterion="mid_answer_language_switching",
            status="failed",
            passed=False,
            expected={"language": vocal_lang, "script": expected_script},
            actual={
                "foreign_token_ratio": round(overall_ratio, 4),
                "unexpected_foreign_tokens": total_unexpected_foreign_tokens,
                "flagged_segment_count": len(flagged_segments),
            },
            reason=(
                f"Detected mid-answer script/language switching in {len(flagged_segments)} segment(s) "
                f"(foreign token ratio {overall_ratio:.1%})."
            ),
            relevant_evidence={
                "total_word_tokens": total_word_tokens,
                "flagged_segments": flagged_segments,
                "review_segments": review_segments,
                "footer_stripped": bool(footer),
            },
        )

    if review_segments:
        return _make_result(
            criterion="mid_answer_language_switching",
            status="needs_review",
            passed=None,
            expected={"language": vocal_lang, "script": expected_script},
            actual={
                "foreign_token_ratio": round(overall_ratio, 4),
                "unexpected_foreign_tokens": total_unexpected_foreign_tokens,
                "flagged_segment_count": 0,
                "review_segment_count": len(review_segments),
            },
            reason=(
                f"Detected short foreign-language phrase in {len(review_segments)} segment(s) "
                "below full switching threshold; human review recommended."
            ),
            relevant_evidence={
                "total_word_tokens": total_word_tokens,
                "flagged_segments": [],
                "review_segments": review_segments,
                "footer_stripped": bool(footer),
            },
        )

    return _make_result(
        criterion="mid_answer_language_switching",
        status="passed",
        passed=True,
        expected={"language": vocal_lang, "script": expected_script},
        actual={
            "foreign_token_ratio": round(overall_ratio, 4),
            "unexpected_foreign_tokens": total_unexpected_foreign_tokens,
            "flagged_segment_count": 0,
        },
        reason=f"No unexpected mid-answer language switching detected (foreign ratio {overall_ratio:.1%}).",
        relevant_evidence={
            "total_word_tokens": total_word_tokens,
            "flagged_segments": [],
            "review_segments": [],
            "footer_stripped": bool(footer),
        },
    )


def _compute_deterministic_overall_status(results: dict[str, dict[str, Any]]) -> str:
    """Compute overall deterministic status with strict non-masking precedence."""
    statuses = [str((r or {}).get("status") or "error") for r in results.values()]
    if "error" in statuses:
        return "error"
    if "failed" in statuses:
        return "failed"
    if "missing_evidence" in statuses:
        return "missing_evidence"
    if "needs_review" in statuses:
        return "needs_review"
    if all(s == "na" for s in statuses):
        return "na"
    applicable = [s for s in statuses if s != "na"]
    if applicable and all(s == "skipped" for s in applicable):
        return "skipped"
    return "passed"


def _run_validator_safely(criterion: str, fn: Any) -> dict[str, Any]:
    try:
        return fn()
    except Exception as exc:
        return _make_result(
            criterion=criterion,
            status="error",
            passed=None,
            expected=None,
            actual=None,
            reason=f"Unexpected validator error ({type(exc).__name__}): {exc}",
            relevant_evidence={"error_type": type(exc).__name__},
        )


def evaluate_case_deterministic(
    case: dict[str, Any],
    execution_record: dict[str, Any],
    *,
    baseline_record: Optional[dict[str, Any]] = None,
    now_ist: Optional[datetime] = None,
    permitted_terms: Iterable[str] = (),
) -> dict[str, Any]:
    """Run all four Phase 3B deterministic validators on a single case."""
    results = {
        "gdb_retrieval": _run_validator_safely(
            "gdb_retrieval",
            lambda: validate_gdb_retrieval(
                case, execution_record, baseline_record=baseline_record
            ),
        ),
        "response_language": _run_validator_safely(
            "response_language",
            lambda: validate_response_language(
                case, execution_record, permitted_terms=permitted_terms
            ),
        ),
        "two_hour_disclaimer": _run_validator_safely(
            "two_hour_disclaimer",
            lambda: validate_two_hour_disclaimer(
                case, execution_record, now_ist=now_ist
            ),
        ),
        "mid_answer_language_switching": _run_validator_safely(
            "mid_answer_language_switching",
            lambda: validate_language_switching(
                case, execution_record, permitted_terms=permitted_terms
            ),
        ),
    }

    return {
        "case_id": case.get("case_id"),
        "scenario_id": case.get("scenario_id"),
        "language": case.get("language"),
        "domain": case.get("domain"),
        "overall_status": _compute_deterministic_overall_status(results),
        "criteria": results,
    }
