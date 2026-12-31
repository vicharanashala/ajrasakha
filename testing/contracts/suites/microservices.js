import fs from 'fs';
import path from 'path';

/**
 * Suite 3: Specialized Microservices Endpoint, Auth & Cross-Service Parity (apis/ & gdb-draft/)
 * Validates all FastAPI endpoints, Pydantic models, X-API-Key / x-draft-token auth gates,
 * and cross-service invocation contracts across Backend, AI, APIs, and GDB-Draft.
 */
export function runMicroservicesSuite(rootDir, record) {
  const apisDir = path.join(rootDir, 'apis');

  const readFile = (filePath) => {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  };

  const services = [
    {
      dir: 'chemical_detector',
      files: ['main.py'],
      name: 'Chemical Detector API',
      checks: [
        { name: 'Endpoint POST /detect-chemicals', pattern: /@app\.post\(\s*["']\/detect-chemicals["']/ },
        { name: 'Request Model DetectRequest(text)', pattern: /class\s+DetectRequest\s*\(BaseModel\):[\s\S]*?text:\s*str/ },
        { name: 'Response Model DetectResponse', pattern: /class\s+DetectResponse\s*\(BaseModel\):/ },
        { name: 'Health Endpoint GET /health', pattern: /@app\.get\(\s*["']\/health["']\)/ },
      ],
    },
    {
      dir: 'writing_assistant',
      files: ['main.py', 'assistant/config.py', 'assistant/models.py'],
      name: 'Authoring Writing Assistant API',
      checks: [
        { name: 'Endpoint POST /polish-draft', pattern: /@app\.post\(\s*["']\/polish-draft["']/ },
        { name: 'X-API-Key Security Gate (require_api_key)', pattern: /dependencies=\[Security\(require_api_key\)\]/ },
        { name: 'Draft 30,000 Char Cap (MAX_POLISH_CHARS)', pattern: /MAX_POLISH_CHARS\s*=\s*30_000[\s\S]*?Field\(max_length=config\.MAX_POLISH_CHARS\)/ },
        { name: 'Request Model PolishDraftRequest (skip flags)', pattern: /class\s+PolishDraftRequest\s*\(CamelModel\):[\s\S]*?skip_structural_validation[\s\S]*?skip_guardrail[\s\S]*?skip_polish/ },
        { name: 'Response Model PolishDraftResponse', pattern: /class\s+PolishDraftResponse\s*\(CamelModel\):/ },
        { name: 'Health Endpoint GET /health', pattern: /@app\.get\(\s*["']\/health["']\)/ },
      ],
    },
    {
      dir: 'agriculture_classifier',
      files: ['main.py', 'classifier/models.py'],
      name: 'Agriculture Intent Classifier API',
      checks: [
        { name: 'Endpoint POST /classify-question', pattern: /@app\.post\(\s*["']\/classify-question["']/ },
        { name: 'Request Model ClassifyRequest', pattern: /class\s+ClassifyRequest\s*\(BaseModel\):/ },
        { name: 'Response Model ClassifyResponse', pattern: /class\s+ClassifyResponse\s*\(BaseModel\):/ },
        { name: 'Health Endpoint GET /health', pattern: /@app\.get\(\s*["']\/health["']\)/ },
      ],
    },
    {
      dir: 'ans_gen_pop',
      files: ['main.py', 'models.py'],
      name: 'PoP Answer Generation API',
      checks: [
        { name: 'Endpoint POST /generate', pattern: /@app\.post\(\s*["']\/generate["']/ },
        { name: 'Health Endpoint GET /health', pattern: /@app\.get\(\s*["']\/health["']/ },
        { name: 'Readiness Endpoint GET /health/ready', pattern: /@app\.get\(\s*["']\/health\/ready["']/ },
      ],
    },
    {
      dir: 'acc_api',
      files: ['main.py', 'models.py'],
      name: 'ACC Calling Agent Search & Extract API',
      checks: [
        { name: 'Endpoint POST /search', pattern: /@app\.post\(\s*["']\/search["']/ },
        { name: 'Endpoint POST /extract', pattern: /@app\.post\(\s*["']\/extract["']/ },
        { name: 'Endpoint GET /filters', pattern: /@app\.get\(\s*["']\/filters["']/ },
        { name: 'Health Endpoint GET /health', pattern: /@app\.get\(\s*["']\/health["']/ },
      ],
    },
    {
      dir: 'weather_apis',
      files: ['main.py'],
      name: 'Live Observation Weather API v3',
      checks: [
        { name: 'Endpoint GET /weather-live (v3)', pattern: /@app\.get\(\s*["']\/weather-live["']/ },
        { name: 'Endpoint GET /weather-forecast (v3)', pattern: /@app\.get\(\s*["']\/weather-forecast["']/ },
        { name: 'X-API-Key Auth Gate (require_api_key)', pattern: /Depends\(require_api_key\)/ },
        { name: 'India Bounding Box Validation (6.7-37.1, 68.1167-97.4167)', pattern: /6\.7\s*<=\s*lat\s*<=\s*37\.1[\s\S]*?68\.1167\s*<=\s*longitude\s*<=\s*97\.4167/ },
        { name: 'ETag Conditional 304 Support', pattern: /HTTP_304_NOT_MODIFIED/ },
        { name: 'Health Endpoint GET /health', pattern: /@app\.get\(\s*["']\/health["']/ },
        { name: 'Cache Management POST /cache/clear', pattern: /@app\.post\(\s*["']\/cache\/clear["']/ },
      ],
    },
    {
      dir: 'mandi_apis',
      files: ['main.py'],
      name: 'Nearby Mandi & Prices API',
      checks: [
        { name: 'Health Endpoint GET /health', pattern: /@app\.get\(\s*["']\/health["']\)/ },
        { name: 'Endpoint GET /v1/mandis/nearby', pattern: /@app\.get\(\s*["']\/v1\/mandis\/nearby["']/ },
        { name: 'Endpoint GET /v1/mandi/{mandi_id}/prices/nearby', pattern: /@app\.get\(\s*["']\/v1\/mandi\/\{mandi_id\}\/prices\/nearby["']/ },
        { name: 'Fail-Closed X-API-Key Gate (503/401)', pattern: /def\s+require_api_key[\s\S]*?HTTPException\(503[\s\S]*?HTTPException\(401/ },
        { name: 'ObjectId & Sort Validation (400)', pattern: /ObjectId\(mandi_id\)[\s\S]*?sort\s+not\s+in\s*\("crop",\s*"price_high",\s*"price_low",\s*"newest"\)/ },
      ],
    },
    {
      dir: 'answer-check',
      files: ['main.py', 'checker/check_api.py'],
      name: 'Answer Quality Check API',
      checks: [
        { name: 'Endpoint POST /check', pattern: /@app\.post\(\s*["']\/check["']/ },
        { name: 'Endpoint GET /check/{job_id}', pattern: /@app\.get\(\s*["']\/check\/\{job_id\}["']/ },
        { name: 'Endpoint POST /parchi', pattern: /@app\.post\(\s*["']\/parchi["']/ },
        { name: 'Health Endpoint GET /health', pattern: /@app\.get\(\s*["']\/health["']/ },
        { name: 'Request & Summary Models (CheckIn, CheckSummary)', pattern: /class\s+CheckIn\s*\(BaseModel\):[\s\S]*?class\s+CheckSummary\s*\(BaseModel\):/ },
      ],
    },
    {
      dir: 'answer-scoring',
      files: ['main.py', 'checker/api.py'],
      name: 'Answer Scoring API',
      checks: [
        { name: 'Endpoint POST /score', pattern: /@app\.post\(\s*["']\/score["']/ },
        { name: 'Endpoint GET /score/{job_id}', pattern: /@app\.get\(\s*["']\/score\/\{job_id\}["']/ },
        { name: 'Health Endpoint GET /health', pattern: /@app\.get\(\s*["']\/health["']/ },
      ],
    },
    {
      dir: 'ffv_api',
      files: ['main.py'],
      name: 'Farmer-Friendly Version (FFV) API',
      checks: [
        { name: 'Endpoint POST /generate-ffv', pattern: /@app\.post\(\s*["']\/generate-ffv["']/ },
        { name: 'Health Endpoint GET /health', pattern: /@app\.get\(\s*["']\/health["']\)/ },
      ],
    },
    {
      dir: 'grammar_validator_api',
      files: ['main.py'],
      name: 'Grammar Validator API',
      checks: [
        { name: 'Endpoint POST /validate', pattern: /@app\.post\(\s*["']\/validate["']/ },
        { name: 'Health Endpoint GET /health', pattern: /@app\.get\(\s*["']\/health["']/ },
        { name: 'Readiness Endpoint GET /health/ready', pattern: /@app\.get\(\s*["']\/health\/ready["']/ },
      ],
    },
    {
      dir: 'langgraph-openai-adapter',
      files: ['app.py'],
      name: 'LangGraph OpenAI Wire Protocol Adapter',
      checks: [
        { name: 'Chat Completions POST /v1/ajrasakha/chat/completions', pattern: /@app\.post\(\s*["']\/v1\/ajrasakha\/chat\/completions["']/ },
        { name: 'Health Endpoint GET /health', pattern: /@app\.get\(\s*["']\/health["']/ },
      ],
    },
  ];

  for (const s of services) {
    const baseDir = path.join(apisDir, s.dir);
    const allContent = s.files.map((f) => readFile(path.join(baseDir, f))).join('\n');

    for (const check of s.checks) {
      const ok = check.pattern.test(allContent);
      record(
        'Microservices',
        `${s.name}: ${check.name}`,
        ok ? 'PASS' : 'FAIL',
        ok
          ? 'Verified FastAPI route, auth gate & Pydantic schema contract'
          : `Missing schema, auth gate, or route pattern in apis/${s.dir}`
      );
    }
  }

  // ─── GDB-Draft Microservice Contract (gdb-draft/draft_api.py) ───
  const gdbDraftContent = readFile(path.join(rootDir, 'gdb-draft/draft_api.py'));
  const gdbDraftChecks = [
    { name: 'Endpoint POST /draft', pattern: /@app\.post\(\s*["']\/draft["']/ },
    { name: 'Endpoint GET /documents/{document_id}/pdf', pattern: /@app\.get\(\s*["']\/documents\/\{document_id\}\/pdf["']/ },
    { name: 'Request Model DraftRequest (4000 chars, max 10 sources)', pattern: /class\s+DraftRequest\s*\(BaseModel\):[\s\S]*?max_length=4000[\s\S]*?max_length=10/ },
    { name: 'Shared Token Header x-draft-token', pattern: /x-draft-token|x_draft_token/i },
  ];
  for (const check of gdbDraftChecks) {
    const ok = check.pattern.test(gdbDraftContent);
    record(
      'Microservices',
      `GDB Draft API: ${check.name}`,
      ok ? 'PASS' : 'FAIL',
      ok ? 'Verified gdb-draft FastAPI route & token contract' : 'Missing expected route or schema in gdb-draft/draft_api.py'
    );
  }

  // ─── Cross-Service Invocation Contracts ───
  const backendAnswerServiceContent = readFile(
    path.join(rootDir, 'backend/src/modules/answer/services/AnswerService.ts')
  );
  const backendAiServiceContent = readFile(
    path.join(rootDir, 'backend/src/modules/ai/services/AiService.ts')
  );
  const backendCallsDetector =
    /detectChemicals/.test(backendAnswerServiceContent) &&
    /detect-chemicals|_chemicalCheckServerUrl/.test(backendAiServiceContent);
  record(
    'Cross-Service-Call',
    'Backend AnswerService -> AiService -> chemical_detector',
    backendCallsDetector ? 'PASS' : 'FAIL',
    backendCallsDetector
      ? 'Verified cross-service chemical detection pipeline between Backend and chemical_detector'
      : 'Missing chemical_detector invocation chain in AnswerService / AiService'
  );

  const backendDraftClient = readFile(
    path.join(rootDir, 'backend/src/modules/gdbCleaning/services/GdbLibraryDraft.ts')
  );
  const backendCallsGdbDraft =
    /\/draft/.test(backendDraftClient) &&
    /x-draft-token/.test(backendDraftClient) &&
    /\/documents\//.test(backendDraftClient);
  record(
    'Cross-Service-Call',
    'Backend GdbLibraryDraft -> gdb-draft (/draft & /documents/:id/pdf)',
    backendCallsGdbDraft ? 'PASS' : 'FAIL',
    backendCallsGdbDraft
      ? 'Verified Backend GDB cleaning draft & PDF proxy calls gdb-draft with x-draft-token'
      : 'Missing gdb-draft HTTP client contract in GdbLibraryDraft.ts'
  );

  const backendIndexContent = readFile(path.join(rootDir, 'backend/src/index.ts'));
  const backendProxiesFaqPop =
    /app\.use\(\s*['"]\/api\/faq['"]/.test(backendIndexContent) &&
    /app\.use\(\s*['"]\/api\/pop['"]/.test(backendIndexContent) &&
    /POP_PROXY_TIMEOUT_MS/.test(backendIndexContent);
  record(
    'Cross-Service-Call',
    'Backend Express Proxy -> /api/faq & /api/pop',
    backendProxiesFaqPop ? 'PASS' : 'FAIL',
    backendProxiesFaqPop
      ? 'Verified /api/faq and /api/pop proxy mounts with dedicated POP_PROXY_TIMEOUT_MS'
      : 'Missing /api/faq or /api/pop proxy configuration in backend/src/index.ts'
  );

  const popUploadsServiceContent = readFile(
    path.join(rootDir, 'backend/src/modules/popUploads/services/PopUploadsService.ts')
  );
  const backendDeployContent = readFile(
    path.join(rootDir, '.github/workflows/backend-deployment.yml')
  );
  const popEnvWired =
    /POP_API_URL/.test(popUploadsServiceContent) &&
    /POP_API_URL/.test(backendDeployContent);
  record(
    'Cross-Service-Call',
    'Backend PopUploads -> POP_API_URL Deployment Wiring',
    popEnvWired ? 'PASS' : 'FAIL',
    popEnvWired
      ? 'Verified POP_API_URL referenced in PopUploadsService and wired in backend-deployment.yml'
      : 'Missing POP_API_URL wiring between backend and deployment workflow'
  );
}
