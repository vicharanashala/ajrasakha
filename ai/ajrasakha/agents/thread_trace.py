"""Full trace blocks for the thread logs (logs/{thread_id}.txt, MongoDB).

Not printed to stdout unless AGENT_LOG_TRACE=true; use ``log_event`` or
``log_detail`` for that.
"""

from __future__ import annotations

import json
import logging
from typing import Any

from ajrasakha.agents.agent_logging import TRACE_LOGGER_NAME, log_detail

logger = logging.getLogger(TRACE_LOGGER_NAME)
_detail_logger = logging.getLogger(__name__ + ".detail")

_MAX_TEXT = 4000
_MAX_TOOL_DATA = 8000


def _fmt(value: Any, max_text: int = _MAX_TEXT) -> str:
    if value is None:
        return ""
    if isinstance(value, (dict, list, tuple)):
        return json.dumps(value, ensure_ascii=False, indent=2, default=str)
    text = str(value)
    if len(text) > max_text:
        return text[:max_text] + f"\n... [{len(text) - max_text} chars truncated]"
    return text


def trace_event(event: str, **fields: Any) -> None:
    """Write a multi-line trace block to ajrasakha thread logs."""
    lines = [f"=== {event} ==="]
    for key, value in fields.items():
        if value is None:
            continue
        formatted = _fmt(value)
        if "\n" in formatted:
            lines.append(f"{key}:\n{formatted}")
        else:
            lines.append(f"{key}: {formatted}")
    body = "\n".join(lines)
    logger.info(body)


def trace_tool_data(event: str, data: Any) -> None:
    """Log a raw tool payload as compact JSON, capped in size (stdout gets less of it)."""
    text = json.dumps(data, ensure_ascii=False, default=str)
    logger.info("=== %s ===\n%s", event, _fmt(text, _MAX_TOOL_DATA))
    log_detail(_detail_logger, "tool.data", tool=event, data=data if isinstance(data, dict) else text)
