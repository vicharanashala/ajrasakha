# Developer Guide: Writing Tests for New Features

This guide explains how developers should add test cases for new features, microservices, or backend modules in the Ajrasakha monorepo.

---

## 1. How It Works (Automatic Discovery)

You **never** need to modify `.github/workflows/` when adding new tests. The test runners automatically discover your new files based on naming conventions:

| What You Built | Where to Put the Test | Test Runner | Automatic Match Rule |
| :--- | :--- | :--- | :--- |
| **New Microservice in `apis/`** | `apis/testing/e2e-api/[feature].spec.ts` | Playwright | Automatically matches `e2e-api/**/*.spec.ts` |
| **New Swagger UI Page** | `apis/testing/e2e-ui/[feature]-ui.spec.ts` | Playwright UI | Automatically matches `e2e-ui/**/*.spec.ts` |
| **New LLM Prompt or Agent Eval** | `apis/testing/promptfoo/promptfooconfig.yaml` | Promptfoo | Appended under the `tests:` array |
| **New Reviewer Backend Service** | `backend/src/modules/[module]/tests/*.test.ts` | Vitest | Automatically matches `**/*.test.ts` |
| **New Reviewer Frontend Feature** | `frontend/src/features/[feature]/tests/*.test.ts` | Vitest | Automatically matches `src/**/*.{test,spec}.*` |
| **New Python LangGraph Agent** | `ai/ajrasakha/agents/tests/test_[name].py` | Pytest | Automatically matches `test_*.py` |
| **New FastMCP Data Server** | `mcp/mcp_containers/[name]/` | FastMCP Lint | Automatically discovered in container scan |

---

## 2. Instant Test Scaffolding via CLI

To instantly generate boilerplate test cases with built-in latency benchmarks and boundary checks, run:

### For a New Microservice API Endpoint:
```bash
npm run test:new -- --type=api --name=disease-detector --endpoint=/detect-disease
```
This automatically scaffolds:
`apis/testing/e2e-api/disease-detector.spec.ts` with:
* `[HEALTH-CHECK]` endpoint validation.
* `[CONTRACT-SCHEMA]` payload assertion.
* `[INPUT-VALIDATION]` empty/invalid input 400 check.
* `[SECURITY-FUZZ]` SQLi and XSS injection defense check.

### For a New Backend Service:
```bash
npm run test:new -- --type=backend --name=pesticideRecommender
```
This scaffolds:
`backend/src/modules/pesticideRecommender/tests/pesticideRecommenderService.test.ts`

### Automated Diff-to-Test Case Building (From Repo Changes):
Prefer not to author from templates? Inspect your git diff (`origin/main...HEAD`, `--staged`, or `--working`), parse changed controllers/services/FastAPI routes/MCP tools/TS modules, and generate QA-grade test suites automatically:
```bash
# Preview what tests would be generated from your current branch diff (skips LLM unless --llm is passed)
npm run test:build:diff:dry

# Full QA-Engineer LLM pipeline + Vitest/Pytest verify + self-heal repair + QA report
npm run test:build:qa -- --working

# Offline deterministic AST-only mode (no LLM calls)
npm run test:build:diff -- --working --no-llm --verify
```
When any of `LLM_BASE_URL`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, or `MINIMAX_API_KEY`/`MINIMAX_BASE_URL` is configured (in your shell environment or in `.env`, `ai/.env`, or `backend/.env`), the generator automatically runs a **3-stage QA Engineer pipeline**: (1) cross-file context + test-matrix design (`SC-*`/`EC-*`), (2) assertion-rich code generation, and (3) a `--verify` self-heal repair loop gated by a static QA Quality Scorer.

> See **[Section 5: Automatic Test Case Generation (No Templates Needed)](#5-automatic-test-case-generation-no-templates-needed)** below for the complete architecture, API key storage rules, all CLI flags, LLM vs. offline commands, and a step-by-step walkthrough.

---

## 3. The 4 Essential Test Types Every New Feature Needs

When authoring test cases, ensure each new endpoint or service covers these four dimensions:

### 1. Operational Health Check (`TC-[NAME]-001`)
Verifies the microservice container is up and responsive within 500ms:
```typescript
test('TC-FEATURE-001: [HEALTH-CHECK] GET /health verifies operational status', async ({ request }, testInfo) => {
  const { status, body } = await executeTimedApiTest(request, testInfo, {
    method: 'GET',
    url: `${SERVICE_URL}/health`,
    maxLatencyMs: 500,
    expectedStatus: 200,
  });
  expect(status).toBe(200);
});
```

### 2. Contract & Schema Validation (`TC-[NAME]-002`)
Verifies the happy path returns expected fields and conforms to latency SLAs:
```typescript
test('TC-FEATURE-002: [CONTRACT-SCHEMA] POST /endpoint processes query', async ({ request }, testInfo) => {
  const { status, body } = await executeTimedApiTest(request, testInfo, {
    method: 'POST',
    url: `${SERVICE_URL}/endpoint`,
    data: { query: 'Sample input' },
    maxLatencyMs: 1000,
    expectedStatus: 200,
  });
  expect(status).toBe(200);
  expect(body).toHaveProperty('success', true);
});
```

### 3. Boundary & Input Validation (`TC-[NAME]-003`)
Verifies the service strictly rejects empty strings, negative values, or malformed data with HTTP 400 or 422:
```typescript
test('TC-FEATURE-003: [INPUT-VALIDATION] POST /endpoint rejects empty string with 400', async ({ request }, testInfo) => {
  const { status } = await executeTimedApiTest(request, testInfo, {
    method: 'POST',
    url: `${SERVICE_URL}/endpoint`,
    data: { query: '' },
    maxLatencyMs: 500,
    expectedStatus: 400,
  });
  expect(status).toBe(400);
});
```

### 4. Adversarial & Security Fuzzing (`TC-[NAME]-004`)
Attempts SQL injection, script injection, and obfuscation to verify the service never throws an unhandled 500 Server Error:
```typescript
test('TC-FEATURE-004: [SECURITY-FUZZ] POST /endpoint handles injection safely', async ({ request }, testInfo) => {
  const { status } = await executeTimedApiTest(request, testInfo, {
    method: 'POST',
    url: `${SERVICE_URL}/endpoint`,
    data: { query: "paddy'; DROP TABLE crops; <script>alert(1)</script>" },
    maxLatencyMs: 800,
    expectedStatus: 200,
  });
  expect(status).not.toBe(500);
});
```

---

## 4. How Your New Tests Appear in PR Reports

Once committed and pushed:
1. GitHub Actions detects changes in `apis/**`, `backend/**`, etc.
2. It executes your newly added tests alongside the existing baseline.
3. The automated QA reporter parses your new test IDs, extracts measured latencies, and automatically appends them to the **Executive Quality Gate Scorecard** in the PR comment thread.
4. If your test fails or breaches latency thresholds, the bot automatically formats steps to reproduce and generates a copy-paste `curl` command.

---

## 5. Automatic Test Case Generation (No Templates Needed)

If you prefer not to write tests from the manual templates in Section 2, the repository includes an automated **Diff-to-Test Suite Builder** under `testing/generator/` (`testing/generator/build-tests-from-diff.js`). It inspects your Git changes (or explicit source files), parses the code structure, generates tests that follow the auto-discovery rules in Section 1, optionally upgrades them with an LLM, scores their quality, runs them, and attempts to self-repair failures.

> **Important:** The generator is a **developer CLI tool** run locally from your terminal. It is **not** executed automatically by Jenkins or GitHub Actions — you review and commit the generated test files alongside your feature changes.

---

### 5.1 How the System Works (Architecture & Pipeline)

```mermaid
flowchart TB
    A["1. Diff Analyzer (diff-analyzer.js)<br/>git diff / --staged / --working / --files"] --> B["2. AST Parsers (parsers/)<br/>TS Compiler API & Python ast"]
    B --> C["3. Deterministic Emitters (emitters/)<br/>Starter Vitest / Pytest / Playwright suite"]
    C --> D{"LLM enabled?<br/>(Key/URL configured, not --no-llm,<br/>not plain --dry-run)"}
    D -- "No (Offline AST Mode)" --> F["Static QA Scorer (qa-scorer.js)<br/>0-100 score, Grade A-D"]
    D -- "Yes (Multi-Stage LLM Mode)" --> E1["4a. Context Collector<br/>Source + imports + neighbor tests"]
    E1 --> E2["4b. Stage 1: QA Test Matrix<br/>SC-* happy path & EC-* edge/RBAC/errors"]
    E2 --> E3["4c. Stage 2: Code Synthesis<br/>Mocked, assertion-rich test code"]
    E3 --> E4{"Quality Gate<br/>(length >= 60, tests > 0,<br/>0 tautologies, score >= starter?)"}
    E4 -- "Pass" --> F
    E4 -- "Fail / Error (fallback)" --> C
    F --> G{"--verify passed<br/>(and not --dry-run)?"}
    G -- "No" --> I["Write files (and optional --report)"]
    G -- "Yes" --> H["5. Run Vitest / Pytest<br/>(Playwright specs skipped)"]
    H --> J{"Tests pass?"}
    J -- "Yes" --> I
    J -- "No & LLM active &<br/>retries < --max-retries" --> K["Stage 3: Self-Heal Repair<br/>Send failure log to LLM (guard checks)"]
    K --> H
    J -- "No (retries exhausted<br/>or AST-only)" --> I
```

#### What happens in each stage

1. **Diff Analysis (`testing/generator/diff-analyzer.js`)**
   - Detects modified files and exact changed 1-based line ranges (`@@ -a,b +c,d @@`) from `git diff` (or treats all symbols as changed when using `--files=...` or untracked files in `--working` mode).
   - Maps each changed file to one of the 7 supported layers and determines its target test file path.
   - **Incremental vs. overwrite:**
     - If a primary test file already exists in a TypeScript layer (`backend/`, `frontend/`, `testers-dashboard/`), the generator checks existing tests in that directory, skips already-covered routes/methods/exports, and writes only the uncovered additions to `*.diff.test.ts`.
     - For Python layers (`apis/`, `gdb-draft/`, `mcp/`, `ai/`), it targets `test_auto_*.py` and skips routes/tools/functions/classes already mentioned in existing `.py` files in that test directory.
     - Pass `--overwrite` to regenerate the full primary test file instead.

2. **AST Parsing (`testing/generator/parsers/`)**
   - **TypeScript / JavaScript (`backend-parser.js`, `frontend-parser.js`):** Uses the TypeScript Compiler API (loaded from `backend/node_modules/typescript`, `frontend/node_modules/typescript`, or global `typescript`) to extract `routing-controllers` routes, `@Authorized` roles, `verifyNotTester` checks, Inversify `@inject` tokens, DTO validator classes, service methods, and exported functions/hooks/classes. Falls back to regex matching if `typescript` is not installed.
   - **Python (`python-parser.js` → `python-ast-helper.py`):** Uses Python's stdlib `ast` module to extract `FastAPI`/`APIRouter` apps and routes, Pydantic/TypedDict models (plus `Field` constraints like `min_length`, `max_length`, `gt`, `ge`, `lt`, `le`), auth dependencies (`require_api_key`, `Security(...)`, `Depends(...)`), `@mcp.tool` definitions, functions, and classes.

3. **Deterministic Starter Emission (`testing/generator/emitters/`) — Works 100% Offline**
   - **`backend-emitter.js`:** Builds Vitest + Supertest suites wired with `InversifyAdapter`, `routing-controllers`, `HttpErrorHandler`, mocked DI dependencies, and `403` RBAC tests for restricted routes or tester mutations.
   - **`frontend-emitter.js`:** Builds Vitest suites for frontend features/utilities/hooks/components, `testers-dashboard/backend/`, and backend `ts-module` utilities (`utils/`, `helpers/`, non-repository `shared/` files).
   - **`python-emitter.js`:** Builds Pytest suites using FastAPI `TestClient` (invalid-payload `400`/`422`, `max_length` boundary `422`, auth-key `401`/`403`/`503`, and `< 500` contract smoke checks), FastMCP tool checks (callable, docstring, safe-invocation guard), or general Python function/class unit scaffolds. With `--playwright`, also emits `apis/testing/e2e-api/<service>.auto.spec.ts` for changed `apis/` FastAPI files.

4. **Optional Multi-Stage LLM Enhancement & QA Quality Gate (`context-collector.js`, `llm-enhancer.js`, `qa-scorer.js`)**
   - **Cross-file context collection (`context-collector.js`):** Pulls the changed source file (up to `14,000` chars), the git diff (up to `4,500` chars), related local files (up to `3,500` chars each / `22,000` chars total — same-module `interfaces/` & `classes/validators/` first plus relative/`#root/`/`#shared/`/`@/` imports for TS; sibling and 1-level-deep `models.py`, `schemas.py`, `config.py`, `conftest.py`, `data.py` for Python), neighbor test examples (`3,000` chars each / `5,500` chars total; plus `mcp/tests/conftest.py` up to `2,500` chars for MCP), and up to `60` already-covered test names so the LLM avoids duplicates.
   - **Stage 1 — QA Test Plan (`designQaTestPlan`, `maxTokens: 1600`, `temperature: 0.1`):** Produces a concise test matrix covering `SC-*` happy paths & return contracts, `EC-*` boundary/negative inputs, RBAC/auth security (`401`/`403`), and dependency failure propagation.
   - **Stage 2 — Test Code Synthesis (`generateQaTestCode`, `maxTokens: 4096`, `temperature: 0.1`):** Implements every planned scenario using the starter scaffold's valid imports/DI bindings/fixtures and mocked external dependencies (zero live DB/network/LLM calls).
   - **Static QA Quality Scorer (`qa-scorer.js`):** Scores every generated file from `0` to `100` (`A` ≥ 85, `B` ≥ 70, `C` ≥ 50, `D` < 50):
     - `+20` for ≥ 1 test case; `+10` more for ≥ 3 test cases
     - `+25` if meaningful assertions ≥ test count (`+12` if > 0 but fewer than test count)
     - `+20` for negative/boundary/validation coverage (`400`/`404`/`409`/`422`, `toThrow`, `pytest.raises`, etc.)
     - `+10` for auth/RBAC checks (`401`/`403`, `X-API-Key`, `x-draft-token`, `x-test-role`, etc.)
     - `+15` for mock verification (`toHaveBeenCalled`, `mockResolvedValue`, `monkeypatch`, `MagicMock`, `AsyncMock`, etc.)
     - `-10` penalty if tests only check `< 500` status without asserting `200`/`201`/`202` or response payloads
     - `-10` per tautological placeholder (max `-25`), e.g. `expect(true).toBe(true)`, `expect(1).toBe(1)`, `assert True`
   - **Quality Gate fallback:** If the LLM returns `< 60` chars, `0` tests, any tautology (`tautologyCount > 0`), a score lower than the deterministic starter (`llmScore.score < detScore.score`), or throws an error/timeout, the generator **keeps the deterministic AST scaffold** and records the reason in `LLM Fallback:`.

5. **Verification & Self-Heal Repair Loop (`build-tests-from-diff.js`)**
   - With `--verify` (and not `--dry-run`), runs the generated test immediately:
     - **`.test.ts` / `.test.tsx`:** Runs Vitest in `backend/`, `frontend/`, or `testers-dashboard/backend/` (uses `<pkg>/node_modules/vitest/vitest.mjs` directly if present, otherwise `npx vitest run`) with offline dummy `PLIVO_*`, `VAPID_*`, and `VITE_FIREBASE_*` env vars.
     - **`.py`:** Runs `<pythonBin> -m pytest <file> -q --tb=short` inside `apis/<service>/`, `gdb-draft/`, `mcp/`, or `ai/` with fallback dummy `MINIMAX_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GOLDEN_MONGODB_URI`, `GOLDEN_MONGODB_INDEX`, and `MONGODB_URI` (when not already set).
     - **`.spec.ts` (Playwright):** Skipped with exit code `0` because Playwright specs require a running service.
   - **Stage 3 — Self-Heal Repair (`repairFailingTest`, `maxTokens: 4096`, `temperature: 0.05`):** When verification fails **and** LLM mode is active, sends the failure output (first `4,000` chars), current failing code, and source reference back to the LLM to fix imports, mocks, DI bindings, async/await, or wrong expectations, repeating up to `--max-retries=<n>` times (default `2`). Any repair that returns `< 40` chars, drops `testCount` to `0`, or increases `tautologyCount` is rejected immediately.
   - **Reports (`--report`, skipped on `--dry-run`):** Writes `testing/generator/reports/test-generation-report.json` and `testing/generator/reports/test-generation-report.md` (already gitignored).
   - **Process exit code:** `0` if all verified suites pass (or `--verify` was not run), `1` if any verified suite fails or a fatal error occurs.

#### Supported Layers & Auto-Generated Output Paths

| Changed Source Pattern | Layer / Kind | Primary Generated Test Path | Incremental / Extra Output |
| :--- | :--- | :--- | :--- |
| `backend/src/modules/<mod>/controllers/<name>.ts` | `backend` (`controller`) | `backend/src/modules/<mod>/tests/<name>.test.ts` | `<name>.diff.test.ts` if primary exists |
| `backend/src/modules/<mod>/services/<name>.ts` | `backend` (`service`) | `backend/src/modules/<mod>/tests/<name>.test.ts` | `<name>.diff.test.ts` if primary exists |
| `backend/src/modules/<mod>/repositories/**/<name>.ts` | `backend` (`service`) | `backend/src/modules/<mod>/tests/<name>.test.ts` | `<name>.diff.test.ts` if primary exists |
| `backend/src/modules/<mod>/(utils\|helpers)/**/<name>.ts` | `backend` (`ts-module`) | `backend/src/modules/<mod>/tests/<name>.test.ts` | `<name>.diff.test.ts` if primary exists |
| `backend/src/shared/**/<name>.ts` *(excl. `interfaces/`, `index.ts`)* | `backend` (`service` for `repositories/`, else `ts-module`) | `backend/src/shared/__tests__/<name>.test.ts` | `<name>.diff.test.ts` if primary exists |
| `frontend/src/features/<feat>/**/<name>.(ts\|tsx\|js\|jsx)` | `frontend` (`feature`) | `frontend/src/features/<feat>/tests/<name>.test.ts` | `<name>.diff.test.ts` if primary exists |
| `frontend/src/(utils\|stores\|lib\|components\|hooks\|services\|routes\|shared)/**/<name>.(ts\|tsx\|js\|jsx)` | `frontend` (`shared`) | `frontend/src/<area>/__tests__/<name>.test.ts` | `<name>.diff.test.ts` if primary exists |
| `testers-dashboard/backend/**/<name>.ts` | `testers-dashboard` (`ts-module`) | `testers-dashboard/backend/tests/<name>.test.ts` | `<name>.diff.test.ts` if primary exists |
| `apis/<service>/**/<name>.py` *(excl. `apis/testing/`)* | `apis` (`python-api`) | `apis/<service>/tests/test_auto_<name>.py` | Plus `apis/testing/e2e-api/<service>.auto.spec.ts` with `--playwright` (when FastAPI routes are emitted; non-word chars in `<service>` become `_`) |
| `gdb-draft/**/<name>.py` | `gdb-draft` (`python-service`) | `gdb-draft/tests/test_auto_<name>.py` | Skips already-covered symbols unless `--overwrite` |
| `mcp/mcp_containers/<container>/**/<name>.py` | `mcp` (`mcp-container`) | `mcp/tests/test_auto_<container>_<name>.py` *(non-word chars become `_`)* | Skips already-covered symbols unless `--overwrite` |
| `mcp/<subdir>/**/<name>.py` *(excl. `tests`, `reports`, `scripts`, `systemd`, `__pycache__`)* | `mcp` (`mcp-module`) | `mcp/tests/test_auto_<subdir>_<name>.py` *(non-word chars become `_`)* | Skips already-covered symbols unless `--overwrite` |
| `mcp/<name>.py` | `mcp` (`mcp-module`) | `mcp/tests/test_auto_<name>.py` | Skips already-covered symbols unless `--overwrite` |
| `ai/ajrasakha/tools/(answer_shortener\|daily_price\|golden)/**/<name>.py` | `ai` (`ai-tool`) | `ai/ajrasakha/tools/<tool>/tests/test_auto_<name>.py` | Skips already-covered symbols unless `--overwrite` |
| `ai/ajrasakha/(agents\|utils\|prompts\|schemas\|location)/**/<name>.py` | `ai` (`ai-agent`) | `ai/ajrasakha/agents/tests/test_auto_<name>.py` | Skips already-covered symbols unless `--overwrite` |
| `ai/ajrasakha/<pkg>/**/<name>.py` *(excl. `tests`, `tools`, `__pycache__`)* | `ai` (`ai-module`) | `ai/ajrasakha/<pkg>/tests/test_auto_<name>.py` | Skips already-covered symbols unless `--overwrite` |

**Automatically skipped paths:** `acc/` (moved to the standalone `vicharanashala/acc-ajrasakha` repository), existing tests (`*.test.*`, `*.spec.*`, `test_*.py`, `*_test.py`, `conftest.py`, `__init__.py`), `frontend/src/routeTree.gen.ts`, `testing/`, `docs/`, `.github/`, `reports/`, `node_modules/`, `.venv/`, `dist/`, `build/`, and non-source files (`.md`, `.json`, `.yml`/`.yaml`, `.lock`, `.txt`, `.html`, `.css`, images, `.log`, `.env`, `.example`, `.sh`, `.groovy`, `Dockerfile`).

---

### 5.2 Where to Store LLM API Keys & Supported Providers

The generator calls `loadDotEnvIfPresent()` (`testing/generator/llm-enhancer.js`) automatically on startup. It checks secrets in this exact **priority order** (earlier sources win; existing shell variables are **never** overwritten):

1. **Shell / process environment variables** (highest priority — ideal for one-off runs or CI)
2. **`.env`** at the repository root — **recommended** for personal LLM test-generation keys (gitignored via `.gitignore`)
3. **`ai/.env`** (gitignored via `ai/.gitignore`)
4. **`backend/.env`** (gitignored via `backend/.gitignore`)

> **Never commit API keys.** Confirm your `.env` file is ignored before adding secrets:
> ```bash
> git check-ignore -v .env ai/.env backend/.env
> ```
> Keys starting with `test-`, `dummy`, `placeholder`, `your-`, or `changeme` (case-insensitive) are automatically treated as placeholders and ignored by `isUsableSecret()`.

#### Supported LLM Providers (Auto-Detection Order)

If `LLM_PROVIDER` is not set, the generator picks the first configured provider in the order below:

| Priority | Provider (`LLM_PROVIDER`) | Required Env Var(s) | Optional Base URL & Default | Model Env Var & Default *(overridden by `LLM_TEST_MODEL`)* |
| :---: | :--- | :--- | :--- | :--- |
| 1 | `openai-compatible` | `LLM_BASE_URL` *(e.g. Ollama, vLLM, LiteLLM)* | `LLM_BASE_URL` (key: `LLM_API_KEY` → `OPENAI_API_KEY` → `'local-key'`) | `OPENAI_MODEL` → `gpt-4o-mini` |
| 2 | `anthropic` | `ANTHROPIC_API_KEY` | `https://api.anthropic.com/v1/messages` *(fixed)* | `ANTHROPIC_MODEL` → `claude-3-5-sonnet-latest` |
| 3 | `openai` | `OPENAI_API_KEY` | `OPENAI_BASE_URL` → `https://api.openai.com/v1` | `OPENAI_MODEL` → `gpt-4o-mini` |
| 4 | `gemini` | `GEMINI_API_KEY` | Google Generative Language API `v1beta` *(fixed)* | `GEMINI_MODEL` → `gemini-3.1-flash-lite` |
| 5 | `minimax` | `MINIMAX_API_KEY` or `MINIMAX_BASE_URL` | `MINIMAX_BASE_URL` → `https://api.minimax.io/v1` *(fallback key: `'local-minimax'`)* | `MINIMAX_MODEL` → `MiniMaxAI/MiniMax-M2.7` |

#### Additional Generator Environment Variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `LLM_PROVIDER` | *(auto-detect)* | Pin a specific provider (`openai-compatible`, `anthropic`, `openai`, `gemini`, or `minimax`). If that provider lacks its required env var(s), auto-detection falls through to the table order above. |
| `LLM_TEST_MODEL` | *(provider default)* | Global model override applied to whichever provider is selected. |
| `LLM_TEST_TIMEOUT_MS` | `60000` | Per-LLM HTTP request timeout in milliseconds. |
| `PYTHON_BIN` | `ai/.venv/...` → `python` | Python interpreter used for Python AST parsing and `--verify` Pytest execution. Set `PYTHON_BIN=python3` on Linux/macOS if `python` is not aliased. |

#### Example `<repo-root>/.env` Snippets

**Cloud provider (pick one — e.g., Gemini):**
```dotenv
LLM_PROVIDER=gemini
GEMINI_API_KEY=your-real-key-here
# Optional: override the default model (gemini-3.1-flash-lite)
# LLM_TEST_MODEL=gemini-3.1-flash-lite
# Optional: increase timeout for large files (default: 60000 ms)
# LLM_TEST_TIMEOUT_MS=90000
```

**Local / self-hosted OpenAI-compatible model (Ollama, vLLM, etc. — no paid API key needed):**
```dotenv
LLM_PROVIDER=openai-compatible
LLM_BASE_URL=http://localhost:11434/v1
LLM_API_KEY=local-key
LLM_TEST_MODEL=qwen2.5-coder:7b
```

#### Two Subtle `.env` Gotchas to Watch Out For

- **`MINIMAX_BASE_URL` in `ai/.env`:** `ai/.env.example` sets `MINIMAX_BASE_URL=https://api.minimax.io/v1` even when `MINIMAX_API_KEY=` is empty. Because the detector activates MiniMax whenever `MINIMAX_BASE_URL` is non-empty (using `'local-minimax'` as the key), copying `ai/.env.example` to `ai/.env` can trigger an unintended MiniMax call that fails auth and falls back to AST. Fix by passing `--no-llm`, pinning `LLM_PROVIDER` to your actual provider, or removing/commenting out `MINIMAX_BASE_URL` when not using MiniMax.
- **`OPENAI_BASE_URL` in `ai/.env`:** `ai/.env.example` sets `OPENAI_BASE_URL` to an internal server address. If you put a public `OPENAI_API_KEY` in `<repo-root>/.env` while `ai/.env` also exists, explicitly add `OPENAI_BASE_URL=https://api.openai.com/v1` in `<repo-root>/.env` (or your shell) so requests go to the intended endpoint.

---

### 5.3 Terminal Commands Reference (With & Without LLM)

Run all commands from the **repository root**. When forwarding flags through `npm run`, include `--` before the flags (or invoke `node testing/generator/build-tests-from-diff.js ...` directly).

#### Built-in `package.json` Shortcuts

| npm Script | Equivalent Command | Purpose |
| :--- | :--- | :--- |
| `npm run test:build:diff` | `node testing/generator/build-tests-from-diff.js` | Generate tests from `origin/main...HEAD` (auto-enables LLM if configured). |
| `npm run test:build:diff:dry` | `node testing/generator/build-tests-from-diff.js --dry-run` | Preview planned test files without writing to disk (skips LLM unless `--llm` is added). |
| `npm run test:build:diff:verify` | `node testing/generator/build-tests-from-diff.js --verify --report` | Generate tests, run Vitest/Pytest immediately, and save JSON/MD reports. |
| `npm run test:build:qa` | `node testing/generator/build-tests-from-diff.js --llm --verify --report` | Full QA LLM pipeline + verification + self-heal repair + JSON/MD reports. |
| `npm run test:generator` | `node --test testing/generator/tests/generator.test.mjs` | Run the generator's own unit test suite. |
| `npm run test:new -- --from-diff` | Forwards all flags to `build-tests-from-diff.js` | Alias to the diff-based generator. *(Without `--from-diff`, `test:new` uses the legacy template scaffold.)* |

#### All CLI Flags

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--base=<ref>` | `origin/main` | Git ref to diff against (`<ref>...HEAD`; falls back to `main`, `origin/main`, then `HEAD~1..HEAD`). |
| `--staged` | off | Inspect staged changes only (`git diff --cached`). |
| `--working` | off | Inspect uncommitted working tree changes plus untracked files. |
| `--files=<a,b>` | none | Explicit comma-separated source paths (relative to repo root); generates for all symbols in those files. |
| `--dry-run` | off | Preview planned files without writing, verifying, or saving reports. Skips LLM unless `--llm` is also passed. |
| `--overwrite` | off | Overwrite existing primary test files instead of writing `*.diff.test.ts` or skipping already-covered symbols. |
| `--playwright` | off | For changed `apis/` FastAPI files, also emit `apis/testing/e2e-api/<service>.auto.spec.ts`. |
| `--llm` | auto *(off on `--dry-run`)* | Request multi-stage LLM synthesis (falls back to deterministic AST with a notice if no live key/URL is found). |
| `--no-llm` / `--deterministic` | off | Force offline deterministic AST/schema mode even if an LLM API key is configured. |
| `--verify` | off | Run Vitest/Pytest immediately on generated files (Playwright `.spec.ts` files are skipped). |
| `--max-retries=<n>` | `2` | Maximum Stage 3 self-heal repair attempts per failing file when `--verify` and LLM mode are active (`0` disables repair). |
| `--report` | off | Write `testing/generator/reports/test-generation-report.json` and `.md` (ignored on `--dry-run`). |
| `-h`, `--help` | — | Print CLI help and exit. |

#### Commands **Without LLM** (Offline / Deterministic AST-Only)

```bash
# 1. Preview uncommitted changes (including new untracked files) without writing anything
npm run test:build:diff:dry -- --working

# 2. Generate + verify tests for uncommitted changes (100% offline, ignores any keys in .env)
npm run test:build:diff -- --working --no-llm --verify --report

# 3. Generate + verify tests for staged changes only
npm run test:build:diff -- --staged --no-llm --verify

# 4. Generate + verify tests for your branch diff against origin/main (or a custom base branch)
npm run test:build:diff -- --base=origin/main --no-llm --verify --report

# 5. Target specific file(s) directly
npm run test:build:diff -- --files=backend/src/modules/crop/controllers/CropController.ts,apis/chemical_detector/main.py --no-llm --verify

# 6. Include Playwright E2E API spec for a changed FastAPI microservice
npm run test:build:diff -- --files=apis/chemical_detector/main.py --playwright --no-llm

# 7. Regenerate a full primary test file instead of creating *.diff.test.ts
npm run test:build:diff -- --files=backend/src/modules/crop/controllers/CropController.ts --overwrite --no-llm --verify
```

#### Commands **With LLM** (Multi-Stage QA Engineer Mode)

*(Assumes a real API key or `LLM_BASE_URL` is set in `.env`, `ai/.env`, `backend/.env`, or your shell environment.)*

```bash
# 1. Full QA pipeline on uncommitted working changes (Plan -> Code -> Score -> Verify -> Self-Heal -> Report)
npm run test:build:qa -- --working

# 2. Full QA pipeline on staged changes only
npm run test:build:qa -- --staged

# 3. Full QA pipeline on your branch diff against origin/main (or custom base ref)
npm run test:build:qa -- --base=origin/main

# 4. Target specific file(s) with up to 3 self-heal repair attempts
npm run test:build:qa -- --files=backend/src/modules/crop/services/CropService.ts --max-retries=3

# 5. Preview LLM-generated output in-memory WITHOUT writing to disk
#    (--dry-run skips LLM by default, so pass --llm explicitly here)
npm run test:build:diff -- --working --dry-run --llm

# 6. Emit both Pytest unit tests (LLM-enhanced) and a Playwright E2E spec for a FastAPI service
npm run test:build:qa -- --files=apis/writing_assistant/main.py --playwright
```

**Passing a key for a single terminal command (without editing `.env`):**

*Bash / Zsh (macOS / Linux / Git Bash):*
```bash
LLM_PROVIDER=gemini GEMINI_API_KEY="your-real-key" npm run test:build:qa -- --working
```

*PowerShell (Windows):*
```powershell
$env:LLM_PROVIDER="gemini"; $env:GEMINI_API_KEY="your-real-key"; npm run test:build:qa -- --working
```

*(Optionally add `LLM_TEST_MODEL` in the same way to try a different model, or `PYTHON_BIN=python3` on Linux/macOS if `python` is unavailable.)*

---

### 5.4 Step-by-Step Guide to Follow Along

Follow these steps from the **repository root** whenever you finish implementing a feature or bug fix:

1. **Confirm your changes and prerequisites**
   - Make sure your edited or newly added source files live in one of the supported paths in Section 5.1 (not `acc/`).
   - Run `git status` to see whether your changes are uncommitted (`--working`), staged (`--staged`), or committed on your branch (`--base=origin/main`).
   - If you changed **TypeScript** files, ensure dependencies are installed in the affected app (`backend/`, `frontend/`, or `testers-dashboard/backend/`) so the AST parser and Vitest verifier are available.
   - If you changed **Python** files, ensure `ai/.venv` exists or set `PYTHON_BIN` to a Python environment that has `pytest` installed.

2. **Choose your mode (Without LLM vs. With LLM)**
   - **No API key / fast offline baseline?** Use `--no-llm` (AST-only mode). Skip straight to Step 3.
   - **Want assertion-rich `SC-*`/`EC-*` suites and automatic failure repair?** Add your provider key (or local `LLM_BASE_URL`) to `<repo-root>/.env` (see Section 5.2), and verify it stays untracked:
     ```bash
     git check-ignore -v .env
     ```

3. **Run a dry-run preview first**
   ```bash
   # Preview uncommitted changes (never writes files; skips LLM unless --llm is added)
   npm run test:build:diff:dry -- --working

   # Or preview committed branch changes against origin/main
   npm run test:build:diff:dry
   ```
   Check the printed list:
   - Verify the planned output paths match the modules you changed.
   - Confirm whether new files will be written as `*.test.ts`, incremental `*.diff.test.ts`, or `test_auto_*.py`.
   - If it says `No uncovered changed source modules found`, check the listed `Skipped` reasons (for example, your change may already be covered, in a skipped path, or not staged/committed for the selected mode).

4. **Generate and verify the tests**
   - **Option A — Without LLM (offline AST-only):**
     ```bash
     npm run test:build:diff -- --working --no-llm --verify --report
     ```
   - **Option B — With LLM (full 3-stage QA + self-heal loop):**
     ```bash
     npm run test:build:qa -- --working
     ```
   *(Swap `--working` for `--staged`, `--base=origin/main`, or `--files=path/to/file1,path/to/file2` as needed. Add `--playwright` for changed `apis/` FastAPI microservices if you also want a `.auto.spec.ts` API spec.)*

5. **Read the CLI summary and QA report**
   Each generated file prints a status line like:
   ```text
   ✔ [WROTE | LLM-QA | QA 90/100 (A)] backend/src/modules/crop/tests/CropController.diff.test.ts (6 cases from backend/src/modules/crop/controllers/CropController.ts) [VERIFIED PASS, repaired x1]
   ```
   - `LLM-QA` vs. `AST`: confirms whether LLM output passed the Quality Gate or fell back to deterministic AST (if it fell back, check the `LLM Fallback:` line printed right underneath).
   - `QA <score>/100 (<grade>)`: static quality score (`A` ≥ 85, `B` ≥ 70, `C` ≥ 50, `D` < 50).
   - `VERIFIED PASS` / `VERIFY FAILED`: immediate Vitest or Pytest result (`repaired xN` shows how many Stage 3 repair passes ran).
   - `Warnings:`: highlights gaps such as missing negative/boundary tests or smoke-only `< 500` checks.
   - Open `testing/generator/reports/test-generation-report.md` (or `.json`) for the full summary table.

6. **Review and strengthen the generated test files**
   - Open every generated test file and verify the assertions match your actual business logic (especially if a file fell back to `AST` mode, received a smoke-only `< 500` warning on FastAPI routes, or represents a critical security/RBAC rule).
   - If you passed `--playwright` for an `apis/` service, start that service locally and run Playwright manually (since `--verify` skips `.spec.ts` files).
   - Optionally re-run the affected Layer 1 suite from the repo root to ensure no regressions alongside existing tests:
     ```bash
     npm run test:layer1:backend    # or frontend / ai / mcp / gdb-draft / apis
     ```

7. **Commit only your source changes and generated tests**
   - Run `git status` and confirm that `.env` and `testing/generator/reports/` are **not** staged or tracked.
   - Stage and commit the generated `*.test.ts`, `*.diff.test.ts`, `test_auto_*.py`, or `*.auto.spec.ts` files together with your feature changes, then open your PR.

---

### 5.5 Troubleshooting & Known Limitations

| Issue / Limitation | Cause & What to Do |
| :--- | :--- |
| `--llm requested, but no live provider key/URL was found` | No valid key/URL was found in shell env, `.env`, `ai/.env`, or `backend/.env` (or the key starts with a placeholder prefix like `test-`, `dummy`, `placeholder`, `your-`, `changeme`). Set a real key or `LLM_BASE_URL`, or use `--no-llm`. |
| Unexpected `LLM Fallback:` to `AST` | Check the exact reason printed under the file: HTTP error/timeout (increase `LLM_TEST_TIMEOUT_MS`), placeholder/missing MiniMax key with `MINIMAX_BASE_URL` set in `ai/.env`, internal `OPENAI_BASE_URL` in `ai/.env`, or the LLM output failed the Quality Gate (`< 60` chars, `0` tests, tautologies, or lower score than starter). |
| Dry-run shows `skipped on dry-run` | By design, `--dry-run` avoids paid/slow LLM calls even when a key is configured. Add `--llm` alongside `--dry-run` if you specifically want to preview LLM-generated code. |
| `No uncovered changed source modules found` | Either the diff mode doesn't match where your edits live (try `--working` vs. `--staged` vs. `--base=main`), existing tests already cover those symbols (try `--overwrite`), or the file is in a skipped path (`docs/`, `testing/`, `acc/`, etc.). |
| `python` command not found when parsing/verifying `.py` files | Set `PYTHON_BIN=python3` (or point `PYTHON_BIN` to your virtualenv's Python executable). |
| `acc/` files are skipped | The `acc/` codebase moved to the standalone `vicharanashala/acc-ajrasakha` repository, which manages its own test suites and CI. |
| Pure utility/helper tests score `B` (~75/100) | `qa-scorer.js` uses one shared rubric that awards `+10` for auth/RBAC checks and `+15` for mock verification. Pure math/formatting helpers don't need those, so a `B` grade can still be completely appropriate. |
| Generated Playwright `.spec.ts` shows `PASS` without running | `--verify` skips Playwright specs because they require a running microservice. Run `npx playwright test <spec-path>` against the live/local service to verify them. |
| Large files or deep Python imports lose context | `context-collector.js` truncates source at `14,000` chars, deps at `3,500` each (`22,000` total), diffs at `4,500` chars, and repair logs at `4,000` chars, and checks Python sibling modules only 1 subpackage level deep. You may need to add missing imports or edge cases manually. |
| Single-file unit/API scope only | The generator creates tests one changed file at a time. It does **not** automatically generate Layer 2 cross-service contract tests or Layer 3 end-to-end synthetic journeys, and `--max-retries` caps self-heal repair attempts (default `2`). |
| Testing changes to the generator itself | Run `npm run test:generator` to execute `testing/generator/tests/generator.test.mjs`. |
