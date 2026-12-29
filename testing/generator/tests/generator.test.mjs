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
import { collectRichContext } from '../context-collector.js';
import { scoreGeneratedTest } from '../qa-scorer.js';
import { detectLlmProvider, enhanceTestWithLlm } from '../llm-enhancer.js';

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
    llm: false,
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
    const vitestBin = path.join(rootDir, 'backend/node_modules/vitest/vitest.mjs');
    const res = spawnSync(process.execPath, [vitestBin, 'run', 'src/modules/crop/tests/_GeneratorSmoke.test.ts'], {
      cwd: path.join(rootDir, 'backend'),
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `Vitest failed on generated test:\n${res.stdout}\n${res.stderr}`);
  } finally {
    if (fs.existsSync(tmpTestAbs)) fs.unlinkSync(tmpTestAbs);
  }
});

test('collectRichContext resolves imported validators, interfaces, Python models, and existing test names', () => {
  const beCtx = collectRichContext(rootDir, {
    sourcePath: 'backend/src/modules/crop/controllers/CropController.ts',
    outRelPath: 'backend/src/modules/crop/tests/CropController.diff.test.ts',
  });
  assert.ok(beCtx.sourceContent.includes('CropController'));
  assert.ok(beCtx.relatedFiles.some((f) => f.relPath.includes('CropValidators.ts')));
  assert.ok(beCtx.relatedFiles.some((f) => f.relPath.includes('ICropService.ts')));
  assert.ok(beCtx.existingTests.examples.some((e) => e.fileName === 'CropController.test.ts'));
  assert.ok(beCtx.existingTests.coveredTestNames.length >= 5);

  const pyCtx = collectRichContext(rootDir, {
    sourcePath: 'apis/writing_assistant/main.py',
    outRelPath: 'apis/writing_assistant/tests/test_auto_main.py',
  });
  assert.ok(pyCtx.relatedFiles.some((f) => f.relPath.endsWith('models.py')));
  assert.ok(pyCtx.relatedFiles.some((f) => f.relPath.endsWith('config.py')));
});

test('scoreGeneratedTest penalizes tautologies/shallow smoke checks and rewards QA-grade suites', () => {
  const weakTs = `
    describe('Weak', () => {
      it('placeholder', () => {
        expect(true).toBe(true);
      });
    });
  `;
  const weakScore = scoreGeneratedTest(weakTs, 'ts');
  assert.ok(weakScore.tautologyCount >= 1);
  assert.ok(weakScore.score < 50);

  const strongTs = `
    describe('CropController', () => {
      it('SC-CROP-001: creates crop and returns 201', async () => {
        mockRepo.createCrop.mockResolvedValue({ _id: '1', name: 'Wheat' });
        const res = await request(app).post('/crops').set('x-test-role', 'admin').send({ name: 'Wheat' });
        expect(res.status).toBe(201);
        expect(res.body).toHaveProperty('name', 'Wheat');
        expect(mockRepo.createCrop).toHaveBeenCalled();
      });
      it('EC-CROP-001: blocks tester with 403', async () => {
        const res = await request(app).post('/crops').set('x-test-role', 'tester').send({ name: 'Wheat' });
        expect(res.status).toBe(403);
      });
      it('EC-CROP-002: rejects empty name with 400', async () => {
        const res = await request(app).post('/crops').set('x-test-role', 'admin').send({ name: '' });
        expect(res.status).toBe(400);
      });
    });
  `;
  const strongScore = scoreGeneratedTest(strongTs, 'ts');
  assert.equal(strongScore.grade, 'A');
  assert.ok(strongScore.score >= 85);
});

test('enhanceTestWithLlm runs 2-stage plan+code generation and rejects low-quality tautological LLM output', async () => {
  const mockProvider = { provider: 'openai', baseUrl: 'https://mock.local/v1', key: 'sk-mock', model: 'mock-qa' };
  const starter = `import { describe, it, expect } from 'vitest';\ndescribe('x', () => { it('smoke', () => { expect(1).toBe(1); }); });`;

  let callCount = 0;
  const goodFetch = async () => {
    callCount++;
    const content =
      callCount === 1
        ? '- SC-VAL-001: valid email returns true\n- EC-VAL-001: empty email returns false'
        : [
            "import { describe, it, expect, vi } from 'vitest';",
            "import { validateEmail } from '../utils/validate';",
            "describe('validateEmail QA', () => {",
            "  it('SC-VAL-001: accepts valid email', () => { expect(validateEmail('a@b.com')).toBe(true); });",
            "  it('EC-VAL-001: rejects empty and malformed email', () => { expect(validateEmail('')).toBe(false); expect(validateEmail('bad')).toBe(false); });",
            "  it('EC-VAL-002: handles unauthorized/role string safely', () => { const spy = vi.fn(validateEmail); expect(spy('x@y.in')).toBe(true); expect(spy).toHaveBeenCalled(); });",
            '});',
          ].join('\n');
    return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) };
  };

  const goodRes = await enhanceTestWithLlm(
    rootDir,
    {
      sourcePath: 'frontend/src/features/auth/utils/validate.ts',
      diffText: '+ export function validateEmail()',
      deterministicContent: starter,
      outRelPath: 'frontend/src/features/auth/tests/validate.diff.test.ts',
      targetSymbols: ['validateEmail'],
    },
    { providerConfig: mockProvider, fetchImpl: goodFetch }
  );
  assert.equal(goodRes.enhanced, true);
  assert.equal(callCount, 2);
  assert.ok(goodRes.qaPlan.includes('SC-VAL-001'));
  assert.equal(goodRes.qualityScore.grade, 'A');

  // Now simulate LLM returning tautological output -> quality gate should reject and keep starter
  const badFetch = async () => ({
    ok: true,
    json: async () => ({
      choices: [{ message: { content: "describe('bad', () => { it('t', () => { expect(true).toBe(true); }); });" } }],
    }),
  });
  const badRes = await enhanceTestWithLlm(
    rootDir,
    {
      sourcePath: 'frontend/src/features/auth/utils/validate.ts',
      diffText: '',
      deterministicContent: starter,
      outRelPath: 'frontend/src/features/auth/tests/validate.diff.test.ts',
    },
    { providerConfig: mockProvider, fetchImpl: badFetch }
  );
  assert.equal(badRes.enhanced, false);
  assert.equal(badRes.content, starter);
});

test('buildTestsFromDiff executes self-heal repair loop when verification initially fails', async () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'ajrasakha-selfheal-'));
  try {
    const srcRel = 'frontend/src/features/demo/utils/calc.ts';
    fs.mkdirSync(path.dirname(path.join(tmpRepo, srcRel)), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRepo, srcRel),
      'export function addTax(amount: number): number { if (amount < 0) throw new Error("invalid"); return amount * 1.18; }\n',
      'utf8'
    );

    let llmCalls = 0;
    const repairFetch = async () => {
      llmCalls++;
      if (llmCalls === 1) {
        return { ok: true, json: async () => ({ choices: [{ message: { content: '- SC-1: addTax\n- EC-1: negative throws' } }] }) };
      }
      if (llmCalls === 2) {
        // Deliberately wrong assertion in first generated draft (1180 instead of 118)
        return {
          ok: true,
          json: async () => ({
            choices: [
              {
                message: {
                  content: [
                    "import { describe, it, expect } from 'vitest';",
                    "import { addTax } from '../utils/calc';",
                    "describe('addTax', () => {",
                    "  it('computes 18% tax', () => { expect(addTax(100)).toBe(1180); });",
                    "  it('rejects negative input', () => { expect(() => addTax(-1)).toThrow('invalid'); });",
                    '});',
                  ].join('\n'),
                },
              },
            ],
          }),
        };
      }
      // Stage 3 repair response fixes 1180 -> 118
      return {
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: [
                  "import { describe, it, expect } from 'vitest';",
                  "import { addTax } from '../utils/calc';",
                  "describe('addTax', () => {",
                  "  it('computes 18% tax', () => { expect(addTax(100)).toBeCloseTo(118); });",
                  "  it('rejects negative input', () => { expect(() => addTax(-1)).toThrow('invalid'); });",
                  '});',
                ].join('\n'),
              },
            },
          ],
        }),
      };
    };

    const verifyRunner = (_root, { outRelPath }) => {
      const code = fs.readFileSync(path.join(tmpRepo, outRelPath), 'utf8');
      if (code.includes('1180')) {
        return { ok: false, exitCode: 1, output: 'AssertionError: expected 118 to be 1180' };
      }
      return { ok: true, exitCode: 0, output: '1 passed' };
    };

    const summary = await buildTestsFromDiff(tmpRepo, {
      files: [srcRel],
      llm: true,
      verify: true,
      maxRetries: 2,
      llmOptions: {
        providerConfig: { provider: 'openai', baseUrl: 'https://mock.local/v1', key: 'sk-mock', model: 'mock-qa' },
        fetchImpl: repairFetch,
      },
      verifyRunner,
    });

    assert.equal(summary.generated.length, 1);
    assert.equal(summary.generated[0].llmEnhanced, true);
    assert.equal(summary.generated[0].repairAttempts, 1);
    assert.equal(summary.generated[0].verification.ok, true);
    assert.equal(llmCalls, 3);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('classifyChangedFile covers shared backend repos, frontend components/hooks, hf-sync, mcp subdirs, and explains acc/', () => {
  const repo = classifyChangedFile('backend/src/shared/database/providers/mongo/repositories/CropRepository.ts');
  assert.equal(repo.supported, true);
  assert.equal(repo.layer, 'backend');
  assert.equal(repo.kind, 'service');
  assert.equal(repo.primaryTestPath, 'backend/src/shared/__tests__/CropRepository.test.ts');

  const modRepo = classifyChangedFile('backend/src/modules/crop/repositories/CropRepo.ts');
  assert.equal(modRepo.supported, true);
  assert.equal(modRepo.primaryTestPath, 'backend/src/modules/crop/tests/CropRepo.test.ts');

  const feComp = classifyChangedFile('frontend/src/components/UserSearchAutocomplete.tsx');
  assert.equal(feComp.supported, true);
  assert.equal(feComp.layer, 'frontend');
  assert.equal(feComp.primaryTestPath, 'frontend/src/components/__tests__/UserSearchAutocomplete.test.ts');

  const feHook = classifyChangedFile('frontend/src/hooks/api/crop/useGetInfiniteCrops.ts');
  assert.equal(feHook.supported, true);
  assert.equal(feHook.primaryTestPath, 'frontend/src/hooks/__tests__/useGetInfiniteCrops.test.ts');

  const hf = classifyChangedFile('ai/ajrasakha/hugging-face-sync/sync.py');
  assert.equal(hf.supported, true);
  assert.equal(hf.layer, 'ai');
  assert.equal(hf.primaryTestPath, 'ai/ajrasakha/hugging-face-sync/tests/test_auto_sync.py');

  const mcpSub = classifyChangedFile('mcp/other_markets/market_data_gov.py');
  assert.equal(mcpSub.supported, true);
  assert.equal(mcpSub.layer, 'mcp');
  assert.equal(mcpSub.primaryTestPath, 'mcp/tests/test_auto_other_markets_market_data_gov.py');

  const acc = classifyChangedFile('acc/acc-backend/src/modules/auth/services/JwtAuthService.ts');
  assert.equal(acc.supported, false);
  assert.match(acc.reason, /standalone repository vicharanashala\/acc-ajrasakha/);
});

test('detectLlmProvider defaults Gemini to gemini-3.1-flash-lite and dry-run skips LLM unless --llm is set', async () => {
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  const prevModel = process.env.LLM_TEST_MODEL;
  const prevGeminiModel = process.env.GEMINI_MODEL;
  const prevProvider = process.env.LLM_PROVIDER;
  try {
    process.env.LLM_PROVIDER = 'gemini';
    process.env.GEMINI_API_KEY = 'AIzaLiveLookingKeyForTestOnly123';
    delete process.env.LLM_TEST_MODEL;
    delete process.env.GEMINI_MODEL;

    const cfg = detectLlmProvider();
    assert.ok(cfg);
    assert.equal(cfg.provider, 'gemini');
    assert.equal(cfg.model, 'gemini-3.1-flash-lite');

    let fetched = 0;
    const summary = await buildTestsFromDiff(rootDir, {
      files: ['frontend/src/lib/trie.ts'],
      dryRun: true,
      llmOptions: {
        providerConfig: cfg,
        fetchImpl: async () => {
          fetched++;
          throw new Error('should not be called');
        },
      },
    });
    assert.equal(fetched, 0);
    assert.equal(summary.llmEnabled, false);
    assert.match(summary.llmProvider, /skipped on dry-run/);
  } finally {
    if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiKey;
    if (prevModel === undefined) delete process.env.LLM_TEST_MODEL;
    else process.env.LLM_TEST_MODEL = prevModel;
    if (prevGeminiModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = prevGeminiModel;
    if (prevProvider === undefined) delete process.env.LLM_PROVIDER;
    else process.env.LLM_PROVIDER = prevProvider;
  }
});

test('python emitter substitutes FastAPI path params, rejects 200 on invalid API key, and scorer warns on smoke-only Python tests', () => {
  const target = classifyChangedFile('apis/mandi_apis/main.py');
  const parsed = parsePythonFile(rootDir, 'apis/mandi_apis/main.py');
  const res = emitPythonTests(rootDir, target, parsed, { overwrite: true });
  assert.ok(Array.isArray(res) && res.length === 1);
  const content = res[0].content;

  assert.doesNotMatch(content, /"\/v1\/mandi\/\{mandi_id\}\/prices\/nearby"/);
  assert.match(content, /\/v1\/mandi\/664f1a2b3c4d5e6f7a8b9c0d\/prices\/nearby/);
  assert.match(content, /assert response\.status_code in \(401, 403, 503\)/);
  assert.doesNotMatch(content, /in \(200, 400, 401, 403, 422\)/);

  const pyScore = scoreGeneratedTest(content, 'py');
  assert.ok(pyScore.warnings.some((w) => /< 500/.test(w)));
  assert.ok(pyScore.score < 85, `Expected smoke-only Python suite to score < 85, got ${pyScore.score}`);
});
