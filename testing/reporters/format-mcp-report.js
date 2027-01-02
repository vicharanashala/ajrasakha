import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');

const mcpDir = path.join(rootDir, 'mcp');
const mcpContainersDir = path.join(mcpDir, 'mcp_containers');
const reportsDir = path.join(mcpDir, 'reports');
const pytestJsonPath = path.join(reportsDir, 'pytest-results.json');

export const MCP_SERVER_SPECS = [
  {
    id: 'agmarknet-mcp',
    name: 'Agmarknet APMC Mandi Server',
    desc: 'Live APMC market arrivals, filter ID resolution, multi-page dynamic price discovery & retry/backoff resilience.',
    testPattern: /^(SC|EC)-AGM-/i,
  },
  {
    id: 'soil-health-mcp',
    name: 'Soil Health & Fertilizer MCP',
    desc: 'NPK + OC validation, Indic crop display extraction, fuzzy/ObjectId lookup & GraphQL district fallback.',
    testPattern: /^(SC|EC)-SOIL-/i,
  },
  {
    id: 'imd_weather',
    name: 'IMD Weather Observation MCP',
    desc: 'Haversine station selection, ISO3166/state sid resolution, district OBJ_ID lookup, TTL cache & bundle fault isolation.',
    testPattern: /^(SC|EC)-IMD-/i,
  },
  {
    id: 'weather',
    name: 'Live Weather Telemetry MCP',
    desc: 'Dual-API (OpenWeatherMap -> WeatherAPI) fallback, coordinate/unit validation, Geoapify geocoding & backoff.',
    testPattern: /^(SC|EC)-WTH-/i,
  },
  {
    id: 'pop_v2',
    name: 'PoP V2 Semantic & Chemical Guard',
    desc: 'CIBRC Excel registry compliance (banned blocking vs restricted flags), origin priority & metadata cache.',
    testPattern: /^(SC-POP-00[123]|EC-POP-)/i,
  },
  {
    id: 'pop',
    name: 'Package of Practices (PoP V1) MCP',
    desc: 'State-code normalization, DB state mapping & legacy PoP chemical compliance filtering.',
    testPattern: /^SC-POP-004$/i,
  },
  {
    id: 'reviewer_system',
    name: 'Reviewer Workbench System MCP',
    desc: 'Domain partitioning, Indic crop validation/correction, plural/compound variants, LLM relevance fallback & exact match.',
    testPattern: /^(SC|EC)-REV-/i,
  },
  {
    id: 'golden_dataset',
    name: 'Golden Dataset (GDB) MCP',
    desc: '20-state parity, crop case normalization, legacy/new Q&A text parsing & vector search threshold filtering.',
    testPattern: /^(SC|EC)-GD-/i,
  },
  {
    id: 'market',
    name: 'National Commodity Market (eNAM) MCP',
    desc: 'eNAM state alias/fuzzy matching, 7-day APMC/commodity lookback & structured 400/204 responses.',
    testPattern: /^(SC-MKT-001|EC-MKT-001)$/i,
  },
  {
    id: 'faq',
    name: 'Agricultural FAQ Retriever MCP',
    desc: 'Vector cosine similarity ranking, min_similarity/max_results clamping & DB disconnect resilience.',
    testPattern: /^(SC-FAQ-001|EC-FAQ-)/i,
  },
  {
    id: 'review-search-mcp',
    name: 'Peer Reviewer Search MCP',
    desc: 'Semantic review search, answer regex vs aiInitialAnswer fallback, short-answer filtering & author lookup.',
    testPattern: /^SC-FAQ-002$/i,
  },
  {
    id: 'other_markets',
    name: 'Unified Mandi & OSSC Markets MCP',
    desc: 'Aggregates data.gov.in, Spices Board, Azadpur APMC & OSSC crop varieties with date/price normalization.',
    testPattern: /^(SC-MKT-00[23]|EC-MKT-00[23456])$/i,
  },
  {
    id: 'container_protocol',
    name: 'Container, AST & FastMCP Protocol',
    desc: 'Validates all 11 Dockerfiles, Python AST across 50+ files, FastMCP tool registration & compose port parity.',
    testPattern: /^(SC|EC)-PROTO-/i,
  },
];

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeTrace(raw, maxLines = 16, maxLineLen = 220) {
  if (!raw) return '';
  let lines = String(raw).trim().split(/\r?\n/);
  if (lines.length > maxLines) {
    lines = lines.slice(-maxLines);
  }
  return lines
    .map((ln) => {
      const cleaned = ln.replace(/[A-Za-z]:\\Users\\[^\\]+\\/g, '<USER_HOME>\\');
      return cleaned.length > maxLineLen ? `${cleaned.slice(0, maxLineLen)} ... (truncated)` : cleaned;
    })
    .join('\n');
}

function extractCaseMeta(assertion) {
  const doc = (assertion.doc || '').trim();
  const title = assertion.title || '';
  const mDoc = doc.match(/^((?:SC|EC)-[A-Z0-9-]+)(?:\s*\[EDGE CASE\])?\s*:\s*(.+)$/i);
  if (mDoc) {
    const id = mDoc[1].toUpperCase();
    const kind = id.startsWith('EC-') || /\[EDGE CASE\]/i.test(doc) ? 'edge' : 'scenario';
    return { kind, id, description: mDoc[2].trim() };
  }
  const mFn = title.match(/^test_((?:sc|ec)_[a-z0-9]+_\d+)_(.+)$/i);
  if (mFn) {
    const id = mFn[1].toUpperCase().replace(/_/g, '-');
    const kind = id.startsWith('EC-') ? 'edge' : 'scenario';
    return { kind, id, description: doc || mFn[2].replace(/_/g, ' ') };
  }
  return { kind: 'unit', id: null, description: doc || title };
}

function deduceExpectedAndActual(assertion, meta) {
  const status = assertion.status;
  const duration = typeof assertion.durationMs === 'number' ? `${assertion.durationMs.toFixed(1)}ms` : 'instant';
  const expected = meta.description || assertion.title;

  if (status === 'failed') {
    const raw = assertion.failureDetails || assertion.failureMessage || 'Assertion failed';
    const msg = assertion.failureMessage || raw.split(/\r?\n/).pop() || 'Assertion failed';
    return {
      expected,
      actual: `Failed: ${msg}`,
      failureDetails: sanitizeTrace(raw),
    };
  }
  if (status === 'skipped') {
    return {
      expected,
      actual: `Skipped: ${assertion.failureMessage || 'Condition skipped'}`,
      failureDetails: '',
    };
  }
  return {
    expected,
    actual: `Verified in ${duration}`,
    failureDetails: '',
  };
}

function inspectContainers() {
  if (!fs.existsSync(mcpContainersDir)) return {};
  const entries = fs.readdirSync(mcpContainersDir).filter((f) =>
    fs.statSync(path.join(mcpContainersDir, f)).isDirectory()
  );
  const map = {};
  for (const c of entries) {
    const dir = path.join(mcpContainersDir, c);
    const hasDockerfile = fs.existsSync(path.join(dir, 'Dockerfile'));
    const pyFiles = fs.readdirSync(dir).filter((f) => f.endsWith('.py'));
    map[c] = {
      dockerfile: hasDockerfile ? 'Found' : 'Missing',
      pythonModules: pyFiles.length,
    };
  }
  return map;
}

export function generateMcpReport() {
  const raw = fs.existsSync(pytestJsonPath)
    ? JSON.parse(fs.readFileSync(pytestJsonPath, 'utf8'))
    : null;

  const containerInfo = inspectContainers();
  const executionDataMissing = raw === null;

  const report = {
    generatedAt: new Date().toISOString(),
    executionDataMissing,
    durationMs: raw?.durationMs ?? 0,
    numTotalTestSuites: raw?.numTotalTestSuites ?? 0,
    numPassedTestSuites: raw?.numPassedTestSuites ?? 0,
    numFailedTestSuites: raw?.numFailedTestSuites ?? 0,
    numTotalTests: raw?.numTotalTests ?? 0,
    numPassedTests: raw?.numPassedTests ?? 0,
    numFailedTests: raw?.numFailedTests ?? 0,
    numSkippedTests: raw?.numSkippedTests ?? 0,
    passRate: 0,
    totalServers: MCP_SERVER_SPECS.length,
    passed: 0,
    failed: 0,
    servers: [],
    scenarios: [],
    edgeCases: [],
    failedTests: [],
    allTestDetails: [],
    securityGuards: [],
  };

  if (report.numTotalTests > 0) {
    const executed = report.numTotalTests - report.numSkippedTests;
    const denom = executed > 0 ? executed : report.numTotalTests;
    report.passRate = Math.round((report.numPassedTests / denom) * 100);
  }

  for (const suiteEntry of raw?.testResults || []) {
    const suiteName = suiteEntry.suite || 'unknown';
    for (const assertion of suiteEntry.assertionResults || []) {
      const meta = extractCaseMeta(assertion);
      const { expected, actual, failureDetails } = deduceExpectedAndActual(assertion, meta);
      const statusBadge =
        assertion.status === 'passed' ? 'PASS' : assertion.status === 'skipped' ? 'SKIP' : 'FAIL';

      const rec = {
        suite: suiteName,
        title: assertion.title || '',
        doc: assertion.doc || '',
        caseId: meta.id,
        kind: meta.kind,
        status: statusBadge,
        durationMs: assertion.durationMs ?? 0,
        expected,
        actual,
        failureDetails,
      };
      report.allTestDetails.push(rec);

      if (statusBadge === 'FAIL') {
        report.failedTests.push(rec);
      }
      if (meta.kind === 'scenario' && meta.id) {
        report.scenarios.push(rec);
      } else if (meta.kind === 'edge' && meta.id) {
        report.edgeCases.push(rec);
      }
    }
  }

  for (const spec of MCP_SERVER_SPECS) {
    const matched = report.allTestDetails.filter(
      (t) =>
        spec.testPattern.test(t.suite) ||
        spec.testPattern.test(t.title) ||
        spec.testPattern.test(t.caseId || '')
    );
    const passedTests = matched.filter((t) => t.status === 'PASS').length;
    const failedTests = matched.filter((t) => t.status === 'FAIL').length;
    const skippedTests = matched.filter((t) => t.status === 'SKIP').length;
    const totalTests = matched.length;
    const scCount = matched.filter((t) => t.kind === 'scenario').length;
    const ecCount = matched.filter((t) => t.kind === 'edge').length;

    const cInfo = containerInfo[spec.id] || {
      dockerfile: spec.id === 'other_markets' || spec.id === 'container_protocol' ? 'N/A' : 'Missing',
      pythonModules: '-',
    };

    const isHealthy =
      !executionDataMissing &&
      totalTests > 0 &&
      failedTests === 0 &&
      (cInfo.dockerfile === 'Found' || cInfo.dockerfile === 'N/A');

    if (isHealthy) report.passed++;
    else report.failed++;

    report.servers.push({
      id: spec.id,
      name: spec.name,
      description: spec.desc,
      dockerfile: cInfo.dockerfile,
      pythonModules: cInfo.pythonModules,
      totalTests,
      passedTests,
      failedTests,
      skippedTests,
      scenariosCovered: scCount,
      edgeCasesCovered: ecCount,
      status: isHealthy ? 'PASS' : 'FAIL',
    });
  }

  const guardStatus = (pat) => {
    if (executionDataMissing) return 'UNVERIFIED';
    const relevant = report.allTestDetails.filter(
      (t) => pat.test(t.suite) || pat.test(t.title) || pat.test(t.caseId || '')
    );
    if (!relevant.length) return 'UNVERIFIED';
    return relevant.some((t) => t.status === 'FAIL') ? 'NEEDS REVIEW' : 'VERIFIED';
  };

  report.securityGuards = [
    {
      name: 'CIBRC Banned Chemical Screening',
      scope: 'pop & pop_v2 (chemical_guard.py)',
      rule: 'Blocks chunks containing banned pesticides via word-boundary Excel registry matching while flagging restricted ones.',
      status: guardStatus(/SC-POP-001|SC-POP-002|EC-POP-002|EC-PROTO-001/i),
    },
    {
      name: 'Mandatory Soil NPK/OC Validation & District Fallback',
      scope: 'soil-health-mcp',
      rule: 'Rejects incomplete soil test parameters and retries at state-level when GraphQL rejects invalid districts.',
      status: guardStatus(/EC-SOIL-001|EC-SOIL-002/i),
    },
    {
      name: 'Weather Coordinate & Fallback Gate',
      scope: 'weather & imd_weather',
      rule: 'Validates lat/lon bounds, rejects orphan coordinates, falls back OWM -> WeatherAPI, and isolates Nominatim outages.',
      status: guardStatus(/EC-WTH-001|SC-WTH-001|EC-IMD-001|EC-IMD-002/i),
    },
    {
      name: 'Reviewer Domain & Mandatory Crop Enforcement',
      scope: 'reviewer_system',
      rule: 'Enforces allowed agricultural domains, auto-sets crop=all for livestock/non-crop domains, and requires crop when crop-specific.',
      status: guardStatus(/EC-REV-001|SC-REV-001|SC-REV-003/i),
    },
    {
      name: 'HTTP Retry/Backoff vs Fast-Fail 4xx Isolation',
      scope: 'agmarknet-mcp & weather',
      rule: 'Retries transient 429/5xx/network errors with exponential backoff while fast-failing 4xx client errors.',
      status: guardStatus(/EC-AGM-002|EC-WTH-003/i),
    },
    {
      name: 'Vector Retrieval & Empty-Query Threshold Guard',
      scope: 'golden_dataset, faq & review-search-mcp',
      rule: 'Rejects empty queries, handles zero-norm vectors safely, and drops vector hits below similarity threshold.',
      status: guardStatus(/EC-GD-003|EC-FAQ-001|EC-POP-003/i),
    },
  ];

  fs.mkdirSync(reportsDir, { recursive: true });
  fs.writeFileSync(
    path.join(reportsDir, 'mcp-validation-report.json'),
    JSON.stringify(report, null, 2),
    'utf8'
  );
  writeMcpHtml(report, path.join(reportsDir, 'mcp-validation-report.html'));

  return report;
}

export function writeMcpMarkdown(report, outputPath) {
  const durS = (report.durationMs / 1000).toFixed(2);
  const scPassed = report.scenarios.filter((s) => s.status === 'PASS').length;
  const ecPassed = report.edgeCases.filter((e) => e.status === 'PASS').length;

  let gateBadge = '🟢 ALL MCP SERVERS & SCENARIOS VERIFIED (100% PASS)';
  if (report.executionDataMissing) {
    gateBadge = '🔴 NO PYTEST TELEMETRY FOUND (SUITE DID NOT RUN)';
  } else if (report.numFailedTests > 0 || report.failed > 0) {
    gateBadge = `🟡 ${report.passRate}% PASSED (${report.numFailedTests} CHECKS / ${report.failed} SERVERS NEED ATTENTION)`;
  }

  let md = `# Layer 1: Model Context Protocol (MCP) Server Validation Report\n\n`;
  md += `> **Generated:** \`${report.generatedAt}\` | **Run Time:** \`${durS}s\` | **Overall Status:** **${gateBadge}**\n\n`;

  md += `## Executive Summary\n\n`;
  md += `| MCP Areas Audited | Test Suites | Total Checks | Passed | Failed | Skipped | Scenarios | Edge Cases | Pass Rate |\n`;
  md += `| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |\n`;
  md += `| **${report.totalServers}** | **${report.numTotalTestSuites}** | **${report.numTotalTests}** | **${report.numPassedTests}** | **${report.numFailedTests}** | **${report.numSkippedTests}** | **${scPassed}/${report.scenarios.length}** | **${ecPassed}/${report.edgeCases.length}** | **${report.passRate}%** |\n\n`;

  if (report.failedTests.length > 0) {
    md += `## Failed Checks & Breaking Diagnostics\n\n`;
    for (const ft of report.failedTests) {
      md += `### ❌ \`${ft.suite}\` → \`${ft.title}\`\n`;
      md += `- **Expected:** ${ft.expected}\n`;
      md += `- **Actual:** ${ft.actual}\n`;
      if (ft.failureDetails) {
        md += `\n<details><summary>Developer Traceback</summary>\n\n\`\`\`text\n${ft.failureDetails}\n\`\`\`\n\n</details>\n\n`;
      }
    }
  }

  md += `## MCP Server & Capability Scorecard\n\n`;
  md += `| MCP Server Identifier | Service Name | Checks (P/F/T) | Scenarios | Edge Cases | Dockerfile | Status | Operational Capability |\n`;
  md += `| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |\n`;

  for (const s of report.servers) {
    const badge = s.status === 'PASS' ? '🟢 PASS' : '🔴 FAIL';
    md += `| \`${s.id}\` | **${s.name}** | ${s.passedTests}/${s.failedTests}/${s.totalTests} | ${s.scenariosCovered} | ${s.edgeCasesCovered} | ${s.dockerfile} | ${badge} | ${s.description} |\n`;
  }

  md += `\n## Real-World Agentic Scenarios (${scPassed}/${report.scenarios.length})\n\n`;
  md += `| ID | Suite | Expected Behavior | Observed Result | Status |\n`;
  md += `| :--- | :--- | :--- | :--- | :---: |\n`;
  for (const sc of report.scenarios) {
    const st = sc.status === 'PASS' ? '🟢 PASS' : sc.status === 'SKIP' ? '🟡 SKIP' : '🔴 FAIL';
    md += `| \`${sc.caseId}\` | \`${sc.suite}\` | ${sc.expected.replace(/\|/g, '\\|')} | ${sc.actual.replace(/\|/g, '\\|')} | ${st} |\n`;
  }

  md += `\n## Edge Cases & Resilience Matrix (${ecPassed}/${report.edgeCases.length})\n\n`;
  md += `| ID | Suite | Edge Case Condition | Observed Result | Status |\n`;
  md += `| :--- | :--- | :--- | :--- | :---: |\n`;
  for (const ec of report.edgeCases) {
    const st = ec.status === 'PASS' ? '🟢 PASS' : ec.status === 'SKIP' ? '🟡 SKIP' : '🔴 FAIL';
    md += `| \`${ec.caseId}\` | \`${ec.suite}\` | ${ec.expected.replace(/\|/g, '\\|')} | ${ec.actual.replace(/\|/g, '\\|')} | ${st} |\n`;
  }

  md += `\n## Safety, Boundary & Reliability Guardrails\n\n`;
  md += `| Guardrail | Scope | Rule | Status |\n`;
  md += `| :--- | :--- | :--- | :---: |\n`;
  for (const g of report.securityGuards) {
    const st = g.status === 'VERIFIED' ? '🟢 VERIFIED' : g.status === 'NEEDS REVIEW' ? '🔴 NEEDS REVIEW' : '🟡 UNVERIFIED';
    md += `| **${g.name}** | \`${g.scope}\` | ${g.rule} | ${st} |\n`;
  }

  md += `\n---\n*Report generated by Ajrasakha Layer 1 MCP Gatekeeper*\n`;

  if (outputPath) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, md, 'utf8');
  }

  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) {
    try {
      fs.appendFileSync(summaryFile, `\n${md}\n`, 'utf8');
    } catch {}
  }

  return md;
}

function writeMcpHtml(report, outputPath) {
  const durS = (report.durationMs / 1000).toFixed(2);
  const scPassed = report.scenarios.filter((s) => s.status === 'PASS').length;
  const ecPassed = report.edgeCases.filter((e) => e.status === 'PASS').length;
  const allGreen = !report.executionDataMissing && report.numFailedTests === 0 && report.failed === 0;

  let failuresHtml = '';
  if (report.failedTests.length > 0) {
    failuresHtml += `<div class="section-title"><span style="color:var(--danger)">🚨 Breaking Failures & Root Cause Analysis</span><span class="subtitle">${report.failedTests.length} Failed</span></div>`;
    for (const ft of report.failedTests) {
      failuresHtml += `<div class="failure-card">
        <div class="failure-title">❌ ${escapeHtml(ft.suite)} → ${escapeHtml(ft.title)}</div>
        <div><strong>🎯 Expected:</strong> ${escapeHtml(ft.expected)}</div>
        <div style="color:#fca5a5;margin-top:4px;"><strong>🔍 Actual:</strong> ${escapeHtml(ft.actual)}</div>
        ${ft.failureDetails ? `<div class="failure-box">${escapeHtml(ft.failureDetails)}</div>` : ''}
      </div>`;
    }
  }

  const serverRows = report.servers
    .map((s) => {
      const cls = s.status === 'PASS' ? 'status-pass' : 'status-fail';
      return `<tr data-status="${s.status}">
        <td><strong>${escapeHtml(s.id)}</strong><br><span class="subtitle">${escapeHtml(s.name)}</span></td>
        <td><strong>${s.passedTests}</strong> / ${s.failedTests} / ${s.totalTests}</td>
        <td><span class="code">${s.scenariosCovered}</span></td>
        <td><span class="code">${s.edgeCasesCovered}</span></td>
        <td><span class="code">${escapeHtml(s.dockerfile)}</span></td>
        <td><span class="status-tag ${cls}">${s.status === 'PASS' ? '✔ PASS' : '✖ FAIL'}</span></td>
        <td style="color:var(--text-muted)">${escapeHtml(s.description)}</td>
      </tr>`;
    })
    .join('\n');

  const renderCaseRows = (list) =>
    list
      .map((item) => {
        const cls = item.status === 'PASS' ? 'status-pass' : item.status === 'SKIP' ? 'status-warn' : 'status-fail';
        return `<tr data-status="${item.status}">
          <td><span class="code">${escapeHtml(item.caseId)}</span></td>
          <td style="color:var(--text-muted)">${escapeHtml(item.suite)}</td>
          <td>${escapeHtml(item.expected)}</td>
          <td class="${item.status === 'PASS' ? 'actual-text' : 'actual-fail-text'}">${escapeHtml(item.actual)}</td>
          <td><span class="status-tag ${cls}">${escapeHtml(item.status)}</span></td>
        </tr>`;
      })
      .join('\n');

  const guardRows = report.securityGuards
    .map((g) => {
      const cls = g.status === 'VERIFIED' ? 'status-pass' : g.status === 'NEEDS REVIEW' ? 'status-fail' : 'status-warn';
      return `<tr>
        <td><strong>${escapeHtml(g.name)}</strong></td>
        <td><span class="code">${escapeHtml(g.scope)}</span></td>
        <td>${escapeHtml(g.rule)}</td>
        <td><span class="status-tag ${cls}">${escapeHtml(g.status)}</span></td>
      </tr>`;
    })
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Ajrasakha Layer 1 MCP Validation Report</title>
  <style>
    :root { --bg:#0f172a; --card:#1e293b; --border:#334155; --text:#f8fafc; --text-muted:#94a3b8; --primary:#38bdf8; --success:#22c55e; --warning:#eab308; --danger:#ef4444; }
    * { box-sizing:border-box; margin:0; padding:0; }
    body { font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; background:var(--bg); color:var(--text); line-height:1.55; padding:32px 24px; }
    .container { max-width:1360px; margin:0 auto; }
    h1 { font-size:26px; background:linear-gradient(90deg,#38bdf8,#818cf8); -webkit-background-clip:text; -webkit-text-fill-color:transparent; margin-bottom:6px; }
    .subtitle { color:var(--text-muted); font-size:13px; }
    .kpi-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:14px; margin:20px 0 26px; }
    .kpi-card { background:var(--card); border:1px solid var(--border); border-radius:10px; padding:16px 18px; }
    .kpi-title { font-size:11px; text-transform:uppercase; letter-spacing:0.05em; color:var(--text-muted); margin-bottom:4px; }
    .kpi-value { font-size:24px; font-weight:700; }
    .kpi-badge { display:inline-block; padding:3px 10px; border-radius:999px; font-size:12px; font-weight:600; margin-top:6px; }
    .badge-pass { background:rgba(34,197,94,0.15); color:var(--success); border:1px solid rgba(34,197,94,0.3); }
    .badge-warn { background:rgba(239,68,68,0.15); color:var(--danger); border:1px solid rgba(239,68,68,0.3); }
    .section-title { font-size:18px; font-weight:600; margin:26px 0 12px; display:flex; align-items:center; justify-content:space-between; }
    .filter-bar { display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-bottom:16px; }
    .filter-btn { background:var(--card); color:var(--text); border:1px solid var(--border); padding:6px 14px; border-radius:8px; cursor:pointer; font-size:13px; }
    .filter-btn.active { border-color:var(--primary); color:var(--primary); font-weight:600; }
    .search-input { background:var(--card); color:var(--text); border:1px solid var(--border); padding:7px 12px; border-radius:8px; font-size:13px; min-width:260px; margin-left:auto; }
    .failure-card { background:rgba(239,68,68,0.08); border:1px solid rgba(239,68,68,0.35); border-radius:10px; padding:14px 16px; margin-bottom:12px; }
    .failure-title { color:#fca5a5; font-weight:700; margin-bottom:6px; }
    .failure-box { background:rgba(0,0,0,0.45); border-radius:6px; padding:10px 12px; margin-top:8px; font-family:ui-monospace,Menlo,monospace; font-size:12px; white-space:pre-wrap; color:#fecaca; overflow-x:auto; }
    table { width:100%; border-collapse:collapse; background:var(--card); border:1px solid var(--border); border-radius:10px; overflow:hidden; margin-bottom:24px; font-size:13px; }
    th, td { padding:11px 13px; text-align:left; border-bottom:1px solid var(--border); vertical-align:top; }
    th { background:rgba(51,65,85,0.5); font-size:11px; text-transform:uppercase; color:var(--text-muted); }
    .status-tag { display:inline-block; padding:3px 9px; border-radius:6px; font-size:11px; font-weight:600; white-space:nowrap; }
    .status-pass { background:rgba(34,197,94,0.15); color:var(--success); }
    .status-fail { background:rgba(239,68,68,0.15); color:var(--danger); }
    .status-warn { background:rgba(234,179,8,0.15); color:var(--warning); }
    .code { font-family:ui-monospace,Menlo,monospace; background:rgba(0,0,0,0.3); padding:2px 6px; border-radius:4px; font-size:11px; }
    .actual-text { color:#86efac; }
    .actual-fail-text { color:#fca5a5; }
    footer { text-align:center; color:var(--text-muted); font-size:12px; margin-top:30px; padding-top:16px; border-top:1px solid var(--border); }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>🔌 Ajrasakha Layer 1 — MCP Server Validation Report</h1>
      <p class="subtitle">Model Context Protocol Servers • Scenarios, Edge Cases & Protocol Guards • Generated ${escapeHtml(report.generatedAt)}</p>
    </header>
    <div class="kpi-grid">
      <div class="kpi-card"><div class="kpi-title">Overall Status</div><div class="kpi-value">${allGreen ? 'All Healthy' : 'Issues Detected'}</div><span class="kpi-badge ${allGreen ? 'badge-pass' : 'badge-warn'}">${report.passRate}% Checks Passed</span></div>
      <div class="kpi-card"><div class="kpi-title">MCP Areas Verified</div><div class="kpi-value">${report.passed}/${report.totalServers}</div><span class="subtitle">11 Containers + Markets + Protocol</span></div>
      <div class="kpi-card"><div class="kpi-title">Total Checks</div><div class="kpi-value">${report.numTotalTests}</div><span class="subtitle">${report.numPassedTests} passed • ${report.numFailedTests} failed • ${report.numSkippedTests} skipped</span></div>
      <div class="kpi-card"><div class="kpi-title">Scenarios</div><div class="kpi-value">${scPassed}/${report.scenarios.length}</div><span class="kpi-badge badge-pass">Agent Tool Flows</span></div>
      <div class="kpi-card"><div class="kpi-title">Edge Cases</div><div class="kpi-value">${ecPassed}/${report.edgeCases.length}</div><span class="kpi-badge badge-pass">Faults & Boundaries</span></div>
      <div class="kpi-card"><div class="kpi-title">Run Time</div><div class="kpi-value">${durS}s</div><span class="subtitle">${report.numTotalTestSuites} pytest suites</span></div>
    </div>
    ${failuresHtml}
    <div class="filter-bar">
      <button class="filter-btn active" onclick="filterRows('ALL', this)">Show All</button>
      <button class="filter-btn" onclick="filterRows('PASS', this)">Passed Only</button>
      <button class="filter-btn" onclick="filterRows('FAIL', this)">Failed Only</button>
      <input class="search-input" type="text" placeholder="Search servers, scenarios, edge cases..." oninput="searchRows(this.value)" />
    </div>
    <div class="section-title"><span>🛰️ MCP Servers & Capability Matrix</span><span class="subtitle">${report.servers.length} Areas</span></div>
    <table><thead><tr><th>MCP Server</th><th>P / F / T</th><th>Scenarios</th><th>Edge Cases</th><th>Dockerfile</th><th>Status</th><th>Operational Capability</th></tr></thead><tbody>${serverRows}</tbody></table>
    <div class="section-title"><span>🌾 Real-World Agentic Scenarios</span><span class="subtitle">${report.scenarios.length} Scenarios</span></div>
    <table><thead><tr><th>ID</th><th>Suite</th><th>Expected Behavior</th><th>Observed Result</th><th>Status</th></tr></thead><tbody>${renderCaseRows(report.scenarios)}</tbody></table>
    <div class="section-title"><span>🛡️ Edge Cases & Fault Resilience Matrix</span><span class="subtitle">${report.edgeCases.length} Edge Cases</span></div>
    <table><thead><tr><th>ID</th><th>Suite</th><th>Edge Case Condition</th><th>Observed Result</th><th>Status</th></tr></thead><tbody>${renderCaseRows(report.edgeCases)}</tbody></table>
    <div class="section-title"><span>🔒 Safety, Boundary & Reliability Guardrails</span><span class="subtitle">${report.securityGuards.length} Guardrails</span></div>
    <table><thead><tr><th>Guardrail</th><th>Scope</th><th>Safety Rule</th><th>Status</th></tr></thead><tbody>${guardRows}</tbody></table>
    <footer>Ajrasakha Enterprise Hybrid Agentic Testing Architecture • Layer 1 MCP Gatekeeper</footer>
  </div>
  <script>
    function filterRows(status, btn) {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      if (btn) btn.classList.add('active');
      document.querySelectorAll('tr[data-status]').forEach(tr => {
        tr.style.display = (status === 'ALL' || tr.dataset.status === status) ? '' : 'none';
      });
    }
    function searchRows(query) {
      const q = (query || '').trim().toLowerCase();
      document.querySelectorAll('tbody tr').forEach(tr => {
        tr.style.display = (!q || tr.innerText.toLowerCase().includes(q)) ? '' : 'none';
      });
    }
  </script>
</body>
</html>`;

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, html, 'utf8');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = generateMcpReport();
  const md = writeMcpMarkdown(report, path.join(reportsDir, 'mcp-validation-report.md'));
  console.log(md);
}
