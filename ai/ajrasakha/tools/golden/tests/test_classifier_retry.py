"""Classifier calls are retried, and a failed check is not reported as "not covered"."""

import json

import httpx
import pytest

from ajrasakha.tools.golden import gemma_classifier, golden_search
from ajrasakha.tools.golden.golden_core import QuestionAnswerPair

GOOD = {
    "choices": [
        {"message": {"content": '{"reason": "same", "classification": "SAME_INTENT"}'}}
    ]
}
NO_CHOICES = {"error": {"message": "server overloaded"}}
UNPARSEABLE = {"choices": [{"message": {"content": "hmm"}}]}
EMPTY = {"choices": [{"message": {"content": None}}]}


@pytest.fixture
def llm(monkeypatch):
    """Serve the given replies in order (the last one repeats) and record timeouts."""

    def install(*replies):
        timeouts = []

        async def post(self, url, *, timeout, **kwargs):
            reply = replies[min(len(timeouts), len(replies) - 1)]
            timeouts.append(timeout)
            if isinstance(reply, Exception):
                raise reply
            status, body = reply if isinstance(reply, tuple) else (200, reply)
            return httpx.Response(status, json=body, request=httpx.Request("POST", url))

        monkeypatch.setattr(httpx.AsyncClient, "post", post)
        monkeypatch.setattr(gemma_classifier, "CLASSIFY_RETRY_DELAY_S", 0)
        return timeouts

    return install


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure",
    [NO_CHOICES, EMPTY, UNPARSEABLE, (503, NO_CHOICES), httpx.ConnectTimeout("slow")],
)
async def test_recovers_on_the_second_retry(llm, failure):
    timeouts = llm(failure, failure, GOOD)
    result = await gemma_classifier.classify_pair("q", "rq", "ra")
    assert result == {"classification": "SAME_INTENT", "reason": "same", "llm_parse_ok": True}
    retry = gemma_classifier.CLASSIFY_RETRY_TIMEOUT_S
    assert timeouts == [gemma_classifier.GOLDEN_GEMMA_TIMEOUT_S, retry, retry]


@pytest.mark.asyncio
async def test_no_retry_after_success(llm):
    timeouts = llm(GOOD)
    await gemma_classifier.classify_pair("q", "rq", "ra")
    assert len(timeouts) == 1


@pytest.mark.asyncio
async def test_reports_error_and_logs_raw_body_after_three_attempts(llm, caplog):
    timeouts = llm(NO_CHOICES)
    result = await gemma_classifier.classify_pair("q", "rq", "ra")
    assert len(timeouts) == 3
    assert result["classification"] == "CLASSIFIER_ERROR"
    assert result["reason"] == "Classifier error after 3 attempts: KeyError"
    assert result["llm_parse_ok"] is False
    assert "server overloaded" in caplog.text


def _pair(qid):
    return QuestionAnswerPair(
        question_id=qid, question_text=qid, answer_text="a", author=None, sources=[],
        similarity_score=0.9,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("classes", "status", "actions"),
    [
        (["CLASSIFIER_ERROR", "NOT_COVERED"], "classifier_error",
         ["classifier_error", "rejected_classification"]),
        (["NOT_COVERED", "NOT_COVERED"], "empty", ["rejected_classification"] * 2),
        (["CLASSIFIER_ERROR", "SAME_INTENT"], "selected", ["classifier_error", "selected"]),
    ],
)
async def test_search_audit_separates_errors_from_no_match(monkeypatch, classes, status, actions):
    async def exact(*args, **kwargs):
        return []

    async def rag(*args, **kwargs):
        return [_pair("0"), _pair("1")]

    async def keep_all(query, pairs, **kwargs):
        return [{"relevance_decision": "KEEP"} for _ in pairs]

    async def classify(*, retrieved_question, **kwargs):
        return {"classification": classes[int(retrieved_question)], "reason": ""}

    monkeypatch.setattr(golden_search, "strict_exact_search", exact)
    monkeypatch.setattr(golden_search, "vector_rag_search", rag)
    monkeypatch.setattr(golden_search, "filter_relevance_batch", keep_all)
    monkeypatch.setattr(golden_search, "classify_pair", classify)

    result = await golden_search.gdb_search("q", "Wheat", "Punjab")
    audit = result["classification_audit"]
    assert audit["status"] == status
    assert [ev["action"] for ev in audit["evaluations"]] == actions
    assert bool(result["selected_match"]) is (status == "selected")
