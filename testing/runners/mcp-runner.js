import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');
const mcpDir = path.join(rootDir, 'mcp');
const reportsDir = path.join(mcpDir, 'reports');
const reportersDir = path.join(rootDir, 'testing/reporters');

function resolvePythonExecutable() {
  const candidates = [
    process.env.PYTHON_BIN,
    ...(process.platform === 'win32'
      ? [path.join(mcpDir, '.venv/Scripts/python.exe'), path.join(rootDir, 'ai/.venv/Scripts/python.exe')]
      : [path.join(mcpDir, '.venv/bin/python'), path.join(rootDir, 'ai/.venv/bin/python')]),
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

function runCommand(command, args, options = {}) {
  return new Promise((resolve) => {
    console.log(`\x1b[36m[mcp-runner]\x1b[0m ${command} ${args.join(' ')}`);
    const proc = spawn(command, args, {
      cwd: options.cwd || mcpDir,
      shell: false,
      stdio: 'inherit',
      env: { ...process.env, ...options.env },
    });

    proc.on('close', (code) => {
      resolve({ code: code ?? 1 });
    });
  });
}

export async function runMcpTestSuite() {
  console.log('\n\x1b[1m\x1b[35m╔═══════════════════════════════════════════════════════════════════════════════╗\x1b[0m');
  console.log('\x1b[1m\x1b[35m║         AJRASAKHA LAYER 1 - MODEL CONTEXT PROTOCOL (MCP) TEST RUNNER          ║\x1b[0m');
  console.log('\x1b[1m\x1b[35m║     11 FastMCP Servers • Scenarios • Edge Cases • Chemical & Schema Guards    ║\x1b[0m');
  console.log('\x1b[1m\x1b[35m╚═══════════════════════════════════════════════════════════════════════════════╝\x1b[0m\n');

  if (!fs.existsSync(reportsDir)) {
    fs.mkdirSync(reportsDir, { recursive: true });
  }

  const pythonBin = resolvePythonExecutable();
  const testsDir = path.join(mcpDir, 'tests');
  const resultsJsonPath = path.join(reportsDir, 'pytest-results.json');
  const resultsXmlPath = path.join(reportsDir, 'pytest-report.xml');

  const testFiles = fs.existsSync(testsDir)
    ? fs.readdirSync(testsDir).filter((f) => f.startsWith('test_') && f.endsWith('.py'))
    : [];

  console.log(`\x1b[32m✔ Using Python interpreter: ${pythonBin}\x1b[0m`);
  console.log(`\x1b[32m✔ Discovered ${testFiles.length} MCP Pytest suites in mcp/tests/\x1b[0m`);
  console.log(`Targeting JSON report output: ${resultsJsonPath}\n`);

  const existingPyPath = process.env.PYTHONPATH
    ? `${reportersDir}${path.delimiter}${process.env.PYTHONPATH}`
    : reportersDir;

  const pytestArgs = [
    '-m',
    'pytest',
    'tests',
    '-v',
    '--tb=short',
    '--continue-on-collection-errors',
    '-o',
    'asyncio_default_fixture_loop_scope=function',
    `--junitxml=${resultsXmlPath}`,
    '-p',
    'pytest_json_plugin',
  ];

  const testResult = await runCommand(pythonBin, pytestArgs, {
    cwd: mcpDir,
    env: {
      PYTHONPATH: existingPyPath,
      PYTEST_JSON_OUTPUT: resultsJsonPath,
      MONGODB_URI: process.env.MONGODB_URI || 'mongodb://localhost:27017',
      REVIEWER_MONGODB_URI: process.env.REVIEWER_MONGODB_URI || 'mongodb://localhost:27017',
      REVIEWER_MONGODB_DATABASE: process.env.REVIEWER_MONGODB_DATABASE || 'test_agriai',
      REVIEWER_MONGODB_COLLECTION: process.env.REVIEWER_MONGODB_COLLECTION || 'questions',
      REVIEWER_MONGODB_INDEX: process.env.REVIEWER_MONGODB_INDEX || 'test_vector_index',
      EMBEDDING_MODEL: process.env.EMBEDDING_MODEL || 'BAAI/bge-large-en-v1.5',
      DEVICE: process.env.DEVICE || 'cpu',
    },
  });

  console.log('\n\x1b[36m[mcp-runner]\x1b[0m Generating detailed MCP verification report (Markdown, JSON, HTML)...');
  const reporterPath = path.join(reportersDir, 'format-mcp-report.js');
  const reportResult = await runCommand('node', [reporterPath], { cwd: rootDir });

  return testResult.code === 0 && reportResult.code === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runMcpTestSuite().then((code) => {
    process.exit(code);
  });
}
