# Writing Assistant API

Polishes an expert's draft answer (grammar, spelling, clarity only - never
technical content) and checks it against one fixed, built-in checklist of
expected steps, before the draft enters the existing peer-review workflow.
Called by the backend while the expert is still editing; nothing here ever
changes the stored draft - the author decides whether to accept a
suggestion.

Two checks run on every request, always as two separate objects in the
response - never merged into one verdict:

- **Structural validation** - scores the draft's coverage of one fixed,
  domain-neutral checklist of 10 expected steps (`structural_validator.
  FIXED_STEPS`: Introduction, major-or-minor, confirm identification,
  severity, a decision threshold, escalating response options, safety,
  conclusion), using LLM reasoning to judge whether each step's actual
  content is real and valid - not just whether a matching heading exists.
  A heading with blank or gibberish content, or content that actually
  belongs to a different step (e.g. a "Conclusion" heading whose text is
  really introductory background), is scored `missing` for that step.
  There is no per-question domain/topic matching against any reference
  database - the same checklist applies to every question, regardless of
  subject. Runs first.
- **Language polishing** - an LLM rewrite, verified by a technical-content
  guardrail (numbers/units, chemical names, crop names, certainty, negation,
  timing, conditions, treatment identity) before it's ever shown. A rewrite
  is only returned if the guardrail passes - and, per a team requirement,
  only attempted at all once structural validation finds every step
  `covered` (`structuralValidation.status: "complete"`). A draft missing or
  partially covering a step gets `languagePolishing.status: "skipped"`
  instead - the step report is the whole answer in that case, so the
  (slower) rewrite+guardrail call is skipped rather than computed and
  discarded.

Port `8004`.

## Features

- **Fail-closed, never a silent pass**: a check that couldn't run reports
  `not_run`/`unavailable`/`not_assessed`, never treated as "nothing wrong".
- **Rejected vs unavailable, kept distinct**: `rejected` means a check
  actually found a difference; `unavailable` means a check couldn't be
  completed (a dependency outage, an uncertain rewrite) - the two look very
  different to an author and are never conflated.
- **Section-aware technical-content guardrail**: aligns the original and
  the rewrite section-by-section, then sentence-by-sentence within each
  section; falls back to a whole-section, then a whole-document comparison
  rather than refusing to check a rewrite outright.
- **Standalone chemical-name check**: matches against the same banned/
  restricted-chemical staging database `apis/chemical_detector` uses, but
  in-process (no HTTP call to that sibling service, no shared failure mode).
- **Structural coverage scoring**: each of the 10 fixed steps is scored
  `covered`/`partial`/`missing` against the draft, with the checklist's own
  example/suggestion text surfaced only for a step that isn't fully covered
  - never shown on a step that's already covered, never invented.
- **Section-order checking**: flags a step whose content appears before an
  earlier step's, when both positions can be confidently located.
- **Deterministic on repeated identical requests**: the same `(question,
  draft)` always returns the same result within one running instance - a
  changed draft is a cache miss by construction, so this never serves stale
  data. Only cached once every step's winning verdict is *corroborated*
  (backed by at least 2 of up to 3 agreeing votes) - a result resting on a
  single surviving vote (the other 1-2 calls failed outright) is still
  returned, but recomputed on the next identical request instead of
  sticking a transient-failure answer in place for the life of the process.
- **One stalled coverage check doesn't fail the whole request**: a step
  whose check fails even after a retry is reported as `not_assessed` for
  that step alone - every other step is still scored normally.
- **Hindi (Devanagari script) support**: a verified, bounded set of
  negation/crop terms and the transliterated "din" (day/days) unit are
  recognized - not full Hindi vocabulary coverage, see Limitations.

## Endpoints

### `POST /polish-draft`

Request:
```json
{
  "question": "How to control Sheath Blight in paddy?",
  "draft": "Sheath blight are a disease of paddy. Farmer should spray fungicide when needed."
}
```

Response:
```json
{
  "requestId": "e92083db-...",
  "languagePolishing": {
    "status": "skipped",
    "suggestedText": null,
    "reason": "Structural validation found missing or partial step(s): Introduction, so a polish suggestion was not generated.",
    "guardrail": null
  },
  "structuralValidation": {
    "status": "incomplete",
    "steps": [
      {
        "slNo": 1,
        "step": "Introduction",
        "coverage": "missing",
        "example": "States the specific problem or question being addressed and gives a brief overview of the approach the rest of the answer will take.",
        "suggestion1": "Name the specific issue or topic directly instead of opening with generic background.",
        "suggestion2": null
      }
    ],
    "orderWarnings": []
  },
  "warnings": [],
  "errors": []
}
```

#### `languagePolishing.status`

| Value | Meaning |
|---|---|
| `suggested` | A rewrite passed every guardrail check - safe to show the author. |
| `rejected` | A check **found** a difference that could change the meaning. `reason` and `guardrail.details` say what. |
| `unavailable` | A check **could not be completed** (LLM outage, a dependency down, an uncertain rewrite) - nothing was found wrong, it just couldn't be verified. |
| `skipped` | **Not attempted** - `structuralValidation.status` was not `complete` (a step was `missing`/`partial`/`not_assessed`), so no rewrite was requested. `reason` names the gap steps. Distinct from `unavailable`: this check never ran at all, rather than running and failing. |

`languagePolishing.changes` lists the specific before/after pairs where
`suggestedText` actually differs from the original draft - the same
alignment the guardrail checks against (sentence-level within a section,
falling back to a whole section or whole document on a count mismatch),
so a caller doesn't have to diff the whole document itself to see what
changed. Populated only when `status` is `suggested` - `null` otherwise
(same as `suggestedText` itself never appearing for a rejected/
unavailable/skipped result). An empty list (`[]`) is a real, meaningful
value here: the rewrite was generated and shown, but needed no actual
fix (byte-identical to the original). Example:
```json
"changes": [
  { "before": "Sheath blight are a disease of paddy.", "after": "Sheath blight is a disease of paddy." }
]
```

`guardrail.checkedTokens.*` is one of `unchanged` / `changed` / `n/a`
(nothing of that kind was present to compare) / `not_run` (that layer
couldn't execute). `guardrail.confirmedChange` is `true` only when a check
actually found a difference - that's what separates `rejected` from
`unavailable` above.

#### `structuralValidation.status`

| Value | Meaning |
|---|---|
| `complete` | Every one of the 10 fixed steps is `covered`. |
| `partial` | No step is `missing`, but at least one is `partial` or `not_assessed` (see below). |
| `incomplete` | At least one of the 10 fixed steps is `missing`. |

Each step's `coverage` is `covered` / `partial` / `missing` / `not_assessed`.
`not_assessed` means every majority-vote call for that one step failed (a
model timeout) - distinct from `missing` on purpose: it is
never reported as "confirmed absent", only as "could not be checked". A
single step's `not_assessed` no longer aborts the whole response; every
other step is scored normally. `suggestion1`/`suggestion2` are populated
on any non-`covered` step, `not_assessed` included.
`orderWarnings` lists a step whose position in the draft comes before an
earlier step's, only when both positions were confidently located.

### `GET /health`

Always `200` - this service has no external data dependency to load at
startup; the MiniMax and chemical-DB dependencies it calls per-request
already fail closed on their own, per request.

```json
{ "status": "ok" }
```

## Known behavior and limitations

- **Latency**: one `/polish-draft` call makes only ~4-5 LLM calls in the
  common case - one call now scores the *whole* 10-step checklist at
  once (majority-voted up to 3x at the call level, so ~2-3 calls total,
  not 30), the rewrite is one whole-document call (not one per section),
  and the meaning-preservation second opinion checks every changed
  section in one batched call (not one per section). Falls back to the
  slower per-section polish path only if the whole-document rewrite call
  fails outright or returns a mismatched section count. The timeout
  budgets and concurrency cap below are carried over from Gemini's own
  tuning as a starting point, not evidence about MiniMax's own latency -
  re-tune once real-traffic numbers exist.
- **Every model call is streamed**: the proxy's non-streaming path
  live-returned a body cut off inside `reasoning_content` on 7 of 8
  checklist calls (its own `Content-Length` matching the cut, so the
  proxy builds the body that way); the same request streamed came back
  complete 8 of 8. `llm_client._post` streams and reassembles the reply.
- **Strict JSON comes from a forced tool call**: the two JSON call sites
  (checklist scoring, meaning check) force one tool whose parameters are
  the schema - step names and coverage values pinned to exact enums.
  `response_format` with a JSON schema doesn't work on this proxy (ignored
  without `strict`, HTTP 500 with it). Live, the forced tool held its
  schema even when the prompt told the model to break it; the model
  skipped the tool about 1 call in 12, answering in plain content
  instead, which the prompts still shape as the same JSON and each call
  site still validates.
- **Thinking depth is set per call type**: M3.1-Flash always thinks and
  defaults to `reasoning_effort: "max"`, its slowest level. The rewrite
  sends `high` (live: 4.9s mean vs 28.5s at the default, typo fixed 6/6)
  and the checklist and meaning check send `medium` (6.5s vs 12.4s, same
  verdicts; meaning check 24/24 on real-vs-harmless changes) - the
  equivalent of Gemini's per-call `thinkingConfig.thinkingLevel`.
- **A hedge/retry shares one deadline with the primary attempt, not a
  fresh budget of its own**: a hedge fired at `_HEDGE_DELAY_SECONDS` gets
  only what's left of the call's own configured timeout. Previously a
  second attempt got a full fresh timeout, so one logical call could
  stretch to roughly double its configured budget (and, stacked with the
  structural vote's sequential 3rd call, a single request could approach
  two minutes on a slow host). A 4xx response (bad key, a malformed
  request) is never retried or hedged - an immediate second attempt
  would fail identically. A stream that ends without `[DONE]` or sends a
  malformed chunk is retried like any other stall.
- **The structural-coverage timeout scales with the draft's own length**:
  `classify_all_steps_coverage` scores the whole 10-step checklist
  against the whole draft in one call, so a longer draft means more for
  the model to both read and reason about. A fixed budget sized for a
  typical draft is a guaranteed timeout for a long one, not a transient
  one - every one of the (up to 3) majority-vote calls sends the same
  oversized input and hits the identical wall, so a long, otherwise-
  complete draft would come back `not_assessed` on every step regardless
  of how many votes ran (live-confirmed against Gemini: a 7-section
  draft returned `not_assessed` on all 10 steps after 62.6s under the
  old fixed budget). The timeout stays at `MINIMAX_COVERAGE_TIMEOUT_
  SECONDS` for a draft under 1,500 characters (today's typical case),
  scales linearly up to `MINIMAX_COVERAGE_MAX_TIMEOUT_SECONDS` for a
  draft of 4,000+ characters, and the hedge delay scales with it (same
  60% ratio the flat default already used) so a call already expected
  to run long doesn't also fire an early duplicate hedge. The scaling
  *logic* is provider-agnostic and carried over unchanged; the two
  threshold/budget numbers it scales between are Gemini-era values,
  unverified against MiniMax.
- **Determinism is per-process, not global**: the result cache lives in
  memory on the running instance. It resets on a redeploy/restart, and (if
  ever scaled beyond one instance) is not shared across instances.
- **The underlying model isn't perfectly consistent on *different* inputs**:
  caching fixes "the exact same request twice gives different answers" by
  construction. It does not and cannot make the model agree with itself on
  two *different*-but-similar drafts - that's an inherent property of the
  model, not a bug.
- **Hindi/Hinglish support is bounded**: Devanagari digits, the
  transliterated unit "din", and a small set of verified negation/crop
  terms are recognized. Most Hindi vocabulary (chemical/treatment terms,
  timing words) is not - a Hindi draft can still be polished, but the
  guardrail's fact-preservation checks will mostly read `n/a` for it.
- **Structural coverage is entirely LLM judgment** - majority-voted
  (up to 3x, at the whole-checklist call level) for stability, but not
  backed by any deterministic keyword/vocabulary check. An earlier version downgraded a step to
  `missing` when the draft shared no vocabulary with that step's own
  example text; removed once the checklist became domain-neutral, since
  a real draft's topic-specific content naturally shares no vocabulary
  with an abstract, generic step description - live-confirmed that
  heuristic was wrongly downgrading genuinely-covered steps to `missing`
  once the checklist stopped being per-topic curated text.
- **Never claims semantic equivalence** - every guardrail result carries a
  disclaimer: these checks reduce the risk of an unintended technical
  change, they do not prove the rewrite means exactly the same thing.
- **Negation gets no typo-fix exemption, on purpose**: every other marker
  category (crop names, timing, conditions, certainty) excuses a presence
  flip caused by a single-word spelling fix landing on/off a marker word
  (e.g. "wheet" -> "wheat"). Negation doesn't, because a one-letter edit
  can reverse an instruction outright ("never" -> "ever", "avoid" ->
  "void") in a way spelling-similarity alone can't distinguish from a
  harmless fix - live-confirmed both read as a typo fix to the same
  check. The accepted cost: a genuine typo that happens to create a
  negation word (e.g. "Avid" -> "Avoid") is also rejected, where it would
  previously have passed.
- **Step names are enum-pinned only on the tool path**: when the model
  skips the forced tool and answers in plain content, nothing at the API
  level pins step names - an entry naming anything other than one of the
  requested steps is dropped (logged, not guessed at), the same safe
  degradation as a step the response omits outright.
- **No per-topic reference content**: the 10-step checklist is fixed and
  domain-neutral by explicit team decision - it does not check for a
  specific pest/disease/scheme's own technical details, only whether the
  draft has real, substantive content addressing each generic step.
- **`/polish-draft` auth is opt-in, off by default**: `WRITING_ASSISTANT_
  API_KEY` unset means no `X-API-Key` check at all - the same scheme
  `ai/ajrasakha/tools/answer_shortener` already uses, so a local run or
  an existing caller needs no change until the key is actually set.
  `/health` never requires it, even when the key is configured, since a
  deploy/monitoring probe shouldn't need a secret just to check liveness.

## Setup

Copy `.env.example` to `.env` and fill in:

| Var | Default | Description |
|---|---|---|
| `MINIMAX_API_KEY` | — | Required. Key for the public MiniMax API. |
| `MINIMAX_MODEL` | `MiniMax-M3.1-Flash` | The model this endpoint calls. |
| `MINIMAX_BASE_URL` / `MINIMAX_CHAT_PATH` | `https://api.minimax.io` / `/v1/text/chatcompletion_v2` | MiniMax's own official docs for this model - unverified against a real key; `apis/answer-check`'s older MiniMax-M3 setup uses `/v1/chat/completions` instead, which may also work. Confirm once a key exists. |
| `MINIMAX_TIMEOUT_SECONDS` | `20` | Per-call budget - carried over unchanged from Gemini's own tuning, itself carried over from the self-hosted-MiniMax tuning before that. **Not evidence about MiniMax-M3.1-Flash's own latency** - see "Known behavior and limitations" above. |
| `MINIMAX_COVERAGE_TIMEOUT_SECONDS` | `30` | Floor budget for `classify_all_steps_coverage` (one call scores the whole 10-step checklist, run up to 3x as a call-level majority vote - ~2-3 calls per request, not 30). Used as-is for a draft under 1,500 characters; scales up toward `MINIMAX_COVERAGE_MAX_TIMEOUT_SECONDS` for a longer one. |
| `MINIMAX_COVERAGE_MAX_TIMEOUT_SECONDS` | `70` | Cap the coverage budget scales up to for a draft of 4,000+ characters - see "Known behavior and limitations" above. |
| `MINIMAX_POLISH_TIMEOUT_SECONDS` | `30` | Budget for `generate_polish` (whole-document, with a per-section fallback) and `check_meaning_preserved_batch` (one call per request in the common case). |
| `MINIMAX_MAX_CONCURRENT_CALLS` | `5` | Process-wide cap on real concurrent calls (primary + hedge). Carried over from Gemini's own cap - has no fresh evidence behind it for MiniMax's own rate limits. |
| `CHEMICAL_DB_URL` / `CHEMICAL_DB_NAME` / `CHEMICAL_COLLECTION_NAME` | — / `agriai` / `crop_master` | Same read-only staging Mongo cluster `apis/chemical_detector` uses - same connection string as that service's `.env`. Unaffected by the model swap. |
| `WRITING_ASSISTANT_API_KEY` | — (unset = auth off) | Shared secret the caller must send as `X-API-Key` on `/polish-draft` - same opt-in scheme `ai/ajrasakha/tools/answer_shortener` uses for its own `ANSWER_SHORTENER_API_KEY`. `/health` never requires it. |

## Deployment

The container respects `$PORT` (defaults to `8004` if unset) - required for
Cloud Run, which injects its own `$PORT` and expects the container to listen
on it.

No Tailscale/tailnet setup is needed - MiniMax's public API is directly
reachable over HTTPS, so `scripts/start.sh` just starts Uvicorn directly.
(The self-hosted MiniMax-M2.7 model this service used before Gemini
needed a tailnet to reach its 100.x address; that setup is gone.)

No reference data needs to be mounted or provisioned - structural
validation uses one fixed, built-in checklist (`structural_validator.
FIXED_STEPS`), not an external Golden Database.

## Running it locally

```bash
docker compose up --build
curl -X POST http://127.0.0.1:8004/polish-draft \
  -H "Content-Type: application/json" \
  -d '{"question": "How to control Sheath Blight in paddy?", "draft": "Sheath blight is a disease of paddy."}'
```

Or open `http://127.0.0.1:8004/docs` for the interactive Swagger UI.

Run the test suite:
```bash
pytest
```
