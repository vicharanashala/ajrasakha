"""Post-synthesis: translate advisory body; append catalog footers (sources, testing)."""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Optional

from ajrasakha.agents.llm_trace import trace_llm_request, trace_llm_response
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from langchain_core.runnables import RunnableConfig
from langgraph.constants import TAG_NOSTREAM
from openai import APIConnectionError, APIStatusError, APITimeoutError

from ajrasakha.agents.answer_footers import build_expert_queue_content, finalize_synthesis_answer
from ajrasakha.agents.bodhan_translate import split_into_chunks, translate_with_bodhan
from ajrasakha.agents.config import (
    MINIMAX_TRANSLATE_MAX_TOKENS,
    MINIMAX_TRANSLATE_TIMEOUT,
    TRANSLATE_MODEL,
    get_minimax_chat_model,
    resolve_question_source,
)
from ajrasakha.agents.state import AjraSakhaState, TRANSLATE_PATH_EMPTY_GDB
from ajrasakha.agents.translation_catalog import language_pair_from_plan, needs_translation, get_two_hour_disclaimer
from ajrasakha.agents.llm_trace import trace_llm_request, trace_llm_response
from ajrasakha.agents.thread_trace import trace_event
from ajrasakha.agents.thread_logging import end_conversation_turn

logger = logging.getLogger(__name__)

_RETRY_DELAY_SECONDS = 2.0
# A slow failure is not tried again: the farmer has already waited long enough.
_RETRY_WITHIN_SECONDS = 60.0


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


def _last_farmer_facing_ai(messages: list[BaseMessage]) -> AIMessage | None:
    for msg in reversed(messages):
        if isinstance(msg, AIMessage) and not getattr(msg, "tool_calls", None):
            return msg
    return None


def _extract_gdb_from_messages(messages: list[BaseMessage]) -> Optional[dict]:
    import json

    from langchain_core.messages import ToolMessage

    for msg in reversed(messages):
        if isinstance(msg, HumanMessage):
            break
        if isinstance(msg, ToolMessage) and getattr(msg, "name", None) == "gdb":
            text = _message_to_text(msg)
            if text:
                try:
                    data = json.loads(text)
                    if isinstance(data, dict):
                        return data
                except json.JSONDecodeError:
                    pass
    return None


from ajrasakha.agents.prompts import (
    TRANSLATE_SHARED_RULES,
    TRANSLATE_ENGLISH_SCRIPT_RULES,
    TRANSLATE_NATIVE_SCRIPT_RULES
)

def build_translate_system_prompt(script_language: str, vocal_language: str) -> str:
    """Build translate LLM instructions: native script transliterates Latin tokens; English script keeps Latin codes."""
    script = (script_language or "English").strip()
    vocal = (vocal_language or "English").strip()
    base = TRANSLATE_SHARED_RULES
    if script.lower() == "english":
        return base + TRANSLATE_ENGLISH_SCRIPT_RULES.format(vocal_language=vocal)
    return base + TRANSLATE_NATIVE_SCRIPT_RULES.format(
        script_language=script,
        vocal_language=vocal,
    )


async def _translate_piece_with_minimax(
    text: str,
    vocal_language: str,
    script_language: str,
    config: RunnableConfig,
) -> Optional[str]:
    """Translate one piece, trying twice. None means it could not be fully translated."""
    llm = get_minimax_chat_model(
        max_tokens=MINIMAX_TRANSLATE_MAX_TOKENS,
        timeout=MINIMAX_TRANSLATE_TIMEOUT,
        max_retries=0,
        # Pieces run at the same time; streaming them would mix their text in the reply.
        tags=[TAG_NOSTREAM],
    )
    llm_messages = [
        SystemMessage(content=build_translate_system_prompt(script_language, vocal_language)),
        HumanMessage(
            content=(
                f"Translate into {vocal_language} using the {script_language} "
                f"writing system.\n\n{text}"
            )
        ),
    ]
    trace_llm_request(
        "translate",
        model=TRANSLATE_MODEL,
        messages=llm_messages,
        vocal_language=vocal_language,
        script_language=script_language,
    )
    started = time.monotonic()
    for attempt in (1, 2):
        try:
            response = await llm.ainvoke(llm_messages, config=config)
        except (APIConnectionError, APIStatusError) as exc:
            problem = f"{type(exc).__name__}: {exc}"
        else:
            translated = _message_to_text(response)
            finish_reason = response.response_metadata.get("finish_reason")
            trace_llm_response(
                "translate",
                output=translated,
                vocal_language=vocal_language,
                script_language=script_language,
                finish_reason=finish_reason,
            )
            # A cut-off piece could lose part of a dose or safety instruction.
            if translated and finish_reason != "length":
                return translated
            problem = f"empty or cut off (finish_reason={finish_reason})"
        logger.warning("MiniMax translation attempt %d failed: %s", attempt, problem)
        if attempt == 2 or time.monotonic() - started > _RETRY_WITHIN_SECONDS:
            return None
        await asyncio.sleep(_RETRY_DELAY_SECONDS)
    return None


async def _translate_body(
    body: str,
    vocal_language: str,
    script_language: str,
    config: RunnableConfig,
) -> str:
    text = (body or "").strip()
    if not text:
        return body or ""

    translated = await translate_with_bodhan(text, vocal_language, script_language)
    if translated:
        trace_event("translate_bodhan", output=translated[:1500], vocal=vocal_language)
        return translated

    # Whole answers make MiniMax spend its token limit on thinking and return nothing, so
    # it also gets them in pieces.
    chunks = split_into_chunks(text)
    results = await asyncio.gather(
        *(
            _translate_piece_with_minimax(chunk.strip(), vocal_language, script_language, config)
            for chunk in chunks
        )
    )
    failed = results.count(None)
    if failed:
        logger.error(
            "Translation failed: %d of %d pieces stay in English (vocal=%s script=%s)",
            failed,
            len(chunks),
            vocal_language,
            script_language,
        )
    parts: list[str] = []
    for chunk, result in zip(chunks, results):
        source = chunk.strip()
        start = chunk.index(source)
        # Keep the blank lines around the piece.
        parts.append(chunk[:start] + (result or source) + chunk[start + len(source) :])
    return "".join(parts)


async def add_profile_location_prefix(
    content: str,
    plan: dict,
    config: RunnableConfig | None,
) -> str:
    """Put the profile-location prefix, in the farmer's language, above a catalog reply."""
    prefix = plan.get("profile_location_prefix")
    if not prefix or plan.get("is_follow_up"):
        return content
    script, vocal = language_pair_from_plan(plan)
    if needs_translation(script, vocal):
        prefix = await _translate_body(prefix, vocal, script, config)
    return f"{prefix}\n\n{content}"


def _reply_message(
    content: str,
    final_msg: AIMessage | None,
    state: AjraSakhaState,
) -> dict:
    msg_id = final_msg.id if final_msg is not None else None
    return {
        "messages": [AIMessage(content=content, id=msg_id)],
        "location": state.get("location"),
    }


def _finish_turn_reply(
    content: str,
    final_msg: AIMessage | None,
    state: AjraSakhaState,
    *,
    outcome: str = "answer",
) -> dict:
    end_conversation_turn(content, outcome=outcome)
    return _reply_message(content, final_msg, state)


async def translate_answer_node(
    state: AjraSakhaState,
    config: RunnableConfig,
) -> dict:
    messages = state.get("messages") or []
    plan = state.get("plan") or {}
    script, vocal = language_pair_from_plan(plan)

    final_msg = _last_farmer_facing_ai(messages)
    gdb_data = _extract_gdb_from_messages(messages)
    question_source = resolve_question_source(config)

    # Path A: empty_gdb_reply only — catalog 2-hour + testing (no translate LLM)
    if plan.get("translate_path") == TRANSLATE_PATH_EMPTY_GDB:
        logger.info(
            "translate_answer: path=empty_gdb — catalog 2-hour + testing (script=%s vocal=%s)",
            script,
            vocal,
        )
        content = await add_profile_location_prefix(
            build_expert_queue_content(script, vocal), plan, config
        )
        return _finish_turn_reply(content, final_msg, state, outcome="expert_queue")

    # Path B: synthesize — translate body + GDB sources + testing only
    if final_msg is None:
        end_conversation_turn("(no farmer-facing AI message)", outcome="empty")
        return {}

    body = _message_to_text(final_msg)
    if not body.strip():
        logger.warning("translate_answer: path=synthesis but empty body — no-op")
        end_conversation_turn("(empty answer body)", outcome="empty")
        return {}
    if plan.get("profile_location_prefix") and not plan.get("is_follow_up"):
        # Before translation, so the prefix is translated with the answer.
        # (The follow-up node writes it in the follow-up answer's language.)
        body = f"{plan['profile_location_prefix']}\n\n{body}"

    trace_event(
        "translate_answer_input",
        vocal=vocal,
        script=script,
        body_preview=body[:1500],
        gdb_has_data=bool(gdb_data),
    )

    try:
        is_follow_up = bool(plan.get("is_follow_up"))
        if is_follow_up:
            # The follow-up LLM already produced the answer in the correct
            # target language (e.g. Telugu when the farmer asks for Telugu).
            # Re-translating here would clobber that and force it back to the
            # input vocal/script pair (which is the language the farmer TYPED
            # in, not the language they asked for).
            logger.info(
                "translate_answer: path=synthesis is_follow_up=True — skipping translation "
                "(vocal=%s script=%s)",
                vocal,
                script,
            )
        elif needs_translation(script, vocal):
            logger.info(
                "translate_answer: path=synthesis — translating body (vocal=%s script=%s)",
                vocal,
                script,
            )
            body = await _translate_body(body, vocal, script, config)
        else:
            logger.info("translate_answer: path=synthesis — English/English passthrough")

        content = finalize_synthesis_answer(
            body,
            script_language=script,
            vocal_language=vocal,
            gdb_data=gdb_data,
            is_greeting=plan.get("is_greeting", False),
            question_source=question_source,
        )
        
        # Check if we need to add the 2-hour disclaimer due to insufficient answer relevance
        # This handles cases like "What crops are best for weather?" where only weather data is returned
        if plan.get("needs_relevance_disclaimer", False):
            logger.info(
                "translate_answer: adding 2-hour disclaimer due to insufficient answer relevance. "
                "Reason: %s, Missing: %s",
                plan.get("relevance_check_result", {}).get("reason", "unknown"),
                plan.get("relevance_check_result", {}).get("missing_aspects", []),
            )
            two_hour_disclaimer = get_two_hour_disclaimer(script, vocal)
            content = f"{content.rstrip()}\n\n{two_hour_disclaimer}"
        
        from ajrasakha.agents.tool_output_formatters import _ensure_weather_answer_spacing
        content = _ensure_weather_answer_spacing(content)

        trace_event(
            "translate_answer_final",
            content_preview=content[:2000],
            content_len=len(content),
        )
        logger.info("translate_answer: path=synthesis — final len=%d", len(content))
        return _finish_turn_reply(content, final_msg, state, outcome="answer")
    except (APITimeoutError, APIConnectionError) as exc:
        logger.warning("translate_answer failed (%s) — untranslated body + synthesis footers", exc)
        content = finalize_synthesis_answer(
            body,
            script_language=script,
            vocal_language=vocal,
            gdb_data=gdb_data,
            is_greeting=plan.get("is_greeting", False),
            question_source=question_source,
        )
        # Add relevance disclaimer on fallback path too
        if plan.get("needs_relevance_disclaimer", False):
            two_hour_disclaimer = get_two_hour_disclaimer(script, vocal)
            content = f"{content.rstrip()}\n\n{two_hour_disclaimer}"
        return _finish_turn_reply(content, final_msg, state, outcome="answer_fallback")
    except APIStatusError as exc:
        logger.warning(
            "translate_answer API error (%s) — untranslated body + synthesis footers",
            exc,
        )
        content = finalize_synthesis_answer(
            body,
            script_language=script,
            vocal_language=vocal,
            gdb_data=gdb_data,
            is_greeting=plan.get("is_greeting", False),
            question_source=question_source,
        )
        # Add relevance disclaimer on fallback path too
        if plan.get("needs_relevance_disclaimer", False):
            two_hour_disclaimer = get_two_hour_disclaimer(script, vocal)
            content = f"{content.rstrip()}\n\n{two_hour_disclaimer}"
        return _finish_turn_reply(content, final_msg, state, outcome="answer_fallback")
