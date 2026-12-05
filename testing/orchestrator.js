import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const isAll = args.includes('--all');
const layerArg = args.find((a) => a.startsWith('--layer='));
const selectedLayer = layerArg ? layerArg.split('=')[1] : null;

function runStep(title, command, cmdArgs, options = {}) {
  return new Promise((resolve) => {
    console.log(`\n\x1b[35m>>> [EXECUTING] ${title}\x1b[0m`);
    console.log(`    Command: ${command} ${cmdArgs.join(' ')}\n`);
    const proc = spawn(command, cmdArgs, {
      cwd: options.cwd || rootDir,
      shell: true,
      stdio: 'inherit',
      env: { ...process.env, ...options.env },
    });

    proc.on('close', (code) => {
      resolve({ code });
    });
  });
}

async function main() {
  console.log('\x1b[1m\x1b[32m');
  console.log('╔═══════════════════════════════════════════════════════════════════════════════╗');
  console.log('║               AJRASAKHA HYBRID AGENTIC TESTING ARCHITECTURE                  ║');
  console.log('║       Enterprise Multi-Layer CI/CD & Synthetic Verification Platform          ║');
  console.log('╚═══════════════════════════════════════════════════════════════════════════════╝');
  console.log('\x1b[0m');

  const summary = {
    layer1_apis: null,
    layer1_backend: null,
    layer1_frontend: null,
    layer1_ai: null,
    layer1_gdb_draft: null,
    layer1_mcp: null,
    layer2_contracts: null,
    layer3_synthetic: null,
  };

  // Determine what to run
  const shouldRunLayer1 = isAll || selectedLayer === '1';
  const shouldRunBackend = isAll || selectedLayer === 'backend' || selectedLayer === '1';
  const shouldRunFrontend = isAll || selectedLayer === 'frontend' || selectedLayer === '1';
  const shouldRunAi = isAll || selectedLayer === 'ai' || selectedLayer === '1';
  const shouldRunGdbDraft = isAll || selectedLayer === 'gdb-draft' || selectedLayer === '1';
  const shouldRunMcp = isAll || selectedLayer === 'mcp' || selectedLayer === '1';
  const shouldRunLayer2 = isAll || selectedLayer === '2';
  const shouldRunLayer3 = isAll || selectedLayer === '3' || (!selectedLayer && !isAll);

  if (!isAll && !selectedLayer) {
    console.log('\x1b[36mNote: Defaulting to Layer 2 (Contracts) and Layer 3 (Synthetic Journey).\x1b[0m');
    console.log('To run everything including APIs Playwright & Promptfoo, pass: \x1b[33m--all\x1b[0m\n');
  }

  // --- LAYER 1: APP-ISOLATED AGENTIC TESTING (apis/) ---
  if (shouldRunLayer1 && selectedLayer !== 'backend') {
    console.log('\n\x1b[1m--- LAYER 1: APP-ISOLATED AGENTIC TEST SUITE (apis/) ---\x1b[0m');
    console.log('Fast, isolated PR verification: Contracts, Swagger UI, Promptfoo LLM & Latency SLAs');
    const res = await runStep(
      'Layer 1: APIs Agentic Test Suite',
      'node',
      ['apis/testing/agentic-runner.js']
    );
    summary.layer1_apis = res.code === 0 ? 'PASSED' : 'FAILED';
  }

  // --- LAYER 1: REVIEWER BACKEND SMART TEST SUITE ---
  if (shouldRunBackend) {
    console.log('\n\x1b[1m--- LAYER 1: REVIEWER BACKEND SMART TEST SUITE (backend/) ---\x1b[0m');
    console.log('Validates 10 Core Reviewer Modules, Controller Edge Cases, RBAC, CIBRC & Consensus');
    const res = await runStep(
      'Layer 1: Reviewer Backend Test Suite',
      'node',
      ['testing/runners/backend-runner.js']
    );
    summary.layer1_backend = res.code === 0 ? 'PASSED' : 'FAILED';
  }

  // --- LAYER 1: REVIEWER FRONTEND SMART TEST SUITE ---
  if (shouldRunFrontend) {
    console.log('\n\x1b[1m--- LAYER 1: REVIEWER FRONTEND SMART TEST SUITE (frontend/) ---\x1b[0m');
    console.log('Validates 12 Core Reviewer Frontend Modules, Edge Cases, Consensus Workflows & Stores');
    const res = await runStep(
      'Layer 1: Reviewer Frontend Test Suite',
      'node',
      ['testing/runners/frontend-runner.js']
    );
    summary.layer1_frontend = res.code === 0 ? 'PASSED' : 'FAILED';
  }

  // --- LAYER 1: AI & LANGGRAPH MULTI-AGENT TEST SUITE ---
  if (shouldRunAi) {
    console.log('\n\x1b[1m--- LAYER 1: AI & LANGGRAPH MULTI-AGENT TEST SUITE (ai/) ---\x1b[0m');
    console.log('Validates LangGraph Multi-Agent Orchestrator, Planner, Sub-Agents, ACC, Memory & Safety Gates');
    const res = await runStep(
      'Layer 1: AI & LangGraph Multi-Agent Suite',
      'node',
      ['testing/runners/ai-runner.js']
    );
    summary.layer1_ai = res.code === 0 ? 'PASSED' : 'FAILED';
  }

  // --- LAYER 1: GDB DRAFT & ANARA RESEARCH SERVICE ---
  if (shouldRunGdbDraft) {
    console.log('\n\x1b[1m--- LAYER 1: GDB DRAFT & ANARA RESEARCH TEST SUITE (gdb-draft/) ---\x1b[0m');
    console.log('Validates Anara Research Agent, Draft Synthesis, POP API Client & Local Library Index');
    const res = await runStep(
      'Layer 1: GDB Draft Service Suite',
      'node',
      ['testing/runners/gdb-draft-runner.js']
    );
    summary.layer1_gdb_draft = res.code === 0 ? 'PASSED' : 'FAILED';
  }

  // --- LAYER 1: MODEL CONTEXT PROTOCOL (MCP) TEST SUITE ---
  if (shouldRunMcp) {
    console.log('\n\x1b[1m--- LAYER 1: MODEL CONTEXT PROTOCOL (MCP) TEST SUITE (mcp/) ---\x1b[0m');
    console.log('Validates All 11 FastMCP Servers, Unified Markets, Chemical Guards, Scenarios & Edge Cases');
    const res = await runStep(
      'Layer 1: MCP Server Validation Suite',
      'node',
      ['testing/runners/mcp-runner.js']
    );
    summary.layer1_mcp = res.code === 0 ? 'PASSED' : 'FAILED';
  }

  // --- LAYER 2: CROSS-BOUNDARY CONTRACT & SCHEMA GATEWAY ---
  if (shouldRunLayer2 || (!selectedLayer && !isAll)) {
    console.log('\n\x1b[1m--- LAYER 2: CROSS-BOUNDARY CONTRACT & SCHEMA GATEWAY ---\x1b[0m');
    console.log('Validates Interface Parity across Backend <-> Frontend, AI <-> MCP, and Microservices');
    const res = await runStep(
      'Layer 2: Contract Verification',
      'node',
      ['testing/contracts/validate-contracts.js']
    );
    summary.layer2_contracts = res.code === 0 ? 'PASSED' : 'FAILED';
  }

  // --- LAYER 3: END-TO-END SYNTHETIC FARMER-TO-GDB JOURNEY ---
  if (shouldRunLayer3) {
    console.log('\n\x1b[1m--- LAYER 3: END-TO-END AGENTIC SYNTHETIC LIFECYCLE FLOW ---\x1b[0m');
    console.log('Simulates: Farmer Query -> GDB Miss -> AI Fallback -> Reviewer System -> 3 Peer Approvals -> Moderator Ingestion -> Closed-Loop Verify');
    const res = await runStep(
      'Layer 3: Synthetic Farmer Journey',
      'node',
      ['testing/e2e-synthetic/synthetic-farmer-journey.js']
    );
    summary.layer3_synthetic = res.code === 0 ? 'PASSED' : 'FAILED';
  }

  console.log('\n\x1b[1m\x1b[36m================================================================');
  console.log('              HYBRID ARCHITECTURE EXECUTION SUMMARY             ');
  console.log('================================================================\x1b[0m');

  if (summary.layer1_apis) {
    const badge = summary.layer1_apis === 'PASSED' ? '\x1b[32mPASSED\x1b[0m' : '\x1b[31mFAILED\x1b[0m';
    console.log(`Layer 1 (App-Isolated CI - apis/):       ${badge}`);
  }
  if (summary.layer1_backend) {
    const badge = summary.layer1_backend === 'PASSED' ? '\x1b[32mPASSED\x1b[0m' : '\x1b[31mFAILED\x1b[0m';
    console.log(`Layer 1 (Reviewer Backend Smart Suite):  ${badge}`);
  }
  if (summary.layer1_frontend) {
    const badge = summary.layer1_frontend === 'PASSED' ? '\x1b[32mPASSED\x1b[0m' : '\x1b[31mFAILED\x1b[0m';
    console.log(`Layer 1 (Reviewer Frontend Smart Suite): ${badge}`);
  }
  if (summary.layer1_ai) {
    const badge = summary.layer1_ai === 'PASSED' ? '\x1b[32mPASSED\x1b[0m' : '\x1b[31mFAILED\x1b[0m';
    console.log(`Layer 1 (AI & LangGraph Multi-Agent):    ${badge}`);
  }
  if (summary.layer1_gdb_draft) {
    const badge = summary.layer1_gdb_draft === 'PASSED' ? '\x1b[32mPASSED\x1b[0m' : '\x1b[31mFAILED\x1b[0m';
    console.log(`Layer 1 (GDB Draft & Anara Research):    ${badge}`);
  }
  if (summary.layer1_mcp) {
    const badge = summary.layer1_mcp === 'PASSED' ? '\x1b[32mPASSED\x1b[0m' : '\x1b[31mFAILED\x1b[0m';
    console.log(`Layer 1 (MCP Servers Smart Suite):       ${badge}`);
  }
  if (summary.layer2_contracts) {
    const badge = summary.layer2_contracts === 'PASSED' ? '\x1b[32mPASSED\x1b[0m' : '\x1b[31mFAILED\x1b[0m';
    console.log(`Layer 2 (Cross-Boundary Contract Gate):   ${badge}`);
  }
  if (summary.layer3_synthetic) {
    const badge = summary.layer3_synthetic === 'PASSED' ? '\x1b[32mPASSED\x1b[0m' : '\x1b[31mFAILED\x1b[0m';
    console.log(`Layer 3 (E2E Synthetic Farmer Journey):   ${badge}`);
  }
  console.log('\x1b[36m================================================================\x1b[0m\n');

  const hasFailures = Object.values(summary).some((s) => s === 'FAILED');
  process.exit(hasFailures ? 1 : 0);
}

main().catch((err) => {
  console.error('Orchestrator failed:', err);
  process.exit(1);
});
