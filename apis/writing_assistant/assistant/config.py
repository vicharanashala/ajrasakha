import os

from dotenv import load_dotenv

load_dotenv()

# Public MiniMax API via apis/answer-check's own proxy (model swap
# requirement: move off Gemini onto MiniMax-M3.1-Flash, matching or
# improving quality and generation time). NOT MiniMax's own official
# api.minimax.io - this is the SAME samagama.in proxy answer-check's
# live, proven MiniMax-M3 integration already runs through in
# production (confirmed both by that file's own code and by a real,
# authenticated call against this exact endpoint+model). An OpenAI-
# compatible passthrough, not MiniMax's native response shape - no
# base_resp envelope.
MINIMAX_API_KEY = os.getenv("MINIMAX_API_KEY", "")
MINIMAX_MODEL = os.getenv("MINIMAX_MODEL", "MiniMax-M3.1-Flash")
MINIMAX_URL = os.getenv("MINIMAX_URL", "https://samagama.in/platform/proxy/v1/chat/completions")

# Carried over unchanged from Gemini's own tuning (team request) as a
# starting point, not evidence about MiniMax-M3.1-Flash's own latency -
# re-tune once real-traffic numbers exist, in either direction. Each
# budget bounds a whole streamed reply, not just one read.
MINIMAX_TIMEOUT_SECONDS = float(os.getenv("MINIMAX_TIMEOUT_SECONDS", "20"))
# classify_all_steps_coverage's own budget - one call scores the WHOLE
# 10-step checklist at once, run up to 3x as a call-level majority vote
# (structural_validator._CHECKLIST_VOTES).
MINIMAX_COVERAGE_TIMEOUT_SECONDS = float(os.getenv("MINIMAX_COVERAGE_TIMEOUT_SECONDS", "30"))
# Scales up to this for a long draft - see llm_client._coverage_timeout_for.
MINIMAX_COVERAGE_MAX_TIMEOUT_SECONDS = float(os.getenv("MINIMAX_COVERAGE_MAX_TIMEOUT_SECONDS", "70"))
# generate_polish (whole-document, with a per-section fallback) and
# check_meaning_preserved_batch's own budget.
MINIMAX_POLISH_TIMEOUT_SECONDS = float(os.getenv("MINIMAX_POLISH_TIMEOUT_SECONDS", "30"))

# No MINIMAX_SEED - this proxy's own OpenAI-compatible request shape
# (apis/answer-check/checker/llm_client.py) sends no "seed" field.
# Run-to-run sampling variance on identical input is therefore not
# mitigated here the way it was for Gemini - re-add if the proxy turns
# out to accept one.

# The chemical-name-drift guardrail layer connects directly to the same
# read-only staging cluster apis/chemical_detector uses, in-process -
# unaffected by the model swap.
CHEMICAL_DB_URL = os.getenv("CHEMICAL_DB_URL")
CHEMICAL_DB_NAME = os.getenv("CHEMICAL_DB_NAME", "agriai")
CHEMICAL_COLLECTION_NAME = os.getenv("CHEMICAL_COLLECTION_NAME", "crop_master")

# A single request makes only ~4-5 independent model calls (2-3 whole-
# checklist coverage votes, 1 whole-document polish, 1 batched second
# opinion) in the common case - unchanged call SHAPE from the Gemini
# era (see llm_client.py), only the transport/provider underneath it
# swapped. The per-section polish fallback can still make one call per
# section, so the pool and its cap stay in place for that path.
# Bounded by one process-wide pool (llm_client.run_concurrent). Load-
# tested live with 5/10/20 simultaneous full requests: at 5 throughput
# flattened at ~8 requests/min (calls queued behind the cap); at 10 it
# rose to 12-14/min and 20-user latency fell from 152s to 61s median,
# every request still correct. The proxy did return some HTTP 500s at 10,
# all absorbed by retries - re-check before raising this further.
MINIMAX_MAX_CONCURRENT_CALLS = int(os.getenv("MINIMAX_MAX_CONCURRENT_CALLS", "10"))

# Shared secret for the X-API-Key header on /polish-draft - same scheme
# as apis/../ajrasakha/tools/answer_shortener's ANSWER_SHORTENER_API_KEY:
# empty/unset means auth is OFF (today's behavior, so an existing local
# run or test needs no change), not a misconfiguration to fail startup
# over. Set this once the service is reachable publicly rather than only
# from a trusted network. Unaffected by the model swap.
WRITING_ASSISTANT_API_KEY = os.getenv("WRITING_ASSISTANT_API_KEY", "").strip()

# Testing-team requirement. Shared by models.py (rejects an over-length
# draft with a 422 before any LLM call runs) and operations.py (rejects
# an over-length generated rewrite instead of returning it) - one
# constant so the two checks can't silently drift apart. Unaffected by
# the model swap.
MAX_POLISH_CHARS = 30_000
