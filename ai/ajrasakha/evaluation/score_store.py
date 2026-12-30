"""Save scores to Postgres (if EVAL_DATABASE_URL is set) and write a baseline report."""
import os
import uuid
from pathlib import Path

from ajrasakha.evaluation.answer_eval import METRICS

DOMAINS = ("weather", "market", "soil", "schemes", "gdb", "greetings")

SCHEMA = """
CREATE TABLE IF NOT EXISTS answer_quality_scores (
    id BIGSERIAL PRIMARY KEY,
    run_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    case_name TEXT NOT NULL,
    domain TEXT NOT NULL,
    metric TEXT NOT NULL,
    score DOUBLE PRECISION,
    reason TEXT,
    status TEXT NOT NULL
)
"""


def save_scores(results: list[dict]) -> None:
    url = os.getenv("EVAL_DATABASE_URL")
    if not url:
        return
    run_id = uuid.uuid4()
    rows = [
        (run_id, r["name"], r["domain"], m,
         None if r[f"{m}_score"] == "" else r[f"{m}_score"],
         r[f"{m}_reason"], r["quality_status"])
        for r in results for m in METRICS
    ]
    try:
        import psycopg

        with psycopg.connect(url) as conn, conn.cursor() as cur:
            cur.execute(SCHEMA)
            cur.executemany(
                "INSERT INTO answer_quality_scores "
                "(run_id, case_name, domain, metric, score, reason, status) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s)", rows)
    except Exception as exc:  # a DB outage must not fail the health suite
        print(f"Could not save quality scores: {exc!r}")


def write_baseline(results: list[dict], path: str = "quality_baseline.md") -> None:
    lines = ["# Answer quality baseline", "",
             "| Domain | Cases | " + " | ".join(METRICS) + " |",
             "|---" * (len(METRICS) + 2) + "|"]
    for domain in DOMAINS:
        rows = [r for r in results if r["domain"] == domain]
        cells = []
        for m in METRICS:
            vals = [r[f"{m}_score"] for r in rows if r[f"{m}_score"] != ""]
            cells.append(f"{sum(vals) / len(vals):.2f} (n={len(vals)})" if vals else "no data")
        lines.append(f"| {domain} | {len(rows)} | " + " | ".join(cells) + " |")
    Path(path).write_text("\n".join(lines) + "\n", encoding="utf-8")
