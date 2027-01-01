"""Shared MCP and specialist tool loading for the main graph."""

from __future__ import annotations

import logging

from langchain_mcp_adapters.client import MultiServerMCPClient
from langgraph.prebuilt import ToolNode

from ajrasakha.agents.agent_logging import log_event
from ajrasakha.agents.config import MCP_URLS
from ajrasakha.agents.gdb_agent import gdb

logger = logging.getLogger(__name__)

_reviewer_tool = None
_main_tool_node: ToolNode | None = None


async def get_reviewer_tool():
    global _reviewer_tool
    if _reviewer_tool is None:
        try:
            client = MultiServerMCPClient(
                {"reviewer_server": {"url": MCP_URLS["reviewer"], "transport": "http"}}
            )
            tools = await client.get_tools()
            _reviewer_tool = next(
                (tool for tool in tools if tool.name == "upload_question_to_reviewer_system"),
                None,
            )
            log_event(
                logger,
                "reviewer.connected" if _reviewer_tool else "reviewer.tool_missing",
                level=logging.INFO if _reviewer_tool else logging.WARNING,
                url=MCP_URLS["reviewer"],
                tools=[tool.name for tool in tools],
            )
        except Exception as err:
            log_event(
                logger,
                "reviewer.connect_failed",
                level=logging.WARNING,
                url=MCP_URLS.get("reviewer"),
                error=f"{type(err).__name__}: {err}",
            )
            _reviewer_tool = None
    return _reviewer_tool


async def get_main_tools() -> list:
    """The knowledge base search and, when its server is reachable, the reviewer upload."""
    tools_list = [gdb]
    reviewer_mcp = await get_reviewer_tool()
    if reviewer_mcp:
        tools_list.append(reviewer_mcp)
    return tools_list


async def get_main_tool_node() -> ToolNode:
    global _main_tool_node
    if _main_tool_node is None or (
        _reviewer_tool is not None and _reviewer_tool.name not in _main_tool_node.tools_by_name
    ):
        _main_tool_node = ToolNode(await get_main_tools())
    return _main_tool_node

