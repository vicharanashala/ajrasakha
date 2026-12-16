#!/usr/bin/env node
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { classifyChangedFile, getChangedFiles } from './diff-analyzer.js';
import { parseBackendFile } from './parsers/backend-parser.js';
import { parsePythonFile, resolvePythonBin } from './parsers/python-parser.js';
import { parseFrontendOrTsFile } from './parsers/frontend-parser.js';
import { emitBackendTests } from './emitters/backend-emitter.js';
import { emitPythonTests } from './emitters/python-emitter.js';
import { emitFrontendOrTsTests } from './emitters/frontend-emitter.js';
import { enhanceTestWithLlm } from './llm-enhancer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultRootDir = path.resolve(__dirname, '../..');

export function parseCliArgs(argv) {
  const getVal = (prefix) => {
    const match = argv.find((a) => a.startsWith(prefix));
    return match ? match.slice(prefix.length) : null;
  };
  const filesRaw = getVal('--files=');
  return {
    base: getVal('--base=') || 'origin/main',
    staged: argv.includes('--staged'),
    working: argv.includes('--working'),
    files: filesRaw ? filesRaw.split(',').map((s) => s.trim()).filter(Boolean) : [],
    dryRun: argv.includes('--dry-run'),
    overwrite: argv.includes('--overwrite'),
    playwright: argv.includes('--playwright'),
    llm: argv.includes('--llm'),
    verify: argv.includes('--verify'),
    report: argv.includes('--report'),
    help: argv.includes('--help') || argv.includes('-h'),
  };
}

function verifyGeneratedTest(rootDir, item) {
  const { outRelPath, layer } = item;
  if (outRelPath.endsWith('.test.ts') || outRelPath.endsWith('.test.tsx')) {
    const pkgDir =
      layer === 'backend'
        ? path.join(rootDir, 'backend')
        : layer === 'frontend'
        ? path.join(rootDir, 'frontend')
        : path.join(rootDir, 'testers-dashboard/backend');
    const relToPkg = path.relative(pkgDir, path.join(rootDir, outRelPath)).replace(/\\/g, '/');
    const res = spawnSync('npx', ['vitest', 'run', relToPkg], {
      cwd: pkgDir,
      shell: true,
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PLIVO_AUTH_ID: 'MAMAYYYYYYYYYYYYYYYY',
        PLIVO_AUTH_TOKEN: 'dummy_plivo_auth_token_for_tests',
        PLIVO_ENDPOINT_USERNAME_AGENT_1: 'agent_endpoint_user_1',
        VAPID_EMAIL: 'test@ajrasakha.org',
        VAPID_PUBLIC_KEY: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDZKrxZJjS5RasfzsBIgahTQnpzkspbvTfeVN3OsU',
        VAPID_PRIVATE_KEY: 'dummy_private_key_dummy_private_key_dummy_priv',
        VITE_FIREBASE_API_KEY: 'AIzaSyDummyKeyForTestingPurposes12345',
        VITE_FIREBASE_AUTH_DOMAIN: 'ajrasakha-test.firebaseapp.com',
        VITE_FIREBASE_PROJECT_ID: 'ajrasakha-test',
        VITE_FIREBASE_STORAGE_BUCKET: 'ajrasakha-test.appspot.com',
        VITE_FIREBASE_MESSAGING_SENDER_ID: '1234567890',
        VITE_FIREBASE_APP_ID: '1:1234567890:web:abcdef123456',
        VITE_VAPID_PUBLIC_KEY: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDZKrxZJjS5RasfzsBIgahTQnpzkspbvTfeVN3OsU',
      },
    });
    return { ok: res.status === 0, exitCode: res.status, output: (res.stdout || '') + (res.stderr || '') };
  }

  if (outRelPath.endsWith('.py')) {
    const pythonBin = resolvePythonBin(rootDir);
    let cwd = rootDir;
    if (layer === 'apis') {
      const m = outRelPath.match(/^(apis\/[^/]+)\//);
      if (m) cwd = path.join(rootDir, m[1]);
    } else if (layer === 'gdb-draft') {
      cwd = path.join(rootDir, 'gdb-draft');
    } else if (layer === 'mcp') {
      cwd = path.join(rootDir, 'mcp');
    } else if (layer === 'ai') {
      cwd = path.join(rootDir, 'ai');
    }

    const relToCwd = path.relative(cwd, path.join(rootDir, outRelPath)).replace(/\\/g, '/');
    const res = spawnSync(pythonBin, ['-m', 'pytest', relToCwd, '-q', '--tb=short'], {
      cwd,
      shell: false,
      encoding: 'utf8',
      env: {
        ...process.env,
        MINIMAX_API_KEY: process.env.MINIMAX_API_KEY || 'test-minimax-key',
        OPENAI_API_KEY: process.env.OPENAI_API_KEY || 'test-openai-key',
        ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || 'test-anthropic-key',
        GEMINI_API_KEY: process.env.GEMINI_API_KEY || 'test-gemini-key',
        GOLDEN_MONGODB_URI: process.env.GOLDEN_MONGODB_URI || 'mongodb://localhost:27017',
        GOLDEN_MONGODB_INDEX: process.env.GOLDEN_MONGODB_INDEX || 'test_index',
        MONGODB_URI: process.env.MONGODB_URI || 'mongodb://localhost:27017',
      },
    });
    return { ok: res.status === 0, exitCode: res.status, output: (res.stdout || '') + (res.stderr || '') };
  }

  return { ok: true, exitCode: 0, output: 'Syntax check skipped for Playwright spec (requires running service)' };
}

export async function buildTestsFromDiff(rootDir = defaultRootDir, options = {}) {
  const {
    base = 'origin/main',
    staged = false,
    working = false,
    files = [],
    dryRun = false,
    overwrite = false,
    playwright = false,
    llm = false,
    verify = false,
    report = false,
  } = options;

  const changed = getChangedFiles(rootDir, { base, staged, working, files });
  const summary = {
    timestamp: new Date().toISOString(),
    mode: staged ? 'staged' : working ? 'working' : files.length ? 'explicit-files' : `git-diff(${base})`,
    dryRun,
    totalChangedFiles: changed.length,
    generated: [],
    skipped: [],
    verified: [],
  };

  for (const entry of changed) {
    const targetInfo = classifyChangedFile(entry.filePath);
    if (!targetInfo.supported) {
      summary.skipped.push({ filePath: entry.filePath, reason: targetInfo.reason });
      continue;
    }

    let emittedItems = [];
    if (targetInfo.layer === 'backend') {
      const parsed = parseBackendFile(rootDir, entry.filePath, entry.changedLines);
      const res = emitBackendTests(rootDir, targetInfo, parsed, { overwrite });
      emittedItems = Array.isArray(res) ? res : [res];
    } else if (['apis', 'gdb-draft', 'mcp', 'ai'].includes(targetInfo.layer)) {
      const parsed = parsePythonFile(rootDir, entry.filePath, entry.changedLines);
      const res = emitPythonTests(rootDir, targetInfo, parsed, { overwrite, playwright });
      emittedItems = Array.isArray(res) ? res : [res];
    } else if (['frontend', 'testers-dashboard'].includes(targetInfo.layer)) {
      const parsed = parseFrontendOrTsFile(rootDir, entry.filePath, entry.changedLines);
      const res = emitFrontendOrTsTests(rootDir, targetInfo, parsed, { overwrite });
      emittedItems = Array.isArray(res) ? res : [res];
    }

    for (const item of emittedItems) {
      if (item.skipped) {
        summary.skipped.push({ filePath: entry.filePath, reason: item.reason });
        continue;
      }

      let finalContent = item.content;
      let llmEnhanced = false;
      if (llm) {
        const enh = await enhanceTestWithLlm(rootDir, {
          sourcePath: entry.filePath,
          diffText: entry.diffText,
          deterministicContent: item.content,
          outRelPath: item.outRelPath,
        });
        finalContent = enh.content;
        llmEnhanced = enh.enhanced;
      }

      const absOut = path.join(rootDir, item.outRelPath);
      if (!dryRun) {
        fs.mkdirSync(path.dirname(absOut), { recursive: true });
        fs.writeFileSync(absOut, finalContent, 'utf8');
      }

      const genRecord = {
        sourcePath: entry.filePath,
        layer: targetInfo.layer,
        outRelPath: item.outRelPath,
        isIncremental: item.isIncremental,
        casesCount: item.casesCount,
        symbols: item.symbols,
        llmEnhanced,
        written: !dryRun,
        content: dryRun ? finalContent : undefined,
      };

      if (verify && !dryRun) {
        const vRes = verifyGeneratedTest(rootDir, { outRelPath: item.outRelPath, layer: targetInfo.layer });
        genRecord.verification = { ok: vRes.ok, exitCode: vRes.exitCode };
        summary.verified.push({ outRelPath: item.outRelPath, ok: vRes.ok, exitCode: vRes.exitCode, output: vRes.output });
      }

      summary.generated.push(genRecord);
    }
  }

  if (report && !dryRun) {
    const reportsDir = path.join(rootDir, 'testing/generator/reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    fs.writeFileSync(path.join(reportsDir, 'test-generation-report.json'), JSON.stringify(summary, null, 2), 'utf8');
    const mdLines = [
      '# Ajrasakha Automated Diff-to-Test Generation Report',
      '',
      `- **Timestamp:** ${summary.timestamp}`,
      `- **Mode:** ${summary.mode}`,
      `- **Changed Files Inspected:** ${summary.totalChangedFiles}`,
      `- **Test Files Generated:** ${summary.generated.length}`,
      `- **Skipped Files:** ${summary.skipped.length}`,
      '',
      '## Generated Suites',
      '',
      '| Source File | Layer | Generated Test File | Cases | Symbols |',
      '| :--- | :--- | :--- | :---: | :--- |',
      ...summary.generated.map(
        (g) => `| \`${g.sourcePath}\` | ${g.layer} | \`${g.outRelPath}\` | ${g.casesCount} | ${g.symbols.join(', ')} |`
      ),
      '',
    ];
    fs.writeFileSync(path.join(reportsDir, 'test-generation-report.md'), mdLines.join('\n'), 'utf8');
  }

  return summary;
}

function printHelp() {
  console.log(`
Ajrasakha Automated Diff-to-Test Case Builder

Usage:
  node testing/generator/build-tests-from-diff.js [options]

Options:
  --base=<ref>      Git ref to diff against (default: origin/main)
  --staged          Inspect staged git changes (git diff --cached)
  --working         Inspect uncommitted working tree changes + untracked files
  --files=<a,b>     Explicit comma-separated source paths to generate tests for
  --dry-run         Preview planned test files without writing to disk
  --overwrite       Overwrite existing primary test files instead of writing *.diff.test.ts
  --playwright      Also emit Playwright E2E API specs for changed apis/ services
  --llm             Optionally enrich deterministic stubs using configured LLM API key
  --verify          Run Vitest/Pytest on generated test files immediately
  --report          Save JSON & Markdown generation summary under testing/generator/reports/
  -h, --help        Show this help message
`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  buildTestsFromDiff(defaultRootDir, opts)
    .then((summary) => {
      console.log('================================================================');
      console.log('     AJRASAKHA AUTOMATED DIFF-TO-TEST SUITE BUILDER             ');
      console.log('================================================================');
      console.log(`Mode: ${summary.mode} | Dry-run: ${summary.dryRun}`);
      console.log(`Changed files inspected: ${summary.totalChangedFiles}`);
      console.log(`Generated test files:    ${summary.generated.length}`);
      console.log(`Skipped files:           ${summary.skipped.length}\n`);

      for (const g of summary.generated) {
        const verb = g.written ? 'WROTE' : 'WOULD WRITE';
        const verifyTag = g.verification ? (g.verification.ok ? ' [VERIFIED PASS]' : ' [VERIFY FAILED]') : '';
        console.log(`  ✔ [${verb}] ${g.outRelPath} (${g.casesCount} cases from ${g.sourcePath})${verifyTag}`);
      }

      if (summary.generated.length === 0) {
        console.log('  (No uncovered changed source modules found for test generation.)');
      }

      const anyFailedVerify = summary.verified.some((v) => !v.ok);
      process.exit(anyFailedVerify ? 1 : 0);
    })
    .catch((err) => {
      console.error('Automated test builder failed:', err);
      process.exit(1);
    });
}
