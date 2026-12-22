"""Offline unit tests for Phase 3A multilingual execution runner."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest

from ajrasakha.agents.config import _WHATSAPP_THREAD_ID_RE as AGENT_WA_RE
from ajrasakha.evaluation.multilingual.runner import (
    PRODUCTION_REVIEWER_HOST,
    LiveExecutionBlockedError,
    RunnerConfig,
    assert_live_execution_allowed,
    extract_state_fields,
    generate_whatsapp_thread_id,
    get_raw_responses_path,
    load_jsonl_records,
    run_cases_async,
    validate_reviewer_safety,
)
from ajrasakha.evaluation.multilingual.schemas import (
    load_localized_cases,
    validate_localized_cases,
)

TRANSLATIONS_180_PATH = (
    Path(__file__).resolve().parents[1] / "data" / "translations_180.json"
)


def _sample_case(
    case_id: str = "pest-001__hi",
    scenario_id: str = "pest-001",
    language: str = "Hindi",
    query_text: str | None = "मध्य प्रदेश के छिंदवाड़ा में मक्का की पत्तियों पर छोटे छेद हैं।",
) -> dict:
    return {
        "case_id": case_id,
        "scenario_id": scenario_id,
        "domain": "Pest",
        "subcategory": "Pest identification",
        "crop": "Maize",
        "location": {"state": "Madhya Pradesh", "district": "Chhindwara"},
        "language": language,
        "script_language": "Devanagari" if language == "Hindi" else "English",
        "query_text": query_text,
        "expected_component": "GDB",
        "expected_gdb": True,
        "expected_gdb_question_id": "pending",
        "scenario_type": "pending_verification",
        "expect_two_hour_disclaimer": None,
        "translation_status": "needs_review",
        "requires_external_validation": True,
    }


def _make_langgraph_state(
    *,
    query_text: str,
    answer_text: str,
    gdb_payload: dict | None = None,
    audit: dict | None = None,
) -> dict:
    messages: list[dict] = [
        {"type": "human", "content": query_text},
        {
            "type": "ai",
            "content": "",
            "tool_calls": [{"id": "tc_1", "name": "gdb", "args": {"rephrased_query": "maize holes"}}],
        },
    ]
    if gdb_payload is not None:
        messages.append(
            {
                "type": "tool",
                "name": "gdb",
                "tool_call_id": "tc_1",
                "content": json.dumps(gdb_payload, ensure_ascii=False),
            }
        )
    messages.append({"type": "ai", "content": answer_text})

    return {
        "messages": messages,
        "plan": {
            "domain": "Plant Protection",
            "domains": ["Plant Protection"],
            "vocal_language": "Hindi",
            "script_language": "Devanagari",
            "rephrased_query": "Maize leaves have small holes in Chhindwara, Madhya Pradesh.",
            "entities": {"crop": "Maize", "state": "Madhya Pradesh", "district": "Chhindwara"},
            "translate_path": None,
            "tools_used": ["knowledge_base"],
        },
        "golden_retrieval_audit": audit,
    }


def test_translations_180_manifest_represents_all_180_cases():
    cases = load_localized_cases(TRANSLATIONS_180_PATH)
    assert len(cases) == 180
    assert validate_localized_cases(cases) == []
    non_en = [c for c in cases if c["language"] != "English"]
    assert len(non_en) == 150
    assert all(c["translation_status"] == "needs_review" for c in non_en)
    assert all(isinstance(c["query_text"], str) and c["query_text"].strip() for c in non_en)
    assert all(c.get("translation_method") == "machine_draft" for c in non_en)


def test_whatsapp_thread_id_format_and_uniqueness():
    used: set[str] = set()
    generated = [
        generate_whatsapp_thread_id(
            case_id=f"scn-{i:03d}__hi",
            run_id="run_test",
            used_thread_ids=used,
            date_str="2026-12-06",
        )
        for i in range(180)
    ]
    assert len(set(generated)) == 180
    for tid in generated:
        assert tid.startswith("9100")
        assert AGENT_WA_RE.match(tid)
        phone, date_part = tid.split("-", 1)
        assert len(phone) == 12
        assert date_part == "2026-12-06"


@pytest.mark.asyncio
async def test_safety_guard_blocks_live_without_explicit_opt_in(tmp_path: Path):
    cfg = RunnerConfig(mode="live", confirm_live=False, reports_dir=tmp_path, run_id="r1")
    with pytest.raises(LiveExecutionBlockedError, match="confirm_live=True"):
        await run_cases_async([_sample_case()], cfg)


@pytest.mark.asyncio
async def test_safety_guard_respects_block_env_var(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("AJRASAKHA_BLOCK_LIVE_EVAL", "true")
    cfg = RunnerConfig(mode="live", confirm_live=True, reports_dir=tmp_path, run_id="r1")
    with pytest.raises(LiveExecutionBlockedError, match="AJRASAKHA_BLOCK_LIVE_EVAL"):
        await run_cases_async([_sample_case()], cfg)


@pytest.mark.asyncio
async def test_successful_execution_and_complete_extraction(tmp_path: Path):
    long_answer = "मक्का में फॉल आर्मीवर्म की पहचान के लिए पत्तियों की जांच करें। " * 30
    assert len(long_answer) > 1000
    captured_payloads: list[dict] = []
    created_threads: list[str] = []

    gdb_payload = {
        "is_exact": False,
        "is_similar": True,
        "chosen_question_id": "665f1a2b3c4d5e6f7a8b9c0d",
        "exact_match": {},
        "similar_pair1": {
            "question_id": "665f1a2b3c4d5e6f7a8b9c0d",
            "question": "Fall armyworm symptoms in maize?",
            "answer": "Check whorl for larval feeding.",
            "similarity_score": 0.91,
        },
        "classification_audit": {
            "status": "selected",
            "selected_question_id": "665f1a2b3c4d5e6f7a8b9c0d",
            "evaluations": [{"question_id": "665f1a2b3c4d5e6f7a8b9c0d", "action": "selected"}],
        },
    }
    case = _sample_case()
    state_values = _make_langgraph_state(
        query_text=case["query_text"],
        answer_text=long_answer,
        gdb_payload=gdb_payload,
        audit=gdb_payload["classification_audit"],
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/threads":
            body = json.loads(request.content.decode("utf-8"))
            created_threads.append(body["thread_id"])
            return httpx.Response(200, json={"thread_id": body["thread_id"]})
        if request.method == "POST" and request.url.path.endswith("/runs/stream"):
            body = json.loads(request.content.decode("utf-8"))
            captured_payloads.append(body)
            sse = (
                f"event: values\n"
                f"data: {json.dumps(state_values, ensure_ascii=False)}\n\n"
                f"event: end\n"
                f'data: {{"status":"success"}}\n\n'
            )
            return httpx.Response(200, text=sse)
        if request.method == "GET" and request.url.path.endswith("/state"):
            return httpx.Response(200, json={"values": state_values})
        return httpx.Response(404)

    cfg = RunnerConfig(
        mode="live",
        confirm_live=True,
        reports_dir=tmp_path,
        run_id="run_ok",
        base_url="http://mock-langgraph:2026",
    )
    results = await run_cases_async(
        [case], cfg, transport=httpx.MockTransport(handler)
    )
    assert len(results) == 1
    rec = results[0]

    # WhatsApp config & thread ID
    assert len(created_threads) == 1
    assert AGENT_WA_RE.match(created_threads[0])
    sent_cfg = captured_payloads[0]["config"]["configurable"]
    assert sent_cfg["question_source"] == "WHATSAPP"
    assert sent_cfg["thread_id"] == created_threads[0]
    assert captured_payloads[0]["input"]["messages"][0]["content"] == case["query_text"]

    # Complete untruncated extraction + GDB fields
    assert rec["status"] == "success"
    assert rec["http_status"] == 200
    assert rec["final_answer_text"] == long_answer.strip()
    assert rec["vocal_language"] == "Hindi"
    assert rec["script_language"] == "Devanagari"
    assert rec["detected_domains"] == ["Plant Protection"]
    assert rec["detected_entities"]["crop"] == "Maize"
    assert rec["chosen_question_id"] == "665f1a2b3c4d5e6f7a8b9c0d"
    assert rec["is_similar"] is True
    assert rec["is_exact"] is False
    assert rec["similar_pair1"]["question_id"] == "665f1a2b3c4d5e6f7a8b9c0d"
    assert rec["golden_retrieval_audit"]["selected_question_id"] == "665f1a2b3c4d5e6f7a8b9c0d"

    # JSONL persisted
    jsonl_path = get_raw_responses_path(cfg)
    assert jsonl_path.exists()
    loaded, malformed = load_jsonl_records(jsonl_path)
    assert malformed == 0
    assert len(loaded) == 1
    assert loaded[0]["final_answer_text"] == long_answer.strip()


@pytest.mark.asyncio
async def test_timeout_and_retry_behavior(tmp_path: Path):
    attempts = {"count": 0}
    sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    case = _sample_case(case_id="weather-001__en", scenario_id="weather-001", language="English", query_text="Will it rain in Pune?")
    state_values = _make_langgraph_state(
        query_text=case["query_text"],
        answer_text="Light rain is expected in Pune tomorrow.",
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/threads":
            return httpx.Response(200, json={})
        if request.url.path.endswith("/runs/stream"):
            attempts["count"] += 1
            if attempts["count"] == 1:
                raise httpx.ReadTimeout("timed out")
            if attempts["count"] == 2:
                return httpx.Response(503, text="Service Unavailable")
            sse = f"event: values\ndata: {json.dumps(state_values)}\n\n"
            return httpx.Response(200, text=sse)
        if request.url.path.endswith("/state"):
            return httpx.Response(200, json={"values": state_values})
        return httpx.Response(404)

    cfg = RunnerConfig(
        mode="live",
        confirm_live=True,
        reports_dir=tmp_path,
        run_id="run_retry",
        max_retries=2,
        backoff_base_seconds=0.5,
    )
    results = await run_cases_async(
        [case], cfg, transport=httpx.MockTransport(handler), sleep_fn=fake_sleep
    )
    assert attempts["count"] == 3
    assert sleeps == [0.5, 1.0]
    assert results[0]["status"] == "success"


@pytest.mark.asyncio
async def test_permanent_client_error_does_not_retry(tmp_path: Path):
    attempts = {"count": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/threads":
            return httpx.Response(200, json={})
        if request.url.path.endswith("/runs/stream"):
            attempts["count"] += 1
            return httpx.Response(400, text="Bad request payload")
        return httpx.Response(404)

    case = _sample_case()
    cfg = RunnerConfig(
        mode="live",
        confirm_live=True,
        reports_dir=tmp_path,
        run_id="run_400",
        max_retries=3,
    )
    results = await run_cases_async(
        [case], cfg, transport=httpx.MockTransport(handler)
    )
    assert attempts["count"] == 1
    assert results[0]["status"] == "error"
    assert results[0]["http_status"] == 400
    assert "HTTP 400" in results[0]["error"]


@pytest.mark.asyncio
async def test_resume_skips_completed_retries_failed_and_handles_malformed_jsonl(tmp_path: Path):
    c1 = _sample_case(case_id="c1__hi", query_text="प्रश्न 1")
    c2 = _sample_case(case_id="c2__kn", language="Kannada", query_text="ಪ್ರಶ್ನೆ 2")
    cfg = RunnerConfig(
        mode="live",
        confirm_live=True,
        reports_dir=tmp_path,
        run_id="run_resume",
        resume=True,
        retry_failed=True,
    )
    jsonl_path = get_raw_responses_path(cfg)
    jsonl_path.parent.mkdir(parents=True, exist_ok=True)
    # Write 1 completed case, 1 failed case, and 1 truncated/malformed line
    jsonl_path.write_text(
        json.dumps({"case_id": "c1__hi", "status": "success", "error": None, "final_answer_text": "उत्तर 1"})
        + "\n"
        + json.dumps({"case_id": "c2__kn", "status": "error", "error": "timeout", "final_answer_text": None})
        + "\n"
        + '{"case_id": "broken", "trunc\n',
        encoding="utf-8",
    )

    executed_queries: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/threads":
            return httpx.Response(200, json={})
        if request.url.path.endswith("/runs/stream"):
            body = json.loads(request.content.decode("utf-8"))
            q = body["input"]["messages"][0]["content"]
            executed_queries.append(q)
            state = _make_langgraph_state(query_text=q, answer_text="ಉತ್ತರ 2")
            return httpx.Response(200, text=f"event: values\ndata: {json.dumps(state, ensure_ascii=False)}\n\n")
        if request.url.path.endswith("/state"):
            state = _make_langgraph_state(query_text="ಪ್ರಶ್ನೆ 2", answer_text="ಉತ್ತರ 2")
            return httpx.Response(200, json={"values": state})
        return httpx.Response(404)

    results = await run_cases_async(
        [c1, c2], cfg, transport=httpx.MockTransport(handler)
    )
    assert executed_queries == ["ಪ್ರಶ್ನೆ 2"]
    assert len(results) == 2
    assert results[0]["final_answer_text"] == "उत्तर 1"
    assert results[1]["final_answer_text"] == "ಉತ್ತರ 2"
    assert results[1]["status"] == "success"

    deduped, malformed = load_jsonl_records(jsonl_path, deduplicate=True)
    assert malformed == 1
    assert len(deduped) == 2


@pytest.mark.asyncio
async def test_replay_mode_makes_zero_network_calls(tmp_path: Path):
    c1 = _sample_case(case_id="c1__ta", language="Tamil", query_text="தமிழ் கேள்வி")
    cfg = RunnerConfig(mode="replay", reports_dir=tmp_path, run_id="run_replay")
    jsonl_path = get_raw_responses_path(cfg)
    jsonl_path.parent.mkdir(parents=True, exist_ok=True)
    jsonl_path.write_text(
        json.dumps({"case_id": "c1__ta", "status": "success", "final_answer_text": "தமிழ் பதில்"}, ensure_ascii=False)
        + "\n",
        encoding="utf-8",
    )

    def fail_if_called(request: httpx.Request) -> httpx.Response:
        raise AssertionError("Replay mode must never make HTTP requests")

    results = await run_cases_async([c1], cfg, transport=httpx.MockTransport(fail_if_called))
    assert len(results) == 1
    assert results[0]["final_answer_text"] == "தமிழ் பதில்"


def test_extract_state_fields_handles_missing_and_malformed_values():
    empty = extract_state_fields(None)
    assert empty["final_answer_text"] is None
    assert empty["chosen_question_id"] is None
    assert empty["detected_domains"] == []

    malformed = extract_state_fields(
        {
            "messages": [
                {"type": "human", "content": "Hello"},
                {"type": "tool", "name": "gdb", "content": "{not valid json"},
                {"type": "ai", "content": [{"type": "text", "text": "Part 1 "}, {"type": "text", "text": "Part 2"}]},
            ],
            "plan": "unexpected-string",
        }
    )
    assert malformed["final_answer_text"] == "Part 1 Part 2"
    assert malformed["gdb_tool_message"] is None
    assert malformed["gdb_tool_raw"] == "{not valid json"
    assert malformed["gdb_evidence_status"] == "malformed"
    assert malformed["plan"] is None


# ---------------------------------------------------------------------------
# Section 1: Reviewer-system safety tests
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_replay_mode_produces_zero_reviewer_writes_and_logs(tmp_path: Path, caplog):
    c1 = _sample_case(case_id="rev-replay__hi", query_text="प्रश्न")
    cfg = RunnerConfig(mode="replay", reports_dir=tmp_path, run_id="run_rev_replay")
    jsonl_path = get_raw_responses_path(cfg)
    jsonl_path.parent.mkdir(parents=True, exist_ok=True)
    jsonl_path.write_text(
        json.dumps({"run_id": "run_rev_replay", "case_id": "rev-replay__hi", "status": "success", "final_answer_text": "उत्तर"}, ensure_ascii=False)
        + "\n",
        encoding="utf-8",
    )

    def fail_if_called(request: httpx.Request) -> httpx.Response:
        raise AssertionError("Replay mode must never make network or reviewer calls")

    with caplog.at_level("INFO"):
        results = await run_cases_async([c1], cfg, transport=httpx.MockTransport(fail_if_called))
    assert len(results) == 1
    assert "Reviewer writes: disabled" in caplog.text


@pytest.mark.asyncio
async def test_live_mode_default_disables_reviewer_writes(tmp_path: Path, caplog):
    captured_configurable: list[dict] = []
    case = _sample_case(case_id="rev-default__hi")
    state = _make_langgraph_state(query_text=case["query_text"], answer_text="सफल उत्तर")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/threads":
            return httpx.Response(200, json={})
        if request.url.path.endswith("/runs/stream"):
            body = json.loads(request.content.decode("utf-8"))
            captured_configurable.append(body["config"]["configurable"])
            return httpx.Response(200, text=f"event: values\ndata: {json.dumps(state, ensure_ascii=False)}\n\n")
        if request.url.path.endswith("/state"):
            return httpx.Response(200, json={"values": state})
        return httpx.Response(404)

    cfg = RunnerConfig(mode="live", confirm_live=True, reports_dir=tmp_path, run_id="run_rev_def")
    with caplog.at_level("INFO"):
        results = await run_cases_async([case], cfg, transport=httpx.MockTransport(handler))

    assert results[0]["status"] == "success"
    assert captured_configurable[0]["reviewer_write_mode"] == "disabled"
    assert captured_configurable[0]["disable_reviewer_upload"] is True
    assert "Reviewer writes: disabled" in caplog.text


def test_staging_reviewer_requires_permission_and_non_production_url(tmp_path: Path, monkeypatch):
    monkeypatch.delenv("AJRASAKHA_EVAL_REVIEWER_STAGING_URL", raising=False)

    # Staging without allow_reviewer_writes=True fails closed
    cfg_no_perm = RunnerConfig(
        mode="live",
        confirm_live=True,
        reports_dir=tmp_path,
        reviewer_write_mode="staging",
        allow_reviewer_writes=False,
        reviewer_staging_url="https://staging-reviewer.example.com/api/questions",
    )
    with pytest.raises(LiveExecutionBlockedError, match="allow_reviewer_writes=True"):
        assert_live_execution_allowed(cfg_no_perm)

    # Missing staging URL does not fall back to production
    cfg_missing_url = RunnerConfig(
        mode="live",
        confirm_live=True,
        reports_dir=tmp_path,
        reviewer_write_mode="staging",
        allow_reviewer_writes=True,
        reviewer_staging_url=None,
    )
    with pytest.raises(LiveExecutionBlockedError, match="refusing to fall back to production"):
        assert_live_execution_allowed(cfg_missing_url)

    # Production host is rejected even if explicitly passed
    cfg_prod_url = RunnerConfig(
        mode="live",
        confirm_live=True,
        reports_dir=tmp_path,
        reviewer_write_mode="staging",
        allow_reviewer_writes=True,
        reviewer_staging_url=f"https://{PRODUCTION_REVIEWER_HOST}/api/questions",
    )
    with pytest.raises(LiveExecutionBlockedError, match="production host"):
        assert_live_execution_allowed(cfg_prod_url)


@pytest.mark.asyncio
async def test_explicitly_enabled_staging_uses_only_configured_staging_endpoint(tmp_path: Path, caplog):
    staging_url = "https://staging-reviewer.internal.test/api/questions"
    captured_configurable: list[dict] = []
    case = _sample_case(case_id="rev-staging__hi")
    state = _make_langgraph_state(query_text=case["query_text"], answer_text="स्टेजिंग उत्तर")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/threads":
            return httpx.Response(200, json={})
        if request.url.path.endswith("/runs/stream"):
            body = json.loads(request.content.decode("utf-8"))
            captured_configurable.append(body["config"]["configurable"])
            return httpx.Response(200, text=f"event: values\ndata: {json.dumps(state, ensure_ascii=False)}\n\n")
        if request.url.path.endswith("/state"):
            return httpx.Response(200, json={"values": state})
        return httpx.Response(404)

    cfg = RunnerConfig(
        mode="live",
        confirm_live=True,
        reports_dir=tmp_path,
        run_id="run_staging",
        reviewer_write_mode="staging",
        allow_reviewer_writes=True,
        reviewer_staging_url=staging_url,
    )
    with caplog.at_level("INFO"):
        results = await run_cases_async([case], cfg, transport=httpx.MockTransport(handler))

    assert results[0]["status"] == "success"
    assert captured_configurable[0]["reviewer_write_mode"] == "staging"
    assert captured_configurable[0]["reviewer_staging_url"] == staging_url
    assert "disable_reviewer_upload" not in captured_configurable[0]
    assert "Reviewer writes: explicitly enabled for staging endpoint" in caplog.text


def test_plan_executor_reviewer_guard_preserves_production_default(monkeypatch):
    import dotenv

    monkeypatch.setattr(dotenv, "load_dotenv", lambda *args, **kwargs: False)
    from ajrasakha.agents.plan_executor import _is_reviewer_upload_disabled

    assert _is_reviewer_upload_disabled(None) is False
    assert _is_reviewer_upload_disabled({}) is False
    assert _is_reviewer_upload_disabled({"configurable": {"question_source": "WHATSAPP"}}) is False
    assert _is_reviewer_upload_disabled({"configurable": {"disable_reviewer_upload": True}}) is True
    assert _is_reviewer_upload_disabled({"configurable": {"reviewer_write_mode": "disabled"}}) is True
    assert _is_reviewer_upload_disabled({"configurable": {"reviewer_write_mode": "mock"}}) is True
    assert _is_reviewer_upload_disabled({"configurable": {"reviewer_write_mode": "staging"}}) is False


# ---------------------------------------------------------------------------
# Section 2: Thread ID uniqueness, retry reuse, and resume preservation
# ---------------------------------------------------------------------------


def test_thread_ids_unique_across_runs_and_large_simulation():
    # Same case across different runs gets different thread IDs
    t_run1 = generate_whatsapp_thread_id(case_id="pest-001__hi", run_id="run_a", date_str="2026-12-09")
    t_run2 = generate_whatsapp_thread_id(case_id="pest-001__hi", run_id="run_b", date_str="2026-12-09")
    assert t_run1 != t_run2
    assert AGENT_WA_RE.match(t_run1)
    assert AGENT_WA_RE.match(t_run2)

    # Large simulated run (1000 cases) has zero collisions
    used: set[str] = set()
    ids = [
        generate_whatsapp_thread_id(
            case_id=f"case-{i:04d}__hi",
            run_id="run_large_sim",
            used_thread_ids=used,
            date_str="2026-12-09",
        )
        for i in range(1000)
    ]
    assert len(set(ids)) == 1000
    assert all(AGENT_WA_RE.match(tid) and tid.startswith("9100") for tid in ids)


@pytest.mark.asyncio
async def test_retry_and_resume_reuse_original_thread_id(tmp_path: Path):
    seen_thread_ids_on_retry: list[str] = []
    attempts = {"count": 0}
    sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    case = _sample_case(case_id="tid-reuse__hi", query_text="प्रश्न")
    persisted_tid = "910012345678-2026-12-01"
    cfg = RunnerConfig(
        mode="live",
        confirm_live=True,
        reports_dir=tmp_path,
        run_id="run_tid_resume",
        resume=True,
        retry_failed=True,
        max_retries=1,
        backoff_base_seconds=0.1,
    )
    jsonl_path = get_raw_responses_path(cfg)
    jsonl_path.parent.mkdir(parents=True, exist_ok=True)
    jsonl_path.write_text(
        json.dumps(
            {
                "run_id": "run_tid_resume",
                "case_id": "tid-reuse__hi",
                "thread_id": persisted_tid,
                "status": "error",
                "error": "previous timeout",
                "final_answer_text": None,
            }
        )
        + "\n",
        encoding="utf-8",
    )

    state = _make_langgraph_state(query_text=case["query_text"], answer_text="सफल उत्तर")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/threads":
            return httpx.Response(200, json={})
        if request.url.path.endswith("/runs/stream"):
            body = json.loads(request.content.decode("utf-8"))
            seen_thread_ids_on_retry.append(body["config"]["configurable"]["thread_id"])
            attempts["count"] += 1
            if attempts["count"] == 1:
                raise httpx.ReadTimeout("transient")
            return httpx.Response(200, text=f"event: values\ndata: {json.dumps(state, ensure_ascii=False)}\n\n")
        if request.url.path.endswith("/state"):
            return httpx.Response(200, json={"values": state})
        return httpx.Response(404)

    results = await run_cases_async(
        [case], cfg, transport=httpx.MockTransport(handler), sleep_fn=fake_sleep
    )
    # Reused persisted thread_id on resume AND across internal retry attempts
    assert seen_thread_ids_on_retry == [persisted_tid, persisted_tid]
    assert results[0]["thread_id"] == persisted_tid
    assert results[0]["attempts"] == 2
    assert results[0]["retry_count"] == 1


# ---------------------------------------------------------------------------
# Section 3: Replay/resume identity, incomplete records, and no duplicates
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_resume_no_duplicates_and_retries_incomplete_success(tmp_path: Path):
    c1 = _sample_case(case_id="c1__hi", query_text="प्रश्न 1")
    c2 = _sample_case(case_id="c2__hi", query_text="प्रश्न 2")
    cfg = RunnerConfig(
        mode="live",
        confirm_live=True,
        reports_dir=tmp_path,
        run_id="run_dedup",
        resume=True,
        retry_failed=True,
    )
    jsonl_path = get_raw_responses_path(cfg)
    jsonl_path.parent.mkdir(parents=True, exist_ok=True)
    # c1 is genuinely complete; c2 has status=success but empty final_answer_text (incomplete!)
    jsonl_path.write_text(
        json.dumps({"run_id": "run_dedup", "case_id": "c1__hi", "thread_id": "910000000001-2026-12-08", "status": "success", "error": None, "final_answer_text": "उत्तर 1"})
        + "\n"
        + json.dumps({"run_id": "run_dedup", "case_id": "c2__hi", "thread_id": "910000000002-2026-12-08", "status": "success", "error": None, "final_answer_text": ""})
        + "\n",
        encoding="utf-8",
    )

    executed: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/threads":
            return httpx.Response(200, json={})
        if request.url.path.endswith("/runs/stream"):
            body = json.loads(request.content.decode("utf-8"))
            q = body["input"]["messages"][0]["content"]
            executed.append(q)
            state = _make_langgraph_state(query_text=q, answer_text="पूर्ण उत्तर 2")
            return httpx.Response(200, text=f"event: values\ndata: {json.dumps(state, ensure_ascii=False)}\n\n")
        if request.url.path.endswith("/state"):
            return httpx.Response(200, json={"values": _make_langgraph_state(query_text="प्रश्न 2", answer_text="पूर्ण उत्तर 2")})
        return httpx.Response(404)

    results = await run_cases_async([c1, c2], cfg, transport=httpx.MockTransport(handler))
    assert executed == ["प्रश्न 2"]
    assert len(results) == 2
    assert results[1]["final_answer_text"] == "पूर्ण उत्तर 2"

    # Zero duplicate records in JSONL even when deduplicate=False
    raw_records, malformed = load_jsonl_records(jsonl_path, deduplicate=False, run_id="run_dedup")
    assert malformed == 0
    assert len(raw_records) == 2
    assert [r["case_id"] for r in raw_records] == ["c1__hi", "c2__hi"]


# ---------------------------------------------------------------------------
# Section 4: GDB evidence extraction
# ---------------------------------------------------------------------------


def test_extract_state_fields_supports_real_gdb_shapes_and_missing_distinction():
    # Real shape with selected_match + classification_audit + exact_match
    real_state = {
        "messages": [
            {"type": "human", "content": "Maize pest?"},
            {
                "type": "tool",
                "name": "gdb",
                "content": {
                    "is_exact": False,
                    "is_similar": True,
                    "selected_match": {
                        "question_id": "qid-selected-match",
                        "question": "Q",
                        "answer": "A",
                        "similarity_score": 0.89,
                    },
                    "classification_audit": {
                        "status": "selected",
                        "selected_question_id": "qid-selected-match",
                        "selection_method": "gemma_classifier",
                        "answer_from_class": "A",
                    },
                },
            },
            {"type": "ai", "content": "Spray neem oil."},
        ],
        "plan": {"domains": ["Plant Protection"], "tools_used": ["gdb"]},
    }
    ext = extract_state_fields(real_state)
    assert ext["chosen_question_id"] == "qid-selected-match"
    assert ext["selected_question_id"] == "qid-selected-match"
    assert ext["similar_pair1"]["question_id"] == "qid-selected-match"
    assert ext["gdb_selection_method"] == "gemma_classifier"
    assert ext["gdb_answer_from_class"] == "A"
    assert ext["gdb_evidence_status"] == "present"
    assert len(ext["gdb_tool_messages"]) == 1

    # No-match GDB run (evidence present, no ID selected) vs completely missing GDB
    no_match = extract_state_fields(
        {
            "messages": [
                {"type": "human", "content": "Unknown pest"},
                {"type": "tool", "name": "gdb", "content": json.dumps({"is_exact": False, "is_similar": False, "classification_audit": {"status": "no_match"}})},
                {"type": "ai", "content": "Forwarded to expert."},
            ]
        }
    )
    assert no_match["gdb_evidence_status"] == "no_match"
    assert no_match["chosen_question_id"] is None

    missing = extract_state_fields({"messages": [{"type": "human", "content": "Hi"}, {"type": "ai", "content": "Hello"}]})
    assert missing["gdb_evidence_status"] == "missing"


# ---------------------------------------------------------------------------
# Section 5: Case-level failure isolation
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_case_failure_isolation_does_not_stop_other_cases(tmp_path: Path):
    c_fail = _sample_case(case_id="fail__hi", query_text="असफल प्रश्न")
    c_ok = _sample_case(case_id="ok__hi", query_text="सफल प्रश्न")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/threads":
            return httpx.Response(200, json={})
        if request.url.path.endswith("/runs/stream"):
            body = json.loads(request.content.decode("utf-8"))
            q = body["input"]["messages"][0]["content"]
            if q == "असफल प्रश्न":
                return httpx.Response(405, text="Method Not Allowed")
            state = _make_langgraph_state(query_text=q, answer_text="सफल उत्तर")
            return httpx.Response(200, text=f"event: values\ndata: {json.dumps(state, ensure_ascii=False)}\n\n")
        if request.url.path.endswith("/state"):
            return httpx.Response(200, json={"values": _make_langgraph_state(query_text="सफल प्रश्न", answer_text="सफल उत्तर")})
        return httpx.Response(404)

    cfg = RunnerConfig(
        mode="live",
        confirm_live=True,
        reports_dir=tmp_path,
        run_id="run_isolation",
        max_retries=2,
    )
    results = await run_cases_async([c_fail, c_ok], cfg, transport=httpx.MockTransport(handler))
    assert len(results) == 2
    by_id = {r["case_id"]: r for r in results}
    assert by_id["fail__hi"]["status"] == "error"
    assert by_id["fail__hi"]["attempts"] == 1
    assert by_id["fail__hi"]["retry_count"] == 0
    assert "HTTP 405" in by_id["fail__hi"]["error"]
    assert by_id["ok__hi"]["status"] == "success"
    assert by_id["ok__hi"]["final_answer_text"] == "सफल उत्तर"
