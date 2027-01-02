"""Tests for the server log (stdout) setup."""

import json
import logging

import pytest

from ajrasakha.agents import agent_logging as al
from ajrasakha.agents import thread_logging as tl
from ajrasakha.agents.gdb_agent import _summarize_result
from ajrasakha.agents.plan_executor import _reviewer_upload_error
from langchain_core.messages import ToolMessage

LOGGER = logging.getLogger("ajrasakha.agents.tests.agent_logging")
CONFIG = {"configurable": {"thread_id": "thread-node"}}


def _access_record(url: str, status: int, method: str = "GET") -> logging.LogRecord:
    msg = {"event": method, "http": {"url": url, "status_code": status, "method": method}}
    return logging.LogRecord("app.access_logs", logging.INFO, "f.py", 1, msg, None, None)


def test_log_event_is_one_line_with_quoted_values(caplog):
    with caplog.at_level(logging.INFO, logger=LOGGER.name):
        al.log_event(LOGGER, "gdb.result", match="none", query="line one\nline two", crop=None, ok=True, score=0.85583)
    record = caplog.records[0]
    assert record.getMessage() == 'gdb.result match=none query="line one\\nline two" ok=true score=0.856'
    assert record.agent_event == "gdb.result"
    assert "crop" not in record.agent_fields
    assert record.funcName == "test_log_event_is_one_line_with_quoted_values"


def test_log_event_truncates_long_values_and_keeps_percent_signs(caplog):
    with caplog.at_level(logging.INFO, logger=LOGGER.name):
        al.log_event(LOGGER, "turn.start", question="50% " + "x" * 1000)
    message = caplog.records[0].getMessage()
    assert "50% " in message
    assert len(message) < 260


@pytest.mark.parametrize(
    ("url", "status", "method", "kept"),
    [
        ("/ready", 200, "GET", False),
        ("/health?x=1", 200, "GET", False),
        ("/ready", 503, "GET", True),
        ("/threads/1/state", 200, "GET", False),
        ("/threads/1/state", 404, "GET", True),
        ("/threads/1/runs/stream", 200, "POST", True),
        ("/embed", 404, "POST", True),
    ],
)
def test_filter_drops_only_successful_reads(url, status, method, kept):
    record = _access_record(url, status, method)
    assert al.ServerLogFilter().filter(record) is kept
    assert al.ServerLogFilter(show_server=True).filter(record) is True


@pytest.mark.parametrize(
    ("level", "msg", "kept"),
    [
        (logging.INFO, {"event": "Scheduling run"}, False),
        (logging.ERROR, {"event": "Run failed"}, True),
        (logging.WARNING, {"event": "Dropped reserved keys from a client run config", "keys": ["thread_id"]}, False),
        (logging.WARNING, {"event": "Dropped reserved keys from a client run config", "keys": ["user_id"]}, True),
    ],
)
def test_filter_hides_aegra_internals_but_not_its_problems(level, msg, kept):
    record = logging.LogRecord("aegra_api.services.x", level, "f.py", 1, msg, None, None)
    assert al.ServerLogFilter().filter(record) is kept


def test_filter_hides_trace_blocks_unless_enabled():
    record = logging.LogRecord(al.TRACE_LOGGER_NAME, logging.INFO, "f.py", 1, "=== x ===", None, None)
    assert al.ServerLogFilter().filter(record) is False
    assert al.ServerLogFilter(show_trace=True).filter(record) is True


def test_console_processor_shortens_context_but_keeps_it_for_problems():
    base = {
        "event": "x", "logger": "ajrasakha.agents.gdb_agent", "filename": "gdb_agent.py", "lineno": 9,
        "func_name": "gdb", "run_id": "b11d8869-8927", "thread_id": "t-1", "user_id": "anonymous",
    }
    process = al._LineProcessor(json_output=False)
    assert process(None, "", {**base, "level": "info"}) == {
        "event": "x", "logger": "gdb_agent", "run": "b11d8869", "level": "info",
    }
    problem = process(None, "", {**base, "level": "error"})
    assert problem["thread_id"] == "t-1"
    assert problem["at"] == "gdb_agent.py:9"


def test_json_processor_expands_fields_without_overwriting_context():
    out = al._LineProcessor(json_output=True)(
        None, "", {"event": "a b=1", "level": "info", "agent_event": "a", "agent_fields": {"b": 1, "level": "x"}}
    )
    assert out == {"event": "a", "level": "info", "b": 1, "field_level": "x"}


async def test_node_wrapper_logs_duration_and_failure(caplog):
    async def good(state, config):
        return {"ok": True}

    async def bad(state, config):
        raise ValueError("boom")

    with caplog.at_level(logging.INFO, logger=tl.logger.name):
        assert await tl.with_thread_logging(good, "planner")({}, CONFIG) == {"ok": True}
        with pytest.raises(ValueError):
            await tl.with_thread_logging(bad, "execute_plan")({}, CONFIG)

    done, failed = caplog.records
    assert done.agent_event == "node.done" and done.agent_fields["node"] == "planner"
    assert failed.agent_event == "node.failed" and failed.levelno == logging.ERROR
    assert failed.exc_info
    assert tl.current_thread_log_id() is None


def test_setup_survives_unwritable_log_dir(tmp_path, monkeypatch):
    blocker = tmp_path / "file"
    blocker.write_text("")
    monkeypatch.setattr(tl, "_handler_installed", False)
    assert tl.setup_thread_file_logging(log_dir=blocker / "logs") is None


def test_summarize_result_explains_a_miss():
    summary = _summarize_result({
        "is_exact": False,
        "is_similar": False,
        "classification_audit": {
            "status": "empty",
            "evaluations": [
                {"similarity_score": 0.85, "relevance_decision": "REJECT", "classification": None},
                {"similarity_score": 0.84, "relevance_decision": "KEEP", "classification": "NOT_COVERED"},
            ],
        },
    })
    assert summary["match"] == "none"
    assert (summary["candidates"], summary["relevant"]) == (2, 1)
    assert summary["classes"] == ["NOT_COVERED"]
    assert summary["top_score"] == 0.85


def test_reviewer_upload_error_reads_errors_reported_in_the_result():
    def result(payload, status="success"):
        return [ToolMessage(content=json.dumps(payload), tool_call_id="1", status=status)]

    assert _reviewer_upload_error(result({"status": "success"})) is None
    assert _reviewer_upload_error(result({"status": "error", "status_code": 500, "message": "down"})) == "500: down"
    assert _reviewer_upload_error(result("bad args", status="error"))
    assert _reviewer_upload_error([]) == "no tool result"


async def test_acc_tool_failure_is_logged_and_still_returned(caplog, monkeypatch):
    from ajrasakha.agents.acc_agent import nodes

    class BrokenTool:
        async def ainvoke(self, _args):
            raise RuntimeError("golden down")

    monkeypatch.setattr(nodes, "gdb", BrokenTool())
    state = {
        "selected_tools": ["gdb"],
        "extracted_queries": [{"query": "aphids in mustard", "crop": "mustard"}],
    }
    with caplog.at_level(logging.INFO, logger=nodes.logger.name):
        out = await nodes.tool_execution_node(state)

    assert out["gdb_response"] == "Error: golden down"
    failed, done = caplog.records
    assert failed.agent_event == "acc.tool_failed" and failed.exc_info
    assert done.agent_event == "acc.tool_done" and done.agent_fields["ok"] is False


def test_raw_tool_data_goes_to_the_trace_logger_and_is_capped(caplog):
    from ajrasakha.agents.thread_trace import trace_tool_data

    with caplog.at_level(logging.INFO, logger=al.TRACE_LOGGER_NAME):
        trace_tool_data("price_data", {"rows": "x" * 20000})
    record = caplog.records[0]
    assert record.name == al.TRACE_LOGGER_NAME
    assert len(record.getMessage()) < 8200


def test_llm_output_is_one_readable_line_and_skips_the_thread_log(caplog):
    from ajrasakha.agents.llm_trace import trace_llm_response

    with caplog.at_level(logging.INFO, logger="ajrasakha.agents"):
        trace_llm_response("sanitizer", output='```json\n{"score": 0.9, "note": null}\n```', reasoning="close match")
    block, line = caplog.records
    assert block.name == al.TRACE_LOGGER_NAME
    assert line.getMessage() == 'llm.output stage=sanitizer reasoning="close match" output={"score": 0.9}'
    assert al.ServerLogFilter().filter(line) is True
    assert tl.ThreadLogFilter().filter(line) is False
    assert tl.ThreadLogFilter().filter(block) is True


def test_every_gdb_candidate_and_the_answer_are_logged(caplog):
    from ajrasakha.agents import gdb_agent

    with caplog.at_level(logging.INFO, logger=gdb_agent.logger.name):
        gdb_agent._log_candidates({
            "similar_pair1": {"question": "q2", "answer": "a" * 1000},
            "classification_audit": {"evaluations": [
                {"retrieved_question": "q1", "similarity_score": 0.8, "classification": "PARTIALLY_COVERED", "reason": "no dose"},
                {"retrieved_question": "q2", "similarity_score": 0.9, "relevance_reason": "same pest", "reason": ""},
            ]},
        })
    assert [r.agent_event for r in caplog.records] == ["gdb.candidate", "gdb.candidate", "gdb.answer"]
    assert caplog.records[0].agent_fields["reason"] == "no dose"
    assert caplog.records[1].agent_fields["reason"] == "same pest"
    assert "a" * 1000 in caplog.records[2].getMessage()
