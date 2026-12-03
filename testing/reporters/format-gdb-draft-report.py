"""Layer 1: GDB Draft & Anara Research Verification Report Generator (Markdown & JSON)."""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
GDB_DRAFT_DIR = ROOT_DIR / "gdb-draft"
REPORTS_DIR = GDB_DRAFT_DIR / "reports"
JSON_RESULTS_PATH = REPORTS_DIR / "pytest-results.json"
MD_REPORT_PATH = REPORTS_DIR / "gdb-draft-verification-report.md"


def generate_gdb_draft_report() -> dict[str, Any]:
    if not JSON_RESULTS_PATH.exists():
        raise FileNotFoundError(f"Missing telemetry JSON at {JSON_RESULTS_PATH}")

    raw = json.loads(JSON_RESULTS_PATH.read_text(encoding="utf-8"))
    total = raw.get("numTotalTests", 0)
    passed = raw.get("numPassedTests", 0)
    failed = raw.get("numFailedTests", 0)
    skipped = raw.get("numSkippedTests", 0)
    pass_rate = round((passed / total) * 100) if total else 0
    suites = raw.get("testResults", [])

    failures = []
    for s in suites:
        for t in s.get("assertionResults", []):
            if t.get("status") == "failed":
                failures.append({
                    "suite": s.get("suite"),
                    "title": t.get("title"),
                    "message": t.get("failureMessage") or "Test failed",
                })

    report = {
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "durationMs": raw.get("durationMs", 0.0),
        "numTotalTestSuites": raw.get("numTotalTestSuites", len(suites)),
        "numTotalTests": total,
        "numPassedTests": passed,
        "numFailedTests": failed,
        "numSkippedTests": skipped,
        "passRate": pass_rate,
        "suites": [
            {
                "suite": s.get("suite"),
                "passed": sum(1 for t in s.get("assertionResults", []) if t.get("status") == "passed"),
                "failed": sum(1 for t in s.get("assertionResults", []) if t.get("status") == "failed"),
                "skipped": sum(1 for t in s.get("assertionResults", []) if t.get("status") == "skipped"),
                "total": len(s.get("assertionResults", [])),
                "status": s.get("status"),
            }
            for s in suites
        ],
        "failures": failures,
    }

    (REPORTS_DIR / "gdb-draft-verification-report.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    return report


def write_markdown(report: dict[str, Any]) -> str:
    dur_s = f"{(report['durationMs'] / 1000.0):.2f}s"
    badge = (
        f"🟢 **{report['passRate']}% PASSED**"
        if report["numFailedTests"] == 0
        else f"🟡 **{report['passRate']}% PASSED ({report['numFailedTests']} ISSUES NEED ATTENTION)**"
    )
    lines = [
        "# GDB Draft & Anara Research Verification Report\n",
        f"> **Generated:** `{report['generatedAt']}` | **Run Time:** `{dur_s}` | **Status:** {badge}\n",
        "## Executive Summary\n",
        "| Test Suites | Total Checks | Passed | Failed | Skipped | Pass Rate |",
        "| :---: | :---: | :---: | :---: | :---: | :---: |",
        f"| **{report['numTotalTestSuites']}** | **{report['numTotalTests']}** | **{report['numPassedTests']}** | **{report['numFailedTests']}** | **{report['numSkippedTests']}** | **{report['passRate']}%** |\n",
        "## Suite Breakdown\n",
        "| Suite File | Total | Passed | Failed | Skipped | Status |",
        "| :--- | :---: | :---: | :---: | :---: | :---: |",
    ]
    for s in report["suites"]:
        st = "🟢 Pass" if s["failed"] == 0 else "🔴 Fail"
        lines.append(f"| `{s['suite']}` | {s['total']} | {s['passed']} | {s['failed']} | {s['skipped']} | {st} |")

    if report["failures"]:
        lines.append("\n## Failed Checks Needing Attention\n")
        lines.append("| Suite | Check | Reason |")
        lines.append("| :--- | :--- | :--- |")
        for f in report["failures"]:
            msg = str(f["message"]).replace("|", "\\|").splitlines()[-1][:200]
            lines.append(f"| `{f['suite']}` | `{f['title']}` | {msg} |")

    md = "\n".join(lines) + "\n"
    MD_REPORT_PATH.write_text(md, encoding="utf-8")

    summary_path = os.environ.get("GITHUB_STEP_SUMMARY", "").strip()
    if summary_path:
        try:
            with open(summary_path, "a", encoding="utf-8") as fh:
                fh.write("\n" + md + "\n")
        except OSError:
            pass
    return md


if __name__ == "__main__":
    rep = generate_gdb_draft_report()
    print(write_markdown(rep))
