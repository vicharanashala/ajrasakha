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


def _access_record(url: str, status: int) -> logging.LogRecord:
    msg = {"event": "GET", "http": {"url": url, "status_code": status}}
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
    ("url", "status", "kept"),
    [("/ready", 200, False), ("/health?x=1", 200, False), ("/ready", 503, True), ("/threads/1/state", 200, True)],
)
def test_filter_drops_only_successful_health_checks(url, status, kept):
    assert al.ServerLogFilter().filter(_access_record(url, status)) is kept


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
