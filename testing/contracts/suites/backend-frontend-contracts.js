import fs from 'fs';
import path from 'path';

/**
 * Suite 1: Backend <-> Frontend REST, Route, Guard, DTO & Timeout Contracts
 * Validates route alignment, HTTP methods, authorization guards, DTO schemas,
 * Frontend service <-> Backend controller parity, and cross-layer timeout budgets.
 */
export function runBackendFrontendSuite(rootDir, record) {
  const backendModulesDir = path.join(rootDir, 'backend/src/modules');
  const frontendServicesDir = path.join(rootDir, 'frontend/src/hooks/services');

  const readFile = (filePath) => {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  };

  function normalizeRoute(p) {
    return p
      .replace(/\/+/g, '/')
      .replace(/\/$/, '')
      .replace(/:[a-zA-Z0-9_]+/g, ':param') || '/';
  }

  // Extract routes from routing-controllers files
  function extractControllerRoutes(controllerPath) {
    const content = readFile(controllerPath);
    if (!content) return { base: '', routes: [], content: '' };

    const baseMatch = content.match(/@JsonController\(['"]([^'"]+)['"]/);
    const base = baseMatch ? baseMatch[1] : '';

    const routeRegex = /@(Get|Post|Put|Patch|Delete)\(\s*['"]?([^'")\s]*)['"]?\s*\)/g;
    const routes = [];
    let match;
    while ((match = routeRegex.exec(content)) !== null) {
      const sub = match[2] || '';
      const joined = `${base}${sub ? (sub.startsWith('/') ? sub : `/${sub}`) : ''}`.replace(/\/+/g, '/');
      routes.push({
        method: match[1].toUpperCase(),
        path: sub,
        fullPath: joined.replace(/\/$/, '') || '/',
      });
    }

    return { base, routes, content };
  }

  // Extract frontend service endpoint paths relative to API_BASE_URL
  function extractServiceEndpoints(servicePath) {
    const content = readFile(servicePath);
    if (!content) return { baseUrl: '', endpoints: [], content: '' };

    const baseMatch = content.match(/(?:_?baseUrl)\s*=\s*`\$\{API_BASE_URL\}(\/[^`]+)`/);
    const baseUrl = baseMatch ? baseMatch[1] : '';

    const endpoints = [];
    const callRegex = /`\$\{this\._?baseUrl\}([^`?]*)`/g;
    let match;
    while ((match = callRegex.exec(content)) !== null) {
      const suffix = match[1].replace(/\$\{[^}]+\}/g, ':param');
      const fullPath = `${baseUrl}${suffix}`.replace(/\/+/g, '/').replace(/\/$/, '') || '/';
      endpoints.push(fullPath);
    }

    // Bare `${this._baseUrl}` or `this._baseUrl` calls
    if (/(?:apiFetch|fetch)(?:<[^>]+>)?\(\s*this\._?baseUrl\b/.test(content) && baseUrl) {
      endpoints.push(baseUrl);
    }

    return { baseUrl, endpoints: [...new Set(endpoints)], content };
  }

  // ─── 1. Question Workflows & Allocation Routes ───
  const questionControllers = [
    'QuestionController.ts',
    'QuestionAllocationController.ts',
    'QuestionAiController.ts',
    'QuestionFeedbackController.ts',
    'QuestionPaeValidationController.ts',
    'QuestionIngestionController.ts',
    'QuestionReportController.ts',
  ];

  const allQuestionRoutes = [];
  for (const c of questionControllers) {
    const cPath = path.join(backendModulesDir, 'question/controllers', c);
    const extracted = extractControllerRoutes(cPath);
    allQuestionRoutes.push(...extracted.routes);
  }

  const expectedQuestionEndpoints = [
    { method: 'POST', path: '/questions/allocated', desc: 'Expert allocated questions workbench' },
    { method: 'POST', path: '/questions/detailed', desc: 'Detailed questions list with advance filters' },
    { method: 'GET', path: '/questions/queue-details', desc: 'Comprehensive queue metrics & workload status' },
    { method: 'GET', path: '/questions/role-dashboard', desc: 'Role-based dashboard for auditor, gatekeeper & PAE' },
    { method: 'POST', path: '/questions/status-summary', desc: 'Question status breakdown totals' },
    { method: 'POST', path: '/questions/reallocate-manual', desc: 'Manual reallocation of questions to expert' },
    { method: 'POST', path: '/questions/reallocate-timebound', desc: 'Time-bound re-allocation cycle' },
    { method: 'POST', path: '/questions/bulk-pae-allocate', desc: 'Bulk allocation of questions to PAE experts' },
    { method: 'POST', path: '/questions/check-status', desc: 'Question processing & lifecycle status check' },
    { method: 'GET', path: '/questions/feedback/queue-details', desc: 'Moderator & Auditor feedback queue' },
    { method: 'GET', path: '/questions/pae-val/queue-details', desc: 'PAE validation queue details' },
  ];

  for (const ep of expectedQuestionEndpoints) {
    const found = allQuestionRoutes.some(
      (r) => r.method === ep.method && normalizeRoute(r.fullPath) === normalizeRoute(ep.path)
    );
    record(
      'Backend-Frontend',
      `${ep.method} ${ep.path}`,
      found ? 'PASS' : 'FAIL',
      found ? `Verified ${ep.desc}` : `Missing controller route for ${ep.desc}`
    );
  }

  // ─── 2. Answers & Peer Review Consensus Workflows ───
  const answerControllerPath = path.join(backendModulesDir, 'answer/controllers/AnswerController.ts');
  const answerExtracted = extractControllerRoutes(answerControllerPath);

  const expectedAnswerEndpoints = [
    { method: 'POST', path: '/answers', desc: 'Initial answer creation / submission' },
    { method: 'POST', path: '/answers/review', desc: 'Multi-round consensus peer review (approve/reject/modify)' },
    { method: 'PUT', path: '/answers', desc: 'Update or finalize answer draft' },
    { method: 'POST', path: '/answers/moderator/approve', desc: 'Moderator final approval & GDB readiness' },
    { method: 'POST', path: '/answers/:questionId/confirm-duplicate', desc: 'Confirm duplicate question status' },
    { method: 'GET', path: '/answers/finalizedAnswers', desc: 'Retrieve closed & finalized answers' },
    { method: 'POST', path: '/answers/detect-chemicals', desc: 'Cross-boundary banned agro-chemical detector' },
    { method: 'GET', path: '/answers/submissions', desc: 'Submissions queue for active questions' },
  ];

  for (const ep of expectedAnswerEndpoints) {
    const found = answerExtracted.routes.some(
      (r) => r.method === ep.method && normalizeRoute(r.fullPath) === normalizeRoute(ep.path)
    );
    record(
      'Backend-Frontend',
      `${ep.method} ${ep.path}`,
      found ? 'PASS' : 'FAIL',
      found ? `Verified ${ep.desc}` : `Missing AnswerController route for ${ep.desc}`
    );
  }

  // ─── 3. GDB Cleaning Workflow Contracts ───
  const gdbCleaningControllerPath = path.join(
    backendModulesDir,
    'gdbCleaning/controllers/GdbCleaningController.ts'
  );
  const gdbCleaningExtracted = extractControllerRoutes(gdbCleaningControllerPath);

  const expectedGdbCleaningEndpoints = [
    { method: 'GET', path: '/gdb-cleaning', desc: 'Paginated GDB cleaning list' },
    { method: 'GET', path: '/gdb-cleaning/summary', desc: 'GDB cleaning status counts' },
    { method: 'GET', path: '/gdb-cleaning/history', desc: 'GDB cleaning reviewer audit history' },
    { method: 'GET', path: '/gdb-cleaning/filters', desc: 'Available states, crops, and flags' },
    { method: 'GET', path: '/gdb-cleaning/:answerId', desc: 'Single GDB cleaning item details' },
    { method: 'PUT', path: '/gdb-cleaning/:answerId/correction', desc: 'Save edited GDB correction' },
    { method: 'PUT', path: '/gdb-cleaning/:answerId/question', desc: 'Edit question/domain from GDB cleaning' },
    { method: 'POST', path: '/gdb-cleaning/:answerId/draft', desc: 'Draft suggested answer from library' },
    { method: 'GET', path: '/gdb-cleaning/library/:documentId/pdf', desc: 'Stream cited library PDF document' },
    { method: 'PUT', path: '/gdb-cleaning/:answerId/flags', desc: 'Override quality flag (PASS/FAIL)' },
    { method: 'PUT', path: '/gdb-cleaning/:answerId/sources', desc: 'Correct answer sources list' },
    { method: 'POST', path: '/gdb-cleaning/:answerId/push', desc: 'Push accepted correction to golden answer' },
    { method: 'POST', path: '/gdb-cleaning/:answerId/decision', desc: 'Accept correction or dismiss flags' },
  ];

  for (const ep of expectedGdbCleaningEndpoints) {
    const found = gdbCleaningExtracted.routes.some(
      (r) => r.method === ep.method && normalizeRoute(r.fullPath) === normalizeRoute(ep.path)
    );
    record(
      'Backend-Frontend:GDB-Cleaning',
      `${ep.method} ${ep.path}`,
      found ? 'PASS' : 'FAIL',
      found ? `Verified ${ep.desc}` : `Missing GdbCleaningController route for ${ep.desc}`
    );
  }

  // ─── 4. User, Chemical, Crop, PoP, NewSource, ReRoute & WhatsApp Contracts ───
  const userControllerPath = path.join(backendModulesDir, 'user/controllers/UserController.ts');
  const userExtracted = extractControllerRoutes(userControllerPath);

  const chemicalControllerPath = path.join(backendModulesDir, 'chemical/controllers/ChemicalController.ts');
  const chemicalExtracted = extractControllerRoutes(chemicalControllerPath);

  const cropControllerPath = path.join(backendModulesDir, 'crop/controllers/CropController.ts');
  const cropExtracted = extractControllerRoutes(cropControllerPath);

  const userEndpoints = [
    { method: 'GET', path: '/users/me', desc: 'Current authenticated user profile' },
    { method: 'GET', path: '/users/all', desc: 'All active users directory' },
    { method: 'GET', path: '/users/moderators', desc: 'Active moderators list' },
    { method: 'GET', path: '/users/by-role', desc: 'Filter system users by role' },
    // Note: GET /users/call-agents moved to standalone acc-ajrasakha repo (verified in acc-ajrasakha/testing/contracts/validate-contracts.js).
  ];

  for (const ep of userEndpoints) {
    const found = userExtracted.routes.some(
      (r) => r.method === ep.method && normalizeRoute(r.fullPath) === normalizeRoute(ep.path)
    );
    record(
      'Backend-Frontend',
      `${ep.method} ${ep.path}`,
      found ? 'PASS' : 'FAIL',
      found ? `Verified ${ep.desc}` : `Missing UserController route for ${ep.desc}`
    );
  }

  record(
    'Backend-Frontend',
    'Chemical Master API',
    chemicalExtracted.routes.length >= 4 ? 'PASS' : 'FAIL',
    `Verified ${chemicalExtracted.routes.length} CRUD routes on /chemicals`
  );

  record(
    'Backend-Frontend',
    'Crop Taxonomy API',
    cropExtracted.routes.length >= 6 ? 'PASS' : 'FAIL',
    `Verified ${cropExtracted.routes.length} taxonomy & import routes on /crops`
  );

  const popUploadsExtracted = extractControllerRoutes(
    path.join(backendModulesDir, 'popUploads/controllers/PopUploadsController.ts')
  );
  record(
    'Backend-Frontend',
    'PoP Uploads Intake API (/pop-uploads)',
    popUploadsExtracted.base === '/pop-uploads' &&
      popUploadsExtracted.routes.some((r) => r.method === 'POST') &&
      popUploadsExtracted.routes.some((r) => r.method === 'GET')
      ? 'PASS'
      : 'FAIL',
    `Verified durable intake GET/POST routes on ${popUploadsExtracted.base || '(missing)'}`
  );

  const popControllerExtracted = extractControllerRoutes(
    path.join(backendModulesDir, 'pop/controllers/PopController.ts')
  );
  record(
    'Backend-Frontend',
    'Source Reference API (/source-reference without /api/pop proxy collision)',
    popControllerExtracted.base === '/source-reference' &&
      popControllerExtracted.routes.some((r) => r.method === 'GET') &&
      popControllerExtracted.routes.some((r) => r.method === 'PATCH')
      ? 'PASS'
      : 'FAIL',
    `Verified PopController mounted at ${popControllerExtracted.base} (avoids /api/pop proxy shadow)`
  );

  const newSourceExtracted = extractControllerRoutes(
    path.join(backendModulesDir, 'newSource/controllers/NewSourceController.ts')
  );
  record(
    'Backend-Frontend',
    'NewSource Audit API (/new-sources)',
    newSourceExtracted.base === '/new-sources' && newSourceExtracted.routes.length >= 3 ? 'PASS' : 'FAIL',
    `Verified ${newSourceExtracted.routes.length} routes on ${newSourceExtracted.base || '(missing)'}`
  );

  const rerouteExtracted = extractControllerRoutes(
    path.join(backendModulesDir, 'reroute/controllers/ReRouteController.ts')
  );
  record(
    'Backend-Frontend',
    'ReRoute Allocation API (/reroute)',
    rerouteExtracted.base === '/reroute' &&
      rerouteExtracted.routes.some((r) => r.fullPath.includes('allocate-reroute-experts'))
      ? 'PASS'
      : 'FAIL',
    `Verified ${rerouteExtracted.routes.length} routes on ${rerouteExtracted.base || '(missing)'}`
  );

  const whatsAppControllerPath = path.join(backendModulesDir, 'whatsapp/controllers/WhatsAppController.ts');
  const whatsAppExtracted = extractControllerRoutes(whatsAppControllerPath);
  record(
    'Backend-Frontend',
    'WhatsApp History & Messaging API (/whatsapp)',
    whatsAppExtracted.base === '/whatsapp' &&
      whatsAppExtracted.routes.some((r) => r.method === 'GET' && r.fullPath === '/whatsapp/threads') &&
      whatsAppExtracted.routes.some((r) => r.method === 'POST' && r.fullPath === '/whatsapp/send-message')
      ? 'PASS'
      : 'FAIL',
    `Verified ${whatsAppExtracted.routes.length} routes on ${whatsAppExtracted.base || '(missing)'}`
  );

  // ─── 5. Live Frontend Service <-> Backend Route Parity ───
  const allBackendRouteSet = new Set(
    [
      ...allQuestionRoutes,
      ...answerExtracted.routes,
      ...gdbCleaningExtracted.routes,
      ...userExtracted.routes,
      ...chemicalExtracted.routes,
      ...cropExtracted.routes,
      ...popControllerExtracted.routes,
      ...newSourceExtracted.routes,
    ].map((r) => normalizeRoute(r.fullPath))
  );

  const serviceChecks = [
    { file: 'gdbCleaningService.ts', label: 'Frontend gdbCleaningService -> Backend GdbCleaningController' },
    { file: 'answerService.ts', label: 'Frontend answerService -> Backend AnswerController' },
    { file: 'popService.ts', label: 'Frontend popService -> Backend PopController' },
    { file: 'chemicalService.ts', label: 'Frontend chemicalService -> Backend ChemicalController' },
  ];

  for (const sc of serviceChecks) {
    const svcPath = path.join(frontendServicesDir, sc.file);
    const extracted = extractServiceEndpoints(svcPath);
    const unmatched = extracted.endpoints.filter((ep) => {
      const norm = normalizeRoute(ep);
      return !allBackendRouteSet.has(norm);
    });
    record(
      'FE-BE-Parity',
      sc.label,
      extracted.endpoints.length > 0 && unmatched.length === 0 ? 'PASS' : 'FAIL',
      unmatched.length === 0
        ? `All ${extracted.endpoints.length} frontend service endpoints align with backend routes`
        : `Unmatched frontend endpoints: [${unmatched.join(', ')}]`
    );
  }

  // ─── 6. Security & Authorization Guards Validation ───
  const authChecks = [
    { name: 'Answer Submission Auth Guard', file: answerControllerPath, check: /@Authorized\(\)[\s\S]*?addAnswer/ },
    { name: 'Review Answer Auth Guard', file: answerControllerPath, check: /@Authorized\(\)[\s\S]*?reviewAnswer/ },
    { name: 'Tester Mutation Barrier (Answer)', file: answerControllerPath, check: /verifyNotTester\(user\)/ },
    { name: 'Tester Mutation Barrier (WhatsApp)', file: whatsAppControllerPath, check: /verifyNotTester\(user\)/ },
    { name: 'Chemical Modification Guard', file: chemicalControllerPath, check: /WRITE_ROLES\s*=\s*\['admin',\s*'moderator'\]/ },
    {
      name: 'GDB Cleaning Admin-Only Guard',
      file: gdbCleaningControllerPath,
      check: /const\s+ROLES\s*=\s*\['admin'\]/,
    },
  ];

  for (const ac of authChecks) {
    const content = readFile(ac.file);
    const ok = ac.check.test(content);
    record(
      'Security-Guards',
      ac.name,
      ok ? 'PASS' : 'FAIL',
      ok ? 'Strict role-based authorization guard enforced' : 'Missing expected authorization guard'
    );
  }

  // ─── 7. DTO Validation Schema Parity ───
  const answerValidatorPath = path.join(backendModulesDir, 'answer/classes/validators/AnswerValidator.ts');
  const answerValidatorContent = readFile(answerValidatorPath);

  const gdbValidatorPath = path.join(
    backendModulesDir,
    'gdbCleaning/classes/validators/GdbCleaningValidators.ts'
  );
  const gdbValidatorContent = readFile(gdbValidatorPath);

  const dtoChecks = [
    {
      name: 'AddAnswerBody DTO',
      content: answerValidatorContent,
      check: /class AddAnswerBody[\s\S]*?@IsNotEmpty\(\)[\s\S]*?answer: string/,
    },
    {
      name: 'ReviewAnswerBody DTO',
      content: answerValidatorContent,
      check: /class ReviewAnswerBody[\s\S]*?@IsIn\(\['accepted',\s*'rejected',\s*'modified'\]\)/,
    },
    {
      name: 'DetectChemicalsBody DTO',
      content: answerValidatorContent,
      check: /class DetectChemicalsBody[\s\S]*?@IsNotEmpty\(\)[\s\S]*?text: string/,
    },
    {
      name: 'SaveGdbCorrectionDto 100k MaxLength',
      content: gdbValidatorContent,
      check: /class SaveGdbCorrectionDto[\s\S]*?@MaxLength\(100000\)[\s\S]*?correctedAnswer:\s*string/,
    },
    {
      name: 'GdbDecisionDto 100k MaxLength & Action Enum',
      content: gdbValidatorContent,
      check: /class GdbDecisionDto[\s\S]*?@IsIn\(\['accept',\s*'dismiss'\]\)[\s\S]*?@MaxLength\(100000\)/,
    },
    {
      name: 'SaveGdbSourcesDto ArrayMaxSize(30)',
      content: gdbValidatorContent,
      check: /class SaveGdbSourcesDto[\s\S]*?@ArrayMaxSize\(30\)/,
    },
  ];

  for (const dto of dtoChecks) {
    const ok = dto.check.test(dto.content);
    record(
      'DTO-Validation',
      dto.name,
      ok ? 'PASS' : 'FAIL',
      ok ? 'class-validator decorators and required limits verified' : 'DTO schema mismatch or missing decorators'
    );
  }

  // ─── 8. Cross-Layer Timeout Budget Cascade (FE > BE > gdb-draft) ───
  const feGdbContent = readFile(path.join(frontendServicesDir, 'gdbCleaningService.ts'));
  const beDraftContent = readFile(path.join(backendModulesDir, 'gdbCleaning/services/GdbLibraryDraft.ts'));
  const pyAgentContent = readFile(path.join(rootDir, 'gdb-draft/anara_agent.py'));

  const feTimeoutMatch = feGdbContent.match(/draft`,\s*\{\s*method:\s*"POST"\s*\},\s*(\d+)/);
  const beTimeoutMatch = beDraftContent.match(/DRAFT_TIMEOUT_MS\s*=\s*([\d_]+)/);
  const pyTimeoutMatch = pyAgentContent.match(/ANSWER_TIMEOUT_SECONDS\s*=\s*float\(os\.getenv\([^,]+,\s*"(\d+)"/);

  const feMs = feTimeoutMatch ? Number(feTimeoutMatch[1]) : 0;
  const beMs = beTimeoutMatch ? Number(beTimeoutMatch[1].replace(/_/g, '')) : 0;
  const pyMs = pyTimeoutMatch ? Number(pyTimeoutMatch[1]) * 1000 : 0;

  const cascadeOk = feMs > beMs && beMs > pyMs && pyMs > 0;
  record(
    'Timeout-Budget',
    'GDB Draft Timeout Cascade (Frontend > Backend > Anara Agent)',
    cascadeOk ? 'PASS' : 'FAIL',
    cascadeOk
      ? `Verified cascade: FE (${feMs}ms) > BE (${beMs}ms) > gdb-draft (${pyMs}ms)`
      : `Timeout cascade inversion or missing constant: FE=${feMs}ms, BE=${beMs}ms, Agent=${pyMs}ms`
  );
}
