#!/usr/bin/env python3
"""Compare a local JSONL export of Golden text and vectors with candidate models."""

import argparse
import json
import math
import statistics

MODELS = {
    "BAAI/bge-large-en": 1024,
    "BAAI/bge-large-en-v1.5": 1024,
    "BAAI/bge-m3": 1024,
    "google/embeddinggemma-300m": 768,
}
FIELDS = ("embedding", "question_embedding", "answer_embedding")
BGE_QUERY = "Represent this sentence for searching relevant passages: "


def load_samples(path, limit):
    samples = []
    with open(path, encoding="utf-8") as source:
        for line_number, line in enumerate(source, 1):
            if not line.strip():
                continue
            if len(samples) == limit:
                raise ValueError(f"Export exceeds --max-records ({limit})")
            row = json.loads(line)
            field, vector, inputs = row["field"], row["vector"], row["inputs"]
            if field not in FIELDS or not isinstance(vector, list) or not vector:
                raise ValueError(f"Line {line_number}: invalid field or vector")
            if not all(type(value) in (int, float) and math.isfinite(value) for value in vector):
                raise ValueError(f"Line {line_number}: invalid vector values")
            norm = math.hypot(*vector)
            if not math.isfinite(norm) or not norm:
                raise ValueError(f"Line {line_number}: invalid vector norm")
            if not isinstance(inputs, dict) or not inputs or not all(
                isinstance(value, str) and value.strip() for value in inputs.values()
            ):
                raise ValueError(f"Line {line_number}: inputs must map labels to nonempty text")
            samples.append((line_number, row, norm))
    if not samples:
        raise ValueError("The export contains no samples")
    return samples


def prompts(model):
    if model == "google/embeddinggemma-300m":
        return {
            "retrieval_document": "title: none | text: ",
            "retrieval_query": "task: search result | query: ",
            "similarity": "task: sentence similarity | query: ",
            "no_prefix": "",
        }
    if model in ("BAAI/bge-large-en", "BAAI/bge-large-en-v1.5"):
        return {"no_prefix": "", "retrieval_query": BGE_QUERY}
    return {"no_prefix": ""}


def compare(model, revision, samples, local_files_only):
    matching = []
    for line, row, stored_norm in samples:
        if len(row["vector"]) != MODELS[model]:
            print(json.dumps({
                "line": line, "field": row["field"], "model": model,
                "cohort": row.get("cohort", "unspecified"),
                "status": "dimension_mismatch", "stored_dimensions": len(row["vector"]),
                "candidate_dimensions": MODELS[model], "stored_norm": stored_norm,
            }))
        else:
            matching.append((line, row, stored_norm))
    if not matching:
        return

    from sentence_transformers import SentenceTransformer

    encoder = SentenceTransformer(
        model, revision=revision, device="cpu", local_files_only=local_files_only,
        trust_remote_code=False,
    )
    groups = {}
    for line, row, stored_norm in matching:
        stored_unit = [value / stored_norm for value in row["vector"]]
        for input_label, input_text in row["inputs"].items():
            for prompt_label, prefix in prompts(model).items():
                # Explicit prompt bypasses checkpoint defaults, including for no_prefix.
                vector = encoder.encode(
                    input_text, prompt=prefix, normalize_embeddings=True,
                    show_progress_bar=False,
                ).tolist()
                if len(vector) != len(stored_unit):
                    raise ValueError(f"{model} returned an unexpected dimension")
                cosine = math.fsum(a * b for a, b in zip(stored_unit, vector))
                cohort = row.get("cohort", "unspecified")
                key = (row["field"], cohort, input_label, prompt_label)
                groups.setdefault(key, []).append(cosine)
                print(json.dumps({
                    "line": line, "field": row["field"], "cohort": cohort,
                    "model": model, "revision": revision, "input": input_label,
                    "prompt": prompt_label, "stored_norm": stored_norm, "cosine": cosine,
                }), flush=True)
    for (field, cohort, input_label, prompt_label), scores in groups.items():
        print(json.dumps({
            "summary": True, "model": model, "revision": revision, "field": field,
            "cohort": cohort, "input": input_label, "prompt": prompt_label,
            "count": len(scores), "min_cosine": min(scores),
            "median_cosine": statistics.median(scores), "max_cosine": max(scores),
        }))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("export", help="JSONL with field, vector, inputs and optional cohort")
    parser.add_argument("--model", choices=MODELS, required=True)
    parser.add_argument("--revision", required=True, help="Hugging Face checkpoint commit")
    parser.add_argument("--max-records", type=int, default=24)
    parser.add_argument("--local-files-only", action="store_true", help="Use cached weights offline")
    args = parser.parse_args()
    if args.max_records < 1:
        parser.error("--max-records must be positive")
    compare(args.model, args.revision, load_samples(args.export, args.max_records), args.local_files_only)


if __name__ == "__main__":
    main()
