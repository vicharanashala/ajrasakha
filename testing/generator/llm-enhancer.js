import fs from 'fs';
import path from 'path';
import { collectRichContext } from './context-collector.js';
import { scoreGeneratedTest } from './qa-scorer.js';

const DUMMY_KEY_RE = /^(test-|dummy|placeholder|your-|changeme)/i;

/**
 * Load key=value pairs from .env files without overriding already-set process.env vars.
 */
export function loadDotEnvIfPresent(rootDir) {
  const envFiles = [
    path.join(rootDir, '.env'),
    path.join(rootDir, 'ai/.env'),
    path.join(rootDir, 'backend/.env'),
  ];
  for (const file of envFiles) {
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined && val !== '') {
        process.env[key] = val;
      }
    }
  }
}

function isUsableSecret(val) {
  return Boolean(val && val.trim() && !DUMMY_KEY_RE.test(val.trim()));
}

/**
 * Detect the active LLM provider from environment variables.
 * Supports OpenAI, OpenAI-compatible (LLM_BASE_URL / vLLM / Ollama), Anthropic, Gemini, and self-hosted/cloud MiniMax.
 */
export function detectLlmProvider() {
  const preferred = (process.env.LLM_PROVIDER || '').toLowerCase().trim();

  const providers = {
    'openai-compatible': () =>
      process.env.LLM_BASE_URL
        ? {
            provider: 'openai-compatible',
            baseUrl: process.env.LLM_BASE_URL.replace(/\/$/, ''),
            key: process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || 'local-key',
            model: process.env.LLM_TEST_MODEL || process.env.OPENAI_MODEL || 'gpt-4o-mini',
          }
        : null,
    openai: () =>
      isUsableSecret(process.env.OPENAI_API_KEY)
        ? {
            provider: 'openai',
            baseUrl: (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
            key: process.env.OPENAI_API_KEY,
            model: process.env.LLM_TEST_MODEL || process.env.OPENAI_MODEL || 'gpt-4o-mini',
          }
        : null,
    anthropic: () =>
      isUsableSecret(process.env.ANTHROPIC_API_KEY)
        ? {
            provider: 'anthropic',
            key: process.env.ANTHROPIC_API_KEY,
            model: process.env.LLM_TEST_MODEL || process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-latest',
          }
        : null,
    gemini: () =>
      isUsableSecret(process.env.GEMINI_API_KEY)
        ? {
            provider: 'gemini',
            key: process.env.GEMINI_API_KEY,
            model: process.env.LLM_TEST_MODEL || process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite',
          }
        : null,
    minimax: () =>
      isUsableSecret(process.env.MINIMAX_API_KEY) || Boolean(process.env.MINIMAX_BASE_URL?.trim())
        ? {
            provider: 'minimax',
            baseUrl: (process.env.MINIMAX_BASE_URL || 'https://api.minimax.io/v1').replace(/\/$/, ''),
            key: process.env.MINIMAX_API_KEY || 'local-minimax',
            model: process.env.LLM_TEST_MODEL || process.env.MINIMAX_MODEL || 'MiniMaxAI/MiniMax-M2.7',
          }
        : null,
  };

  if (preferred && providers[preferred]) {
    const chosen = providers[preferred]();
    if (chosen) return chosen;
  }

  for (const name of ['openai-compatible', 'anthropic', 'openai', 'gemini', 'minimax']) {
    const cfg = providers[name]();
    if (cfg) return cfg;
  }
  return null;
}

function stripCodeFences(text) {
  return (text || '')
    .replace(/^```[a-zA-Z0-9_-]*\r?\n/, '')
    .replace(/\r?\n```\s*$/, '')
    .trim();
}

export async function callLlm(cfg, messages, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const maxTokens = options.maxTokens || 4096;
  const temperature = options.temperature ?? 0.1;
  const timeoutMs = options.timeoutMs || Number(process.env.LLM_TEST_TIMEOUT_MS || 60000);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (cfg.provider === 'openai' || cfg.provider === 'openai-compatible' || cfg.provider === 'minimax') {
      const res = await fetchImpl(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.key}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          temperature,
          max_tokens: maxTokens,
          messages,
        }),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} (${cfg.model}) from ${cfg.provider}`);
      }
      const json = await res.json();
      return json?.choices?.[0]?.message?.content || '';
    }

    if (cfg.provider === 'anthropic') {
      const systemMsg = messages.find((m) => m.role === 'system')?.content || '';
      const userMsgs = messages.filter((m) => m.role !== 'system');
      const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': cfg.key,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: cfg.model,
          max_tokens: maxTokens,
          temperature,
          system: systemMsg,
          messages: userMsgs,
        }),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} (${cfg.model}) from anthropic`);
      }
      const json = await res.json();
      return json?.content?.[0]?.text || '';
    }

    if (cfg.provider === 'gemini') {
      const combined = messages.map((m) => `[${m.role.toUpperCase()}]\n${m.content}`).join('\n\n');
      const res = await fetchImpl(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.key)}`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: combined }] }],
            generationConfig: { temperature, maxOutputTokens: maxTokens },
          }),
        }
      );
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} (${cfg.model}) from gemini`);
      }
      const json = await res.json();
      const parts = json?.candidates?.[0]?.content?.parts || [];
      return parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('') || '';
    }
  } finally {
    clearTimeout(timer);
  }

  return '';
}

function formatContextBlock(richCtx, diffText) {
  const parts = [];
  parts.push(`### GIT DIFF\n${(diffText || '(new/uncommitted file — inspect full source)').slice(0, 4500)}`);
  parts.push(`### CHANGED SOURCE FILE (${richCtx.sourcePath})\n${richCtx.sourceContent}`);

  if (richCtx.relatedFiles.length > 0) {
    parts.push('### IMPORTED CONTRACTS, VALIDATORS, MODELS & DEPENDENCIES');
    for (const rf of richCtx.relatedFiles) {
      parts.push(`#### [${rf.label}] ${rf.relPath}\n${rf.content}`);
    }
  }

  if (richCtx.existingTests.coveredTestNames.length > 0) {
    parts.push(
      `### ALREADY-COVERED TEST NAMES IN THIS MODULE (DO NOT DUPLICATE)\n- ${richCtx.existingTests.coveredTestNames.join('\n- ')}`
    );
  }

  if (richCtx.existingTests.examples.length > 0) {
    parts.push('### NEIGHBOR TEST CONVENTIONS (MIRROR THIS STYLE, DI SETUP & MOCKING)');
    for (const ex of richCtx.existingTests.examples) {
      parts.push(`#### ${ex.fileName}\n${ex.content}`);
    }
  }

  return parts.join('\n\n');
}

/**
 * Stage 1: Design a Senior QA Engineer Test Matrix (SC-* happy paths + EC-* edge/security/error cases).
 */
export async function designQaTestPlan(cfg, { richCtx, diffText, outRelPath, targetSymbols }, options = {}) {
  const systemPrompt = [
    'You are a Principal QA Automation Engineer for the Ajrasakha agricultural advisory monorepo.',
    'Analyze the git diff, source file, imported DTOs/models/interfaces, and existing tests.',
    'Produce a concise, concrete QA Test Matrix covering:',
    '1. SC-* Happy Path & Exact Return/Response Contracts (exact HTTP status, JSON fields, and expected service/repository call args).',
    '2. EC-* Boundary & Negative Cases (empty/whitespace input, null/missing fields, out-of-bounds pagination/length limits, invalid dates/IDs).',
    '3. RBAC & Auth Security (tester 403 blocks, role restrictions, X-API-Key / x-draft-token 401/403 rejections).',
    '4. Failure & Error Propagation (mocked dependency throws BadRequestError/NotFoundError/Timeout -> verify status, fallback, or FAILED audit trail).',
    'Output ONLY a concise bulleted JSON or structured Markdown test plan—no code yet.',
  ].join(' ');

  const userPrompt = [
    `Target test file: ${outRelPath}`,
    `Uncovered/changed symbols: ${(targetSymbols || []).join(', ') || '(all symbols in diff)'}`,
    '',
    formatContextBlock(richCtx, diffText),
  ].join('\n');

  return callLlm(
    cfg,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    { ...options, maxTokens: 1600, temperature: 0.1 }
  );
}

/**
 * Stage 2: Generate complete, runnable test file implementing the QA Test Matrix.
 */
export async function generateQaTestCode(cfg, { richCtx, diffText, qaPlan, deterministicContent, outRelPath }, options = {}) {
  const isPy = outRelPath.endsWith('.py');
  const systemPrompt = [
    'You are a Principal QA Automation Engineer writing production-quality automated tests in the Ajrasakha monorepo.',
    'Rules:',
    '1. Implement EVERY scenario in the QA Test Matrix with strong, specific assertions (exact status codes, response payload properties, mock call arguments, thrown/rejected error classes).',
    '2. NEVER write placeholder or tautological assertions (`expect(true).toBe(true)`, `assert True`, or only checking `status < 500` when a specific 200/201/400/403/404/422 is determinable).',
    '3. Preserve exact import paths, ESM `.js` extensions (in backend TypeScript), Inversify DI container bindings / FastAPI `TestClient` / Pytest fixtures from the starter scaffold and neighbor test files.',
    '4. Mock all external network, MongoDB, Firebase, and LLM dependencies cleanly—tests must pass 100% offline.',
    `5. Return ONLY valid, complete ${isPy ? 'Python Pytest' : 'TypeScript'} source code with no markdown prose outside the code.`,
  ].join(' ');

  const userPrompt = [
    `Target test file: ${outRelPath}`,
    '',
    '### QA TEST MATRIX TO IMPLEMENT',
    qaPlan || '(Cover happy path, boundary/negative inputs, RBAC/auth, and error handling)',
    '',
    '### DETERMINISTIC STARTER SCAFFOLD (KEEP VALID IMPORTS & DI HARNESS)',
    deterministicContent,
    '',
    formatContextBlock(richCtx, diffText),
  ].join('\n');

  const raw = await callLlm(
    cfg,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    { ...options, maxTokens: 4096, temperature: 0.1 }
  );

  return stripCodeFences(raw);
}

/**
 * Stage 3: Self-Heal Repair Loop when `--verify` fails (fixes compilation, imports, mocks, or wrong expectations).
 */
export async function repairFailingTest(cfg, { failingCode, errorOutput, richCtx, outRelPath }, options = {}) {
  const systemPrompt = [
    'You are debugging a newly generated automated test file that failed execution in Vitest or Pytest.',
    'Fix the compilation, import, DI binding, mock return-value shape, async/await, or incorrect expectation.',
    'CRITICAL: Do NOT delete test cases or weaken assertions into tautologies (`expect(true).toBe(true)` / `assert True`). Keep real functional assertions.',
    'Return ONLY the complete corrected test file source code.',
  ].join(' ');

  const userPrompt = [
    `Test file: ${outRelPath}`,
    '',
    '### RUNNER FAILURE OUTPUT',
    (errorOutput || '').slice(0, 4000),
    '',
    '### CURRENT FAILING TEST CODE',
    failingCode,
    '',
    `### SOURCE CODE REFERENCE (${richCtx.sourcePath})`,
    richCtx.sourceContent.slice(0, 6000),
  ].join('\n');

  const raw = await callLlm(
    cfg,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    { ...options, maxTokens: 4096, temperature: 0.05 }
  );

  return stripCodeFences(raw);
}

/**
 * Full QA-Engineer LLM enhancement pipeline (Stage 1 Plan -> Stage 2 Code -> Quality Gate).
 */
export async function enhanceTestWithLlm(
  rootDir,
  { sourcePath, diffText, deterministicContent, outRelPath, targetSymbols = [] },
  options = {}
) {
  loadDotEnvIfPresent(rootDir);
  const cfg = options.providerConfig || detectLlmProvider();
  if (!cfg) {
    return {
      enhanced: false,
      content: deterministicContent,
      qaPlan: null,
      reason: 'No live LLM provider configured (set MINIMAX_API_KEY/MINIMAX_BASE_URL, OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY, or LLM_BASE_URL)',
    };
  }

  const richCtx = collectRichContext(rootDir, { sourcePath, outRelPath });
  const lang = outRelPath.endsWith('.py') ? 'py' : 'ts';

  try {
    const qaPlan = await designQaTestPlan(
      cfg,
      { richCtx, diffText, outRelPath, targetSymbols },
      options
    );

    const generated = await generateQaTestCode(
      cfg,
      { richCtx, diffText, qaPlan, deterministicContent, outRelPath },
      options
    );

    if (!generated || generated.length < 60) {
      return {
        enhanced: false,
        content: deterministicContent,
        qaPlan,
        richCtx,
        reason: 'LLM returned insufficient test code; retained deterministic scaffold',
      };
    }

    const detScore = scoreGeneratedTest(deterministicContent, lang);
    const llmScore = scoreGeneratedTest(generated, lang);

    if (llmScore.testCount === 0 || llmScore.tautologyCount > 0 || llmScore.score < detScore.score) {
      return {
        enhanced: false,
        content: deterministicContent,
        qaPlan,
        richCtx,
        reason: `LLM output failed QA quality gate (score ${llmScore.score}, tautologies ${llmScore.tautologyCount}, deterministic ${detScore.score})`,
      };
    }

    return {
      enhanced: true,
      provider: cfg.provider,
      model: cfg.model,
      content: generated + '\n',
      qaPlan,
      richCtx,
      qualityScore: llmScore,
    };
  } catch (err) {
    return {
      enhanced: false,
      content: deterministicContent,
      qaPlan: null,
      richCtx,
      reason: `LLM generation failed (${err.message}); fell back to deterministic scaffold`,
    };
  }
}
