"""Structural, container, syntax, and FastMCP protocol parity tests across all MCP servers."""

from __future__ import annotations

import ast
import re
from pathlib import Path

import pytest

from conftest import MCP_CONTAINERS_DIR, MCP_ROOT, OTHER_MARKETS_DIR, load_from_dir

EXPECTED_CONTAINERS = [
    "agmarknet-mcp",
    "faq",
    "golden_dataset",
    "imd_weather",
    "market",
    "pop",
    "pop_v2",
    "review-search-mcp",
    "reviewer_system",
    "soil-health-mcp",
    "weather",
]


def test_sc_proto_001_all_11_containers_have_dockerfiles_and_python_sources():
    """SC-PROTO-001: Every one of the 11 mcp_containers directories has a valid Dockerfile and Python source modules."""
    for name in EXPECTED_CONTAINERS:
        cdir = MCP_CONTAINERS_DIR / name
        assert cdir.is_dir(), f"Missing container directory: {name}"
        dockerfile = cdir / "Dockerfile"
        assert dockerfile.is_file(), f"Missing Dockerfile in {name}"
        content = dockerfile.read_text(encoding="utf-8", errors="ignore")
        assert "FROM " in content.upper(), f"Invalid Dockerfile (missing FROM) in {name}"
        py_files = list(cdir.glob("*.py"))
        assert len(py_files) > 0, f"No Python modules in {name}"


def test_sc_proto_002_all_mcp_python_files_parse_cleanly_with_ast():
    """SC-PROTO-002: Every Python file in mcp/ parses into a valid AST with zero syntax errors."""
    py_files = [
        p
        for p in MCP_ROOT.rglob("*.py")
        if "__pycache__" not in p.parts and ".venv" not in p.parts
    ]
    assert len(py_files) >= 50
    errors = []
    for p in py_files:
        try:
            ast.parse(p.read_text(encoding="utf-8"), filename=str(p))
        except SyntaxError as exc:
            errors.append(f"{p.relative_to(MCP_ROOT)}: line {exc.lineno}: {exc.msg}")
    assert not errors, "Syntax errors in MCP Python files:\n" + "\n".join(errors)


@pytest.mark.asyncio
async def test_sc_proto_003_fastmcp_tool_registries_expose_expected_tools():
    """SC-PROTO-003: Core FastMCP servers expose their expected registered tools and callable signatures."""
    checks = [
        (MCP_CONTAINERS_DIR / "agmarknet-mcp", "server_agmarknet", False, ["get_dashboard_data", "get_dashboard_filters", "marketwise_price_arrival", "marketwise_price_arrival_dynamic"]),
        (MCP_CONTAINERS_DIR / "soil-health-mcp", "server", False, ["soilhealth_get_fertilizer_recommendations"]),
        (MCP_CONTAINERS_DIR / "imd_weather", "mcp_app", False, ["imd_weather"]),
        (MCP_CONTAINERS_DIR / "pop_v2", "mcp_app", False, ["get_pop_states_and_crops", "get_context_from_package_of_practices"]),
        (MCP_CONTAINERS_DIR / "reviewer_system", "reviewer_mcp", False, ["upload_question_to_reviewer_system", "get_context_from_reviewer_dataset", "get_available_states_for_reviewer_dataset"]),
        (MCP_CONTAINERS_DIR / "golden_dataset", "gd", True, ["get_context_from_golden_dataset", "get_available_states_for_golden_dataset", "get_crops_by_state_for_golden_dataset"]),
        (MCP_CONTAINERS_DIR / "weather", "weather", False, ["get_current_weather", "get_weather_forecast", "get_location_info"]),
        (MCP_CONTAINERS_DIR / "faq", "faq", True, ["search_faq", "get_faq_stats"]),
        (MCP_CONTAINERS_DIR / "review-search-mcp", "review_search_mcp", True, ["search_agricultural_reviews", "get_collection_stats"]),
        (OTHER_MARKETS_DIR, "unified_mandi_prices", False, ["unified_mandi_prices"]),
    ]

    for cdir, mod_name, mock_mongo, expected_tools in checks:
        mod, _ = load_from_dir(cdir, mod_name, mock_pymongo=mock_mongo)
        mcp_obj = getattr(mod, "mcp", None)
        assert mcp_obj is not None, f"Missing FastMCP instance in {cdir.name}/{mod_name}"
        if hasattr(mcp_obj, "list_tools"):
            tools = await mcp_obj.list_tools()
            tool_names = {t.name for t in tools}
        elif hasattr(mcp_obj, "_tool_manager"):
            tool_names = set(mcp_obj._tool_manager._tools.keys())
        else:
            tool_names = set()
        for tname in expected_tools:
            assert tname in tool_names, f"Tool '{tname}' missing from {cdir.name}/{mod_name}. Found: {sorted(tool_names)}"


def test_ec_proto_001_pop_and_pop_v2_have_cibrc_excel_registries():
    """EC-PROTO-001 [EDGE CASE]: Both pop and pop_v2 containers bundle banned_chemicals.xlsx and chemical_name_alias.xlsx."""
    for cname in ("pop", "pop_v2"):
        data_dir = MCP_CONTAINERS_DIR / cname / "data"
        assert (data_dir / "banned_chemicals.xlsx").is_file(), f"Missing banned_chemicals.xlsx in {cname}"
        assert (data_dir / "chemical_name_alias.xlsx").is_file(), f"Missing chemical_name_alias.xlsx in {cname}"


def test_ec_proto_002_docker_compose_ports_have_no_collisions():
    """EC-PROTO-002 [EDGE CASE]: mcp_containers/docker-compose.yml exposes unique host ports with zero collisions."""
    compose_path = MCP_CONTAINERS_DIR / "docker-compose.yml"
    assert compose_path.is_file()
    content = compose_path.read_text(encoding="utf-8")
    ports = re.findall(r'"(\d+):\d+"', content)
    assert len(ports) >= 5
    assert len(ports) == len(set(ports)), f"Duplicate host ports found in docker-compose.yml: {ports}"
