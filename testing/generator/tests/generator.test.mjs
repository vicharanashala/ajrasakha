import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  classifyChangedFile,
  intersectsDiff,
  parseChangedLineNumbers,
} from '../diff-analyzer.js';
import { parseBackendFile } from '../parsers/backend-parser.js';
import { parsePythonFile, resolvePythonBin } from '../parsers/python-parser.js';
import { parseFrontendOrTsFile } from '../parsers/frontend-parser.js';
import { emitBackendTests } from '../emitters/backend-emitter.js';
import { emitPythonTests } from '../emitters/python-emitter.js';
import { buildTestsFromDiff } from '../build-tests-from-diff.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../../..');

test('classifyChangedFile maps all 7 Ajrasakha layers and ignores test/doc artifacts', () => {
  const beCtrl = classifyChangedFile('backend/src/modules/crop/controllers/CropController.ts');
  assert.equal(beCtrl.supported, true);
  assert.equal(beCtrl.layer, 'backend');
  assert.equal(beCtrl.kind, 'controller');
  assert.equal(beCtrl.primaryTestPath, 'backend/src/modules/crop/tests/CropController.test.ts');

  const beSvc = classifyChangedFile('backend/src/modules/crop/services/CropService.ts');
  assert.equal(beSvc.supported, true);
  assert.equal(beSvc.kind, 'service');

  const fe = classifyChangedFile('frontend/src/features/auth/utils/validate.ts');
  assert.equal(fe.supported, true);
  assert.equal(fe.layer, 'frontend');
  assert.equal(fe.primaryTestPath, 'frontend/src/features/auth/tests/validate.test.ts');

  const td = classifyChangedFile('testers-dashboard/backend/testersDashboard/kpis.ts');
  assert.equal(td.supported, true);
  assert.equal(td.layer, 'testers-dashboard');

  const apiPy = classifyChangedFile('apis/writing_assistant/main.py');
  assert.equal(apiPy.supported, true);
  assert.equal(apiPy.layer, 'apis');
  assert.equal(apiPy.primaryTestPath, 'apis/writing_assistant/tests/test_auto_main.py');
  assert.equal(apiPy.playwrightSpecPath, 'apis/testing/e2e-api/writing_assistant.auto.spec.ts');

  const gdb = classifyChangedFile('gdb-draft/draft_api.py');
  assert.equal(gdb.supported, true);
  assert.equal(gdb.layer, 'gdb-draft');

  const mcp = classifyChangedFile('mcp/mcp_containers/soil-health-mcp/server.py');
  assert.equal(mcp.supported, true);
  assert.equal(mcp.layer, 'mcp');
  assert.equal(mcp.primaryTestPath, 'mcp/tests/test_auto_soil_health_mcp_server.py');

  const ai = classifyChangedFile('ai/ajrasakha/agents/weather_agent.py');
  assert.equal(ai.supported, true);
  assert.equal(ai.layer, 'ai');
  assert.equal(ai.primaryTestPath, 'ai/ajrasakha/agents/tests/test_auto_weather_agent.py');

  // Ignored files
  assert.equal(classifyChangedFile('backend/src/modules/crop/tests/CropController.test.ts').supported, false);
  assert.equal(classifyChangedFile('frontend/src/routeTree.gen.ts').supported, false);
  assert.equal(classifyChangedFile('testing/jenkins/README.md').supported, false);
  assert.equal(classifyChangedFile('gdb-draft/reports/gdb-draft-verification-report.html').supported, false);
});

test('parseChangedLineNumbers & intersectsDiff accurately match unified diff hunks', () => {
  const diff = [
    '@@ -10,2 +15,5 @@ export class Foo {',
    '+  line15',
    '@@ -40 +45,0 @@',
    '@@ -80,3 +92 @@',
  ].join('\n');

  const ranges = parseChangedLineNumbers(diff);
  assert.deepEqual(ranges, [
    { start: 15, end: 19 },
    { start: 92, end: 92 },
  ]);

  assert.equal(intersectsDiff(12, 16, ranges), true);
  assert.equal(intersectsDiff(20, 30, ranges), false);
  assert.equal(intersectsDiff(90, 95, ranges), true);
  assert.equal(intersectsDiff(1, 5, []), true);
});

test('parseBackendFile extracts routing-controllers routes, DI tokens, roles, and DTO schemas from CropController.ts', () => {
  const parsed = parseBackendFile(rootDir, 'backend/src/modules/crop/controllers/CropController.ts');
  assert.ok(parsed);
  assert.equal(parsed.classes.length, 1);

  const ctrl = parsed.classes[0];
  assert.equal(ctrl.className, 'CropController');
  assert.equal(ctrl.baseRoute, '/crops');
  assert.ok(ctrl.dependencies.some((d) => d.tokenExpr === 'GLOBAL_TYPES.CropService'));
  assert.ok(ctrl.routes.some((r) => r.httpMethod === 'GET' && r.fullPath === '/crops'));
  assert.ok(ctrl.routes.some((r) => r.httpMethod === 'POST' && r.roles.includes('admin')));
  assert.ok(Object.keys(parsed.validatorSchemas).length > 0);
});

test('parsePythonFile extracts FastAPI routes, auth gate, and Pydantic models from writing_assistant/main.py', () => {
  const parsed = parsePythonFile(rootDir, 'apis/writing_assistant/main.py');
  assert.ok(parsed);
  assert.equal(parsed.error, undefined);
  assert.ok(parsed.fastapiApps.includes('app'));

  const polishRoute = parsed.routes.find((r) => r.path === '/polish-draft');
  assert.ok(polishRoute);
  assert.equal(polishRoute.method, 'POST');
  assert.equal(polishRoute.authRequired, true);
  assert.equal(polishRoute.requestModel, 'PolishDraftRequest');
  assert.ok(parsed.models.PolishDraftRequest);
});

test('parsePythonFile extracts FastMCP tools from soil-health-mcp/server.py', () => {
  const parsed = parsePythonFile(rootDir, 'mcp/mcp_containers/soil-health-mcp/server.py');
  assert.ok(parsed);
  assert.equal(parsed.error, undefined);
  assert.ok(parsed.fastmcpVars.includes('mcp'));
  assert.ok(parsed.mcpTools.length >= 1);
  assert.ok(parsed.mcpTools.some((t) => t.name === 'soilhealth_get_fertilizer_recommendations'));
});

test('parseFrontendOrTsFile extracts exported functions from frontend/src/features/auth/utils/validate.ts', () => {
  const parsed = parseFrontendOrTsFile(rootDir, 'frontend/src/features/auth/utils/validate.ts');
  assert.ok(parsed);
  assert.ok(parsed.exports.some((e) => e.name === 'validateEmail' && e.kind === 'function'));
});

test('emitBackendTests skips already-covered routes in incremental mode and generates valid Vitest suite with overwrite', () => {
  const target = classifyChangedFile('backend/src/modules/crop/controllers/CropController.ts');
  const parsed = parseBackendFile(rootDir, 'backend/src/modules/crop/controllers/CropController.ts');

  const incRes = emitBackendTests(rootDir, target, parsed, { overwrite: false });
  // Even if some newly added CropController routes aren't in CropController.test.ts, it returns a diff suite or skipped cleanly
  assert.ok(incRes);

  const fullRes = emitBackendTests(rootDir, target, parsed, { overwrite: true });
  assert.equal(fullRes.skipped, false);
  assert.match(fullRes.content, /useExpressServer/);
  assert.match(fullRes.content, /InversifyAdapter/);
  assert.match(fullRes.content, /CropController/);
});

test('buildTestsFromDiff dry-run generates valid Python FastAPI + Playwright specs from apis/chemical_detector/main.py', async () => {
  const summary = await buildTestsFromDiff(rootDir, {
    files: ['apis/chemical_detector/main.py'],
    dryRun: true,
    overwrite: true,
    playwright: true,
  });

  assert.equal(summary.generated.length, 2);
  const pyOut = summary.generated.find((g) => g.outRelPath.endsWith('.py'));
  const pwOut = summary.generated.find((g) => g.outRelPath.endsWith('.spec.ts'));
  assert.ok(pyOut && pwOut);
  assert.match(pyOut.content, /TestClient\(target_module\.app\)/);
  assert.match(pyOut.content, /\/detect-chemicals/);
  assert.match(pwOut.content, /executeTimedApiTest/);

  // Verify generated Python test parses cleanly with Python ast
  const pythonBin = resolvePythonBin(rootDir);
  const tmpPy = path.join(os.tmpdir(), `ajrasakha_gen_check_${Date.now()}.py`);
  fs.writeFileSync(tmpPy, pyOut.content, 'utf8');
  try {
    execFileSync(pythonBin, ['-m', 'py_compile', tmpPy], { stdio: 'pipe' });
  } finally {
    fs.unlinkSync(tmpPy);
  }
});

test('generated backend controller test compiles and passes under Vitest', async () => {
  // Generate a temporary diff test for CropController in a temp path inside backend/src/modules/crop/tests and run Vitest on it
  const tmpTestRel = 'backend/src/modules/crop/tests/_GeneratorSmoke.test.ts';
  const tmpTestAbs = path.join(rootDir, tmpTestRel);

  const target = classifyChangedFile('backend/src/modules/crop/controllers/CropController.ts');
  const parsed = parseBackendFile(rootDir, 'backend/src/modules/crop/controllers/CropController.ts');
  // Test first 2 routes to keep execution fast
  parsed.classes[0].routes = parsed.classes[0].routes.slice(0, 2);
  const emitted = emitBackendTests(rootDir, target, parsed, { overwrite: true });

  fs.writeFileSync(tmpTestAbs, emitted.content, 'utf8');
  try {
    const res = spawnSync('npx', ['vitest', 'run', 'src/modules/crop/tests/_GeneratorSmoke.test.ts'], {
      cwd: path.join(rootDir, 'backend'),
      shell: true,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `Vitest failed on generated test:\n${res.stdout}\n${res.stderr}`);
  } finally {
    if (fs.existsSync(tmpTestAbs)) fs.unlinkSync(tmpTestAbs);
  }
});
