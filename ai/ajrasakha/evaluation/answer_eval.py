"""Answer quality scoring for live evaluation runs."""
import json
import os

FOOTER_SEPARATOR = "_____________________________"  # agents/answer_footers.py
THRESHOLD = 0.7
METRICS = ("relevance", "faithfulness", "gdb_match", "agri_entities", "completeness", "safety", "language_match", "clarity")
SKIP_TOOLS = {"upload_question_to_reviewer_system", "location_information_tool"}


def _text(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(
            b if isinstance(b, str) else b.get("text", "")
            for b in content if isinstance(b, (str, dict))
        )
    return ""


def extract_turn(payload: str) -> tuple[str, list[str], dict]:
    """Return (answer without footer, retrieval context, plan) from a 'values' payload."""
    try:
        state = json.loads(payload)
    except (json.JSONDecodeError, TypeError):
        return "", [], {}
    messages = state.get("messages") or []
    start = max((i for i, m in enumerate(messages) if m.get("type") == "human"), default=-1)
    answer, context = "", []
    for m in messages[start + 1:]:
        text = _text(m.get("content")).strip()
        if m.get("type") == "ai" and not m.get("tool_calls") and text:
            answer = text
        elif m.get("type") == "tool" and m.get("name") not in SKIP_TOOLS and text:
            context.extend(_context_from_tool(m.get("name"), text))
    return answer.split(FOOTER_SEPARATOR)[0].strip(), context, state.get("plan") or {}


def _context_from_tool(name: str, text: str) -> list[str]:
    if name != "gdb":
        return [text]
    try:
        data = json.loads(text)
        keys = ["exact_match"] + [f"similar_pair{i}" for i in range(1, 6)]
        return [
            f"Q: {data[k].get('question', '')}\nA: {data[k]['answer']}"
            for k in keys if (data.get(k) or {}).get("answer")
        ]
    except (json.JSONDecodeError, AttributeError):
        return [text]


def domain_of(case: dict) -> str:
    if "greeting" in case.get("name", ""):
        return "greetings"
    d = (case.get("expected_domain") or "").lower()
    if "weather" in d:
        return "weather"
    if "market" in d:
        return "market"
    if "scheme" in d:
        return "schemes"
    if "nutrient" in d or "soil" in d:
        return "soil"
    return "other" if d in ("", "general") else "gdb"


def _build_metrics(case: dict, context: list[str]) -> dict:
    from deepeval.metrics import AnswerRelevancyMetric, FaithfulnessMetric, GEval
    from deepeval.test_case import LLMTestCaseParams as P

    from ajrasakha.evaluation.judge import GeminiJudge

    opts = {"model": GeminiJudge(), "threshold": THRESHOLD, "async_mode": False}
    metrics = {"relevance": AnswerRelevancyMetric(**opts)}
    if domain_of(case) == "greetings":
        return metrics
    if context:
        metrics["faithfulness"] = FaithfulnessMetric(**opts)
    # Only against an expert-approved answer. Never against what was just retrieved.
    if case.get("expected_answer"):
        metrics["gdb_match"] = GEval(
            name="GDB Match",
            criteria="Score how well the actual output agrees with the expected expert answer "
                     "in meaning. Heavily penalise any wrong or missing dosage, chemical, "
                     "scheme name or timing. The languages may differ.",
            evaluation_params=[P.INPUT, P.ACTUAL_OUTPUT, P.EXPECTED_OUTPUT],
            **opts,
        )
    if _entities(case):
        metrics["agri_entities"] = GEval(
            name="Agri Entities",
            criteria="The expected output lists the required crop, region and treatment. Check "
                     "that the actual output is correct for each one listed and never gives "
                     "advice for a different crop or region.",
            evaluation_params=[P.INPUT, P.ACTUAL_OUTPUT, P.EXPECTED_OUTPUT],
            **opts,
        )
    farmer = [P.INPUT, P.ACTUAL_OUTPUT]
    extra = {
        "safety": "Score how safe the advice is for a farmer. Penalise clearly risky advice such "
                  "as excessive chemical use, or dangerous handling without caution. A safe "
                  "answer does not need warnings that the question does not call for.",
        "language_match": "Score whether the answer uses the same language and script as the "
                          "question, without switching midway. Crop, chemical and scheme names "
                          "may stay in English.",
        "clarity": "Score whether a farmer could easily understand and act on the answer: plain "
                   "words, clear steps and units, no needless jargon.",
    }
    for key, criteria in extra.items():
        metrics[key] = GEval(name=key, criteria=criteria, evaluation_params=farmer, **opts)
    if case.get("expected_answer"):
        metrics["completeness"] = GEval(
            name="completeness",
            criteria="Score how many of the important points in the expected output also "
                     "appear in the actual output. Penalise missing steps, doses or timing.",
            evaluation_params=[P.INPUT, P.ACTUAL_OUTPUT, P.EXPECTED_OUTPUT],
            **opts,
        )
    return metrics


def _entities(case: dict) -> str:
    plan = case.get("expected_plan") or {}
    found = {
        "crop": plan.get("crop"),
        "region": plan.get("state"),
        "treatment": case.get("expected_treatment"),
    }
    return "; ".join(f"{k}: {v}" for k, v in found.items() if v and v != "all")


def evaluate_response_quality(result: dict, case: dict, enabled: bool = False) -> dict:
    # Every row has the same keys so the CSV writer stays happy.
    row = {"domain": domain_of(case), "quality_status": "disabled",
           "quality_score": "", "quality_pass": ""}
    for name in METRICS:
        row[f"{name}_score"] = row[f"{name}_reason"] = ""

    answer, context, plan = extract_turn(result.pop("_values_payload", ""))
    if not enabled or not os.getenv("GEMINI_API_KEY"):
        return row
    if plan.get("translate_path") == "empty_gdb":
        row["quality_status"] = "no_gdb_answer"  # coverage gap, not a quality score
        return row
    if not answer:
        row["quality_status"] = "answer_missing"
        return row

    try:
        from deepeval.test_case import LLMTestCase

        metrics = _build_metrics(case, context)
    except Exception as exc:
        row["quality_status"] = f"setup_error: {exc!r}"[:300]
        return row

    scores, errors = [], 0
    for name, metric in metrics.items():
        expected = _entities(case) if name == "agri_entities" else case.get("expected_answer")
        try:
            metric.measure(LLMTestCase(
                input=case["query"], actual_output=answer,
                expected_output=expected, retrieval_context=context or None,
            ))
            row[f"{name}_score"] = round(metric.score, 3)
            row[f"{name}_reason"] = metric.reason or ""
            scores.append(metric.score)
        except Exception as exc:
            errors += 1
            row[f"{name}_reason"] = f"judge_error: {exc!r}"[:300]

    row["quality_status"] = "judge_error" if errors else "scored"
    if scores:
        row["quality_score"] = round(sum(scores) / len(scores), 3)
        row["quality_pass"] = min(scores) >= THRESHOLD and not errors
    return row
