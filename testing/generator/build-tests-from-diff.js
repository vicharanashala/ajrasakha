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
import {
  detectLlmProvider,
  enhanceTestWithLlm,
  loadDotEnvIfPresent,
  repairFailingTest,
} from './llm-enhancer.js';
import { collectRichContext } from './context-collector.js';
import { scoreGeneratedTest } from './qa-scorer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultRootDir = path.resolve(__dirname, '../..');

export function parseCliArgs(argv) {
  const getVal = (prefix) => {
    const match = argv.find((a) => a.startsWith(prefix));
    return match ? match.slice(prefix.length) : null;
  };
  const filesRaw = getVal('--files=');
  const maxRetriesRaw = getVal('--max-retries=');
  const explicitNoLlm = argv.includes('--no-llm') || argv.includes('--deterministic');
  const explicitLlm = argv.includes('--llm');

  return {
    base: getVal('--base=') || 'origin/main',
    staged: argv.includes('--staged'),
    working: argv.includes('--working'),
    files: filesRaw ? filesRaw.split(',').map((s) => s.trim()).filter(Boolean) : [],
    dryRun: argv.includes('--dry-run'),
    overwrite: argv.includes('--overwrite'),
    playwright: argv.includes('--playwright'),
    llm: explicitNoLlm ? false : explicitLlm ? true : undefined, // undefined => auto-use LLM if provider configured
    maxRetries: maxRetriesRaw ? Math.max(0, Number(maxRetriesRaw)) : 2,
    verify: argv.includes('--verify'),
    report: argv.includes('--report'),
    help: argv.includes('--help') || argv.includes('-h'),
  };
}

export function verifyGeneratedTest(rootDir, item) {
  const { outRelPath, layer } = item;
  if (outRelPath.endsWith('.test.ts') || outRelPath.endsWith('.test.tsx')) {
    const pkgDir =
      layer === 'backend'
        ? path.join(rootDir, 'backend')
        : layer === 'frontend'
        ? path.join(rootDir, 'frontend')
        : path.join(rootDir, 'testers-dashboard/backend');
    const relToPkg = path.relative(pkgDir, path.join(rootDir, outRelPath)).replace(/\\/g, '/');
    const vitestBin = path.join(pkgDir, 'node_modules/vitest/vitest.mjs');
    const useDirectVitest = fs.existsSync(vitestBin);
    const res = spawnSync(
      useDirectVitest ? process.execPath : 'npx',
      useDirectVitest ? [vitestBin, 'run', relToPkg] : ['vitest', 'run', relToPkg],
      {
        cwd: pkgDir,
        shell: !useDirectVitest && process.platform === 'win32',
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
  loadDotEnvIfPresent(rootDir);

  const {
    base = 'origin/main',
    staged = false,
    working = false,
    files = [],
    dryRun = false,
    overwrite = false,
    playwright = false,
    llm,
    maxRetries = 2,
    verify = false,
    report = false,
    llmOptions = {},
    verifyRunner = verifyGeneratedTest,
  } = options;

  const detectedProvider = llm === false ? null : llmOptions.providerConfig || detectLlmProvider();
  // Avoid surprising paid/slow LLM calls during --dry-run unless --llm is explicitly passed
  const useLlm =
    llm === false
      ? false
      : llm === true
      ? Boolean(detectedProvider)
      : dryRun
      ? false
      : Boolean(detectedProvider);

  const changed = getChangedFiles(rootDir, { base, staged, working, files });
  const summary = {
    timestamp: new Date().toISOString(),
    mode: staged ? 'staged' : working ? 'working' : files.length ? 'explicit-files' : `git-diff(${base})`,
    llmEnabled: useLlm && Boolean(detectedProvider),
    llmProvider: useLlm && detectedProvider
      ? `${detectedProvider.provider} (${detectedProvider.model})`
      : dryRun && detectedProvider && llm !== true
      ? `skipped on dry-run (${detectedProvider.provider} detected; pass --llm to invoke)`
      : 'none (deterministic AST)',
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
    if (targetInfo.layer === 'backend' && targetInfo.kind !== 'ts-module') {
      const parsed = parseBackendFile(rootDir, entry.filePath, entry.changedLines);
      const res = emitBackendTests(rootDir, targetInfo, parsed, { overwrite });
      emittedItems = Array.isArray(res) ? res : [res];
    } else if (['apis', 'gdb-draft', 'mcp', 'ai'].includes(targetInfo.layer)) {
      const parsed = parsePythonFile(rootDir, entry.filePath, entry.changedLines);
      const res = emitPythonTests(rootDir, targetInfo, parsed, { overwrite, playwright });
      emittedItems = Array.isArray(res) ? res : [res];
    } else if (['frontend', 'testers-dashboard', 'backend'].includes(targetInfo.layer)) {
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
      let qaPlan = null;
      let llmReason = null;
      let richCtx = null;

      if (useLlm && detectedProvider) {
        const enh = await enhanceTestWithLlm(
          rootDir,
          {
            sourcePath: entry.filePath,
            diffText: entry.diffText,
            deterministicContent: item.content,
            outRelPath: item.outRelPath,
            targetSymbols: item.symbols,
          },
          { ...llmOptions, providerConfig: detectedProvider }
        );
        finalContent = enh.content;
        llmEnhanced = enh.enhanced;
        qaPlan = enh.qaPlan || null;
        llmReason = enh.reason || null;
        richCtx = enh.richCtx || null;
      }

      const absOut = path.join(rootDir, item.outRelPath);
      if (!dryRun) {
        fs.mkdirSync(path.dirname(absOut), { recursive: true });
        fs.writeFileSync(absOut, finalContent, 'utf8');
      }

      const lang = item.outRelPath.endsWith('.py') ? 'py' : 'ts';
      let quality = scoreGeneratedTest(finalContent, lang);
      let repairAttempts = 0;
      let verification = null;

      if (verify && !dryRun) {
        let vRes = verifyRunner(rootDir, { outRelPath: item.outRelPath, layer: targetInfo.layer });

        // Self-Heal Repair Loop when verification fails and LLM is active
        while (!vRes.ok && repairAttempts < maxRetries && useLlm && detectedProvider) {
          repairAttempts++;
          if (!richCtx) {
            richCtx = collectRichContext(rootDir, { sourcePath: entry.filePath, outRelPath: item.outRelPath });
          }
          const repaired = await repairFailingTest(
            detectedProvider,
            {
              failingCode: finalContent,
              errorOutput: vRes.output,
              richCtx,
              outRelPath: item.outRelPath,
            },
            llmOptions
          );

          if (!repaired || repaired.length < 40) break;
          const repairedQuality = scoreGeneratedTest(repaired, lang);
          // Reject repair if it gutted all tests or introduced tautologies to cheat
          if (repairedQuality.testCount === 0 || repairedQuality.tautologyCount > quality.tautologyCount) {
            break;
          }

          finalContent = repaired + '\n';
          quality = repairedQuality;
          fs.writeFileSync(absOut, finalContent, 'utf8');
          vRes = verifyRunner(rootDir, { outRelPath: item.outRelPath, layer: targetInfo.layer });
        }

        verification = { ok: vRes.ok, exitCode: vRes.exitCode, repairAttempts };
        summary.verified.push({
          outRelPath: item.outRelPath,
          ok: vRes.ok,
          exitCode: vRes.exitCode,
          repairAttempts,
          output: vRes.output,
        });
      }

      const genRecord = {
        sourcePath: entry.filePath,
        layer: targetInfo.layer,
        outRelPath: item.outRelPath,
        isIncremental: item.isIncremental,
        casesCount: quality.testCount || item.casesCount,
        symbols: item.symbols,
        llmEnhanced,
        llmReason,
        qaPlan,
        quality,
        repairAttempts,
        verification,
        written: !dryRun,
        content: dryRun ? finalContent : undefined,
      };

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
      `- **Engine:** ${summary.llmProvider}`,
      `- **Changed Files Inspected:** ${summary.totalChangedFiles}`,
      `- **Test Files Generated:** ${summary.generated.length}`,
      `- **Skipped Files:** ${summary.skipped.length}`,
      '',
      '## Generated Suites & QA Quality Matrix',
      '',
      '| Source File | Layer | Generated Test File | Mode | Cases | QA Score | Verified | Repairs | Notes |',
      '| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |',
      ...summary.generated.map((g) => {
        const modeTag = g.llmEnhanced ? 'LLM-QA' : 'AST';
        const qTag = `${g.quality.score}/100 (${g.quality.grade})`;
        const vTag = g.verification ? (g.verification.ok ? 'PASS' : 'FAIL') : 'N/A';
        const notes = g.llmReason ? g.llmReason.replace(/\|/g, '\\|') : '';
        return `| \`${g.sourcePath}\` | ${g.layer} | \`${g.outRelPath}\` | ${modeTag} | ${g.casesCount} | ${qTag} | ${vTag} | ${g.repairAttempts} | ${notes} |`;
      }),
      '',
    ];
    fs.writeFileSync(path.join(reportsDir, 'test-generation-report.md'), mdLines.join('\n'), 'utf8');
  }

  return summary;
}

function printHelp() {
  console.log(`
Ajrasakha Automated QA Diff-to-Test Suite Builder

Usage:
  node testing/generator/build-tests-from-diff.js [options]

Options:
  --base=<ref>        Git ref to diff against (default: origin/main)
  --staged            Inspect staged git changes (git diff --cached)
  --working           Inspect uncommitted working tree changes + untracked files
  --files=<a,b>       Explicit comma-separated source paths to generate tests for
  --dry-run           Preview planned test files without writing to disk
  --overwrite         Overwrite existing primary test files instead of writing *.diff.test.ts
  --playwright        Also emit Playwright E2E API specs for changed apis/ services
  --llm               Use multi-stage QA LLM synthesis (auto-enabled when a key/URL is configured)
  --no-llm            Force offline deterministic AST/schema mode only
  --verify            Run Vitest/Pytest on generated tests immediately
  --max-retries=<n>   Max self-heal repair passes on --verify failure (default: 2)
  --report            Save JSON & Markdown report under testing/generator/reports/
  -h, --help          Show this help message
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
      console.log('     AJRASAKHA AUTOMATED QA DIFF-TO-TEST SUITE BUILDER          ');
      console.log('================================================================');
      console.log(`Mode: ${summary.mode} | Engine: ${summary.llmProvider} | Dry-run: ${summary.dryRun}`);
      if (opts.llm && !summary.llmEnabled) {
        console.log('Note: --llm requested, but no live provider key/URL was found; using deterministic AST mode.');
      }
      console.log(`Changed files inspected: ${summary.totalChangedFiles}`);
      console.log(`Generated test files:    ${summary.generated.length}`);
      console.log(`Skipped files:           ${summary.skipped.length}\n`);

      for (const g of summary.generated) {
        const verb = g.written ? 'WROTE' : 'WOULD WRITE';
        const engineTag = g.llmEnhanced ? 'LLM-QA' : 'AST';
        const qTag = `QA ${g.quality.score}/100 (${g.quality.grade})`;
        const verifyTag = g.verification
          ? g.verification.ok
            ? ` [VERIFIED PASS${g.repairAttempts ? `, repaired x${g.repairAttempts}` : ''}]`
            : ` [VERIFY FAILED after ${g.repairAttempts} repair(s)]`
          : '';
        console.log(
          `  ✔ [${verb} | ${engineTag} | ${qTag}] ${g.outRelPath} (${g.casesCount} cases from ${g.sourcePath})${verifyTag}`
        );
        if (g.llmReason && !g.llmEnhanced) {
          console.log(`      LLM Fallback: ${g.llmReason}`);
        }
        if (g.quality.warnings.length > 0) {
          console.log(`      Warnings: ${g.quality.warnings.join('; ')}`);
        }
      }

      if (summary.generated.length === 0) {
        console.log('  (No uncovered changed source modules found for test generation.)');
        for (const s of summary.skipped.slice(0, 5)) {
          console.log(`  - Skipped ${s.filePath}: ${s.reason}`);
        }
      }

      const anyFailedVerify = summary.verified.some((v) => !v.ok);
      process.exit(anyFailedVerify ? 1 : 0);
    })
    .catch((err) => {
      console.error('Automated test builder failed:', err);
      process.exit(1);
    });
}
