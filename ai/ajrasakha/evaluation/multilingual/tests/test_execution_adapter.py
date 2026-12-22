"""Unit tests for Task 5B: Replay and Live Execution Adapters (execution_adapter.py)."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from ajrasakha.evaluation.multilingual.execution_adapter import (
    ExecutionAdapterRequest,
    LiveExecutionAdapter,
    ReplayExecutionAdapter,
)
from ajrasakha.evaluation.multilingual.input_loader import load_unified_test_cases
from ajrasakha.evaluation.multilingual.runner import RunnerConfig


def _sample_request(
    *,
    case_id: str = "pest-001__hi",
    scenario_id: str = "pest-001",
    domain: str = "Pest",
    language: str = "Hindi",
    translated_query: str | None = "मक्का में फॉल आर्मीवर्म की रोकथाम कैसे करें?",
    expected_component: str = "golden_dataset",
) -> ExecutionAdapterRequest:
    return ExecutionAdapterRequest(
        case_id=case_id,
        scenario_id=scenario_id,
        domain=domain,
        language=language,
        translated_query=translated_query,
        expected_component=expected_component,
        location={"state": "Madhya Pradesh", "district": "Chhindwara"},
    )


@pytest.mark.asyncio
async def test_replay_adapter_success_empty_missing_invalid_and_unsupported():
    adapter = ReplayExecutionAdapter(
        mock_responses={
            "pest-001__hi": {
                "status": "success",
                "response_text": "मक्का की पत्तियों की नियमित जांच करें।",
                "component_used": "gdb",
                "chosen_question_id": "gdb-101",
            },
            "weather-001__en": {
                "status": "success",
                "response_text": "   ",
            },
            "soil-001__en": "invalid-non-dict-mock",
        }
    )

    ok = await adapter.execute(_sample_request())
    assert ok.execution_mode == "replay"
    assert ok.is_mock_data is True
    assert ok.execution_status == "success"
    assert ok.component_used == "gdb"
    assert ok.gdb_ids == ["gdb-101"]
    assert ok.gdb_retrieval_status == "pending_verification"

    empty = await adapter.execute(
        _sample_request(
            case_id="weather-001__en",
            scenario_id="weather-001",
            domain="Weather",
            language="English",
            translated_query="Will it rain in Pune?",
            expected_component="weather_tool",
        )
    )
    assert empty.execution_status == "failed"
    assert empty.error_category == "empty_response"

    missing = await adapter.execute(_sample_request(case_id="market-001__en", scenario_id="market-001"))
    assert missing.execution_status == "missing_mock"
    assert missing.error_category == "missing_mock_response"

    invalid = await adapter.execute(
        _sample_request(case_id="soil-001__en", scenario_id="soil-001", language="English")
    )
    assert invalid.execution_status == "failed"
    assert invalid.error_category == "invalid_response_structure"

    unsupported = await adapter.execute(_sample_request(language="French"))
    assert unsupported.execution_status == "failed"
    assert unsupported.error_category == "unsupported_language"


@pytest.mark.asyncio
async def test_replay_adapter_works_with_input_loader_bundle():
    bundle = load_unified_test_cases()
    first_two = bundle.test_cases[:2]
    adapter = ReplayExecutionAdapter(
        mock_responses={
            first_two[0].case_id: {
                "status": "success",
                "response_text": "Light rain expected in Pune.",
                "component_used": "weather",
            }
        }
    )
    results = await adapter.execute_batch(first_two)
    assert len(results) == 2
    assert results[0].execution_status == "success"
    assert results[0].gdb_retrieval_status == "not_applicable"
    assert results[1].execution_status == "missing_mock"


@pytest.mark.asyncio
async def test_live_adapter_success_and_gdb_unavailable_distinction():
    state_with_no_gdb = {
        "messages": [
            {"type": "human", "content": "मक्का में फॉल आर्मीवर्म?"},
            {"type": "ai", "content": "खेत की नियमित निगरानी करें।"},
        ],
        "plan": {"domains": ["Plant Protection"], "tools_used": []},
    }

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/threads":
            return httpx.Response(200, json={"thread_id": "t1"})
        if request.url.path.endswith("/runs/stream"):
            return httpx.Response(
                200,
                text=f"event: values\ndata: {json.dumps(state_with_no_gdb, ensure_ascii=False)}\n\n",
            )
        if request.url.path.endswith("/state"):
            return httpx.Response(200, json={"values": state_with_no_gdb})
        return httpx.Response(404)

    cfg = RunnerConfig(
        mode="live",
        confirm_live=True,
        base_url="http://mock-langgraph:2026",
        max_retries=0,
    )
    adapter = LiveExecutionAdapter(cfg, transport=httpx.MockTransport(handler))
    res = await adapter.execute(_sample_request())
    assert res.execution_mode == "live"
    assert res.is_mock_data is False
    assert res.execution_status == "success"
    assert res.response_text == "खेत की नियमित निगरानी करें।"
    # Unavailable GDB metadata does NOT mark execution or GDB as failed
    assert res.gdb_ids == []
    assert res.gdb_retrieval_status == "unavailable"


@pytest.mark.asyncio
async def test_live_adapter_handles_blocked_config_network_timeout_auth_and_http_errors():
    async def no_sleep(_: float) -> None:
        return None

    # 1. Blocked without confirm_live=True
    blocked_adapter = LiveExecutionAdapter(RunnerConfig(mode="live", confirm_live=False))
    blocked = await blocked_adapter.execute(_sample_request())
    assert blocked.execution_status == "blocked"
    assert blocked.error_category == "live_execution_blocked"

    # 2. Missing configuration (invalid base_url / missing api_key)
    bad_cfg_adapter = LiveExecutionAdapter(
        RunnerConfig(mode="live", confirm_live=True, base_url=""),
    )
    bad_cfg = await bad_cfg_adapter.execute(_sample_request())
    assert bad_cfg.execution_status == "failed"
    assert bad_cfg.error_category == "missing_configuration"

    # 3. Connection failure
    conn_adapter = LiveExecutionAdapter(
        RunnerConfig(mode="live", confirm_live=True, max_retries=0),
        transport=httpx.MockTransport(lambda req: (_ for _ in ()).throw(httpx.ConnectError("refused"))),
        sleep_fn=no_sleep,
    )
    conn_res = await conn_adapter.execute(_sample_request())
    assert conn_res.execution_status == "failed"
    assert conn_res.error_category == "network_error"

    # 4. Timeout
    timeout_adapter = LiveExecutionAdapter(
        RunnerConfig(mode="live", confirm_live=True, max_retries=0),
        transport=httpx.MockTransport(lambda req: (_ for _ in ()).throw(httpx.ReadTimeout("timed out"))),
        sleep_fn=no_sleep,
    )
    to_res = await timeout_adapter.execute(_sample_request())
    assert to_res.execution_status == "failed"
    assert to_res.error_category == "timeout"

    # 5. Authentication failure (401) with secret scrubbing
    auth_adapter = LiveExecutionAdapter(
        RunnerConfig(mode="live", confirm_live=True, max_retries=0),
        transport=httpx.MockTransport(
            lambda req: httpx.Response(200, json={})
            if req.url.path == "/threads"
            else httpx.Response(401, text="Unauthorized x-api-key=secret_tok_123")
        ),
        sleep_fn=no_sleep,
    )
    auth_res = await auth_adapter.execute(_sample_request())
    assert auth_res.execution_status == "failed"
    assert auth_res.error_category == "authentication_error"
    assert "secret_tok_123" not in (auth_res.error_message or "")

    # 6. HTTP 500 error & malformed empty state
    http_adapter = LiveExecutionAdapter(
        RunnerConfig(mode="live", confirm_live=True, max_retries=0),
        transport=httpx.MockTransport(
            lambda req: httpx.Response(200, json={})
            if req.url.path == "/threads"
            else httpx.Response(500, text="Internal Server Error")
        ),
        sleep_fn=no_sleep,
    )
    http_res = await http_adapter.execute(_sample_request())
    assert http_res.execution_status == "failed"
    assert http_res.error_category == "execution_error"

    empty_state_adapter = LiveExecutionAdapter(
        RunnerConfig(mode="live", confirm_live=True, max_retries=0),
        transport=httpx.MockTransport(
            lambda req: httpx.Response(200, json={})
            if req.url.path == "/threads"
            else (
                httpx.Response(200, text="event: end\ndata: {}\n\n")
                if req.url.path.endswith("/runs/stream")
                else httpx.Response(200, json={"values": {"messages": []}})
            )
        ),
        sleep_fn=no_sleep,
    )
    empty_res = await empty_state_adapter.execute(_sample_request())
    assert empty_res.execution_status == "failed"
    assert empty_res.error_category == "empty_response"
    # Execution failure before retrieval does NOT mark GDB as failed
    assert empty_res.gdb_retrieval_status == "unavailable"


@pytest.mark.asyncio
async def test_replay_mock_cannot_mark_gdb_verified_even_with_gdb_verified_true():
    adapter = ReplayExecutionAdapter(
        mock_responses={
            "pest-001__hi": {
                "status": "success",
                "response_text": "मक्का की जांच करें।",
                "component_used": "gdb",
                "chosen_question_id": "gdb-999",
                "gdb_verified": True,
            }
        }
    )
    res = await adapter.execute(_sample_request())
    assert res.execution_status == "success"
    assert res.is_mock_data is True
    assert res.gdb_ids == ["gdb-999"]
    assert res.gdb_retrieval_status == "pending_verification"


@pytest.mark.asyncio
async def test_live_adapter_passes_indic_query_retries_transient_and_extracts_gdb_metadata():
    attempts = {"n": 0}
    captured_queries: list[str] = []

    async def no_sleep(_: float) -> None:
        return None

    state = {
        "messages": [
            {"type": "human", "content": "நாளை புனேவில் மழை பெய்யுமா?"},
            {
                "type": "tool",
                "name": "gdb",
                "content": json.dumps(
                    {"is_exact": True, "chosen_question_id": "gdb-ta-1", "exact_match": {"question_id": "gdb-ta-1", "question": "Q", "answer": "A"}}
                ),
            },
            {"type": "ai", "content": "நாளை லேசான மழை பெய்யும்."},
        ],
        "plan": {"vocal_language": "Tamil", "script_language": "Tamil", "tools_used": ["gdb"]},
        "golden_retrieval_audit": {"status": "selected", "selected_question_id": "gdb-ta-1"},
    }

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/threads":
            return httpx.Response(200, json={})
        if request.url.path.endswith("/runs/stream"):
            attempts["n"] += 1
            body = json.loads(request.content.decode("utf-8"))
            captured_queries.append(body["input"]["messages"][0]["content"])
            if attempts["n"] == 1:
                raise httpx.ReadTimeout("transient")
            return httpx.Response(200, text=f"event: values\ndata: {json.dumps(state, ensure_ascii=False)}\n\n")
        if request.url.path.endswith("/state"):
            return httpx.Response(200, json={"values": state})
        return httpx.Response(404)

    adapter = LiveExecutionAdapter(
        RunnerConfig(mode="live", confirm_live=True, max_retries=1, backoff_base_seconds=0.01),
        transport=httpx.MockTransport(handler),
        sleep_fn=no_sleep,
    )
    res = await adapter.execute(
        _sample_request(
            case_id="pest-001__ta",
            language="Tamil",
            translated_query="நாளை புனேவில் மழை பெய்யுமா?",
        )
    )
    assert attempts["n"] == 2
    assert captured_queries == ["நாளை புனேவில் மழை பெய்யுமா?", "நாளை புனேவில் மழை பெய்யுமா?"]
    assert res.execution_status == "success"
    assert res.response_language == "Tamil"
    assert res.gdb_ids == ["gdb-ta-1"]
    assert res.gdb_retrieval_status == "pending_verification"
    assert res.retrieval_metadata is not None
