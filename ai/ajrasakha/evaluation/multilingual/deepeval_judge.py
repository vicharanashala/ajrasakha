"""Optional DeepEval semantic judge integration for multilingual evaluation (Phase 3C).

Evaluates four semantic dimensions separately from Phase 3B deterministic checks:
1. ``faithfulness``: Groundedness of the answer in retrieved/reference context.
2. ``answer_relevancy``: Whether the answer addresses the farmer's query.
3. ``agricultural_terminology``: Accuracy of crop/pest/pesticide/scheme/soil
   terminology translation or transliteration using the project glossary.
4. ``cross_lingual_naturalness``: Understandability and naturalness in the
   expected target language.

Design principles:
- DeepEval is an optional dependency; missing installation or missing API
  credentials returns structured ``skipped`` results without crashing.
- Missing reference context or unverified glossary translations are never
  treated as ``passed``.
- Deterministic Phase 3B checks and semantic Phase 3C checks remain separated.
"""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, Optional

from ajrasakha.evaluation.multilingual.schemas import LANGUAGE_SCRIPTS
from ajrasakha.evaluation.multilingual.validators import (
    DEFAULT_GLOSSARY_PATH,
    evaluate_case_deterministic,
    split_answer_body_and_footer,
)

JudgeStatus = Literal["passed", "failed", "skipped", "needs_review", "missing_evidence", "error"]

_NON_CONTEXT_TOOL_NAMES = frozenset(
    {"upload_question_to_reviewer_system", "location_information_tool"}
)

DEFAULT_THRESHOLDS: dict[str, float] = {
    "faithfulness": 0.7,
    "answer_relevancy": 0.7,
    "agricultural_terminology": 0.7,
    "cross_lingual_naturalness": 0.7,
}


@dataclass(frozen=True, slots=True)
class DeepEvalConfig:
    """Configuration for optional DeepEval semantic evaluation."""

    model: Optional[str] = None
    provider: Literal["openai", "gemini"] = "openai"
    api_key_env: Optional[str] = None
    faithfulness_threshold: float = DEFAULT_THRESHOLDS["faithfulness"]
    relevancy_threshold: float = DEFAULT_THRESHOLDS["answer_relevancy"]
    terminology_threshold: float = DEFAULT_THRESHOLDS["agricultural_terminology"]
    naturalness_threshold: float = DEFAULT_THRESHOLDS["cross_lingual_naturalness"]
    glossary_path: Path = DEFAULT_GLOSSARY_PATH
    include_reason: bool = True

    @property
    def credential_env(self) -> str:
        default_env = "GOOGLE_API_KEY" if self.provider == "gemini" else "OPENAI_API_KEY"
        return (self.api_key_env or default_env).strip()

    def threshold_for(self, dimension: str) -> float:
        mapping = {
            "faithfulness": self.faithfulness_threshold,
            "answer_relevancy": self.relevancy_threshold,
            "agricultural_terminology": self.terminology_threshold,
            "cross_lingual_naturalness": self.naturalness_threshold,
        }
        return mapping.get(dimension, 0.7)


def _make_metric_result(
    *,
    metric_name: str,
    dimension: str,
    status: JudgeStatus,
    score: Optional[float],
    threshold: float,
    passed: Optional[bool],
    reason: str,
    relevant_evidence: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    return {
        "metric_name": metric_name,
        "dimension": dimension,
        "status": status,
        "score": score,
        "threshold": threshold,
        "passed": passed,
        "reason": reason,
        "relevant_evidence": relevant_evidence or {},
    }


def _load_deepeval_components() -> dict[str, Any]:
    """Lazily import optional DeepEval classes."""
    from deepeval.metrics import (  # type: ignore[import-not-found]
        AnswerRelevancyMetric,
        FaithfulnessMetric,
        GEval,
    )
    from deepeval.test_case import (  # type: ignore[import-not-found]
        LLMTestCase,
        LLMTestCaseParams,
    )
    return {
        "FaithfulnessMetric": FaithfulnessMetric,
        "AnswerRelevancyMetric": AnswerRelevancyMetric,
        "GEval": GEval,
        "LLMTestCase": LLMTestCase,
        "LLMTestCaseParams": LLMTestCaseParams,
    }


def is_deepeval_available() -> bool:
    """Return True if the optional ``deepeval`` package can be imported."""
    try:
        _load_deepeval_components()
        return True
    except ImportError:
        return False


def has_judge_credentials(config: DeepEvalConfig) -> bool:
    """Check whether judge LLM credentials are configured via environment."""
    if config.model is not None and not isinstance(config.model, str):
        # Custom DeepEvalBaseLLM / injected model object does not require env key
        return True
    return bool(os.getenv(config.credential_env, "").strip())


def _flatten_content(content: Any) -> str:
    """Flatten string, dict, or structured content-block list into text."""
    if content is None:
        return ""
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, dict):
        return json.dumps(content, ensure_ascii=False)
    if isinstance(content, list):
        parts: list[str] = []
        for block in content:
            if isinstance(block, str):
                parts.append(block)
            elif isinstance(block, dict):
                text = block.get("text")
                if isinstance(text, str):
                    parts.append(text)
                else:
                    parts.append(json.dumps(block, ensure_ascii=False))
        return "".join(parts).strip()
    return str(content).strip()


def _parse_gdb_item(raw_item: Any) -> tuple[Optional[dict[str, Any]], bool]:
    """Return ``(parsed_dict, is_malformed)`` for a GDB ToolMessage or payload."""
    if isinstance(raw_item, dict):
        return raw_item, False
    if isinstance(raw_item, str):
        stripped = raw_item.strip()
        if not stripped:
            return None, False
        try:
            parsed = json.loads(stripped)
            if isinstance(parsed, dict):
                return parsed, False
            return None, True
        except json.JSONDecodeError:
            return None, True
    if isinstance(raw_item, list):
        text = _flatten_content(raw_item)
        return _parse_gdb_item(text)
    return None, False


def _append_gdb_payload_contexts(
    gdb_dict: dict[str, Any],
    contexts: list[str],
    sources: list[str],
) -> None:
    for key in ("exact_match", "similar_pair1", "selected_match"):
        match = gdb_dict.get(key)
        if isinstance(match, dict):
            q = str(match.get("question") or "").strip()
            a = str(match.get("answer") or "").strip()
            if a:
                snippet = f"Q: {q}\nA: {a}" if q else a
                if snippet not in contexts:
                    contexts.append(snippet)
                    sources.append(f"gdb:{key}")


def extract_normalized_retrieval_context(
    case: dict[str, Any],
    execution_record: dict[str, Any],
) -> dict[str, Any]:
    """Extract and classify retrieval/reference context from Phase 3A records.

    Distinguishes:
    - ``"valid_context"``: At least one non-empty reference/tool context found.
    - ``"malformed_evidence"``: GDB tool payload was malformed/unparseable.
    - ``"gdb_expected_missing"``: GDB was expected but retrieval context is absent.
    - ``"gdb_not_applicable"``: GDB is not applicable and no specialist context exists.
    - ``"no_context"``: No retrieval or reference context is available.
    """
    contexts: list[str] = []
    sources: list[str] = []
    malformed = False

    # 1. Explicit retrieval_context / reference_context
    for field_name, source_obj in (
        ("retrieval_context", execution_record),
        ("reference_context", case),
    ):
        explicit = source_obj.get(field_name)
        if isinstance(explicit, str) and explicit.strip():
            val = explicit.strip()
            if val not in contexts:
                contexts.append(val)
                sources.append(field_name)
        elif isinstance(explicit, list):
            for item in explicit:
                text = _flatten_content(item)
                if text and text not in contexts:
                    contexts.append(text)
                    sources.append(field_name)

    # 2. Singular gdb_tool_message and plural gdb_tool_messages
    raw_gdb_items: list[Any] = []
    if execution_record.get("gdb_tool_message") is not None:
        raw_gdb_items.append(execution_record.get("gdb_tool_message"))
    plural_gdb = execution_record.get("gdb_tool_messages")
    if isinstance(plural_gdb, list):
        raw_gdb_items.extend(plural_gdb)
    elif plural_gdb is not None:
        raw_gdb_items.append(plural_gdb)

    if execution_record.get("gdb_evidence_status") == "malformed":
        malformed = True

    for item in raw_gdb_items:
        parsed, is_bad = _parse_gdb_item(item)
        if is_bad:
            malformed = True
        elif parsed:
            _append_gdb_payload_contexts(parsed, contexts, sources)

    # 3. Top-level exact_match / similar_pair1 / selected_match on execution_record
    _append_gdb_payload_contexts(execution_record, contexts, sources)

    # 4. Messages in execution_record (tool messages only; never assistant/human messages)
    messages = execution_record.get("messages")
    if isinstance(messages, list):
        for msg in messages:
            if not isinstance(msg, dict):
                continue
            msg_type = str(msg.get("type") or msg.get("role") or "").lower()
            if msg_type != "tool":
                continue
            tool_name = str(msg.get("name") or "").strip()
            if tool_name in _NON_CONTEXT_TOOL_NAMES:
                continue
            raw_content = msg.get("content")
            if tool_name == "gdb":
                parsed, is_bad = _parse_gdb_item(raw_content)
                if is_bad:
                    malformed = True
                elif parsed:
                    _append_gdb_payload_contexts(parsed, contexts, sources)
                continue
            text = _flatten_content(raw_content)
            if text and text not in contexts:
                contexts.append(text)
                sources.append(f"tool:{tool_name or 'unknown'}")

    audit = execution_record.get("golden_retrieval_audit")
    gdb_evidence = {
        "chosen_question_id": execution_record.get("chosen_question_id"),
        "selected_question_id": execution_record.get("selected_question_id")
        or (audit.get("selected_question_id") if isinstance(audit, dict) else None),
        "has_golden_retrieval_audit": isinstance(audit, dict) and bool(audit),
        "gdb_evidence_status": execution_record.get("gdb_evidence_status"),
    }

    expected_gdb = bool(case.get("expected_gdb", False))
    if contexts:
        status = "valid_context"
    elif malformed:
        status = "malformed_evidence"
    elif expected_gdb:
        status = "gdb_expected_missing"
    elif case.get("expected_gdb") is False and str(case.get("domain") or "") in {"Weather", "Market"}:
        status = "gdb_not_applicable"
    else:
        status = "no_context"

    return {
        "contexts": contexts,
        "status": status,
        "sources": sources,
        "gdb_evidence": gdb_evidence,
    }


def extract_retrieval_context(
    case: dict[str, Any],
    execution_record: dict[str, Any],
) -> list[str]:
    """Extract reference/retrieval context strings from record or case."""
    return extract_normalized_retrieval_context(case, execution_record)["contexts"]


def load_glossary_entries(glossary_path: Path = DEFAULT_GLOSSARY_PATH) -> list[dict[str, Any]]:
    """Load raw glossary term records from ``terminology_glossary.json``."""
    if not glossary_path.exists():
        return []
    payload = json.loads(glossary_path.read_text(encoding="utf-8"))
    terms = payload.get("terms")
    if not isinstance(terms, list):
        return []
    return [t for t in terms if isinstance(t, dict) and t.get("canonical_en")]


def _term_matches_text(term: str, haystack: str) -> bool:
    cleaned = term.strip()
    if len(cleaned) < 2 or not haystack:
        return False
    if re.fullmatch(r"[A-Za-z0-9\s\-_./]+", cleaned):
        pattern = re.compile(rf"(?<![A-Za-z0-9]){re.escape(cleaned.casefold())}(?![A-Za-z0-9])")
        return bool(pattern.search(haystack.casefold()))
    return cleaned in haystack


def extract_relevant_glossary_terms(
    case: dict[str, Any],
    *,
    glossary_entries: list[dict[str, Any]],
    language: str,
) -> dict[str, Any]:
    """Identify glossary terms relevant to a case and check verification status."""
    english_haystack = " ".join(
        str(part or "")
        for part in (
            case.get("domain"),
            case.get("crop"),
            case.get("subcategory"),
            case.get("question_en"),
            case.get("expected_behaviour"),
        )
    )
    localized_query = str(case.get("query_text") or "")

    relevant: list[dict[str, Any]] = []
    verified_mappings: list[dict[str, Any]] = []
    unverified_terms: list[str] = []
    missing_translations: list[str] = []
    evaluated_terms: list[str] = []

    for entry in glossary_entries:
        canonical = str(entry.get("canonical_en") or "").strip()
        if not canonical:
            continue

        translations = entry.get("translations")
        trans_dict = translations if isinstance(translations, dict) else {}
        translit_raw = entry.get("transliterations") or entry.get("accepted_transliterations")
        translit_dict = translit_raw if isinstance(translit_raw, dict) else {}
        accepted_translit_list = (
            [str(x).strip() for x in translit_raw if isinstance(x, str) and x.strip()]
            if isinstance(translit_raw, list)
            else []
        )

        val_status = str(entry.get("validation_status") or "").strip()
        target_translation = trans_dict.get(language)
        target_translit = translit_dict.get(language) or (
            ", ".join(accepted_translit_list) if accepted_translit_list else None
        )
        is_english = language == "English"
        is_validated = val_status == "validated"

        matched_in: list[str] = []
        if _term_matches_text(canonical, english_haystack) or _term_matches_text(canonical, localized_query):
            matched_in.append("english_scenario")
        if (
            not is_english
            and is_validated
            and isinstance(target_translation, str)
            and target_translation.strip()
            and _term_matches_text(target_translation, localized_query)
        ):
            matched_in.append("localized_query")
        if (
            not is_english
            and is_validated
            and isinstance(target_translit, str)
            and target_translit.strip()
            and _term_matches_text(target_translit, localized_query)
        ):
            matched_in.append("localized_transliteration")

        if not matched_in:
            continue

        evaluated_terms.append(canonical)
        has_translation_text = isinstance(target_translation, str) and bool(target_translation.strip())
        has_translit_text = isinstance(target_translit, str) and bool(target_translit.strip())

        relevant.append(
            {
                "canonical_en": canonical,
                "category": entry.get("category"),
                "validation_status": val_status,
                "target_translation": canonical if is_english else target_translation,
                "target_transliteration": None if is_english else target_translit,
                "matched_in": matched_in,
            }
        )

        if is_english:
            verified_mappings.append(
                {
                    "canonical_en": canonical,
                    "target_term": canonical,
                    "transliteration": "",
                    "category": str(entry.get("category") or ""),
                }
            )
        elif is_validated and (has_translation_text or has_translit_text):
            verified_mappings.append(
                {
                    "canonical_en": canonical,
                    "target_term": target_translation.strip() if has_translation_text else target_translit.strip(),
                    "transliteration": target_translit.strip() if has_translit_text else "",
                    "category": str(entry.get("category") or ""),
                }
            )
        else:
            unverified_terms.append(canonical)
            if not has_translation_text and not has_translit_text:
                missing_translations.append(canonical)

    return {
        "relevant_terms": relevant,
        "evaluated_terms": evaluated_terms,
        "verified_mappings": verified_mappings,
        "unverified_terms": unverified_terms,
        "missing_translations": missing_translations,
    }


def _extract_answer_body(
    case: dict[str, Any],
    execution_record: dict[str, Any],
) -> str:
    raw = str(execution_record.get("final_answer_text") or "").strip()
    if not raw:
        return ""
    language = str(case.get("language") or execution_record.get("vocal_language") or "").strip()
    script = str(
        case.get("script_language")
        or LANGUAGE_SCRIPTS.get(language, "")
        or execution_record.get("script_language")
        or ""
    ).strip()
    body, _ = split_answer_body_and_footer(
        raw,
        script_language=script or None,
        vocal_language=language or None,
    )
    return body


def _run_deepeval_metric(
    metric: Any,
    test_case: Any,
    *,
    metric_name: str,
    dimension: str,
    threshold: float,
    extra_evidence: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Execute a single DeepEval metric instance and normalize its output."""
    try:
        metric.measure(test_case)
        raw_score = getattr(metric, "score", None)
        score = float(raw_score) if raw_score is not None else None
        is_successful = getattr(metric, "is_successful", None)
        if callable(is_successful):
            passed = bool(is_successful())
        elif hasattr(metric, "success") and getattr(metric, "success") is not None:
            passed = bool(getattr(metric, "success"))
        elif score is not None:
            passed = score >= threshold
        else:
            passed = False

        reason = str(getattr(metric, "reason", "") or "").strip()
        if not reason:
            reason = (
                f"{metric_name} scored {score:.3f} against threshold {threshold:.3f}."
                if score is not None
                else f"{metric_name} completed without an explicit reason."
            )
        return _make_metric_result(
            metric_name=metric_name,
            dimension=dimension,
            status="passed" if passed else "failed",
            score=score,
            threshold=threshold,
            passed=passed,
            reason=reason,
            relevant_evidence=extra_evidence,
        )
    except Exception as exc:
        return _make_metric_result(
            metric_name=metric_name,
            dimension=dimension,
            status="error",
            score=None,
            threshold=threshold,
            passed=None,
            reason=f"{metric_name} execution failed: {exc}",
            relevant_evidence={**(extra_evidence or {}), "error_type": type(exc).__name__},
        )


def _build_and_run_metric(
    builder_fn: Any,
    *,
    metric_name: str,
    dimension: str,
    threshold: float,
    extra_evidence: Optional[dict[str, Any]] = None,
    needs_review_on_uncertain: bool = False,
) -> dict[str, Any]:
    """Construct and execute a single DeepEval metric, isolating init and runtime errors."""
    try:
        metric, test_case = builder_fn()
    except Exception as exc:
        return _make_metric_result(
            metric_name=metric_name,
            dimension=dimension,
            status="error",
            score=None,
            threshold=threshold,
            passed=None,
            reason=f"{metric_name} initialization failed: {exc}",
            relevant_evidence={
                **(extra_evidence or {}),
                "error_type": type(exc).__name__,
                "error_stage": "initialization",
            },
        )

    result = _run_deepeval_metric(
        metric,
        test_case,
        metric_name=metric_name,
        dimension=dimension,
        threshold=threshold,
        extra_evidence=extra_evidence,
    )
    if (
        needs_review_on_uncertain
        and result["status"] in {"passed", "failed"}
        and (
            result["score"] is None
            or "cannot confidently judge" in result["reason"].lower()
            or "unable to evaluate" in result["reason"].lower()
        )
    ):
        result["status"] = "needs_review"
        result["passed"] = None
    return result


def _skip_all_metrics(
    config: DeepEvalConfig,
    reason: str,
    *,
    evidence: Optional[dict[str, Any]] = None,
) -> dict[str, dict[str, Any]]:
    specs = (
        ("faithfulness", "FaithfulnessMetric"),
        ("answer_relevancy", "AnswerRelevancyMetric"),
        ("agricultural_terminology", "GEval:AgriculturalTerminology"),
        ("cross_lingual_naturalness", "GEval:CrossLingualNaturalness"),
    )
    return {
        dim: _make_metric_result(
            metric_name=name,
            dimension=dim,
            status="skipped",
            score=None,
            threshold=config.threshold_for(dim),
            passed=None,
            reason=reason,
            relevant_evidence=evidence,
        )
        for dim, name in specs
    }


def evaluate_case_semantic(
    case: dict[str, Any],
    execution_record: dict[str, Any],
    *,
    config: Optional[DeepEvalConfig] = None,
    components: Optional[dict[str, Any]] = None,
    glossary_entries: Optional[list[dict[str, Any]]] = None,
) -> dict[str, Any]:
    """Evaluate a single multilingual case using optional DeepEval metrics."""
    cfg = config or DeepEvalConfig()

    if components is None:
        try:
            components = _load_deepeval_components()
        except ImportError:
            metrics = _skip_all_metrics(
                cfg,
                "Optional dependency 'deepeval' is not installed. "
                "Install with: uv sync --extra eval (or pip install -e '.[eval]').",
            )
            return {
                "case_id": case.get("case_id"),
                "overall_status": "skipped",
                "metrics": metrics,
            }

    if not has_judge_credentials(cfg):
        metrics = _skip_all_metrics(
            cfg,
            f"DeepEval judge credentials not found in environment variable '{cfg.credential_env}'.",
            evidence={"api_key_env": cfg.credential_env},
        )
        return {
            "case_id": case.get("case_id"),
            "overall_status": "skipped",
            "metrics": metrics,
        }

    LLMTestCase = components["LLMTestCase"]
    LLMTestCaseParams = components["LLMTestCaseParams"]
    FaithfulnessMetric = components["FaithfulnessMetric"]
    AnswerRelevancyMetric = components["AnswerRelevancyMetric"]
    GEval = components["GEval"]

    query_text = str(case.get("query_text") or execution_record.get("query_text") or "").strip()
    answer_body = _extract_answer_body(case, execution_record)
    language = str(case.get("language") or execution_record.get("vocal_language") or "").strip()
    script_lang = str(
        case.get("script_language")
        or LANGUAGE_SCRIPTS.get(language, "")
        or execution_record.get("script_language")
        or ""
    ).strip()

    if not query_text or not answer_body:
        missing = "query_text" if not query_text else "final_answer_text"
        metrics = _skip_all_metrics(
            cfg,
            f"Cannot run semantic evaluation because '{missing}' is missing or empty.",
            evidence={"missing_field": missing},
        )
        return {
            "case_id": case.get("case_id"),
            "overall_status": "skipped",
            "metrics": metrics,
        }

    results: dict[str, dict[str, Any]] = {}
    model_kwargs: dict[str, Any] = {}
    if cfg.provider == "gemini":
        try:
            gemini_model_type = components.get("GeminiModel")
            if gemini_model_type is None:
                from deepeval.models import GeminiModel as gemini_model_type  # type: ignore[import-not-found]

            model_kwargs["model"] = gemini_model_type(
                model=cfg.model,
                api_key=os.getenv(cfg.credential_env),
            )
        except Exception as exc:
            reason = f"Gemini judge initialization failed: {type(exc).__name__}: {exc}"
            for dimension, metric_name in (
                ("faithfulness", "FaithfulnessMetric"),
                ("answer_relevancy", "AnswerRelevancyMetric"),
                ("agricultural_terminology", "GEval:AgriculturalTerminology"),
                ("cross_lingual_naturalness", "GEval:CrossLingualNaturalness"),
            ):
                results[dimension] = _make_metric_result(
                    metric_name=metric_name,
                    dimension=dimension,
                    status="error",
                    score=None,
                    threshold=cfg.threshold_for(dimension),
                    passed=None,
                    reason=reason,
                )
            return {
                "case_id": case.get("case_id"),
                "overall_status": "error",
                "metrics": results,
            }
    elif cfg.model is not None:
        model_kwargs["model"] = cfg.model

    # 1. Faithfulness
    ctx_info = extract_normalized_retrieval_context(case, execution_record)
    retrieval_context = ctx_info["contexts"]
    ctx_status = ctx_info["status"]
    faith_threshold = cfg.threshold_for("faithfulness")
    if ctx_status == "gdb_not_applicable":
        results["faithfulness"] = _make_metric_result(
            metric_name="FaithfulnessMetric",
            dimension="faithfulness",
            status="skipped",
            score=None,
            threshold=faith_threshold,
            passed=None,
            reason="GDB is not applicable and no specialist-tool retrieval context was present.",
            relevant_evidence={
                "retrieval_context_count": 0,
                "context_status": ctx_status,
                "gdb_evidence": ctx_info["gdb_evidence"],
            },
        )
    elif ctx_status != "valid_context":
        results["faithfulness"] = _make_metric_result(
            metric_name="FaithfulnessMetric",
            dimension="faithfulness",
            status="missing_evidence",
            score=None,
            threshold=faith_threshold,
            passed=None,
            reason=(
                f"Retrieval/reference context unavailable (status={ctx_status}); "
                "missing reference cannot pass faithfulness."
            ),
            relevant_evidence={
                "retrieval_context_count": 0,
                "context_status": ctx_status,
                "gdb_evidence": ctx_info["gdb_evidence"],
            },
        )
    else:
        results["faithfulness"] = _build_and_run_metric(
            lambda: (
                FaithfulnessMetric(
                    threshold=faith_threshold,
                    include_reason=cfg.include_reason,
                    **model_kwargs,
                ),
                LLMTestCase(
                    input=query_text,
                    actual_output=answer_body,
                    retrieval_context=retrieval_context,
                ),
            ),
            metric_name="FaithfulnessMetric",
            dimension="faithfulness",
            threshold=faith_threshold,
            extra_evidence={
                "retrieval_context_count": len(retrieval_context),
                "context_status": ctx_status,
                "context_sources": ctx_info["sources"],
                "gdb_evidence": ctx_info["gdb_evidence"],
            },
        )

    # 2. Answer Relevancy
    rel_threshold = cfg.threshold_for("answer_relevancy")
    results["answer_relevancy"] = _build_and_run_metric(
        lambda: (
            AnswerRelevancyMetric(
                threshold=rel_threshold,
                include_reason=cfg.include_reason,
                **model_kwargs,
            ),
            LLMTestCase(input=query_text, actual_output=answer_body),
        ),
        metric_name="AnswerRelevancyMetric",
        dimension="answer_relevancy",
        threshold=rel_threshold,
        extra_evidence={
            "language": language or None,
            "query_length": len(query_text),
            "answer_body_length": len(answer_body),
        },
    )

    # 3. Agricultural Terminology (GEval + glossary verification gate)
    term_threshold = cfg.threshold_for("agricultural_terminology")
    entries = (
        glossary_entries
        if glossary_entries is not None
        else load_glossary_entries(cfg.glossary_path)
    )
    if not language:
        results["agricultural_terminology"] = _make_metric_result(
            metric_name="GEval:AgriculturalTerminology",
            dimension="agricultural_terminology",
            status="skipped",
            score=None,
            threshold=term_threshold,
            passed=None,
            reason="Target language metadata is missing; cannot verify terminology translation.",
        )
    else:
        term_info = extract_relevant_glossary_terms(
            case,
            glossary_entries=entries,
            language=language,
        )
        unverified = term_info["unverified_terms"]
        verified = term_info["verified_mappings"]
        evaluated_terms = term_info["evaluated_terms"]
        missing_trans = term_info["missing_translations"]
        if unverified:
            results["agricultural_terminology"] = _make_metric_result(
                metric_name="GEval:AgriculturalTerminology",
                dimension="agricultural_terminology",
                status="needs_review",
                score=None,
                threshold=term_threshold,
                passed=None,
                reason=(
                    f"Glossary translations for {language} are unverified/null for: "
                    f"{', '.join(unverified)}. Unverified translations cannot be treated as passed."
                ),
                relevant_evidence={
                    "language": language,
                    "evaluated_terms": evaluated_terms,
                    "unverified_terms": unverified,
                    "missing_translations": missing_trans,
                    "verified_mappings": verified,
                },
            )
        elif not verified:
            results["agricultural_terminology"] = _make_metric_result(
                metric_name="GEval:AgriculturalTerminology",
                dimension="agricultural_terminology",
                status="needs_review",
                score=None,
                threshold=term_threshold,
                passed=None,
                reason="No verified glossary terms matched this scenario for automated terminology scoring.",
                relevant_evidence={
                    "language": language,
                    "evaluated_terms": evaluated_terms,
                    "matched_terms": 0,
                },
            )
        else:
            glossary_lines = "; ".join(
                (
                    f"{m['canonical_en']} ({m['category']}) -> {m['target_term']}"
                    + (f" (transliteration: {m['transliteration']})" if m.get("transliteration") else "")
                )
                for m in verified
            )
            results["agricultural_terminology"] = _build_and_run_metric(
                lambda: (
                    GEval(
                        name="AgriculturalTerminology",
                        criteria=(
                            f"Evaluate whether agricultural crop, pest, pesticide, scheme, and soil "
                            f"terminology in the actual output conveys accurate agricultural meaning in "
                            f"{language} ({script_lang or language}) according to the verified glossary: "
                            f"{glossary_lines}. Accept verified translations and verified transliterations, "
                            f"and do not penalize standard English technical terms or acronyms when appropriate "
                            f"in {language}. Penalize incorrect translations, misleading terms, or wrong crop/pest "
                            f"names. Do not mark correct merely because a word appears without proper context."
                        ),
                        evaluation_params=[
                            LLMTestCaseParams.INPUT,
                            LLMTestCaseParams.ACTUAL_OUTPUT,
                            LLMTestCaseParams.EXPECTED_OUTPUT,
                        ],
                        threshold=term_threshold,
                        **model_kwargs,
                    ),
                    LLMTestCase(
                        input=query_text,
                        actual_output=answer_body,
                        expected_output=glossary_lines,
                    ),
                ),
                metric_name="GEval:AgriculturalTerminology",
                dimension="agricultural_terminology",
                threshold=term_threshold,
                extra_evidence={
                    "language": language,
                    "evaluated_terms": evaluated_terms,
                    "verified_mappings": verified,
                },
            )

    # 4. Cross-lingual Naturalness (GEval)
    nat_threshold = cfg.threshold_for("cross_lingual_naturalness")
    if not language:
        results["cross_lingual_naturalness"] = _make_metric_result(
            metric_name="GEval:CrossLingualNaturalness",
            dimension="cross_lingual_naturalness",
            status="skipped",
            score=None,
            threshold=nat_threshold,
            passed=None,
            reason="Target language metadata is missing; cannot assess cross-lingual naturalness.",
        )
    else:
        question_en = str(case.get("question_en") or "").strip()
        nat_params = [LLMTestCaseParams.INPUT, LLMTestCaseParams.ACTUAL_OUTPUT]
        if question_en:
            nat_params.append(LLMTestCaseParams.EXPECTED_OUTPUT)
        results["cross_lingual_naturalness"] = _build_and_run_metric(
            lambda: (
                GEval(
                    name="CrossLingualNaturalness",
                    criteria=(
                        f"Evaluate whether the agricultural response in {language} ({script_lang or language}) "
                        f"is grammatically natural, clear, and easily understandable to a farmer. "
                        f"Detect awkward literal machine-translation artifacts. Use any English scenario context "
                        f"only for intent alignment—do not require word-for-word translation from English, and "
                        f"do not penalize acceptable regional agricultural expressions. Script consistency alone "
                        f"does not prove naturalness. If you cannot confidently judge {language}, state 'cannot confidently judge'."
                    ),
                    evaluation_params=nat_params,
                    threshold=nat_threshold,
                    **model_kwargs,
                ),
                LLMTestCase(
                    input=query_text,
                    actual_output=answer_body,
                    **({"expected_output": question_en} if question_en else {}),
                ),
            ),
            metric_name="GEval:CrossLingualNaturalness",
            dimension="cross_lingual_naturalness",
            threshold=nat_threshold,
            extra_evidence={"language": language, "script_language": script_lang},
            needs_review_on_uncertain=True,
        )

    statuses = [m["status"] for m in results.values()]
    if "error" in statuses:
        overall = "error"
    elif "failed" in statuses:
        overall = "failed"
    elif "missing_evidence" in statuses:
        overall = "missing_evidence"
    elif "needs_review" in statuses:
        overall = "needs_review"
    elif all(s == "skipped" for s in statuses):
        overall = "skipped"
    else:
        overall = "passed"

    return {
        "case_id": case.get("case_id"),
        "overall_status": overall,
        "metrics": results,
    }


def run_semantic_provider_smoke_test(
    *,
    confirm: bool = False,
    config: Optional[DeepEvalConfig] = None,
) -> dict[str, Any]:
    """Opt-in live DeepEval provider smoke test using one synthetic case.

    Disabled by default; requires ``confirm=True``, never accesses the 180-case
    dataset, production GDB, or reviewer system, and never exposes API keys.
    """
    cfg = config or DeepEvalConfig()
    if not confirm:
        return {
            "executed": False,
            "reason": "Semantic provider smoke test is opt-in and disabled by default (pass confirm=True).",
            "provider": cfg.provider,
            "model": cfg.model or "provider-default",
            "api_key_env": cfg.credential_env,
        }
    if not is_deepeval_available():
        return {
            "executed": False,
            "reason": "Optional dependency 'deepeval' is not installed.",
            "provider": cfg.provider,
            "model": cfg.model or "provider-default",
            "api_key_env": cfg.credential_env,
        }
    if not has_judge_credentials(cfg):
        return {
            "executed": False,
            "reason": f"Credentials unavailable in environment variable '{cfg.credential_env}'.",
            "provider": cfg.provider,
            "model": cfg.model or "provider-default",
            "api_key_env": cfg.credential_env,
        }

    synthetic_case = {
        "case_id": "smoke-test__en",
        "scenario_id": "smoke-test",
        "domain": "Pest",
        "crop": "Maize",
        "language": "English",
        "script_language": "English",
        "question_en": "How should I monitor maize for fall armyworm?",
        "query_text": "How should I monitor maize for fall armyworm?",
        "expected_gdb": True,
    }
    synthetic_record = {
        "final_answer_text": "Inspect maize whorls weekly for larval feeding damage and follow local KVK IPM guidance.",
        "retrieval_context": [
            "Q: How to monitor maize for fall armyworm?\nA: Inspect maize whorls weekly for larval feeding damage and follow KVK IPM guidance."
        ],
    }
    result = evaluate_case_semantic(
        synthetic_case,
        synthetic_record,
        config=cfg,
        glossary_entries=[
            {
                "canonical_en": "Maize",
                "category": "crop",
                "translations": {},
                "validation_status": "validated",
            }
        ],
    )
    return {
        "executed": True,
        "provider": cfg.provider,
        "model": cfg.model or "provider-default",
        "api_key_env": cfg.credential_env,
        "overall_status": result["overall_status"],
        "metrics": {
            dim: {
                "status": m["status"],
                "score": m["score"],
                "threshold": m["threshold"],
                "reason": m["reason"],
            }
            for dim, m in result["metrics"].items()
        },
    }


def evaluate_case_full(
    case: dict[str, Any],
    execution_record: dict[str, Any],
    *,
    baseline_record: Optional[dict[str, Any]] = None,
    permitted_terms: tuple[str, ...] = (),
    deepeval_config: Optional[DeepEvalConfig] = None,
    deepeval_components: Optional[dict[str, Any]] = None,
    glossary_entries: Optional[list[dict[str, Any]]] = None,
) -> dict[str, Any]:
    """Run Phase 3B deterministic checks and Phase 3C semantic checks separately."""
    deterministic = evaluate_case_deterministic(
        case,
        execution_record,
        baseline_record=baseline_record,
        permitted_terms=permitted_terms,
    )
    semantic = evaluate_case_semantic(
        case,
        execution_record,
        config=deepeval_config,
        components=deepeval_components,
        glossary_entries=glossary_entries,
    )
    return {
        "case_id": case.get("case_id"),
        "scenario_id": case.get("scenario_id"),
        "language": case.get("language"),
        "domain": case.get("domain"),
        "deterministic": deterministic,
        "semantic": semantic,
    }
