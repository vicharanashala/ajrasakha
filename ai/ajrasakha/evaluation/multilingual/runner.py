"""Asynchronous LangGraph execution runner for multilingual evaluation (Phase 3A).

Safety notice:
    Live execution sends queries to the configured AjraSakha LangGraph service
    with ``question_source="WHATSAPP"``. In AjraSakha's ``execute_plan_node``
    (``ai/ajrasakha/agents/plan_executor.py``), every complete agricultural
    query invokes ``upload_question_to_reviewer_system`` against
    ``CREATE_QUESTION_URL``. Therefore:

    * ``mode="replay"`` is ALWAYS the default.
    * Live execution requires explicit opt-in via ``confirm_live=True``
      (or ``--confirm-live`` on the CLI).
    * Point ``CREATE_QUESTION_URL`` / reviewer MCP at a staging or mock
      environment before running large live batches.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable, Literal, Optional
from urllib.parse import urlsplit

import httpx

logger = logging.getLogger(__name__)

DEFAULT_BASE_URL = "http://localhost:2026"
DEFAULT_ASSISTANT_ID = "ajrasakha_agent"
DEFAULT_QUESTION_SOURCE = "WHATSAPP"
DEFAULT_REPORTS_DIR = Path(__file__).resolve().parent / "reports"
PRODUCTION_REVIEWER_HOST = "reviewer-backend-239934307367.asia-south2.run.app"

_WHATSAPP_THREAD_ID_RE = re.compile(r"^\d{12}-\d{4}-\d{2}-\d{2}$")
_RETRYABLE_STATUS_CODES = frozenset({408, 429, 500, 502, 503, 504})
_NON_RETRYABLE_STATUS_CODES = frozenset({400, 401, 403, 404, 405, 409, 410, 413, 415, 422})


def _is_retryable_status_code(status_code: int) -> bool:
    """Return True only for transient HTTP status codes (408, 429, 5xx)."""
    return status_code in _RETRYABLE_STATUS_CODES or status_code >= 500


def _parse_sse_line(line: str) -> tuple[Optional[str], Optional[str]]:
    if line.startswith("event:"):
        return line[6:].strip(), None
    if line.startswith("data:"):
        return None, line[5:].strip()
    return None, None


class LiveExecutionBlockedError(RuntimeError):
    """Raised when live execution is attempted without explicit opt-in."""


@dataclass(slots=True)
class RunnerConfig:
    """Configuration for executing or replaying multilingual test cases."""

    mode: Literal["replay", "live"] = "replay"
    confirm_live: bool = False
    base_url: str = field(default_factory=lambda: resolve_langgraph_base_url())
    assistant_id: str = field(
        default_factory=lambda: os.getenv("ASSISTANT_ID", DEFAULT_ASSISTANT_ID).strip()
        or DEFAULT_ASSISTANT_ID
    )
    api_key: str = field(
        default_factory=lambda: os.getenv("LANGGRAPH_API_KEY", "").strip()
    )
    question_source: str = DEFAULT_QUESTION_SOURCE
    run_id: str = field(
        default_factory=lambda: datetime.now(timezone.utc).strftime("run_%Y%m%dT%H%M%SZ")
    )
    reports_dir: Path = DEFAULT_REPORTS_DIR
    concurrency: int = 3
    timeout_seconds: float = 120.0
    max_retries: int = 2
    backoff_base_seconds: float = 1.0
    resume: bool = True
    retry_failed: bool = True
    skip_untranslated: bool = True
    max_cases: Optional[int] = None
    reviewer_write_mode: Literal["disabled", "mock", "staging"] = "disabled"
    allow_reviewer_writes: bool = False
    reviewer_staging_url: Optional[str] = field(
        default_factory=lambda: os.getenv("AJRASAKHA_EVAL_REVIEWER_STAGING_URL", "").strip() or None
    )


def resolve_langgraph_base_url() -> str:
    """Resolve LangGraph API base URL from environment without inventing hosts."""
    explicit = os.getenv("LANGGRAPH_BASE_URL", "").strip()
    if explicit:
        return explicit.rstrip("/")

    live_api_url = os.getenv("LIVE_API_URL", "").strip()
    if live_api_url:
        parsed = urlsplit(live_api_url)
        if parsed.scheme and parsed.netloc:
            return f"{parsed.scheme}://{parsed.netloc}"

    return DEFAULT_BASE_URL


def generate_whatsapp_thread_id(
    *,
    case_id: str,
    run_id: str,
    used_thread_ids: Optional[set[str]] = None,
    date_str: Optional[str] = None,
) -> str:
    """Generate a unique synthetic WhatsApp-compatible thread ID ``{phone}-{YYYY-MM-DD}``.

    Uses a 12-digit synthetic number starting with ``9100`` (reserved test range,
    never a real farmer phone number) so it satisfies both:
    * ``ai/ajrasakha/agents/config.py:_WHATSAPP_THREAD_ID_RE`` (``^(\\d+)-\\d{4}-\\d{2}-\\d{2}$``)
    * ``backend/src/modules/whatsapp/services/WhatsAppService.ts`` (``^\\d{12}-\\d{4}-\\d{2}-\\d{2}$``)
    """
    date_part = date_str or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    digest = hashlib.sha256(f"{run_id}:{case_id}".encode("utf-8")).hexdigest()
    suffix_num = int(digest[:10], 16) % 100_000_000

    for offset in range(10_000):
        candidate_num = (suffix_num + offset) % 100_000_000
        phone = f"9100{candidate_num:08d}"
        thread_id = f"{phone}-{date_part}"
        if used_thread_ids is None or thread_id not in used_thread_ids:
            if used_thread_ids is not None:
                used_thread_ids.add(thread_id)
            return thread_id

    raise RuntimeError(f"Unable to allocate unique WhatsApp thread_id for {case_id}")


def _langgraph_headers(api_key: str) -> dict[str, str]:
    headers = {"Content-Type": "application/json"}
    if api_key and api_key != "not_required":
        headers["x-api-key"] = api_key
    return headers


def _extract_text_content(content: Any) -> str:
    """Flatten LangGraph/LangChain message content (string or content blocks)."""
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for block in content:
            if isinstance(block, str):
                parts.append(block)
            elif isinstance(block, dict):
                text = block.get("text")
                if isinstance(text, str):
                    parts.append(text)
        return "".join(parts)
    return str(content)


def _msg_type(msg: Any) -> str:
    if isinstance(msg, dict):
        return str(msg.get("type") or msg.get("role") or "").lower()
    return str(getattr(msg, "type", "") or "").lower()


def _msg_has_tool_calls(msg: Any) -> bool:
    if isinstance(msg, dict):
        return bool(msg.get("tool_calls"))
    return bool(getattr(msg, "tool_calls", None))


def _current_turn_messages(messages: list[Any]) -> list[Any]:
    """Slice messages starting from the latest human message."""
    if not messages:
        return []
    last_human_idx = -1
    for i in range(len(messages) - 1, -1, -1):
        if _msg_type(messages[i]) in {"human", "user"}:
            last_human_idx = i
            break
    return messages[last_human_idx:] if last_human_idx >= 0 else list(messages)


def _extract_final_answer_text(turn_messages: list[Any]) -> Optional[str]:
    """Extract the complete final non-tool-call AI reply without truncation."""
    for msg in reversed(turn_messages):
        if _msg_type(msg) in {"ai", "assistant"} and not _msg_has_tool_calls(msg):
            text = _extract_text_content(
                msg.get("content") if isinstance(msg, dict) else getattr(msg, "content", None)
            ).strip()
            if text:
                return text
    return None


def _extract_gdb_tool_messages(
    turn_messages: list[Any],
) -> tuple[list[dict[str, Any]], Optional[dict[str, Any]], Optional[str]]:
    """Extract all ``gdb`` ToolMessages in the turn plus the latest parsed payload/raw text."""
    parsed_list: list[dict[str, Any]] = []
    latest_parsed: Optional[dict[str, Any]] = None
    latest_raw: Optional[str] = None

    for msg in turn_messages:
        if _msg_type(msg) != "tool":
            continue
        name = msg.get("name") if isinstance(msg, dict) else getattr(msg, "name", None)
        if name != "gdb":
            continue
        raw_content = msg.get("content") if isinstance(msg, dict) else getattr(msg, "content", None)
        if isinstance(raw_content, dict):
            parsed_list.append(raw_content)
            latest_parsed = raw_content
            latest_raw = json.dumps(raw_content, ensure_ascii=False)
            continue

        raw_text = _extract_text_content(raw_content).strip()
        if not raw_text:
            continue
        latest_raw = raw_text
        try:
            parsed = json.loads(raw_text)
            if isinstance(parsed, dict):
                parsed_list.append(parsed)
                latest_parsed = parsed
        except json.JSONDecodeError:
            latest_parsed = None

    return parsed_list, latest_parsed, latest_raw


def _extract_observed_tools(turn_messages: list[Any], plan: dict[str, Any]) -> list[str]:
    """Combine plan.tools_used and observed ToolMessage names without duplicates."""
    tools: list[str] = []
    seen: set[str] = set()

    for name in plan.get("tools_used") or []:
        if isinstance(name, str) and name and name not in seen:
            seen.add(name)
            tools.append(name)

    for msg in turn_messages:
        if _msg_type(msg) == "tool":
            name = msg.get("name") if isinstance(msg, dict) else getattr(msg, "name", None)
            if isinstance(name, str) and name and name not in seen:
                seen.add(name)
                tools.append(name)
        elif _msg_type(msg) in {"ai", "assistant"}:
            tool_calls = msg.get("tool_calls") if isinstance(msg, dict) else getattr(msg, "tool_calls", None)
            if isinstance(tool_calls, list):
                for tc in tool_calls:
                    name = tc.get("name") if isinstance(tc, dict) else None
                    if isinstance(name, str) and name and name not in seen:
                        seen.add(name)
                        tools.append(name)
    return tools


def extract_state_fields(state_values: Optional[dict[str, Any]]) -> dict[str, Any]:
    """Extract complete runner fields from a LangGraph thread state ``values`` dict.

    Missing fields remain ``None`` (or empty list for list fields); values are never
    fabricated or truncated.
    """
    if not isinstance(state_values, dict):
        return {
            "final_answer_text": None,
            "messages": [],
            "plan": None,
            "vocal_language": None,
            "script_language": None,
            "rephrased_query": None,
            "detected_domains": [],
            "detected_entities": None,
            "translate_path": None,
            "needs_relevance_disclaimer": None,
            "tools_used": [],
            "gdb_tool_messages": [],
            "gdb_tool_message": None,
            "gdb_tool_raw": None,
            "chosen_question_id": None,
            "selected_question_id": None,
            "is_exact": None,
            "is_similar": None,
            "exact_match": None,
            "similar_pair1": None,
            "golden_retrieval_audit": None,
            "gdb_selection_method": None,
            "gdb_answer_from_class": None,
            "gdb_evidence_status": "missing",
        }

    all_messages = state_values.get("messages")
    if not isinstance(all_messages, list):
        all_messages = []
    turn_messages = _current_turn_messages(all_messages)

    plan = state_values.get("plan")
    plan_dict = plan if isinstance(plan, dict) else {}

    domains = plan_dict.get("domains")
    if not isinstance(domains, list):
        single = plan_dict.get("domain")
        domains = [single] if isinstance(single, str) and single else []

    gdb_messages, gdb_payload, gdb_raw = _extract_gdb_tool_messages(turn_messages)
    audit = state_values.get("golden_retrieval_audit")
    if not isinstance(audit, dict) and isinstance(gdb_payload, dict):
        cand_audit = gdb_payload.get("classification_audit")
        if isinstance(cand_audit, dict):
            audit = cand_audit
    if not isinstance(audit, dict):
        audit = None

    chosen_qid: Optional[str] = None
    selected_qid: Optional[str] = None
    exact_match: Optional[dict[str, Any]] = None
    similar_pair1: Optional[dict[str, Any]] = None
    is_exact: Optional[bool] = None
    is_similar: Optional[bool] = None
    selection_method: Optional[str] = None
    answer_from_class: Optional[str] = None

    if audit and audit.get("selected_question_id"):
        selected_qid = str(audit["selected_question_id"]).strip() or None

    if isinstance(gdb_payload, dict):
        if "is_exact" in gdb_payload:
            is_exact = bool(gdb_payload.get("is_exact"))
        if "is_similar" in gdb_payload:
            is_similar = bool(gdb_payload.get("is_similar"))
        raw_exact = gdb_payload.get("exact_match")
        if isinstance(raw_exact, dict) and raw_exact:
            exact_match = raw_exact
        raw_sim1 = gdb_payload.get("similar_pair1")
        if isinstance(raw_sim1, dict) and raw_sim1:
            similar_pair1 = raw_sim1
        elif isinstance(gdb_payload.get("selected_match"), dict) and gdb_payload["selected_match"]:
            similar_pair1 = gdb_payload["selected_match"]
        chosen_qid = (
            gdb_payload.get("chosen_question_id")
            or (exact_match.get("question_id") if exact_match else None)
            or (similar_pair1.get("question_id") if similar_pair1 else None)
            or selected_qid
        )
        if chosen_qid is not None:
            chosen_qid = str(chosen_qid).strip() or None
        selection_method = gdb_payload.get("selection_method") or (
            audit.get("selection_method") if audit else None
        )
        answer_from_class = gdb_payload.get("answer_from_class") or (
            audit.get("answer_from_class") if audit else None
        )
    elif selected_qid:
        chosen_qid = selected_qid
        selection_method = audit.get("selection_method") if audit else None
        answer_from_class = audit.get("answer_from_class") if audit else None

    if chosen_qid or selected_qid:
        gdb_evidence_status = "present"
    elif gdb_raw is not None and gdb_payload is None:
        gdb_evidence_status = "malformed"
    elif isinstance(gdb_payload, dict) or isinstance(audit, dict):
        gdb_evidence_status = "no_match"
    else:
        gdb_evidence_status = "missing"

    return {
        "final_answer_text": _extract_final_answer_text(turn_messages),
        "messages": turn_messages,
        "plan": plan if isinstance(plan, dict) else None,
        "vocal_language": plan_dict.get("vocal_language"),
        "script_language": plan_dict.get("script_language"),
        "rephrased_query": plan_dict.get("rephrased_query"),
        "detected_domains": domains,
        "detected_entities": plan_dict.get("entities") if isinstance(plan_dict.get("entities"), dict) else None,
        "translate_path": plan_dict.get("translate_path"),
        "needs_relevance_disclaimer": plan_dict.get("needs_relevance_disclaimer"),
        "tools_used": _extract_observed_tools(turn_messages, plan_dict),
        "gdb_tool_messages": gdb_messages,
        "gdb_tool_message": gdb_payload,
        "gdb_tool_raw": gdb_raw,
        "chosen_question_id": chosen_qid,
        "selected_question_id": selected_qid,
        "is_exact": is_exact,
        "is_similar": is_similar,
        "exact_match": exact_match,
        "similar_pair1": similar_pair1,
        "golden_retrieval_audit": audit,
        "gdb_selection_method": selection_method,
        "gdb_answer_from_class": answer_from_class,
        "gdb_evidence_status": gdb_evidence_status,
    }


def _build_run_payload(
    case: dict[str, Any],
    *,
    assistant_id: str,
    thread_id: str,
    question_source: str,
    reviewer_write_mode: str = "disabled",
    reviewer_staging_url: Optional[str] = None,
) -> dict[str, Any]:
    run_input: dict[str, Any] = {
        "messages": [
            {
                "role": "user",
                "content": case["query_text"],
            }
        ],
    }
    if case.get("location") is not None:
        run_input["location"] = case["location"]

    configurable: dict[str, Any] = {
        "thread_id": thread_id,
        "question_source": question_source,
        "reviewer_write_mode": reviewer_write_mode,
    }
    if reviewer_write_mode in {"disabled", "mock"}:
        configurable["disable_reviewer_upload"] = True
    elif reviewer_write_mode == "staging" and reviewer_staging_url:
        configurable["reviewer_staging_url"] = reviewer_staging_url

    return {
        "assistant_id": assistant_id,
        "input": run_input,
        "config": {
            "configurable": configurable,
        },
        "stream_mode": "values",
    }


def _parse_sse_stream_lines(lines: Iterable[str]) -> tuple[Optional[dict[str, Any]], Optional[str]]:
    """Parse SSE stream lines for last ``values`` state and any ``error`` event."""
    current_event: Optional[str] = None
    last_values: Optional[dict[str, Any]] = None
    stream_error: Optional[str] = None

    for raw_line in lines:
        line = raw_line.strip()
        if not line:
            continue
        event_name, data = _parse_sse_line(line)

        if event_name:
            current_event = event_name
            continue
        if data is None:
            continue

        if current_event == "error":
            stream_error = data
        elif current_event == "values":
            try:
                parsed = json.loads(data)
                if isinstance(parsed, dict):
                    last_values = parsed
            except json.JSONDecodeError:
                pass
        elif current_event == "end" and '"status":"error"' in data and not stream_error:
            stream_error = data

    return last_values, stream_error


async def _ensure_thread(
    client: httpx.AsyncClient,
    *,
    base_url: str,
    thread_id: str,
    headers: dict[str, str],
) -> None:
    resp = await client.post(
        f"{base_url}/threads",
        json={"thread_id": thread_id},
        headers=headers,
    )
    if resp.status_code in (200, 201, 409, 422):
        return
    resp.raise_for_status()


async def _fetch_thread_state(
    client: httpx.AsyncClient,
    *,
    base_url: str,
    thread_id: str,
    headers: dict[str, str],
) -> Optional[dict[str, Any]]:
    resp = await client.get(
        f"{base_url}/threads/{thread_id}/state",
        headers=headers,
    )
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    payload = resp.json()
    if isinstance(payload, dict) and isinstance(payload.get("values"), dict):
        return payload["values"]
    return None


def _classify_http_error(status_code: Optional[int]) -> str:
    if status_code in {401, 403}:
        return "authentication_error"
    if status_code == 408:
        return "timeout"
    return "execution_error"


def _base_record(
    case: dict[str, Any],
    *,
    run_id: str,
    thread_id: Optional[str],
    question_source: str,
) -> dict[str, Any]:
    return {
        "run_id": run_id,
        "case_id": case.get("case_id"),
        "scenario_id": case.get("scenario_id"),
        "language": case.get("language"),
        "domain": case.get("domain"),
        "query_text": case.get("query_text"),
        "thread_id": thread_id,
        "question_source": question_source,
        "execution_mode": "live",
        "executed_at": datetime.now(timezone.utc).isoformat(),
        "http_status": None,
        "latency_seconds": None,
        "attempts": 0,
        "retry_count": 0,
        "retry_succeeded": False,
        "resumed": False,
        "status": "error",
        "error": None,
        "initial_error": None,
        "error_category": None,
        "exception_type": None,
    }


def _is_record_completed(rec: dict[str, Any]) -> bool:
    """Return True only when an execution record represents a complete success."""
    if rec.get("status") != "success":
        return False
    if rec.get("error"):
        return False
    answer = rec.get("final_answer_text")
    return isinstance(answer, str) and bool(answer.strip())


async def execute_single_case(
    client: httpx.AsyncClient,
    case: dict[str, Any],
    config: RunnerConfig,
    *,
    thread_id: str,
    sleep_fn: Callable[[float], Any] = asyncio.sleep,
) -> dict[str, Any]:
    """Execute one localized case against LangGraph API with transient retries."""
    if not case.get("query_text") or not str(case["query_text"]).strip():
        rec = _base_record(
            case,
            run_id=config.run_id,
            thread_id=None,
            question_source=config.question_source,
        )
        rec.update(extract_state_fields(None))
        rec["status"] = "skipped_untranslated"
        rec["error"] = "query_text is missing or untranslated"
        return rec

    headers = _langgraph_headers(config.api_key)
    base_url = config.base_url.rstrip("/")
    payload = _build_run_payload(
        case,
        assistant_id=config.assistant_id,
        thread_id=thread_id,
        question_source=config.question_source,
        reviewer_write_mode=config.reviewer_write_mode,
        reviewer_staging_url=config.reviewer_staging_url,
    )

    last_error: Optional[str] = None
    initial_error: Optional[str] = None
    last_error_category: Optional[str] = None
    last_exception_type: Optional[str] = None
    last_status: Optional[int] = None
    attempts_made = 0
    start = time.monotonic()

    for attempt in range(config.max_retries + 1):
        attempts_made = attempt + 1
        try:
            await _ensure_thread(
                client,
                base_url=base_url,
                thread_id=thread_id,
                headers=headers,
            )

            stream_values: Optional[dict[str, Any]] = None
            stream_error: Optional[str] = None
            async with client.stream(
                "POST",
                f"{base_url}/threads/{thread_id}/runs/stream",
                json=payload,
                headers=headers,
            ) as response:
                last_status = response.status_code
                if response.status_code >= 400:
                    body_bytes = await response.aread()
                    err_text = body_bytes.decode("utf-8", errors="replace")[:1000]
                    last_error = f"HTTP {response.status_code}: {err_text}"
                    if initial_error is None:
                        initial_error = last_error
                    last_error_category = _classify_http_error(response.status_code)
                    last_exception_type = "HTTPStatusError"
                    if (
                        _is_retryable_status_code(response.status_code)
                        and attempt < config.max_retries
                    ):
                        await sleep_fn(config.backoff_base_seconds * (2**attempt))
                        continue
                    break

                lines: list[str] = []
                async for line in response.aiter_lines():
                    lines.append(line)
                stream_values, stream_error = _parse_sse_stream_lines(lines)

            if stream_error:
                last_error = f"LangGraph stream error: {stream_error[:1000]}"
                if initial_error is None:
                    initial_error = last_error
                last_error_category = "execution_error"
                break

            state_values = await _fetch_thread_state(
                client,
                base_url=base_url,
                thread_id=thread_id,
                headers=headers,
            )
            effective_values = state_values if state_values is not None else stream_values
            extracted = extract_state_fields(effective_values)

            rec = _base_record(
                case,
                run_id=config.run_id,
                thread_id=thread_id,
                question_source=config.question_source,
            )
            rec.update(extracted)
            rec["http_status"] = last_status
            rec["latency_seconds"] = round(time.monotonic() - start, 3)
            rec["attempts"] = attempts_made
            rec["retry_count"] = attempts_made - 1
            rec["initial_error"] = initial_error
            rec["status"] = "success" if rec["final_answer_text"] else "error"
            rec["retry_succeeded"] = bool(rec["status"] == "success" and attempts_made > 1)
            if not rec["final_answer_text"]:
                rec["error"] = "LangGraph completed without a final AI answer message"
                rec["error_category"] = "response_extraction_error"
            return rec

        except httpx.HTTPStatusError as exc:
            last_status = exc.response.status_code
            last_error = f"HTTP {last_status}: {exc.response.text[:1000]}"
            if initial_error is None:
                initial_error = last_error
            last_error_category = _classify_http_error(last_status)
            last_exception_type = type(exc).__name__
            if not _is_retryable_status_code(last_status) or attempt >= config.max_retries:
                break
            await sleep_fn(config.backoff_base_seconds * (2**attempt))
        except httpx.TimeoutException as exc:
            last_error = f"{type(exc).__name__}: {exc}"
            if initial_error is None:
                initial_error = last_error
            last_error_category = "timeout"
            last_exception_type = type(exc).__name__
            if attempt >= config.max_retries:
                break
            await sleep_fn(config.backoff_base_seconds * (2**attempt))
        except (httpx.ConnectError, httpx.RemoteProtocolError, httpx.NetworkError) as exc:
            last_error = f"{type(exc).__name__}: {exc}"
            if initial_error is None:
                initial_error = last_error
            last_error_category = "network_error"
            last_exception_type = type(exc).__name__
            if attempt >= config.max_retries:
                break
            await sleep_fn(config.backoff_base_seconds * (2**attempt))
        except Exception as exc:
            last_error = f"{type(exc).__name__}: {exc}"
            if initial_error is None:
                initial_error = last_error
            last_error_category = "execution_error"
            last_exception_type = type(exc).__name__
            break

    rec = _base_record(
        case,
        run_id=config.run_id,
        thread_id=thread_id,
        question_source=config.question_source,
    )
    rec.update(extract_state_fields(None))
    rec["http_status"] = last_status
    rec["latency_seconds"] = round(time.monotonic() - start, 3)
    rec["attempts"] = attempts_made
    rec["retry_count"] = max(0, attempts_made - 1)
    rec["status"] = "error"
    rec["error"] = last_error or "Unknown execution failure"
    rec["initial_error"] = initial_error or rec["error"]
    rec["error_category"] = last_error_category or "execution_error"
    rec["exception_type"] = last_exception_type
    return rec


def get_raw_responses_path(config: RunnerConfig) -> Path:
    """Return ``reports/{run_id}/raw_responses.jsonl`` path for this run."""
    return Path(config.reports_dir) / config.run_id / "raw_responses.jsonl"


def load_jsonl_records(
    jsonl_path: Path,
    *,
    deduplicate: bool = True,
    run_id: Optional[str] = None,
) -> tuple[list[dict[str, Any]], int]:
    """Read JSONL records safely, skipping blank or malformed/truncated lines.

    When ``run_id`` is provided, records explicitly tagged with a different
    ``run_id`` are ignored (legacy records without ``run_id`` still match).
    When ``deduplicate=True``, returns at most one record per ``(run_id, case_id)``
    (preferring the latest record, while never letting an error/incomplete record
    overwrite an earlier completed record).
    Returns ``(records, malformed_line_count)``.
    """
    if not jsonl_path.exists():
        return [], 0

    raw_records: list[dict[str, Any]] = []
    malformed = 0
    with jsonl_path.open("r", encoding="utf-8") as handle:
        for line_no, raw_line in enumerate(handle, start=1):
            stripped = raw_line.strip()
            if not stripped:
                continue
            try:
                obj = json.loads(stripped)
            except json.JSONDecodeError as exc:
                malformed += 1
                logger.warning("Skipping malformed JSONL line %d in %s: %s", line_no, jsonl_path, exc)
                continue
            if not isinstance(obj, dict) or not obj.get("case_id"):
                malformed += 1
                logger.warning("Skipping invalid JSONL record at line %d in %s", line_no, jsonl_path)
                continue
            rec_run_id = obj.get("run_id")
            if run_id is not None and rec_run_id is not None and str(rec_run_id) != run_id:
                continue
            raw_records.append(obj)

    if not deduplicate:
        return raw_records, malformed

    by_key: dict[tuple[str, str], dict[str, Any]] = {}
    order: list[tuple[str, str]] = []
    for rec in raw_records:
        key = (str(rec.get("run_id") or run_id or ""), str(rec["case_id"]))
        existing = by_key.get(key)
        if existing is None:
            by_key[key] = rec
            order.append(key)
        elif _is_record_completed(existing) and not _is_record_completed(rec):
            continue
        else:
            by_key[key] = rec

    return [by_key[k] for k in order], malformed


def _append_jsonl_record(jsonl_path: Path, record: dict[str, Any]) -> None:
    jsonl_path.parent.mkdir(parents=True, exist_ok=True)
    line = json.dumps(record, ensure_ascii=False, default=str)
    with jsonl_path.open("a", encoding="utf-8") as handle:
        handle.write(line + "\n")
        handle.flush()


def _compact_jsonl_records(jsonl_path: Path, *, run_id: Optional[str] = None) -> None:
    """Rewrite JSONL atomically without duplicate ``(run_id, case_id)`` records.

    Preserves malformed lines verbatim so corrupted lines neither corrupt valid
    records nor hide parse-error diagnostics.
    """
    if not jsonl_path.exists():
        return

    entries: list[tuple[str, Any]] = []
    by_key: dict[tuple[str, str], int] = {}

    with jsonl_path.open("r", encoding="utf-8") as handle:
        for raw_line in handle:
            stripped = raw_line.strip()
            if not stripped:
                continue
            try:
                obj = json.loads(stripped)
            except json.JSONDecodeError:
                entries.append(("raw", stripped))
                continue
            if not isinstance(obj, dict) or not obj.get("case_id"):
                entries.append(("raw", stripped))
                continue

            key = (str(obj.get("run_id") or run_id or ""), str(obj["case_id"]))
            existing_idx = by_key.get(key)
            if existing_idx is None:
                by_key[key] = len(entries)
                entries.append(("rec", obj))
            else:
                existing_obj = entries[existing_idx][1]
                if _is_record_completed(existing_obj) and not _is_record_completed(obj):
                    continue
                entries[existing_idx] = ("rec", obj)

    tmp_path = jsonl_path.with_suffix(".jsonl.tmp")
    with tmp_path.open("w", encoding="utf-8") as handle:
        for kind, val in entries:
            if kind == "raw":
                handle.write(val + "\n")
            else:
                handle.write(json.dumps(val, ensure_ascii=False, default=str) + "\n")
        handle.flush()
    os.replace(tmp_path, jsonl_path)


def validate_reviewer_safety(config: RunnerConfig) -> str:
    """Validate and log reviewer-system write policy; fail closed on unsafe config."""
    if config.mode == "replay":
        logger.info("Reviewer writes: disabled (replay mode; zero network or reviewer writes).")
        return "disabled"

    mode = str(config.reviewer_write_mode or "").strip().lower()
    if mode == "disabled":
        logger.info(
            "Reviewer writes: disabled (evaluation default; upload_question_to_reviewer_system suppressed)."
        )
        return "disabled"

    if mode == "mock":
        logger.info("Reviewer writes: mocked (external reviewer writes suppressed).")
        return "mock"

    if mode == "staging":
        if not config.allow_reviewer_writes:
            raise LiveExecutionBlockedError(
                "Staging reviewer writes require explicit opt-in (allow_reviewer_writes=True)."
            )
        staging_url = (config.reviewer_staging_url or "").strip()
        if not staging_url:
            raise LiveExecutionBlockedError(
                "Staging reviewer writes require a configured staging endpoint "
                "(reviewer_staging_url or AJRASAKHA_EVAL_REVIEWER_STAGING_URL); "
                "refusing to fall back to production."
            )
        parsed = urlsplit(staging_url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise LiveExecutionBlockedError(
                f"Invalid reviewer_staging_url {staging_url!r}; refusing to fall back to production."
            )
        if PRODUCTION_REVIEWER_HOST in parsed.netloc.lower():
            raise LiveExecutionBlockedError(
                "Refusing to point evaluation reviewer writes at production host "
                f"{PRODUCTION_REVIEWER_HOST!r}."
            )
        logger.info(
            "Reviewer writes: explicitly enabled for staging endpoint %s://%s%s.",
            parsed.scheme,
            parsed.netloc,
            parsed.path,
        )
        return "staging"

    raise LiveExecutionBlockedError(
        f"Unsupported reviewer_write_mode {config.reviewer_write_mode!r}; failing closed."
    )


def assert_live_execution_allowed(config: RunnerConfig) -> None:
    """Enforce explicit opt-in and reviewer-safety policy before live requests."""
    if config.mode != "live":
        return
    if os.getenv("AJRASAKHA_BLOCK_LIVE_EVAL", "").strip().lower() in {"1", "true", "yes"}:
        raise LiveExecutionBlockedError(
            "Live execution is blocked by AJRASAKHA_BLOCK_LIVE_EVAL environment variable."
        )
    if not config.confirm_live:
        raise LiveExecutionBlockedError(
            "Live execution requires explicit opt-in (confirm_live=True / --confirm-live). "
            "Every complete query may otherwise call upload_question_to_reviewer_system in plan_executor.py."
        )
    validate_reviewer_safety(config)


def replay_cases(
    cases: Iterable[dict[str, Any]],
    config: RunnerConfig,
) -> list[dict[str, Any]]:
    """Load previously captured raw responses without making any API calls."""
    validate_reviewer_safety(RunnerConfig(mode="replay", run_id=config.run_id, reports_dir=config.reports_dir))
    jsonl_path = get_raw_responses_path(config)
    records, _ = load_jsonl_records(jsonl_path, deduplicate=True, run_id=config.run_id)
    case_ids = [c.get("case_id") for c in cases if c.get("case_id")]
    if not case_ids:
        return records
    allowed = set(case_ids)
    by_id = {str(r["case_id"]): r for r in records if r.get("case_id") in allowed}
    return [by_id[cid] for cid in case_ids if cid in by_id]


async def run_cases_async(
    cases: Iterable[dict[str, Any]],
    config: RunnerConfig,
    *,
    transport: Optional[httpx.AsyncBaseTransport] = None,
    sleep_fn: Callable[[float], Any] = asyncio.sleep,
) -> list[dict[str, Any]]:
    """Execute or replay multilingual test cases according to ``config.mode``."""
    case_list = list(cases)
    if config.max_cases is not None:
        case_list = case_list[: max(0, config.max_cases)]

    if config.mode == "replay":
        return replay_cases(case_list, config)

    assert_live_execution_allowed(config)

    jsonl_path = get_raw_responses_path(config)
    existing_records, _ = (
        load_jsonl_records(jsonl_path, deduplicate=True, run_id=config.run_id)
        if config.resume
        else ([], 0)
    )
    existing_by_id = {str(r["case_id"]): r for r in existing_records}

    used_thread_ids: set[str] = {
        str(r["thread_id"])
        for r in existing_records
        if isinstance(r.get("thread_id"), str) and _WHATSAPP_THREAD_ID_RE.match(r["thread_id"])
    }

    pending_cases: list[tuple[dict[str, Any], str]] = []
    for case in case_list:
        cid = str(case.get("case_id") or "")
        if not cid:
            continue

        prev = existing_by_id.get(cid)
        if config.resume and prev is not None:
            if _is_record_completed(prev):
                continue
            if prev.get("status") == "error" and not config.retry_failed:
                continue
            if (
                prev.get("status") == "skipped_untranslated"
                and config.skip_untranslated
                and (not case.get("query_text") or not str(case["query_text"]).strip())
            ):
                continue

        if config.skip_untranslated and (not case.get("query_text") or not str(case["query_text"]).strip()):
            rec = _base_record(
                case,
                run_id=config.run_id,
                thread_id=None,
                question_source=config.question_source,
            )
            rec.update(extract_state_fields(None))
            rec["status"] = "skipped_untranslated"
            rec["error"] = "query_text is missing or untranslated"
            _append_jsonl_record(jsonl_path, rec)
            existing_by_id[cid] = rec
            continue

        prev_tid = prev.get("thread_id") if isinstance(prev, dict) else None
        if isinstance(prev_tid, str) and _WHATSAPP_THREAD_ID_RE.match(prev_tid):
            thread_id = prev_tid
        else:
            thread_id = generate_whatsapp_thread_id(
                case_id=cid,
                run_id=config.run_id,
                used_thread_ids=used_thread_ids,
            )
        pending_cases.append((case, thread_id, prev is not None))

    if pending_cases:
        semaphore = asyncio.Semaphore(max(1, config.concurrency))
        write_lock = asyncio.Lock()
        timeout = httpx.Timeout(config.timeout_seconds, connect=10.0)
        client_kwargs: dict[str, Any] = {"timeout": timeout}
        if transport is not None:
            client_kwargs["transport"] = transport

        async with httpx.AsyncClient(**client_kwargs) as client:
            async def _worker(case_item: dict[str, Any], tid: str, was_resumed: bool) -> None:
                async with semaphore:
                    try:
                        rec = await execute_single_case(
                            client,
                            case_item,
                            config,
                            thread_id=tid,
                            sleep_fn=sleep_fn,
                        )
                    except Exception as exc:
                        rec = _base_record(
                            case_item,
                            run_id=config.run_id,
                            thread_id=tid,
                            question_source=config.question_source,
                        )
                        rec.update(extract_state_fields(None))
                        rec["status"] = "error"
                        rec["error"] = f"Unhandled case execution error ({type(exc).__name__}): {exc}"
                        rec["error_category"] = "execution_error"
                        rec["exception_type"] = type(exc).__name__
                    rec["resumed"] = was_resumed
                    async with write_lock:
                        _append_jsonl_record(jsonl_path, rec)

            await asyncio.gather(
                *(_worker(item, tid, was_resumed) for item, tid, was_resumed in pending_cases),
                return_exceptions=False,
            )

        _compact_jsonl_records(jsonl_path, run_id=config.run_id)

    final_records, _ = load_jsonl_records(jsonl_path, deduplicate=True, run_id=config.run_id)
    requested_ids = [str(c["case_id"]) for c in case_list if c.get("case_id")]
    by_id = {str(r["case_id"]): r for r in final_records}
    return [by_id[cid] for cid in requested_ids if cid in by_id]


def run_cases(
    cases: Iterable[dict[str, Any]],
    config: RunnerConfig,
    *,
    transport: Optional[httpx.AsyncBaseTransport] = None,
) -> list[dict[str, Any]]:
    """Synchronous wrapper around ``run_cases_async``."""
    return asyncio.run(run_cases_async(cases, config, transport=transport))
