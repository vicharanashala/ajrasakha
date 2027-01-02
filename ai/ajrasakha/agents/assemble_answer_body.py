"""Assemble farmer answer body from the knowledge base (no LLM except greetings); then translate_answer."""

from __future__ import annotations

import logging

from langchain_core.messages import AIMessage
from langchain_core.runnables import RunnableConfig

from ajrasakha.agents.agent_logging import log_event
from ajrasakha.agents.answer_body import (
    defer_empty_gdb_to_translate,
    extract_gdb_from_messages,
    gdb_answer_body,
)
from ajrasakha.agents.llm_trace import trace_llm_request, trace_llm_response
from ajrasakha.agents.thread_trace import trace_event
from ajrasakha.agents.retrieval_sanitizer import gdb_has_usable_answers
from ajrasakha.agents.state import AjraSakhaState
from ajrasakha.agents.language import language_directive_for_synthesis
from ajrasakha.agents.translation_catalog import language_pair_from_plan
from ajrasakha.agents.config import SYNTHESIZE_MODEL, get_minimax_chat_model
from ajrasakha.agents.prompts import GREETING_SYNTHESIS_PROMPT
from langchain_core.messages import SystemMessage, HumanMessage, BaseMessage
import asyncio

logger = logging.getLogger(__name__)


async def assemble_answer_body_node(
    state: AjraSakhaState,
    config: RunnableConfig,
) -> dict:
    """Build AIMessage body from GDB expert text or formatted tool output; no synthesizer LLM."""
    messages = state.get("messages") or []
    plan = state.get("plan") or {}

    if plan.get("is_greeting") or plan.get("reasoning") == "greeting":
        # Synthesize a simple greeting
        script_lang, vocal_lang = language_pair_from_plan(plan)
        human = None
        for msg in reversed(messages):
            if isinstance(msg, HumanMessage):
                human = msg
                break
        user_text = ""
        if human is not None:
            content = human.content
            if isinstance(content, str):
                user_text = content.strip()
            elif isinstance(content, list):
                parts = []
                for block in content:
                    if isinstance(block, str):
                        parts.append(block)
                    elif isinstance(block, dict):
                        text = block.get("text")
                        if isinstance(text, str):
                            parts.append(text)
                user_text = " ".join(parts).strip()
            else:
                user_text = str(content).strip()

        llm_messages: list[BaseMessage] = [
            SystemMessage(content=GREETING_SYNTHESIS_PROMPT),
            SystemMessage(content=language_directive_for_synthesis(vocal_lang, script_lang)),
            HumanMessage(content=f"Farmer's greeting (vocal={vocal_lang}, script={script_lang}):\n{user_text}")
        ]
        try:
            trace_llm_request(
                "greeting_synthesis",
                model=SYNTHESIZE_MODEL,
                messages=llm_messages,
                vocal_language=vocal_lang,
                script_language=script_lang,
            )
            llm = get_minimax_chat_model()
            response = await llm.ainvoke(llm_messages, config=config)

            # Simple content extraction
            content = response.content
            answer_text = ""
            if isinstance(content, str):
                answer_text = content.strip()
            elif isinstance(content, list):
                parts = []
                for block in content:
                    if isinstance(block, str):
                        parts.append(block)
                    elif isinstance(block, dict):
                        text = block.get("text")
                        if isinstance(text, str):
                            parts.append(text)
                answer_text = " ".join(parts).strip()
            else:
                answer_text = str(content).strip()
                
            trace_llm_response(
                "greeting_synthesis",
                output=answer_text,
                vocal_language=vocal_lang,
                script_language=script_lang,
            )
            log_event(logger, "answer.body", source="greeting", chars=len(answer_text))
            return {
                "messages": [AIMessage(content=answer_text)],
                "location": state.get("location"),
                "plan": {**plan, "gdb_has_data": False, "translate_path": None},
            }
        except Exception as exc:
            logger.warning("Greeting synthesizer failed: %s", exc)
            return defer_empty_gdb_to_translate(state, plan=plan)

    gdb_data = extract_gdb_from_messages(messages)
    body = gdb_answer_body(gdb_data) if gdb_data and gdb_has_usable_answers(gdb_data) else ""
    if not body:
        log_event(logger, "answer.body", source="none")
        return defer_empty_gdb_to_translate(state, plan=plan)

    trace_event(
        "assemble_answer_body_gdb",
        is_exact=gdb_data.get("is_exact"),
        is_similar=gdb_data.get("is_similar"),
        body_preview=body[:1500],
        body_len=len(body),
    )
    log_event(
        logger,
        "answer.body",
        source="gdb_exact" if gdb_data.get("is_exact") else "gdb_similar",
        chars=len(body),
    )
    return {
        "messages": [AIMessage(content=body)],
        "location": state.get("location"),
        "plan": {**plan, "gdb_has_data": True},
    }
