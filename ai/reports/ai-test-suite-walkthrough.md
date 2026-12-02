# Ajrasakha Layer 1 AI & LangGraph Multi-Agent Test Suite: Engineering Walkthrough & Architecture Report

> **Prepared For:** Ajrasakha Engineering, Product & QA Teams  
> **Target Scope:** AI & Multi-Agent System (`ai/`) & Test Automation Platform (`testing/`)  
> **Status:** **🟡 Needs Review — 815 / 863 Passed (95% Pass Rate) | 55 / 55 New Scenario & Edge-Case Tests Passing (100%)**  
> **Execution Duration:** ~44.87 seconds (latest full run)

---

## 1. Executive Summary & What Changed

Before this upgrade, the **Layer 1 – AI & LangGraph Multi-Agent Test Suite** in `ai/` had unit tests scattered across directories without:
1. **Unified orchestration:** No `testing/runners/ai-runner.js` entrypoint, no `test:layer1:ai` npm script, and no wiring inside `testing/orchestrator.js` (`--layer=ai`, `--layer=1`, `--all`).
2. **Collection-safe CI defaults:** Importing `schemes_agent.py`, `soil_agent.py`, `chemical_checker_agent.py`, or `golden_core.py` failed during pytest collection unless `OPENAI_API_KEY`, `MINIMAX_API_KEY`, `GOLDEN_MONGODB_URI`, and `GOLDEN_MONGODB_INDEX` were set.
3. **End-to-end graph, sub-agent, memory, ACC voice, and adversarial scenarios:** Individual helper functions had unit tests, while full compiled LangGraph routing, multi-tool failure isolation, 2-hour expert queue escalation, and adversarial inputs were under-tested.
4. **Stakeholder-readable verification reports:** No Markdown, JSON, or HTML verification reports matching `backend/reports/` and `frontend/reports/`.

### Key Metrics: Existing vs. Expanded Suite

| Metric | Pre-Existing AI Tests | Upgraded Smart Layer 1 AI Suite | Impact / Improvement |
| :--- | :--- | :--- | :--- |
| **Test Runner & Orchestrator** | Standalone `pytest` only | `testing/runners/ai-runner.js` + `npm run test:layer1:ai` + `testing/orchestrator.js` | Integrated into Monorepo Layer 1 gate |
| **Total Test Suites** | **66** suites | **72 suites** (+6 new scenario/edge files) | Full end-to-end graph & sub-agent coverage |
| **Total Automated Checks** | **808** unit checks | **863 checks** (`55` new behavioral checks) | Covers `29 SC-*` scenarios + `26 EC-*` edge cases |
| **New Scenario & Edge Pass Rate** | — | **55 / 55 Passing (100%)** | All new E2E & outage resilience checks green |
| **Overall Suite Status** | Blocked on missing CI/env deps | **815 / 863 Passing (95%)** • **41** surfaced failures • **7** skipped | Honest defect surfacing across **8** clear themes |
| **Capabilities Covered** | Unstructured test output | **14 AI Capability Modules** + **10 Guardrails** | Parity with Backend & Frontend scorecards |
| **Report Outputs** | None | **Interactive HTML + Plain-English Markdown + JSON** | Readable by non-technical & technical teams |

---

## 2. Testing Architecture & Execution Pipeline

```mermaid
flowchart TD
    subgraph Execution["1. Execution Engine"]
        A[npm run test:layer1:ai] --> B[testing/runners/ai-runner.js]
        O[node testing/orchestrator.js --layer=ai] --> B
        B --> P[Resolve ai/.venv or Python Interpreter]
        P --> C[Discover 4 AI Test Roots & Inject Safe Test Defaults]
    end

    subgraph PytestRuntime["2. Pytest + Telemetry Plugin"]
        C --> D[pytest -p pytest_json_plugin]
        D --> E[Compiled LangGraph Graph & Sub-Agent Tests]
        D --> F[Outage, Security & Translation Guardrail Tests]
        D --> G[ai/reports/pytest-results.json + pytest-report.xml]
    end

    subgraph PlainEnglishReporter["3. Plain-English & Developer Reporter"]
        G --> H[testing/reporters/format-ai-report.py]
        H --> M1[ai-agents-verification-report.html - Interactive Filters]
        H --> M2[ai-agents-verification-report.md - Non-Technical Summary]
        H --> M3[ai-agents-verification-report.json - CI Telemetry]
    end
```

### How Each Piece Works

1. **`testing/runners/ai-runner.js`**
   - Automatically selects `ai/.venv/Scripts/python.exe` (Windows), `ai/.venv/bin/python` (Linux/macOS), `PYTHON_BIN`, or system `python`.
   - Discovers all 4 test directories under `ai/`:
     - `ajrasakha/agents/tests`
     - `ajrasakha/tools/answer_shortener/tests`
     - `ajrasakha/tools/daily_price/tests`
     - `ajrasakha/tools/golden/tests`
   - Supplies safe fallback env defaults only when unset (`MINIMAX_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOLDEN_MONGODB_URI`, `GOLDEN_MONGODB_INDEX`) so import-time client constructors do not crash test collection in offline/CI runs.
   - Runs `pytest` with `-v --tb=short` and the custom plugin `testing/reporters/pytest_json_plugin.py`, then executes `testing/reporters/format-ai-report.py`.

2. **`testing/reporters/pytest_json_plugin.py`**
   - Captures structured per-test telemetry into `ai/reports/pytest-results.json`: `nodeid`, `suite`, `title`, first-line docstring (`doc`), `status`, `durationMs`, short `failureMessage`, `failureDetails`, plus any suite collection errors.

3. **`testing/reporters/format-ai-report.py`**
   - Converts raw pytest telemetry into **three synchronized reports** under `ai/reports/`:
     - **Non-Technical Executive Summary:** Plain-English health overview, pass rate, and **8 Root-Cause Issue Themes** showing impact level and what each failure means without Python stack traces.
     - **Developer Diagnostics (Collapsible):** Sanitizes user home paths (`<USER_HOME>`), truncates 3,000-character system-prompt diffs, and places tracebacks inside collapsible `<details>` blocks in Markdown and HTML.
     - **14-Module Scorecard, 29 Scenarios (`SC-*`), 26 Edge Cases (`EC-*`), and 10 Safety Guardrails:** Mirrors the Backend & Frontend verification matrix.

4. **Monorepo & CI Integration**
   - `package.json`: Added `"test:layer1:ai": "node testing/runners/ai-runner.js"`.
   - `testing/orchestrator.js`: Wired `layer1_ai` into `--all`, `--layer=1`, and `--layer=ai`.
   - `.github/workflows/ai-test-suite.yml`: Updated to Node 22 + Python 3.12 + full AI agent dependencies (`uv pip install --system ...`), runs `node testing/runners/ai-runner.js`, and runs `python testing/reporters/format-ai-report.py` with `if: always()`.
   - `.gitignore`: Ignored generated runtime artifacts (`ai/reports/*.html`, `ai/reports/*.json`, `ai/reports/*.xml`, `ai/reports/ai-agents-verification-report.md`).

---

## 3. New Scenario & Edge-Case Suites (55 Tests — 55/55 Passing)

| New Test File | Scope Covered | Scenarios (`SC-*`) | Edge Cases (`EC-*`) | Key Behaviors & Failure Modes Verified |
| :--- | :--- | :---: | :---: | :--- |
| `test_langgraph_e2e_scenarios.py` | Main LangGraph Orchestrator (`ajrasakha.py`, `state.py`) | **8** (`SC-GRAPH-001..008`) | **4** (`EC-GRAPH-001..004`) | Golden DB exact-match shortcut + sources/disclaimer; non-agriculture & abusive fast-fail gates; clarification routing; follow-up rewrite loop; deterministic weather/mandi unavailable replies; 2-hour expert escalation; corrupted GDB non-JSON recovery; mixed GDB+weather escalation; planner LLM timeout fallback; cross-turn plan/entity reset. |
| `test_specialist_subagents_scenarios.py` | Soil, Schemes, Chemical, Weather, Mandi, GDB Tools | **5** (`SC-SUB-001..005`) | **6** (`EC-SUB-001..006`) | Soil NPK/OC & crop payload formatting; BPL/caste/gender/age scheme demographic forwarding; pesticide registry forwarding; natural-language date parsing (`today`, `yesterday`, ISO dates); Golden DB metadata preservation; graceful MCP outage/timeout handling for soil, schemes, chemical checker, GDB HTTP 500/timeout/bad JSON, UTC-to-IST midnight weather shift, and mandi date fallback. |
| `test_acc_agent_graph_scenarios.py` | Voice Call Transcript Agent (`acc_agent/`) | **4** (`SC-ACC-001..004`) | **3** (`EC-ACC-001..003`) | `farmer_details` short-circuit to `END`; `query_details`/`all` routing to planner; stored location priority; invalid planner JSON fallback to `['gdb']`; per-tool exception isolation; empty transcripts & fenced JSON; LGD renamed cities (`Ropar` -> `Rupnagar`), fuzzy typos & LGD API outage fail-open. |
| `test_memory_and_summary_scenarios.py` | Conversation Summary & Long-Term Store (`summary_agent.py`, `memory.py`) | **2** (`SC-MEM-001..002`) | **3** (`EC-MEM-001..003`) | Multi-turn `BaseMessage`/dict summarization; `BaseStore` `aget` priority with `asearch` (limit 3) fallback; empty threads & null/`[]` LLM fallback (trimmed `<=110` words); Anthropic/OpenAI block-list flattening; `store=None`/sync-only store/malformed entry resilience. |
| `test_safety_relevance_and_api_scenarios.py` | Relevance, Abuse Catalog, Geocoding, API & Streaming | **5** (`SC-SAFE-001..004`, `SC-API-001`) | **5** (`EC-SAFE-001..005`) | Weather-only rejection on crop selection queries; stripping testing disclaimer before source checks (`IMD`/`Annam.ai` false-positive guard); abusive replies in English, Devanagari Hindi, Hinglish; LibreChat `{{...}}` & `LOCAL=true` user resolution; FastAPI `ChatCompletionRequest` & SSE reasoning/content stream chunks; XSS/SQLi/null-byte/10k-char inputs; 12 Indian script detections. |
| `test_planner_and_executor_edge_cases.py` | Executor, Shortcuts, Translation, Answer Shortener | **5** (`SC-EXEC-001..004`, `SC-SHORT-001`) | **5** (`EC-SHORT-001`, `EC-EXEC-001..004`) | Active tool usage counting excluding `NO_RELEVANT_CONTENT` / unavailable weather; language-gated direct answer shortcut; answer assembly & greeting LLM failure escalation; crop disease weather-only queue deferral; `ToolNode` exception wrapping; current-turn scoping of unavailable weather; translation LLM timeout fallback; unsupported `daily_price` bypass of 2-hour queue; sentence segmentation & footer-only/expansion shortener validation errors. |

---

## 4. What the Test Suite Uncovered (41 Pre-Existing Failures Across 8 Themes)

Running the full suite surfaced **41 failing existing tests** across **8 root causes** (none silenced or hidden):

| Root Cause Theme | Failed Checks | Priority | Finding Summary |
| :--- | :---: | :--- | :--- |
| **Translation Catalog Template Out of Sync** | **12** | Low (Test Fixture Drift) | `translation_catalog.py` now requires `abusive_word_disclaimer`, which the fixture builder `_row()` in `test_translation_catalog.py` omits. |
| **Crop & Location Requirement Policy Drift** | **6** | High (Business Logic Check) | Domain/completeness checks now mark `Government Schemes` / `Financial & Institutional Services` as crop-required (`test_pm_kisan_without_farmer_state_asks_location_not_gps` hits `KeyError: 'crop'`, `test_state_only_sets_district_all_without_follow_up` gets `is_complete is False`, and `test_tool_flags_or_union_across_domains` leaves `weather` `False`). |
| **Mandi Price & Knowledge Base Lookup Gaps** | **5** | High (Real Functional Bug) | `test_arrival_and_nearby.py` (2) cannot resolve `'wheat'`/`'mustard'` commodity aliases in Haryana offline; `test_crop_fallback.py` (3) retries RAG/strict lookup with the original crop name twice instead of falling back to `'all'`. |
| **AI Instruction Prompt Wording Drift** | **5** | Low (Test Drift) | `PLANNER_SYSTEM_PROMPT`, synthesizer prompts, and translation prompts were edited, breaking older literal substring checks. |
| **Knowledge Filter Model Updated (Tests Outdated)** | **5** | Low (Test Drift) | `retrieval_sanitizer.py` migrated from `ChatAnthropic` (`0.9`) to MiniMax (`0.7`) with revised scoring prompt wording; `test_retrieval_sanitizer.py` still mocks `ChatAnthropic` and asserts `0.9`. |
| **Offline Unit Tests Triggering Live AI Calls** | **4** | Medium (CI Reliability) | `test_state_turn_scope.py` hits an unmocked downstream `ChatAnthropic` call and fails with HTTP `401 Invalid bearer token` when offline. |
| **Tool Naming & Ordering Updates** | **3** | Low (Test Drift) | Weather tool is now `new_weather` (vs `weather`) and `upload_question_to_reviewer_system` is scheduled ahead of `location_information_tool`. |
| **Audit Log File Stream Verification** | **1** | Medium (Logging Hygiene) | `test_thread_logging.py::test_thread_file_handler_closes_each_log_stream` observed `0` opened log streams instead of `3`. |

---

## 5. How to Run & Inspect Reports

```bash
# 1. Run Layer 1 AI suite and regenerate HTML, Markdown & JSON reports
npm run test:layer1:ai

# 2. Run via Unified Hybrid Test Orchestrator
node testing/orchestrator.js --layer=ai

# 3. Regenerate reports from existing telemetry without re-running pytest
ai\.venv\Scripts\python.exe testing/reporters/format-ai-report.py
```

### Generated Deliverables
* **Plain-English Markdown Report:** `ai/reports/ai-agents-verification-report.md`
* **Interactive HTML Dashboard:** `ai/reports/ai-agents-verification-report.html`
* **Machine-Readable JSON Telemetry:** `ai/reports/ai-agents-verification-report.json`
* **Engineering Walkthrough:** `ai/reports/ai-test-suite-walkthrough.md`
