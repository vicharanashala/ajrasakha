"""Pytest plugin to emit structured JSON telemetry (similar to Vitest JSON output) for Layer 1 AI reporting."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any


_SESSION_START: float = 0.0
_RECORDS: dict[str, dict[str, Any]] = {}
_COLLECTION_ERRORS: list[dict[str, Any]] = []


def pytest_sessionstart(session) -> None:
    global _SESSION_START
    _SESSION_START = time.monotonic()
    _RECORDS.clear()
    _COLLECTION_ERRORS.clear()


def _extract_doc(item) -> str:
    obj = getattr(item, "obj", None)
    doc = getattr(obj, "__doc__", None) if obj is not None else None
    if not doc:
        return ""
    first_line = doc.strip().splitlines()[0].strip()
    return first_line


def pytest_collection_modifyitems(session, config, items) -> None:
    for item in items:
        fspath = str(getattr(item, "path", getattr(item, "fspath", "")))
        suite = Path(fspath).name if fspath else "unknown"
        _RECORDS[item.nodeid] = {
            "nodeid": item.nodeid,
            "suite": suite,
            "suitePath": fspath,
            "title": item.name,
            "doc": _extract_doc(item),
            "status": "unknown",
            "durationMs": 0.0,
            "failureMessage": None,
            "failureDetails": None,
        }


def pytest_collectreport(report) -> None:
    if report.failed:
        fspath = str(getattr(report, "fspath", getattr(report, "nodeid", "unknown")))
        suite = Path(fspath).name if fspath else "unknown"
        longrepr = str(getattr(report, "longreprtext", None) or getattr(report, "longrepr", "") or "")
        first_line = longrepr.splitlines()[-1].strip() if longrepr.strip() else "Collection / import error"
        _COLLECTION_ERRORS.append({
            "nodeid": report.nodeid,
            "suite": suite,
            "suitePath": fspath,
            "title": f"Suite Collection Failure ({suite})",
            "doc": f"Collection failure in {suite}",
            "status": "failed",
            "durationMs": round(float(getattr(report, "duration", 0.0)) * 1000.0, 2),
            "failureMessage": first_line,
            "failureDetails": longrepr,
        })


def pytest_runtest_logreport(report) -> None:
    rec = _RECORDS.get(report.nodeid)
    if rec is None:
        suite = Path(report.nodeid.split("::")[0]).name if "::" in report.nodeid else "unknown"
        rec = {
            "nodeid": report.nodeid,
            "suite": suite,
            "suitePath": report.nodeid.split("::")[0],
            "title": report.nodeid.split("::")[-1],
            "doc": "",
            "status": "unknown",
            "durationMs": 0.0,
            "failureMessage": None,
            "failureDetails": None,
        }
        _RECORDS[report.nodeid] = rec

    rec["durationMs"] = round(rec["durationMs"] + float(getattr(report, "duration", 0.0)) * 1000.0, 2)

    if report.when == "setup":
        if report.failed:
            rec["status"] = "failed"
            longrepr = str(getattr(report, "longreprtext", "") or "")
            rec["failureDetails"] = longrepr
            rec["failureMessage"] = _short_failure_message(longrepr)
        elif report.skipped:
            rec["status"] = "skipped"
            rec["failureMessage"] = _short_skip_reason(report)
    elif report.when == "call":
        if report.failed:
            rec["status"] = "failed"
            longrepr = str(getattr(report, "longreprtext", "") or "")
            rec["failureDetails"] = longrepr
            rec["failureMessage"] = _short_failure_message(longrepr)
        elif report.skipped:
            rec["status"] = "skipped"
            rec["failureMessage"] = _short_skip_reason(report)
        else:
            if rec["status"] == "unknown":
                rec["status"] = "passed"
    elif report.when == "teardown" and report.failed and rec["status"] != "failed":
        rec["status"] = "failed"
        longrepr = str(getattr(report, "longreprtext", "") or "")
        rec["failureDetails"] = longrepr
        rec["failureMessage"] = _short_failure_message(longrepr)


def _short_failure_message(longrepr: str) -> str:
    for line in longrepr.splitlines():
        s = line.strip()
        if s.startswith("E   "):
            return s[4:].strip()
    lines = [ln.strip() for ln in longrepr.splitlines() if ln.strip()]
    return lines[-1] if lines else "Assertion failed"


def _short_skip_reason(report) -> str:
    longrepr = getattr(report, "longrepr", None)
    if isinstance(longrepr, tuple) and len(longrepr) >= 3:
        return str(longrepr[2])
    return str(longrepr or "Skipped")


def pytest_sessionfinish(session, exitstatus) -> None:
    out_env = os.environ.get("PYTEST_JSON_OUTPUT", "").strip()
    if out_env:
        out_path = Path(out_env)
    else:
        root = Path(str(session.config.rootpath))
        out_path = root / "reports" / "pytest-results.json"

    out_path.parent.mkdir(parents=True, exist_ok=True)
    all_tests = [r for r in _RECORDS.values() if r["status"] != "unknown"] + _COLLECTION_ERRORS

    suites_map: dict[str, list[dict[str, Any]]] = {}
    for rec in all_tests:
        suites_map.setdefault(rec["suite"], []).append(rec)

    num_total = len(all_tests)
    num_passed = sum(1 for r in all_tests if r["status"] == "passed")
    num_failed = sum(1 for r in all_tests if r["status"] == "failed")
    num_skipped = sum(1 for r in all_tests if r["status"] == "skipped")

    num_total_suites = len(suites_map)
    num_failed_suites = sum(1 for tests in suites_map.values() if any(t["status"] == "failed" for t in tests))
    num_passed_suites = num_total_suites - num_failed_suites

    payload = {
        "success": exitstatus == 0 and num_failed == 0,
        "exitStatus": exitstatus,
        "durationMs": round((time.monotonic() - _SESSION_START) * 1000.0, 2),
        "numTotalTestSuites": num_total_suites,
        "numPassedTestSuites": num_passed_suites,
        "numFailedTestSuites": num_failed_suites,
        "numTotalTests": num_total,
        "numPassedTests": num_passed,
        "numFailedTests": num_failed,
        "numSkippedTests": num_skipped,
        "testResults": [
            {
                "suite": suite,
                "status": "failed" if any(t["status"] == "failed" for t in tests) else "passed",
                "assertionResults": tests,
            }
            for suite, tests in sorted(suites_map.items())
        ],
    }
    out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
