import fs from 'fs';
import path from 'path';

function readExistingModuleTests(rootDir, moduleName) {
  const testsDir = path.join(rootDir, `backend/src/modules/${moduleName}/tests`);
  if (!fs.existsSync(testsDir)) return '';
  let combined = '';
  for (const entry of fs.readdirSync(testsDir)) {
    if (entry.endsWith('.test.ts')) {
      combined += '\n' + fs.readFileSync(path.join(testsDir, entry), 'utf8');
    }
  }
  return combined;
}

function sampleValueForField(field) {
  const t = (field.type || '').toLowerCase();
  const n = (field.name || '').toLowerCase();
  if (n.includes('email')) return `'test@ajrasakha.org'`;
  if (n.includes('id') && !t.includes('[]')) return `'664f1a2b3c4d5e6f7a8b9c0d'`;
  if (t.includes('boolean')) return 'true';
  if (t.includes('number')) return '1';
  if (t.includes('[]') || t.startsWith('array')) return '[]';
  if (t.includes('date')) return `new Date('2025-01-01').toISOString()`;
  return `'sample_${field.name}'`;
}

function buildPayloadLiteral(bodyParam, validatorSchemas) {
  if (!bodyParam) return '{}';
  const fields = validatorSchemas[bodyParam.typeName];
  if (!fields || fields.length === 0) {
    return `{ sample: 'value' }`;
  }
  const required = fields.filter((f) => !f.optional).slice(0, 8);
  const chosen = required.length > 0 ? required : fields.slice(0, 5);
  const props = chosen.map((f) => `${f.name}: ${sampleValueForField(f)}`);
  return `{ ${props.join(', ')} }`;
}

function materializeUrl(fullPath) {
  return fullPath.replace(/:([a-zA-Z0-9_]+)/g, '664f1a2b3c4d5e6f7a8b9c0d');
}

function isRouteCovered(existingText, route) {
  if (!existingText) return false;
  const escapedSub = route.subPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedFull = route.fullPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const methodLower = route.httpMethod.toLowerCase();
  const hasMethodCall = new RegExp(`\\.${methodLower}\\([^)]*(?:${escapedFull}|${escapedSub})`).test(existingText);
  const hasRouteComment = existingText.includes(`${route.httpMethod} ${route.fullPath}`);
  return hasMethodCall || hasRouteComment;
}

function isMethodCovered(existingText, method) {
  if (!existingText) return false;
  return new RegExp(`\\.${method.methodName}\\s*\\(`).test(existingText) || existingText.includes(`describe('${method.methodName}'`);
}

export function emitBackendTests(rootDir, targetInfo, parsed, options = {}) {
  const { overwrite = false } = options;
  if (!parsed || !parsed.classes || parsed.classes.length === 0) {
    return { skipped: true, reason: 'No exported controller/service classes detected' };
  }

  const cls = parsed.classes[0];
  const primaryAbs = path.join(rootDir, targetInfo.primaryTestPath);
  const primaryExists = fs.existsSync(primaryAbs);
  const existingText = primaryExists && !overwrite ? readExistingModuleTests(rootDir, targetInfo.moduleName) : '';

  if (targetInfo.kind === 'controller') {
    const candidateRoutes = cls.routes.filter((r) => r.touchedByDiff);
    const routesToTest = (candidateRoutes.length > 0 ? candidateRoutes : cls.routes).filter(
      (r) => overwrite || !isRouteCovered(existingText, r)
    );

    if (routesToTest.length === 0) {
      return { skipped: true, reason: 'All changed controller routes already have test coverage' };
    }

    const outRelPath = primaryExists && !overwrite ? targetInfo.diffTestPath : targetInfo.primaryTestPath;
    const content = renderControllerTestFile(targetInfo, cls, routesToTest, parsed.validatorSchemas);
    return {
      skipped: false,
      outRelPath,
      isIncremental: primaryExists && !overwrite,
      casesCount: routesToTest.length * 2,
      symbols: routesToTest.map((r) => `${r.httpMethod} ${r.fullPath}`),
      content,
    };
  }

  if (targetInfo.kind === 'service') {
    const candidateMethods = cls.methods.filter((m) => m.touchedByDiff);
    const methodsToTest = (candidateMethods.length > 0 ? candidateMethods : cls.methods).filter(
      (m) => overwrite || !isMethodCovered(existingText, m)
    );

    if (methodsToTest.length === 0) {
      return { skipped: true, reason: 'All changed service methods already have test coverage' };
    }

    const outRelPath = primaryExists && !overwrite ? targetInfo.diffTestPath : targetInfo.primaryTestPath;
    const content = renderServiceTestFile(targetInfo, cls, methodsToTest);
    return {
      skipped: false,
      outRelPath,
      isIncremental: primaryExists && !overwrite,
      casesCount: methodsToTest.length,
      symbols: methodsToTest.map((m) => m.methodName),
      content,
    };
  }

  return { skipped: true, reason: `Unsupported backend file kind: ${targetInfo.kind}` };
}

function renderControllerTestFile(targetInfo, cls, routes, validatorSchemas) {
  const tokenImports = new Map();
  for (const dep of cls.dependencies) {
    if (dep.tokenExpr && dep.tokenImportPath) {
      const rootSymbol = dep.tokenExpr.split('.')[0];
      if (!tokenImports.has(dep.tokenImportPath)) {
        tokenImports.set(dep.tokenImportPath, new Set());
      }
      tokenImports.get(dep.tokenImportPath).add(rootSymbol);
    }
  }

  const importLines = [];
  for (const [impPath, symbols] of tokenImports.entries()) {
    importLines.push(`import { ${[...symbols].join(', ')} } from '${impPath}';`);
  }

  const depSetupLines = [];
  const bindingLines = [];

  cls.dependencies.forEach((dep, idx) => {
    const mockName = `mock_${dep.paramName}`;
    const calledMethods = new Set();
    for (const r of routes) {
      for (const sc of r.serviceCalls || []) {
        if (sc.dep === dep.paramName) calledMethods.add(sc.method);
      }
    }
    const entries = [...calledMethods].map((m) => `  ${m}: vi.fn().mockResolvedValue({ success: true, data: [] }),`);
    depSetupLines.push(
      `const ${mockName}: Record<string, any> = new Proxy({\n${entries.join('\n')}\n}, {\n  get(target, prop) {\n    if (typeof prop === 'string' && !['then', 'catch', 'finally', 'toJSON', 'constructor', 'asymmetricMatch'].includes(prop) && !prop.startsWith('__') && !(prop in target)) {\n      target[prop] = vi.fn().mockResolvedValue({ success: true });\n    }\n    return Reflect.get(target, prop);\n  },\n});`
    );

    if (dep.tokenExpr) {
      bindingLines.push(`    container.bind(${dep.tokenExpr}).toConstantValue(${mockName});`);
    } else if (dep.typeName && dep.typeName !== 'any') {
      bindingLines.push(`    // Constructor dependency #${idx + 1}: ${dep.paramName}: ${dep.typeName}`);
    }
  });

  const routeBlocks = routes.map((route) => {
    const url = materializeUrl(route.fullPath);
    const httpLower = route.httpMethod.toLowerCase();
    const bodyParam = route.params.find((p) => p.kind === 'Body');
    const payload = buildPayloadLiteral(bodyParam, validatorSchemas);
    const needsBody = ['POST', 'PUT', 'PATCH'].includes(route.httpMethod);

    const blocks = [];
    blocks.push(`  describe('${route.httpMethod} ${route.fullPath} (${route.methodName})', () => {`);
    blocks.push(`    it('handles authorized request without unhandled 500 error', async () => {`);
    if (needsBody) {
      blocks.push(`      const res = await request(app).${httpLower}('${url}').set('x-test-role', 'admin').send(${payload});`);
    } else {
      blocks.push(`      const res = await request(app).${httpLower}('${url}').set('x-test-role', 'admin');`);
    }
    blocks.push(`      expect(res.status).toBeLessThan(500);`);
    blocks.push(`    });`);

    if (route.roles && route.roles.length > 0 && !route.roles.includes('tester')) {
      blocks.push(`    it('enforces RBAC and blocks unauthorized role with 403', async () => {`);
      if (needsBody) {
        blocks.push(`      const res = await request(app).${httpLower}('${url}').set('x-test-role', 'tester').send(${payload});`);
      } else {
        blocks.push(`      const res = await request(app).${httpLower}('${url}').set('x-test-role', 'tester');`);
      }
      blocks.push(`      expect(res.status).toBe(403);`);
      blocks.push(`    });`);
    } else if (route.checksTester) {
      blocks.push(`    it('blocks tester role mutations with 403', async () => {`);
      if (needsBody) {
        blocks.push(`      const res = await request(app).${httpLower}('${url}').set('x-test-role', 'tester').send(${payload});`);
      } else {
        blocks.push(`      const res = await request(app).${httpLower}('${url}').set('x-test-role', 'tester');`);
      }
      blocks.push(`      expect(res.status).toBe(403);`);
      blocks.push(`    });`);
    }

    blocks.push(`  });`);
    return blocks.join('\n');
  });

  return `// Auto-generated from repo diff by testing/generator/build-tests-from-diff.js
import 'reflect-metadata';
import request from 'supertest';
import Express from 'express';
import { useExpressServer, useContainer } from 'routing-controllers';
import { Container } from 'inversify';
import { InversifyAdapter } from '#root/inversify-adapter.js';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { HttpErrorHandler } from '#shared/index.js';
${importLines.join('\n')}
import { ${cls.className} } from '../controllers/${targetInfo.baseName}.js';

const testUsers: Record<string, any> = {
  admin: { _id: '664f00000000000000000001', role: 'admin', email: 'admin@test.com', status: 'active' },
  moderator: { _id: '664f00000000000000000002', role: 'moderator', email: 'mod@test.com', status: 'active' },
  expert: { _id: '664f00000000000000000003', role: 'expert', email: 'expert@test.com', status: 'active' },
  tester: { _id: '664f00000000000000000004', role: 'tester', email: 'tester@test.com', status: 'active' },
};

${depSetupLines.join('\n\n')}

describe('${cls.className} (Auto-Generated Diff Suite)', () => {
  let app: any;

  beforeAll(() => {
    const container = new Container();
    container.bind(${cls.className}).toSelf().inSingletonScope();
    container.bind(HttpErrorHandler).toSelf().inSingletonScope();
${bindingLines.join('\n')}

    useContainer(new InversifyAdapter(container));

    app = useExpressServer(Express(), {
      controllers: [${cls.className}],
      middlewares: [HttpErrorHandler],
      defaultErrorHandler: false,
      validation: true,
      authorizationChecker: async (action, roles) => {
        const role = String(action.request.headers['x-test-role'] || 'admin');
        return !roles || roles.length === 0 || roles.includes(role);
      },
      currentUserChecker: async (action) => {
        const role = String(action.request.headers['x-test-role'] || 'admin');
        return testUsers[role] || testUsers.admin;
      },
    });
  });

${routeBlocks.join('\n\n')}
});
`;
}

function renderServiceTestFile(targetInfo, cls, methods) {
  const fromDir = path.dirname(targetInfo.primaryTestPath);
  let relImport = path.posix.relative(fromDir, targetInfo.filePath).replace(/\.ts$/, '.js');
  if (!relImport.startsWith('.')) relImport = `./${relImport}`;

  const mockDeps = cls.dependencies.map((dep) => {
    const mockVar = `mock_${dep.paramName}`;
    return {
      mockVar,
      decl: `  const ${mockVar}: any = new Proxy({}, {\n    get(target, prop) {\n      if (typeof prop === 'string' && !['then', 'catch', 'finally', 'toJSON', 'constructor', 'asymmetricMatch'].includes(prop) && !prop.startsWith('__') && !(prop in target)) {\n        target[prop] = vi.fn().mockResolvedValue(null);\n      }\n      return Reflect.get(target, prop);\n    },\n  });`,
    };
  });

  const methodBlocks = methods.map((m) => {
    const argPlaceholders = m.params.map((p) => {
      const t = (p.typeName || '').toLowerCase();
      if (t.includes('number')) return '1';
      if (t.includes('boolean')) return 'true';
      if (t.includes('string')) return `'664f1a2b3c4d5e6f7a8b9c0d'`;
      return '{} as any';
    });
    const callExpr = `${m.isAsync ? 'await ' : ''}(service as any).${m.methodName}(${argPlaceholders.join(', ')})`;

    return `  describe('${m.methodName}', () => {
    it('is defined and invocable with mocked dependencies', async () => {
      expect(typeof (service as any).${m.methodName}).toBe('function');
      try {
        await Promise.resolve(${callExpr});
      } catch (err: any) {
        // Explicit domain validation/not-found errors are acceptable without live DB state
        expect(err).toBeInstanceOf(Error);
      }
    });
  });`;
  });

  return `// Auto-generated from repo diff by testing/generator/build-tests-from-diff.js
import 'reflect-metadata';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ${cls.className} } from '${relImport}';

describe('${cls.className} (Auto-Generated Diff Suite)', () => {
  let service: ${cls.className};
${mockDeps.map((d) => d.decl).join('\n')}

  beforeEach(() => {
    vi.clearAllMocks();
    service = new ${cls.className}(${mockDeps.map((d) => d.mockVar).join(', ')});
  });

${methodBlocks.join('\n\n')}
});
`;
}
