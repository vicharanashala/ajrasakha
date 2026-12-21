import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');
const aiDir = path.join(rootDir, 'ai');
const reportsDir = path.join(aiDir, 'reports');
const reportersDir = path.join(rootDir, 'testing/reporters');

function resolvePythonExecutable() {
  const candidates = [
    process.env.PYTHON_BIN,
    process.platform === 'win32'
      ? path.join(aiDir, '.venv/Scripts/python.exe')
      : path.join(aiDir, '.venv/bin/python'),
    'python',
    'python3',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (candidate.includes('/') || candidate.includes('\\')) {
      if (fs.existsSync(candidate)) return candidate;
    } else {
      return candidate;
    }
  }
  return 'python';
}

function discoverAiTestPaths() {
  const targets = [
    'ajrasakha/agents/tests',
    'ajrasakha/tools/answer_shortener/tests',
    'ajrasakha/tools/daily_price/tests',
    'ajrasakha/tools/golden/tests',
  ];
  const pkgRoot = path.join(aiDir, 'ajrasakha');
  if (fs.existsSync(pkgRoot)) {
    for (const entry of fs.readdirSync(pkgRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'tools' || entry.name.startsWith('__')) continue;
      const rel = `ajrasakha/${entry.name}/tests`;
      if (!targets.includes(rel) && fs.existsSync(path.join(aiDir, rel))) {
        targets.push(rel);
      }
    }
  }
  return targets.filter((rel) => fs.existsSync(path.join(aiDir, rel)));
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve) => {
    console.log(`\x1b[36m[ai-runner]\x1b[0m ${command} ${args.join(' ')}`);
    const proc = spawn(command, args, {
      cwd: options.cwd || aiDir,
      shell: false,
      stdio: 'inherit',
      env: { ...process.env, ...options.env },
    });

    proc.on('close', (code) => {
      resolve({ code: code ?? 1 });
    });
  });
}

export async function runAiTestSuite() {
  console.log('\n\x1b[1m\x1b[35m╔═══════════════════════════════════════════════════════════════════════════════╗\x1b[0m');
  console.log('\x1b[1m\x1b[35m║         AJRASAKHA LAYER 1 - AI & LANGGRAPH MULTI-AGENT TEST RUNNER            ║\x1b[0m');
  console.log('\x1b[1m\x1b[35m║     Pytest Smart Execution • Multi-Scenario • Guardrails & Edge Matrix        ║\x1b[0m');
  console.log('\x1b[1m\x1b[35m╚═══════════════════════════════════════════════════════════════════════════════╝\x1b[0m\n');

  if (!fs.existsSync(reportsDir)) {
    fs.mkdirSync(reportsDir, { recursive: true });
  }

  const pythonBin = resolvePythonExecutable();
  const testTargets = discoverAiTestPaths();
  const resultsJsonPath = path.join(reportsDir, 'pytest-results.json');
  const resultsXmlPath = path.join(reportsDir, 'pytest-report.xml');

  console.log(`\x1b[32m✔ Using Python interpreter: ${pythonBin}\x1b[0m`);
  console.log(`\x1b[32m✔ Discovered ${testTargets.length} AI test directories: ${testTargets.join(', ')}\x1b[0m`);
  console.log(`Targeting JSON report output: ${resultsJsonPath}\n`);

  const existingPyPath = process.env.PYTHONPATH ? `${reportersDir}${path.delimiter}${process.env.PYTHONPATH}` : reportersDir;

  const pytestArgs = [
    '-m',
    'pytest',
    ...testTargets,
    '-v',
    '--tb=short',
    '--continue-on-collection-errors',
    `--junitxml=${resultsXmlPath}`,
    '-p',
    'pytest_json_plugin',
  ];

  const testResult = await runCommand(pythonBin, pytestArgs, {
    cwd: aiDir,
    env: {
      PYTHONPATH: existingPyPath,
      PYTEST_JSON_OUTPUT: resultsJsonPath,
      // Safe dummy defaults only when unset so import-time client checks don't crash collection
      MINIMAX_API_KEY: process.env.MINIMAX_API_KEY || 'test-minimax-key',
      OPENAI_API_KEY: process.env.OPENAI_API_KEY || 'test-openai-key',
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || 'test-anthropic-key',
      GOLDEN_MONGODB_URI: process.env.GOLDEN_MONGODB_URI || 'mongodb://localhost:27017',
      GOLDEN_MONGODB_INDEX: process.env.GOLDEN_MONGODB_INDEX || 'test_index',
    },
  });

  console.log('\n\x1b[36m[ai-runner]\x1b[0m Generating detailed and structured verification report (Markdown, JSON, HTML)...');
  const reporterPath = path.join(reportersDir, 'format-ai-report.py');
  const reportResult = await runCommand(pythonBin, [reporterPath], { cwd: rootDir });

  const finalCode = testResult.code === 0 && reportResult.code === 0 ? 0 : 1;
  return finalCode;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runAiTestSuite().then((code) => {
    process.exit(code);
  });
}
