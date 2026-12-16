import fs from 'fs';
import path from 'path';

/**
 * Optional LLM test-case enhancer.
 * Only activates when --llm is passed AND an API key is configured in env.
 * Falls back cleanly to deterministic AST output otherwise.
 */
export function detectLlmProvider() {
  if (process.env.OPENAI_API_KEY && !process.env.OPENAI_API_KEY.startsWith('test-')) {
    return { provider: 'openai', key: process.env.OPENAI_API_KEY, model: process.env.LLM_TEST_MODEL || 'gpt-4o-mini' };
  }
  if (process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_API_KEY.startsWith('test-')) {
    return { provider: 'anthropic', key: process.env.ANTHROPIC_API_KEY, model: process.env.LLM_TEST_MODEL || 'claude-3-5-sonnet-latest' };
  }
  if (process.env.GEMINI_API_KEY && !process.env.GEMINI_API_KEY.startsWith('test-')) {
    return { provider: 'gemini', key: process.env.GEMINI_API_KEY, model: process.env.LLM_TEST_MODEL || 'gemini-2.0-flash' };
  }
  if (process.env.MINIMAX_API_KEY && !process.env.MINIMAX_API_KEY.startsWith('test-')) {
    return { provider: 'minimax', key: process.env.MINIMAX_API_KEY, model: process.env.LLM_TEST_MODEL || 'MiniMax-M1' };
  }
  return null;
}

function findNeighborTestExample(rootDir, targetTestPath) {
  const dir = path.dirname(path.join(rootDir, targetTestPath));
  if (!fs.existsSync(dir)) return '';
  for (const entry of fs.readdirSync(dir)) {
    if (/(\.test\.ts|\.spec\.ts|^test_.*\.py)$/.test(entry) && !entry.includes('.diff.') && !entry.startsWith('test_auto_')) {
      const content = fs.readFileSync(path.join(dir, entry), 'utf8');
      return content.slice(0, 3500);
    }
  }
  return '';
}

function stripCodeFences(text) {
  return text
    .replace(/^```[a-zA-Z0-9_-]*\r?\n/, '')
    .replace(/\r?\n```\s*$/, '')
    .trim();
}

export async function enhanceTestWithLlm(rootDir, { sourcePath, diffText, deterministicContent, outRelPath }) {
  const cfg = detectLlmProvider();
  if (!cfg) {
    return { enhanced: false, content: deterministicContent, reason: 'No live LLM API key in environment' };
  }

  const absSrc = path.join(rootDir, sourcePath);
  const srcSnippet = fs.existsSync(absSrc) ? fs.readFileSync(absSrc, 'utf8').slice(0, 6000) : '';
  const neighborExample = findNeighborTestExample(rootDir, outRelPath);

  const prompt = [
    'You are a senior QA automation engineer for the Ajrasakha monorepo.',
    'Improve the deterministic test file below using the git diff and source code so it asserts concrete happy-path, edge-case, and error-handling behavior.',
    'Rules:',
    '1. Preserve exact imports, mocks, DI bindings, and framework conventions from the starter test and neighbor example.',
    '2. Never make real network/DB/LLM calls; mock external services cleanly.',
    '3. Return ONLY the complete, valid source code for the test file—no prose or markdown.',
    '',
    `Target test file: ${outRelPath}`,
    `Changed source file: ${sourcePath}`,
    '',
    '--- GIT DIFF ---',
    (diffText || '(new/uncommitted file)').slice(0, 3500),
    '',
    '--- SOURCE FILE SNIPPET ---',
    srcSnippet,
    '',
    neighborExample ? `--- NEIGHBOR TEST CONVENTION ---\n${neighborExample}\n` : '',
    '--- DETERMINISTIC STARTER TEST ---',
    deterministicContent,
  ].join('\n');

  try {
    let generated = '';
    if (cfg.provider === 'openai') {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.key}` },
        body: JSON.stringify({ model: cfg.model, temperature: 0.1, messages: [{ role: 'user', content: prompt }] }),
      });
      const json = await res.json();
      generated = json?.choices?.[0]?.message?.content || '';
    } else if (cfg.provider === 'anthropic') {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': cfg.key,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({ model: cfg.model, max_tokens: 4096, temperature: 0.1, messages: [{ role: 'user', content: prompt }] }),
      });
      const json = await res.json();
      generated = json?.content?.[0]?.text || '';
    } else if (cfg.provider === 'gemini') {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}:generateContent?key=${encodeURIComponent(cfg.key)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.1 } }),
        }
      );
      const json = await res.json();
      generated = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } else if (cfg.provider === 'minimax') {
      const baseUrl = (process.env.MINIMAX_BASE_URL || 'https://api.minimax.io/v1').replace(/\/$/, '');
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.key}` },
        body: JSON.stringify({ model: cfg.model, temperature: 0.1, messages: [{ role: 'user', content: prompt }] }),
      });
      const json = await res.json();
      generated = json?.choices?.[0]?.message?.content || '';
    }

    const cleaned = stripCodeFences(generated);
    if (cleaned.length < 40) {
      return { enhanced: false, content: deterministicContent, reason: 'LLM returned empty output' };
    }
    return { enhanced: true, content: cleaned + '\n', provider: cfg.provider };
  } catch (err) {
    return { enhanced: false, content: deterministicContent, reason: `LLM call failed: ${err.message}` };
  }
}
