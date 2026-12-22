"""Generate a standalone answer and optionally evaluate it with DeepEval.

This demo calls the configured Claude model directly. It does not run the
LangGraph workflow or retrieve data from the project's specialist services.
"""

import argparse
import json
import os
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

load_dotenv()

from langchain_anthropic import ChatAnthropic
from langchain_core.messages import HumanMessage, SystemMessage

from ajrasakha.agents.config import CLAUDE_MODEL
from ajrasakha.evaluation.multilingual.deepeval_judge import (
    DeepEvalConfig,
    evaluate_case_semantic,
)


ANSWER_SYSTEM_PROMPT = """You are AjraSakha, an assistant for Indian farmers.
Answer only agriculture-related questions about India, in the same language as
the question. Use the supplied reference context when present. If it does not
support a specific claim, say so rather than inventing details. Do not invent
pesticide doses, prices, or weather data. This is a testing demo, not a public
advisory service; do not present the answer as a substitute for local expert
guidance."""


def _clean_input(data: Any) -> dict[str, str]:
    if not isinstance(data, dict):
        raise ValueError("Input must be a JSON object.")

    question = data.get("question")
    if not isinstance(question, str) or not question.strip():
        raise ValueError("Input must include a non-empty 'question'.")

    result = {"question": question.strip()}
    for field, default in (
        ("reference_context", ""),
        ("language", "English"),
        ("script_language", "English"),
        ("domain", "General"),
        ("crop", "unknown"),
    ):
        value = data.get(field, default)
        if not isinstance(value, str):
            raise ValueError(f"'{field}' must be a string.")
        result[field] = value.strip() or default
    return result


def _read_interactive_input() -> dict[str, str]:
    question = input("Enter the farmer's question: ").strip()
    print("Paste optional reference context; press Enter on an empty line to finish.")
    context_lines = []
    while True:
        line = input()
        if not line:
            break
        context_lines.append(line)

    return _clean_input(
        {
            "question": question,
            "reference_context": "\n".join(context_lines),
            "language": input("Answer language [English]: ").strip() or "English",
            "script_language": input("Answer script [English]: ").strip() or "English",
            "domain": input("Agriculture domain [General]: ").strip() or "General",
            "crop": input("Crop [unknown]: ").strip() or "unknown",
        }
    )


def _load_input_file(path: Path) -> dict[str, str]:
    with path.open(encoding="utf-8") as input_file:
        return _clean_input(json.load(input_file))


def _generate_answer(data: dict[str, str]) -> str:
    if not os.getenv("ANTHROPIC_API_KEY"):
        raise RuntimeError(
            "ANTHROPIC_API_KEY is required to generate an answer. "
            "Set it in the environment or in ai/.env."
        )

    context = data["reference_context"] or "(No reference context supplied.)"
    messages = [
        SystemMessage(content=ANSWER_SYSTEM_PROMPT),
        HumanMessage(
            content=(
                f"Farmer's question:\n{data['question']}\n\n"
                f"Reference context:\n{context}"
            )
        ),
    ]
    response = ChatAnthropic(model=CLAUDE_MODEL, temperature=0).invoke(messages)
    if not isinstance(response.content, str) or not response.content.strip():
        raise RuntimeError("The answer model returned no text.")
    return response.content.strip()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--input-file",
        type=Path,
        help="JSON file containing a question and optional reference context.",
    )
    args = parser.parse_args()

    data = _load_input_file(args.input_file) if args.input_file else _read_interactive_input()

    print("\nGenerating a standalone answer with", CLAUDE_MODEL, "...")
    answer = _generate_answer(data)
    print("\n--- Answer ---\n")
    print(answer)

    if input("\nEvaluate this answer with Gemini DeepEval? [Y/n]: ").strip().lower() in {
        "n",
        "no",
    }:
        return

    case = {
        "case_id": "terminal-demo",
        "domain": data["domain"],
        "crop": data["crop"],
        "language": data["language"],
        "script_language": data["script_language"],
        "question_en": data["question"] if data["language"].lower() == "english" else "",
        "query_text": data["question"],
        "expected_gdb": bool(data["reference_context"]),
    }
    record = {
        "query_text": data["question"],
        "final_answer_text": answer,
        "retrieval_context": (
            [data["reference_context"]] if data["reference_context"] else []
        ),
    }

    result = evaluate_case_semantic(
        case,
        record,
        config=DeepEvalConfig(provider="gemini"),
    )
    print("\n--- Evaluation ---")
    print("Overall:", result["overall_status"])
    for name, metric in result["metrics"].items():
        print(
            f"{name}: status={metric['status']}, "
            f"score={metric['score']}, threshold={metric['threshold']}"
        )
        print("  reason:", metric["reason"])


if __name__ == "__main__":
    main()
