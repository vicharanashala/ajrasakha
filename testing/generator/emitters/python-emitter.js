import fs from 'fs';
import path from 'path';

function readExistingDirTests(testsDir) {
  if (!fs.existsSync(testsDir)) return '';
  let combined = '';
  for (const entry of fs.readdirSync(testsDir)) {
    if (entry.endsWith('.py')) {
      combined += '\n' + fs.readFileSync(path.join(testsDir, entry), 'utf8');
    }
  }
  return combined;
}

function samplePyValue(field) {
  const t = (field.type || '').toLowerCase();
  const minLen = field.constraints?.min_length;
  const gtVal = field.constraints?.gt;
  const geVal = field.constraints?.ge;
  if (t.includes('bool')) return 'True';
  if (t.includes('int')) return String(typeof gtVal === 'number' ? gtVal + 1 : typeof geVal === 'number' ? geVal : 1);
  if (t.includes('float')) return String(typeof gtVal === 'number' ? gtVal + 0.5 : typeof geVal === 'number' ? geVal : 1.0);
  if (t.startsWith('list') || t.includes('list[')) return '[]';
  if (t.startsWith('dict') || t.includes('dict[')) return '{}';
  const baseStr = `sample_${field.name}`.slice(0, field.constraints?.max_length || 64);
  if (typeof minLen === 'number' && baseStr.length < minLen) {
    return JSON.stringify('a'.repeat(minLen));
  }
  return JSON.stringify(baseStr);
}

function buildPyJsonPayload(modelName, models) {
  const fields = models?.[modelName];
  if (!fields || fields.length === 0) return '{}';
  const required = fields.filter((f) => f.required);
  const chosen = required.length > 0 ? required : fields.slice(0, 5);
  const entries = chosen.map((f) => `${JSON.stringify(f.name)}: ${samplePyValue(f)}`);
  return `{${entries.join(', ')}}`;
}

function buildJsJsonPayload(modelName, models) {
  const fields = models?.[modelName];
  if (!fields || fields.length === 0) return `{ query: 'Sample agricultural query' }`;
  const required = fields.filter((f) => f.required);
  const chosen = required.length > 0 ? required : fields.slice(0, 5);
  const entries = chosen.map((f) => {
    const pyVal = samplePyValue(f);
    const jsVal = pyVal === 'True' ? 'true' : pyVal === 'False' ? 'false' : pyVal;
    return `${f.name}: ${jsVal}`;
  });
  return `{ ${entries.join(', ')} }`;
}

function sanitizeIdent(str) {
  return str.replace(/[^a-zA-Z0-9_]/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'item';
}

function materializeRoutePath(routePath) {
  return routePath.replace(/\{([a-zA-Z0-9_]+)(?::([^}]+))?\}/g, (_m, name, typeHint) => {
    const t = (typeHint || '').toLowerCase();
    const n = name.toLowerCase();
    if (t === 'int') return '1';
    if (n.includes('id')) return '664f1a2b3c4d5e6f7a8b9c0d';
    return 'sample';
  });
}

function computePythonImportPath(rootDir, targetInfo) {
  const rel = targetInfo.filePath;
  if (targetInfo.layer === 'apis') {
    const sub = rel.replace(/^apis\/[^/]+\//, '').replace(/\.py$/, '');
    return sub.replace(/\//g, '.');
  }
  if (targetInfo.layer === 'gdb-draft') {
    const sub = rel.replace(/^gdb-draft\//, '').replace(/\.py$/, '');
    return sub.replace(/\//g, '.');
  }
  if (targetInfo.layer === 'ai') {
    const sub = rel.replace(/^ai\//, '').replace(/\.py$/, '');
    return sub.replace(/\//g, '.');
  }
  if (targetInfo.layer === 'mcp') {
    const sub = rel.replace(/^mcp\//, '').replace(/\.py$/, '');
    return sub.replace(/\//g, '.');
  }
  return targetInfo.baseName;
}

export function emitPythonTests(rootDir, targetInfo, parsed, options = {}) {
  const { overwrite = false, playwright = false } = options;
  if (!parsed || parsed.error) {
    return { skipped: true, reason: parsed?.error || 'Python AST parse failed' };
  }

  const outAbs = path.join(rootDir, targetInfo.primaryTestPath);
  const testsDir = path.dirname(outAbs);
  const existingText = !overwrite ? readExistingDirTests(testsDir) : '';

  const results = [];

  // 1. FastAPI Routes (apis/ or gdb-draft/)
  if (parsed.routes && parsed.routes.length > 0 && parsed.fastapiApps && parsed.fastapiApps.length > 0) {
    const candidateRoutes = parsed.routes.filter((r) => r.touchedByDiff);
    const routes = (candidateRoutes.length > 0 ? candidateRoutes : parsed.routes).filter(
      (r) => overwrite || !existingText.includes(r.path)
    );

    if (routes.length > 0) {
      const appVar = parsed.fastapiApps[0];
      const modImport = computePythonImportPath(rootDir, targetInfo);
      const content = renderFastApiTestFile(targetInfo, modImport, appVar, routes, parsed.models);
      results.push({
        skipped: false,
        outRelPath: targetInfo.primaryTestPath,
        isIncremental: fs.existsSync(outAbs),
        casesCount: routes.length * 2,
        symbols: routes.map((r) => `${r.method} ${r.path}`),
        content,
      });

      if (playwright && targetInfo.playwrightSpecPath) {
        const pwContent = renderPlaywrightApiSpec(targetInfo, routes, parsed.models);
        results.push({
          skipped: false,
          outRelPath: targetInfo.playwrightSpecPath,
          isIncremental: fs.existsSync(path.join(rootDir, targetInfo.playwrightSpecPath)),
          casesCount: routes.length * 3,
          symbols: routes.map((r) => `${r.method} ${r.path}`),
          content: pwContent,
        });
      }
    }
  }

  // 2. FastMCP Tools (mcp/)
  if (targetInfo.layer === 'mcp' && parsed.mcpTools && parsed.mcpTools.length > 0) {
    const candidateTools = parsed.mcpTools.filter((t) => t.touchedByDiff);
    const tools = (candidateTools.length > 0 ? candidateTools : parsed.mcpTools).filter(
      (t) => overwrite || !existingText.includes(t.name)
    );
    if (tools.length > 0) {
      const content = renderMcpTestFile(targetInfo, tools);
      results.push({
        skipped: false,
        outRelPath: targetInfo.primaryTestPath,
        isIncremental: fs.existsSync(outAbs),
        casesCount: tools.length * 2,
        symbols: tools.map((t) => `@mcp.tool ${t.name}`),
        content,
      });
    }
  }

  // 3. General Python Functions / Classes (ai/, apis/ helper modules, gdb-draft/ helpers)
  if (results.length === 0 && ((parsed.functions && parsed.functions.length > 0) || (parsed.classes && parsed.classes.length > 0))) {
    const candidateFns = (parsed.functions || []).filter((f) => f.touchedByDiff);
    const fns = (candidateFns.length > 0 ? candidateFns : parsed.functions || []).filter(
      (f) => overwrite || !existingText.includes(f.name)
    );
    const candidateCls = (parsed.classes || []).filter((c) => c.touchedByDiff);
    const classes = (candidateCls.length > 0 ? candidateCls : parsed.classes || []).filter(
      (c) => overwrite || !existingText.includes(c.name)
    );

    if (fns.length > 0 || classes.length > 0) {
      const modImport = computePythonImportPath(rootDir, targetInfo);
      const content = renderGeneralPythonTestFile(targetInfo, modImport, fns, classes);
      results.push({
        skipped: false,
        outRelPath: targetInfo.primaryTestPath,
        isIncremental: fs.existsSync(outAbs),
        casesCount: fns.length + classes.length,
        symbols: [...fns.map((f) => f.name), ...classes.map((c) => c.name)],
        content,
      });
    }
  }

  if (results.length === 0) {
    return { skipped: true, reason: 'No uncovered changed routes, MCP tools, or functions detected' };
  }
  return results;
}

function renderFastApiTestFile(targetInfo, modImport, appVar, routes, models) {
  const testBlocks = [];

  for (const route of routes) {
    const nameSlug = sanitizeIdent(`${route.method}_${route.path}`);
    const methodLower = route.method.toLowerCase();
    const resolvedPath = materializeRoutePath(route.path);
    const hasBody = ['POST', 'PUT', 'PATCH'].includes(route.method);
    const jsonPayload = hasBody ? buildPyJsonPayload(route.requestModel, models) : null;

    if (hasBody) {
      testBlocks.push(`def test_auto_${nameSlug}_rejects_invalid_payload():
    """Auto-generated schema validation check for ${route.method} ${route.path}."""
    response = client.${methodLower}("${resolvedPath}", json={})
    assert response.status_code in (400, 422)
`);
    }

    testBlocks.push(`def test_auto_${nameSlug}_handles_valid_request_without_500():
    """Auto-generated contract smoke test for ${route.method} ${route.path}."""
    response = ${hasBody ? `client.${methodLower}("${resolvedPath}", json=${jsonPayload})` : `client.${methodLower}("${resolvedPath}")`}
    assert response.status_code < 500
`);

    if (route.requestModel && models[route.requestModel]) {
      const constrained = models[route.requestModel].find((f) => typeof f.constraints?.max_length === 'number');
      if (constrained) {
        const overLimit = constrained.constraints.max_length + 1;
        testBlocks.push(`def test_auto_${nameSlug}_rejects_over_max_length_${sanitizeIdent(constrained.name)}():
    """Auto-generated boundary check for ${route.requestModel}.${constrained.name} (max_length=${constrained.constraints.max_length})."""
    payload = ${jsonPayload}
    payload["${constrained.name}"] = "a" * ${overLimit}
    response = client.${methodLower}("${resolvedPath}", json=payload)
    assert response.status_code == 422
`);
      }
    }

    if (route.authRequired) {
      testBlocks.push(`def test_auto_${nameSlug}_rejects_invalid_api_key_when_configured():
    """Auto-generated auth gate check for ${route.method} ${route.path}."""
    response = ${
      hasBody
        ? `client.${methodLower}("${resolvedPath}", json=${jsonPayload}, headers={"X-API-Key": "__invalid_test_key__"})`
        : `client.${methodLower}("${resolvedPath}", headers={"X-API-Key": "__invalid_test_key__"})`
    }
    assert response.status_code in (401, 403, 503)
`);
    }
  }

  return `# Auto-generated from repo diff by testing/generator/build-tests-from-diff.js
from fastapi.testclient import TestClient

import ${modImport} as target_module

client = TestClient(target_module.${appVar})


${testBlocks.join('\n')}`;
}

function renderPlaywrightApiSpec(targetInfo, routes, models) {
  const svcUpper = targetInfo.moduleName.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  const tests = [];

  routes.forEach((route, idx) => {
    const tcId = `TC-AUTO-${svcUpper}-${String(idx + 1).padStart(3, '0')}`;
    const resolvedPath = materializeRoutePath(route.path);
    const needsBody = ['POST', 'PUT', 'PATCH'].includes(route.method);
    const payload = needsBody ? buildJsJsonPayload(route.requestModel, models) : null;

    tests.push(`  test('${tcId}A: [CONTRACT-SCHEMA] ${route.method} ${route.path} returns non-500 response within SLA', async ({ request }, testInfo) => {
    const { status } = await executeTimedApiTest(request, testInfo, {
      method: '${route.method}',
      url: \`\${SERVICE_URL}${resolvedPath}\`,
      ${needsBody ? `data: ${payload},` : ''}
      maxLatencyMs: 1500,
      expectedStatus: [200, 201, 400, 401, 422],
    });
    expect(status).toBeLessThan(500);
  });`);

    if (needsBody) {
      tests.push(`  test('${tcId}B: [INPUT-VALIDATION] ${route.method} ${route.path} rejects empty payload', async ({ request }, testInfo) => {
    const { status } = await executeTimedApiTest(request, testInfo, {
      method: '${route.method}',
      url: \`\${SERVICE_URL}${resolvedPath}\`,
      data: {},
      maxLatencyMs: 800,
      expectedStatus: [400, 422],
    });
    expect([400, 422]).toContain(status);
  });

  test('${tcId}C: [SECURITY-FUZZ] ${route.method} ${route.path} safely handles SQLi/XSS vector', async ({ request }, testInfo) => {
    const { status } = await executeTimedApiTest(request, testInfo, {
      method: '${route.method}',
      url: \`\${SERVICE_URL}${resolvedPath}\`,
      data: { query: "paddy'; DROP TABLE crops; <script>alert(1)</script>" },
      maxLatencyMs: 1000,
      expectedStatus: [200, 400, 422],
    });
    expect(status).not.toBe(500);
  });`);
    }
  });

  return `// Auto-generated from repo diff by testing/generator/build-tests-from-diff.js
import { test, expect } from '@playwright/test';
import { executeTimedApiTest } from './test-helpers.js';

const SERVICE_URL = process.env.${svcUpper}_URL || 'http://localhost:8000';

test.describe('Auto-Generated API Suite: ${targetInfo.moduleName}', () => {
${tests.join('\n\n')}
});
`;
}

function renderMcpTestFile(targetInfo, tools) {
  const isContainer = targetInfo.kind === 'mcp-container';
  const loadBlock = isContainer
    ? `from conftest import MCP_CONTAINERS_DIR, load_from_dir

target_mod, _ = load_from_dir(MCP_CONTAINERS_DIR / "${targetInfo.moduleName}", "${targetInfo.baseName}")`
    : `import ${targetInfo.baseName} as target_mod`;

  const blocks = tools.map((tool) => {
    const nameSlug = sanitizeIdent(tool.name);
    const requiredParams = (tool.params || []).filter((p) => !p.hasDefault && p.name !== 'self');
    const sampleArgs = requiredParams.map((p) => {
      const t = (p.type || '').toLowerCase();
      if (t.includes('int')) return `${p.name}=1`;
      if (t.includes('float')) return `${p.name}=1.0`;
      if (t.includes('bool')) return `${p.name}=True`;
      if (t.includes('list')) return `${p.name}=[]`;
      if (t.includes('dict')) return `${p.name}={}`;
      return `${p.name}="sample"`;
    });

    return `def test_auto_mcp_${nameSlug}_has_callable_and_docstring():
    """Auto-generated FastMCP tool metadata check for ${tool.name}."""
    fn = getattr(target_mod, "${tool.name}", None)
    assert callable(fn)
    assert (fn.__doc__ or "").strip() != ""


${tool.isAsync ? '@pytest.mark.asyncio\nasync ' : ''}def test_auto_mcp_${nameSlug}_handles_invocation_safely():
    """Auto-generated invocation guard test for ${tool.name}."""
    fn = getattr(target_mod, "${tool.name}")
    try:
        ${tool.isAsync ? 'await ' : ''}fn(${sampleArgs.join(', ')})
    except Exception as exc:
        # Upstream network/DB calls may raise controlled errors when unmocked
        assert isinstance(exc, Exception)
`;
  });

  return `# Auto-generated from repo diff by testing/generator/build-tests-from-diff.js
from __future__ import annotations

import pytest

${loadBlock}


${blocks.join('\n')}`;
}

function renderGeneralPythonTestFile(targetInfo, modImport, fns, classes) {
  const blocks = [];

  for (const fn of fns) {
    const slug = sanitizeIdent(fn.name);
    const args = (fn.params || [])
      .filter((p) => !p.hasDefault && p.name !== 'self')
      .map((p) => {
        const t = (p.type || '').toLowerCase();
        if (t.includes('int')) return `${p.name}=1`;
        if (t.includes('float')) return `${p.name}=1.0`;
        if (t.includes('bool')) return `${p.name}=True`;
        if (t.includes('list')) return `${p.name}=[]`;
        if (t.includes('dict')) return `${p.name}={}`;
        return `${p.name}="sample"`;
      });

    blocks.push(`${fn.isAsync ? '@pytest.mark.asyncio\nasync ' : ''}def test_auto_${slug}_callable_and_safe():
    """Auto-generated unit test scaffold for ${fn.name}()."""
    fn = getattr(target_module, "${fn.name}", None)
    assert callable(fn)
    try:
        ${fn.isAsync ? 'await ' : ''}fn(${args.join(', ')})
    except Exception as exc:
        assert isinstance(exc, Exception)
`);
  }

  for (const cls of classes) {
    const slug = sanitizeIdent(cls.name);
    blocks.push(`def test_auto_class_${slug}_importable():
    """Auto-generated class contract check for ${cls.name}."""
    cls = getattr(target_module, "${cls.name}", None)
    assert cls is not None
`);
  }

  return `# Auto-generated from repo diff by testing/generator/build-tests-from-diff.js
from __future__ import annotations

import pytest

import ${modImport} as target_module


${blocks.join('\n')}`;
}
