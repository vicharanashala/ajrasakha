#!/usr/bin/env python3
"""Deterministic Python AST introspector for FastAPI routes, Pydantic models, FastMCP tools, and functions."""

from __future__ import annotations

import ast
import json
import sys
from pathlib import Path
from typing import Any


HTTP_DECORATORS = {"get", "post", "put", "delete", "patch", "options", "head"}


def _unparse(node: ast.AST | None) -> str:
    if node is None:
        return ""
    try:
        return ast.unparse(node)
    except Exception:
        return ""


def _const_str(node: ast.AST | None) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return None


def _extract_pydantic_models(tree: ast.Module) -> dict[str, list[dict[str, Any]]]:
    models: dict[str, list[dict[str, Any]]] = {}
    for node in tree.body:
        if not isinstance(node, ast.ClassDef):
            continue
        base_names = [_unparse(b) for b in node.bases]
        if not any("Model" in b or "BaseSchema" in b or "TypedDict" in b for b in base_names):
            continue
        fields: list[dict[str, Any]] = []
        for stmt in node.body:
            if isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name):
                field_name = stmt.target.id
                field_type = _unparse(stmt.annotation)
                required = stmt.value is None
                constraints: dict[str, Any] = {}
                if isinstance(stmt.value, ast.Call) and _unparse(stmt.value.func).endswith("Field"):
                    if stmt.value.args and isinstance(stmt.value.args[0], ast.Constant) and stmt.value.args[0].value is Ellipsis:
                        required = True
                    else:
                        required = False
                    for kw in stmt.value.keywords:
                        if kw.arg in {"min_length", "max_length", "gt", "ge", "lt", "le"}:
                            if isinstance(kw.value, ast.Constant) and isinstance(kw.value.value, (int, float)):
                                constraints[kw.arg] = kw.value.value
                            else:
                                constraints[kw.arg] = _unparse(kw.value)
                        elif kw.arg == "default":
                            required = False
                elif stmt.value is not None:
                    required = False
                fields.append(
                    {
                        "name": field_name,
                        "type": field_type,
                        "required": required,
                        "constraints": constraints,
                    }
                )
        models[node.name] = fields
    return models


def _load_sibling_models(target_path: Path) -> dict[str, list[dict[str, Any]]]:
    models: dict[str, list[dict[str, Any]]] = {}
    search_dirs = [target_path.parent] + [p for p in target_path.parent.iterdir() if p.is_dir() and not p.name.startswith((".", "__"))]
    for folder in search_dirs:
        candidate = folder / "models.py"
        if candidate.is_file() and candidate.resolve() != target_path.resolve():
            try:
                tree = ast.parse(candidate.read_text(encoding="utf-8", errors="ignore"))
                models.update(_extract_pydantic_models(tree))
            except SyntaxError:
                continue
    return models


def analyze_python_file(file_path_str: str) -> dict[str, Any]:
    target = Path(file_path_str)
    if not target.is_file():
        return {"error": f"File not found: {file_path_str}"}

    source = target.read_text(encoding="utf-8", errors="ignore")
    try:
        tree = ast.parse(source, filename=str(target))
    except SyntaxError as exc:
        return {"error": f"SyntaxError: {exc}"}

    fastapi_app_vars: list[str] = []
    fastmcp_vars: list[str] = []
    for node in tree.body:
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call):
            call_name = _unparse(node.value.func)
            if call_name in {"FastAPI", "APIRouter"} or call_name.endswith(".FastAPI"):
                for tgt in node.targets:
                    if isinstance(tgt, ast.Name):
                        fastapi_app_vars.append(tgt.id)
            if call_name == "FastMCP" or call_name.endswith(".FastMCP"):
                for tgt in node.targets:
                    if isinstance(tgt, ast.Name):
                        fastmcp_vars.append(tgt.id)

    models = _load_sibling_models(target)
    models.update(_extract_pydantic_models(tree))

    routes: list[dict[str, Any]] = []
    mcp_tools: list[dict[str, Any]] = []
    functions: list[dict[str, Any]] = []
    classes: list[dict[str, Any]] = []

    for node in tree.body:
        if isinstance(node, ast.ClassDef):
            methods = [
                {
                    "name": m.name,
                    "isAsync": isinstance(m, ast.AsyncFunctionDef),
                    "startLine": m.lineno,
                    "endLine": getattr(m, "end_lineno", m.lineno),
                    "args": [a.arg for a in m.args.args if a.arg != "self"],
                }
                for m in node.body
                if isinstance(m, (ast.FunctionDef, ast.AsyncFunctionDef)) and not m.name.startswith("_")
            ]
            classes.append(
                {
                    "name": node.name,
                    "bases": [_unparse(b) for b in node.bases],
                    "startLine": node.lineno,
                    "endLine": getattr(node, "end_lineno", node.lineno),
                    "methods": methods,
                }
            )
            continue

        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue

        start_line = node.lineno
        end_line = getattr(node, "end_lineno", node.lineno)
        is_async = isinstance(node, ast.AsyncFunctionDef)
        params = [
            {
                "name": a.arg,
                "type": _unparse(a.annotation),
                "hasDefault": False,
            }
            for a in node.args.args
        ]
        num_defaults = len(node.args.defaults)
        if num_defaults > 0:
            for p in params[-num_defaults:]:
                p["hasDefault"] = True

        route_info = None
        is_mcp_tool = False
        auth_required = False

        for dec in node.decorator_list:
            dec_text = _unparse(dec)
            if isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute):
                attr = dec.func.attr.lower()
                if attr in HTTP_DECORATORS and dec.args:
                    route_path = _const_str(dec.args[0]) or _unparse(dec.args[0])
                    if "require_api_key" in dec_text or "Security(" in dec_text or "verify_" in dec_text:
                        auth_required = True
                    for kw in dec.keywords:
                        if kw.arg == "dependencies" and ("require" in _unparse(kw.value) or "Security" in _unparse(kw.value)):
                            auth_required = True
                    route_info = {
                        "method": attr.upper(),
                        "path": route_path,
                        "funcName": node.name,
                        "isAsync": is_async,
                        "authRequired": auth_required,
                        "params": params,
                        "startLine": start_line,
                        "endLine": end_line,
                    }
                elif attr == "tool":
                    is_mcp_tool = True
            elif isinstance(dec, ast.Attribute) and dec.attr == "tool":
                is_mcp_tool = True

        for a in node.args.args + node.args.kwonlyargs:
            ann = _unparse(a.annotation)
            if "require_api_key" in ann or "Security(" in ann or ("Depends(" in ann and ("key" in ann.lower() or "auth" in ann.lower() or "token" in ann.lower())):
                auth_required = True
        for d_val in node.args.defaults + [d for d in node.args.kw_defaults if d is not None]:
            d_text = _unparse(d_val)
            if "require_api_key" in d_text or "Security(" in d_text or "Depends(" in d_text:
                if "key" in d_text.lower() or "token" in d_text.lower() or "auth" in d_text.lower():
                    auth_required = True

        if route_info is not None:
            route_info["authRequired"] = auth_required
            # Identify request body Pydantic model
            req_model = None
            for p in params:
                if p["type"] in models:
                    req_model = p["type"]
                    break
            route_info["requestModel"] = req_model
            routes.append(route_info)
        elif is_mcp_tool:
            mcp_tools.append(
                {
                    "name": node.name,
                    "isAsync": is_async,
                    "params": params,
                    "hasDocstring": ast.get_docstring(node) is not None,
                    "startLine": start_line,
                    "endLine": end_line,
                }
            )
        elif not node.name.startswith("_"):
            raises = []
            for sub in ast.walk(node):
                if isinstance(sub, ast.Raise) and sub.exc is not None:
                    raises.append(_unparse(sub.exc).split("(")[0])
            functions.append(
                {
                    "name": node.name,
                    "isAsync": is_async,
                    "params": params,
                    "returnType": _unparse(node.returns),
                    "raises": sorted(set(raises)),
                    "startLine": start_line,
                    "endLine": end_line,
                }
            )

    return {
        "fastapiApps": fastapi_app_vars,
        "fastmcpVars": fastmcp_vars,
        "models": models,
        "routes": routes,
        "mcpTools": mcp_tools,
        "functions": functions,
        "classes": classes,
    }


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Missing file path argument"}))
        sys.exit(1)
    print(json.dumps(analyze_python_file(sys.argv[1])))
