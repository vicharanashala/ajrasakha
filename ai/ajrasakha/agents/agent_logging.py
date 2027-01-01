"""Server log (stdout) setup: one short line per pipeline event.

Aegra owns the stdout handler and its structlog formatter. ``configure_logging``
adds a filter and a processor to that handler; it replaces nothing.

Two destinations:
  stdout                     — ``log_event`` lines, warnings and errors
  thread log (file, MongoDB) — the same lines plus the full ``trace_event`` blocks
                               (prompts, model outputs, retrieval audit)

Environment:
  LOG_LEVEL        Aegra setting. DEBUG also shows httpx / MCP transport logs.
  ENV_MODE         Aegra setting. LOCAL / DEVELOPMENT print text, others JSON.
  AGENT_LOG_TRACE  "true" also prints the full trace blocks to stdout.
"""

from __future__ import annotations

import json
import logging
import os
from typing import Any

TRACE_LOGGER_NAME = "ajrasakha.agents.thread_trace"

_MAX_VALUE_CHARS = 200
_AGENT_LOGGER_PREFIX = "ajrasakha.agents."
# One INFO line per HTTP call or MCP handshake step; failures are logged by the callers.
_CHATTY_LOGGERS = ("httpx", "httpcore", "mcp.client.streamable_http")
_HEALTH_PATHS = frozenset({"/health", "/ready", "/live", "/ok", "/metrics"})


def _fmt_value(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        return f"{value:.3f}".rstrip("0").rstrip(".")
    if isinstance(value, (list, tuple, set, frozenset)):
        value = ",".join(str(item) for item in value)
    text = str(value)
    if len(text) > _MAX_VALUE_CHARS:
        text = text[:_MAX_VALUE_CHARS] + "…"
    if not text or any(ch.isspace() or ch in '"=' for ch in text):
        # JSON quoting also escapes newlines, so an event is always one line.
        return json.dumps(text, ensure_ascii=False)
    return text


def log_event(
    logger: logging.Logger,
    event: str,
    *,
    level: int = logging.INFO,
    exc_info: Any = None,
    **fields: Any,
) -> None:
    """Log ``event key=value ...`` on one line. Fields that are None are left out.

    JSON output gets the fields as separate keys (see ``_LineProcessor``).
    """
    if not logger.isEnabledFor(level):
        return
    present = {key: value for key, value in fields.items() if value is not None}
    message = " ".join([event, *(f"{key}={_fmt_value(value)}" for key, value in present.items())])
    logger.log(
        level,
        "%s",
        message,
        exc_info=exc_info,
        extra={"agent_event": event, "agent_fields": present},
        stacklevel=2,
    )


def _env_flag(name: str) -> bool:
    return os.getenv(name, "").strip().lower() in ("true", "1", "yes")


class ServerLogFilter(logging.Filter):
    """Drop successful health checks, and trace blocks unless AGENT_LOG_TRACE is on."""

    def __init__(self, *, show_trace: bool = False) -> None:
        super().__init__()
        self.show_trace = show_trace

    def filter(self, record: logging.LogRecord) -> bool:
        if record.name == TRACE_LOGGER_NAME:
            return self.show_trace
        if record.name == "app.access_logs" and isinstance(record.msg, dict):
            http = record.msg.get("http") or {}
            path = str(http.get("url") or "").split("?", 1)[0]
            return not (path in _HEALTH_PATHS and (http.get("status_code") or 500) < 400)
        return True


class _LineProcessor:
    """structlog processor that runs just before Aegra's renderer."""

    def __init__(self, *, json_output: bool) -> None:
        self.json_output = json_output

    def __call__(self, _logger: Any, _method: str, event_dict: dict[str, Any]) -> dict[str, Any]:
        name = event_dict.pop("agent_event", None)
        fields = event_dict.pop("agent_fields", None) or {}
        # Aegra logs access durations in nanoseconds.
        if event_dict.get("logger") == "app.access_logs" and "duration" in event_dict:
            event_dict["duration_ms"] = round(event_dict.pop("duration") / 1_000_000)

        if self.json_output:
            if name:
                event_dict["event"] = name
                for key, value in fields.items():
                    event_dict[f"field_{key}" if key in event_dict else key] = value
            return event_dict
        return self._for_console(event_dict)

    @staticmethod
    def _for_console(event_dict: dict[str, Any]) -> dict[str, Any]:
        is_problem = event_dict.get("level") in ("warning", "error", "critical")

        logger_name = event_dict.get("logger")
        if isinstance(logger_name, str) and logger_name.startswith(_AGENT_LOGGER_PREFIX):
            event_dict["logger"] = logger_name[len(_AGENT_LOGGER_PREFIX):]

        filename, lineno = event_dict.pop("filename", None), event_dict.pop("lineno", None)
        if is_problem and filename:
            event_dict["at"] = f"{filename}:{lineno}"

        # The access line already has client, method, path and status in its text.
        for key in ("func_name", "http", "network", "request_id", "original_request_id", "user_id"):
            event_dict.pop(key, None)

        run_id = event_dict.pop("run_id", None)
        if run_id:
            event_dict["run"] = str(run_id)[:8]
            # turn.start / turn.end carry the full thread id; `run` links the lines between.
            event_dict.pop("graph_id", None)
            if not is_problem:
                event_dict.pop("thread_id", None)
        return event_dict


def _configure_handler(handler: logging.Handler) -> bool:
    """Attach the filter and processor to a structlog-formatted handler (once)."""
    try:
        import structlog
    except ImportError:  # Aegra brings structlog; tests and scripts run without it.
        return False

    formatter = handler.formatter
    if not isinstance(formatter, structlog.stdlib.ProcessorFormatter):
        return False
    if any(isinstance(item, ServerLogFilter) for item in handler.filters):
        return True

    *before, renderer = formatter.processors
    json_output = isinstance(renderer, structlog.processors.JSONRenderer)
    formatter.processors = (*before, _LineProcessor(json_output=json_output), renderer)
    handler.addFilter(ServerLogFilter(show_trace=_env_flag("AGENT_LOG_TRACE")))
    return True


def configure_logging() -> None:
    """Set up stdout and thread logging. Every graph module calls this; safe to repeat."""
    from ajrasakha.agents.thread_logging import setup_thread_file_logging

    root = logging.getLogger()
    for handler in root.handlers:
        _configure_handler(handler)
    if root.getEffectiveLevel() > logging.DEBUG:
        for name in _CHATTY_LOGGERS:
            logging.getLogger(name).setLevel(logging.WARNING)
    setup_thread_file_logging()
