"""OpenAI chat/completions ↔ LangGraph AjraSakha agent bridge."""

from __future__ import annotations

import json
import logging
import re
import time
import uuid
from typing import Any, AsyncIterator, Optional

import httpx

from config import (
    LANGGRAPH_API_KEY,
    LANGGRAPH_ASSISTANT_ID,
    LANGGRAPH_BASE_URL,
    LOCATION_SYNC_TO_DB,
    QUESTION_SOURCE,
    REQUEST_TIMEOUT,
)
from mongo_user import update_user_location_if_changed

logger = logging.getLogger("langgraph-openai-adapter")

# Farmer-facing graph nodes may stream tokens to the client.
_FARMER_FACING_STREAM_NODES = frozenset({"synthesize", "clarify", "empty_gdb_reply", "translate_answer"})
# Internal nodes must never stream (sanitizer JSON, tool loop, planner, etc.).
# The only node whose LLM tokens are forwarded live (final back-translation).
_TRANSLATE_STREAM_NODE = "translate_answer"
_BLOCK_STREAM_NODES = frozenset({
    "tools",
    "planner",
    "execute_plan",
    "ensure_location",
    "sanitize_answer",
})


def _langgraph_headers() -> dict[str, str]:
    headers = {"Content-Type": "application/json"}
    if LANGGRAPH_API_KEY and LANGGRAPH_API_KEY != "not_required":
        headers["x-api-key"] = LANGGRAPH_API_KEY
    return headers


def _openai_chunk(
    *,
    content: str = "",
    model: str,
    chunk_id: str,
    finish_reason: str | None = None,
    reasoning_content: str | None = None,
    provenance: dict[str, Any] | None = None,
) -> dict[str, Any]:
    delta: dict[str, Any] = {}
    if reasoning_content is not None:
        delta["reasoning_content"] = reasoning_content
    if content:
        delta["content"] = content
    chunk: dict[str, Any] = {
        "id": chunk_id,
        "object": "chat.completion.chunk",
        "created": int(time.time()),
        "model": model,
        "choices": [
            {
                "index": 0,
                "delta": delta,
                "logprobs": None,
                "finish_reason": finish_reason,
            }
        ],
    }
    # Additive, non-standard field. Ignored by any strict OpenAI-schema
    # consumer; a compatible client can read it to render an "Answer source"
    # trust indicator. Omitted entirely when there's nothing honest to say
    # (see ajrasakha.agents.answer_provenance) — never sent as null/empty.
    if provenance is not None:
        chunk["provenance"] = provenance
    return chunk


def _openai_role_chunk(*, model: str, chunk_id: str) -> dict[str, Any]:
    chunk = _openai_chunk(model=model, chunk_id=chunk_id)
    chunk["choices"][0]["delta"] = {"role": "assistant"}
    return chunk


def _tail_after_streamed(streamed: str, final: str) -> str:
    """Text of ``final`` not yet sent; never re-sends content already streamed.

    Whitespace-insensitive: later steps may re-space blank lines in the body, which
    must not cause the sources/disclaimer tail to be dropped.
    
    If the streamed content doesn't match the start of final at all (e.g., due to
    LLM producing slightly different text during streaming), we fall back to returning
    the entire final reply to ensure sources and disclaimers are always delivered.
    """
    if not final:
        return ""
    if not streamed:
        return final
    
    # Normalize streamed for comparison
    want = "".join(streamed.split())
    if not want:
        return final
    
    got = 0
    end = 0
    for i, ch in enumerate(final):
        if got == len(want):
            # We've matched all streamed content - return the rest
            break
        if ch.isspace():
            continue
        if ch != want[got]:
            # Mismatch detected - if we matched at least 80% of streamed, 
            # try to find the tail from where we left off
            # Otherwise, fall back to returning the entire final reply
            if got < len(want) * 0.8:
                logger.warning(
                    "final reply diverges too much from streamed translation "
                    "(matched %d/%d chars); returning full final reply to ensure "
                    "sources/disclaimer are delivered",
                    got,
                    len(want),
                )
                return final
            # We matched most of streamed, find tail from current position
            # Skip whitespace to find next meaningful character
            while end < len(final) and final[end].isspace():
                end += 1
            break
        got += 1
        end = i + 1
    
    if got < len(want):
        # Partial match but didn't complete - return tail from current position
        return final[end:]
    
    return final[end:]


def _extract_text_content(message_chunk: Any) -> str:
    if isinstance(message_chunk, dict):
        content = message_chunk.get("content")
    else:
        content = getattr(message_chunk, "content", None)
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for block in content:
            if isinstance(block, dict) and block.get("type") == "text":
                parts.append(str(block.get("text", "")))
            elif isinstance(block, str):
                parts.append(block)
        return "".join(parts)
    return str(content)


def _message_type(message_chunk: Any) -> str:
    if isinstance(message_chunk, dict):
        return str(message_chunk.get("type") or message_chunk.get("role") or "")
    return str(getattr(message_chunk, "type", "") or "")


# Injected by ajrasakha-client useChatFunctions.ts into promptPrefix / system message.
_LAT_LON_BLOCK_RE = re.compile(
    r"Latitude:\s*([-+]?\d+(?:\.\d+)?)\s*\n\s*Longitude:\s*([-+]?\d+(?:\.\d+)?)",
    re.IGNORECASE,
)
_LAT_LON_LOOSE_RE = re.compile(
    r"latitude[\"']?\s*[:=]\s*([-+]?\d+(?:\.\d+)?).*?longitude[\"']?\s*[:=]\s*([-+]?\d+(?:\.\d+)?)",
    re.IGNORECASE | re.DOTALL,
)


def _normalize_message_content(content: Any) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for block in content:
            if isinstance(block, dict) and block.get("type") == "text":
                parts.append(str(block.get("text", "")))
            elif isinstance(block, str):
                parts.append(block)
        return "".join(parts)
    return str(content)


def _coords_from_text(text: str) -> dict[str, float] | None:
    for pattern in (_LAT_LON_BLOCK_RE, _LAT_LON_LOOSE_RE):
        match = pattern.search(text)
        if not match:
            continue
        try:
            lat = float(match.group(1))
            lon = float(match.group(2))
        except (TypeError, ValueError):
            continue
        if -90 <= lat <= 90 and -180 <= lon <= 180:
            return {"latitude": lat, "longitude": lon}
    return None


def _parse_location_from_messages(messages: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Parse live GPS from LibreChat system prompt (and other message text as fallback)."""
    system_texts: list[str] = []
    other_texts: list[str] = []
    for msg in messages:
        if not isinstance(msg, dict):
            continue
        text = _normalize_message_content(msg.get("content"))
        if not text:
            continue
        role = (msg.get("role") or "").lower()
        if role == "system":
            system_texts.append(text)
        else:
            other_texts.append(text)

    for text in system_texts + other_texts:
        coords = _coords_from_text(text)
        if coords:
            return coords
    return None


def _parse_location_from_body(body: dict[str, Any]) -> dict[str, Any] | None:
    raw = body.get("location")
    if not isinstance(raw, dict):
        return None
    loc: dict[str, Any] = {}
    # Only lat/lon are forwarded to LangGraph; state/district/city stay out of run_input.
    for key in ("latitude", "longitude"):
        if raw.get(key) is not None:
            loc[key] = raw[key]
    return loc or None


def _merge_location(
    live_location: dict[str, Any] | None,
    body_location: dict[str, Any] | None,
    context_headers: dict[str, str],
) -> dict[str, Any] | None:
    """Resolve coordinates only: live (system prompt) > body.location lat/lon > Mongo lat/lon.

    State, district, city, and address are intentionally omitted from ``run_input["location"]``;
    the agent can derive them via ``location_information_tool`` from coordinates.
    """
    loc: dict[str, Any] = {}
    body_loc = dict(body_location or {})

    if (
        live_location
        and live_location.get("latitude") is not None
        and live_location.get("longitude") is not None
    ):
        loc["latitude"] = float(live_location["latitude"])
        loc["longitude"] = float(live_location["longitude"])
    elif body_loc.get("latitude") is not None and body_loc.get("longitude") is not None:
        try:
            loc["latitude"] = float(body_loc["latitude"])
            loc["longitude"] = float(body_loc["longitude"])
        except (TypeError, ValueError):
            pass
    else:
        lat = context_headers.get("X-Latitude")
        lon = context_headers.get("X-Longitude")
        if lat is not None and lon is not None:
            try:
                loc["latitude"] = float(lat)
                loc["longitude"] = float(lon)
            except (TypeError, ValueError):
                pass

    if loc.get("latitude") is None or loc.get("longitude") is None:
        return None
    return {"latitude": loc["latitude"], "longitude": loc["longitude"]}


def _user_id_from_headers(request_headers: dict[str, str] | None) -> str | None:
    if not request_headers:
        return None
    for key in ("x-user-id", "X-User-ID"):
        value = request_headers.get(key)
        if value and str(value).strip():
            return str(value).strip()
    return None


def _openai_messages_to_langgraph(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for msg in messages:
        role = (msg.get("role") or "user").lower()
        content = msg.get("content")
        if content is None:
            continue
        if role in ("user", "human"):
            out.append({"type": "human", "content": content})
        elif role in ("assistant", "ai"):
            out.append({"type": "ai", "content": content})
        elif role == "system":
            # Graph uses dedicated system prompts; skip client system lines.
            continue
    return out


def _last_user_message(messages: list[dict[str, Any]]) -> dict[str, Any] | None:
    for msg in reversed(messages):
        if (msg.get("role") or "").lower() in ("user", "human"):
            content = msg.get("content")
            if content:
                return {"type": "human", "content": content}
    return None


def resolve_thread_id(body: dict[str, Any], request_headers: dict[str, str]) -> str:
    explicit = body.get("thread_id")
    if isinstance(explicit, str) and explicit.strip():
        return explicit.strip()
    for key in ("x-conversation-id", "X-Conversation-Id"):
        value = request_headers.get(key)
        if value and value.strip():
            return value.strip()
    return str(uuid.uuid4())


def build_run_config(
    request_headers: dict[str, str],
    thread_id: str,
) -> dict[str, Any]:
    """LangGraph run config for long-term memory and reviewer upload source."""
    configurable: dict[str, Any] = {
        "thread_id": thread_id,
        "question_source": QUESTION_SOURCE,
    }
    for key in ("x-user-id", "X-User-ID"):
        user_id = request_headers.get(key)
        if user_id and str(user_id).strip():
            configurable["user_id"] = str(user_id).strip()
            break
    for key in ("x-message-id", "X-Message-ID"):
        message_id = request_headers.get(key)
        if message_id and str(message_id).strip():
            configurable["message_id"] = str(message_id).strip()
            break
    return {"configurable": configurable}


def build_run_input(
    body: dict[str, Any],
    context_headers: dict[str, str],
    *,
    append_only: bool,
    request_headers: dict[str, str] | None = None,
) -> dict[str, Any]:
    openai_messages = body.get("messages") or []
    if not isinstance(openai_messages, list):
        openai_messages = []

    if append_only:
        human = _last_user_message(openai_messages)
        if not human:
            raise ValueError("No user message in request")
        run_input: dict[str, Any] = {"messages": [human]}
    else:
        lg_messages = _openai_messages_to_langgraph(openai_messages)
        if not lg_messages:
            raise ValueError("No user message in request")
        run_input = {"messages": lg_messages}

    live_location = _parse_location_from_messages(openai_messages)
    location = _merge_location(
        live_location,
        _parse_location_from_body(body),
        context_headers,
    )
    if location:
        run_input["location"] = location
        if live_location and LOCATION_SYNC_TO_DB:
            user_id = _user_id_from_headers(request_headers)
            if user_id:
                update_user_location_if_changed(
                    user_id,
                    float(location["latitude"]),
                    float(location["longitude"]),
                )
    return run_input


async def _ensure_thread(client: httpx.AsyncClient, thread_id: str) -> None:
    response = await client.post(
        f"{LANGGRAPH_BASE_URL}/threads",
        json={"thread_id": thread_id},
        headers=_langgraph_headers(),
    )
    if response.status_code in (200, 201, 409):
        return
    # Thread may already exist from a prior run; continue if state endpoint works.
    if response.status_code == 422:
        logger.warning("thread create returned 422 for %s: %s", thread_id, response.text)
        return
    response.raise_for_status()


async def fetch_thread_messages(
    client: httpx.AsyncClient,
    thread_id: str,
    *,
    langgraph_base_url: str,
    langgraph_headers: dict[str, str],
) -> list[Any]:
    response = await client.get(
        f"{langgraph_base_url}/threads/{thread_id}/state",
        headers=langgraph_headers,
    )
    if response.status_code == 404:
        return []
    response.raise_for_status()
    values = response.json().get("values") or {}
    messages = values.get("messages") or []
    return messages if isinstance(messages, list) else []


async def _thread_has_messages(client: httpx.AsyncClient, thread_id: str) -> bool:
    try:
        response = await client.get(
            f"{LANGGRAPH_BASE_URL}/threads/{thread_id}/state",
            headers=_langgraph_headers(),
        )
        if response.status_code == 404:
            return False
        response.raise_for_status()
        values = response.json().get("values") or {}
        messages = values.get("messages") or []
        return len(messages) > 0
    except httpx.HTTPError:
        return False


def _langgraph_node_name(metadata: Any) -> str | None:
    if not isinstance(metadata, dict):
        return None
    node = metadata.get("langgraph_node") or metadata.get("node")
    return str(node) if node else None


def _looks_like_sanitizer_json(text: str) -> bool:
    """Detect retrieval_sanitizer batch JSON leaking into the message stream."""
    cleaned = text.strip()
    if not cleaned.startswith("["):
        return False
    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError:
        return False
    if not isinstance(data, list) or not data:
        return False
    first = data[0]
    return isinstance(first, dict) and "pair_key" in first and "relevance_score" in first


def _is_blocked_stream_node(metadata: Any) -> bool:
    node = _langgraph_node_name(metadata)
    return bool(node and node in _BLOCK_STREAM_NODES)


def _should_emit_message_chunk(message_chunk: Any, metadata: Any) -> bool:
    """True when this chunk belongs to a farmer-facing node with text content."""
    msg_type = _message_type(message_chunk).lower()
    if msg_type and msg_type not in ("ai", "aimessagechunk", "assistant"):
        return False
    if _has_tool_calls(message_chunk):
        return False
    if _is_blocked_stream_node(metadata):
        return False
    text = _extract_text_content(message_chunk)
    if not text or _looks_like_sanitizer_json(text):
        return False
    node = _langgraph_node_name(metadata)
    if node:
        return node in _FARMER_FACING_STREAM_NODES
    # Some LangGraph chunks omit langgraph_node; allow prose, block known JSON.
    return True


def _stream_delta_content(streamed_so_far: str, chunk_text: str) -> str:
    """Return only the new text to emit (handles token deltas and cumulative chunks)."""
    if not chunk_text:
        return ""
    if not streamed_so_far:
        return chunk_text
    if chunk_text.startswith(streamed_so_far):
        return chunk_text[len(streamed_so_far) :]
    if streamed_so_far.endswith(chunk_text):
        return ""
    return chunk_text


def _suffix_after_streamed(streamed: str, final: str) -> str:
    """Post-processed tail (sources, disclaimers) not yet sent during token stream."""
    if not final:
        return ""
    if not streamed:
        return final
    if final.startswith(streamed):
        return final[len(streamed) :]
    if streamed.startswith(final):
        return ""
    return final


def _has_tool_calls(message: Any) -> bool:
    if isinstance(message, dict):
        return bool(message.get("tool_calls"))
    return bool(getattr(message, "tool_calls", None))


def _final_ai_reply_from_messages(messages: list[Any]) -> str:
    """Last non-tool-call assistant text for the current turn."""
    if not messages:
        return ""

    last_human_idx = -1
    for i in range(len(messages) - 1, -1, -1):
        msg = messages[i]
        if isinstance(msg, dict) and msg.get("type") == "human":
            last_human_idx = i
            break

    current_run_messages = (
        messages[last_human_idx + 1 :] if last_human_idx >= 0 else messages
    )

    for msg in reversed(current_run_messages):
        if isinstance(msg, dict) and msg.get("type") in ("ai", "assistant"):
            if _has_tool_calls(msg):
                continue
            text = _extract_text_content(msg)
            if text:
                return text
    return ""


def _final_ai_provenance_from_messages(messages: list[Any]) -> dict[str, Any] | None:
    """Provenance metadata attached (via additional_kwargs) to the final AI reply.

    Mirrors _final_ai_reply_from_messages' turn-scoping so provenance always
    corresponds to the same message the reply text came from. Returns None
    when the message carries no provenance (a valid, expected state — see
    ajrasakha.agents.answer_provenance) or when the field is malformed.
    """
    if not messages:
        return None

    last_human_idx = -1
    for i in range(len(messages) - 1, -1, -1):
        msg = messages[i]
        if isinstance(msg, dict) and msg.get("type") == "human":
            last_human_idx = i
            break

    current_run_messages = (
        messages[last_human_idx + 1 :] if last_human_idx >= 0 else messages
    )

    for msg in reversed(current_run_messages):
        if isinstance(msg, dict) and msg.get("type") in ("ai", "assistant"):
            if _has_tool_calls(msg):
                continue
            if _extract_text_content(msg):
                provenance = (msg.get("additional_kwargs") or {}).get("provenance")
                return provenance if isinstance(provenance, dict) else None
    return None


async def _emit_final_reply_fallback(
    client: httpx.AsyncClient,
    thread_id: str,
    *,
    model: str,
    chunk_id: str,
    lg_headers: dict[str, str],
) -> str | None:
    """When live token streaming yielded nothing, send final thread AI message."""
    try:
        messages = await fetch_thread_messages(
            client,
            thread_id,
            langgraph_base_url=LANGGRAPH_BASE_URL,
            langgraph_headers=lg_headers,
        )
    except httpx.HTTPError as exc:
        logger.warning(
            "Failed to fetch thread state for reply fallback (thread=%s): %s",
            thread_id,
            exc,
        )
        return None

    reply = _final_ai_reply_from_messages(messages)
    if not reply:
        logger.warning(
            "LangGraph run completed with no streamable assistant text (thread=%s)",
            thread_id,
        )
        return None

    logger.info(
        "Emitting final assistant reply from thread state (thread=%s, len=%d)",
        thread_id,
        len(reply),
    )
    chunk = _openai_chunk(content=reply, model=model, chunk_id=chunk_id)
    return f"data: {json.dumps(chunk)}\n\n"


def _parse_langgraph_sse_line(line: str, current_event: str | None) -> tuple[str | None, Any | None]:
    if line.startswith("event:"):
        return line[6:].strip(), None
    if line.startswith("data:"):
        payload = line[5:].strip()
        if not payload:
            return current_event, None
        try:
            return current_event, json.loads(payload)
        except json.JSONDecodeError:
            return current_event, None
    return current_event, None


async def stream_openai_from_langgraph(
    body: dict[str, Any],
    *,
    request_headers: dict[str, str],
    context_headers: dict[str, str],
    run_meta: dict[str, Any] | None = None,
) -> AsyncIterator[str]:
    """Yield OpenAI-style SSE lines (`data: {...}`).

    IMPORTANT: This adapter intentionally emits only the FINAL assistant reply from
    LangGraph thread state. We do not forward intermediate node output because graph
    node ordering/names may change and some nodes may overwrite the final message,
    which can otherwise cause duplicated/bilingual replies at the client.
    """
    model = body.get("model") or LANGGRAPH_ASSISTANT_ID
    chunk_id = f"chatcmpl-{uuid.uuid4().hex}"
    thread_id = resolve_thread_id(body, request_headers)
    run_config = build_run_config(request_headers, thread_id)
    lg_headers = _langgraph_headers()
    timeout = httpx.Timeout(REQUEST_TIMEOUT, connect=10.0)

    if run_meta is not None:
        run_meta["thread_id"] = thread_id

    async with httpx.AsyncClient(timeout=timeout) as client:
        await _ensure_thread(client, thread_id)
        has_prior = await _thread_has_messages(client, thread_id)
        run_input = build_run_input(
            body,
            context_headers,
            append_only=has_prior,
            request_headers=request_headers,
        )

        payload = {
            "assistant_id": LANGGRAPH_ASSISTANT_ID,
            "input": run_input,
            "config": run_config,
            "stream_mode": ["messages-tuple"],
        }

        url = f"{LANGGRAPH_BASE_URL}/threads/{thread_id}/runs/stream"
        logger.info(
            "langgraph bridge stream thread_id=%s assistant=%s append_only=%s",
            thread_id,
            LANGGRAPH_ASSISTANT_ID,
            has_prior,
        )

        async with client.stream(
            "POST",
            url,
            json=payload,
            headers=lg_headers,
        ) as response:
            if response.status_code >= 400:
                await response.aread()
                response.raise_for_status()

            # Only the final back-translation (node ``translate_answer``) is forwarded
            # live. Every other node's output (planner, tools, follow-up, ...) is
            # consumed and dropped; the post-translation tail (sources, disclaimers)
            # and non-LLM replies come from thread state afterwards.
            streamed = ""
            current_event: str | None = None
            async for line in response.aiter_lines():
                current_event, data = _parse_langgraph_sse_line(line, current_event)
                if data is None or not (current_event or "").startswith("messages"):
                    continue
                if not (isinstance(data, list) and len(data) == 2):
                    continue
                message_chunk, metadata = data
                if _langgraph_node_name(metadata) != _TRANSLATE_STREAM_NODE:
                    continue
                if not _should_emit_message_chunk(message_chunk, metadata):
                    continue
                text = _extract_text_content(message_chunk)
                if "chunk" in _message_type(message_chunk).lower():
                    # Token delta: append verbatim (repeated tokens such as "\n" are real).
                    delta = text
                else:
                    # Whole message re-emitted at node end: only its unseen suffix is new.
                    delta = text[len(streamed) :] if streamed and text.startswith(streamed) else ""
                if not delta:
                    continue
                if not streamed:
                    yield f"data: {json.dumps(_openai_role_chunk(model=model, chunk_id=chunk_id))}\n\n"
                streamed += delta
                yield f"data: {json.dumps(_openai_chunk(content=delta, model=model, chunk_id=chunk_id))}\n\n"

            final_reply = ""
            provenance: dict[str, Any] | None = None
            try:
                messages = await fetch_thread_messages(
                    client,
                    thread_id,
                    langgraph_base_url=LANGGRAPH_BASE_URL,
                    langgraph_headers=lg_headers,
                )
                final_reply = _final_ai_reply_from_messages(messages)
                provenance = _final_ai_provenance_from_messages(messages)
            except httpx.HTTPError as exc:
                logger.warning(
                    "Failed to fetch thread state for stream tail (thread=%s): %s",
                    thread_id,
                    exc,
                )

    if final_reply:
        if streamed:
            tail = tail_after_streamed(streamed, final_reply)
        else:
            tail = final_reply
    else:
        tail = ""

    if tail:
        chunk = _openai_chunk(
            content=tail,
            model=model,
            chunk_id=chunk_id,
            provenance=provenance,
        )
        yield f"data: {json.dumps(chunk)}\n\n"
    elif not streamed:
        logger.warning(
            "LangGraph run completed with no assistant text in thread state (thread=%s)",
            thread_id,
        )
    
    yield f"data: {json.dumps(_openai_chunk(model=model, chunk_id=chunk_id, finish_reason='stop'))}\n\n"
    yield "data: [DONE]\n\n"


async def complete_openai_from_langgraph(
    body: dict[str, Any],
    *,
    request_headers: dict[str, str],
    context_headers: dict[str, str],
) -> dict[str, Any]:
    """Non-streaming OpenAI chat.completion response."""
    model = body.get("model") or LANGGRAPH_ASSISTANT_ID
    completion_id = f"chatcmpl-{uuid.uuid4().hex}"
    parts: list[str] = []
    provenance: dict[str, Any] | None = None
    run_meta: dict[str, Any] = {}

    async for line in stream_openai_from_langgraph(
        {**body, "stream": True},
        request_headers=request_headers,
        context_headers=context_headers,
        run_meta=run_meta,
    ):
        if not line.startswith("data: "):
            continue
        data_str = line[6:].strip()
        if data_str == "[DONE]":
            break
        try:
            chunk = json.loads(data_str)
        except json.JSONDecodeError:
            continue
        delta = (chunk.get("choices") or [{}])[0].get("delta") or {}
        if delta.get("content"):
            # In final-only streaming mode, there should be at most one content-bearing chunk.
            parts.append(delta["content"])
        if "provenance" in chunk:
            provenance = chunk["provenance"]

    content = "".join(parts)
    response: dict[str, Any] = {
        "id": completion_id,
        "object": "chat.completion",
        "created": int(time.time()),
        "model": model,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": content},
                "logprobs": None,
                "finish_reason": "stop",
            }
        ],
        "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
        "thread_id": run_meta.get("thread_id"),
    }
    if provenance is not None:
        response["provenance"] = provenance
    return response
