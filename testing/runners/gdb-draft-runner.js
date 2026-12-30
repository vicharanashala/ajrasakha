import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');
const gdbDraftDir = path.join(rootDir, 'gdb-draft');
const reportsDir = path.join(gdbDraftDir, 'reports');
const reportersDir = path.join(rootDir, 'testing/reporters');

function resolvePythonExecutable() {
  const candidates = [
    process.env.GDB_DRAFT_PYTHON_BIN,
    process.env.PYTHON_BIN,
    process.platform === 'win32'
      ? path.join(rootDir, 'ai/.venv/Scripts/python.exe')
      : path.join(rootDir, 'ai/.venv/bin/python'),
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
    console.log(`\x1b[36m[gdb-draft-runner]\x1b[0m ${command} ${args.join(' ')}`);
    const proc = spawn(command, args, {
      cwd: options.cwd || gdbDraftDir,
      shell: false,
      stdio: 'inherit',
      env: { ...process.env, ...options.env },
    });
    proc.on('close', (code) => resolve({ code: code ?? 1 }));
  });
}

export async function runGdbDraftTestSuite() {
  console.log('\n\x1b[1m\x1b[35m╔═══════════════════════════════════════════════════════════════════════════════╗\x1b[0m');
  console.log('\x1b[1m\x1b[35m║         AJRASAKHA LAYER 1 - GDB DRAFT & ANARA RESEARCH TEST RUNNER           ║\x1b[0m');
  console.log('\x1b[1m\x1b[35m║     Anara Agent • Drafter • Sign-In • Local Library • FastAPI Contracts      ║\x1b[0m');
  console.log('\x1b[1m\x1b[35m╚═══════════════════════════════════════════════════════════════════════════════╝\x1b[0m\n');

  if (!fs.existsSync(reportsDir)) {
    fs.mkdirSync(reportsDir, { recursive: true });
  }

  const pythonBin = resolvePythonExecutable();
  const resultsJsonPath = path.join(reportsDir, 'pytest-results.json');
  const resultsXmlPath = path.join(reportsDir, 'pytest-report.xml');
  const existingPyPath = process.env.PYTHONPATH
    ? `${reportersDir}${path.delimiter}${process.env.PYTHONPATH}`
    : reportersDir;

  const pytestArgs = [
    '-m',
    'pytest',
    'tests',
    '-v',
    '--tb=short',
    `--junitxml=${resultsXmlPath}`,
    '-p',
    'pytest_json_plugin',
  ];

  const testResult = await runCommand(pythonBin, pytestArgs, {
    cwd: gdbDraftDir,
    env: {
      PYTHONPATH: existingPyPath,
      PYTEST_JSON_OUTPUT: resultsJsonPath,
    },
  });

  const reporterPath = path.join(reportersDir, 'format-gdb-draft-report.py');
  const reportResult = await runCommand(pythonBin, [reporterPath], { cwd: rootDir });

  return testResult.code === 0 && reportResult.code === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runGdbDraftTestSuite().then((code) => process.exit(code));
}
