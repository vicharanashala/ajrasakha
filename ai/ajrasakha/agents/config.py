import os
import re
from typing import Any, Optional

from dotenv import load_dotenv

_WHATSAPP_THREAD_ID_RE = re.compile(r"^(\d+)-\d{4}-\d{2}-\d{2}$")

load_dotenv()

# Shared MiniMax configuration for the LangGraph agents.
MINIMAX_BASE_URL = os.getenv("MINIMAX_BASE_URL", "https://api.minimax.io/v1")
MINIMAX_API_KEY = os.getenv("MINIMAX_API_KEY", "")
MINIMAX_MODEL = os.getenv("MINIMAX_MODEL", "MiniMax-M4")

# MiniMax translates English answers into Indian languages. Set BODHAN_TRANSLATE_ENABLED=true
# (with a key) to try Bodhan AI first; its rate limit is too low for many users at once.
BODHAN_TRANSLATE_ENABLED = os.getenv("BODHAN_TRANSLATE_ENABLED", "false").strip().lower() == "true"
BODHAN_TRANSLATE_API_KEY = os.getenv("BODHAN_TRANSLATE_API_KEY", "")
BODHAN_TRANSLATE_URL = os.getenv(
    "BODHAN_TRANSLATE_URL", "https://api.bodhan.ai/v1/chat/completions"
)

# Task-specific model assignments
# All models use MiniMax for consistent performance across all tasks.
SYNTHESIZE_MODEL = MINIMAX_MODEL      # Fast rephrasing/simple synthesis
PLANNER_MODEL = MINIMAX_MODEL         # Planner routing/classification/rephrasing
SANITIZER_MODEL = MINIMAX_MODEL       # Relevance scoring
TRANSLATE_MODEL = MINIMAX_MODEL       # Translation
FOLLOW_UP_MODEL = MINIMAX_MODEL       # Translation/transformation
CROP_CLASSIFY_MODEL = MINIMAX_MODEL   # Binary classification
DAILY_PRICE_MODEL = MINIMAX_MODEL  # Intent & synthesis use MiniMax



MINIMAX_MAX_TOKENS = int(os.getenv("MINIMAX_MAX_TOKENS", "4096"))
MINIMAX_TIMEOUT = float(os.getenv("MINIMAX_TIMEOUT", "60.0"))
# Limits for one piece of a translation. MiniMax-M4 always thinks, and its thinking uses
# the same token limit; 10,000 tokens take about 90 seconds, so the timeout is longer too.
MINIMAX_TRANSLATE_MAX_TOKENS = int(os.getenv("MINIMAX_TRANSLATE_MAX_TOKENS", "10000"))
MINIMAX_TRANSLATE_TIMEOUT = float(os.getenv("MINIMAX_TRANSLATE_TIMEOUT", "100.0"))



def get_minimax_chat_model(**overrides):
    """Return a ChatOpenAI instance wired to the MiniMax endpoint.

    Centralises the base_url/api_key wiring so non-planner agents only need to
    pass model-specific overrides (max_tokens, temperature, etc.).
    """
    from langchain_openai import ChatOpenAI

    defaults: dict[str, Any] = {
        "max_tokens": MINIMAX_MAX_TOKENS,
        "timeout": MINIMAX_TIMEOUT,
        "extra_body": {"reasoning_split": True, "reasoning_effort": "low"},
    }
    defaults.update(overrides)

    return ChatOpenAI(
        model=MINIMAX_MODEL,
        base_url=MINIMAX_BASE_URL,
        api_key=MINIMAX_API_KEY,
        **defaults,
    )

REMOTE_IP =   os.getenv("REMOTE_IP", "100.100.108.44")

# Reviewer upload channel when LangGraph configurable.question_source is unset
QUESTION_SOURCE = os.getenv("QUESTION_SOURCE", "AJRASAKHA").strip()


def resolve_question_source(config: Optional[dict[str, Any]] = None) -> Optional[str]:
    """
    Prefer configurable.question_source from the run; else QUESTION_SOURCE from .env.

    Reads os.getenv at call time so values work after load_dotenv() in ajrasakha.py.
    """
    configurable = (config or {}).get("configurable") or {}
    explicit = configurable.get("question_source")
    if explicit is not None and str(explicit).strip():
        return str(explicit).strip()
    env_source = os.getenv("QUESTION_SOURCE", QUESTION_SOURCE).strip()
    if env_source:
        return env_source
    return None


def resolve_thread_id(config: Optional[dict[str, Any]] = None) -> Optional[str]:
    """Thread identifier from configurable.

    For WhatsApp, thread_id is {phone}-{date} (e.g. 919541703420-2026-06-03).
    For other channels, thread_id is whatever the platform sets (typically a UUID).
    """
    configurable = (config or {}).get("configurable") or {}
    for key in ("thread_id", "thread"):
        val = configurable.get(key)
        if val is not None and str(val).strip():
            return str(val).strip()
    return None


def _first_non_empty(*values: Any) -> str | None:
    for value in values:
        if value is not None and str(value).strip():
            cleaned = str(value).strip()
            # LibreChat leaves unresolved placeholders when user context is missing.
            if cleaned.startswith("{{") and cleaned.endswith("}}"):
                continue
            return cleaned
    return None


def resolve_user_id(config: Optional[dict[str, Any]] = None) -> str | None:
    """Resolve user identity from run config (configurable, metadata, thread_id)."""
    cfg = config or {}
    configurable = cfg.get("configurable") or {}
    metadata = cfg.get("metadata") or {}

    user_id = _first_non_empty(
        configurable.get("user_id"),
        configurable.get("phone_number"),
        metadata.get("user_id"),
        metadata.get("userId"),
        metadata.get("phoneNumber"),
    )
    if user_id:
        return user_id

    thread_id = resolve_thread_id(cfg)
    if thread_id:
        match = _WHATSAPP_THREAD_ID_RE.match(thread_id)
        if match:
            return match.group(1)
    # Local testing: run as LOCAL_USER_ID when the run carries no user identity.
    if os.getenv("LOCAL", "").strip().lower() in ("true", "1", "yes"):
        return _first_non_empty(os.getenv("LOCAL_USER_ID"))
    return None


def resolve_message_id(config: Optional[dict[str, Any]] = None) -> Optional[str]:
    """Message identifier from configurable (set by langgraph-openai-adapter via x-message-id)."""
    configurable = (config or {}).get("configurable") or {}
    for key in ("message_id", "message"):
        val = configurable.get(key)
        if val is not None and str(val).strip():
            return str(val).strip()
    return None

# Golden retrieval has its own host, independent of the other services.
GOLDEN_API_URL = os.getenv("GOLDEN_API_URL", "http://100.125.133.1:8110").strip().rstrip("/")
_GOLDEN_SEARCH_PATH = "/v1/gdb/search"
GOLDEN_SEARCH_URL = (
    GOLDEN_API_URL
    if GOLDEN_API_URL.endswith(_GOLDEN_SEARCH_PATH)
    else f"{GOLDEN_API_URL}{_GOLDEN_SEARCH_PATH}"
)

MCP_URLS = {
    "gdb":        GOLDEN_SEARCH_URL,
    # "weather":    f"http://127.0.0.1:8007/mcp",
    "weather":    f"http://{REMOTE_IP}:8113/mcp",
    "soil":       f"http://{REMOTE_IP}:9008/mcp",
    "enam":       f"http://{REMOTE_IP}:9002/mcp",
    "agmarknet":  f"http://{REMOTE_IP}:9006/mcp",
    "reviewer":   f"http://{REMOTE_IP}:9007/mcp",
    "location":   f"http://{REMOTE_IP}:9000/mcp",
    "schemes":    f"http://{REMOTE_IP}:9009/mcp",
    "faq_video":  f"http://{REMOTE_IP}:9007/mcp",
    "chemical_checker": f"http://{REMOTE_IP}:9101/mcp",
    "daily_price": f"http://{REMOTE_IP}:8111/mcp",

}
