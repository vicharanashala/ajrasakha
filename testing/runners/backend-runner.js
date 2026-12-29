import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');
const backendDir = path.join(rootDir, 'backend');
const reportsDir = path.join(backendDir, 'reports');

function discoverTestFiles(dir, filter = /\.test\.ts$/) {
  let results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'build' && entry.name !== 'dist') {
        results = results.concat(discoverTestFiles(fullPath, filter));
      }
    } else if (filter.test(entry.name)) {
      // Return relative path to backendDir with forward slashes
      results.push(path.relative(backendDir, fullPath).replace(/\\/g, '/'));
    }
  }
  return results;
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve) => {
    console.log(`\x1b[36m[backend-runner]\x1b[0m ${command} ${args.join(' ')}`);
    const proc = spawn(command, args, {
      cwd: options.cwd || backendDir,
      shell: true,
      stdio: 'inherit',
      env: { ...process.env, ...options.env },
    });

    proc.on('close', (code) => {
      resolve({ code });
    });
  });
}

export async function runBackendTestSuite() {
  console.log('\n\x1b[1m\x1b[35m╔═══════════════════════════════════════════════════════════════════════════════╗\x1b[0m');
  console.log('\x1b[1m\x1b[35m║         AJRASAKHA LAYER 1 - REVIEWER BACKEND SMART TEST SUITE RUNNER          ║\x1b[0m');
  console.log('\x1b[1m\x1b[35m║     Vitest Smart Execution • Multi-Scenario • RBAC & Adversarial Matrix       ║\x1b[0m');
  console.log('\x1b[1m\x1b[35m╚═══════════════════════════════════════════════════════════════════════════════╝\x1b[0m\n');

  if (!fs.existsSync(reportsDir)) {
    fs.mkdirSync(reportsDir, { recursive: true });
  }

  const resultsJsonPath = path.join(reportsDir, 'vitest-results.json');

  // Dynamically discover all module and shared test suites in backend/src
  const modulesDir = path.join(backendDir, 'src/modules');
  const sharedDir = path.join(backendDir, 'src/shared');
  const discoveredSuites = [
    ...discoverTestFiles(modulesDir),
    ...(fs.existsSync(sharedDir) ? discoverTestFiles(sharedDir) : []),
  ];

  // Filter out integration tests requiring live MongoDB daemon if any
  const suitesToRun = discoveredSuites.filter((suite) => {
    return !suite.includes('integration.test.ts');
  });

  console.log(`\x1b[32m✔ Dynamically discovered ${suitesToRun.length} Unit & Scenario Test Suites across Reviewer Modules\x1b[0m`);
  console.log(`Targeting JSON report output: ${resultsJsonPath}\n`);

  const vitestArgs = [
    'vitest',
    'run',
    ...suitesToRun,
    '--reporter=json',
    `--outputFile=${resultsJsonPath}`,
  ];

  const testResult = await runCommand('npx', vitestArgs, {
    cwd: backendDir,
    env: {
      NODE_ENV: 'test',
      PLIVO_AUTH_ID: 'MAMAYYYYYYYYYYYYYYYY',
      PLIVO_AUTH_TOKEN: 'dummy_plivo_auth_token_for_tests',
      PLIVO_ENDPOINT_USERNAME_AGENT_1: 'agent_endpoint_user_1',
      VAPID_EMAIL: 'test@ajrasakha.org',
      VAPID_PUBLIC_KEY: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDZKrxZJjS5RasfzsBIgahTQnpzkspbvTfeVN3OsU',
      VAPID_PRIVATE_KEY: 'dummy_private_key_dummy_private_key_dummy_priv',
    },
  });

  // Run format-backend-report.js to create the detailed structured report
  console.log('\n\x1b[36m[backend-runner]\x1b[0m Generating detailed and structured verification report (Markdown, JSON, HTML)...');
  const reporterPath = path.join(rootDir, 'testing/reporters/format-backend-report.js');
  const reportResult = await runCommand('node', [reporterPath]);

  const finalCode = testResult.code === 0 && reportResult.code === 0 ? 0 : 1;
  return finalCode;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runBackendTestSuite().then((code) => {
    process.exit(code);
  });
}
