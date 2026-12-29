"""Layer 1: GDB Draft & Anara Research Verification Report Generator (Markdown, JSON & HTML)."""

from __future__ import annotations

import html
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
HTML_REPORT_PATH = REPORTS_DIR / "gdb-draft-verification-report.html"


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


def write_html(report: dict[str, Any]) -> None:
    dur_s = f"{(report['durationMs'] / 1000.0):.2f}s"
    gate_pass = report["numFailedTests"] == 0
    banner_cls = "banner-pass" if gate_pass else "banner-fail"
    dot_cls = "dot-pass" if gate_pass else "dot-fail"
    banner_msg = (
        f"<strong>ALL GDB DRAFT CHECKS PASSED:</strong> {report['numPassedTests']}/{report['numTotalTests']} checks across {report['numTotalTestSuites']} suites passed ({report['numSkippedTests']} skipped)."
        if gate_pass
        else f"<strong>ISSUES DETECTED:</strong> {report['numFailedTests']} check(s) failed out of {report['numTotalTests']} ({report['passRate']}% pass rate)."
    )

    failure_cards = ""
    if report["failures"]:
        cards = []
        for f in report["failures"]:
            reason = str(f["message"]).strip().splitlines()[-1][:400]
            cards.append(
                f'<div class="failure-card"><div class="failure-title">{html.escape(str(f["suite"]))} → {html.escape(str(f["title"]))}</div>'
                f'<div class="failure-box">{html.escape(reason)}</div></div>'
            )
        failure_cards = (
            f'<div class="section-head"><h2 class="danger-heading">Failed Checks Needing Attention</h2>'
            f'<span class="section-meta">{len(report["failures"])} item(s)</span></div>'
            f'<div class="failures-list">{"".join(cards)}</div>'
        )

    suite_rows = []
    for s in report["suites"]:
        ok = s["failed"] == 0
        row_status = "pass" if ok else "fail"
        pct = round((s["passed"] / s["total"]) * 100) if s["total"] else 100
        fill_cls = "fill-pass" if ok else ("fill-warn" if pct >= 80 else "fill-fail")
        badge = '<span class="badge pass">PASS</span>' if ok else '<span class="badge fail">FAIL</span>'
        suite_rows.append(
            f'<tr data-filterable="1" data-status="{row_status}">'
            f'<td><code>{html.escape(str(s["suite"]))}</code></td>'
            f'<td>{s["total"]}</td><td>{s["passed"]}</td><td>{s["failed"]}</td><td>{s["skipped"]}</td>'
            f'<td><div class="progress-cell"><div class="progress-track"><div class="progress-fill {fill_cls}" style="width:{pct}%"></div></div><span class="progress-pct">{pct}%</span></div></td>'
            f'<td>{badge}</td></tr>'
        )

    doc = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Layer 1: GDB Draft &amp; Anara Research Verification Report</title>
<style>
  :root {{ --bg:#0b1120; --card:#1e293b; --border:#334155; --text:#f8fafc; --muted:#94a3b8; --primary:#38bdf8; --success:#22c55e; --warning:#eab308; --danger:#ef4444; }}
  * {{ box-sizing:border-box; margin:0; padding:0; }}
  body {{ font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:radial-gradient(circle at top right,rgba(56,189,248,0.08),transparent 36%),var(--bg); color:var(--text); padding:32px 20px 48px; line-height:1.55; font-variant-numeric:tabular-nums; }}
  .container {{ max-width:1360px; margin:0 auto; }}
  header {{ background:linear-gradient(135deg,rgba(30,41,59,0.9),rgba(15,23,42,0.95)); border:1px solid var(--border); border-radius:14px; padding:24px 28px; margin-bottom:22px; box-shadow:0 12px 32px rgba(0,0,0,0.25); }}
  .layer-pill {{ display:inline-block; font-size:11px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; color:var(--primary); background:rgba(56,189,248,0.12); border:1px solid rgba(56,189,248,0.3); padding:3px 10px; border-radius:999px; margin-bottom:10px; }}
  h1 {{ font-size:26px; font-weight:800; background:linear-gradient(90deg,#f8fafc,#38bdf8 60%,#818cf8); -webkit-background-clip:text; -webkit-text-fill-color:transparent; margin-bottom:6px; }}
  .subtitle {{ color:var(--muted); font-size:13px; }}
  .summary-banner {{ display:flex; align-items:center; gap:12px; padding:14px 18px; border-radius:10px; margin-bottom:22px; font-size:14px; }}
  .banner-pass {{ background:rgba(34,197,94,0.1); border:1px solid rgba(34,197,94,0.35); color:#dcfce7; }}
  .banner-fail {{ background:rgba(239,68,68,0.1); border:1px solid rgba(239,68,68,0.35); color:#fee2e2; }}
  .banner-dot {{ width:10px; height:10px; border-radius:50%; flex-shrink:0; }}
  .dot-pass {{ background:var(--success); box-shadow:0 0 10px var(--success); }}
  .dot-fail {{ background:var(--danger); box-shadow:0 0 10px var(--danger); }}
  .kpi-grid {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(195px,1fr)); gap:14px; margin-bottom:26px; }}
  .kpi-card {{ background:var(--card); border:1px solid var(--border); border-radius:12px; padding:18px 20px; box-shadow:0 6px 18px rgba(0,0,0,0.18); }}
  .kpi-title {{ font-size:11px; text-transform:uppercase; letter-spacing:0.06em; color:var(--muted); margin-bottom:6px; }}
  .kpi-value {{ font-size:26px; font-weight:800; color:#fff; }}
  .kpi-sub {{ font-size:12px; color:var(--muted); margin-top:6px; }}
  .kpi-badge {{ display:inline-block; padding:3px 10px; border-radius:999px; font-size:11px; font-weight:700; margin-top:8px; }}
  .badge-pass {{ background:rgba(34,197,94,0.16); color:#86efac; border:1px solid rgba(34,197,94,0.35); }}
  .badge-warn {{ background:rgba(234,179,8,0.16); color:#fde047; border:1px solid rgba(234,179,8,0.35); }}
  .badge-fail {{ background:rgba(239,68,68,0.16); color:#fca5a5; border:1px solid rgba(239,68,68,0.35); }}
  .section-head {{ display:flex; align-items:center; justify-content:space-between; margin:28px 0 12px; }}
  h2 {{ font-size:17px; font-weight:700; color:#f1f5f9; }}
  .danger-heading {{ color:#fca5a5; }}
  .section-meta {{ font-size:12px; color:var(--muted); }}
  .filter-bar {{ display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin:18px 0 6px; }}
  .filter-btn {{ background:var(--card); color:var(--text); border:1px solid var(--border); padding:7px 14px; border-radius:8px; cursor:pointer; font-size:12px; font-weight:600; }}
  .filter-btn.active {{ background:rgba(56,189,248,0.14); border-color:var(--primary); color:var(--primary); }}
  .search-input {{ background:var(--card); color:var(--text); border:1px solid var(--border); padding:7px 14px; border-radius:8px; font-size:13px; min-width:260px; margin-left:auto; outline:none; }}
  .failures-list {{ display:flex; flex-direction:column; gap:10px; margin-bottom:24px; }}
  .failure-card {{ background:rgba(239,68,68,0.08); border:1px solid rgba(239,68,68,0.38); border-radius:10px; padding:14px 16px; }}
  .failure-title {{ color:#fca5a5; font-weight:700; font-size:14px; margin-bottom:6px; }}
  .failure-box {{ background:rgba(0,0,0,0.45); border-radius:6px; padding:10px 12px; font-family:ui-monospace,Menlo,monospace; font-size:12px; white-space:pre-wrap; color:#fecaca; overflow-x:auto; }}
  .table-wrap {{ width:100%; overflow-x:auto; background:var(--card); border:1px solid var(--border); border-radius:12px; box-shadow:0 6px 20px rgba(0,0,0,0.18); margin-bottom:24px; }}
  table {{ width:100%; border-collapse:collapse; font-size:13px; }}
  th, td {{ padding:11px 14px; border-bottom:1px solid var(--border); text-align:left; }}
  th {{ background:rgba(15,23,42,0.85); color:var(--muted); font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.05em; }}
  tr:last-child td {{ border-bottom:none; }}
  tr:hover td {{ background:rgba(255,255,255,0.025); }}
  code {{ font-family:ui-monospace,Menlo,monospace; background:rgba(15,23,42,0.85); border:1px solid rgba(51,65,85,0.7); padding:2px 7px; border-radius:5px; color:#93c5fd; font-size:12px; }}
  .badge {{ display:inline-flex; padding:3px 9px; border-radius:999px; font-size:11px; font-weight:700; }}
  .badge.pass {{ background:rgba(34,197,94,0.16); color:#86efac; border:1px solid rgba(34,197,94,0.3); }}
  .badge.fail {{ background:rgba(239,68,68,0.16); color:#fca5a5; border:1px solid rgba(239,68,68,0.3); }}
  .progress-cell {{ display:flex; align-items:center; gap:10px; min-width:140px; }}
  .progress-track {{ flex:1; height:7px; background:rgba(15,23,42,0.9); border-radius:999px; overflow:hidden; border:1px solid rgba(51,65,85,0.8); }}
  .progress-fill {{ height:100%; border-radius:999px; }}
  .fill-pass {{ background:linear-gradient(90deg,#16a34a,#4ade80); }}
  .fill-warn {{ background:linear-gradient(90deg,#ca8a04,#facc15); }}
  .fill-fail {{ background:linear-gradient(90deg,#dc2626,#f87171); }}
  .progress-pct {{ font-size:12px; font-weight:700; color:#e2e8f0; min-width:36px; text-align:right; }}
  footer {{ text-align:center; color:var(--muted); font-size:12px; margin-top:32px; padding-top:18px; border-top:1px solid var(--border); }}
</style>
</head>
<body>
  <div class="container">
    <header>
      <div class="layer-pill">Layer 1 • GDB Draft &amp; Anara Research</div>
      <h1>GDB Draft &amp; Anara Research Verification Report</h1>
      <p class="subtitle">Anara Agent, Draft Synthesis, PoP Client &amp; Local Library Index • Generated {html.escape(report['generatedAt'])}</p>
    </header>
    <div class="summary-banner {banner_cls}"><span class="banner-dot {dot_cls}"></span><div>{banner_msg}</div></div>
    <div class="kpi-grid">
      <div class="kpi-card"><div class="kpi-title">Gate Status</div><div class="kpi-value">{'PASSED' if gate_pass else 'FAILED'}</div><span class="kpi-badge {'badge-pass' if gate_pass else 'badge-fail'}">{report['passRate']}% Pass Rate</span></div>
      <div class="kpi-card"><div class="kpi-title">Total Checks</div><div class="kpi-value">{report['numTotalTests']}</div><div class="kpi-sub">{report['numPassedTests']} passed • {report['numFailedTests']} failed</div></div>
      <div class="kpi-card"><div class="kpi-title">Skipped</div><div class="kpi-value">{report['numSkippedTests']}</div><span class="kpi-badge badge-warn">Env-Gated</span></div>
      <div class="kpi-card"><div class="kpi-title">Test Suites</div><div class="kpi-value">{report['numTotalTestSuites']}</div><div class="kpi-sub">Pytest + FastAPI TestClient</div></div>
      <div class="kpi-card"><div class="kpi-title">Execution Time</div><div class="kpi-value">{dur_s}</div><div class="kpi-sub">Isolated Unit &amp; Reliability</div></div>
    </div>
    {failure_cards}
    <div class="filter-bar">
      <button type="button" class="filter-btn active" data-filter="all">Show All</button>
      <button type="button" class="filter-btn" data-filter="pass">Passed Only</button>
      <button type="button" class="filter-btn" data-filter="fail">Failures Only</button>
      <input id="reportSearch" class="search-input" type="text" placeholder="Filter suite files..." />
    </div>
    <div class="section-head"><h2>Suite Breakdown</h2><span class="section-meta">{len(report['suites'])} Suites</span></div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Suite File</th><th>Total</th><th>Passed</th><th>Failed</th><th>Skipped</th><th>Pass Rate</th><th>Status</th></tr></thead>
        <tbody>{''.join(suite_rows)}</tbody>
      </table>
    </div>
    <footer>Generated by Ajrasakha Layer 1 GDB Draft &amp; Anara Research Gatekeeper</footer>
  </div>
  <script>
  (function(){{
    var active='all',q='';
    var btns=document.querySelectorAll('.filter-btn'),inp=document.getElementById('reportSearch');
    function apply(){{
      var rows=document.querySelectorAll('tr[data-filterable="1"]');
      for(var i=0;i<rows.length;i++){{
        var st=rows[i].getAttribute('data-status')||'pass',txt=(rows[i].textContent||'').toLowerCase();
        rows[i].style.display=((active==='all'||st===active)&&(!q||txt.indexOf(q)!==-1))?'':'none';
      }}
    }}
    for(var i=0;i<btns.length;i++){{btns[i].addEventListener('click',function(){{for(var j=0;j<btns.length;j++)btns[j].classList.remove('active');this.classList.add('active');active=this.getAttribute('data-filter')||'all';apply();}});}}
    if(inp){{inp.addEventListener('input',function(){{q=(this.value||'').trim().toLowerCase();apply();}});}}
  }})();
  </script>
</body>
</html>"""
    HTML_REPORT_PATH.write_text(doc, encoding="utf-8")


if __name__ == "__main__":
    rep = generate_gdb_draft_report()
    write_html(rep)
    print(write_markdown(rep))
