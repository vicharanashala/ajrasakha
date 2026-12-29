import fs from 'fs';
import path from 'path';

const MAX_CONTEXT_FILE_CHARS = 3500;
const MAX_TOTAL_DEPS_CHARS = 22000;

/**
 * Collect rich cross-file context for QA-grade LLM test generation:
 * - Full changed source file
 * - Resolved local imported files (DTO validators, interfaces, services, Pydantic models, config)
 * - Existing neighbor test files in the same module (conventions + already-covered test names)
 */
export function collectRichContext(rootDir, { sourcePath, outRelPath }) {
  const absSource = path.join(rootDir, sourcePath);
  const sourceContent = fs.existsSync(absSource)
    ? fs.readFileSync(absSource, 'utf8')
    : '';

  const relatedFiles = resolveRelatedFiles(rootDir, sourcePath, sourceContent);
  const existingTests = collectExistingModuleTests(rootDir, outRelPath);

  return {
    sourcePath,
    sourceContent: sourceContent.slice(0, 14000),
    relatedFiles,
    existingTests,
  };
}

function resolveRelatedFiles(rootDir, sourcePath, sourceContent) {
  const results = [];
  let totalChars = 0;
  const seen = new Set([sourcePath]);
  const srcDir = path.dirname(path.join(rootDir, sourcePath));

  const tryAdd = (absCandidate, label) => {
    if (totalChars >= MAX_TOTAL_DEPS_CHARS) return;
    if (!fs.existsSync(absCandidate) || !fs.statSync(absCandidate).isFile()) return;
    const rel = path.relative(rootDir, absCandidate).replace(/\\/g, '/');
    if (seen.has(rel)) return;
    seen.add(rel);
    const content = fs.readFileSync(absCandidate, 'utf8').slice(0, MAX_CONTEXT_FILE_CHARS);
    totalChars += content.length;
    results.push({ relPath: rel, label, content });
  };

  if (sourcePath.endsWith('.ts') || sourcePath.endsWith('.tsx')) {
    // First prioritize same-module interfaces & validators so core contracts are never crowded out
    const modMatch = sourcePath.match(/^(backend\/src\/modules\/[^/]+)\//);
    if (modMatch) {
      const modAbs = path.join(rootDir, modMatch[1]);
      for (const sub of ['interfaces', 'classes/validators']) {
        const subDir = path.join(modAbs, sub);
        if (fs.existsSync(subDir)) {
          for (const f of fs.readdirSync(subDir).slice(0, 4)) {
            if (f.endsWith('.ts')) tryAdd(path.join(subDir, f), sub);
          }
        }
      }
    }

    // Then resolve relative TS imports and #root / @ aliases
    const importRegex = /from\s+['"]([^'"]+)['"]/g;
    let m;
    while ((m = importRegex.exec(sourceContent)) !== null) {
      const spec = m[1];
      let baseCandidate = null;
      if (spec.startsWith('.')) {
        baseCandidate = path.resolve(srcDir, spec.replace(/\.js$/, ''));
      } else if (spec.startsWith('#root/')) {
        baseCandidate = path.join(rootDir, 'backend/src', spec.slice('#root/'.length).replace(/\.js$/, ''));
      } else if (spec.startsWith('#shared/')) {
        baseCandidate = path.join(rootDir, 'backend/src/shared', spec.slice('#shared/'.length).replace(/\.js$/, ''));
      } else if (spec.startsWith('@/')) {
        baseCandidate = path.join(rootDir, 'frontend/src', spec.slice('@/'.length));
      }

      if (baseCandidate) {
        for (const ext of ['', '.ts', '.tsx', '/index.ts']) {
          const p = baseCandidate + ext;
          if (fs.existsSync(p) && fs.statSync(p).isFile()) {
            const label = p.includes('validator') || p.includes('Response')
              ? 'DTO/Validator'
              : p.includes('interface')
              ? 'Interface'
              : p.includes('service')
              ? 'Service'
              : 'Dependency';
            tryAdd(p, label);
            break;
          }
        }
      }
    }
  } else if (sourcePath.endsWith('.py')) {
    // Look for sibling models.py, config.py, schemas.py, conftest.py, and local package imports
    const candidates = ['models.py', 'schemas.py', 'config.py', 'conftest.py', 'data.py'];
    for (const c of candidates) {
      tryAdd(path.join(srcDir, c), 'Sibling Python Module');
    }
    // Check one level into local subpackages (e.g. apis/writing_assistant/assistant/models.py)
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== '__pycache__' && entry.name !== 'tests') {
        for (const c of candidates) {
          tryAdd(path.join(srcDir, entry.name, c), 'Package Module');
        }
      }
    }
  }

  return results;
}

function collectExistingModuleTests(rootDir, outRelPath) {
  const testDir = path.dirname(path.join(rootDir, outRelPath));
  if (!fs.existsSync(testDir)) {
    return { examples: [], coveredTestNames: [] };
  }

  const examples = [];
  const coveredTestNames = [];
  let totalExampleChars = 0;

  for (const entry of fs.readdirSync(testDir)) {
    if (!/(\.test\.[jt]sx?|\.spec\.[jt]sx?|^test_.*\.py)$/.test(entry)) continue;
    if (entry.includes('.diff.') || entry.startsWith('test_auto_')) continue;

    const full = path.join(testDir, entry);
    const content = fs.readFileSync(full, 'utf8');

    // Collect existing test names so LLM does not duplicate them
    const tsNames = [...content.matchAll(/\b(?:it|test)\(\s*['"`]([^'"`]+)['"`]/g)].map((m) => m[1]);
    const pyNames = [...content.matchAll(/^(?:async\s+)?def\s+(test_[a-zA-Z0-9_]+)/gm)].map((m) => m[1]);
    coveredTestNames.push(...tsNames, ...pyNames);

    if (totalExampleChars < 5500) {
      const slice = content.slice(0, 3000);
      totalExampleChars += slice.length;
      examples.push({ fileName: entry, content: slice });
    }
  }

  // Also include mcp/tests/conftest.py when generating MCP tests
  if (outRelPath.startsWith('mcp/tests/')) {
    const conftestPath = path.join(rootDir, 'mcp/tests/conftest.py');
    if (fs.existsSync(conftestPath)) {
      examples.unshift({
        fileName: 'conftest.py',
        content: fs.readFileSync(conftestPath, 'utf8').slice(0, 2500),
      });
    }
  }

  return {
    examples,
    coveredTestNames: [...new Set(coveredTestNames)].slice(0, 60),
  };
}
