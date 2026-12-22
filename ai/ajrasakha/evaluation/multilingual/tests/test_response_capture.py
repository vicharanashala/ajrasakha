"""Unit tests for Task 5C: Response Capture and Execution Error Handling."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from ajrasakha.evaluation.multilingual.execution_adapter import (
    LiveExecutionAdapter,
    NormalizedExecutionResult,
    ReplayExecutionAdapter,
)
from ajrasakha.evaluation.multilingual.input_loader import NormalizedTestCase, load_unified_test_cases
from ajrasakha.evaluation.multilingual.response_capture import (
    ExecutionErrorCategory,
    capture_execution_result,
    execute_and_capture_batch,
    execute_and_capture_case,
)
from ajrasakha.evaluation.multilingual.runner import RunnerConfig


def _sample_tc(
    *,
    case_id: str = "pest-001__hi",
    scenario_id: str = "pest-001",
    domain: str = "Pest",
    language: str = "Hindi",
    translated_query: str | None = "मक्का में फॉल आर्मीवर्म की रोकथाम कैसे करें?",
    expected_component: str = "golden_dataset",
) -> NormalizedTestCase:
    return NormalizedTestCase(
        case_id=case_id,
        scenario_id=scenario_id,
        domain=domain,
        language=language,
        script_language="Devanagari" if language == "Hindi" else "English",
        original_query="My maize has small holes. Could this be fall armyworm?",
        translated_query=translated_query,
        expected_component=expected_component,
        expected_coverage="pending_verification",
        expected_gdb_status="pending_verification" if expected_component == "golden_dataset" else "not_applicable",
        expected_validation_status="pending_verification",
        translation_status="needs_review",
        translation_state="pending",
    )


@pytest.mark.asyncio
async def test_capture_replay_and_live_responses_preserving_expectations_and_gdb():
    tc = _sample_tc()
    replay_adapter = ReplayExecutionAdapter(
        mock_responses={
            tc.case_id: {
                "status": "success",
                "response_text": "मक्का की फसल की नियमित निगरानी करें।",
                "component_used": "gdb",
                "chosen_question_id": "gdb-101",
            }
        }
    )
    cap_replay, err_replay = await execute_and_capture_case(tc, replay_adapter)
    assert err_replay is None
    assert cap_replay.execution_status == "success"
    assert cap_replay.execution_mode == "replay"
    assert cap_replay.is_mock_data is True
    assert cap_replay.translated_query == tc.translated_query
    assert cap_replay.component_used == "gdb"
    assert cap_replay.gdb_ids == ["gdb-101"]
    assert cap_replay.gdb_retrieval_status == "pending_verification"
    # Phase 4 expectations remain strictly separate
    assert cap_replay.expected_component.value == "golden_dataset"
    assert cap_replay.expected_gdb_status.value == "pending_verification"

    # Live adapter mock with unavailable GDB metadata -> partial (response preserved, not failed)
    state = {
        "messages": [
            {"type": "human", "content": tc.translated_query},
            {"type": "ai", "content": "कृषि विशेषज्ञ से सलाह लें।"},
        ],
        "plan": {"domains": ["Plant Protection"], "tools_used": []},
    }

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/threads":
            return httpx.Response(200, json={"thread_id": "t1"})
        if request.url.path.endswith("/runs/stream"):
            return httpx.Response(200, text=f"event: values\ndata: {json.dumps(state, ensure_ascii=False)}\n\n")
        if request.url.path.endswith("/state"):
            return httpx.Response(200, json={"values": state})
        return httpx.Response(404)

    live_adapter = LiveExecutionAdapter(
        RunnerConfig(mode="live", confirm_live=True, max_retries=0),
        transport=httpx.MockTransport(handler),
    )
    cap_live, err_live = await execute_and_capture_case(tc, live_adapter)
    assert err_live is None
    assert cap_live.execution_status == "partial"
    assert cap_live.response_text == "कृषि विशेषज्ञ से सलाह लें।"
    assert cap_live.gdb_retrieval_status == "unavailable"


def test_capture_handles_invalid_and_empty_execution_results():
    tc = _sample_tc()

    invalid_cap, invalid_err = capture_execution_result(tc, "not-a-normalized-result")
    assert invalid_cap.execution_status == "failed"
    assert invalid_err is not None
    assert invalid_err.error_category == ExecutionErrorCategory.RESPONSE_ERROR

    empty_exec = NormalizedExecutionResult(
        case_id=tc.case_id,
        scenario_id=tc.scenario_id,
        domain=tc.domain,
        language=tc.language,
        query=tc.translated_query,
        response_text="   ",
        execution_mode="replay",
        execution_status="success",
        gdb_retrieval_status="unavailable",
        execution_duration=0.01,
        timestamp="2026-12-13T00:00:00+00:00",
        is_mock_data=True,
    )
    empty_cap, empty_err = capture_execution_result(tc, empty_exec)
    assert empty_cap.execution_status == "failed"
    assert empty_err is not None
    assert empty_err.error_category == ExecutionErrorCategory.EMPTY_RESPONSE


@pytest.mark.asyncio
async def test_error_handling_categories_retry_and_no_retry_on_auth_or_input():
    async def no_sleep(_: float) -> None:
        return None

    # 1. Transient timeout retries and succeeds on 2nd attempt
    calls = {"n": 0}

    class _FlakyTimeoutAdapter:
        mode = "live"

        async def execute(self, req: Any) -> NormalizedExecutionResult:
            calls["n"] += 1
            if calls["n"] == 1:
                return NormalizedExecutionResult(
                    case_id=req.case_id,
                    scenario_id=req.scenario_id,
                    domain=req.domain,
                    language=req.language,
                    query=req.translated_query,
                    execution_mode="live",
                    execution_status="failed",
                    gdb_retrieval_status="failed",
                    error_category="timeout",
                    error_message="ReadTimeout",
                    execution_duration=0.1,
                    timestamp="2026-12-13T00:00:00+00:00",
                    is_mock_data=False,
                )
            return NormalizedExecutionResult(
                case_id=req.case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=req.translated_query,
                response_text="सफल उत्तर",
                component_used="gdb",
                gdb_ids=["gdb-1"],
                execution_mode="live",
                execution_status="success",
                gdb_retrieval_status="pending_verification",
                execution_duration=0.1,
                timestamp="2026-12-13T00:00:00+00:00",
                is_mock_data=False,
            )

        async def execute_batch(self, reqs: list[Any]) -> list[NormalizedExecutionResult]:
            return [await self.execute(r) for r in reqs]

    cap_ok, err_ok = await execute_and_capture_case(_sample_tc(), _FlakyTimeoutAdapter(), max_retries=2)
    assert calls["n"] == 2
    assert cap_ok.execution_status == "success"
    assert cap_ok.retry_count == 1
    assert err_ok is None

    # 2. Authentication error MUST NOT retry
    auth_calls = {"n": 0}

    class _AuthFailAdapter:
        mode = "live"

        async def execute(self, req: Any) -> NormalizedExecutionResult:
            auth_calls["n"] += 1
            return NormalizedExecutionResult(
                case_id=req.case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=req.translated_query,
                execution_mode="live",
                execution_status="failed",
                gdb_retrieval_status="failed",
                error_category="authentication_error",
                error_message="401 Unauthorized x-api-key=secret123",
                execution_duration=0.05,
                timestamp="2026-12-13T00:00:00+00:00",
                is_mock_data=False,
            )

        async def execute_batch(self, reqs: list[Any]) -> list[NormalizedExecutionResult]:
            return [await self.execute(r) for r in reqs]

    cap_auth, err_auth = await execute_and_capture_case(_sample_tc(), _AuthFailAdapter(), max_retries=3)
    assert auth_calls["n"] == 1
    assert cap_auth.execution_status == "failed"
    assert err_auth is not None
    assert err_auth.error_category == ExecutionErrorCategory.AUTHENTICATION_ERROR
    assert err_auth.retryable is False
    assert "secret123" not in err_auth.error_message


@pytest.mark.asyncio
async def test_batch_failure_isolation_and_duplicate_detection():
    c1 = _sample_tc(case_id="c1__hi")
    c2 = _sample_tc(case_id="c2__hi")
    c3 = _sample_tc(case_id="c3__hi")

    class _ExplodingSecondAdapter:
        mode = "replay"

        async def execute(self, req: Any) -> NormalizedExecutionResult:
            if req.case_id == "c2__hi":
                raise RuntimeError("Unexpected adapter crash")
            return NormalizedExecutionResult(
                case_id=req.case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=req.translated_query,
                response_text="सफल उत्तर",
                component_used="gdb",
                gdb_ids=["gdb-1"],
                execution_mode="replay",
                execution_status="success",
                gdb_retrieval_status="pending_verification",
                execution_duration=0.01,
                timestamp="2026-12-13T00:00:00+00:00",
                is_mock_data=True,
            )

        async def execute_batch(self, reqs: list[Any]) -> list[NormalizedExecutionResult]:
            return [await self.execute(r) for r in reqs]

    batch = await execute_and_capture_batch([c1, c2, c3, c1], _ExplodingSecondAdapter())
    assert len(batch.results) == 3
    assert batch.duplicate_case_ids == ["c1__hi"]
    assert [r.execution_status for r in batch.results] == ["success", "failed", "success"]
    assert len(batch.errors) == 1
    assert batch.errors[0].case_id == "c2__hi"


@pytest.mark.asyncio
async def test_capture_preserves_missing_response_language_live_mode_and_retry_exhaustion():
    tc = _sample_tc()

    # Missing response_language in exec_result MUST stay None (not substituted with tc.language)
    exec_no_lang = NormalizedExecutionResult(
        case_id=tc.case_id,
        scenario_id=tc.scenario_id,
        domain=tc.domain,
        language=tc.language,
        query=tc.translated_query,
        response_text="उत्तर",
        component_used="gdb",
        gdb_ids=["gdb-1"],
        execution_mode="live",
        execution_status="success",
        gdb_retrieval_status="pending_verification",
        execution_duration=0.1,
        timestamp="2026-12-13T00:00:00+00:00",
        is_mock_data=False,
        response_language=None,
        raw_response={"http_status": 200},
        retrieval_metadata={"translate_path": None},
    )
    cap, err = capture_execution_result(tc, exec_no_lang)
    assert err is None
    assert cap.response_language is None
    assert cap.raw_response == {"http_status": 200}
    assert cap.retrieval_metadata == {"translate_path": None}

    # Invalid exec_result preserves live mode when execution_mode="live"
    inv_cap, inv_err = capture_execution_result(tc, None, execution_mode="live")
    assert inv_cap.execution_mode == "live"
    assert inv_cap.is_mock_data is False
    assert inv_cap.gdb_retrieval_status == "unavailable"
    assert inv_err is not None and inv_err.execution_mode == "live"

    # Retry exhaustion preserves retry_count and error details
    class _AlwaysTimeoutAdapter:
        mode = "live"

        async def execute(self, req: Any) -> NormalizedExecutionResult:
            return NormalizedExecutionResult(
                case_id=req.case_id,
                scenario_id=req.scenario_id,
                domain=req.domain,
                language=req.language,
                query=req.translated_query,
                execution_mode="live",
                execution_status="failed",
                gdb_retrieval_status="unavailable",
                error_category="timeout",
                error_message="ReadTimeout",
                execution_duration=0.1,
                timestamp="2026-12-13T00:00:00+00:00",
                is_mock_data=False,
            )

        async def execute_batch(self, reqs: list[Any]) -> list[NormalizedExecutionResult]:
            return [await self.execute(r) for r in reqs]

    cap_ex, err_ex = await execute_and_capture_case(tc, _AlwaysTimeoutAdapter(), max_retries=2)
    assert cap_ex.execution_status == "failed"
    assert cap_ex.retry_count == 2
    assert err_ex is not None and err_ex.retry_count == 2
