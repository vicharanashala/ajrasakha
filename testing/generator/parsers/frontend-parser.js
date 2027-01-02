import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { intersectsDiff } from '../diff-analyzer.js';

const require = createRequire(import.meta.url);

function loadTypeScript(rootDir) {
  const candidates = [
    path.join(rootDir, 'frontend/node_modules/typescript'),
    path.join(rootDir, 'backend/node_modules/typescript'),
    'typescript',
  ];
  for (const cand of candidates) {
    try {
      return require(cand);
    } catch {
      // try next
    }
  }
  return null;
}

/**
 * Parse a TypeScript/TSX file from frontend/ or testers-dashboard/backend/
 * into exported symbols for Vitest test generation.
 */
export function parseFrontendOrTsFile(rootDir, relFilePath, changedLines = []) {
  const absPath = path.join(rootDir, relFilePath);
  if (!fs.existsSync(absPath)) return null;
  const sourceText = fs.readFileSync(absPath, 'utf8');
  const ts = loadTypeScript(rootDir);

  if (!ts) {
    return parseRegexFallback(relFilePath, sourceText, changedLines);
  }

  const isTsx = relFilePath.endsWith('.tsx') || relFilePath.endsWith('.jsx');
  const sourceFile = ts.createSourceFile(
    relFilePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    isTsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

  const exports = [];

  const isExported = (node) =>
    (node.modifiers || []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

  const getSpan = (node) => ({
    startLine: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
    endLine: sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1,
  });

  ts.forEachChild(sourceFile, (node) => {
    if (!isExported(node)) return;

    if (ts.isFunctionDeclaration(node) && node.name) {
      const span = getSpan(node);
      exports.push({
        kind: node.name.text.startsWith('use') ? 'hook' : /^[A-Z]/.test(node.name.text) && isTsx ? 'component' : 'function',
        name: node.name.text,
        isAsync: (node.modifiers || []).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword),
        params: node.parameters.map((p) => ({
          name: p.name.getText(sourceFile),
          type: p.type ? p.type.getText(sourceFile) : 'any',
        })),
        touchedByDiff: intersectsDiff(span.startLine, span.endLine, changedLines),
        ...span,
      });
    } else if (ts.isVariableStatement(node)) {
      const span = getSpan(node);
      for (const decl of node.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        const name = decl.name.text;
        const init = decl.initializer;
        const isFn = init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
        if (isFn) {
          exports.push({
            kind: name.startsWith('use') ? 'hook' : /^[A-Z]/.test(name) && isTsx ? 'component' : 'function',
            name,
            isAsync: (init.modifiers || []).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword),
            params: init.parameters.map((p) => ({
              name: p.name.getText(sourceFile),
              type: p.type ? p.type.getText(sourceFile) : 'any',
            })),
            touchedByDiff: intersectsDiff(span.startLine, span.endLine, changedLines),
            ...span,
          });
        } else {
          exports.push({
            kind: 'const',
            name,
            isAsync: false,
            params: [],
            touchedByDiff: intersectsDiff(span.startLine, span.endLine, changedLines),
            ...span,
          });
        }
      }
    } else if (ts.isClassDeclaration(node) && node.name) {
      const span = getSpan(node);
      const methods = node.members
        .filter((m) => ts.isMethodDeclaration(m) && m.name)
        .map((m) => m.name.getText(sourceFile));
      exports.push({
        kind: 'class',
        name: node.name.text,
        methods,
        isAsync: false,
        params: [],
        touchedByDiff: intersectsDiff(span.startLine, span.endLine, changedLines),
        ...span,
      });
    }
  });

  return { relFilePath, exports };
}

function parseRegexFallback(relFilePath, sourceText, changedLines) {
  const exports = [];
  const fnRegex = /export\s+(?:async\s+)?function\s+(\w+)\s*\(([^)]*)\)/g;
  let m;
  while ((m = fnRegex.exec(sourceText)) !== null) {
    exports.push({
      kind: m[1].startsWith('use') ? 'hook' : 'function',
      name: m[1],
      isAsync: /export\s+async\s+function/.test(m[0]),
      params: m[2]
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => ({ name: p.split(':')[0].trim(), type: p.split(':')[1]?.trim() || 'any' })),
      touchedByDiff: changedLines.length === 0,
    });
  }
  return { relFilePath, exports };
}
