import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const apisTestingDir = __dirname;
const apisDir = path.resolve(apisTestingDir, '..');
const rootDir = path.resolve(apisDir, '..');
const reportsDir = path.join(apisTestingDir, 'reports');
const reportersDir = path.join(rootDir, 'testing/reporters');

const PYTHON_SERVICES = [
  { name: 'answer-check', relCwd: 'apis/answer-check', targets: ['tests'] },
  {
    name: 'writing_assistant',
    relCwd: 'apis/writing_assistant',
    targets: ['tests'],
    env: { GEMINI_API_KEY: process.env.GEMINI_API_KEY || 'test-gemini-key' },
  },
  { name: 'weather_apis', relCwd: 'apis/weather_apis', targets: ['test_api.py'] },
  { name: 'mandi_apis', relCwd: 'apis/mandi_apis', targets: ['test_api.py'] },
  { name: 'agriculture_classifier', relCwd: 'apis/agriculture_classifier', targets: ['tests'] },
  { name: 'ffv_api', relCwd: 'apis/ffv_api', targets: ['tests/test_api_unit.py'] },
  {
    name: 'langgraph-openai-adapter',
    relCwd: 'apis/langgraph-openai-adapter',
    targets: ['test_final_only_streaming.py', 'test_location.py'],
  },
];

export function resolvePythonExecutable() {
  const candidates = [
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

function runPytestService(pythonBin, service, tmpJsonPath) {
  return new Promise((resolve) => {
    const serviceCwd = path.join(rootDir, service.relCwd);
    const existingPyPath = process.env.PYTHONPATH
      ? `${reportersDir}${path.delimiter}${process.env.PYTHONPATH}`
      : reportersDir;

    const args = ['-m', 'pytest', ...service.targets, '-q', '--tb=short', '-p', 'pytest_json_plugin'];
    console.log(`\x1b[36m[apis-python]\x1b[0m (${service.name}) pytest ${service.targets.join(' ')}`);

    const proc = spawn(pythonBin, args, {
      cwd: serviceCwd,
      shell: false,
      stdio: 'inherit',
      env: {
        ...process.env,
        ...(service.env || {}),
        PYTHONPATH: existingPyPath,
        PYTEST_JSON_OUTPUT: tmpJsonPath,
      },
    });

    proc.on('close', (code) => {
      resolve({ code: code ?? 1 });
    });
  });
}

export async function runPythonApisTests() {
  if (!fs.existsSync(reportsDir)) {
    fs.mkdirSync(reportsDir, { recursive: true });
  }

  const pythonBin = resolvePythonExecutable();
  const serviceResults = [];
  let totalTests = 0;
  let totalPassed = 0;
  let totalFailed = 0;
  let totalSkipped = 0;
  let allZero = true;

  for (const svc of PYTHON_SERVICES) {
    const svcJsonPath = path.join(reportsDir, `pytest-${svc.name}.json`);
    if (fs.existsSync(svcJsonPath)) fs.unlinkSync(svcJsonPath);

    const { code } = await runPytestService(pythonBin, svc, svcJsonPath);
    if (code !== 0) allZero = false;

    let passed = 0;
    let failed = 0;
    let skipped = 0;
    let total = 0;
    let durationMs = 0;
    const failures = [];

    if (fs.existsSync(svcJsonPath)) {
      try {
        const telemetry = JSON.parse(fs.readFileSync(svcJsonPath, 'utf8'));
        passed = telemetry.numPassedTests || 0;
        failed = telemetry.numFailedTests || 0;
        skipped = telemetry.numSkippedTests || 0;
        total = telemetry.numTotalTests || 0;
        durationMs = telemetry.durationMs || 0;
        for (const suite of telemetry.testResults || []) {
          for (const t of suite.assertionResults || []) {
            if (t.status === 'failed') {
              failures.push({
                suite: suite.suite,
                title: t.title,
                message: t.failureMessage || 'Assertion/collection error',
              });
            }
          }
        }
      } catch {
        // leave zero counts if JSON malformed
      }
    }

    totalTests += total;
    totalPassed += passed;
    totalFailed += failed;
    totalSkipped += skipped;

    serviceResults.push({
      service: svc.name,
      relCwd: svc.relCwd,
      exitCode: code,
      passed,
      failed,
      skipped,
      total,
      durationMs: Math.round(durationMs),
      failures,
    });
  }

  const summaryPayload = {
    generatedAt: new Date().toISOString(),
    totalServices: serviceResults.length,
    totalTests,
    totalPassed,
    totalFailed,
    totalSkipped,
    allPassed: allZero,
    services: serviceResults,
  };

  const outPath = path.join(reportsDir, 'apis-python-services.json');
  fs.writeFileSync(outPath, JSON.stringify(summaryPayload, null, 2), 'utf8');
  console.log(`\x1b[32m✔ Saved Python microservice telemetry to ${outPath}\x1b[0m`);

  return { code: allZero ? 0 : 1, summary: summaryPayload };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runPythonApisTests().then(({ code }) => process.exit(code));
}
