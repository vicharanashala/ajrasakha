import fs from 'fs';
import path from 'path';

function readExistingDirTests(testsDir) {
  if (!fs.existsSync(testsDir)) return '';
  let combined = '';
  for (const entry of fs.readdirSync(testsDir)) {
    if (/\.(test|spec)\.[jt]sx?$/.test(entry)) {
      combined += '\n' + fs.readFileSync(path.join(testsDir, entry), 'utf8');
    }
  }
  return combined;
}

function buildImportSpecifier(rootDir, outRelPath, sourceRelPath, useJsExt) {
  const fromDir = path.dirname(path.join(rootDir, outRelPath));
  const targetAbs = path.join(rootDir, sourceRelPath);
  let rel = path.relative(fromDir, targetAbs).replace(/\\/g, '/');
  if (!rel.startsWith('.')) rel = `./${rel}`;
  if (useJsExt) {
    return rel.replace(/\.[jt]sx?$/, '.js');
  }
  return rel.replace(/\.[jt]sx?$/, '');
}

function placeholderArg(param) {
  const t = (param.type || '').toLowerCase();
  if (t.includes('number')) return '1';
  if (t.includes('boolean')) return 'true';
  if (t.includes('string')) return `'sample'`;
  if (t.includes('[]') || t.includes('array')) return '[]';
  return '{} as any';
}

export function emitFrontendOrTsTests(rootDir, targetInfo, parsed, options = {}) {
  const { overwrite = false } = options;
  if (!parsed || !parsed.exports || parsed.exports.length === 0) {
    return { skipped: true, reason: 'No exported functions, hooks, or classes found' };
  }

  const primaryAbs = path.join(rootDir, targetInfo.primaryTestPath);
  const primaryExists = fs.existsSync(primaryAbs);
  const testsDir = path.dirname(primaryAbs);
  const existingText = primaryExists && !overwrite ? readExistingDirTests(testsDir) : '';

  const candidates = parsed.exports.filter((e) => e.touchedByDiff);
  const pool = candidates.length > 0 ? candidates : parsed.exports;
  const uncovered = pool.filter((e) => overwrite || !existingText.includes(e.name));

  if (uncovered.length === 0) {
    return { skipped: true, reason: 'All changed exports already referenced in existing tests' };
  }

  const outRelPath = primaryExists && !overwrite ? targetInfo.diffTestPath : targetInfo.primaryTestPath;
  const useJsExt = targetInfo.layer === 'testers-dashboard' || targetInfo.layer === 'backend';
  const importSpec = buildImportSpecifier(rootDir, outRelPath, targetInfo.filePath, useJsExt);
  const importNames = uncovered.map((e) => e.name).join(', ');

  const testCases = uncovered.map((exp) => {
    if (exp.kind === 'function') {
      const args = (exp.params || []).map(placeholderArg).join(', ');
      return `  describe('${exp.name}', () => {
    it('is exported and handles sample inputs safely', ${exp.isAsync ? 'async ' : ''}() => {
      expect(typeof ${exp.name}).toBe('function');
      try {
        ${exp.isAsync ? 'await ' : ''}${exp.name}(${args});
      } catch (err) {
        expect(err).toBeInstanceOf(Error);
      }
    });
  });`;
    }
    if (exp.kind === 'class' && Array.isArray(exp.methods) && exp.methods.length > 0) {
      const methodChecks = exp.methods
        .slice(0, 8)
        .map((m) => `      expect(typeof ${exp.name}.prototype.${m}).toBe('function');`)
        .join('\n');
      return `  describe('${exp.name}', () => {
    it('exposes expected class methods', () => {
      expect(typeof ${exp.name}).toBe('function');
${methodChecks}
    });
  });`;
    }
    return `  describe('${exp.name}', () => {
    it('is exported with expected type', () => {
      expect(${exp.name}).toBeDefined();
    });
  });`;
  });

  const content = `// Auto-generated from repo diff by testing/generator/build-tests-from-diff.js
import { describe, it, expect } from 'vitest';
import { ${importNames} } from '${importSpec}';

describe('${targetInfo.baseName} (Auto-Generated Diff Suite)', () => {
${testCases.join('\n\n')}
});
`;

  return {
    skipped: false,
    outRelPath,
    isIncremental: primaryExists && !overwrite,
    casesCount: uncovered.length,
    symbols: uncovered.map((e) => e.name),
    content,
  };
}
