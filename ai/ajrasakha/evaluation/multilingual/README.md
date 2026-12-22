# AjraSakha Project 4 - Multilingual Evaluation Suite (Phases 2 & 3A–3E)

## Phase 4 Tasks 4C/4D

The language-specific expected-results dataset is
`data/expected_results_180.json` (180 records: 30 scenarios × 6 languages).
Use `validate_expected_results.py` to regenerate and validate it. Reports are
written to `reports/phase4_task4c_4d_report.json` and
`reports/phase4_task4c_4d_report.md`. The 150 Indic records remain
`pending_native_review`; no machine draft is treated as native-speaker verified.

This directory contains the datasets, schemas, Phase 3A LangGraph execution runner, Phase 3B deterministic validators, Phase 3C optional DeepEval semantic judge, Phase 3D offline tests, and Phase 3E unified pipeline & CLI for **Project 4 – Cross-lingual and Multilingual Testing Suite**.

## Directory Structure

```text
ai/ajrasakha/evaluation/multilingual/
├── __init__.py
├── __main__.py                     # CLI entrypoint: python -m ajrasakha.evaluation.multilingual
├── README.md
├── PHASE2_COMPLETION_REPORT.md
├── schemas.py                      # Scenario & 180-case localized dataset validation
├── runner.py                       # Phase 3A async LangGraph runner & JSONL capture
├── validators.py                   # Phase 3B deterministic validators (Criteria 1–4)
├── deepeval_judge.py               # Phase 3C optional DeepEval semantic judge
├── pipeline.py                     # Phase 3E end-to-end orchestrator, CLI & summary builder
├── input_loader.py                 # Phase 5A scenario/translation/expectation loader
├── execution_adapter.py            # Phase 5B Replay & Live LangGraph adapters
├── response_capture.py             # Phase 5C response capture & centralized error handling
├── result_storage.py               # Phase 5D persistent UTF-8 JSON storage (results/)
├── multilingual_runner.py          # Phase 5E main multilingual test runner
├── cli.py                          # Phase 5F user-friendly CLI (python -m ...cli)
├── data/
│   ├── scenarios_30.json           # 30 canonical English source scenarios (6 per domain)
│   ├── terminology_glossary.json   # 28 domain terms (canonical English + translation slots)
│   └── translations_180.json       # 180 localized cases (30 scenarios × 6 languages)
└── tests/
    ├── test_multilingual_scenarios.py  # 50 Phase 2 schema/dataset tests
    ├── test_runner.py                  # Offline Phase 3A runner tests (MockTransport)
    ├── test_validators.py              # Offline Phase 3B deterministic validator tests
    ├── test_deepeval_judge.py          # Offline Phase 3C DeepEval judge tests (mocked LLM)
    └── test_pipeline.py                # Offline Phase 3E pipeline & CLI integration tests
```

## Distribution

30 scenarios × 6 target languages (`English`, `Hindi`, `Kannada`, `Tamil`, `Punjabi`, `Telugu`) = 180 localized cases:

- Weather: 6 scenarios (36 cases)
- Pest: 6 scenarios (36 cases)
- Government Schemes: 6 scenarios (36 cases)
- Soil: 6 scenarios (36 cases)
- Market: 6 scenarios (36 cases)

`data/translations_180.json` currently populates all 30 `English` cases (`translation_status: "source_english"`) from `scenarios_30.json` and holds 150 native-script Indic query drafts (`translation_status: "needs_review"`, `translation_review_state: "needs_native_review"`, `translation_method: "machine_draft"`) awaiting native-speaker review.

## Relationship to the existing evaluation system

The existing evaluation runner is in `ai/ajrasakha/evaluation/run.py` and `ai/ajrasakha/evaluation/executors.py`. Phase 3A reuses `parse_sse_line` from `ajrasakha.evaluation.executors` and connects directly to the LangGraph API (`POST /threads`, `POST /threads/{thread_id}/runs/stream`, `GET /threads/{thread_id}/state`), while Phase 3B reuses `detect_script`, `detect_script_language`, `answer_footers`, and `translation_catalog` rather than duplicating production logic.

The primary routing for the single-domain scenarios, verified from `agents/domains.py`, `agents/planner.py`, and `agents/plan_executor.py`, is:

| Dataset domain | Canonical planner domain(s) | Planner flag | Primary component |
|---|---|---|---|
| Weather | `Weather` | `weather` | `new_weather` tool (registered as `weather`) |
| Pest | `Plant Protection` | `knowledge_base` | `gdb` |
| Government Schemes | `Government Schemes`, `Financial & Institutional Services`, or `Crop Insurance` | `schemes` | `schemes` |
| Soil | `Soil Health Card` / `Soil Testing` → `soil`; `Nutrient Management` / `Fertilizer Use and Availability` → `knowledge_base` | `soil` or `knowledge_base` | `soil` specialist or `gdb`, according to the selected planner domain |
| Market | `Market Prices` | `mandi` | `daily_price` |

Note on `planner.py` vs. dataset expectations: in `ai/ajrasakha/agents/planner.py` (`resolve_domain_flags`), `schemes` and `soil` can be routed into `knowledge_base` at runtime depending on planner flag overrides, whereas `scenarios_30.json` marks Government Schemes and 3 Soil Testing scenarios as `expected_gdb: false`. `validate_gdb_retrieval()` honors `expected_gdb` from the scenario definition and records `tools_used` in `relevant_evidence`.

## Dependencies & Environment

No extra dependencies beyond `ai/pyproject.toml` are required for Phase 3A/3B (uses `httpx`, `pydantic`, `pytest`, `pytest-asyncio`, and Python stdlib inside `ai/.venv`).

Environment variables used by `runner.py`:

- `LANGGRAPH_BASE_URL`: Base URL for the LangGraph server (falls back to scheme+host of `LIVE_API_URL`, then `http://localhost:2026`).
- `ASSISTANT_ID`: Assistant identifier passed to LangGraph runs (default: `ajrasakha_agent`).
- `LANGGRAPH_API_KEY`: Optional API key sent as `x-api-key` when non-empty.
- `AJRASAKHA_BLOCK_LIVE_EVAL`: Set to `1` / `true` / `yes` to unconditionally block all live HTTP calls.

## Phase 3A: Execution Runner (`runner.py`)

### Safety Guard & Default Replay Mode

> **CRITICAL PRODUCTION SIDE-EFFECT WARNING:**
> Executing live queries through AjraSakha's `execute_plan_node` (`ai/ajrasakha/agents/plan_executor.py`) calls `upload_question_to_reviewer_system` (`CREATE_QUESTION_URL`) for every completed agricultural query. Therefore:
> - `RunnerConfig(mode="replay")` is **always the default** and performs zero network requests.
> - Live execution requires **both** `mode="live"` and `confirm_live=True` (otherwise `LiveExecutionBlockedError` is raised).
> - Always target an isolated staging/mock reviewer endpoint before running large live batches.

### WhatsApp-Compatible Thread IDs & State Extraction

- Generates synthetic, deterministic, collision-free `thread_id` values matching `ai/ajrasakha/agents/config.py`: `^\d{12}-\d{4}-\d{2}-\d{2}$` (e.g., `999XXXXXXXXX-YYYY-MM-DD`, never using real phone numbers).
- Creates an isolated thread per test case with `configurable.question_source = "WHATSAPP"`, `configurable.thread_id = thread_id`, and optional `state.location`.
- Extracts untruncated `final_answer_text`, `messages` summary, `plan` fields (`vocal_language`, `script_language`, `rephrased_query`, `domains`, `entities`, `translate_path`), `tools_used`, `gdb_tool_messages`, `golden_retrieval_audit` (`chosen_question_id`, `is_exact`, `is_similar`, `exact_match`, `similar_pair1`), `latency_seconds`, `http_status`, and `error`.
- Appends one UTF-8 JSON object per case to `reports/{run_id}/raw_responses.jsonl` with resume, failed-case retry (`retry_failed`), malformed-line tolerance, and deduplication (preferring existing `status == "success"` records).
- Applies bounded concurrency (`asyncio.Semaphore`) and exponential backoff on transient HTTP errors/timeouts/429/5xx (`_RETRYABLE_STATUS_CODES`) without retrying 4xx client errors.

Example usage in Python:

```python
from ajrasakha.evaluation.multilingual.runner import RunnerConfig, run_cases
from ajrasakha.evaluation.multilingual.schemas import load_localized_cases

cases = load_localized_cases()

# Safe offline replay from reports/<run_id>/raw_responses.jsonl
records = run_cases(cases, RunnerConfig(mode="replay", run_id="my_run"))

# Explicit opt-in live execution against staging LangGraph server
# records = run_cases(cases, RunnerConfig(mode="live", confirm_live=True, run_id="staging_run"))
```

## Phase 3B: Deterministic Validators (`validators.py`)

`evaluate_case_deterministic()` runs four structured validators returning `{criterion, status, passed, expected, actual, reason, relevant_evidence}`:

1. `validate_gdb_retrieval`: Checks GDB invocation, `golden_retrieval_audit` (`chosen_question_id` / `exact_match` / `is_exact` / `is_similar`), optional `expected_gdb_question_id`, and cross-lingual GDB ID parity against an English `baseline_record` (`na` when `expected_gdb=false`).
2. `validate_response_language`: Strips the `FOOTER_SEPARATOR` + Sources + testing disclaimer footer first, then evaluates target script dominance and `detect_script_language` / `detect_script` matching while whitelisting glossary terms, technical tokens, and URLs.
3. `validate_two_hour_disclaimer`: Checks localized testing disclaimers from `translation_catalog` (`get_two_hour_disclaimer`, plus IST `late_night` 22:00–23:59 and `early_morning` 00:00–05:59 variants when `now_ist` or `execution_timestamp` falls in those windows) as well as fallback expert-queue notices. Returns `failed` (not crashed) if footer/disclaimer is missing.
4. `validate_language_switching`: Analyzes sentence-level and overall unexpected script/language mixing inside the answer body, tolerating permitted glossary/technical acronyms/URLs and flagging multi-token or repeated unexpected foreign-script runs.

## Adding or modifying scenarios

1. Preserve stable IDs in `data/scenarios_30.json` and `data/translations_180.json`.
2. Keep one primary domain per question.
3. Add English canonical terminology to `data/terminology_glossary.json`.
4. Do not add precise fertilizer dosages, pesticide rates, scheme benefit amounts, deadlines, or market prices without maintainer validation.
5. Do not mark `query_text` translations as `validated` without human verification.

## Phase 3C: Optional DeepEval Semantic Judge (`deepeval_judge.py`)

`deepeval_judge.py` adds optional LLM-as-judge evaluation kept strictly separate from Phase 3B deterministic checks:

1. **Faithfulness** (`FaithfulnessMetric`): Groundedness against `retrieval_context` (returns `skipped` when no retrieval/reference context exists).
2. **Answer Relevancy** (`AnswerRelevancyMetric`): Relevance of the stripped answer body to the farmer's query.
3. **Agricultural Terminology** (`GEval:AgriculturalTerminology`): Evaluates crop/pest/pesticide/scheme/soil terminology against `data/terminology_glossary.json` (returns `needs_review` if target-language glossary entries are unverified/`null`).
4. **Cross-lingual Naturalness** (`GEval:CrossLingualNaturalness`): Evaluates fluency and farmer understandability in the expected language/script.

### Installation & Credentials (Optional Extra)

`deepeval` is defined as an optional dependency extra (`eval`) in `ai/pyproject.toml` and `ai/uv.lock` so production deployments do not require it:

```powershell
Set-Location ai
uv sync --extra eval
# or: pip install -e ".[eval]"
```

By default, the OpenAI judge reads `OPENAI_API_KEY`. Gemini is also supported through DeepEval's `GeminiModel` and the optional `google-genai` dependency:

- Set `GOOGLE_API_KEY` for Gemini, or override the variable with `--api-key-env GEMINI_API_KEY`.
- Select the provider with `--deepeval-provider gemini`; optionally set `--deepeval-model` to a Gemini model identifier.
- `--deepeval-provider openai` remains the default and reads `OPENAI_API_KEY`.

If the selected provider's credentials are missing, `evaluate_case_semantic()` returns structured `skipped` results (`passed: None`) without raising. Gemini initialization errors are returned as structured metric errors.

```python
from ajrasakha.evaluation.multilingual.deepeval_judge import (
    DeepEvalConfig,
    evaluate_case_full,
    evaluate_case_semantic,
)

# Semantic evaluation only
semantic_result = evaluate_case_semantic(case, record, config=DeepEvalConfig())

# Combined Phase 3B (deterministic) + Phase 3C (semantic) with separate result sections
full_result = evaluate_case_full(case, record)
```

## Phase 3E: Unified Pipeline & CLI (`pipeline.py`, `__main__.py`)

The unified pipeline connects dataset loading (`schemas.py`), execution/replay (`runner.py`), deterministic validation (`validators.py`), and optional DeepEval semantic evaluation (`deepeval_judge.py`):

1. Load cases from `data/translations_180.json` (optionally filtered by `--language`, `--domain`, `--scenario-id`, `--max-cases`).
2. Replay saved responses from `reports/{run_id}/raw_responses.jsonl` (`--mode replay`, default) or execute against LangGraph (`--mode live --confirm-live`).
3. Run Phase 3B deterministic validators (using English `baseline_record` per `scenario_id` for cross-lingual GDB parity).
4. Optionally run Phase 3C DeepEval metrics when `--semantic` is passed.
5. Persist one structured record per case incrementally to `reports/{run_id}/evaluated_results.jsonl` and aggregate domain × language counts to `reports/{run_id}/summary.json`.

### CLI Usage Examples (run from `ai/`)

```powershell
Set-Location ai

# 1. Run all offline tests
.\.venv\Scripts\python.exe -m ajrasakha.evaluation.multilingual --offline-tests

# 2. Evaluate saved responses deterministically (default replay mode, zero network calls)
.\.venv\Scripts\python.exe -m ajrasakha.evaluation.multilingual --run-id my_saved_run --json

# 3. Evaluate saved responses + DeepEval metrics with OpenAI (requires eval extra & OPENAI_API_KEY)
.\.venv\Scripts\python.exe -m ajrasakha.evaluation.multilingual --run-id my_saved_run --semantic

# 4. Evaluate saved responses + DeepEval metrics with Gemini (requires eval extra & GOOGLE_API_KEY)
.\.venv\Scripts\python.exe -m ajrasakha.evaluation.multilingual --run-id my_saved_run --semantic --deepeval-provider gemini

# Gemini provider connectivity check (synthetic case; no project responses)
.\.venv\Scripts\python.exe -m ajrasakha.evaluation.multilingual --semantic-smoke-test --confirm-smoke-test --deepeval-provider gemini

# 5. Run live against staging LangGraph ONLY when explicitly opted in (reviewer writes disabled by default)
.\.venv\Scripts\python.exe -m ajrasakha.evaluation.multilingual --mode live --confirm-live --run-id staging_smoke --max-cases 5

# 6. Run opt-in single-case DeepEval provider smoke test
.\.venv\Scripts\python.exe -m ajrasakha.evaluation.multilingual --semantic-smoke-test --confirm-smoke-test

# 7. Run opt-in Phase 3D controlled integration check
.\.venv\Scripts\python.exe -m ajrasakha.evaluation.multilingual --controlled-integration --confirm-live
```

### Standalone terminal answer-and-evaluation demo

When the LangGraph workflow is unavailable, `ai/terminal_pipeline_demo.py` can
demonstrate answer generation followed by semantic evaluation. It calls the
configured Claude model directly and then optionally evaluates its answer with
the Gemini DeepEval judge. This bypasses LangGraph, retrieval, and specialist
services, so it is not an end-to-end run of the farmer-assistant workflow.

From `ai/`, install the optional evaluation dependencies and run interactively:

```powershell
uv sync --extra eval
uv run python .\terminal_pipeline_demo.py
```

Set `ANTHROPIC_API_KEY` for answer generation and `GOOGLE_API_KEY` for Gemini
evaluation in the environment or `ai/.env`. The interactive prompt accepts an
optional reference context; without one, the faithfulness metric is skipped.

To supply the question from a JSON file instead, use this shape:

```json
{
  "question": "How should I monitor maize for fall armyworm?",
  "reference_context": "Inspect maize whorls weekly for larval feeding damage.",
  "language": "English",
  "script_language": "English",
  "domain": "Pest",
  "crop": "Maize"
}
```

Then run:

```powershell
uv run python .\terminal_pipeline_demo.py --input-file .\question.json
```

### Output Formats & Status Meanings

Each run writes its outputs under `reports/{run_id}/` (including `run_id`, `dataset_version`, `execution_mode`, `evaluation_scope`, and `generated_at`):

- `raw_responses.jsonl`: Raw captured LangGraph state per case (Phase 3A).
- `evaluated_results.jsonl`: Unified Phase 3E records with independent `execution_status`, `deterministic_overall_status`, `semantic_overall_status`, `overall_status`, `evaluation_outcome`, and separated `deterministic`/`semantic` blocks.
- `summary.json`: Aggregated counts, separate pass rates (`deterministic`, `semantic`, `complete_evaluation`, `overall_eligible`), and `language_quality_matrix`.
- `language_quality_matrix.json` & `language_quality_matrix.csv`: 6 languages × 5 domains cells (`planned_cases`, `available_cases`, `executed_cases`, `passed`, `failed`, `needs_review`, `skipped`, `errors`, `blocked`, `eligible_cases`, `pass_rate`, `evaluation_coverage`).
- `criterion_report.json`: 9-criterion breakdown (`gdb_retrieval_accuracy`, `cross_lingual_gdb_parity`, `response_language`, `two_hour_disclaimer`, `mid_answer_language_switching`, `agricultural_terminology`, `faithfulness`, `answer_relevancy`, `cross_lingual_naturalness`).
- `error_report.json`: Secret-scrubbed error, retry, and failure diagnostics.
- `coverage_report.json`: Dataset translation coverage and pending GDB ground-truth report.
- `final_report.md`: Human-readable Markdown summary.

CLI exit codes: `0` when all evaluated cases pass/skip/needs_review without failures/errors; `1` when any case has `overall_status` in `{"failed", "error"}`; `2` when live execution or smoke test is blocked.

Status meanings:
- `passed`: All applicable checks succeeded with no failures, errors, or unverified dependencies.
- `failed`: At least one deterministic criterion or semantic metric failed.
- `needs_review`: Missing evidence (`missing_evidence`) or unverified glossary/GDB references prevent an automated pass.
- `skipped`: Case untranslated (`query_text: null`), missing execution record, or semantic evaluation disabled/unconfigured.
- `error`: Execution or per-case evaluation raised an error (isolated so other cases still complete and save).
- `na`: Criterion not applicable (e.g. `gdb_retrieval` on Weather/Market/Schemes/Soil-tool cases).

### Phase 5 CLI (`python -m ajrasakha.evaluation.multilingual.cli`)

Run from `ai/` (Windows PowerShell):

```powershell
Set-Location ai

# 1. Validate datasets (scenarios, translations, expectations) without running queries
.\.venv\Scripts\python.exe -m ajrasakha.evaluation.multilingual.cli validate

# 2. List available test cases and translation coverage
.\.venv\Scripts\python.exe -m ajrasakha.evaluation.multilingual.cli list --language Hindi --domain Pest

# 3. Run offline replay mode (all cases or filtered subset)
.\.venv\Scripts\python.exe -m ajrasakha.evaluation.multilingual.cli run --mode replay --max-cases 5

# 4. Run live mode (requires explicit --confirm-live and running LangGraph server)
.\.venv\Scripts\python.exe -m ajrasakha.evaluation.multilingual.cli run --mode live --confirm-live --max-cases 5

# 5. List previous runs and inspect a stored run under results/<run_id>/
.\.venv\Scripts\python.exe -m ajrasakha.evaluation.multilingual.cli runs
.\.venv\Scripts\python.exe -m ajrasakha.evaluation.multilingual.cli inspect --run-id run_001 --show-failed --show-matrix
```

Phase 5 results are stored under `results/{run_id}/` (`test_results.json`, `execution_errors.json`, `evaluation_results.json`, `language_quality_matrix.json`, `run_summary.json`), preserving previous runs by default.

### Phase 6 evaluation export

`evaluation_results.json` contains the consolidated Phase 6 records (nested under
`response_evaluation` in runner-generated records); it is distinct from the
legacy Phase 5 `test_results.json`. Export a stored run without changing either
source file:

```powershell
Set-Location ai
.\.venv\Scripts\python.exe -m ajrasakha.evaluation.multilingual.cli export-evaluation `
  --run-id run_001 --results-dir .\ajrasakha\evaluation\multilingual\results `
  --output-dir .\ajrasakha\evaluation\multilingual\exports --json
```

`--input` also accepts a JSON array or an object with an `evaluations` array.
`--mode` is the evaluation label (`deterministic_only`, `semantic_replay`, or
`semantic_live`), not the runner execution mode. Exit codes are `0` for complete
success, `2` for partial success when at least one record was rejected, and `1`
for a failed export.

## Verification Commands (Offline vs. External APIs)

Run the complete **offline** multilingual test suite (zero external LangGraph, database, WhatsApp, or LLM API calls; uses synthetic data, `httpx.MockTransport`, and mocked DeepEval boundaries):

```powershell
Set-Location ai
.\.venv\Scripts\python.exe -m pytest ajrasakha/evaluation/multilingual/tests/ -v
```

### Tests & Workflows Requiring External Services / APIs

- **All tests in `ajrasakha/evaluation/multilingual/tests/`** (`test_multilingual_scenarios.py`, `test_runner.py`, `test_validators.py`, `test_deepeval_judge.py`, `test_pipeline.py`) are **100% offline**.
- **Live LangGraph execution** (`--mode live --confirm-live` / `RunnerConfig(mode="live", confirm_live=True)`) requires a running LangGraph API server, MCP tools, PostgreSQL, and staging reviewer endpoint.
- **Live DeepEval LLM judging** (`--semantic` / `evaluate_case_semantic` without mocked `components`) requires `uv sync --extra eval` and a valid `OPENAI_API_KEY` (or configured judge LLM provider).

## Limitations & Next Steps

- **Indic drafts pending native review**: The 150 Indic slots in `data/translations_180.json` contain native-script `machine_draft` queries marked `translation_status: "needs_review"` (`translation_review_state: "needs_native_review"`), awaiting human native-speaker review before being treated as validated.
- **Unverified glossary translations**: All 28 entries in `data/terminology_glossary.json` contain native-script `machine_draft` translations with `validation_status` still set to `pending_expert_validation` / `pending_official_validation`, so `GEval:AgriculturalTerminology` reports `needs_review` for non-English cases until validated.
- **Pending GDB ground truth**: `expected_gdb_question_id` remains `"pending"` for Pest and nutrient-management Soil scenarios pending maintainer confirmation against the live/staging GDB.
- **Live environment required for end-to-end run**: Full live LangGraph + MCP server + PostgreSQL + reviewer-API staging setup and Language Quality Matrix aggregation over live outputs remain for full live evaluation runs.
