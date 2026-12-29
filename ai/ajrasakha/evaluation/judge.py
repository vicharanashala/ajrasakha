"""Gemini as the DeepEval judge (plain REST through httpx, no extra SDK)."""
import os
import time

import httpx
from deepeval.models import DeepEvalBaseLLM

JUDGE_MODEL = os.getenv("JUDGE_MODEL", "gemini-3.8-flash")
URL = "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent"


class GeminiJudge(DeepEvalBaseLLM):
    def __init__(self):
        self.key = os.environ["GEMINI_API_KEY"]

    def load_model(self):
        return None

    def get_model_name(self):
        return JUDGE_MODEL

    def generate(self, prompt: str, schema=None):
        body = {"contents": [{"parts": [{"text": prompt}]}]}
        if schema is not None:
            body["generationConfig"] = {"responseMimeType": "application/json"}
        for attempt in range(5):
            r = httpx.post(URL.format(JUDGE_MODEL), json=body, timeout=120,
                           headers={"x-goog-api-key": self.key})
            if r.status_code not in (429, 500, 503) or attempt == 4:
                break
            time.sleep(10 * (attempt + 1))  # rate limit or busy: wait and retry
        if r.status_code != 200:
            raise RuntimeError(f"Gemini {r.status_code}: {r.text[:200]}")
        parts = r.json()["candidates"][0]["content"]["parts"]
        text = "".join(p.get("text", "") for p in parts if not p.get("thought"))
        if schema is None:
            return text
        return schema.model_validate_json(text[text.find("{"): text.rfind("}") + 1])

    async def a_generate(self, prompt: str, schema=None):
        return self.generate(prompt, schema)
