from ajrasakha.evaluation.multilingual.deepeval_judge import (
    DeepEvalConfig,
    evaluate_case_semantic,
)

QUERY = "How should I monitor maize for fall armyworm?"
ACTUAL_ANSWER = "Inspect maize whorls weekly for larval feeding damage and follow local KVK IPM guidance."
REFERENCE_CONTEXT = "Inspect maize whorls weekly for larval feeding damage and follow local KVK IPM guidance."

#if "यहाँ " in ACTUAL_ANSWER or "यहाँ " in REFERENCE_CONTEXT:
   # raise ValueError("Replace the sample answer and reference context before running.")

case = {
    "case_id": "mentor-demo-001",
    "domain": "Pest",
    "crop": "Maize",
    "language": "English",
    "script_language": "English",
    "question_en": "How should I monitor maize for fall armyworm?",
    "query_text": QUERY,
    "expected_gdb": False,
}

record = {
    "query_text": QUERY,
    "final_answer_text": ACTUAL_ANSWER,
    "retrieval_context": [REFERENCE_CONTEXT],
}

result = evaluate_case_semantic(
    case,
    record,
    config=DeepEvalConfig(provider="gemini"),
)

print("Overall:", result["overall_status"])
for name, metric in result["metrics"].items():
    print(
        f"{name}: status={metric['status']}, "
        f"score={metric['score']}, threshold={metric['threshold']}"
    )
    print("  reason:", metric["reason"])