import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { intersectsDiff } from '../diff-analyzer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const astHelperPath = path.join(__dirname, 'python-ast-helper.py');

export function resolvePythonBin(rootDir) {
  const candidates = [
    process.env.PYTHON_BIN,
    process.platform === 'win32'
      ? path.join(rootDir, 'ai/.venv/Scripts/python.exe')
      : path.join(rootDir, 'ai/.venv/bin/python'),
    'python',
    'python3',
  ].filter(Boolean);

  for (const cand of candidates) {
    if (cand.includes('/') || cand.includes('\\')) {
      if (fs.existsSync(cand)) return cand;
    } else {
      return cand;
    }
  }
  return 'python';
}

export function parsePythonFile(rootDir, relFilePath, changedLines = []) {
  const absPath = path.join(rootDir, relFilePath);
  if (!fs.existsSync(absPath)) return null;

  const pythonBin = resolvePythonBin(rootDir);
  let raw = '';
  try {
    raw = execFileSync(pythonBin, [astHelperPath, absPath], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    return { relFilePath, error: err.message, routes: [], mcpTools: [], functions: [], classes: [], models: {} };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { relFilePath, error: 'Failed to parse AST JSON', routes: [], mcpTools: [], functions: [], classes: [], models: {} };
  }

  if (parsed.error) {
    return { relFilePath, error: parsed.error, routes: [], mcpTools: [], functions: [], classes: [], models: {} };
  }

  const annotate = (items) =>
    (items || []).map((item) => ({
      ...item,
      touchedByDiff: intersectsDiff(item.startLine, item.endLine, changedLines),
    }));

  return {
    relFilePath,
    fastapiApps: parsed.fastapiApps || [],
    fastmcpVars: parsed.fastmcpVars || [],
    models: parsed.models || {},
    routes: annotate(parsed.routes),
    mcpTools: annotate(parsed.mcpTools),
    functions: annotate(parsed.functions),
    classes: annotate(parsed.classes),
  };
}
