"""Task 5C: Response Capture and Centralized Execution Error Handling."""

from __future__ import annotations

import asyncio
import time
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictFloat, StrictInt, StrictStr

from ajrasakha.evaluation.multilingual.execution_adapter import (
    ExecutionAdapter,
    ExecutionMode,
    GDBRetrievalStatus,
    NormalizedExecutionResult,
)
from ajrasakha.evaluation.multilingual.expected_results_schema import (
    CoverageStatus,
    ExpectedComponent,
    GDBVerificationStatus,
    ValidationStatus,
)
from ajrasakha.evaluation.multilingual.input_loader import NormalizedTestCase
from ajrasakha.evaluation.multilingual.reporting import scrub_secrets

CapturedExecutionStatus = Literal["success", "partial", "failed", "skipped", "blocked"]


class ExecutionErrorCategory(str, Enum):
    INPUT_ERROR = "INPUT_ERROR"
    VALIDATION_ERROR = "VALIDATION_ERROR"
    CONNECTION_ERROR = "CONNECTION_ERROR"
    TIMEOUT_ERROR = "TIMEOUT_ERROR"
    AUTHENTICATION_ERROR = "AUTHENTICATION_ERROR"
    HTTP_ERROR = "HTTP_ERROR"
    RESPONSE_ERROR = "RESPONSE_ERROR"
    EMPTY_RESPONSE = "EMPTY_RESPONSE"
    CONFIGURATION_ERROR = "CONFIGURATION_ERROR"
    EXECUTION_ERROR = "EXECUTION_ERROR"
    METADATA_UNAVAILABLE = "METADATA_UNAVAILABLE"


_RETRYABLE_CATEGORIES: frozenset[ExecutionErrorCategory] = frozenset(
    {
        ExecutionErrorCategory.CONNECTION_ERROR,
        ExecutionErrorCategory.TIMEOUT_ERROR,
    }
)


def classify_execution_error(raw_category: Optional[str], error_message: Optional[str] = None) -> ExecutionErrorCategory:
    """Map adapter/runtime error categories to standardized Task 5C error categories."""
    cat = str(raw_category or "").strip().lower()
    msg = str(error_message or "").strip().lower()

    if cat in {"unsupported_language", "missing_query", "input_error"}:
        return ExecutionErrorCategory.INPUT_ERROR
    if cat in {"validation_error", "schema_error"}:
        return ExecutionErrorCategory.VALIDATION_ERROR
    if cat in {"network_error", "connection_error"}:
        return ExecutionErrorCategory.CONNECTION_ERROR
    if cat in {"timeout", "timeout_error"}:
        return ExecutionErrorCategory.TIMEOUT_ERROR
    if cat in {"authentication_error", "auth_error"}:
        return ExecutionErrorCategory.AUTHENTICATION_ERROR
    if cat in {"http_error"} or (cat == "execution_error" and msg.startswith("http ")):
        return ExecutionErrorCategory.HTTP_ERROR
    if cat in {"invalid_response_structure", "response_error", "response_extraction_error"}:
        return ExecutionErrorCategory.RESPONSE_ERROR
    if cat in {"empty_response"}:
        return ExecutionErrorCategory.EMPTY_RESPONSE
    if cat in {"missing_configuration", "configuration_error"}:
        return ExecutionErrorCategory.CONFIGURATION_ERROR
    if cat in {"metadata_unavailable"}:
        return ExecutionErrorCategory.METADATA_UNAVAILABLE
    return ExecutionErrorCategory.EXECUTION_ERROR


class ExecutionErrorRecord(BaseModel):
    """Structured error record emitted by Task 5C error handling."""

    model_config = ConfigDict(extra="forbid")

    case_id: Optional[StrictStr] = None
    scenario_id: Optional[StrictStr] = None
    domain: Optional[StrictStr] = None
    language: Optional[StrictStr] = None
    execution_mode: ExecutionMode
    error_category: ExecutionErrorCategory
    error_message: StrictStr
    timestamp: StrictStr
    retryable: StrictBool
    retry_count: StrictInt = 0


class CapturedTestResult(BaseModel):
    """Normalized captured result keeping actual observations and Phase 4 expectations separate."""

    model_config = ConfigDict(extra="forbid")

    # A. Test identification
    test_case_id: StrictStr
    scenario_id: StrictStr
    domain: StrictStr
    language: StrictStr
    original_query: StrictStr
    translated_query: Optional[StrictStr] = None

    # B. Execution information
    execution_mode: ExecutionMode
    execution_status: CapturedExecutionStatus
    execution_timestamp: StrictStr
    execution_duration: StrictFloat
    is_mock_data: StrictBool
    retry_count: StrictInt = 0

    # C. Response information
    response_text: Optional[StrictStr] = None
    raw_response: Optional[dict[str, Any]] = None
    response_language: Optional[StrictStr] = None
    script_language: Optional[StrictStr] = None
    component_used: Optional[StrictStr] = None
    error_message: Optional[StrictStr] = None

    # D. GDB retrieval information
    gdb_retrieval_status: GDBRetrievalStatus
    gdb_ids: list[StrictStr] = Field(default_factory=list)
    retrieval_metadata: Optional[dict[str, Any]] = None

    # E. Expected results (Phase 4 — kept strictly separate from actuals)
    expected_component: ExpectedComponent
    expected_coverage: CoverageStatus
    expected_gdb_status: GDBVerificationStatus
    expected_validation_status: ValidationStatus


class CaptureBatchResult(BaseModel):
    """Aggregated output of ``execute_and_capture_batch``."""

    model_config = ConfigDict(extra="forbid")

    results: list[CapturedTestResult]
    errors: list[ExecutionErrorRecord]
    duplicate_case_ids: list[StrictStr] = Field(default_factory=list)
    start_time: StrictStr
    end_time: StrictStr
    total_input_cases: StrictInt
    total_duration: StrictFloat


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _is_partial_execution(test_case: NormalizedTestCase, exec_result: NormalizedExecutionResult) -> bool:
    """Return True when response_text exists but expected optional metadata is unavailable."""
    if exec_result.execution_status != "success":
        return False
    if not exec_result.response_text or not exec_result.response_text.strip():
        return False
    if test_case.expected_component == ExpectedComponent.golden_dataset:
        if exec_result.gdb_retrieval_status == "unavailable":
            return True
    if exec_result.component_used is None:
        return True
    return False


def capture_execution_result(
    test_case: NormalizedTestCase,
    exec_result: Any,
    *,
    raw_response: Optional[dict[str, Any]] = None,
    response_language: Optional[str] = None,
    script_language: Optional[str] = None,
    retrieval_metadata: Optional[dict[str, Any]] = None,
    retry_count: int = 0,
    execution_mode: Optional[ExecutionMode] = None,
) -> tuple[CapturedTestResult, Optional[ExecutionErrorRecord]]:
    """Capture one ``NormalizedExecutionResult`` alongside its ``NormalizedTestCase``."""
    if not isinstance(exec_result, NormalizedExecutionResult):
        ts = _now_iso()
        mode: ExecutionMode = execution_mode or "replay"
        gdb_expected = test_case.expected_component == ExpectedComponent.golden_dataset
        err_msg = f"Invalid execution result type: expected NormalizedExecutionResult, got {type(exec_result).__name__}."
        captured = CapturedTestResult(
            test_case_id=test_case.case_id,
            scenario_id=test_case.scenario_id,
            domain=test_case.domain,
            language=test_case.language,
            original_query=test_case.original_query,
            translated_query=test_case.translated_query,
            execution_mode=mode,
            execution_status="failed",
            execution_timestamp=ts,
            execution_duration=0.0,
            is_mock_data=(mode == "replay"),
            retry_count=retry_count,
            response_text=None,
            raw_response=raw_response,
            response_language=None,
            script_language=None,
            component_used=None,
            error_message=err_msg,
            gdb_retrieval_status="not_applicable" if not gdb_expected else "unavailable",
            gdb_ids=[],
            retrieval_metadata=None,
            expected_component=test_case.expected_component,
            expected_coverage=test_case.expected_coverage,
            expected_gdb_status=test_case.expected_gdb_status,
            expected_validation_status=test_case.expected_validation_status,
        )
        err_rec = ExecutionErrorRecord(
            case_id=test_case.case_id,
            scenario_id=test_case.scenario_id,
            domain=test_case.domain,
            language=test_case.language,
            execution_mode=mode,
            error_category=ExecutionErrorCategory.RESPONSE_ERROR,
            error_message=err_msg,
            timestamp=ts,
            retryable=False,
            retry_count=retry_count,
        )
        return captured, err_rec

    effective_raw_response = raw_response if raw_response is not None else exec_result.raw_response
    effective_resp_lang = response_language if response_language is not None else exec_result.response_language
    effective_script_lang = script_language if script_language is not None else exec_result.script_language
    effective_retrieval_meta = retrieval_metadata if retrieval_metadata is not None else exec_result.retrieval_metadata

    safe_error_msg = scrub_secrets(exec_result.error_message) if exec_result.error_message else None
    raw_status = exec_result.execution_status

    if raw_status == "success":
        if not exec_result.response_text or not exec_result.response_text.strip():
            captured_status: CapturedExecutionStatus = "failed"
            safe_error_msg = safe_error_msg or "Execution succeeded without response_text."
            err_cat = ExecutionErrorCategory.EMPTY_RESPONSE
        elif _is_partial_execution(test_case, exec_result):
            captured_status = "partial"
            err_cat = None
        else:
            captured_status = "success"
            err_cat = None
    elif raw_status in {"missing_mock", "failed"}:
        captured_status = "failed"
        err_cat = classify_execution_error(exec_result.error_category, safe_error_msg)
    elif raw_status == "blocked":
        captured_status = "blocked"
        err_cat = classify_execution_error(exec_result.error_category, safe_error_msg)
    else:
        captured_status = "skipped"
        err_cat = None

    captured = CapturedTestResult(
        test_case_id=test_case.case_id,
        scenario_id=test_case.scenario_id,
        domain=test_case.domain,
        language=test_case.language,
        original_query=test_case.original_query,
        translated_query=test_case.translated_query,
        execution_mode=exec_result.execution_mode,
        execution_status=captured_status,
        execution_timestamp=exec_result.timestamp,
        execution_duration=exec_result.execution_duration,
        is_mock_data=exec_result.is_mock_data,
        retry_count=retry_count,
        response_text=exec_result.response_text,
        raw_response=effective_raw_response,
        response_language=effective_resp_lang,
        script_language=effective_script_lang,
        component_used=exec_result.component_used,
        error_message=safe_error_msg,
        gdb_retrieval_status=exec_result.gdb_retrieval_status,
        gdb_ids=list(exec_result.gdb_ids),
        retrieval_metadata=effective_retrieval_meta,
        expected_component=test_case.expected_component,
        expected_coverage=test_case.expected_coverage,
        expected_gdb_status=test_case.expected_gdb_status,
        expected_validation_status=test_case.expected_validation_status,
    )

    err_rec: Optional[ExecutionErrorRecord] = None
    if captured_status in {"failed", "blocked"} and err_cat is not None:
        err_rec = ExecutionErrorRecord(
            case_id=test_case.case_id,
            scenario_id=test_case.scenario_id,
            domain=test_case.domain,
            language=test_case.language,
            execution_mode=exec_result.execution_mode,
            error_category=err_cat,
            error_message=safe_error_msg or f"Execution {captured_status}.",
            timestamp=exec_result.timestamp,
            retryable=err_cat in _RETRYABLE_CATEGORIES,
            retry_count=retry_count,
        )

    return captured, err_rec


async def execute_and_capture_case(
    test_case: NormalizedTestCase,
    adapter: ExecutionAdapter,
    *,
    max_retries: int = 0,
    backoff_seconds: float = 0.0,
    retry_in_replay: bool = False,
) -> tuple[CapturedTestResult, Optional[ExecutionErrorRecord]]:
    """Execute one normalized test case via ``adapter`` with bounded transient retries."""
    effective_max_retries = max(0, max_retries)
    if getattr(adapter, "mode", "replay") == "replay" and not retry_in_replay:
        effective_max_retries = 0

    first_error_msg: Optional[str] = None
    last_captured: Optional[CapturedTestResult] = None
    last_error: Optional[ExecutionErrorRecord] = None

    adapter_mode: ExecutionMode = "live" if getattr(adapter, "mode", "replay") == "live" else "replay"
    gdb_expected = test_case.expected_component == ExpectedComponent.golden_dataset

    for attempt in range(effective_max_retries + 1):
        try:
            exec_res = await adapter.execute(test_case)
            captured, err_rec = capture_execution_result(
                test_case,
                exec_res,
                retry_count=attempt,
                execution_mode=adapter_mode,
            )
        except Exception as exc:
            ts = _now_iso()
            safe_msg = scrub_secrets(f"{type(exc).__name__}: {exc}")
            captured = CapturedTestResult(
                test_case_id=test_case.case_id,
                scenario_id=test_case.scenario_id,
                domain=test_case.domain,
                language=test_case.language,
                original_query=test_case.original_query,
                translated_query=test_case.translated_query,
                execution_mode=adapter_mode,
                execution_status="failed",
                execution_timestamp=ts,
                execution_duration=0.0,
                is_mock_data=(adapter_mode == "replay"),
                retry_count=attempt,
                error_message=safe_msg,
                gdb_retrieval_status="not_applicable" if not gdb_expected else "unavailable",
                gdb_ids=[],
                expected_component=test_case.expected_component,
                expected_coverage=test_case.expected_coverage,
                expected_gdb_status=test_case.expected_gdb_status,
                expected_validation_status=test_case.expected_validation_status,
            )
            err_rec = ExecutionErrorRecord(
                case_id=test_case.case_id,
                scenario_id=test_case.scenario_id,
                domain=test_case.domain,
                language=test_case.language,
                execution_mode=adapter_mode,
                error_category=ExecutionErrorCategory.EXECUTION_ERROR,
                error_message=safe_msg,
                timestamp=ts,
                retryable=False,
                retry_count=attempt,
            )

        last_captured = captured
        last_error = err_rec
        if err_rec is None:
            return captured, None

        if first_error_msg is None:
            first_error_msg = err_rec.error_message

        if not err_rec.retryable or attempt >= effective_max_retries:
            break

        if backoff_seconds > 0:
            await asyncio.sleep(backoff_seconds * (2**attempt))

    assert last_captured is not None
    if last_error is not None and first_error_msg and first_error_msg != last_error.error_message:
        last_error.error_message = f"{last_error.error_message} (initial_error: {first_error_msg})"
    return last_captured, last_error


async def execute_and_capture_batch(
    test_cases: list[NormalizedTestCase],
    adapter: ExecutionAdapter,
    *,
    max_retries: int = 0,
    backoff_seconds: float = 0.0,
    retry_in_replay: bool = False,
) -> CaptureBatchResult:
    """Execute and capture a batch of test cases with full failure isolation and duplicate detection."""
    start_time = _now_iso()
    start_mono = time.monotonic()

    results: list[CapturedTestResult] = []
    errors: list[ExecutionErrorRecord] = []
    seen_ids: set[str] = set()
    duplicates: list[str] = []

    for tc in test_cases:
        if tc.case_id in seen_ids:
            duplicates.append(tc.case_id)
            continue
        seen_ids.add(tc.case_id)

        captured, err_rec = await execute_and_capture_case(
            tc,
            adapter,
            max_retries=max_retries,
            backoff_seconds=backoff_seconds,
            retry_in_replay=retry_in_replay,
        )
        results.append(captured)
        if err_rec is not None:
            errors.append(err_rec)

    return CaptureBatchResult(
        results=results,
        errors=errors,
        duplicate_case_ids=duplicates,
        start_time=start_time,
        end_time=_now_iso(),
        total_input_cases=len(test_cases),
        total_duration=round(time.monotonic() - start_mono, 4),
    )
