"""Planner orchestrator node — structured routing without answering the farmer.

Flow:
  1. Take input query
  2. LLM picks domain from domains.py ALLOWED_DOMAINS (latest message)
  3. Derive tool flags from domain; resolve state (latest + GPS)
  4. JSON-backed domain crop policy -> deterministic or conditional crop decision
  5. Completeness check -> clarify or execute
"""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Optional

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from langchain_core.runnables import RunnableConfig, patch_config
from openai import APIConnectionError, APIStatusError, APITimeoutError
from pydantic import BaseModel, Field, field_validator

from ajrasakha.agents.agent_logging import log_event
from ajrasakha.agents.ui_redirect import redirect_column
from ajrasakha.agents.config import PLANNER_MODEL, resolve_thread_id, resolve_user_id, get_minimax_chat_model
from ajrasakha.agents.thread_logging import (
    begin_conversation_turn,
    end_conversation_turn,
)
from ajrasakha.agents.thread_trace import trace_event
from ajrasakha.agents.crop_requirement import (
    CropRequirementDecision,
    is_crop_specific_question,
)
from ajrasakha.agents.domains import (
    domain_crop_requirement_mode,
    apply_tool_flags_from_domains,
    get_domain_crop_policy,
    legacy_domain_requires_crop,
    normalize_domain,
)
from ajrasakha.agents.language import _llm_detect_language, detect_script_language, resolve_planner_language_pair
from ajrasakha.agents.translation_catalog import (
    OFFICIAL_LANGUAGES,
    get_catalog,
    get_crop_follow_up,
    language_pair_from_plan,
    needs_translation,
)
from ajrasakha.agents.location_context import (
    gps_state_from_location,
    latest_human_text,
)
from ajrasakha.agents.plan_executor import ENABLE_CHEMICAL_CHECKER
from ajrasakha.agents.llm_trace import trace_llm_request, trace_llm_response
from ajrasakha.agents.resolution_trace import trace_resolution, trace_thread_location
from ajrasakha.agents.planner_rules import (
    apply_crop_one_shot_fallback,
    apply_non_agriculture_gate,
    apply_planner_completeness_rules,
    PROFILE_LOCATION_MESSAGES,
    ask_to_change_profile_location,
    is_weather_or_mandi_plan,
    classify_follow_up_heuristic,
    crop_slot_satisfied,
    format_conversation_for_planner,
    format_last_queries_for_rephrasing,
    is_crop_clarify_turn,
    is_standalone_clarification_reply,
    location_follow_up_for_plan,
    merge_clarification_reply_into_query,
    format_prev_plan_context,
    is_explicit_all_crop_request,
    merge_entities_from_rephrased_query,
    normalize_crop_value,
    is_crop_output_question,
)
from ajrasakha.agents.prompts import PLANNER_SYSTEM_PROMPT
from ajrasakha.agents.state import (
    TRANSLATE_PATH_EMPTY_GDB,
    AjraSakhaState,
    PlannerEntities,
    PlannerPlan,
)
from ajrasakha.agents.user_location import (
    load_user_location,
    DEFAULT_LOCATION,
    maybe_persist_rephrased_query,
    maybe_persist_resolved_location,
)

logger = logging.getLogger(__name__)

_GREETING_RE = re.compile(
    r"^(hi|hello|hey|namaste|namaskar|namaskaram|vanakkam|pranam|ram\s*ram|radhe\s*radhe|sat\s*sri\s*akal|sasriakal|kem\s*cho|khamma\s*ghani|jai\s*hind|jai\s*shri\s*ram|thanks|thank you|bye|good\s*(morning|evening|night)|"
    r"how are you|kaise ho|kya haal)[\s!.?]*$",
    re.IGNORECASE,
)


class PlannerEntitiesOutput(BaseModel):
    # MiniMax tool calls sometimes encode an absent value as {}.
    @field_validator("crop", "state", "district", mode="before")
    @classmethod
    def normalize_empty_text(cls, value: object) -> object:
        return None if value == {} else value

    @field_validator("chemicals", "places", mode="before")
    @classmethod
    def normalize_empty_list(cls, value: object) -> object:
        return [] if value == {} else value

    crop: Optional[str] = None
    state: Optional[str] = None
    district: Optional[str] = None
    chemicals: list[str] = Field(default_factory=list)
    places: list[str] = Field(
        default_factory=list,
        description=(
            "Every place name the current message mentions (state, district, city, town, "
            "block, or village), in English (Latin) script: transliterate names written "
            "in another script (e.g. खरड़ -> Kharar). Empty when it names none."
        ),
    )


class PlannerOutput(BaseModel):
    @field_validator(
        "follow_up_question", "follow_up_type", "main_question", "reasoning", mode="before"
    )
    @classmethod
    def normalize_empty_optional_text(cls, value: object) -> object:
        # MiniMax tool calls sometimes encode an absent optional string as {}.
        if isinstance(value, dict) and not value:
            return None
        return value

    @field_validator("missing_info", mode="before")
    @classmethod
    def normalize_empty_missing_info(cls, value: object) -> object:
        return [] if value == {} else value

    domains: list[str] = Field(
        default_factory=lambda: ["General"],
        description=(
            "1-3 values from ALLOWED_DOMAINS in ajrasakha.agents.domains "
            "(most relevant first)."
        ),
        min_length=1,
        max_length=3,
    )
    is_greeting: bool = Field(
        default=False,
        description="True if the farmer's message is ONLY a greeting, salutation, or courtesy (like hi, hello, namaste, ram ram, sat sri akal, thanks, bye). False if there is any agricultural query or farming context."
    )
    weather: bool = False
    mandi: bool = False
    soil: bool = False
    schemes: bool = False
    chemical_checker: bool = False
    knowledge_base: bool = False
    is_agriculture_related: bool = Field(
        default=True,
        description=(
            "False when the farmer's primary intent is NOT agriculture/farming "
            "(e.g. making money, buying a bike, personal finance). "
            "False even if weather or schemes are mentioned in passing alongside off-topic goals. "
            "True for weather, mandi, crop/pest/fertilizer, soil, and farming government schemes."
        ),
    )
    is_complete: bool = True
    missing_info: list[str] = Field(default_factory=list)
    follow_up_question: Optional[str] = None
    reasoning: Optional[str] = None
    entities: PlannerEntitiesOutput = Field(default_factory=PlannerEntitiesOutput)
    is_follow_up: bool = Field(
        default=False,
        description=(
            "True when the farmer's latest message is a transformation request on the previous AI answer "
            "(language change, format change, detail request, simplification, tone change, rephrase, "
            "or the previous question for a place, e.g. 'what about in Jammu?'). "
            "The answer can be generated from the previous AI message alone — no new tool calls. "
            "False for any new substantive question or when new data is required."
        ),
    )
    follow_up_type: Optional[str] = Field(
        default=None,
        description=(
            "When is_follow_up is true, classify the request: "
            "'language_change' (translate/repeat in another language), "
            "'format_change' (bullets, short, paragraph, table), "
            "'detail_request' (explain more, elaborate, details), "
            "'simplify' (simpler words, easier explanation), "
            "'tone_change' (for beginner, for expert, polite), "
            "'rephrase' (reword, rewrite, same meaning), "
            "'location_change' (the previous question for a place, e.g. 'what about in Jammu?')."
        ),
    )
    main_question: Optional[str] = Field(
        default=None,
        description=(
            "When is_follow_up is true, copy verbatim the previous turn's rephrased_query "
            "so the follow-up node sees the underlying question that was answered before. "
            "If unclear, leave null."
        ),
    )
    is_new_question: bool = Field(
        default=False,
        description=(
            "Only relevant when the server asked the farmer for a missing location or crop. "
            "True when the latest message does NOT answer that request but asks a new, different "
            "question (e.g. we asked for the state and the farmer asked about another crop or "
            "problem), in any language or script. False when the message supplies the location "
            "or crop, says it does not know, or says any crop is fine. False on all other turns."
        ),
    )
    is_multiple_crops: bool = Field(
        default=False,
        description=(
            "True when the farmer names two or more specific crops for the question "
            "(e.g. 'wheat and mustard'), in any language or script. False for a single crop "
            "and for crop categories or non-specific scopes such as 'vegetables', "
            "'rabi crops', 'all crops', or 'any crop'."
        ),
    )
    has_inappropriate_content: bool = Field(
        default=False,
        description=(
            "True if the farmer's message contains abusive, profane, offensive, or inappropriate language. "
            "Check carefully for swear words, slurs, vulgar terms, or disrespectful language in ANY language "
            "(English, Hindi, or any other Indian language). "
            "If ANY inappropriate content is detected, set this to true."
        ),
    )
    original_query_en: Optional[str] = Field(
        None,
        description=(
            "Literal English translation of the farmer's latest message. If already English, copy verbatim. "
            "Never substitute crop/disease/pest/place names (e.g. keep 'bauna disease', not 'blast disease'). "
            "Transliterate unknown local terms; do not guess standard names."
        ),
    )
    rephrased_query: Optional[str] = Field(
        None,
        description=(
            "Same meaning as original_query_en with ONLY spelling, grammar, or word-order fixes. "
            "Do NOT add facts, swap agricultural terms, or 'improve' disease/pest/crop names. "
            "No search extensions or paraphrase."
        ),
    )
    vocal_language: str = Field(
        default="English",
        description=f"Spoken language the farmer uses. One of: {', '.join(OFFICIAL_LANGUAGES)}",
    )
    script_language: str = Field(
        default="English",
        description=(
            "Writing system / alphabet of the farmer's message. One of OFFICIAL_LANGUAGES. "
            "Latin/Roman letters for any Indian language → English (e.g. Romanized Telugu "
            "'Barli pantalo aafids ni ela...' → script_language=English, vocal_language=Telugu). "
            "Native Unicode script → same language name as vocal (e.g. both Telugu for Telugu script)."
        ),
    )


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


def _last_human_message(messages: list[BaseMessage]) -> HumanMessage | None:
    for msg in reversed(messages):
        if isinstance(msg, HumanMessage):
            return msg
    return None


def is_greeting_message(text: str) -> bool:
    t = (text or "").strip()
    if not t or len(t) > 80:
        return False
    return bool(_GREETING_RE.match(t))


def _compute_tools_used_from_output(output: PlannerOutput) -> list[str]:
    """Compute tools_used list from PlannerOutput flags."""
    if output.is_agriculture_related is False:
        return []
    
    tools: list[str] = []
    if output.knowledge_base:
        tools.append("knowledge_base")
    if output.weather:
        tools.append("weather")
    if output.mandi:
        tools.append("mandi")
    if output.soil:
        tools.append("soil")
    if output.schemes:
        tools.append("schemes")
    if output.chemical_checker:
        tools.append("chemical_checker")
    
    return tools


def planner_output_to_plan(output: PlannerOutput) -> PlannerPlan:
    entities: PlannerEntities = {}
    if output.entities.crop:
        entities["crop"] = output.entities.crop
    if output.entities.state:
        entities["state"] = output.entities.state
    if output.entities.district:
        entities["district"] = output.entities.district
    if output.entities.chemicals:
        entities["chemicals"] = list(output.entities.chemicals)

    raw_domains = list(output.domains or []) or ["General"]
    normalized_domains: list[str] = []
    seen: set[str] = set()
    for d in raw_domains:
        nd = normalize_domain(d)
        if nd in seen:
            continue
        seen.add(nd)
        normalized_domains.append(nd)
        if len(normalized_domains) >= 3:
            break
    if not normalized_domains:
        normalized_domains = ["General"]

    return {
        "domain": normalized_domains[0],  # Backward-compatible single-domain view
        "domains": normalized_domains,
        "weather": output.weather,
        "mandi": output.mandi,
        "soil": output.soil,
        "schemes": output.schemes,
        "chemical_checker": output.chemical_checker,
        "knowledge_base": output.knowledge_base,
        "is_agriculture_related": output.is_agriculture_related,
        "is_greeting": output.is_greeting,
        "is_complete": output.is_complete,
        "missing_info": list(output.missing_info),
        "follow_up_question": output.follow_up_question,
        "reasoning": output.reasoning,
        "entities": entities,
        "skip_synthesize": False,
        "rephrased_query": output.rephrased_query,
        "original_query_en": output.original_query_en,
        "vocal_language": output.vocal_language,
        "script_language": output.script_language,
        "translate_path": None,
        "expert_queue": False,
        "tools_used": _compute_tools_used_from_output(output),
        "is_follow_up": bool(output.is_follow_up),
        "follow_up_type": output.follow_up_type,
        "main_question": output.main_question,
        "is_multiple_crops": bool(output.is_multiple_crops),
        "places": [p.strip() for p in output.entities.places if p and p.strip()],
        "has_inappropriate_content": output.has_inappropriate_content,
    }


def _default_plan_for_agriculture(user_query: Optional[str] = None) -> PlannerPlan:
    return {
        "domain": "General",
        "domains": ["General"],
        "weather": False,
        "mandi": False,
        "soil": False,
        "schemes": False,
        "chemical_checker": False,
        "knowledge_base": True,
        "is_agriculture_related": True,
        "is_greeting": False,
        "is_complete": True,
        "missing_info": [],
        "follow_up_question": None,
        "reasoning": "fallback_default",
        "entities": {},
        "skip_synthesize": False,
        "rephrased_query": user_query,
        "original_query_en": user_query,
        "vocal_language": "English",
        "script_language": "English",
        "translate_path": None,
        "expert_queue": False,
        "tools_used": ["knowledge_base"],
        "is_follow_up": False,
        "follow_up_type": None,
        "main_question": None,
    }


def _repeat_unanswered_question(prev_plan: PlannerPlan, plan: PlannerPlan) -> PlannerPlan:
    """The previous turn's plan, in the language and location of the latest message."""
    repeated: PlannerPlan = {**prev_plan}
    for key in (
        "vocal_language",
        "script_language",
        "profile_location_prefix",
        "profile_coordinates",
        "location_from_profile",
    ):
        if key in plan:
            repeated[key] = plan[key]
        else:
            repeated.pop(key, None)
    location = {k: (plan.get("entities") or {}).get(k) for k in ("state", "district")}
    repeated["entities"] = {**(prev_plan.get("entities") or {}), **location}
    repeated["translate_path"] = None
    repeated["is_follow_up"] = False
    repeated["follow_up_type"] = None
    repeated["reasoning"] = "follow-up to an unanswered question; searching it again"
    return repeated


def _planner_invoke_config(config: RunnableConfig) -> RunnableConfig:
    """Strip thread location from config so the planner LLM never sees coordinates."""
    configurable = dict((config.get("configurable") or {}))
    configurable.pop("location", None)
    return patch_config(config, configurable=configurable)


async def _apply_domain_and_crop_async(
    plan: PlannerPlan,
    messages: list[BaseMessage],
    *,
    crop_prefilled: Optional[str],
    config: RunnableConfig,
    prev_plan: Optional[PlannerPlan] = None,
) -> tuple[PlannerPlan, str, bool]:
    """Normalize domains, derive flags, apply CROP_ALL / CROP_REQUIRED crop rules."""
    domains_raw = plan.get("domains") or [plan.get("domain") or "General"]
    domains: list[str] = []
    seen: set[str] = set()
    for d in domains_raw:
        nd = normalize_domain(d)
        if nd in seen:
            continue
        seen.add(nd)
        domains.append(nd)
        if len(domains) >= 3:
            break
    if not domains:
        domains = ["General"]

    plan["domains"] = domains
    plan["domain"] = domains[0]

    # Preserve the LLM's explicit weather decision - the domain-based flag
    # derivation should NOT override it. The LLM is the source of truth for
    # whether live weather data is actually required.
    llm_weather = plan.get("weather")
    plan.update(apply_tool_flags_from_domains(domains))
    if llm_weather is not None:
        plan["weather"] = llm_weather
    if ENABLE_CHEMICAL_CHECKER and plan.get("chemical_checker", False):
        plan["chemical_checker"] = True
    else:
        plan["chemical_checker"] = False

    entities: PlannerEntities = dict(plan.get("entities") or {})
    if entities.get("crop"):
        entities["crop"] = normalize_crop_value(entities["crop"])
    user_text = latest_human_text(messages)
    question = plan.get("rephrased_query") or user_text
    original = plan.get("original_query_en") or user_text
    deterministic_crop_output = is_crop_output_question(question) or is_crop_output_question(user_text)
    deterministic_all_crop = is_explicit_all_crop_request(question) or is_explicit_all_crop_request(user_text)

    entities = apply_crop_one_shot_fallback(
        messages,
        entities,
        domains,
        prev_plan=prev_plan,
    )

    # The planner LLM is the only source of the crop name: it translates local
    # names and scripts (e.g. "గోధుమ" -> "Wheat") that no English regex can.
    crop = normalize_crop_value(crop_prefilled or entities.get("crop"))
    if deterministic_crop_output:
        # A crop-output question asks the system to recommend the crop. Any
        # crop entity inferred by the LLM (for example, "Kharif crops" or
        # "Sorghum") is not a farmer-provided input crop.
        entities["crop"] = "all"
        crop_required = False
        crop_requirement_source = "deterministic_crop_output_requested"
    elif deterministic_all_crop:
        # An explicit clarification such as "any general crop" is a resolved
        # user decision to use the canonical all-crops scope.
        entities["crop"] = "all"
        crop_required = False
        crop_requirement_source = "deterministic_all_crop_requested"
    elif plan.get("is_multiple_crops"):
        # Two or more named crops satisfy the crop requirement, so the farmer
        # is not asked again. Retrieval searches all crops; the reviewer
        # upload labels the question "Multiple Crops".
        entities["crop"] = "all"
        crop_required = False
        crop_requirement_source = "multiple_crops"
    elif (
        is_crop_clarify_turn(messages, prev_plan=prev_plan)
        and latest_human_text(messages).strip()
        and not crop_slot_satisfied(crop)
    ):
        # A non-empty answer to an already-asked crop clarification that does
        # not name a specific crop uses MongoDB's canonical all-crops value, so
        # the farmer is not asked twice. Initial missing-crop turns still go
        # through domain policy.
        entities["crop"] = "all"
        crop_required = False
        crop_requirement_source = "crop_clarification_default_all"
    elif crop_slot_satisfied(crop):
        # Preserve the pre-existing crop-present behavior. The new JSON/LLM
        # decision path is intentionally only for turns without a crop name.
        if any(legacy_domain_requires_crop(domain) for domain in domains):
            entities["crop"] = crop[0].upper() + crop[1:].lower()
            crop_requirement_source = "existing_crop"
        else:
            entities["crop"] = "all"
            crop_requirement_source = "legacy_domain_crop_all"
        crop_required = False
    else:
        always_domains = [
            domain
            for domain in domains
            if domain_crop_requirement_mode(domain) == "always_required"
        ]
        conditional_domains = [
            domain
            for domain in domains
            if domain_crop_requirement_mode(domain) == "conditional"
        ]

        async def classify_domain(domain: str) -> CropRequirementDecision:
            policy = get_domain_crop_policy(domain)
            additional = policy.get("additional_remarks") or {}
            additional_text = "; ".join(
                f"{key}: {value}" for key, value in additional.items()
            )
            return await is_crop_specific_question(
                question,
                original,
                domain,
                config=config,
                domain_description=policy.get("description", ""),
                domain_remarks=policy.get("remarks", ""),
                additional_remarks=additional_text,
                default_crop_required=bool(policy.get("default_crop_required")),
                llm=get_minimax_chat_model(
                    max_tokens=512,
                    temperature=0,
                ),
                model_name=PLANNER_MODEL,
            )

        # Always-required domains retain their existing behavior unless the
        # classifier explicitly recognizes that the farmer is asking which
        # crop to grow. This prevents an always-required domain from turning
        # a crop recommendation into an unnecessary input-crop question.
        crop_required = bool(always_domains)
        crop_requirement_source = "always_required" if always_domains else "never_required"
        if always_domains:
            output_decision = await classify_domain(always_domains[0])
            if output_decision == "crop_output_requested":
                crop_required = False
                crop_requirement_source = "always_domain_crop_output_requested"
        elif conditional_domains:
            # Conditional domains are classified concurrently only when no
            # crop is available.
            conditional_results: list[CropRequirementDecision] = await asyncio.gather(
                *(classify_domain(domain) for domain in conditional_domains)
            )
            input_crop_required = any(
                decision == "input_crop_required"
                for decision in conditional_results
            )
            crop_output_requested = any(
                decision == "crop_output_requested"
                for decision in conditional_results
            )
            crop_required = input_crop_required
            crop_requirement_source = (
                "conditional_llm_required"
                if input_crop_required
                else "conditional_llm_crop_output_requested"
                if crop_output_requested
                else "conditional_llm_not_required"
            )

        if crop_required:
            # A required crop must be specific; the placeholder "all" is not
            # a crop name and must not silently satisfy the policy.
            entities.pop("crop", None)
        else:
            entities["crop"] = "all"

    plan["entities"] = entities
    plan["crop_required"] = crop_required
    plan["crop_requirement_source"] = crop_requirement_source
    crop_source = "crop_required_resolved" if not crop_required else "crop_required_pending"
    if entities.get("crop") == "all" and not crop_required:
        crop_source = "domain_crop_policy_not_required"
    trace_resolution(
        "planner_domain_crop",
        domain=domains[0],
        domain_source="plan.domains[0] (normalized)",
        crop=entities.get("crop"),
        crop_source=crop_source,
        crop_required=crop_required,
        domains=domains,
    )
    return plan, domains[0], crop_required


def _check_question_completeness(
    state_resolved: Optional[str],
    crop_resolved: Optional[str],
    crop_required: bool,
    plan: PlannerPlan,
) -> tuple[bool, list[str], Optional[str]]:
    """Deterministic completeness check — state from text/entities only, not device GPS."""
    script, vocal = language_pair_from_plan(plan)
    missing: list[str] = []
    follow_up: Optional[str] = None
    # Weather/mandi never ask for location: the agents get whatever places were named.
    has_state = bool(state_resolved) or is_weather_or_mandi_plan(plan)
    if not has_state:
        missing.append("location")
        follow_up = location_follow_up_for_plan(plan, script, vocal)
        trace_resolution(
            "planner_completeness",
            state=None,
            state_source="missing — will clarify",
            crop=crop_resolved,
            crop_source="entities" if crop_resolved else "unset",
            is_complete=False,
        )
        return False, missing, follow_up

    if crop_required and not crop_slot_satisfied(crop_resolved):
        missing.append("crop")
        follow_up = get_crop_follow_up(script, vocal)
        trace_resolution(
            "planner_completeness",
            state=state_resolved,
            state_source="entities",
            crop=crop_resolved,
            crop_source="missing — will clarify",
            is_complete=False,
        )
        return False, missing, follow_up

    trace_resolution(
        "planner_completeness",
        state=state_resolved,
        state_source="entities",
        crop=crop_resolved,
        crop_source="entities" if crop_resolved else "unset",
        is_complete=True,
    )
    return True, [], None


async def _translate_profile_location_message(plan: PlannerPlan, config: RunnableConfig) -> str:
    """The set/change-location message in the farmer's language (not in the fixed catalog)."""
    script, vocal = language_pair_from_plan(plan)
    if not needs_translation(script, vocal):
        return plan["follow_up_question"]
    from ajrasakha.agents.translate_answer import _translate_body

    return await _translate_body(plan["follow_up_question"], vocal, script, config)


async def planner_node(
    state: AjraSakhaState,
    config: RunnableConfig,
) -> dict:
    messages = state.get("messages") or []
    human = _last_human_message(messages)
    if human is None:
        return {"plan": _default_plan_for_agriculture(None)}

    user_text = _message_to_text(human)
    begin_conversation_turn(user_text)

    if is_greeting_message(user_text):
        prev_plan = state.get("plan") or {}
        prev_entities: PlannerEntities = dict(prev_plan.get("entities") or {})
        greeting_entities: PlannerEntities = {"crop": "all"}
        for key in ("state", "district"):
            if prev_entities.get(key):
                greeting_entities[key] = prev_entities[key]

        plan: PlannerPlan = {
            "domain": "General",
            "weather": False,
            "mandi": False,
            "soil": False,
            "schemes": False,
            "chemical_checker": False,
            "knowledge_base": False,
            "is_agriculture_related": False,
            "is_greeting": True,
            "is_complete": True,
            "missing_info": [],
            "follow_up_question": None,
            "reasoning": "greeting",
            "entities": greeting_entities,
            "skip_synthesize": False,
            "rephrased_query": user_text,
            "original_query_en": user_text,
            "vocal_language": "English",
            "script_language": "English",
            "translate_path": None,
            "expert_queue": False,
            "tools_used": [],
        }
        trace_thread_location(
            "planner_greeting_input",
            state.get("location"),
            plan_entities=plan.get("entities"),
            note="greeting short-circuit — thread GPS ignored for upload/tools",
        )
        trace_resolution(
            "planner_greeting",
            crop="all",
            crop_source="greeting_short_circuit",
            state=None,
            state_source="not_resolved (greeting skips entity merge; GPS not used)",
            district=None,
            district_source="not_resolved (greeting skips entity merge; GPS not used)",
            domain="General",
            domain_source="greeting_short_circuit",
        )
        return {"plan": plan}

    location = state.get("location")
    # Extract previous entities BEFORE LLM call so state can be carried forward
    prev_plan = state.get("plan") or {}
    # Always carry forward entities from previous turn for thread-level state persistence
    prev_entities: PlannerEntities = {}
    if prev_plan:
        prev_entities = dict(prev_plan.get("entities") or {})

    trace_thread_location(
        "planner_input",
        location,
        plan_entities=prev_entities or None,
        prev_plan_reasoning=prev_plan.get("reasoning"),
        prev_plan_complete=prev_plan.get("is_complete"),
    )

    clarification_query = merge_clarification_reply_into_query(prev_plan, user_text)
    previous_vocal_language = (prev_plan.get("vocal_language") or "").strip()
    previous_script_language = (prev_plan.get("script_language") or "").strip()
    preserve_clarification_language = bool(
        clarification_query
        and (previous_script_language, previous_vocal_language) in get_catalog()
    )

    llm_messages: list[BaseMessage] = [SystemMessage(content=PLANNER_SYSTEM_PROMPT)]
    conv_block = format_conversation_for_planner(messages) or user_text
    rephrasing_context = format_last_queries_for_rephrasing(messages)
    if clarification_query:
        rephrasing_context = (
            f"{rephrasing_context}\n"
            "SERVER-ASSEMBLED CLARIFICATION QUERY (canonical rephrasing input "
            "unless is_new_question=true):\n"
            f"{clarification_query}"
        )

    prev_plan_context = format_prev_plan_context(prev_plan)

    # Heuristic follow-up pre-check (only meaningful when there is a previous AI turn).
    heuristic_follow_up_type = classify_follow_up_heuristic(user_text)
    has_prev_ai_answer = any(isinstance(m, AIMessage) and not getattr(m, "tool_calls", None) for m in messages)
    heuristic_follow_up_active = bool(heuristic_follow_up_type) and has_prev_ai_answer
    trace_event(
        "planner_follow_up_heuristic",
        heuristic_type=heuristic_follow_up_type,
        heuristic_active=heuristic_follow_up_active,
        has_prev_ai_answer=has_prev_ai_answer,
        user_text=user_text[:160],
    )

    deterministic_context = ""
    if prev_plan_context:
        deterministic_context = f"{deterministic_context}\n{prev_plan_context}"
    if clarification_query:
        deterministic_context = (
            f"{deterministic_context}\n"
            "The server asked the farmer for a missing location/crop and assembled "
            "the following query from the previous question and the latest message. "
            "If the latest message answers that request, preserve the assembled "
            "query's intent and all facts when generating original_query_en and "
            "rephrased_query. If the latest message is instead a new, different "
            "question, set is_new_question=true, ignore the assembled query and the "
            "previous question, and translate/rephrase only the latest message:\n"
            f"{clarification_query}\n"
        )
    if heuristic_follow_up_active:
        deterministic_context = (
            f"{deterministic_context}\n"
            f"FOLLOW-UP HEURISTIC: server-side regex flagged this latest message "
            f"as follow_up_type='{heuristic_follow_up_type}' on the previous AI answer. "
            f"Treat is_follow_up=true with that follow_up_type unless the message "
            f"clearly introduces a new substantive question or new entities."
        )
    prev_rephrased = (prev_plan.get("rephrased_query") or "").strip() if prev_plan else ""
    human_content = (
        f"{deterministic_context}\n"
        f"Current farmer message (route using this):\n{user_text}\n\n"
        f"Recent farmer messages in thread:\n{conv_block}\n\n"
        f"--- LAST 5 QUERIES FOR REPHRASING (use ONLY for original_query_en and rephrased_query) ---\n"
        f"{rephrasing_context}\n"
        f"--- END REPHRASING CONTEXT ---\n\n"
        + (f"Previous turn's rephrased_query (use verbatim for main_question when is_follow_up=true):\n{prev_rephrased}\n\n"
           if prev_rephrased else "")
        + "Pick `domain` from the allowed list using the current farmer message only.\n"
        "Set `vocal_language` and `script_language` from the official language list.\n"
        "Leave `follow_up_question` empty when location/crop is missing — server uses the catalog.\n"
        "Set `is_follow_up=true` ONLY when the latest message is answerable from the previous AI answer alone\n"
        "(language change, format change, detail request, simplification, tone change, rephrase,\n"
        "or the previous question for a place, e.g. 'what about in Jammu?' -> follow_up_type='location_change').\n"
        "When `is_follow_up=true`, copy the previous turn's rephrased_query into `main_question` verbatim.\n"
        "Return the routing plan only."
    )
    llm_messages.append(HumanMessage(content=human_content))
    trace_llm_request(
        "planner",
        model=PLANNER_MODEL,
        messages=llm_messages,
        prev_plan_context=prev_plan_context or None,
    )

    try:
        planner_llm = get_minimax_chat_model()
        llm = planner_llm.with_structured_output(
            PlannerOutput, method="function_calling"
        )
        output = await llm.ainvoke(llm_messages, config=_planner_invoke_config(config))
        if output is None:
            # The model sometimes replies without the structured plan.
            logger.warning("Planner returned no plan — retrying once")
            output = await llm.ainvoke(llm_messages, config=_planner_invoke_config(config))
        if output is None:
            logger.warning("Planner returned no plan twice — using default knowledge_base plan")
            return {"plan": _default_plan_for_agriculture(user_text)}
        trace_llm_response(
            "planner",
            output=output,
            reasoning=output.reasoning,
            domains=output.domains,
            is_agriculture_related=output.is_agriculture_related,
            is_greeting=output.is_greeting,
            is_complete=output.is_complete,
            missing_info=output.missing_info,
            vocal_language=output.vocal_language,
            script_language=output.script_language,
        )

        plan = planner_output_to_plan(output)

        if clarification_query and output.is_new_question:
            # The farmer ignored our location/crop request and asked a new
            # question. Merging it would corrupt both queries, so plan this
            # turn as a fresh conversation: no previous query, routing,
            # language, entities, or clarification history.
            trace_event(
                "planner_clarification_skipped_new_question",
                previous_query=prev_plan.get("rephrased_query"),
                missing_info=prev_plan.get("missing_info"),
                new_question=user_text,
            )
            clarification_query = None
            preserve_clarification_language = False
            prev_plan = {}
            prev_entities = {}
            messages = [human]

        # The clarification query was supplied to the LLM before rephrasing.
        # Preserve it as the original input and fall back to it if the LLM
        # still returns only the short location/crop reply.
        if clarification_query:
            plan["original_query_en"] = clarification_query
            if is_standalone_clarification_reply(
                plan.get("rephrased_query"),
                user_text,
            ):
                plan["rephrased_query"] = clarification_query
            plan["is_follow_up"] = False
            plan["follow_up_type"] = None
            # A clarification reply is not a new intent. Preserve the previous
            # turn's routing context while completeness is recalculated below.
            for key in (
                "domain",
                "domains",
                "is_agriculture_related",
                "weather",
                "mandi",
                "soil",
                "schemes",
                "chemical_checker",
                "knowledge_base",
                "vocal_language",
                "script_language",
            ):
                if key in prev_plan:
                    plan[key] = prev_plan[key]
            if preserve_clarification_language:
                plan["vocal_language"] = previous_vocal_language
                plan["script_language"] = previous_script_language
            trace_event(
                "planner_clarification_query_assembled",
                previous_query=(
                    prev_plan.get("rephrased_query")
                    or prev_plan.get("original_query_en")
                ),
                clarification_reply=user_text,
                missing_info=prev_plan.get("missing_info"),
                assembled_query=clarification_query,
                llm_rephrased_query=plan.get("rephrased_query"),
            )

        if preserve_clarification_language:
            # A short answer to our location/crop question is data, not a new
            # language preference. The preceding block restores the prior pair;
            # do not immediately replace it by detecting the short reply alone.
            trace_event(
                "planner_clarification_language_preserved",
                vocal_language=plan.get("vocal_language"),
                script_language=plan.get("script_language"),
                clarification_reply=user_text,
            )
        else:
            # Use Unicode-based script detection first (before LLM detection).
            detected_script = detect_script_language(user_text)

            # Use LLM-based language detection for vocal_language with script context
            # to avoid incorrect inference from state/crop names.
            detected_vocal = _llm_detect_language(
                user_text,
                script_context=detected_script,
                llm=planner_llm,
            )
            vocal = _coerce_official_language(detected_vocal) or "English"

            if vocal != plan.get("vocal_language"):
                log_event(
                    logger,
                    "planner.language_corrected",
                    planned=plan.get("vocal_language"),
                    detected=vocal,
                )
            plan["vocal_language"] = vocal
            plan["script_language"] = detected_script

        if not plan.get("rephrased_query"):
            plan["rephrased_query"] = user_text
        if not plan.get("original_query_en"):
            plan["original_query_en"] = user_text

        configurable = config.get("configurable") or {}
        user_id = resolve_user_id(config) or configurable.get("phone_number")
        profile_location = load_user_location(user_id) if user_id else None
        stored_location = profile_location or dict(DEFAULT_LOCATION)
        location_sources: dict[str, str | None] = {}
        trace_event(
            "planner_user_location_lookup",
            user_id=user_id,
            stored_location=stored_location,
            configurable_user_id=(config.get("configurable") or {}).get("user_id"),
        )

        # Follow-up short-circuit: if the LLM (or the heuristic) flagged the latest
        # message as a transformation on the previous AI answer, route through the
        # follow-up node and skip entity re-resolution, completeness, and domain/crop.
        # The location is checked as for a fresh question: the farmer profile only,
        # never the previous turn's.
        if plan.get("is_follow_up"):
            if not plan.get("follow_up_type") and heuristic_follow_up_type:
                plan["follow_up_type"] = heuristic_follow_up_type
            if not plan.get("main_question") and prev_plan.get("rephrased_query"):
                plan["main_question"] = prev_plan.get("rephrased_query")
            plan["entities"] = {
                **{k: v for k, v in (prev_entities or {}).items() if k not in ("state", "district")},
                "state": (stored_location or {}).get("state"),
                "district": (stored_location or {}).get("district"),
            }
            plan["is_complete"] = True
            plan["missing_info"] = []
            plan["follow_up_question"] = None
            for flag in ("weather", "mandi", "soil", "schemes", "chemical_checker", "knowledge_base"):
                plan[flag] = False
            plan["domain"] = "General"
            plan["domains"] = ["General"]
            plan["is_agriculture_related"] = True
            plan["tools_used"] = []
            plan["reasoning"] = (plan.get("reasoning") or "") + f"; follow_up={plan.get('follow_up_type') or heuristic_follow_up_type}"
            plan = ask_to_change_profile_location(plan, stored_location)
            if plan.get("follow_up_question") in PROFILE_LOCATION_MESSAGES:
                # Not a follow-up any more: the clarify node sends the message.
                plan["is_follow_up"] = False
                plan["follow_up_question"] = await _translate_profile_location_message(
                    plan, config
                )
            elif prev_plan.get("translate_path") == TRANSLATE_PATH_EMPTY_GDB:
                # The previous reply was only the expert-queue message, so there is no
                # answer to transform. Search the previous question again: the farmer gets
                # the answer if experts have added it, else the expert-queue message.
                plan = _repeat_unanswered_question(prev_plan, plan)
            trace_event(
                "planner_follow_up_finalized",
                follow_up_type=plan.get("follow_up_type"),
                follow_up_type_source="llm" if (output.follow_up_type or not heuristic_follow_up_type) else "heuristic",
                main_question=plan.get("main_question"),
                profile_location_prefix=plan.get("profile_location_prefix"),
                follow_up_question=plan.get("follow_up_question"),
            )
            log_event(
                logger,
                "planner.plan",
                path="follow_up" if plan.get("is_follow_up") else "follow_up_as_question",
                follow_up_type=plan.get("follow_up_type"),
                main_question=plan.get("main_question"),
                query=plan.get("rephrased_query"),
            )
            return {"plan": plan}
        entities = merge_entities_from_rephrased_query(
            plan,
            messages,
            location,
            prev_entities,
            prev_plan=prev_plan,
            stored_location=stored_location,
            sources_out=location_sources,
        )
        plan["entities"] = entities
        trace_event("planner_entities_merged", entities=entities)

        if not plan.get("is_agriculture_related", True):
            plan = apply_non_agriculture_gate(plan)
            log_event(
                logger,
                "planner.plan",
                path="non_agriculture",
                domain=plan.get("domains"),
                query=plan.get("rephrased_query"),
            )
            return {"plan": plan}

        plan, domain, crop_required = await _apply_domain_and_crop_async(
            plan,
            messages,
            crop_prefilled=entities.get("crop"),
            prev_plan=prev_plan,
            config=config,
        )

        entities = plan.get("entities") or {}
        effective_crop = entities.get("crop")
        final_state = entities.get("state")
        is_complete, missing, follow_up = _check_question_completeness(
            state_resolved=final_state,
            crop_resolved=effective_crop,
            crop_required=crop_required,
            plan=plan,
        )

        if plan.get("is_greeting"):
            is_complete = True
            missing = []
            follow_up = None

        plan["is_complete"] = is_complete
        plan["missing_info"] = missing
        plan["follow_up_question"] = follow_up

        plan = apply_planner_completeness_rules(
            plan,
            messages,
            location,
            prev_entities,
            prev_plan=prev_plan,
            stored_location=stored_location,
            sources_out=location_sources,
        )
        plan = ask_to_change_profile_location(plan, stored_location)
        if plan.get("follow_up_question") in PROFILE_LOCATION_MESSAGES:
            plan["follow_up_question"] = await _translate_profile_location_message(plan, config)
        # Every answer is for the farmer profile location, else the default one.
        plan["location_from_profile"] = bool(profile_location)
        # Village/block are sent even without profile lat/long (the tools then geocode).
        plan["profile_coordinates"] = (
            {k: profile_location.get(k) for k in ("latitude", "longitude", "village", "block")}
            if profile_location
            else None
        )

        if plan.get("is_complete"):
            final_entities = plan.get("entities") or {}
            loc_lat = location.get("latitude") if location else None
            loc_lon = location.get("longitude") if location else None
            maybe_persist_resolved_location(
                user_id,
                final_entities.get("state"),
                final_entities.get("district"),
                latitude=loc_lat,
                longitude=loc_lon,
                thread_id=resolve_thread_id(config),
                state_source=location_sources.get("state_source"),
                district_source=location_sources.get("district_source"),
            )
            # Save the rephrased query for future context-aware rewriting
            rephrased = plan.get("rephrased_query")
            if rephrased:
                maybe_persist_rephrased_query(user_id, rephrased)
                trace_event(
                    "planner_rephrased_query_saved",
                    user_id=user_id,
                    rephrased_query=rephrased,
                )

        trace_event(
            "planner_final_plan",
            plan={
                k: plan.get(k)
                for k in (
                    "domain",
                    "domains",
                    "is_complete",
                    "missing_info",
                    "entities",
                    "rephrased_query",
                    "original_query_en",
                    "reasoning",
                    "weather",
                    "mandi",
                    "soil",
                    "schemes",
                    "chemical_checker",
                    "knowledge_base",
                    "crop_required",
                    "crop_requirement_source",
                    "vocal_language",
                    "script_language",
                )
            },
        )

        if plan.get("is_greeting"):
            plan["knowledge_base"] = False
            plan["soil"] = False
            plan["weather"] = False
            plan["mandi"] = False
            plan["schemes"] = False
            plan["chemical_checker"] = False
        else:
            # Weather/mandi-only questions are answered by those tools alone: no GDB.
            domains = {normalize_domain(d) for d in plan.get("domains") or [plan.get("domain") or "General"]}
            plan["knowledge_base"] = not domains <= {"Weather", "Market Prices"}
            plan["soil"] = False
            plan["schemes"] = False

        log_event(
            logger,
            "planner.plan",
            path="greeting" if plan.get("is_greeting") else "agriculture",
            complete=bool(plan.get("is_complete")),
            missing=plan.get("missing_info") or None,
            domain=plan.get("domains") or plan.get("domain"),
            state=entities.get("state"),
            district=entities.get("district"),
            crop=entities.get("crop"),
            crop_required=crop_required,
            search_gdb=bool(plan.get("knowledge_base")),
            language=f"{plan.get('vocal_language')}/{plan.get('script_language')}",
            query=plan.get("rephrased_query"),
        )
        res: dict[str, Any] = {"plan": plan}
        if stored_location and (not location or (location.get("latitude") is None and stored_location.get("latitude") is not None)):
            res["location"] = stored_location
        return res
    except (asyncio.CancelledError, TimeoutError, APITimeoutError, APIConnectionError) as exc:
        logger.warning("Planner failed (%s: %s) — using default knowledge_base plan", type(exc).__name__, exc)
        return {"plan": _default_plan_for_agriculture(user_text)}
    except APIStatusError as exc:
        if exc.status_code >= 500:
            logger.warning("Planner server error %s — using default plan", exc.status_code)
            return {"plan": _default_plan_for_agriculture(user_text)}
        raise


def clarify_node(state: AjraSakhaState) -> dict:
    plan = state.get("plan") or {}
    question = (plan.get("follow_up_question") or "").strip()
    missing = plan.get("missing_info") or []
    script, vocal = language_pair_from_plan(plan)
    if not question:
        if "crop" in missing:
            question = get_crop_follow_up(script, vocal)
        else:
            question = location_follow_up_for_plan(plan, script, vocal)
    end_conversation_turn(question, outcome="clarify")
    return {"messages": [AIMessage(content=question)]}


def route_after_planner(state: AjraSakhaState) -> str:
    plan = state.get("plan") or {}
    # Check for inappropriate content first - fail fast
    if plan.get("has_inappropriate_content"):
        return "abusive_word_reply"
    if plan.get("is_follow_up"):
        return "follow_up"
    # Before clarification: never ask for a crop only to send the farmer to a tab.
    if redirect_column(plan):
        return "ui_redirect"
    if not plan.get("is_complete", True):
        return "clarify"
    if plan.get("is_agriculture_related") is False and not plan.get("is_greeting"):
        return "upload_reviewer_only"
    return "execute_plan"


def _coerce_official_language(name: str) -> str | None:
    """Case-insensitive match against OFFICIAL_LANGUAGES; None if unknown."""
    raw = (name or "").strip()
    if not raw:
        return None
    lower = raw.lower()
    for lang in OFFICIAL_LANGUAGES:
        if lang.lower() == lower:
            return lang
    return None
