import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

/**
 * Resolve changed files and per-file modified line ranges from git or explicit CLI file list.
 */
export function getChangedFiles(rootDir, options = {}) {
  const { base = 'origin/main', staged = false, working = false, files = [] } = options;

  if (files && files.length > 0) {
    return files
      .map((f) => f.trim().replace(/\\/g, '/'))
      .filter((f) => f && fs.existsSync(path.join(rootDir, f)))
      .map((filePath) => ({
        filePath,
        status: 'M',
        changedLines: [],
        diffText: '',
      }));
  }

  let diffCmd;
  if (staged) {
    diffCmd = 'git diff --cached --name-status';
  } else if (working) {
    diffCmd = 'git diff --name-status HEAD';
  } else {
    // Check if base ref exists; fallback to HEAD~1
    const baseRef = resolveGitBase(rootDir, base);
    diffCmd = baseRef ? `git diff --name-status ${baseRef}...HEAD` : 'git diff --name-status HEAD~1..HEAD';
  }

  let raw = '';
  try {
    raw = execSync(diffCmd, { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch {
    try {
      raw = execSync('git diff --name-status HEAD~1..HEAD', {
        cwd: rootDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch {
      raw = '';
    }
  }

  // In working mode also pick up untracked files
  const entries = [];
  const seen = new Set();

  if (raw) {
    for (const line of raw.split(/\r?\n/)) {
      const parts = line.trim().split(/\t+/);
      if (parts.length < 2) continue;
      const status = parts[0].charAt(0);
      const filePath = (parts[2] || parts[1]).replace(/\\/g, '/');
      if (status === 'D' || seen.has(filePath)) continue;
      seen.add(filePath);
      entries.push({ filePath, status });
    }
  }

  if (working) {
    try {
      const untracked = execSync('git ls-files --others --exclude-standard', {
        cwd: rootDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      for (const line of untracked.split(/\r?\n/)) {
        const filePath = line.trim().replace(/\\/g, '/');
        if (filePath && !seen.has(filePath)) {
          seen.add(filePath);
          entries.push({ filePath, status: 'A' });
        }
      }
    } catch {
      // Ignore untracked lookup failures
    }
  }

  return entries.map(({ filePath, status }) => {
    const { changedLines, diffText } = getFileDiffDetails(rootDir, filePath, { base, staged, working });
    return { filePath, status, changedLines, diffText };
  });
}

function resolveGitBase(rootDir, preferredBase) {
  const candidates = [preferredBase, 'main', 'origin/main'].filter(Boolean);
  for (const ref of candidates) {
    try {
      execSync(`git rev-parse --verify "${ref}"`, { cwd: rootDir, stdio: 'ignore' });
      return ref;
    } catch {
      // try next
    }
  }
  return null;
}

function getFileDiffDetails(rootDir, filePath, { base, staged, working }) {
  let cmd;
  if (staged) {
    cmd = `git diff --cached -U3 -- "${filePath}"`;
  } else if (working) {
    cmd = `git diff -U3 HEAD -- "${filePath}"`;
  } else {
    const baseRef = resolveGitBase(rootDir, base);
    cmd = baseRef ? `git diff -U3 ${baseRef}...HEAD -- "${filePath}"` : `git diff -U3 HEAD~1..HEAD -- "${filePath}"`;
  }

  let diffText = '';
  try {
    diffText = execSync(cmd, { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    diffText = '';
  }

  const changedLines = parseChangedLineNumbers(diffText);
  return { changedLines, diffText };
}

/**
 * Parse unified diff hunk headers (@@ -a,b +c,d @@) into 1-based line numbers in the new file.
 */
export function parseChangedLineNumbers(diffText) {
  if (!diffText) return [];
  const ranges = [];
  const hunkRegex = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm;
  let match;
  while ((match = hunkRegex.exec(diffText)) !== null) {
    const start = Number(match[1]);
    const count = match[2] !== undefined ? Number(match[2]) : 1;
    if (count > 0) {
      ranges.push({ start, end: start + count - 1 });
    }
  }
  return ranges;
}

/**
 * Check whether a symbol span [startLine, endLine] intersects any changed diff range.
 * If changedLines is empty (e.g., --files or untracked file), returns true.
 */
export function intersectsDiff(startLine, endLine, changedLines) {
  if (!changedLines || changedLines.length === 0) return true;
  if (!startLine || !endLine) return true;
  return changedLines.some((r) => r.start <= endLine && r.end >= startLine);
}

/**
 * Skip files that are already tests, configs, reports, docs, or lockfiles.
 */
export function isTestOrNonSourceFile(filePath) {
  const norm = filePath.replace(/\\/g, '/');
  if (
    /\.(test|spec)\.[jt]sx?$/i.test(norm) ||
    /(^|\/)test_[^/]+\.py$/i.test(norm) ||
    /(^|\/)[^/]+_test\.py$/i.test(norm) ||
    /(^|\/)conftest\.py$/i.test(norm) ||
    /(^|\/)__init__\.py$/i.test(norm) ||
    /(^|\/)(reports|node_modules|\.venv|dist|build|\.git)\//.test(norm) ||
    /\.(md|json|ya?ml|lock|txt|html|css|svg|png|jpg|ico|log|env|example|sh|groovy|Dockerfile)$/i.test(norm) ||
    norm.startsWith('testing/') ||
    norm.startsWith('docs/') ||
    norm.startsWith('.github/')
  ) {
    return true;
  }
  return false;
}

/**
 * Classify a changed source file into its layer, domain, and target test location
 * following Ajrasakha's Layer 1 auto-discovery conventions.
 */
export function classifyChangedFile(filePath) {
  const norm = filePath.replace(/\\/g, '/');
  if (isTestOrNonSourceFile(norm)) {
    return { supported: false, reason: 'non-source or existing test file', filePath: norm };
  }

  // 0. ACC app codebase moved to the standalone vicharanashala/acc-ajrasakha repo
  if (norm.startsWith('acc/')) {
    return {
      supported: false,
      reason: 'acc/ moved to standalone repository vicharanashala/acc-ajrasakha (with its own Jenkinsfile and Vitest suites)',
      filePath: norm,
    };
  }

  // 1. Reviewer Backend: backend/src/modules/<mod>/... and backend/src/shared/...
  const beCtrlMatch = norm.match(/^backend\/src\/modules\/([^/]+)\/controllers\/([^/]+)\.ts$/);
  if (beCtrlMatch) {
    const [, moduleName, baseName] = beCtrlMatch;
    return {
      supported: true,
      layer: 'backend',
      kind: 'controller',
      moduleName,
      baseName,
      filePath: norm,
      primaryTestPath: `backend/src/modules/${moduleName}/tests/${baseName}.test.ts`,
      diffTestPath: `backend/src/modules/${moduleName}/tests/${baseName}.diff.test.ts`,
    };
  }

  const beSvcMatch = norm.match(/^backend\/src\/modules\/([^/]+)\/services\/([^/]+)\.ts$/);
  if (beSvcMatch) {
    const [, moduleName, baseName] = beSvcMatch;
    return {
      supported: true,
      layer: 'backend',
      kind: 'service',
      moduleName,
      baseName,
      filePath: norm,
      primaryTestPath: `backend/src/modules/${moduleName}/tests/${baseName}.test.ts`,
      diffTestPath: `backend/src/modules/${moduleName}/tests/${baseName}.diff.test.ts`,
    };
  }

  const beModOtherMatch = norm.match(/^backend\/src\/modules\/([^/]+)\/(repositories|utils|helpers)\/(?:.+\/)?([^/]+)\.ts$/);
  if (beModOtherMatch) {
    const [, moduleName, area, baseName] = beModOtherMatch;
    return {
      supported: true,
      layer: 'backend',
      kind: area === 'repositories' ? 'service' : 'ts-module',
      moduleName,
      baseName,
      filePath: norm,
      primaryTestPath: `backend/src/modules/${moduleName}/tests/${baseName}.test.ts`,
      diffTestPath: `backend/src/modules/${moduleName}/tests/${baseName}.diff.test.ts`,
    };
  }

  const beSharedMatch = norm.match(/^backend\/src\/shared\/(?:.+\/)?([^/]+)\.ts$/);
  if (beSharedMatch && !/\/interfaces\//.test(norm) && !norm.endsWith('/index.ts')) {
    const baseName = beSharedMatch[1];
    return {
      supported: true,
      layer: 'backend',
      kind: /\/repositories\//.test(norm) ? 'service' : 'ts-module',
      moduleName: 'shared',
      baseName,
      filePath: norm,
      primaryTestPath: `backend/src/shared/__tests__/${baseName}.test.ts`,
      diffTestPath: `backend/src/shared/__tests__/${baseName}.diff.test.ts`,
    };
  }

  // 2. Frontend: frontend/src/features/<feat>/... and common src areas
  const feFeatMatch = norm.match(/^frontend\/src\/features\/([^/]+)\/(?:.+\/)?([^/]+)\.[jt]sx?$/);
  if (feFeatMatch && !norm.endsWith('routeTree.gen.ts')) {
    const [, featureName, baseName] = feFeatMatch;
    return {
      supported: true,
      layer: 'frontend',
      kind: 'feature',
      moduleName: featureName,
      baseName,
      filePath: norm,
      primaryTestPath: `frontend/src/features/${featureName}/tests/${baseName}.test.ts`,
      diffTestPath: `frontend/src/features/${featureName}/tests/${baseName}.diff.test.ts`,
    };
  }

  const feSharedMatch = norm.match(
    /^frontend\/src\/(utils|stores|lib|components|hooks|services|routes|shared)\/(?:.+\/)?([^/]+)\.[jt]sx?$/
  );
  if (feSharedMatch && !norm.endsWith('routeTree.gen.ts')) {
    const [, area, baseName] = feSharedMatch;
    return {
      supported: true,
      layer: 'frontend',
      kind: 'shared',
      moduleName: area,
      baseName,
      filePath: norm,
      primaryTestPath: `frontend/src/${area}/__tests__/${baseName}.test.ts`,
      diffTestPath: `frontend/src/${area}/__tests__/${baseName}.diff.test.ts`,
    };
  }

  // 3. Testers Dashboard Backend
  const tdMatch = norm.match(/^testers-dashboard\/backend\/(?:([^/]+)\/)*([^/]+)\.ts$/);
  if (tdMatch) {
    const baseName = tdMatch[2];
    return {
      supported: true,
      layer: 'testers-dashboard',
      kind: 'ts-module',
      moduleName: 'testers-dashboard',
      baseName,
      filePath: norm,
      primaryTestPath: `testers-dashboard/backend/tests/${baseName}.test.ts`,
      diffTestPath: `testers-dashboard/backend/tests/${baseName}.diff.test.ts`,
    };
  }

  // 4. Microservices in apis/<service>/.../*.py
  const apisPyMatch = norm.match(/^apis\/([^/]+)\/(?:.+\/)?([^/]+)\.py$/);
  if (apisPyMatch && apisPyMatch[1] !== 'testing') {
    const [, serviceName, baseName] = apisPyMatch;
    const sanitizedSvc = serviceName.replace(/[^a-zA-Z0-9_]/g, '_');
    return {
      supported: true,
      layer: 'apis',
      kind: 'python-api',
      moduleName: serviceName,
      baseName,
      filePath: norm,
      primaryTestPath: `apis/${serviceName}/tests/test_auto_${baseName}.py`,
      diffTestPath: `apis/${serviceName}/tests/test_auto_${baseName}.py`,
      playwrightSpecPath: `apis/testing/e2e-api/${sanitizedSvc}.auto.spec.ts`,
    };
  }

  // 5. GDB Draft Service: gdb-draft/*.py
  const gdbMatch = norm.match(/^gdb-draft\/(?:.+\/)?([^/]+)\.py$/);
  if (gdbMatch) {
    const baseName = gdbMatch[1];
    return {
      supported: true,
      layer: 'gdb-draft',
      kind: 'python-service',
      moduleName: 'gdb-draft',
      baseName,
      filePath: norm,
      primaryTestPath: `gdb-draft/tests/test_auto_${baseName}.py`,
      diffTestPath: `gdb-draft/tests/test_auto_${baseName}.py`,
    };
  }

  // 6. MCP Servers: mcp/mcp_containers/<name>/*.py, mcp/<subdir>/*.py (e.g. other_markets), or mcp/<name>.py
  const mcpContainerMatch = norm.match(/^mcp\/mcp_containers\/([^/]+)\/(?:.+\/)?([^/]+)\.py$/);
  if (mcpContainerMatch) {
    const [, containerName, baseName] = mcpContainerMatch;
    const safeName = containerName.replace(/[^a-zA-Z0-9_]/g, '_');
    return {
      supported: true,
      layer: 'mcp',
      kind: 'mcp-container',
      moduleName: containerName,
      baseName,
      filePath: norm,
      primaryTestPath: `mcp/tests/test_auto_${safeName}_${baseName}.py`,
      diffTestPath: `mcp/tests/test_auto_${safeName}_${baseName}.py`,
    };
  }

  const mcpSubdirMatch = norm.match(/^mcp\/([^/]+)\/(?:.+\/)?([^/]+)\.py$/);
  if (mcpSubdirMatch && !['tests', 'reports', 'scripts', 'systemd', '__pycache__'].includes(mcpSubdirMatch[1])) {
    const [, dirName, baseName] = mcpSubdirMatch;
    const safeName = dirName.replace(/[^a-zA-Z0-9_]/g, '_');
    return {
      supported: true,
      layer: 'mcp',
      kind: 'mcp-module',
      moduleName: dirName,
      baseName,
      filePath: norm,
      primaryTestPath: `mcp/tests/test_auto_${safeName}_${baseName}.py`,
      diffTestPath: `mcp/tests/test_auto_${safeName}_${baseName}.py`,
    };
  }

  const mcpRootMatch = norm.match(/^mcp\/([^/]+)\.py$/);
  if (mcpRootMatch) {
    const baseName = mcpRootMatch[1];
    return {
      supported: true,
      layer: 'mcp',
      kind: 'mcp-module',
      moduleName: 'mcp',
      baseName,
      filePath: norm,
      primaryTestPath: `mcp/tests/test_auto_${baseName}.py`,
      diffTestPath: `mcp/tests/test_auto_${baseName}.py`,
    };
  }

  // 7. AI & LangGraph: map into dirs discovered by testing/runners/ai-runner.js
  const aiToolMatch = norm.match(/^ai\/ajrasakha\/tools\/(answer_shortener|daily_price|golden)\/(?:.+\/)?([^/]+)\.py$/);
  if (aiToolMatch) {
    const [, toolName, baseName] = aiToolMatch;
    return {
      supported: true,
      layer: 'ai',
      kind: 'ai-tool',
      moduleName: toolName,
      baseName,
      filePath: norm,
      primaryTestPath: `ai/ajrasakha/tools/${toolName}/tests/test_auto_${baseName}.py`,
      diffTestPath: `ai/ajrasakha/tools/${toolName}/tests/test_auto_${baseName}.py`,
    };
  }

  const aiAgentMatch = norm.match(/^ai\/ajrasakha\/(?:agents|utils|prompts|schemas|location)\/(?:.+\/)?([^/]+)\.py$/);
  if (aiAgentMatch) {
    const baseName = aiAgentMatch[1];
    return {
      supported: true,
      layer: 'ai',
      kind: 'ai-agent',
      moduleName: 'agents',
      baseName,
      filePath: norm,
      primaryTestPath: `ai/ajrasakha/agents/tests/test_auto_${baseName}.py`,
      diffTestPath: `ai/ajrasakha/agents/tests/test_auto_${baseName}.py`,
    };
  }

  const aiOtherMatch = norm.match(/^ai\/ajrasakha\/([^/]+)\/(?:.+\/)?([^/]+)\.py$/);
  if (aiOtherMatch && !['tests', 'tools', '__pycache__'].includes(aiOtherMatch[1])) {
    const [, pkgName, baseName] = aiOtherMatch;
    return {
      supported: true,
      layer: 'ai',
      kind: 'ai-module',
      moduleName: pkgName,
      baseName,
      filePath: norm,
      primaryTestPath: `ai/ajrasakha/${pkgName}/tests/test_auto_${baseName}.py`,
      diffTestPath: `ai/ajrasakha/${pkgName}/tests/test_auto_${baseName}.py`,
    };
  }

  return { supported: false, reason: 'path outside automated test generator rules', filePath: norm };
}
