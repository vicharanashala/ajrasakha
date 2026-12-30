import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');
const frontendDir = path.join(rootDir, 'frontend');
const reportsDir = path.join(frontendDir, 'reports');

function discoverTestFiles(dir, filter = /\.(test|spec)\.[jt]sx?$/) {
  let results = [];
  if (!fs.existsSync(dir)) return results;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'dist' && entry.name !== '.tanstack') {
        results = results.concat(discoverTestFiles(fullPath, filter));
      }
    } else if (filter.test(entry.name)) {
      results.push(path.relative(frontendDir, fullPath).replace(/\\/g, '/'));
    }
  }
  return results;
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve) => {
    console.log(`\x1b[36m[frontend-runner]\x1b[0m ${command} ${args.join(' ')}`);
    const proc = spawn(command, args, {
      cwd: options.cwd || frontendDir,
      shell: true,
      stdio: 'inherit',
      env: { ...process.env, ...options.env },
    });

    proc.on('close', (code) => {
      resolve({ code });
    });
  });
}

export async function runFrontendTestSuite() {
  console.log('\n\x1b[1m\x1b[35m╔═══════════════════════════════════════════════════════════════════════════════╗\x1b[0m');
  console.log('\x1b[1m\x1b[35m║         AJRASAKHA LAYER 1 - REVIEWER FRONTEND SMART TEST SUITE RUNNER         ║\x1b[0m');
  console.log('\x1b[1m\x1b[35m║     Vitest Smart Execution • Multi-Scenario • RBAC & Adversarial Matrix       ║\x1b[0m');
  console.log('\x1b[1m\x1b[35m╚═══════════════════════════════════════════════════════════════════════════════╝\x1b[0m\n');

  if (!fs.existsSync(reportsDir)) {
    fs.mkdirSync(reportsDir, { recursive: true });
  }

  const resultsJsonPath = path.join(reportsDir, 'vitest-results.json');

  // Discover test suites in frontend/src
  const srcDir = path.join(frontendDir, 'src');
  const discoveredSuites = discoverTestFiles(srcDir);

  console.log(`\x1b[32m✔ Discovered ${discoveredSuites.length} Reviewer Frontend Test Suites across Core Modules\x1b[0m`);
  console.log(`Targeting JSON report output: ${resultsJsonPath}\n`);

  const vitestArgs = [
    'vitest',
    'run',
    ...discoveredSuites,
    '--reporter=json',
    `--outputFile=${resultsJsonPath}`,
  ];

  const testResult = await runCommand('npx', vitestArgs, {
    cwd: frontendDir,
    env: {
      NODE_ENV: 'test',
      VITE_FIREBASE_API_KEY: 'AIzaSyDummyKeyForTestingPurposes12345',
      VITE_FIREBASE_AUTH_DOMAIN: 'ajrasakha-test.firebaseapp.com',
      VITE_FIREBASE_PROJECT_ID: 'ajrasakha-test',
      VITE_FIREBASE_STORAGE_BUCKET: 'ajrasakha-test.appspot.com',
      VITE_FIREBASE_MESSAGING_SENDER_ID: '1234567890',
      VITE_FIREBASE_APP_ID: '1:1234567890:web:abcdef123456',
      VITE_VAPID_PUBLIC_KEY: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDZKrxZJjS5RasfzsBIgahTQnpzkspbvTfeVN3OsU',
    },
  });

  // Run format-frontend-report.js to create the detailed structured report
  console.log('\n\x1b[36m[frontend-runner]\x1b[0m Generating detailed and structured verification report (Markdown, JSON, HTML)...');
  const reporterPath = path.join(rootDir, 'testing/reporters/format-frontend-report.js');
  const reportResult = await runCommand('node', [reporterPath]);

  const finalCode = testResult.code === 0 && reportResult.code === 0 ? 0 : 1;
  return finalCode;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runFrontendTestSuite().then((code) => {
    process.exit(code);
  });
}
