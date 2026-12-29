# Ajrasakha Testing, Jenkins CI/CD & Test Generator — Team Handoff Guide

> **Who this guide is for:** Anyone on the team — developers, QA testers, DevOps, or managers — who wants to understand this work from scratch **just by reading this one document**.  
> **Plain-English promise:** Technical terms are explained the moment they appear so you never have to guess what something means.  
> **Last checked against the code:** Branch `feat/acc-multirepo-jenkins-integration` (including `Jenkinsfile`, `testing/`, `apis/testing/`, and `ai/ajrasakha/agents/config.py`).

---

## Start Here: What Is This Work? (In 30 Seconds)

Ajrasakha is a big project made of many different apps written in different languages: websites (React), servers (Node.js/TypeScript), an AI brain (Python/LangGraph), helper mini-services (FastAPI), and data connectors (MCP).

Instead of running one giant, slow test every time a developer changes a single line, this work gives the team **three things**:

1. **A 3-Layer Automated Test Suite** — checks each app on its own (**Layer 1**), checks that connected apps still speak the same language (**Layer 2**), and runs a nightly end-to-end dress rehearsal of farmer journeys (**Layer 3**).
2. **A Self-Hosted Jenkins CI/CD Setup** — a ready-to-run Docker container that automatically runs the right tests whenever someone opens a Pull Request (PR), runs the full dress rehearsal every night, and publishes easy-to-read HTML reports. (It also handles the separate `acc-ajrasakha` repository.)
3. **An Automated Diff-to-Test Generator** — a command-line helper that looks at the code you changed in Git, writes starter unit/API tests for you, can optionally upgrade them with an AI assistant, scores their quality, runs them, and tries to fix broken tests automatically.

### Quick Jump to the 4 Questions

1. [Complete system architecture, different modules, and how they communicate](#1-complete-system-architecture-different-modules--how-they-communicate)
2. [Which external APIs, datasets, or services does this depend on?](#2-which-external-apis-datasets-or-services-does-this-depend-on)
3. [Are there any hardcoded values or assumptions that should eventually be moved into configuration?](#3-are-there-any-hardcoded-values-or-assumptions-that-should-eventually-be-moved-into-configuration)
4. [What are the known limitations (including limitations of the recommendations)?](#4-what-are-the-known-limitations-including-limitations-of-the-recommendations)

---

## 1. Complete System Architecture, Different Modules & How They Communicate

### 1.1 The Big Picture

Think of the whole system like an **airport security and inspection line**:

- **Layer 1 (Individual Checks)** inspects each bag (each app) separately, in parallel, and **only** inspects the bags that were actually changed in your Pull Request.
- **Layer 2 (Connection / Contract Checks)** checks the **handoffs** between apps — for example, making sure the website calls an address that the backend actually provides, and that both use the same status words and character limits.
- **Layer 3 (Nightly Dress Rehearsal)** runs every night at 02:00 UTC to replay 5 connected mini-pipelines and check 55 farmer-journey scenarios without slowing down daytime PRs.
- **Jenkins** is the **automated control room** that receives notifications from GitHub, decides what needs to run, runs everything inside one pre-packed container, and displays the reports.
- **The Test Generator** is a **separate developer tool** (run from your terminal, not automatically by Jenkins) that creates and checks new tests from your Git changes.

```mermaid
flowchart TB
    subgraph Start["How Work Starts"]
        GH["GitHub Pull Requests & Pushes<br/>(ajrasakha & acc-ajrasakha)"]
        NIGHT["Nightly Timer<br/>(Every night ~02:00 UTC)"]
        DEV["Developer Terminal<br/>(npm run test:* commands)"]
    end

    subgraph Jenkins["Jenkins Control Room (testing/jenkins/)"]
        SETUP["Auto-Setup (casc.yaml)<br/>Creates all jobs automatically"]
        PLAN["Smart Traffic Cop (Jenkinsfile)<br/>Checks changed files via git diff"]
        BOX["Pre-packed Docker Container<br/>Node 22 + pnpm + Python 3.12 + Chrome"]
    end

    subgraph L1["Layer 1: Check Each App On Its Own (Parallel)"]
        BE["Reviewer Backend<br/>(54 test files)"]
        TD["Testers Dashboard Backend<br/>(19 test files)"]
        FE["Reviewer Frontend<br/>(21 test files)"]
        AI["AI & LangGraph Brain<br/>(77 test files)"]
        MCP["MCP Data Connectors<br/>(10 test files)"]
        GDB["GDB Draft PDF Service<br/>(9 test files)"]
        APIS["APIs Suite<br/>(Fake Servers + Promptfoo +<br/>Playwright + 7 Python services)"]
    end

    subgraph L2["Layer 2: Check Handoffs Between Apps"]
        C1["4 Source-Code Text Checks<br/>(Routes, Tool Signatures,<br/>Microservices, Shared Enums)"]
        C2["Edge-Case Checks +<br/>Real In-Process Python API Calls"]
    end

    subgraph L3["Layer 3: Nightly End-to-End Rehearsal"]
        P["5 Connected Python Pipelines<br/>(Weather, Mandi, PoP, GDB, Draft/QA)"]
        S["55 Farmer Scenarios<br/>(7 Question Types, 19 Categories)"]
    end

    subgraph Gen["Automated Test Generator (Developer Tool)"]
        G1["Read Git Changes<br/>(diff-analyzer.js)"]
        G2["Understand Code Structure<br/>(TS / Python Parsers)"]
        G3["Write Starter Tests<br/>(Emitters)"]
        G4["Optional AI Upgrade & Score<br/>(llm-enhancer + qa-scorer)"]
        G5["Run & Auto-Repair<br/>(Vitest / Pytest loop)"]
    end

    subgraph Out["Results & Reports"]
        HTML["8 Interactive HTML Dashboards<br/>(in Jenkins sidebar)"]
        JUNIT["JUnit Test Summaries<br/>(ai, mcp, gdb-draft)"]
        FILES["Saved .md / .json / .html / .log Files"]
    end

    GH --> SETUP --> PLAN
    NIGHT --> SETUP
    DEV --> L1 & L2 & L3 & G1
    PLAN --> L1 & L2 & L3
    L2 --> C1 & C2
    L3 --> P --> S
    G1 --> G2 --> G3 --> G4 --> G5
    L1 & L2 & L3 --> HTML & JUNIT & FILES
```

---

### 1.2 Every Module Explained in Plain English

#### A. The Jenkins Control Room (`testing/jenkins/` and root `Jenkinsfile`)

Jenkins is packaged so you don't have to click through setup screens or install Node, Python, and browsers by hand.

| File | What it does (in simple words) |
| :--- | :--- |
| [Dockerfile](file:///d:/programm3d/ajrasakha/testing/jenkins/Dockerfile) | Builds one self-contained box with Jenkins, Node.js 22, pnpm 10.4.1, Python 3.12 (via `uv`), Playwright Chromium browser, and all pre-installed test libraries. |
| [docker-compose.yml](file:///d:/programm3d/ajrasakha/testing/jenkins/docker-compose.yml) | Starts that Jenkins container on port `8080`, saves Jenkins data in persistent volumes, gives Chrome 2 GB of shared memory so it doesn't crash, and optionally mounts your local folder for offline demos. |
| [casc.yaml](file:///d:/programm3d/ajrasakha/testing/jenkins/casc.yaml) | **JCasC** ("Jenkins Configuration as Code") — instead of configuring jobs by clicking in the web UI, this file automatically creates every job and credential when Jenkins starts. |
| [plugins.txt](file:///d:/programm3d/ajrasakha/testing/jenkins/plugins.txt) | Lists the Jenkins add-ons to install (Git, GitHub PR detection, HTML reports, JUnit summaries, timestamps, colors, cleanup, JCasC, Job DSL). |
| [relax-csp.groovy](file:///d:/programm3d/ajrasakha/testing/jenkins/init.groovy.d/relax-csp.groovy) | Adjusts Jenkins's built-in browser security rule (CSP) so the generated HTML reports can display colors and working filter buttons. |
| [Jenkinsfile](file:///d:/programm3d/ajrasakha/Jenkinsfile) | The actual step-by-step recipe Jenkins follows on every build: figure out what files changed, run the right Layer 1 checks in parallel, run Layer 2 (unless it's a nightly Layer 3 run), and publish all reports. |

**Jobs Jenkins creates automatically:**
1. **`ajrasakha-pr-pipeline`** — watches GitHub PRs and branches for `vicharanashala/ajrasakha`. Runs only affected Layer 1 checks + Layer 2. Skips Layer 3 so PRs stay fast.
2. **`ajrasakha-layer3-nightly`** — runs on a schedule (default `H 2 * * *`, roughly 02:00 UTC nightly) against `main`. Runs **only Layer 3**, so a broken daytime unit test never blocks the nightly full-system check.
3. **`acc-ajrasakha-pr-pipeline`** — watches the **separate** `vicharanashala/acc-ajrasakha` repository (the `acc/` code recently moved out of this monorepo into its own repo). Changes to one repo only trigger that repo's pipeline.
4. **Optional local demo jobs** (`ajrasakha-local-dev` and `acc-ajrasakha-local-dev`) — automatically appear only if you mount local Git folders (`/repo-origin` or `/acc-repo-origin`) into Docker for offline demos.

> **Smart design choice in `Jenkinsfile`:** Each parallel Layer 1 branch uses `catchError`. That means if the Backend test fails, the Frontend, AI, MCP, GDB Draft, APIs, **and** Layer 2 checks **still finish running** so developers see *every* problem in one run instead of fixing one failure at a time.

---

#### B. Layer 1: Individual App Checks (`testing/runners/` and `apis/testing/`)

Each runner script automatically finds the test files for its app, supplies **fake/dummy API keys** so tests stay offline and never touch real servers, runs the app's test tool (`vitest` for JS/TS or `pytest` for Python), and calls a report formatter to turn raw results into nice Markdown, JSON, and HTML dashboards.

| Suite | Runner & Reporter | Test Tool & Scope | What it checks |
| :--- | :--- | :--- | :--- |
| **Reviewer Backend** (`backend/`) | [backend-runner.js](file:///d:/programm3d/ajrasakha/testing/runners/backend-runner.js) → `format-backend-report.js` | Vitest — **54** unit/scenario files (skips 1 `integration.test.ts` that needs live MongoDB) | Question routing, peer review, moderator approval, role permissions (e.g. blocking `tester` from editing data), banned chemicals, crops, audit logs, WhatsApp/Plivo handlers, GDB cleaning. |
| **Reviewer Frontend** (`frontend/`) | [frontend-runner.js](file:///d:/programm3d/ajrasakha/testing/runners/frontend-runner.js) → `format-frontend-report.js` | Vitest — **21** test files | Login/logout, question workbench, answer diff views, 6-point QA checklist, 13 GDB flags, 2-hour SLA timers, WhatsApp formatting, push notifications. |
| **Testers Dashboard Backend** (`testers-dashboard/backend/`) | Runs directly inside `Jenkinsfile` via `npx vitest run` | Vitest — **19** test files | Trust Score & Experience Score math, Go/No-Go Release Health rules, messy Google Sheet date/typo cleanup, tester logs, live Zoho bug ticket syncing. *(No HTML report yet.)* |
| **AI & LangGraph Brain** (`ai/`) | [ai-runner.js](file:///d:/programm3d/ajrasakha/testing/runners/ai-runner.js) → `format-ai-report.py` | Pytest — **77** files across 4 folders (`agents/tests`, `answer_shortener/tests`, `daily_price/tests`, `golden/tests`) | Routing questions to the right tool, rejecting non-farming/abusive queries, 2-hour expert fallback, weather/mandi/soil/schemes logic, translation, memory isolation between turns. |
| **MCP Data Connectors** (`mcp/`) | [mcp-runner.js](file:///d:/programm3d/ajrasakha/testing/runners/mcp-runner.js) → `format-mcp-report.js` | Pytest — **10** files in `mcp/tests/` | All 11 containerized data bridges (Weather, IMD, Agmarknet, eNAM, Market, Soil Health, PoP, PoP v2, Golden Dataset, FAQ, Reviewer System, Review Search) and banned-chemical screening. |
| **GDB Draft Service** (`gdb-draft/`) | [gdb-draft-runner.js](file:///d:/programm3d/ajrasakha/testing/runners/gdb-draft-runner.js) → `format-gdb-draft-report.py` | Pytest — **9** files in `gdb-draft/tests/` | Drafting cited answers from agricultural PDFs, handling scanned PDFs, fallback to local document index when the Anara research service times out, blocking unauthorized file access. |
| **APIs Suite** (`apis/`) | [agentic-runner.js](file:///d:/programm3d/ajrasakha/apis/testing/agentic-runner.js) → `generate-qa-report.js` | 4 tools in sequence: Promptfoo + Playwright API + Playwright UI + Pytest (**7 of 14** `apis/` folders) | Starts local fake HTTP servers if port `8005` isn't already running, runs AI prompt/safety checks (Promptfoo), tests API contracts & Swagger docs pages (Playwright), then runs Python unit tests for 7 microservices via [run-python-apis-tests.js](file:///d:/programm3d/ajrasakha/apis/testing/run-python-apis-tests.js). |

**How Python test data becomes a nice HTML report:**  
All Python runners (`ai`, `mcp`, `gdb-draft`, and `apis`) temporarily add `testing/reporters/` to `PYTHONPATH` so our small helper [pytest_json_plugin.py](file:///d:/programm3d/ajrasakha/testing/reporters/pytest_json_plugin.py) writes a clean `pytest-results.json` file. Then the formatter script turns that JSON into HTML/Markdown dashboards. They also write JUnit XML (`--junitxml`) so Jenkins shows pass/fail trends natively.

**Local CLI helper ([orchestrator.js](file:///d:/programm3d/ajrasakha/testing/orchestrator.js)):**  
When running tests on your own laptop without Jenkins, `testing/orchestrator.js` runs the chosen layers one after another from a single command (`npm run test:hybrid` or `npm run test:all`).

---

#### C. Layer 2: Connection / Contract Checks (`testing/contracts/`)

Think of Layer 2 as a **translation checker**. Even if Frontend and Backend both pass their own tests, things still break if Frontend renames a field and Backend doesn't.

[validate-contracts.js](file:///d:/programm3d/ajrasakha/testing/contracts/validate-contracts.js) runs **5 suites**:

1. **`backend-frontend-contracts.js`** — reads source files to confirm Frontend screens match Backend routes, permission guards, character limits (like 100,000 chars), and the **timeout chain** (Frontend waits longer than Backend, which waits longer than `gdb-draft`, so nothing hangs up too early).
2. **`ai-mcp-contracts.js`** — checks that the AI engine's tool list and `MCP_URLS` match what the MCP connector servers actually expect.
3. **`microservices.js`** — checks that microservices expose expected health checks, auth headers, and cross-service connections (like Reviewer Backend calling the Chemical Detector, or `gdb-draft` checking `x-draft-token`).
4. **`type-parity.js`** — checks that TypeScript and Python share the exact same vocabulary (user roles, question statuses, notification types, GDB statuses, source types).
5. **`edge-cases.js`** — does **two different things**:
   - Checks 1–8 run **small local JavaScript checks** for payload limits, India map boundaries, disguised banned chemical names (like `4ldr1n` or lookalike Cyrillic letters), 3-approval peer review reset rule, MongoDB IDs, 7 Indian scripts, prompt injection/XSS, and pagination caps.
   - Check 9 launches [python_edge_runner.py](file:///d:/programm3d/ajrasakha/testing/contracts/python_edge_runner.py), which loads the **real Python FastAPI apps in memory** (using FastAPI's `TestClient`, with DB and LLM calls faked) and sends real HTTP-style requests through them.

---

#### D. Layer 3: Nightly End-to-End Farmer Journey (`testing/e2e-synthetic/`)

[synthetic-farmer-journey.js](file:///d:/programm3d/ajrasakha/testing/e2e-synthetic/synthetic-farmer-journey.js) runs in **two phases**:

- **Phase A (Real In-Process Pipelines):** Runs [e2e_pipeline_runner.py](file:///d:/programm3d/ajrasakha/testing/e2e-synthetic/e2e_pipeline_runner.py) to test **5 connected Python pipelines** in memory (no real network or database needed):
  1. **Weather Pipeline** (`E2E-WEATHER`)
  2. **Mandi Market Price Pipeline** (`E2E-MANDI`)
  3. **Package of Practices Pipeline** (`E2E-POP`)
  4. **Golden Dataset & 2-Hour Fallback Pipeline** (`E2E-GDB-FALLBACK`)
  5. **Drafting, Writing Assistant & Answer-Check Pipeline** (`E2E-AUTHOR-DRAFT-QA`)
- **Phase B (55-Scenario Matrix):** Loops through **55 scenarios** (`SCN-001` to `SCN-055`) covering all **7 question types** (Unique, GDB, Weather Dynamic, Mandi Dynamic, Scheme Dynamic, Static Dynamic, Outreach) and **19 farming categories**. For each scenario, it confirms the linked Phase A pipeline passed and runs lightweight JavaScript checks (such as checking Indian-language text roundtrips, non-agri refusals, banned-chemical detection, or the 3-approval consensus reset rule).

---

#### E. The Automated Diff-to-Test Generator (`testing/generator/`)

This is a developer helper you run on your laptop to save time writing unit/API tests after changing code. It works like a 5-step assembly line:

1. **Find what changed ([diff-analyzer.js](file:///d:/programm3d/ajrasakha/testing/generator/diff-analyzer.js)):** Runs `git diff` (or reads `--files=...`) to see which files and exact line numbers changed, skips docs/configs/existing tests, and skips `acc/` (now in its own repo).
2. **Read the code structure (`parsers/`):** Uses the TypeScript Compiler API for JS/TS files and [python-ast-helper.py](file:///d:/programm3d/ajrasakha/testing/generator/parsers/python-ast-helper.py) for Python files to extract functions, classes, routes, and decorators (**AST** simply means turning code into a structured outline of its functions and classes).
3. **Create a guaranteed starter test (`emitters/`):** Generates a clean, valid starter test file for Backend, Frontend, or Python (`ai`, `mcp`, `gdb-draft`, `apis`). This works 100% offline with zero AI keys.
4. **Optional AI upgrade + Quality Check ([context-collector.js](file:///d:/programm3d/ajrasakha/testing/generator/context-collector.js), [llm-enhancer.js](file:///d:/programm3d/ajrasakha/testing/generator/llm-enhancer.js), [qa-scorer.js](file:///d:/programm3d/ajrasakha/testing/generator/qa-scorer.js)):**
   - Gathers the changed file, nearby imported types/validators/models, and existing test examples from the same folder.
   - If you have an AI API key/URL configured (and didn't pass `--dry-run` or `--no-llm`), it runs a **2-step AI prompt**:
     - *Stage 1 (Plan):* Drafts a QA test matrix (happy paths, edge cases, permissions, error handling).
     - *Stage 2 (Code):* Writes the full test file using that plan and the starter imports.
   - **Quality Gate (`qa-scorer.js`):** Scores the test out of 100 (grades A–D) and checks for fake/useless tests like `expect(true).toBe(true)`. If the AI produced 0 tests, fake checks, or scored lower than the starter template, the generator **keeps the starter template instead**.
5. **Optional Verify & Self-Heal Loop ([build-tests-from-diff.js](file:///d:/programm3d/ajrasakha/testing/generator/build-tests-from-diff.js)):**
   - With `--verify`, immediately runs Vitest or Pytest on the newly written test file.
   - If it fails and AI mode is active, *Stage 3 (Repair)* sends the error log back to the AI to fix imports, mocks, or wrong expectations — up to `--max-retries` times (default `2`). It rejects any "fix" that cheats by deleting tests or adding fake assertions.

*(Note: There is also an older scaffolding script [testing/templates/generate-test.js](file:///d:/programm3d/ajrasakha/testing/templates/generate-test.js). If you pass `--from-diff`, it forwards to the new generator. If you don't, it uses old templates — see Limitations below.)*

---

### 1.3 How the Modules Actually Communicate

Nobody uses magic message queues here — all communication is simple and direct:

| From → To | How they talk |
| :--- | :--- |
| **GitHub → Jenkins** | GitHub sends a webhook to `/github-webhook/` whenever a PR opens or updates (plus Jenkins checks every 15 minutes as a backup). |
| **`Jenkinsfile` → Runners** | Runs shell commands (`npm run test:layer1:*`, `test:layer2:contracts`, `test:layer3:synthetic`). |
| **`orchestrator.js` → Runners** | Spawns each runner as a separate child process (`child_process.spawn`) one by one and prints its output live. |
| **Node Runners → Test Tools** | Spawns `npx vitest` (JS/TS) or `<python> -m pytest` (Python), passing fake API keys through environment variables. |
| **Python Tests → Report Formatters** | `pytest_json_plugin.py` saves `pytest-results.json` to disk; the formatter reads that JSON file and creates `.md`, `.json`, and `.html` reports. |
| **Layer 2 & 3 (Node) → Python Apps** | Node uses `spawnSync` to run `python_edge_runner.py` / `e2e_pipeline_runner.py`. Python runs FastAPI apps in memory and prints a **single JSON line** to standard output (`stdout`), which Node parses. |
| **APIs Suite (`agentic-runner.js`) → Mock Servers** | Checks `http://localhost:8005/health` (0.6s timeout). If nothing answers, starts local Node HTTP servers (some returning SSE / `text/event-stream` responses for MCP checks) in the same process, runs Promptfoo + Playwright against `http://localhost:<port>`, then closes them. |
| **Test Generator → Python / Git / AI / Tests** | Shells out to `git diff` and `python-ast-helper.py` (reads JSON back), calls AI providers over plain HTTPS (`fetch`), writes test files directly to disk, and spawns Vitest/Pytest for `--verify`. |
| **Recent Repo Split (`acc-ajrasakha`)** | The `acc/` app moved to its own GitHub repository (`vicharanashala/acc-ajrasakha`). Jenkins watches it with a separate job (`acc-ajrasakha-pr-pipeline`), and `diff-analyzer.js` skips `acc/` paths here. |

---

### 1.4 Two Simple Walkthroughs

**What happens when a developer opens a Pull Request touching `backend/`?**
1. GitHub pings Jenkins → `ajrasakha-pr-pipeline` starts `Jenkinsfile`.
2. `Jenkinsfile` compares the PR branch against `main` using `git diff`.
3. It sees changes in `backend/`, so it turns on **Layer 1 Backend** + **Layer 2 Contract Gate** (and skips Frontend, AI, MCP, GDB Draft, APIs, and Layer 3).
4. Layer 1 installs backend packages, builds TypeScript, runs all 54 backend test files with fake keys, and writes the backend report.
5. Layer 2 checks cross-app contracts (including backend ↔ frontend routes and in-process Python checks).
6. Jenkins publishes the HTML reports on the sidebar, archives the `.md`/`.json`/`.log` files, and reports Pass/Fail back to GitHub.

**How to run things yourself (quick reference):**

```bash
# Start Jenkins locally (open http://localhost:8080, default login: admin / ajrasakha-admin)
docker compose -f testing/jenkins/docker-compose.yml up -d --build

# Run individual test suites from repo root
npm run test:layer1:backend
npm run test:layer1:frontend
npm run test:layer1:ai
npm run test:layer1:mcp
npm run test:layer1:gdb-draft
npm run test:layer1:apis
npm run test:layer2:contracts
npm run test:layer3:synthetic

# Run Layer 2 + 3 together locally, or run everything (except testers-dashboard)
npm run test:hybrid
npm run test:all

# Preview & run the automated test generator
npm run test:build:diff:dry     # preview only (no files written, no AI calls)
npm run test:build:diff:verify  # generate + run Vitest/Pytest immediately
npm run test:build:qa           # AI upgrade + verify + auto-repair + save report
npm run test:generator          # unit tests for the generator itself
```

---

## 2. Which External APIs, Datasets, or Services Does This Depend On?

The most important thing to know here is the difference between **services that are actually called over the internet** and **application services that are faked/simulated during tests**.

### 2.1 Bucket A: Real External Dependencies (Actually Called)

These are the **only** external services actually contacted by Jenkins, builds, or the test generator:

| Service / Source | When it is called | Why it is needed |
| :--- | :--- | :--- |
| **GitHub** (`github.com` & GitHub API) | Jenkins PR discovery, repo checkout, commit status updates | Lets Jenkins find PRs/branches, download code, and post Pass/Fail checks on PRs. *(Production needs a `GITHUB_TOKEN` PAT to avoid rate limits and enable PR status badges.)* |
| **Docker Hub & GitHub Container Registry (GHCR)** | When building the Jenkins Docker image | Downloads the base Jenkins image (`jenkins/jenkins:lts-jdk17`) and the Python tool `uv` (`ghcr.io/astral-sh/uv:latest`). |
| **NodeSource, npm & Playwright CDN** | Building Jenkins image & running `Jenkinsfile` | Installs Node.js 22, `pnpm@10.4.1`, app packages, `@playwright/test`, `promptfoo`, and the Chromium browser (`1.65.0`). |
| **PyPI** (Python Package Index) | Building Jenkins image | Downloads Python 3.12 test libraries via `uv pip install`. |
| **AI / LLM APIs *(Optional — Test Generator only)*** | **Only** when you run `testing/generator/` with a real API key/URL (skipped on `--dry-run` and `--no-llm`) | Lets the generator write smarter tests and auto-repair failures. Supports: **OpenAI** (`api.openai.com/v1`), **any OpenAI-compatible server** (`LLM_BASE_URL`, like vLLM/Ollama), **Anthropic** (`api.anthropic.com/v1/messages`), **Google Gemini** (`generativelanguage.googleapis.com`), and **MiniMax** (`api.minimax.io/v1` or `MINIMAX_BASE_URL`). |

> **Do I need any API keys to run the tests?**  
> **No.** Every Layer 1, Layer 2, and Layer 3 test runs completely offline with dummy keys injected by the runners. You only need a **GitHub token** for production Jenkins, and an **AI API key/URL** if you want AI-upgraded tests from the generator.

---

### 2.2 Bucket B: App Services, APIs & Datasets (Faked / Mocked During Automated Tests)

The **real Ajrasakha application** depends on all of the services and datasets below in production. During automated Layer 1, Layer 2, and Layer 3 tests, **none of them are called live** — they are replaced by fake/in-memory stand-ins:

| Category | Real Application Services & Datasets | How tests handle them |
| :--- | :--- | :--- |
| **Databases & Search** | MongoDB / MongoDB Atlas (`agriai`, Golden DB vector search index, `prod_copy_db`, mandi/crop collections) | Replaced with in-memory fakes and mocks. The one test requiring a live DB (`CropRepository.integration.test.ts`) is explicitly skipped by `backend-runner.js`. |
| **Login, Alerts & Messaging** | Firebase Auth, Web Push (VAPID), Plivo phone/SMS, WhatsApp Business API | Runners inject dummy keys (`VITE_FIREBASE_*`, `VAPID_*`, `PLIVO_*`). WhatsApp is mocked on local port `4000`. |
| **App AI, Translation & Research** | MiniMax (`api.minimax.io`), Bodhan AI (`api.bodhan.ai`), OpenAI, Anthropic, Gemini, Anara research API (used by `gdb-draft`) | Dummy keys injected (`test-minimax-key`, etc.); HTTP/model calls are mocked. |
| **Government & Live Farming APIs** | IMD Weather, Annam Weather Stations (AWS), Agmarknet, eNAM, Other Markets, Soil Health Card, Govt Schemes (PM-KUSUM, PM-KISAN, PMFBY, PMMSY, AIF, NBHM), KVK Outreach | Mocked using Python patches, `TestClient`, and local Node mock servers (`mock-apis-server.js`). |
| **Knowledge & Safety Datasets** | Golden Dataset (GDB), Package of Practices (PoP / PAU university PDFs), CIBRC banned pesticide list, FAQ & Review Search datasets, local PDF library (`gdb-draft`), HuggingFace/GCS backups | Replaced with small sample data inside tests. `mcp-runner.js` also sets `EMBEDDING_MODEL=BAAI/bge-large-en-v1.5` and `DEVICE=cpu` as defaults. |

---

### 2.3 Bucket C: Test Data Built Directly Into Source Code

Two test datasets live **inside the code files themselves** instead of separate JSON/CSV files:
- **55 synthetic farmer scenarios (`SCN-001`–`SCN-055`)** are written directly inside [synthetic-farmer-journey.js](file:///d:/programm3d/ajrasakha/testing/e2e-synthetic/synthetic-farmer-journey.js).
- **Promptfoo test prompts and checks** are written directly inside [promptfooconfig.yaml](file:///d:/programm3d/ajrasakha/apis/testing/promptfoo/promptfooconfig.yaml).

---

## 3. Are There Any Hardcoded Values or Assumptions That Should Eventually Be Moved into Configuration?

Yes — quite a few values are currently baked straight into code files. Moving them into shared config files (or environment variables) will prevent drift and make production safer.

### 3.1 Jenkins & CI Setup

| Where it lives | What is hardcoded / assumed | Why it matters (plain English) | Better place for it |
| :--- | :--- | :--- | :--- |
| [Jenkinsfile](file:///d:/programm3d/ajrasakha/Jenkinsfile) | `PYTHON_BIN=/opt/ajrasakha-venv/bin/python`, `PLAYWRIGHT_BROWSERS_PATH=/ms-playwright`, 45-min timeout, keep last `20` logs / `10` artifacts, and long folder-name lists for Layer 1 & 2 | Locks the pipeline to one exact container layout, and folder lists are duplicated in two places. | Shared Jenkins global env vars + one small path-mapping config file. |
| [casc.yaml](file:///d:/programm3d/ajrasakha/testing/jenkins/casc.yaml) & [docker-compose.yml](file:///d:/programm3d/ajrasakha/testing/jenkins/docker-compose.yml) | Default login **`admin` / `ajrasakha-admin`**; fixed `numExecutors: 4` | If someone forgets to set a password in production, Jenkins starts with a publicly known weak password! | Require real secrets in production (fail to start if missing); make executor count configurable. |
| [casc.yaml](file:///d:/programm3d/ajrasakha/testing/jenkins/casc.yaml) & [docker-compose.yml](file:///d:/programm3d/ajrasakha/testing/jenkins/docker-compose.yml) | Default repo names (`vicharanashala/ajrasakha`, `acc-ajrasakha`), **feature branch defaults** (`*/feat/jenkins-testing-integration`, `*/feat/jenkins-testing-pipeline`), 15m scan interval, `H 2 * * *` cron | Feature branch names quickly go out of date after they are merged. | Move to `.env` deployment settings; default local branches to `*/main`. |
| [casc.yaml](file:///d:/programm3d/ajrasakha/testing/jenkins/casc.yaml), [Dockerfile](file:///d:/programm3d/ajrasakha/testing/jenkins/Dockerfile), [relax-csp.groovy](file:///d:/programm3d/ajrasakha/testing/jenkins/init.groovy.d/relax-csp.groovy) | `useScriptSecurity: false`, `safe.directory '*'`, `ALLOW_LOCAL_CHECKOUT=true`, and CSP allowing `'unsafe-inline'` scripts/styles | Convenient for local demos and interactive HTML reports, but too permissive for a hardened production server. | Separate "local demo" vs "production hardened" config; serve reports without `'unsafe-inline'` (or from a separate domain). |
| [Dockerfile](file:///d:/programm3d/ajrasakha/testing/jenkins/Dockerfile) | Most Python packages have **no version numbers** (only `mcp>=1.26.0,<2.0` and `fastmcp>=3.1.1` are bounded) | Rebuilding the Docker image months later can silently install a breaking newer version. | Pin exact versions in a `requirements-ci.txt` or `uv.lock` file. |

---

### 3.2 Test Runners, Mock Servers & App Config Mismatches

| Where it lives | What is hardcoded / assumed | Why it matters (plain English) | Better place for it |
| :--- | :--- | :--- | :--- |
| `testing/runners/*.js` & [build-tests-from-diff.js](file:///d:/programm3d/ajrasakha/testing/generator/build-tests-from-diff.js) | Copy-pasted dummy env vars (`PLIVO_*`, `VAPID_*`, `VITE_FIREBASE_*`, `test-*-key`, `mongodb://localhost:27017`) | Duplicated across ~5 files — when the app adds one new required env var, someone has to update 5 places. | One shared `.env.test` file or `testing/shared/test-env.js` helper. |
| [agentic-runner.js](file:///d:/programm3d/ajrasakha/apis/testing/agentic-runner.js) & [mock-apis-server.js](file:///d:/programm3d/ajrasakha/apis/testing/mock-apis-server.js) vs [ai/ajrasakha/agents/config.py](file:///d:/programm3d/ajrasakha/ai/ajrasakha/agents/config.py) | Hardcoded port numbers — **and they have already drifted apart!** (See table below.) | Mocks and the real AI config disagree on which port services live on. | One shared service-port manifest JSON read by both mocks and runners. |
| [ai/ajrasakha/agents/config.py](file:///d:/programm3d/ajrasakha/ai/ajrasakha/agents/config.py) | Private IP defaults `REMOTE_IP = "100.100.108.44"` and `GOLDEN_API_URL = "http://100.125.133.1:8110"`; `MINIMAX_MODEL = "MiniMax-M4"` | Private network IP addresses shouldn't be baked into source code, and the **MiniMax model name disagrees** with the test generator (`MiniMaxAI/MiniMax-M2.7`). | Environment-only settings with startup checks; align model defaults. |
| [run-python-apis-tests.js](file:///d:/programm3d/ajrasakha/apis/testing/run-python-apis-tests.js) | Hardcoded list of 7 `PYTHON_SERVICES` | Any new microservice folder added under `apis/` is silently skipped unless someone edits this list. | Auto-discover `apis/*/tests` (with a small opt-out list if needed). |
| [edge-cases.js](file:///d:/programm3d/ajrasakha/testing/contracts/suites/edge-cases.js) | Character limits (`30000`, `100000`, `4000`, `10`), India map box (`6.7–37.1°N`, `68.1167–97.4167°E`), banned chemicals list, lookalike character maps, pagination max `100` | Copies production constants into JS instead of reading them — if prod changes a limit, this check won't notice. | Share one JSON contract file or verify directly against real Python/TS code. |
| [synthetic-farmer-journey.js](file:///d:/programm3d/ajrasakha/testing/e2e-synthetic/synthetic-farmer-journey.js) | 55 inline scenarios, SLA millisecond budgets, `90000` ms Python timeout | Adding/editing a scenario or speed budget means editing runner code. | Move scenarios & SLA budgets into `scenarios.json`. |
| [promptfooconfig.yaml](file:///d:/programm3d/ajrasakha/apis/testing/promptfoo/promptfooconfig.yaml) | Global latency limit `2500` ms and inline YAML test cases | Cannot tune speed budgets separately for laptop vs. staging vs. production. | Environment variables + separate test dataset files. |

#### Example of Port Drift Already Happening Today

| Service | Port in Mock Harness (`mock-apis-server.js`) | Port in Real AI Config (`ai/.../config.py`) |
| :--- | :---: | :---: |
| Golden Dataset (`gdb`) | `9005` | `8110` |
| Weather MCP (`weather`) | `9017` | `8113` |
| Daily Price MCP (`daily_price`) | *(missing from mock harness)* | `8111` |
| Soil / eNAM / Agmarknet / Reviewer / Location / Schemes / Chemical Checker | `9008 / 9002 / 9006 / 9007 / 9000 / 9009 / 9101` | Same |

---

### 3.3 Automated Test Generator

| Where it lives | What is hardcoded / assumed | Why it matters (plain English) | Better place for it |
| :--- | :--- | :--- | :--- |
| [llm-enhancer.js](file:///d:/programm3d/ajrasakha/testing/generator/llm-enhancer.js) | Default models (`gpt-4o-mini`, `claude-3-5-sonnet-latest`, `gemini-3.1-flash-lite`, `MiniMaxAI/MiniMax-M2.7`), provider priority order, token limits (`1600`/`4096`), temperature (`0.1`/`0.05`), timeout (`60000` ms), `diffText` cap (`4500` chars), error log cap (`4000` chars) | Model names go stale fast (e.g., `MiniMax-M2.7` vs `MiniMax-M4` in `ai/config.py`), and fixed caps can cut off big diffs or errors. | Central `testing/generator/generator.config.json` with env overrides. |
| [context-collector.js](file:///d:/programm3d/ajrasakha/testing/generator/context-collector.js) | `MAX_CONTEXT_FILE_CHARS = 3500`, `MAX_TOTAL_DEPS_CHARS = 22000`, source cap `14000`, max `4` files per `interfaces`/`classes/validators` folder, max `60` test names | Large files get trimmed, so the AI can miss methods or types near the bottom of a file. | Configurable budgets tuned for the chosen model's context size. |
| [qa-scorer.js](file:///d:/programm3d/ajrasakha/testing/generator/qa-scorer.js) | Fixed point weights (`20 / 10 / 25 / 20 / 10 / 15`), penalties (`-10`, up to `-25`), grade cutoffs (`A>=85`, `B>=70`, `C>=50`) | Uses one rigid rubric for every file type — unfairly lowers scores for simple helper functions that have no login checks or mocks. | Separate scoring profiles per file type (`controller`, `service`, `util`, `api`). |
| [diff-analyzer.js](file:///d:/programm3d/ajrasakha/testing/generator/diff-analyzer.js) | Regex rules mapping folders to test paths; default base branch `origin/main` | Moving or renaming a folder requires editing JavaScript code. | Declarative folder-mapping config file. |
| [generate-test.js](file:///d:/programm3d/ajrasakha/testing/templates/generate-test.js) *(legacy)* | Hardcoded fallback URL `http://localhost:8005` and dummy `expect(true).toBe(true)` backend template | Developers who run it without `--from-diff` get outdated/placeholder test files. | Retire legacy flags or update them to match the new generator. |

---

## 4. What Are the Known Limitations (Including Limitations of the Recommendations)?

Being honest about what **a green checkmark actually proves** — and what it **does not** — is critical before anyone relies on these tests for a production release.

### 4.1 What "All Tests Passed" Proves vs. What It Does NOT Prove

| Verified by Green CI / Tests ✅ | NOT Verified by Green CI / Tests ❌ |
| :--- | :--- |
| Code compiles (backend) and unit/business-logic rules work with mocked data | Real MongoDB Atlas queries, indexes, vector search, or migrations |
| Frontend & Backend agree on route names, guards, enums, and timeouts (statically) | Real network traffic between live Docker containers or cloud services |
| Python FastAPI apps handle sample requests cleanly in memory (via `TestClient`) | Live third-party APIs (IMD weather, Agmarknet/eNAM, WhatsApp, Plivo, Firebase, Zoho, Anara) |
| Banned-chemical rules, RBAC locks, and formatting logic behave as coded | **Real-world quality/accuracy of AI agricultural recommendations** from live LLMs |
| Test generator builds syntactically valid tests and checks basic score/run status | Live end-to-end response latency under real farmer traffic |

---

### 4.2 Where Tests Use Shortcuts or Simulations Instead of Real Code

1. **Promptfoo mostly tests fake JavaScript simulations, not live AI models:**  
   In [apis-llm-provider.js](file:///d:/programm3d/ajrasakha/apis/testing/promptfoo/providers/apis-llm-provider.js), only `agriculture_classifier` tries to call a real HTTP server — and if that server isn't running, it silently falls back to a keyword check. The other 3 targets (`writing_assistant`, `ans_gen_pop`, `langgraph_agent`) are **100% hardcoded JavaScript simulations**, so passing Promptfoo does **not** prove the real AI prompts or LLMs behave properly.
2. **Layer 3 Phase B is not 55 independent end-to-end runs:**  
   In [synthetic-farmer-journey.js](file:///d:/programm3d/ajrasakha/testing/e2e-synthetic/synthetic-farmer-journey.js):
   - Phase A runs **5** real in-process Python pipelines (with external deps faked).
   - Phase B links each of the 55 scenarios to one of those 5 stages and runs small local JS checks (UTF-8 preservation, regex checks for a few scenarios, a local `Set` check for the 3-approval rule, and a simple pass-through label for many scenarios).
   - Reported latency (`nodeMs + stageMs`) is **not** live farmer wait time.
   - **Minor bug to know about:** For `SCN-051` through `SCN-055`, the pass/fail check uses the right overridden stage (`E2E-MANDI`, `E2E-WEATHER`, `E2E-AUTHOR-DRAFT-QA`), **but** the latency line right below it forgets the override and pulls the timing from the default stage type instead.
   - **Minor label drift:** The top comment and console banner inside the file still say `"50 Scenarios"` even though there are **55**.
3. **Layer 2 `edge-cases.js` checks 1–8 test copies, not production code:**  
   Only check 9 (`python_edge_runner.py`) imports the real Python FastAPI apps. Checks 1–8 re-implement the rules locally in JavaScript, so a bug introduced in production won't necessarily fail checks 1–8.
4. **No live database integration test in CI:**  
   `CropRepository.integration.test.ts` (needs live MongoDB `prod_copy_db`) is explicitly skipped in `backend-runner.js`.

---

### 4.3 CI / Pipeline & Coverage Blind Spots

1. **Frontend build errors are silently swallowed:**  
   [Jenkinsfile](file:///d:/programm3d/ajrasakha/Jenkinsfile) runs `pnpm run build > reports/frontend-build.log 2>&1 || true`. Because of `|| true`, a broken frontend production build **will still show as green** unless unit tests also fail.
2. **Testers Dashboard gaps:**
   - Not included in [orchestrator.js](file:///d:/programm3d/ajrasakha/testing/orchestrator.js) (so `npm run test:all` skips it).
   - Jenkins runs its backend Vitest suite, but publishes **no HTML dashboard or JUnit XML** for it.
   - Its **frontend** tests are not run by `Jenkinsfile`.
3. **Half of the `apis/` folders have no Python tests in the sweep:**  
   Out of 14 service folders under `apis/` (excluding `testing/`), [run-python-apis-tests.js](file:///d:/programm3d/ajrasakha/apis/testing/run-python-apis-tests.js) runs **7** (`answer-check`, `writing_assistant`, `weather_apis`, `mandi_apis`, `agriculture_classifier`, `ffv_api`, `langgraph-openai-adapter`). The other **7** (`acc_api`, `answer-scoring`, `ans_gen_pop`, `chemical_detector`, `grammar_validator_api`, `imd_weather_api_wrapper`, `proxy_api`) are not in the list — and currently contain **zero** `*test*.py` files.
4. **Regex-based contract checks can be fragile:**  
   Layer 2 scans source code as plain text. Clean refactors (splitting a decorator across lines, moving a type alias, re-exporting from another file) can either cause false alarms or let a real mismatch slip through.
5. **Pytest continues past import errors:**  
   `ai-runner.js` and `mcp-runner.js` pass `--continue-on-collection-errors` so one broken import doesn't hide other test results. Always check the JUnit/HTML report for collection errors, not just the test count.
6. **Minor doc drift in `testing/jenkins/README.md`:**  
   It lists **7** HTML reports in the sidebar and forgets to mention **L1 APIs QA Report**, even though `Jenkinsfile` actually publishes all **8**.

---

### 4.4 Limitations of the Automated Test Generator

1. **Unfair scoring on simple helper files:**  
   `qa-scorer.js` gives extra points for login/permission checks (`+10`) and mocks (`+15`). Pure math or string-formatting helpers don't need those, so great tests for them can still only score ~75 (`B`). It also only detects a handful of exact fake-assertion patterns.
2. **Limited view of big files & Python imports:**  
   `context-collector.js` cuts off large files (`14k` chars for source, `3.5k` per dependency, `22k` total) and only checks 1 folder level deep for Python siblings (`models.py`, `schemas.py`, `config.py`, etc.). That's why first-try tests sometimes fail and need the auto-repair step.
3. **Single-file unit/API focus only:**  
   It generates tests one changed file at a time — it cannot invent cross-service contract tests or multi-step E2E journeys. It also skips `acc/` (now its own repo) and is **not** run automatically inside Jenkins.
4. **Bounded auto-repair & silent fallback:**  
   Repair stops after `--max-retries` (default `2`). If the AI fails, times out, returns too little code, inserts fake checks, or scores below the starter template, the generator **silently falls back** to the basic starter test (the reason is saved in the report).
5. **Playwright specs are not executed by `--verify`:**  
   For generated `.spec.ts` files, `verifyGeneratedTest` simply returns OK with `"Syntax check skipped for Playwright spec (requires running service)"`.
6. **Legacy script trap:**  
   Running [generate-test.js](file:///d:/programm3d/ajrasakha/testing/templates/generate-test.js) with `--type=backend` (and **without** `--from-diff`) still produces empty `expect(true).toBe(true)` placeholders.

---

### 4.5 Prioritized Improvement Recommendations — and Their Trade-Offs

Every recommended fix has a real benefit **and** a catch or trade-off worth knowing up front:

| Priority | Recommendation | Effort | Trade-off / Limitation of This Recommendation |
| :--- | :--- | :---: | :--- |
| **Quick Win** | Remove `\|\| true` from the frontend `pnpm run build` step in `Jenkinsfile` | Small | May immediately turn existing PRs red if the frontend already has build errors that were hidden before. |
| **Quick Win** | Fix the `SCN-051`–`SCN-055` stage-duration lookup & `"50"` → `"55"` text in `synthetic-farmer-journey.js` | Small | Still measures in-process mocked latency, not real end-user speed. |
| **Quick Win** | Update `testing/jenkins/README.md` to list the 8th report (*L1 APIs QA Report*) and retire/fix legacy `generate-test.js --type=backend` | Small | Only fixes confusion/traps; doesn't expand test coverage by itself. |
| **Quick Win** | Align the MiniMax default model (`M4` vs `M2.7`) and require a real Jenkins admin password in production | Small | Requires setting env vars cleanly before starting production Jenkins (no more out-of-the-box login without `.env`). |
| **Medium-Term** | Move dummy env vars, service ports, and pinned Python versions into shared config / lockfiles (`.env.test`, port manifest, `requirements-ci.txt`) | Medium | Needs upkeep whenever a new service or dependency is added; pinning versions means teams must deliberately upgrade packages. |
| **Medium-Term** | Add `testers-dashboard` to `orchestrator.js`, publish its HTML/JUnit report, and run its frontend tests in Jenkins | Medium | Slightly increases CI runtime for `testers-dashboard/` PRs. |
| **Medium-Term** | Switch `run-python-apis-tests.js` to auto-discover `apis/*/tests` and write starter suites for the 7 untested `apis/` services | Medium | Auto-discovery alone won't test those 7 services until someone actually writes tests for them (several depend on external APIs/models that must be mocked). |
| **Medium-Term** | Give `qa-scorer.js` different scoring profiles (`controller` vs `service` vs `util`) and move generator caps to a config file | Medium | Still a heuristic score — a high score **never** guarantees a test checks the right business rule; human review is still needed. |
| **Hardening** | Remove `'unsafe-inline'` CSP / `useScriptSecurity: false` for production Jenkins | Medium | Interactive filter buttons and inline styles inside the 8 HTML reports would need to be moved to external JS/CSS files (or served from a separate sandboxed domain). |
| **Strategic** | Add scheduled **live staging smoke tests** (real MongoDB test DB + real LLM endpoints + real cross-container HTTP calls) to replace simulated Promptfoo / Phase B checks | Large | Costs real API money, needs staging secrets and test-data cleanup, can occasionally flake when external APIs have hiccups, and is too slow to block every PR — best run nightly rather than on PRs. |

---

### Where Reports Are Saved (When You Want to Inspect Results)

After Jenkins runs, all **8 HTML dashboards** appear in the left sidebar (and raw files are archived):

- **L1 Backend Report:** `backend/reports/backend-verification-report.html`
- **L1 Frontend Report:** `frontend/reports/frontend-verification-report.html`
- **L1 AI Agents Report:** `ai/reports/ai-agents-verification-report.html` (+ JUnit XML)
- **L1 MCP Validation Report:** `mcp/reports/mcp-validation-report.html` (+ JUnit XML)
- **L1 GDB Draft Report:** `gdb-draft/reports/gdb-draft-verification-report.html` (+ JUnit XML)
- **L1 APIs QA Report:** `apis/testing/reports/qa-verification-report.html`
- **L2 Cross-Boundary Contracts Report:** `testing/contracts/reports/contracts-verification-report.html`
- **L3 E2E Synthetic Journey Report:** `testing/e2e-synthetic/reports/synthetic-journey-report.html`
- **Test Generator Reports (when run with `--report`):** `testing/generator/reports/test-generation-report.{md,json}`
