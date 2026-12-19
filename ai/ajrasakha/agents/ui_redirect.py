"""Weather and mandi questions are answered in the app's tabs, not by this graph."""

from __future__ import annotations

import csv
from functools import lru_cache
from pathlib import Path
from typing import Optional

from langchain_core.messages import AIMessage
from langchain_core.runnables import RunnableConfig

from ajrasakha.agents.answer_footers import FOOTER_SEPARATOR, is_ajrasakha_markdown_source_client
from ajrasakha.agents.config import resolve_question_source
from ajrasakha.agents.domains import normalize_domain
from ajrasakha.agents.state import AjraSakhaState, PlannerPlan
from ajrasakha.agents.thread_logging import end_conversation_turn
from ajrasakha.agents.thread_trace import trace_event
from ajrasakha.agents.translation_catalog import get_testing_disclaimer, language_pair_from_plan

_MESSAGES_PATH = Path(__file__).resolve().parent / "ui_redirect_messages.csv"

# Primary domain -> CSV column. Only the primary domain counts, so a crop question
# that merely mentions rain or price is still answered from the knowledge base.
_REDIRECT_DOMAINS = {"Weather": "weather_redirect", "Market Prices": "mandi_redirect"}

# The tab name as the messages spell it, and the link the web app opens it with.
# The links must match client/src/utils/quickActionLink.ts in ajrasakha-client.
_TAB_LINKS = {
    "weather_redirect": ("Forecast", "#open-tab-forecast"),
    "mandi_redirect": ("Mandi prices", "#open-tab-mandi-prices"),
}


@lru_cache(maxsize=1)
def load_redirect_messages() -> dict[tuple[str, str], dict[str, str]]:
    with _MESSAGES_PATH.open(encoding="utf-8", newline="") as handle:
        return {(row["script_language"], row["vocal_language"]): row for row in csv.DictReader(handle)}


def redirect_column(plan: PlannerPlan) -> Optional[str]:
    """The redirect message this plan needs, or None for the knowledge base path."""
    if plan.get("is_greeting"):
        return None
    primary = (plan.get("domains") or [plan.get("domain") or "General"])[0]
    return _REDIRECT_DOMAINS.get(normalize_domain(primary))


def ui_redirect_node(state: AjraSakhaState, config: Optional[RunnableConfig] = None) -> dict:
    """Fixed localized reply: no LLM call, no retrieval, no reviewer upload."""
    plan = state.get("plan") or {}
    column = redirect_column(plan)
    if column is None:
        raise ValueError("ui_redirect_node requires a weather or mandi plan")
    script, vocal = language_pair_from_plan(plan)
    messages = load_redirect_messages()
    row = messages.get((script, vocal)) or messages[("English", "English")]
    message = row[column]
    # Only the web app can open a tab; other channels get the plain sentence.
    if is_ajrasakha_markdown_source_client(resolve_question_source(config)):
        tab, href = _TAB_LINKS[column]
        message = message.replace(tab, f"[{tab}]({href})", 1)
    content = f"{message}\n\n{FOOTER_SEPARATOR}\n\n{get_testing_disclaimer(script, vocal)}"
    trace_event("ui_redirect_reply", target=column, script_language=script, vocal_language=vocal)
    end_conversation_turn(content, outcome=column)
    return {"messages": [AIMessage(content=content)], "location": state.get("location")}
