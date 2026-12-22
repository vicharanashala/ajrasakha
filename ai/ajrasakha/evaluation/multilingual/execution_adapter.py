"""Task 5B: Execution Adapter — unified Replay/Offline and Live LangGraph adapters."""

from __future__ import annotations

import asyncio
import time
from datetime import datetime, timezone
from typing import Any, Literal, Mapping, Optional, Protocol
from urllib.parse import urlsplit

import httpx
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictFloat, StrictStr

from ajrasakha.evaluation.multilingual.expected_results_schema import ExpectedComponent
from ajrasakha.evaluation.multilingual.input_loader import NormalizedTestCase
from ajrasakha.evaluation.multilingual.reporting import scrub_secrets
from ajrasakha.evaluation.multilingual.runner import (
    LiveExecutionBlockedError,
    RunnerConfig,
    assert_live_execution_allowed,
    execute_single_case,
    generate_whatsapp_thread_id,
)
from ajrasakha.evaluation.multilingual.schemas import TARGET_LANGUAGES, make_case_id

ExecutionMode = Literal["replay", "live"]
ExecutionStatus = Literal["success", "failed", "missing_mock", "blocked", "skipped"]
GDBRetrievalStatus = Literal[
    "verified",
    "pending_verification",
    "unavailable",
    "not_applicable",
    "failed",
]


class ExecutionAdapterRequest(BaseModel):
    """Common input contract accepted by both Replay and Live adapters."""

    model_config = ConfigDict(extra="forbid")

    case_id: Optional[StrictStr] = None
    scenario_id: StrictStr
    domain: StrictStr
    language: StrictStr
    translated_query: Optional[StrictStr] = None
    expected_component: ExpectedComponent | StrictStr
    execution_mode: ExecutionMode = "replay"
    location: Optional[dict[str, Any]] = None

    @classmethod
    def from_normalized_case(
        cls,
        case: NormalizedTestCase,
        *,
        execution_mode: ExecutionMode = "replay",
    ) -> "ExecutionAdapterRequest":
        return cls(
            case_id=case.case_id,
            scenario_id=case.scenario_id,
            domain=case.domain,
            language=case.language,
            translated_query=case.translated_query,
            expected_component=case.expected_component,
            execution_mode=execution_mode,
            location=case.location,
        )


class NormalizedExecutionResult(BaseModel):
    """Unified execution result returned by both Replay and Live adapters."""

    model_config = ConfigDict(extra="forbid")

    case_id: StrictStr
    scenario_id: StrictStr
    domain: StrictStr
    language: StrictStr
    query: Optional[StrictStr] = None
    response_text: Optional[StrictStr] = None
    execution_mode: ExecutionMode
    execution_status: ExecutionStatus
    component_used: Optional[StrictStr] = None
    gdb_retrieval_status: GDBRetrievalStatus
    gdb_ids: list[StrictStr] = Field(default_factory=list)
    error_category: Optional[StrictStr] = None
    error_message: Optional[StrictStr] = None
    execution_duration: StrictFloat
    timestamp: StrictStr
    is_mock_data: StrictBool
    response_language: Optional[StrictStr] = None
    script_language: Optional[StrictStr] = None
    raw_response: Optional[dict[str, Any]] = None
    retrieval_metadata: Optional[dict[str, Any]] = None


class ExecutionAdapter(Protocol):
    """Common protocol for Phase 5 execution adapters."""

    mode: ExecutionMode

    async def execute(self, request: ExecutionAdapterRequest | NormalizedTestCase) -> NormalizedExecutionResult:
        ...

    async def execute_batch(
        self,
        requests: list[ExecutionAdapterRequest | NormalizedTestCase],
    ) -> list[NormalizedExecutionResult]:
        ...


def _coerce_request(
    item: ExecutionAdapterRequest | NormalizedTestCase,
    *,
    mode: ExecutionMode,
) -> ExecutionAdapterRequest:
    if isinstance(item, NormalizedTestCase):
        return ExecutionAdapterRequest.from_normalized_case(item, execution_mode=mode)
    return item


def _resolve_case_id(req: ExecutionAdapterRequest) -> str:
    if req.case_id:
        return req.case_id
    if req.language in TARGET_LANGUAGES:
        return make_case_id(req.scenario_id, req.language)
    return f"{req.scenario_id}__{req.language.lower()}"


def _is_gdb_expected(expected_component: ExpectedComponent | str) -> bool:
    val = expected_component.value if isinstance(expected_component, ExpectedComponent) else str(expected_component)
    return val in {ExpectedComponent.golden_dataset.value, "GDB"}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _extract_gdb_ids_from_record(rec: Mapping[str, Any]) -> list[str]:
    ids: list[str] = []
    for key in ("chosen_question_id", "selected_question_id"):
        val = rec.get(key)
        if isinstance(val, str) and val.strip() and val.strip() not in ids:
            ids.append(val.strip())
    raw_ids = rec.get("gdb_ids")
    if isinstance(raw_ids, list):
        for val in raw_ids:
            if isinstance(val, str) and val.strip() and val.strip() not in ids:
                ids.append(val.strip())
    return ids


class ReplayExecutionAdapter:
    """Offline/Replay adapter using predefined mock responses without network calls."""

    mode: ExecutionMode = "replay"

    def __init__(self, mock_responses: Optional[Mapping[Any, Any]] = None) -> None:
        self._mocks: dict[Any, Any] = dict(mock_responses or {})

    def _lookup_mock(self, req: ExecutionAdapterRequest, case_id: str) -> Any:
        for key in (case_id, (req.scenario_id, req.language), f"{req.scenario_id}__{req.language}"):
            if key in self._mocks:
                return self._mocks[key]
        return None

    async def execute(
        self,
        request: ExecutionAdapterRequest | NormalizedTestCase,
    ) -> NormalizedExecutionResult:
        start = time.monotonic()
        req = _coerce_request(request, mode="replay")
        case_id = _resolve_case_id(req)
        gdb_expected = _is_gdb_expected(req.expected_component)

        if req.language not in TARGET_LANGUAGES:
            return NormalizedExecutionResult(
                case_id=case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=req.translated_query,
                response_text=None,
                execution_mode="replay",
                execution_status="failed",
                component_used=None,
                gdb_retrieval_status="not_applicable" if not gdb_expected else "unavailable",
                gdb_ids=[],
                error_category="unsupported_language",
                error_message=f"Unsupported language {req.language!r}.",
                execution_duration=round(time.monotonic() - start, 4),
                timestamp=_now_iso(),
                is_mock_data=True,
            )

        if not req.translated_query or not req.translated_query.strip():
            return NormalizedExecutionResult(
                case_id=case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=None,
                response_text=None,
                execution_mode="replay",
                execution_status="skipped",
                component_used=None,
                gdb_retrieval_status="not_applicable" if not gdb_expected else "unavailable",
                gdb_ids=[],
                error_category="missing_query",
                error_message="translated_query is missing or empty.",
                execution_duration=round(time.monotonic() - start, 4),
                timestamp=_now_iso(),
                is_mock_data=True,
            )

        mock = self._lookup_mock(req, case_id)
        if mock is None:
            return NormalizedExecutionResult(
                case_id=case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=req.translated_query,
                response_text=None,
                execution_mode="replay",
                execution_status="missing_mock",
                component_used=None,
                gdb_retrieval_status="not_applicable" if not gdb_expected else "unavailable",
                gdb_ids=[],
                error_category="missing_mock_response",
                error_message=f"No mock response configured for {case_id!r}.",
                execution_duration=round(time.monotonic() - start, 4),
                timestamp=_now_iso(),
                is_mock_data=True,
            )

        if not isinstance(mock, Mapping):
            return NormalizedExecutionResult(
                case_id=case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=req.translated_query,
                response_text=None,
                execution_mode="replay",
                execution_status="failed",
                component_used=None,
                gdb_retrieval_status="not_applicable" if not gdb_expected else "unavailable",
                gdb_ids=[],
                error_category="invalid_response_structure",
                error_message=f"Mock response for {case_id!r} must be a mapping, got {type(mock).__name__}.",
                execution_duration=round(time.monotonic() - start, 4),
                timestamp=_now_iso(),
                is_mock_data=True,
            )

        raw_status = str(mock.get("status") or mock.get("execution_status") or "success").strip().lower()
        response_text_raw = mock.get("response_text") if "response_text" in mock else mock.get("final_answer_text")
        response_text = str(response_text_raw).strip() if isinstance(response_text_raw, str) else ""
        component_used = mock.get("component_used")
        if component_used is None and isinstance(mock.get("tools_used"), list) and mock["tools_used"]:
            component_used = str(mock["tools_used"][0])

        gdb_ids = _extract_gdb_ids_from_record(mock)

        if raw_status in {"error", "failed"}:
            err_msg = scrub_secrets(mock.get("error_message") or mock.get("error") or "Mock execution failed")
            gdb_failed = bool(mock.get("gdb_failed"))
            return NormalizedExecutionResult(
                case_id=case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=req.translated_query,
                response_text=response_text or None,
                execution_mode="replay",
                execution_status="failed",
                component_used=str(component_used) if component_used else None,
                gdb_retrieval_status=(
                    "not_applicable"
                    if not gdb_expected
                    else ("failed" if gdb_failed else "unavailable")
                ),
                gdb_ids=gdb_ids,
                error_category=str(mock.get("error_category") or "execution_error"),
                error_message=err_msg,
                execution_duration=round(time.monotonic() - start, 4),
                timestamp=_now_iso(),
                is_mock_data=True,
                response_language=mock.get("response_language") if isinstance(mock.get("response_language"), str) else None,
                script_language=mock.get("script_language") if isinstance(mock.get("script_language"), str) else None,
                raw_response=mock.get("raw_response") if isinstance(mock.get("raw_response"), dict) else None,
                retrieval_metadata=mock.get("retrieval_metadata") if isinstance(mock.get("retrieval_metadata"), dict) else None,
            )

        if not response_text:
            return NormalizedExecutionResult(
                case_id=case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=req.translated_query,
                response_text=None,
                execution_mode="replay",
                execution_status="failed",
                component_used=str(component_used) if component_used else None,
                gdb_retrieval_status="not_applicable" if not gdb_expected else "unavailable",
                gdb_ids=gdb_ids,
                error_category="empty_response",
                error_message="Mock response contained an empty response_text.",
                execution_duration=round(time.monotonic() - start, 4),
                timestamp=_now_iso(),
                is_mock_data=True,
            )

        # Critical rule: replay mocks must NEVER mark GDB retrieval as verified.
        if not gdb_expected and not gdb_ids:
            gdb_status: GDBRetrievalStatus = "not_applicable"
        elif gdb_ids:
            gdb_status = "pending_verification"
        else:
            gdb_status = "unavailable"

        return NormalizedExecutionResult(
            case_id=case_id,
            scenario_id=req.scenario_id,
            domain=req.domain,
            language=req.language,
            query=req.translated_query,
            response_text=response_text,
            execution_mode="replay",
            execution_status="success",
            component_used=str(component_used) if component_used else None,
            gdb_retrieval_status=gdb_status,
            gdb_ids=gdb_ids,
            error_category=None,
            error_message=None,
            execution_duration=round(time.monotonic() - start, 4),
            timestamp=_now_iso(),
            is_mock_data=True,
            response_language=mock.get("response_language") if isinstance(mock.get("response_language"), str) else None,
            script_language=mock.get("script_language") if isinstance(mock.get("script_language"), str) else None,
            raw_response=mock.get("raw_response") if isinstance(mock.get("raw_response"), dict) else None,
            retrieval_metadata=mock.get("retrieval_metadata") if isinstance(mock.get("retrieval_metadata"), dict) else None,
        )

    async def execute_batch(
        self,
        requests: list[ExecutionAdapterRequest | NormalizedTestCase],
    ) -> list[NormalizedExecutionResult]:
        return [await self.execute(item) for item in requests]


class LiveExecutionAdapter:
    """Live adapter connecting to AjraSakha's LangGraph API with explicit opt-in."""

    mode: ExecutionMode = "live"

    def __init__(
        self,
        config: Optional[RunnerConfig] = None,
        *,
        transport: Optional[httpx.AsyncBaseTransport] = None,
        sleep_fn: Any = asyncio.sleep,
        require_api_key: bool = False,
    ) -> None:
        self.config = config or RunnerConfig(mode="live", confirm_live=False)
        self.transport = transport
        self.sleep_fn = sleep_fn
        self.require_api_key = require_api_key
        self._used_thread_ids: set[str] = set()

    def _validate_configuration(self) -> Optional[tuple[str, str]]:
        base_url = (self.config.base_url or "").strip()
        parsed = urlsplit(base_url)
        if not base_url or parsed.scheme not in {"http", "https"} or not parsed.netloc:
            return ("missing_configuration", f"Invalid or missing LangGraph base_url: {base_url!r}.")
        if self.require_api_key and not (self.config.api_key or "").strip():
            return ("missing_configuration", "LANGGRAPH_API_KEY is required but not configured.")
        return None

    async def execute(
        self,
        request: ExecutionAdapterRequest | NormalizedTestCase,
    ) -> NormalizedExecutionResult:
        start = time.monotonic()
        req = _coerce_request(request, mode="live")
        case_id = _resolve_case_id(req)
        gdb_expected = _is_gdb_expected(req.expected_component)

        if req.language not in TARGET_LANGUAGES:
            return NormalizedExecutionResult(
                case_id=case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=req.translated_query,
                response_text=None,
                execution_mode="live",
                execution_status="failed",
                component_used=None,
                gdb_retrieval_status="not_applicable" if not gdb_expected else "unavailable",
                gdb_ids=[],
                error_category="unsupported_language",
                error_message=f"Unsupported language {req.language!r}.",
                execution_duration=round(time.monotonic() - start, 4),
                timestamp=_now_iso(),
                is_mock_data=False,
            )

        if not req.translated_query or not req.translated_query.strip():
            return NormalizedExecutionResult(
                case_id=case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=None,
                response_text=None,
                execution_mode="live",
                execution_status="skipped",
                component_used=None,
                gdb_retrieval_status="not_applicable" if not gdb_expected else "unavailable",
                gdb_ids=[],
                error_category="missing_query",
                error_message="translated_query is missing or empty.",
                execution_duration=round(time.monotonic() - start, 4),
                timestamp=_now_iso(),
                is_mock_data=False,
            )

        try:
            assert_live_execution_allowed(self.config)
        except LiveExecutionBlockedError as exc:
            return NormalizedExecutionResult(
                case_id=case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=req.translated_query,
                response_text=None,
                execution_mode="live",
                execution_status="blocked",
                component_used=None,
                gdb_retrieval_status="not_applicable" if not gdb_expected else "unavailable",
                gdb_ids=[],
                error_category="live_execution_blocked",
                error_message=scrub_secrets(exc),
                execution_duration=round(time.monotonic() - start, 4),
                timestamp=_now_iso(),
                is_mock_data=False,
            )

        cfg_err = self._validate_configuration()
        if cfg_err is not None:
            err_cat, err_msg = cfg_err
            return NormalizedExecutionResult(
                case_id=case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=req.translated_query,
                response_text=None,
                execution_mode="live",
                execution_status="failed",
                component_used=None,
                gdb_retrieval_status="not_applicable" if not gdb_expected else "unavailable",
                gdb_ids=[],
                error_category=err_cat,
                error_message=scrub_secrets(err_msg),
                execution_duration=round(time.monotonic() - start, 4),
                timestamp=_now_iso(),
                is_mock_data=False,
            )

        thread_id = generate_whatsapp_thread_id(
            case_id=case_id,
            run_id=self.config.run_id,
            used_thread_ids=self._used_thread_ids,
        )
        case_dict: dict[str, Any] = {
            "case_id": case_id,
            "scenario_id": req.scenario_id,
            "domain": req.domain,
            "language": req.language,
            "query_text": req.translated_query,
            "location": req.location,
        }

        timeout = httpx.Timeout(self.config.timeout_seconds, connect=10.0)
        client_kwargs: dict[str, Any] = {"timeout": timeout}
        if self.transport is not None:
            client_kwargs["transport"] = self.transport

        try:
            async with httpx.AsyncClient(**client_kwargs) as client:
                raw_rec = await execute_single_case(
                    client,
                    case_dict,
                    self.config,
                    thread_id=thread_id,
                    sleep_fn=self.sleep_fn,
                )
        except Exception as exc:
            return NormalizedExecutionResult(
                case_id=case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=req.translated_query,
                response_text=None,
                execution_mode="live",
                execution_status="failed",
                component_used=None,
                gdb_retrieval_status="not_applicable" if not gdb_expected else "failed",
                gdb_ids=[],
                error_category="unexpected_runtime_error",
                error_message=scrub_secrets(f"{type(exc).__name__}: {exc}"),
                execution_duration=round(time.monotonic() - start, 4),
                timestamp=_now_iso(),
                is_mock_data=False,
            )

        tools_used = raw_rec.get("tools_used") or []
        component_used = str(tools_used[0]) if isinstance(tools_used, list) and tools_used else None
        gdb_ids = _extract_gdb_ids_from_record(raw_rec)
        answer_text = raw_rec.get("final_answer_text")
        is_success = raw_rec.get("status") == "success" and isinstance(answer_text, str) and bool(answer_text.strip())

        retrieval_meta: dict[str, Any] = {
            "golden_retrieval_audit": raw_rec.get("golden_retrieval_audit"),
            "gdb_tool_message": raw_rec.get("gdb_tool_message"),
            "exact_match": raw_rec.get("exact_match"),
            "similar_pair1": raw_rec.get("similar_pair1"),
            "is_exact": raw_rec.get("is_exact"),
            "is_similar": raw_rec.get("is_similar"),
            "gdb_evidence_status": raw_rec.get("gdb_evidence_status"),
            "translate_path": raw_rec.get("translate_path"),
            "needs_relevance_disclaimer": raw_rec.get("needs_relevance_disclaimer"),
            "tools_used": tools_used,
            "executed_at": raw_rec.get("executed_at"),
        }
        raw_summary = {
            "http_status": raw_rec.get("http_status"),
            "attempts": raw_rec.get("attempts"),
            "retry_count": raw_rec.get("retry_count"),
            "thread_id": raw_rec.get("thread_id"),
            "tools_used": tools_used,
        }

        if not is_success:
            err_cat = str(raw_rec.get("error_category") or "execution_error")
            if raw_rec.get("error_category") == "response_extraction_error":
                err_cat = "empty_response"
            return NormalizedExecutionResult(
                case_id=case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=req.translated_query,
                response_text=None,
                execution_mode="live",
                execution_status="failed",
                component_used=component_used,
                gdb_retrieval_status="not_applicable" if not gdb_expected else "unavailable",
                gdb_ids=gdb_ids,
                error_category=err_cat,
                error_message=scrub_secrets(raw_rec.get("error") or "Live execution failed."),
                execution_duration=float(raw_rec.get("latency_seconds") or round(time.monotonic() - start, 4)),
                timestamp=_now_iso(),
                is_mock_data=False,
                response_language=raw_rec.get("vocal_language"),
                script_language=raw_rec.get("script_language"),
                raw_response=raw_summary,
                retrieval_metadata=retrieval_meta,
            )

        if not gdb_expected and not gdb_ids:
            gdb_status: GDBRetrievalStatus = "not_applicable"
        elif gdb_ids:
            gdb_status = "pending_verification"
        else:
            gdb_status = "unavailable"

        return NormalizedExecutionResult(
            case_id=case_id,
            scenario_id=req.scenario_id,
            domain=req.domain,
            language=req.language,
            query=req.translated_query,
            response_text=answer_text,
            execution_mode="live",
            execution_status="success",
            component_used=component_used,
            gdb_retrieval_status=gdb_status,
            gdb_ids=gdb_ids,
            error_category=None,
            error_message=None,
            execution_duration=float(raw_rec.get("latency_seconds") or round(time.monotonic() - start, 4)),
            timestamp=_now_iso(),
            is_mock_data=False,
            response_language=raw_rec.get("vocal_language"),
            script_language=raw_rec.get("script_language"),
            raw_response=raw_summary,
            retrieval_metadata=retrieval_meta,
        )

    async def execute_batch(
        self,
        requests: list[ExecutionAdapterRequest | NormalizedTestCase],
    ) -> list[NormalizedExecutionResult]:
        return [await self.execute(item) for item in requests]
