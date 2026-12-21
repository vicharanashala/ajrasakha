"""Translate English advisories into Indian languages with Bodhan AI (indic-translate).

Only used from English into the farmer's language. Questions going into English stay with
the planner LLM: Bodhan mistranslates farm terms there (yellow rust became "yellow fever").
"""

from __future__ import annotations

import logging
from typing import Optional

import httpx

from ajrasakha.agents.config import BODHAN_TRANSLATE_API_KEY, BODHAN_TRANSLATE_URL

logger = logging.getLogger(__name__)

_MODEL = "indic-translate"
_TIMEOUT_SECONDS = 30.0
# Long inputs can come back with lines missing, so the text is sent in small pieces.
_CHUNK_CHARS = 1000

_LANGUAGE_CODES = {
    "assamese": "as",
    "bengali": "bn",
    "bodo": "brx",
    "dogri": "doi",
    "gujarati": "gu",
    "hindi": "hi",
    "kannada": "kn",
    "kashmiri": "ks",
    "konkani": "kok",
    "maithili": "mai",
    "malayalam": "ml",
    "manipuri": "mni",
    "marathi": "mr",
    "nepali": "ne",
    "odia": "or",
    "punjabi": "pa",
    "sanskrit": "sa",
    "santali": "sat",
    "sindhi": "sd",
    "tamil": "ta",
    "telugu": "te",
    "urdu": "ur",
}
# Languages Bodhan writes in two scripts: the code for the one its bare code does not give.
_SCRIPT_CODES = {
    ("ks", "devanagari"): "ks-Deva",
    ("mni", "bengali-assamese"): "mni-Beng",
    ("sd", "perso-arabic"): "sd-Arab",
}


def bodhan_target(vocal_language: str, script_language: str) -> Optional[tuple[str, str]]:
    """Return Bodhan's (target_language, script), or None when it cannot do this pair."""
    name = (vocal_language or "").split("(")[0].strip().lower()
    code = _LANGUAGE_CODES.get(name)
    if code is None:
        return None
    script = (script_language or "").strip().lower()
    if script == "english":
        return code, "roman"
    return _SCRIPT_CODES.get((code, script), code), "native"


def _split_into_chunks(text: str) -> list[str]:
    """Group whole lines into pieces of about _CHUNK_CHARS characters."""
    chunks: list[str] = []
    current = ""
    for line in text.splitlines(keepends=True):
        if current.strip() and len(current) + len(line) > _CHUNK_CHARS:
            chunks.append(current)
            current = ""
        current += line
    if current:
        chunks.append(current)
    return chunks


def _line_count(text: str) -> int:
    return sum(1 for line in text.splitlines() if line.strip())


async def translate_with_bodhan(
    text: str, vocal_language: str, script_language: str
) -> Optional[str]:
    """Translate English text. None means the caller should use another translator."""
    target = bodhan_target(vocal_language, script_language)
    if not BODHAN_TRANSLATE_API_KEY or target is None:
        return None
    language, script = target
    translated: list[str] = []
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT_SECONDS) as client:
            for chunk in _split_into_chunks(text):
                source = chunk.strip()
                if not source:
                    translated.append(chunk)
                    continue
                response = await client.post(
                    BODHAN_TRANSLATE_URL,
                    headers={"Authorization": f"Bearer {BODHAN_TRANSLATE_API_KEY}"},
                    json={
                        "model": _MODEL,
                        "messages": [{"role": "user", "content": source}],
                        "target_language": language,
                        "script": script,
                    },
                )
                response.raise_for_status()
                choice = response.json()["choices"][0]
                result = (choice["message"]["content"] or "").strip()
                complete = choice.get("finish_reason") == "stop"
                if not complete or _line_count(result) < _line_count(source):
                    logger.warning("Bodhan translation incomplete (target=%s)", language)
                    return None
                # Keep the blank lines around the piece, which the model drops.
                start = chunk.index(source)
                translated.append(chunk[:start] + result + chunk[start + len(source) :])
    except (httpx.HTTPError, KeyError, IndexError, TypeError, ValueError) as exc:
        logger.warning("Bodhan translation failed (target=%s): %s", language, exc)
        return None
    return "".join(translated).strip() or None
