"""MiniMax-M3.1-Flash (via apis/answer-check's own samagama.in proxy)
client. Replaces the Gemini client this service used before - model-
swap requirement: match or improve Gemini's quality and generation time.

Not MiniMax's official api.minimax.io API - this goes through the SAME
OpenAI-compatible proxy apis/answer-check's own MiniMax-M3 integration
already runs in production (apis/answer-check/checker/llm_client.py),
confirmed by a real, authenticated call against this exact endpoint and
model. The proxy speaks a plain OpenAI chat-completions shape
(choices[0].message.content) - no base_resp envelope the way MiniMax's
own native API uses.

Every call goes through _chat_completion() - the one seam tests monkeypatch
so no automated test ever makes a real network call.

Strict JSON output comes from a forced tool call (tools + tool_choice
naming one function whose parameters are the schema), not response_format:
live-tested, response_format with a json_schema is ignored without
"strict" and makes the proxy return HTTP 500 with it, while a forced tool
call returned schema-valid arguments even when the prompt told the model
to break the schema. The model occasionally (~1 in 12 live) skips the
tool and answers in plain content instead - every JSON prompt still asks
for the same JSON, and each call site still validates what it parses, so
that path degrades safely rather than failing.

Thinking depth is set per call type via reasoning_effort (see
_POLISH_EFFORT / _JUDGMENT_EFFORT) - the equivalent of Gemini's
thinkingConfig.thinkingLevel. The model always thinks (disabling it is a
400), and it defaults to "max", by far the slowest level.

Timeout budgets are carried over from Gemini's own tuning as a starting
point only - re-tune once real-traffic numbers exist.
"""

import json
import logging
import re
import threading
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from json import loads as _json_loads
from typing import Callable, TypeVar

import httpx

from . import config, text_checks
from .models import LLMUnavailableError, ReferenceStep, StepCoverage

T = TypeVar("T")

log = logging.getLogger("writing_assistant.llm_client")

# MiniMax (like the self-hosted MiniMax model this service used before
# Gemini) sometimes wraps its answer in a markdown code fence even when
# the prompt asks for plain JSON or plain text - live-confirmed against
# that earlier model (a real classify_step_coverage response broke
# json.loads with "Expecting value: line 3 column 1", the exact
# signature of content starting "\n\n```json\n{...}"). Restored here
# since M3.1-Flash is the same provider family, not Gemini (which
# didn't need it once responseMimeType was in use - see this file's own
# history). Anchored to the WHOLE response (after trimming whitespace)
# on purpose - a fence wrapping only part of the content is a
# different, unconfirmed failure shape, not this one, and a loose match
# risks silently mangling a legitimate answer that merely contains
# backticks.
_MARKDOWN_FENCE_RE = re.compile(r"^```(?:json)?\s*\n?(.*?)\n?```$", re.DOTALL)


def _strip_markdown_fence(content: str) -> str:
    match = _MARKDOWN_FENCE_RE.match(content.strip())
    return match.group(1).strip() if match else content


class _RetryableProxyError(Exception):
    """The proxy's stream ended early or sent a chunk that isn't JSON - a
    fresh attempt usually completes, so this is hedged/retried exactly like
    a network-level httpx.HTTPError."""


# reasoning_effort per call type (M3.1-Flash accepts low/medium/high/
# xhigh/max and defaults to max). Live-measured against the default:
# rewrite at "high" 4.9s mean vs 28.5s, typo fixed 6/6; checklist scoring
# at "medium" 6.5s vs 12.4s, same verdicts; meaning check at "medium"
# 24/24 correct on real-vs-harmless changes vs 23/24.
_POLISH_EFFORT = "high"
_JUDGMENT_EFFORT = "medium"


def _extract_content(response) -> str:
    """A forced tool call's arguments when the model made one, else the
    plain content (the model sometimes skips the tool - see the module
    docstring)."""
    choices = response.json().get("choices") or []
    if not choices:
        raise LLMUnavailableError("MiniMax returned no choices")
    choice = choices[0]
    message = choice.get("message") or {}
    tool_calls = message.get("tool_calls") or []
    content = (tool_calls[0].get("function") or {}).get("arguments") if tool_calls else None
    content = content or message.get("content") or ""
    if not content:
        raise LLMUnavailableError(f"MiniMax choice had no content (finish_reason={choice.get('finish_reason')})")
    return content


def _forced_tool(name: str, description: str, item_schema: dict) -> dict:
    """Request kwargs that force one tool call whose arguments are
    {"results": [item, ...]} - the proxy's working way to get schema-
    constrained JSON (see the module docstring)."""
    parameters = {
        "type": "object",
        "properties": {"results": {"type": "array", "items": item_schema}},
        "required": ["results"],
        "additionalProperties": False,
    }
    return {
        "tools": [{"type": "function", "function": {"name": name, "description": description, "parameters": parameters}}],
        "tool_choice": {"type": "function", "function": {"name": name}},
    }


def _results(content: str) -> list:
    """The results list from either a forced tool call's {"results": [...]}
    or a plain-content JSON array (the tool-skipped path)."""
    parsed = json.loads(content)
    return parsed["results"] if isinstance(parsed, dict) else parsed


# One shared, persistent connection (reused across every call, in every
# thread) instead of opening a fresh TCP connection per request - same
# connection-reuse win measured against the earlier self-hosted MiniMax
# model (~1.3s/call), expected to carry over since it's pure HTTP-client
# plumbing, not provider-specific. Lazy (not built at import time) so a
# missing MINIMAX_API_KEY still surfaces as the normal "not set" error
# on first real call, same as before.
_client: httpx.Client | None = None
_client_lock = threading.Lock()


def _get_client() -> httpx.Client:
    global _client
    if _client is None:
        with _client_lock:
            if _client is None:
                _client = httpx.Client()
    return _client


class _AssembledResponse:
    """A streamed reply reassembled into the non-streaming response shape."""

    def __init__(self, data: dict):
        self._data = data

    def raise_for_status(self):
        pass

    def json(self) -> dict:
        return self._data


def _post(url: str, json: dict, headers: dict, timeout: float):
    """The one seam between llm_client and the network - tests monkeypatch
    this. Always streams: the proxy's non-streaming path live-returned a
    body cut off inside reasoning_content on 7 of 8 checklist calls (its
    own Content-Length matching the cut, so the proxy builds it that way),
    while the same request streamed came back complete 8 of 8. `timeout`
    bounds the whole stream, not just each read."""
    deadline = time.monotonic() + timeout
    content, tool_args, finish_reason = [], [], None
    with _get_client().stream("POST", url, json={**json, "stream": True}, headers=headers, timeout=timeout) as r:
        if r.status_code >= 400:
            r.read()
            return r
        for line in r.iter_lines():
            if time.monotonic() > deadline:
                raise httpx.ReadTimeout("stream exceeded its time budget")
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                break
            try:
                chunk = _json_loads(data)
            except ValueError as exc:
                raise _RetryableProxyError(f"MiniMax stream sent a malformed chunk: {exc}") from exc
            for choice in chunk.get("choices") or []:
                delta = choice.get("delta") or {}
                content.append(delta.get("content") or "")
                for tool_call in delta.get("tool_calls") or []:
                    tool_args.append((tool_call.get("function") or {}).get("arguments") or "")
                finish_reason = choice.get("finish_reason") or finish_reason
        else:
            raise _RetryableProxyError("MiniMax stream ended without [DONE]")
    message = {"content": "".join(content)}
    if tool_args:
        message["tool_calls"] = [{"function": {"arguments": "".join(tool_args)}}]
    return _AssembledResponse({"choices": [{"message": message, "finish_reason": finish_reason}]})


# One process-wide bounded pool, shared by every request (not created per
# request) - see config.MINIMAX_MAX_CONCURRENT_CALLS for why this cap
# exists (carried over from Gemini's own tuning, itself carried over from
# the self-hosted MiniMax tuning before that) and what it was actually
# tuned against. httpx.Client is documented thread-safe for concurrent
# sync requests, so sharing one Client (above) across this pool's worker
# threads is safe.
_pool = ThreadPoolExecutor(max_workers=config.MINIMAX_MAX_CONCURRENT_CALLS, thread_name_prefix="minimax-call")

# Gates every REAL network call to the model - both a "primary" attempt
# dispatched through run_concurrent above AND a hedge fired from inside
# _chat_completion's own racing logic. Without this, hedging quietly
# defeats the whole point of the concurrency cap - see _pool's own
# comment. Sized identically to _pool on purpose - a hedge attempt
# simply queues for a slot like any other call when the budget is fully
# spent on primary attempts, rather than ever exceeding the cap.
_concurrency_semaphore = threading.BoundedSemaphore(config.MINIMAX_MAX_CONCURRENT_CALLS)


def run_concurrent(fns: list[Callable[[], T]]) -> list[T]:
    """Runs each zero-arg callable in fns through the shared bounded pool
    and returns their results in the same order as fns (not completion
    order) - callers that reassemble output by position (e.g. rejoining
    polished sections, or structural_validator's step order for
    order_warnings) rely on this. Each fn is expected to handle its own
    LLMUnavailableError internally (as structural_validator's checklist-
    vote attempts and _generate_polish_per_section's per-section calls
    already do) - an exception here means a real bug, not a flaky call,
    and should propagate like any other call would."""
    futures = [_pool.submit(fn) for fn in fns]
    return [f.result() for f in futures]


# Per-section fallback prompt (used only by _generate_polish_per_section
# below) - the whole-document prompt further down is tried first.
_POLISH_SYSTEM_PROMPT = (
    "You correct grammar, spelling, punctuation, and sentence construction "
    "in short agricultural advisory answers written by a human expert. "
    "You improve clarity only. You must NEVER add, remove, or change any "
    "fact, recommendation, instruction, chemical name, dosage, quantity, "
    "unit, timing, condition, or the certainty of any claim. You must also "
    "NEVER change formatting that isn't a language error: keep every "
    "heading's exact text, capitalization and punctuation style as-is "
    "(do not change a heading's dash to a colon, add a question mark, or "
    "add trailing spaces), keep it on the line directly above its text with "
    "no blank line between them; never add markdown/markup that wasn't already "
    "there (no asterisks, underscores, or other emphasis added around "
    "words); never remove or add emoji, bullet/numbering style (keep "
    "'1)' as '1)', not '1.'), or any other symbol that was already "
    "present; never change the capitalization of a proper noun (a named "
    "disease, pest, variety, or scheme) unless it is a genuine spelling "
    "error. If the text has no genuine grammar/spelling/clarity issue to "
    "fix, return it completely unchanged, character for character - do "
    "not make a stylistic change just to produce a different output. If "
    "you cannot improve the wording without touching any of the above, "
    "return the text unchanged. Return only the corrected text, nothing "
    "else - no preamble, no explanation."
)

# Tried first by generate_polish, below - one call instead of one per
# section, so it must preserve section boundaries/headings itself (the
# per-section fallback doesn't need to, since each section is its own
# whole call there). This whole-document path was proven reliable
# against Gemini; UNVERIFIED against MiniMax-M3.1-Flash - if it turns
# out to stall/mismatch sections the way the old self-hosted MiniMax
# model did, generate_polish's existing per-section fallback below
# already covers that case without any further code change needed.
_POLISH_WHOLE_DOC_SYSTEM_PROMPT = (
    "You correct grammar, spelling, punctuation, and sentence construction "
    "in a farmer-facing agricultural advisory answer written by a human "
    "expert. The answer is organized into sections, each starting with its "
    "own heading line, separated by blank lines. You improve clarity only. "
    "You must NEVER add, remove, or change any fact, recommendation, "
    "instruction, chemical name, dosage, quantity, unit, timing, condition, "
    "or the certainty of any claim. You must preserve the exact same "
    "section headings, in the exact same order and count, with their exact "
    "original text, capitalization and punctuation style - never reworded, "
    "merged, split, reordered, added, or removed. Keep each heading on the "
    "line directly above its text, exactly as given - never put a blank "
    "line between a heading and the text under it. Never add markdown/markup "
    "that wasn't already there (no asterisks, underscores, or other "
    "emphasis added around words); never remove or add emoji, bullet/"
    "numbering style (keep '1)' as '1)', not '1.'), or any other symbol "
    "that was already present; never change the capitalization of a proper "
    "noun (a named disease, pest, variety, or scheme) unless it is a "
    "genuine spelling error. If a section's body has no genuine grammar/"
    "spelling/clarity issue, return that section's body completely "
    "unchanged, character for character - do not make a stylistic change "
    "just to produce a different output. Return the ENTIRE corrected "
    "document, with every section and its heading, separated by blank "
    "lines exactly like the input - never only the sections you changed, "
    "never a summary, and never any preamble or explanation."
)

# "Respond with ONLY ... no markdown code fence" appended to every
# JSON-returning prompt below - Gemini's responseMimeType enforced this
# at the API level; MiniMax has no equivalent here, so the instruction
# has to do the work instead. _strip_markdown_fence and the post-parse
# validation in each call site are the second and third layers of
# defense if a response ignores it anyway.
_SEMANTIC_CHECK_BATCH_SYSTEM_PROMPT = (
    "You compare several independent (original, rewrite) sentence/section "
    "pairs from an agricultural advisory document - judge each pair on its "
    "own, without letting one pair's verdict influence another's. For EACH "
    "pair, decide whether the rewrite adds, removes, or alters any fact, "
    "recommendation, instruction, chemical name, dosage, quantity, unit, "
    "timing, condition, or the certainty/strength of any claim, or changes "
    "which instruction a quantity or condition is attached to, compared to "
    "the original. Set changed=false only if the rewrite is a pure "
    "language/grammar improvement with no such change. Respond with a JSON "
    "array, one object per pair IN THE SAME ORDER GIVEN, each of the exact "
    'shape {"index": <0-based index of the pair, matching its position in '
    'the input>, "changed": true|false, "explanation": "..."}. Respond with '
    "ONLY that JSON array - no markdown code fence, no commentary before or "
    "after it."
)


def generate_polish(draft_text: str) -> tuple[str, list[int]]:
    """Returns (candidate_rewrite, failed_section_numbers). Never verifies
    its own output - that is the separate guardrail's job.

    Tries ONE whole-document rewrite call first (see
    _POLISH_WHOLE_DOC_SYSTEM_PROMPT's own comment on this being
    unverified against MiniMax) - falls back to the slower per-section
    path (_generate_polish_per_section) only if the whole-document call
    fails outright, or comes back with a different section count than
    the original - a dropped/merged section is not safe to reassemble,
    so that's treated as a failed attempt, never silently returned."""
    try:
        content = _chat_completion(
            [
                {"role": "system", "content": _POLISH_WHOLE_DOC_SYSTEM_PROMPT},
                {"role": "user", "content": draft_text},
            ],
            temperature=0.0,
            call_name="generate_polish[whole-document]",
            timeout=config.MINIMAX_POLISH_TIMEOUT_SECONDS,
            reasoning_effort=_POLISH_EFFORT,
        )
        rewritten = content.strip()
        original_sections = text_checks.split_sections(draft_text)
        rewritten_sections = text_checks.split_sections(rewritten)
        if len(rewritten_sections) == len(original_sections):
            return rewritten, []
        log.warning(
            "generate_polish: whole-document call returned %d section(s), expected %d - "
            "falling back to the per-section path",
            len(rewritten_sections), len(original_sections),
        )
    except LLMUnavailableError as exc:
        log.warning("generate_polish: whole-document call failed, falling back to the per-section path: %s", exc)
    return _generate_polish_per_section(draft_text)


def _generate_polish_per_section(draft_text: str) -> tuple[str, list[int]]:
    """Rewrites one section at a time (text_checks.split_sections) -
    carried over from the self-hosted MiniMax client this service used
    before Gemini, where the whole-document version reliably stalled/
    timed out for certain drafts while short, narrowly-scoped calls ran
    fine. Kept as generate_polish's fallback path (above) for the same
    reason, now against a different MiniMax model that may or may not
    share that exact failure mode - unverified either way. A section
    whose own call fails falls back to its original, unrewritten text -
    safe by construction (identical text can't introduce a technical-
    content change) - and its 1-based section number is reported in
    failed_section_numbers so the caller can tell a genuine full polish
    apart from a partial one that silently kept some sections untouched.
    Only raises if every section fails.

    Sections are independent of each other, so they're dispatched through
    the shared bounded pool (run_concurrent) instead of one at a time -
    live load-tested (against the self-hosted MiniMax model) at
    3.85x-25.88x faster than sequential for this exact call shape, with
    the process-wide cap preventing concurrent requests from overloading
    the model together.

    Any section that still fails after that gets ONE more attempt, run
    strictly sequentially (not through the pool) after every other
    section has already finished - recovers reliability for exactly the
    minority of sections that need it, without paying the fully-
    sequential cost on the common case."""
    sections = text_checks.split_sections(draft_text)

    def _polish_one(i: int, section: str) -> tuple[str, int | None]:
        messages = [
            {"role": "system", "content": _POLISH_SYSTEM_PROMPT},
            {"role": "user", "content": section},
        ]
        try:
            content = _chat_completion(
                messages, temperature=0.0, call_name=f"generate_polish[section {i}]",
                timeout=config.MINIMAX_POLISH_TIMEOUT_SECONDS, reasoning_effort=_POLISH_EFFORT,
            )
            return content.strip(), None
        except LLMUnavailableError as exc:
            log.warning("polishing section %d failed, keeping it unchanged: %s", i, exc)
            return section, i

    results = run_concurrent(
        [lambda i=i, s=s: _polish_one(i, s) for i, s in enumerate(sections, start=1)]
    )
    polished_sections = [content for content, _ in results]
    failed_section_numbers = [i for _, i in results if i is not None]

    if failed_section_numbers and len(failed_section_numbers) < len(sections):
        log.info(
            "generate_polish: retrying section(s) %s sequentially (uncontended) after the concurrent pass",
            failed_section_numbers,
        )
        still_failed = []
        for i in failed_section_numbers:
            content, failed_i = _polish_one(i, sections[i - 1])
            polished_sections[i - 1] = content
            if failed_i is not None:
                still_failed.append(failed_i)
        failed_section_numbers = still_failed

    if len(failed_section_numbers) == len(sections):
        raise LLMUnavailableError(
            f"MiniMax call failed for every section ({len(failed_section_numbers)}/{len(sections)})"
        )
    return "\n\n".join(polished_sections), failed_section_numbers


def check_meaning_preserved_batch(pairs: list[tuple[str, str]]) -> list[tuple[bool, str]]:
    """One call checks every (original, rewrite) pair at once. Returns
    results in the same order as `pairs`, re-indexed from the model's
    own "index" field rather than trusted to come back in order. Raises
    LLMUnavailableError (never a partial list) if any pair's index is
    missing from the response or the JSON doesn't parse - callers must
    treat that as the whole batch failing, the same fail-closed
    principle as every other check here; a batch that silently returned
    fewer judgments than pairs sent would otherwise look indistinguishable
    from a passing result."""
    if not pairs:
        return []
    payload = {"pairs": [{"original": o, "rewrite": r} for o, r in pairs]}
    messages = [
        {"role": "system", "content": _SEMANTIC_CHECK_BATCH_SYSTEM_PROMPT},
        {"role": "user", "content": json.dumps(payload)},
    ]
    content = _chat_completion(
        messages,
        temperature=0.0,
        call_name="check_meaning_preserved_batch",
        timeout=config.MINIMAX_POLISH_TIMEOUT_SECONDS,
        reasoning_effort=_JUDGMENT_EFFORT,
        **_forced_tool(
            "record_pair_judgments",
            "Record one judgment per (original, rewrite) pair.",
            {
                "type": "object",
                "properties": {
                    "index": {"type": "integer"},
                    "changed": {"type": "boolean"},
                    "explanation": {"type": "string"},
                },
                "required": ["index", "changed", "explanation"],
                "additionalProperties": False,
            },
        ),
    )
    try:
        parsed = _results(content)
        by_index = {int(item["index"]): (bool(item["changed"]), str(item.get("explanation", ""))) for item in parsed}
        return [by_index[i] for i in range(len(pairs))]
    except (json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
        raise LLMUnavailableError(f"Could not parse batched semantic-check response: {exc}") from exc


# Scores EVERY step passed in `steps` in one call, rather than one call
# per step - same call SHAPE as the Gemini era (see this module's own
# docstring on why: cuts a request from up to 30 calls to 2-3). Whether
# MiniMax-M3.1-Flash is as reliable at this in one shot as Gemini was is
# UNVERIFIED - the model-swap requirement is to match or improve on
# this, not to assume it for free just because the prompt is unchanged.
_ALL_STEPS_COVERAGE_SYSTEM_PROMPT = (
    "You check whether a farmer-facing draft answer covers each step from "
    "a list of expected steps (steps_to_score), scored against a fixed "
    "checklist every draft is judged against. The draft is given as a "
    "numbered list of sections. You are also given the full ordered list "
    "of every expected step in the checklist "
    "(all_expected_steps_in_order_for_context_only, steps_to_score "
    "included), for context only - credit a given step only for content "
    "that is distinctly about its own topic, never for content that is "
    "more specifically a different listed step's topic - even when the "
    "two are related by the same underlying narrative (e.g. severity and "
    "a decision-to-escalate step both discuss how bad the problem is "
    "getting, but a decision step still needs its own explicit decision/"
    "threshold content, not just the severity step's description of the "
    "problem worsening). A step late in the list (e.g. a closing summary/"
    "conclusion step) must not be credited just because the draft's "
    "earlier sections already cover the facts it would summarize - a "
    "summary step needs the draft to actually tie them together, not "
    "merely contain them elsewhere. The test is structural, not just "
    "factual: a fact belonging to a step being true somewhere in the "
    "draft is not enough by itself - the draft needs its own distinct "
    "portion (a sentence, bullet, or section) whose purpose is addressing "
    "that step. A passing mention of a step's topic inside a different "
    "section whose own main purpose is something else (e.g. the opening "
    "introduction briefly restating a fact that the real expected step is "
    "supposed to establish) is missing for that step, not covered - "
    "crediting it would mean the author never had to write that step at "
    "all. Recognize equivalent wording - do not require exact keyword "
    "matches. If the draft has no sentence or heading distinctly about a "
    "step's own topic, respond missing for it - do not give partial "
    "credit just because a different section's content is thematically "
    "related (e.g. a section about chemical control does not cover a "
    "missing decision-point step just because both concern treatment). "
    "Judge by the actual content under a heading, never by the heading's "
    "label alone - a section heading matching a step's name proves "
    "nothing by itself. A heading with no real content beneath it (blank, "
    "placeholder, or only whitespace) is missing, not covered. Content "
    "that is gibberish, nonsensical, or does not meaningfully address any "
    "real topic is also missing, however long it is. If a section's "
    "actual content clearly belongs to a DIFFERENT step than its heading "
    "suggests (e.g. a 'Conclusion' heading whose text is really "
    "introductory background, or an 'Introduction' heading whose text is "
    "really a closing summary), that mislabeled content does not satisfy "
    "the heading's own step - only real content that actually serves a "
    "step's own purpose counts for that step, regardless of what heading "
    "the author gave it; mislabeled content may instead satisfy whichever "
    "step it actually serves. You are also given the actual question this "
    "draft is answering - if the draft is clearly about a different "
    "subject (a different named pest, disease, crop, or topic than the "
    "question asks about), respond missing for every step in "
    "steps_to_score regardless of how generically similar the draft's "
    "wording sounds (e.g. generic-sounding 'use cultural measures like "
    "spacing and drainage' does not satisfy a step if the draft is "
    "actually about a different pest than the question is about). The "
    '"step" value in your response for each entry must be copied EXACTLY, '
    "character for character, from steps_to_score - never reworded, "
    "abbreviated, or re-punctuated. For EVERY step in steps_to_score, "
    'respond with exactly one JSON object of this shape: {"step": "<the '
    'exact step text as given>", "evidence": "<the sentence(s) copied '
    "exactly from the draft whose own purpose is THAT step, or an empty "
    "string if there are none - fill this in before deciding coverage; a "
    'sentence that serves a different step is not evidence for this one>", '
    '"coverage": "covered" or "partial" or '
    '"missing", "section_index": <the 1-based section number that '
    'primarily addresses THAT step specifically, or null if its coverage '
    'is "missing">}. "covered" means the draft clearly addresses that '
    'step\'s own topic, with real, substantive content (even in different '
    'words). "partial" means the draft has its OWN sentence, bullet or '
    "section whose purpose is that step, but it leaves out part of what "
    'the step/example describes. "missing" means the draft has no such '
    "portion of its own - including a blank heading, gibberish, or "
    "content that actually belongs to a different step. A step's topic "
    "being mentioned in passing inside a section about a different step "
    '(e.g. a safety section mentioning spraying, or a conclusion '
    'restating the problem) is "missing" for that step, never "partial". '
    "Respond with a JSON array containing exactly one such object "
    "per step in steps_to_score, in the same order steps_to_score was "
    "given. Respond with ONLY that JSON array - no markdown code fence, "
    "no commentary before or after it."
)


# classify_all_steps_coverage sends the whole draft in one call, so the
# model has more to read AND more to reason about as the draft gets
# longer. A fixed budget sized for a typical draft is a guaranteed
# timeout for a long one - not a bad-luck timeout but a structural one,
# since every one of _CHECKLIST_VOTES' repeated votes sends the same
# oversized input and hits the identical wall. Scaling the budget keeps
# a short/typical draft exactly as fast as MINIMAX_COVERAGE_TIMEOUT_
# SECONDS always made it (unchanged below _COVERAGE_SCALE_START_CHARS)
# while giving a long one real room to finish instead of failing by
# construction. Carried over unchanged from the Gemini era - the
# scaling LOGIC is provider-agnostic; only the two threshold/budget
# numbers it scales between would need re-tuning once MiniMax-M3.1-
# Flash's own real latency profile is known.
_COVERAGE_SCALE_START_CHARS = 1500  # below this draft length: flat MINIMAX_COVERAGE_TIMEOUT_SECONDS (today's behavior)
_COVERAGE_SCALE_END_CHARS = 4000  # at/above this draft length: flat MINIMAX_COVERAGE_MAX_TIMEOUT_SECONDS


def _coverage_timeout_for(draft_chars: int) -> float:
    base = config.MINIMAX_COVERAGE_TIMEOUT_SECONDS
    cap = config.MINIMAX_COVERAGE_MAX_TIMEOUT_SECONDS
    if draft_chars <= _COVERAGE_SCALE_START_CHARS:
        return base
    if draft_chars >= _COVERAGE_SCALE_END_CHARS:
        return cap
    span = _COVERAGE_SCALE_END_CHARS - _COVERAGE_SCALE_START_CHARS
    fraction = (draft_chars - _COVERAGE_SCALE_START_CHARS) / span
    return base + fraction * (cap - base)


def classify_all_steps_coverage(
    draft_text: str,
    question: str,
    steps: list[ReferenceStep],
    all_step_names: list[str],
) -> dict[str, tuple[StepCoverage, int | None]]:
    """Returns {step_name: (coverage, section_index)} for every step in
    `steps` that the model's response actually included AND whose "step"
    value exactly matches one of the names being scored - a response
    entry naming anything else is dropped (logged, not raised) rather
    than trusted, since there is no API-level enum constraint here the
    way Gemini's responseSchema provided one; callers already treat an
    omitted step the same as a failed vote for it (never as "missing"),
    so a renamed/hallucinated step name degrades the same safe way.
    section_index is the 1-based index (per text_checks.split_sections)
    of the draft section that primarily addresses that step, or None when
    its coverage is missing. Used by structural_validator to flag
    out-of-order sections (Writing Assistant Build Plan, Revision 14,
    ISS-06).

    all_step_names (every step's name, steps included, in order) gives
    the model the context to tell "this is distinctly step N's own
    topic" apart from "this merely overlaps with a different step's
    topic" - confirmed live (against the self-hosted MiniMax model) that
    a summary/conclusion-style step was otherwise credited just because
    the facts it would summarize already existed in other, genuinely-
    present sections (Writing Assistant Build Plan, Revision 16, ISS-05).

    question (the actual question this draft is answering) lets the
    model reject generic-sounding content when the draft is actually
    about a different pest/disease/crop than the question asks about -
    confirmed live (against the self-hosted MiniMax model) that a pest
    question's answer was credited by an unrelated disease's draft
    almost in full, since "use cultural measures" reads as plausible for
    any pest/disease in isolation (Revision 16, ISS-10)."""
    sections = text_checks.split_sections(draft_text)
    numbered_draft = "\n\n".join(f"[{i}] {s}" for i, s in enumerate(sections, start=1))
    payload = {
        "draft": numbered_draft,
        "the_question_this_draft_is_answering": question,
        "all_expected_steps_in_order_for_context_only": all_step_names,
        "steps_to_score": [{"step": s.step, "example": s.example} for s in steps],
    }
    messages = [
        {"role": "system", "content": _ALL_STEPS_COVERAGE_SYSTEM_PROMPT},
        {"role": "user", "content": json.dumps(payload)},
    ]
    # draft_text's own length, not the full payload - see
    # _coverage_timeout_for's own comment on why the fixed per-call
    # overhead (every FIXED_STEPS step's name and example) is excluded.
    timeout = _coverage_timeout_for(len(draft_text))
    content = _chat_completion(
        messages,
        temperature=0.0,
        call_name="classify_all_steps_coverage",
        timeout=timeout,
        reasoning_effort=_JUDGMENT_EFFORT,
        # Hedge at 60% of the budget (18s on the 30s default), so a long
        # draft defers the hedge instead of firing a duplicate call early
        # on a request already expected to run long.
        hedge_delay=timeout * 0.6,
        **_forced_tool(
            "record_step_coverage",
            "Record one coverage verdict per step in steps_to_score.",
            {
                "type": "object",
                "properties": {
                    "step": {"type": "string", "enum": [s.step for s in steps]},
                    "evidence": {"type": "string"},
                    "coverage": {"type": "string", "enum": ["covered", "partial", "missing"]},
                    "section_index": {"type": ["integer", "null"]},
                },
                "required": ["step", "evidence", "coverage", "section_index"],
                "additionalProperties": False,
            },
        ),
    )
    expected_step_names = {s.step for s in steps}
    try:
        parsed = _apply_evidence_rules(_results(content))
        results: dict[str, tuple[StepCoverage, int | None]] = {}
        for item in parsed:
            step_name = item["step"]
            if step_name not in expected_step_names:
                # Only reachable when the model skipped the forced tool
                # (whose enum constrains step names) - treated as a vote-
                # miss, same fail-closed degradation as an omitted step.
                log.warning(
                    "classify_all_steps_coverage: response named an unexpected step %r - dropped, not guessed at",
                    step_name,
                )
                continue
            coverage = StepCoverage(item["coverage"])
            section_index = item.get("section_index")
            results[step_name] = (coverage, int(section_index) if section_index is not None else None)
        return results
    except (json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
        raise LLMUnavailableError(f"Could not parse step-coverage response: {exc}") from exc


def _norm_evidence(text: str) -> str:
    return " ".join(re.sub(r"[^\w\s]", " ", text.lower()).split())


def _apply_evidence_rules(items: list) -> list:
    """Each verdict comes with the draft sentence the model cites for it.
    A non-missing verdict citing nothing, or a "partial" one citing the
    same sentence another step is "covered" by, is downgraded to missing:
    live, MiniMax credited a removed decision/chemical-control step as
    partial on the strength of the sibling step's own sentence ("Once the
    threshold is crossed, spray ..."). Items without an evidence field
    (the model skipped the tool) are left as the model gave them."""
    cited = [(item, _norm_evidence(item["evidence"])) for item in items if isinstance(item.get("evidence"), str)]
    covered = [ev for item, ev in cited if item.get("coverage") == "covered" and ev]
    for item, ev in cited:
        if item.get("coverage") == "missing":
            continue
        borrowed = item.get("coverage") == "partial" and any(ev in other or other in ev for other in covered)
        if not ev or borrowed:
            item["coverage"], item["section_index"] = "missing", None
    return items


# How long a single call runs before a second, independent attempt
# fires in parallel (both race; the first success wins). Live, the
# rewrite at its effort level has a long tail: 15 runs, median 3.9s,
# 2 over 8s, one at 31.5s (runaway thinking) - hedging at 8s rescues the
# tail at the cost of a duplicate call on roughly 1 in 7.
_HEDGE_DELAY_SECONDS = 8.0

# MiniMax's documented behavior (and this repo's own live experience in
# apis/answer-check) is that the model reasons before answering, and
# that reasoning counts against max_completion_tokens - a limit sized
# only for the final answer can be exhausted entirely by reasoning,
# returning empty content with finish_reason="length" rather than a
# short answer. 8192 matches answer-check's own hard-won
# MINIMAX_MIN_TOKENS default. UNVERIFIED for M3.1-Flash specifically -
# re-tune once live-tested.
_MAX_COMPLETION_TOKENS = 8192


def _chat_completion(
    messages: list[dict],
    call_name: str = "unknown",
    timeout: float | None = None,
    hedge_delay: float | None = None,
    **kwargs,
) -> str:
    if not config.MINIMAX_API_KEY:
        raise LLMUnavailableError("MINIMAX_API_KEY is not set")

    budget = timeout if timeout is not None else config.MINIMAX_TIMEOUT_SECONDS
    # Most callers get the flat, empirically-tuned default - only a
    # caller whose own budget scales with input size (currently just
    # classify_all_steps_coverage) passes a bigger one, so a call already
    # expected to run long doesn't also pay for an early duplicate hedge.
    delay_before_hedge = hedge_delay if hedge_delay is not None else _HEDGE_DELAY_SECONDS
    url = config.MINIMAX_URL
    headers = {"Content-Type": "application/json", "Authorization": f"Bearer {config.MINIMAX_API_KEY}"}

    payload = {
        "model": config.MINIMAX_MODEL,
        "messages": messages,
        # MiniMax's own documented range is (0, 1] - exclusive of 0.
        # 0.0 (what every call site here would otherwise pass, matching
        # every other call site's determinism intent) is OUT OF RANGE
        # and would be rejected outright; 0.1 matches apis/answer-check's
        # own proven-in-production value against this exact proxy.
        # kwargs (a call site's own temperature=0.0) is intentionally
        # overridden below, not merged - the call sites keep writing
        # temperature=0.0 to make their determinism intent obvious at
        # the call site, same as before the swap, while this one place
        # is responsible for knowing the proxy's real range.
        "temperature": 0.1,
        "max_completion_tokens": _MAX_COMPLETION_TOKENS,
        # Keeps the model's internal reasoning out of `content` - this
        # team's own answer-check comment: "reasoning_split must stay
        # on" against this exact proxy, or reasoning text leaks into the
        # answer and/or eats the token budget meant for the real answer.
        "reasoning_split": True,
        **{k: v for k, v in kwargs.items() if k != "temperature"},
    }

    # Input size, not output - what we send, to correlate a slow/timed-out
    # call with how much the model had to read. Logged on failure only, so
    # this costs nothing on the normal path.
    content_chars = sum(len(m.get("content", "")) for m in messages)

    # One deadline for the whole logical call, primary + hedge/retry. A
    # second attempt gets only what's left of the budget rather than a
    # fresh full one - otherwise a hedge fired at delay_before_hedge
    # stretched one call to roughly double its configured budget, and
    # with the structural vote's sequential 3rd call on top, a single
    # request could approach two minutes on a slow host.
    deadline = time.monotonic() + budget

    def _attempt(attempt_num: int) -> str:
        # Acquired before the real network call (both a primary attempt
        # and a hedge) so total concurrent model calls process-wide never
        # exceeds the proven-safe ceiling - see _concurrency_semaphore's
        # own comment. t0 starts only once the slot is actually held, so
        # the elapsed time logged below reflects the real call's own
        # latency, not time spent queued for a slot.
        with _concurrency_semaphore:
            t0 = time.monotonic()
            attempt_timeout = budget if attempt_num == 1 else max(1.0, deadline - t0)
            try:
                response = _post(url, json=payload, headers=headers, timeout=attempt_timeout)
                response.raise_for_status()
                content = _extract_content(response)
                return _strip_markdown_fence(content)
            except (httpx.HTTPError, _RetryableProxyError) as exc:
                elapsed = time.monotonic() - t0
                log.warning(
                    "%s failed after %.1fs on attempt %d (budget %.0fs, input %d chars, model %s): %s",
                    call_name, elapsed, attempt_num, attempt_timeout, content_chars, config.MINIMAX_MODEL, exc,
                )
                # A 4xx (bad key, bad request) will fail the same way on
                # an immediate second attempt. Raised as
                # LLMUnavailableError so it's final, never hedged/
                # retried. 408 is a timeout, retried like any other
                # stall. A _RetryableProxyError is, by construction,
                # always worth retrying - it falls through to `raise`
                # below unchanged.
                if isinstance(exc, httpx.HTTPStatusError):
                    status = exc.response.status_code
                    if 400 <= status < 500 and status != 408:
                        raise LLMUnavailableError(f"MiniMax call failed: {exc}") from exc
                raise
            except (KeyError, IndexError, ValueError) as exc:
                # Not retried/hedged - a response DID come back, just not
                # shaped as expected. Reattempting the identical request
                # would just reproduce the same malformed response, unlike
                # a genuine network-level failure or stall.
                raise LLMUnavailableError(f"MiniMax call failed: {exc}") from exc

    # Not a `with` block on purpose: Executor.__exit__ calls
    # shutdown(wait=True), which would block the winning, fast attempt's
    # return on the losing, still-running one finishing too - exactly
    # defeating the point of hedging. shutdown(wait=False) below lets a
    # winning result return immediately; the loser's thread simply runs
    # to its own natural end (bounded by its own httpx timeout) and is
    # discarded.
    racer = ThreadPoolExecutor(max_workers=2, thread_name_prefix="minimax-hedge")
    try:
        pending = {racer.submit(_attempt, 1)}
        attempts_started = 1
        last_exc: Exception | None = None

        # Give attempt 1 a head start up to the hedge delay before deciding
        # whether to hedge - most calls finish well within this and never
        # trigger a second attempt at all.
        done, pending = wait(pending, timeout=delay_before_hedge)
        if not done:
            pending.add(racer.submit(_attempt, 2))
            attempts_started = 2
        else:
            for fut in done:
                try:
                    return fut.result()
                except LLMUnavailableError as exc:
                    last_exc = exc  # malformed response or 4xx - final, no hedge
                except (httpx.HTTPError, _RetryableProxyError) as exc:
                    last_exc = exc
                    if attempts_started < 2:
                        pending.add(racer.submit(_attempt, 2))
                        attempts_started = 2

        while pending:
            done, pending = wait(pending, return_when=FIRST_COMPLETED)
            for fut in done:
                try:
                    return fut.result()
                except (LLMUnavailableError, httpx.HTTPError, _RetryableProxyError) as exc:
                    last_exc = exc
    finally:
        racer.shutdown(wait=False)

    log.error(
        "%s failed after exhausting all attempts (budget %.0fs, input %d chars, model %s): %s",
        call_name, budget, content_chars, config.MINIMAX_MODEL, last_exc,
    )
    raise LLMUnavailableError(f"MiniMax call failed: {last_exc}") from last_exc
