"""Knowledge base retrieval and reviewer upload for a completed plan."""

from __future__ import annotations

import json
import logging
import re
import time
import uuid
from typing import Any, NamedTuple, Optional

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from langchain_core.runnables import RunnableConfig, patch_config

from ajrasakha.agents.agent_logging import log_event
from ajrasakha.agents.language import text_matches_user_language
from ajrasakha.agents.config import (
    resolve_message_id,
    resolve_question_source,
    resolve_thread_id,
    resolve_user_id,
)
from ajrasakha.agents.resolution_trace import trace_resolution, trace_thread_location
from ajrasakha.agents.thread_trace import trace_event
from ajrasakha.agents.domains import reviewer_upload_domain
from ajrasakha.agents.state import AjraSakhaState, Location, PlannerPlan
from ajrasakha.agents.retrieval_sanitizer import gdb_has_usable_answers
from ajrasakha.agents.tool_registry import get_main_tool_node, get_reviewer_tool

logger = logging.getLogger(__name__)

# The planner reads this; the chemical checker is not part of this pipeline.
ENABLE_CHEMICAL_CHECKER = False


# Reviewer-only crop label (crop_master name) when the farmer named 2+ crops;
# retrieval still searches all crops.
MULTIPLE_CROPS_LABEL = "Multiple Crops"
_GDB_EMPTY_SENTINELS = frozenset({"NO_RELEVANT_CONTENT", "[]", "{}"})
    


def _new_tool_call_id() -> str:
    return f"call_{uuid.uuid4().hex[:24]}"


def _message_to_text(message: BaseMessage) -> str:
    content = message.content
    if content is None:
        return ""
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for block in content:
            if isinstance(block, str):
                parts.append(block)
            elif isinstance(block, dict):
                text = block.get("text")
                if isinstance(text, str):
                    parts.append(text)
        return " ".join(parts).strip()
    return str(content).strip()


def _last_human_text(messages: list[BaseMessage]) -> str:
    for msg in reversed(messages):
        if isinstance(msg, HumanMessage):
            return _message_to_text(msg)
    return ""


    # if not loc:
    #     return False
    # lat, lon = loc.get("latitude"), loc.get("longitude")
    # if lat is None or lon is None:
    #     return False
    # return not _location_has_place(loc)


_PLACEHOLDER_STATES = frozenset({
    "",
    "not specified",
    "unknown",
    "all",
    "none",
    "general",
})


def _plan_only_location(plan: PlannerPlan) -> dict[str, Any]:
    """Location dict for tool runtime config — plan entities only, no GPS coords."""
    entities = plan.get("entities") or {}
    out: dict[str, Any] = {}
    state = entities.get("state")
    district = entities.get("district")
    if state and str(state).strip().lower() not in _PLACEHOLDER_STATES:
        out["state"] = str(state).strip()
    if district and str(district).strip().lower() not in _PLACEHOLDER_STATES:
        out["city"] = str(district).strip()
    return out


def _entity_with_source(
    plan: PlannerPlan,
    key: str,
    loc: Optional[Location],
    default: str,
    *,
    user_query: str = "",
) -> tuple[str, str]:
    entities = plan.get("entities") or {}
    loc = loc or {}

    if key in {"state", "district"}:
        if key in entities:
            val = entities.get(key)
            if val is not None and str(val).strip() != "" and str(val).strip().lower() not in _PLACEHOLDER_STATES:
                return str(val).strip(), f"plan.entities.{key}"

    val = entities.get(key) if isinstance(entities, dict) else None
    if val and str(val).strip() and str(val).strip().lower() not in _PLACEHOLDER_STATES:
        return str(val).strip(), f"plan.entities.{key}"

    # A state from the planner with no district means the whole state ("all"):
    # never borrow a district from the thread location, which can be another
    # state's (e.g. the farmer's profile district).
    if key == "district":
        planner_state = str(entities.get("state") or "").strip().lower()
        if planner_state and planner_state not in _PLACEHOLDER_STATES:
            return default, "default_all_when_state_known"

    return default, "default"


class ResolvedToolEntities(NamedTuple):
    state: str
    district: str
    crop: str
    domains: list[str]
    state_source: str
    district_source: str
    crop_source: str
    domain_source: str


def _resolve_reviewer_location(
    plan: PlannerPlan,
    loc: Optional[Location],
    *,
    stage: str,
    user_query: str = "",
) -> ResolvedToolEntities:
    """Resolve state, district, crop, domain for reviewer/specialist tool calls."""
    trace_thread_location(
        f"{stage}_input",
        loc,
        plan_entities=plan.get("entities") or {},
        note="thread GPS place names are NOT used for reviewer/specialist tools",
    )

    if plan.get("is_greeting") or plan.get("reasoning") == "greeting":
        trace_resolution(
            stage,
            state="Not specified",
            state_source="greeting (no location)",
            district="all",
            district_source="greeting (no location)",
            crop="all",
            crop_source="greeting_short_circuit",
            domain="General",
            domain_source="greeting_short_circuit",
        )
        return ResolvedToolEntities(
            state="Not specified",
            district="all",
            crop="all",
            domains=[reviewer_upload_domain("General")],
            state_source="greeting (no location)",
            district_source="greeting (no location)",
            crop_source="greeting_short_circuit",
            domain_source="greeting_short_circuit",
        )

    loc = loc or {}
    state_name, state_source = _entity_with_source(plan, "state", loc, "Not specified", user_query=user_query)
    district, district_source = _entity_with_source(plan, "district", loc, "all", user_query=user_query)

    # Do not infer district from GPS reverse-geocoded city — plan.entities only.
    # if district in {"", "Not specified", "unknown"} and has_gps_coordinates(loc) and loc.get("city"):
    #     district = str(loc["city"])
    #     district_source = "location.city (gps_reverse_geocode)"
    if district in {"", "Not specified", "unknown"} and state_name.lower() not in {
        "",
        "not specified",
        "unknown",
        "all",
        "none",
    }:
        district = "all"
        district_source = "default_all_when_state_known"

    crop, crop_source = _entity_with_source(plan, "crop", loc, "General")
    # Get all domains from plan, not just the first one
    domains_list = plan.get("domains") or [plan.get("domain") or "General"]
    # Normalize each domain for reviewer upload and deduplicate while preserving order
    seen = set()
    domains = []
    for d in domains_list:
        normalized = reviewer_upload_domain(d)
        if normalized not in seen:
            seen.add(normalized)
            domains.append(normalized)
    domain_source = "plan.domains (all)"

    trace_resolution(
        stage,
        state=state_name,
        state_source=state_source,
        district=district,
        district_source=district_source,
        crop=crop,
        crop_source=crop_source,
        domain=domains,
        domain_source=domain_source,
        latitude=None,
        longitude=None,
        lat_long_source="unset (GPS disabled; geocode from plan.entities later)",
    )
    return ResolvedToolEntities(
        state=state_name,
        district=district,
        crop=crop,
        domains=domains,
        state_source=state_source,
        district_source=district_source,
        crop_source=crop_source,
        domain_source=domain_source,
    )


def _is_agri(plan: PlannerPlan) -> bool:
    """The planner's agriculture decision. Greetings are not agriculture questions.

    A plan without a decision counts as agriculture, as in the planner's own defaults.
    """
    return plan.get("is_agriculture_related") is not False and not plan.get("is_greeting")


def _apply_reviewer_identity_args(
    reviewer_args: dict[str, Any],
    *,
    question_source: str | None,
    thread_id: str | None = None,
    user_id: str | None = None,
    message_id: str | None = None,
) -> None:
    if thread_id and str(thread_id).strip():
        reviewer_args["thread_id"] = str(thread_id).strip()

    src = (question_source or "").strip().upper()
    if src != "AJRASAKHA":
        return

    missing: list[str] = []
    if user_id and re.fullmatch(r"[0-9a-fA-F]{24}", str(user_id).strip()):
        reviewer_args["user_id"] = str(user_id).strip()
    else:
        missing.append("user_id")
    if message_id and str(message_id).strip():
        reviewer_args["message_id"] = str(message_id).strip()
    else:
        missing.append("message_id")
    if missing:
        logger.warning(
            "AJRASAKHA reviewer upload missing identity fields: %s",
            ", ".join(missing),
        )


def build_reviewer_upload_calls(
    plan: PlannerPlan,
    user_query: str,
    location: Optional[Location],
    *,
    location_tool_name: str | None = None,
    reviewer_tool_name: str,
    question_source: str | None = None,
    thread_id: str | None = None,
    user_id: str | None = None,
    message_id: str | None = None,
    resolved: ResolvedToolEntities | None = None,
) -> list[dict[str, Any]]:
    """Build the reviewer upload using the planner's location."""
    if not (question_source and str(question_source).strip()):
        question_source = resolve_question_source(None)

    calls: list[dict[str, Any]] = []
    loc = location or {}
    if resolved is None:
        resolved = _resolve_reviewer_location(plan, loc, stage="reviewer_upload", user_query=user_query)
    state_name = resolved.state
    district = resolved.district
    crop = MULTIPLE_CROPS_LABEL if plan.get("is_multiple_crops") else resolved.crop
    domains = resolved.domains
    reviewer_question = (plan.get("rephrased_query") or "").strip() or user_query

    # Do not call location_information_tool with thread GPS coordinates.
    # if _needs_location_resolve(loc):
    #     calls.append({
    #         "name": location_tool_name,
    #         "args": {"latitude": loc["latitude"], "longitude": loc["longitude"]},
    #         ...
    #     })

    if question_source and str(question_source).strip():
        # Used on the non-agriculture path, which searches nothing.
        tools_used: list[str] = []
        reviewer_args: dict[str, Any] = {
            "question": reviewer_question,
            "state_name": state_name,
            "crop": crop,
            "details": {
                "state": state_name,
                "district": district,
                "crop": crop,
                "season": "General",
                "domain": domains,
                "tools_used": tools_used,
            },
            "source": str(question_source).strip(),
            "is_agri": _is_agri(plan),
        }
        _apply_reviewer_identity_args(
            reviewer_args,
            question_source=question_source,
            thread_id=thread_id,
            user_id=user_id,
            message_id=message_id,
        )
        trace_resolution(
            "reviewer_upload_args",
            state=state_name,
            state_source=resolved.state_source,
            district=district,
            district_source=resolved.district_source,
            crop=crop,
            crop_source=resolved.crop_source,
            domain=domains,
            domain_source=resolved.domain_source,
            question=reviewer_question[:200],
            reviewer_args=reviewer_args,
        )
        calls.append({
            "name": reviewer_tool_name,
            "args": reviewer_args,
            "id": _new_tool_call_id(),
            "type": "tool_call",
        })
    else:
        logger.warning(
            "Skipping %s: configurable.question_source not set",
            reviewer_tool_name,
        )
    return calls


async def build_reviewer_upload_with_tools_used(
    plan: PlannerPlan,
    user_query: str,
    location: Optional[Location],
    tools_used: list[str],
    *,
    question_source: str | None = None,
    thread_id: str | None = None,
    user_id: str | None = None,
    message_id: str | None = None,
    resolved: ResolvedToolEntities | None = None,
) -> list[dict[str, Any]]:
    """Build reviewer upload call with computed tools_used."""
    reviewer_tool = await get_reviewer_tool()
    if not reviewer_tool:
        return []
    if not question_source:
        question_source = resolve_question_source(None)
    
    loc = location or {}
    if resolved is None:
        resolved = _resolve_reviewer_location(plan, loc, stage="reviewer_upload_with_tools_used", user_query=user_query)
    
    state_name = resolved.state
    district = resolved.district
    crop = MULTIPLE_CROPS_LABEL if plan.get("is_multiple_crops") else resolved.crop
    domains = resolved.domains
    reviewer_question = (plan.get("rephrased_query") or "").strip() or user_query

    if not (question_source and str(question_source).strip()):
        return []

    reviewer_args: dict[str, Any] = {
        "question": reviewer_question,
        "state_name": state_name,
        "crop": crop,
        "details": {
            "state": state_name,
            "district": district,
            "crop": crop,
            "season": "General",
            "domain": domains,
            "tools_used": tools_used,
        },
        "source": str(question_source).strip(),
        "is_agri": _is_agri(plan),
    }
    _apply_reviewer_identity_args(
        reviewer_args,
        question_source=question_source,
        thread_id=thread_id,
        user_id=user_id,
        message_id=message_id,
    )

    trace_resolution(
        "reviewer_upload_with_tools_used",
        state=state_name,
        state_source=resolved.state_source,
        district=district,
        district_source=resolved.district_source,
        crop=crop,
        crop_source=resolved.crop_source,
        domain=domains,
        domain_source=resolved.domain_source,
        tools_used=tools_used,
        question=reviewer_question[:200],
    )
    
    return [{
        "name": reviewer_tool.name,
        "args": reviewer_args,
        "id": _new_tool_call_id(),
        "type": "tool_call",
    }]


def _reviewer_upload_error(tool_messages: list[BaseMessage]) -> str | None:
    """The upload's error, or None. The tool reports API errors in a normal result."""
    results = [msg for msg in tool_messages if isinstance(msg, ToolMessage)]
    if not results:
        return "no tool result"
    for msg in results:
        text = _message_to_text(msg)
        if msg.status == "error":
            return text or "tool error"
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            continue
        if isinstance(data, dict) and data.get("status") == "error":
            return f"{data.get('status_code')}: {data.get('message')}"
    return None


def _log_reviewer_upload(
    args: dict[str, Any], tool_messages: list[BaseMessage], started: float
) -> None:
    error = _reviewer_upload_error(tool_messages)
    details = args.get("details") or {}
    log_event(
        logger,
        "reviewer.upload_failed" if error else "reviewer.uploaded",
        level=logging.ERROR if error else logging.INFO,
        duration_ms=round((time.monotonic() - started) * 1000),
        state=args.get("state_name"),
        district=details.get("district"),
        crop=args.get("crop"),
        domain=details.get("domain"),
        source=args.get("source"),
        is_agri=args.get("is_agri"),
        error=error,
    )


def reviewer_direct_answer(tool_messages: list[BaseMessage]) -> Optional[str]:
    for msg in tool_messages:
        name = getattr(msg, "name", "") or ""
        if "upload_question" not in name.lower():
            continue
        raw = _message_to_text(msg)
        if not raw:
            continue
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            continue
        if not isinstance(data, dict):
            continue
        answer = data.get("answer_text") or data.get("answer")
        if isinstance(answer, str) and len(answer.strip()) > 20:
            return answer.strip()
    return None


async def upload_reviewer_only_node(
    state: AjraSakhaState,
    config: RunnableConfig,
) -> dict:
    """Non-ag path: reviewer upload only; ignore answer_text (empty_gdb follows)."""
    plan = state.get("plan")
    if not plan or not plan.get("is_complete", True):
        return {}
    if plan.get("is_agriculture_related") is not False:
        logger.warning("upload_reviewer_only_node called but is_agriculture_related is not false")
        return {}

    messages = state.get("messages") or []
    user_query = _last_human_text(messages)
    loc = state.get("location")

    reviewer_tool = await get_reviewer_tool()
    if not reviewer_tool:
        return {}
    question_source = resolve_question_source(config)
    thread_id = resolve_thread_id(config)
    user_id = resolve_user_id(config)
    message_id = resolve_message_id(config)
    tool_calls = build_reviewer_upload_calls(
        plan,
        user_query,
        loc,
        reviewer_tool_name=reviewer_tool.name,
        question_source=question_source,
        thread_id=thread_id,
        user_id=user_id,
        message_id=message_id,
    )
    if not tool_calls:
        return {}

    tool_node = await get_main_tool_node()
    ai_msg = AIMessage(content="", tool_calls=tool_calls)
    exec_state = {**state, "messages": list(messages) + [ai_msg]}
    merged_configurable = dict((config.get("configurable") or {}))
    merged_configurable["location"] = _plan_only_location(plan)
    enriched = patch_config(config, configurable=merged_configurable)

    started = time.monotonic()
    result = await tool_node.ainvoke(exec_state, config=enriched)
    new_msgs = result.get("messages") or []
    merged_loc = result.get("location") or loc
    _log_reviewer_upload(tool_calls[0]["args"], new_msgs, started)
    return {"messages": [ai_msg] + new_msgs, "location": merged_loc}


def _golden_audit_from_messages(messages: list[BaseMessage]) -> Optional[dict]:
    data = _latest_turn_gdb_payload(messages)
    if not data:
        return None
    audit = data.get("classification_audit")
    if isinstance(audit, dict):
        return audit
    return None


def _latest_turn_gdb_payload(messages: list[BaseMessage]) -> Optional[dict]:
    """Parse gdb ToolMessage JSON from the current turn (after last HumanMessage)."""
    last_human_idx = -1
    for i in range(len(messages) - 1, -1, -1):
        if isinstance(messages[i], HumanMessage):
            last_human_idx = i
            break
    if last_human_idx < 0:
        return None
    for i in range(len(messages) - 1, last_human_idx, -1):
        msg = messages[i]
        if isinstance(msg, ToolMessage) and getattr(msg, "name", None) == "gdb":
            text = _message_to_text(msg)
            if not text or text.upper() in _GDB_EMPTY_SENTINELS:
                return None
            try:
                data = json.loads(text)
                if isinstance(data, dict):
                    return data
            except (json.JSONDecodeError, TypeError):
                return None
    return None


def _gdb_has_usable_data(messages: list[BaseMessage]) -> bool:
    """True when GDB has an exact or similar pair with a non-empty expert answer."""
    data = _latest_turn_gdb_payload(messages)
    if not data:
        return False
    return gdb_has_usable_answers(data)


def build_gdb_call(plan: PlannerPlan, user_query: str, resolved: ResolvedToolEntities) -> dict[str, Any]:
    """The one knowledge base search for this turn."""
    question = (
        (plan.get("rephrased_query") or "").strip()
        or (plan.get("original_query_en") or "").strip()
        or user_query
    )
    unknown = {"general", "not specified", "none", "null", "all"}
    coords = plan.get("profile_coordinates") or {}
    return {
        "name": "gdb",
        "args": {
            "rephrased_query": question,
            "crop": "all" if resolved.crop.lower() in unknown else resolved.crop,
            "state": "all" if resolved.state.lower() in unknown else resolved.state,
            "latitude": coords.get("latitude"),
            "longitude": coords.get("longitude"),
            "address": None,
        },
        "id": _new_tool_call_id(),
        "type": "tool_call",
    }


async def _run_tool_calls(
    calls: list[dict[str, Any]],
    state: AjraSakhaState,
    config: RunnableConfig,
    history: list[BaseMessage],
    plan: PlannerPlan,
) -> list[BaseMessage]:
    """Run tool calls; returns the calling AIMessage followed by the results."""
    ai_msg = AIMessage(content="", tool_calls=calls)
    configurable = dict(config.get("configurable") or {})
    configurable["location"] = _plan_only_location(plan)
    tool_node = await get_main_tool_node()
    result = await tool_node.ainvoke(
        {**state, "messages": history + [ai_msg]},
        config=patch_config(config, configurable=configurable),
    )
    return [ai_msg] + (result.get("messages") or [])


async def execute_plan_node(
    state: AjraSakhaState,
    config: RunnableConfig,
) -> dict:
    """Search the knowledge base, then upload the question to the reviewer system.

    Greetings skip the search but are still uploaded, as before.
    """
    plan = state.get("plan")
    if not plan or not plan.get("is_complete", True):
        return {}

    messages = list(state.get("messages") or [])
    user_query = _last_human_text(messages)
    loc = state.get("location")
    resolved = _resolve_reviewer_location(plan, loc or {}, stage="retrieval", user_query=user_query)

    new_msgs: list[BaseMessage] = []
    if not plan.get("is_greeting"):
        new_msgs = await _run_tool_calls(
            [build_gdb_call(plan, user_query, resolved)], state, config, messages, plan
        )

    out: dict = {"location": loc}
    reviewer_calls = await build_reviewer_upload_with_tools_used(
        plan,
        user_query,
        loc,
        tools_used=["knowledge_base"] if _gdb_has_usable_data(messages + new_msgs) else [],
        question_source=resolve_question_source(config),
        thread_id=resolve_thread_id(config),
        user_id=resolve_user_id(config),
        message_id=resolve_message_id(config),
        resolved=resolved,
    )
    if reviewer_calls:
        started = time.monotonic()
        uploaded = await _run_tool_calls(reviewer_calls, state, config, messages + new_msgs, plan)
        _log_reviewer_upload(reviewer_calls[0]["args"], uploaded, started)
        new_msgs += uploaded
        direct = reviewer_direct_answer(uploaded)
        if direct and text_matches_user_language(direct, user_query):
            log_event(logger, "reviewer.direct_answer", chars=len(direct))
            return {
                "messages": [AIMessage(content=direct)],
                "location": loc,
                "plan": {**plan, "skip_synthesize": True},
            }

    out["messages"] = new_msgs
    audit = _golden_audit_from_messages(messages + new_msgs)
    if audit:
        out["golden_retrieval_audit"] = audit
    return out


def route_after_execute(state: AjraSakhaState) -> str:
    plan = state.get("plan") or {}
    if plan.get("skip_synthesize"):
        return "translate_answer"
    if plan.get("is_greeting") or plan.get("reasoning") == "greeting":
        return "assemble_answer_body"
    if _gdb_has_usable_data(state.get("messages") or []):
        return "assemble_answer_body"
    return "empty_gdb_reply"
