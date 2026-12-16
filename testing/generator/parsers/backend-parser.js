import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { intersectsDiff } from '../diff-analyzer.js';

const require = createRequire(import.meta.url);

function loadTypeScript(rootDir) {
  const candidates = [
    path.join(rootDir, 'backend/node_modules/typescript'),
    path.join(rootDir, 'frontend/node_modules/typescript'),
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
 * Parse a backend TypeScript controller or service file into structured metadata
 * for deterministic Vitest test generation.
 */
export function parseBackendFile(rootDir, relFilePath, changedLines = []) {
  const absPath = path.join(rootDir, relFilePath);
  if (!fs.existsSync(absPath)) return null;
  const sourceText = fs.readFileSync(absPath, 'utf8');
  const ts = loadTypeScript(rootDir);

  if (ts) {
    return parseWithTypeScriptAst(ts, rootDir, relFilePath, sourceText, changedLines);
  }
  return parseWithRegexFallback(relFilePath, sourceText, changedLines);
}

function getLineSpan(sourceFile, node) {
  const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
  return { startLine: start, endLine: end };
}

function getDecorators(ts, node) {
  if (typeof ts.getDecorators === 'function') {
    return ts.getDecorators(node) || [];
  }
  return node.decorators || [];
}

function parseDecoratorCall(ts, dec, sourceFile) {
  const expr = dec.expression;
  if (ts.isCallExpression(expr)) {
    const name = expr.expression.getText(sourceFile);
    const args = expr.arguments.map((a) => a.getText(sourceFile));
    return { name, args };
  }
  return { name: expr.getText(sourceFile), args: [] };
}

function unquote(str) {
  if (!str) return '';
  return str.replace(/^['"`]|['"`]$/g, '');
}

function parseWithTypeScriptAst(ts, rootDir, relFilePath, sourceText, changedLines) {
  const sourceFile = ts.createSourceFile(relFilePath, sourceText, ts.ScriptTarget.Latest, true);
  const imports = [];

  for (const stmt of sourceFile.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.moduleSpecifier) {
      const modulePath = unquote(stmt.moduleSpecifier.getText(sourceFile));
      const named = [];
      if (stmt.importClause?.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
        for (const el of stmt.importClause.namedBindings.elements) {
          named.push(el.name.text);
        }
      }
      imports.push({ modulePath, named });
    }
  }

  const classes = [];
  ts.forEachChild(sourceFile, (node) => {
    if (!ts.isClassDeclaration(node) || !node.name) return;

    const className = node.name.text;
    const classDecs = getDecorators(ts, node).map((d) => parseDecoratorCall(ts, d, sourceFile));
    const jsonCtrl = classDecs.find((d) => d.name === 'JsonController');
    const baseRoute = jsonCtrl ? unquote(jsonCtrl.args[0] || '') : '';
    const classAuthorized = classDecs.find((d) => d.name === 'Authorized');
    const classRoles = classAuthorized ? extractRoleList(classAuthorized.args[0]) : [];

    const dependencies = [];
    const routes = [];
    const methods = [];

    for (const member of node.members) {
      if (ts.isConstructorDeclaration(member)) {
        for (const param of member.parameters) {
          const pDecs = getDecorators(ts, param).map((d) => parseDecoratorCall(ts, d, sourceFile));
          const injectDec = pDecs.find((d) => d.name === 'inject');
          const tokenExpr = injectDec ? injectDec.args[0] : null;
          const tokenRoot = tokenExpr ? tokenExpr.split('.')[0] : null;
          const importEntry = tokenRoot
            ? imports.find((imp) => imp.named.includes(tokenRoot))
            : null;
          dependencies.push({
            paramName: param.name.getText(sourceFile),
            typeName: param.type ? param.type.getText(sourceFile) : 'any',
            tokenExpr,
            tokenImportPath: importEntry ? importEntry.modulePath : null,
          });
        }
      } else if (ts.isMethodDeclaration(member) && member.name) {
        const methodName = member.name.getText(sourceFile);
        const isPrivate = (member.modifiers || []).some(
          (m) => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword
        );
        if (isPrivate) continue;

        const span = getLineSpan(sourceFile, member);
        const bodyText = member.body ? member.body.getText(sourceFile) : '';
        const decs = getDecorators(ts, member).map((d) => parseDecoratorCall(ts, d, sourceFile));

        const httpDec = decs.find((d) => ['Get', 'Post', 'Put', 'Patch', 'Delete'].includes(d.name));
        const authDec = decs.find((d) => d.name === 'Authorized');
        const roles = authDec ? extractRoleList(authDec.args[0]) : classRoles;

        const params = member.parameters.map((p) => {
          const pDecs = getDecorators(ts, p).map((d) => parseDecoratorCall(ts, d, sourceFile));
          return {
            name: p.name.getText(sourceFile),
            typeName: p.type ? p.type.getText(sourceFile) : 'any',
            kind: pDecs.find((d) => ['Body', 'Params', 'QueryParams', 'CurrentUser', 'UploadedFile'].includes(d.name))?.name || 'arg',
          };
        });

        const serviceCalls = [...bodyText.matchAll(/this\.(\w+)\.(\w+)\s*\(/g)].map((m) => ({
          dep: m[1],
          method: m[2],
        }));

        const checksTester = /verifyNotTester|role\s*===\s*['"]tester['"]/.test(bodyText);
        const thrownErrors = [...bodyText.matchAll(/new\s+(BadRequestError|NotFoundError|ForbiddenError|UnauthorizedError)/g)].map(
          (m) => m[1]
        );

        const touchedByDiff = intersectsDiff(span.startLine, span.endLine, changedLines);

        if (httpDec) {
          const subPath = unquote(httpDec.args[0] || '');
          const joined = `${baseRoute}${subPath ? (subPath.startsWith('/') ? subPath : `/${subPath}`) : ''}`.replace(/\/+/g, '/') || '/';
          routes.push({
            methodName,
            httpMethod: httpDec.name.toUpperCase(),
            subPath,
            fullPath: joined.replace(/\/$/, '') || '/',
            roles,
            checksTester,
            params,
            serviceCalls,
            thrownErrors: [...new Set(thrownErrors)],
            touchedByDiff,
            ...span,
          });
        } else {
          methods.push({
            methodName,
            isAsync: (member.modifiers || []).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword),
            params,
            serviceCalls,
            thrownErrors: [...new Set(thrownErrors)],
            touchedByDiff,
            ...span,
          });
        }
      }
    }

    classes.push({
      className,
      baseRoute,
      classRoles,
      dependencies,
      routes,
      methods,
    });
  });

  const validatorSchemas = loadModuleValidators(rootDir, relFilePath);

  return {
    relFilePath,
    imports,
    classes,
    validatorSchemas,
  };
}

function extractRoleList(rawArg) {
  if (!rawArg) return [];
  return [...rawArg.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
}

function loadModuleValidators(rootDir, relFilePath) {
  const modMatch = relFilePath.match(/^(backend\/src\/modules\/[^/]+)\//);
  if (!modMatch) return {};
  const valDir = path.join(rootDir, modMatch[1], 'classes/validators');
  if (!fs.existsSync(valDir)) return {};

  const schemas = {};
  for (const entry of fs.readdirSync(valDir)) {
    if (!entry.endsWith('.ts')) continue;
    const text = fs.readFileSync(path.join(valDir, entry), 'utf8');
    const classBlocks = text.split(/(?=export\s+class\s+)/);
    for (const block of classBlocks) {
      const clsMatch = block.match(/export\s+class\s+(\w+)/);
      if (!clsMatch) continue;
      const fields = [];
      const propRegex = /^\s*(?:readonly\s+)?(\w+)(\?)?:\s*([^;=\n]+)/gm;
      let m;
      while ((m = propRegex.exec(block)) !== null) {
        const [, propName, optionalFlag, propType] = m;
        if (['constructor', 'return', 'const', 'let'].includes(propName)) continue;
        fields.push({
          name: propName,
          optional: Boolean(optionalFlag),
          type: propType.trim(),
        });
      }
      schemas[clsMatch[1]] = fields;
    }
  }
  return schemas;
}

function parseWithRegexFallback(relFilePath, sourceText, changedLines) {
  const classMatch = sourceText.match(/export\s+class\s+(\w+)/);
  const baseMatch = sourceText.match(/@JsonController\(\s*['"]([^'"]*)['"]/);
  const baseRoute = baseMatch ? baseMatch[1] : '';
  const routes = [];
  const routeRegex = /@(Get|Post|Put|Patch|Delete)\(\s*['"]?([^'")\s]*)['"]?\s*\)[\s\S]{0,300}?(?:async\s+)?(\w+)\s*\(/g;
  let m;
  while ((m = routeRegex.exec(sourceText)) !== null) {
    const subPath = m[2] || '';
    const joined = `${baseRoute}${subPath ? (subPath.startsWith('/') ? subPath : `/${subPath}`) : ''}`.replace(/\/+/g, '/') || '/';
    routes.push({
      methodName: m[3],
      httpMethod: m[1].toUpperCase(),
      subPath,
      fullPath: joined.replace(/\/$/, '') || '/',
      roles: [],
      checksTester: false,
      params: [],
      serviceCalls: [],
      thrownErrors: [],
      touchedByDiff: changedLines.length === 0,
    });
  }
  return {
    relFilePath,
    imports: [],
    classes: classMatch
      ? [{ className: classMatch[1], baseRoute, classRoles: [], dependencies: [], routes, methods: [] }]
      : [],
    validatorSchemas: {},
  };
}
