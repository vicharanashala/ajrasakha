"""Crop-wise GDB gap report.

Reads farmer questions the Golden Database (GDB) could not answer, groups similar
ones crop by crop, and ranks the groups so the agri team knows what to answer first.

The database is only ever read. Results are written to local files.

    python gap_report.py --input sample_data.json --as-of 2026-12-30
    python gap_report.py                      # reads MongoDB, needs MONGODB_URI
"""

import argparse
import csv
import json
import os
import re
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sklearn.cluster import AgglomerativeClustering
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from coverage import build_heatmap, build_outreach, level
from crops import CROP_NAMES, find_crop, words
from dashboard import to_html

# How alike two texts must be, from 0 (nothing shared) to 1 (same words).
GROUP_SIMILARITY = 0.25    # to be placed in the same group
COVERED_SIMILARITY = 0.60  # to count as already answered in the GDB

SKIP_DOMAINS = {"off-topic", "chat", "greeting", "greetings"}

# Words that say nothing about the actual problem. Crop names are ignored too,
# because questions are already separated by crop before they are compared.
COMMON_WORDS = set(
    "a an and any apply are at be attack best can cause causing control crop crops do does farm field "
    "for from get give grow has have how i in is it kill leaf leaves manage management me method much my of "
    "on or plant plants please problem should spray start stop symptom tell the there this to treat treatment use want "
    "what when which why will with "
    "का की के को में से है हैं और पर क्या कैसे कब कौन करें करे कर रहे रहा रही मेरे मेरी मेरा फसल लिए "
    "ਦਾ ਦੀ ਦੇ ਨੂੰ ਵਿੱਚ ਹੈ ਕੀ ਕਿਵੇਂ ਕਰੀਏ ਫਸਲ".split()
)
# Different names for the same problem.
SAME_MEANING = {"stripe rust": "yellow rust"}

CROP_WORDS = {w for names in CROP_NAMES.values() for name in names for w in words(name)}


# ---------------------------------------------------------------- reading

def parse_time(value):
    """Accept a datetime or ISO text. Return a UTC datetime, or None if unreadable."""
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    if not isinstance(value, datetime):
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def load_from_file(path):
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    return data["disclaimer_logs"], data["gdb_entries"]


def load_from_mongo(client, db_name):
    """Read only the fields that are needed. Nothing is written."""
    db = client[db_name]
    log_fields = {"query": 1, "state": 1, "domain": 1, "status": 1, "timestamp": 1, "farmer_id": 1}
    return (
        list(db["disclaimer_logs"].find({"status": "unanswered"}, log_fields)),
        list(db["gdb_entries"].find({}, {"question": 1, "state": 1, "domain": 1})),
    )


def clean_logs(logs, as_of, days):
    """Keep usable unanswered questions from the last `days` days. Count what is dropped."""
    start = as_of - timedelta(days=days)
    kept, skipped = [], Counter()
    for number, log in enumerate(logs):
        text = str(log.get("query") or "").strip()
        when = parse_time(log.get("timestamp"))
        domain = str(log.get("domain") or "General").strip()
        if log.get("status") != "unanswered":
            skipped["not marked unanswered"] += 1
        elif not text:
            skipped["empty question"] += 1
        elif when is None:
            skipped["no readable date"] += 1
        elif not start < when <= as_of:
            skipped["outside the date range"] += 1
        elif domain.lower() in SKIP_DOMAINS:
            skipped["not about farming"] += 1
        else:
            kept.append({
                "text": text,
                "crop": find_crop(text),
                "state": str(log.get("state") or "Unknown").strip(),
                "domain": domain,
                "when": when,
                # With no farmer id, treat the question as coming from its own farmer.
                "farmer": log.get("farmer_id") or f"unknown-{number}",
            })
    return kept, skipped


# ---------------------------------------------------------------- comparing

def base_form(word):
    """Match simple English forms, such as aphid and aphids, or compost and composting."""
    if not word.isascii():
        return word
    if len(word) > 4 and word.endswith("ies"):
        word = word[:-3] + "y"
    elif len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        word = word[:-1]
    if len(word) > 6 and word.endswith("ing"):
        word = word[:-3]
    return word


def key_words(text):
    """The words that describe the problem. Falls back to all words if none are left."""
    joined = " ".join(words(text))
    for name, usual_name in SAME_MEANING.items():
        joined = joined.replace(name, usual_name)
    everything = joined.split()
    useful = [
        base_form(w) for w in everything
        if not {w, base_form(w)} & (COMMON_WORDS | CROP_WORDS)
    ]
    return useful or everything or ["(blank)"]


def to_vectors(texts):
    """Turn texts into numbers, where rarer words count for more (TF-IDF)."""
    return TfidfVectorizer(analyzer=key_words).fit_transform(texts)


def remove_covered(questions, gdb_questions):
    """Split questions into (gaps, already covered by a GDB question on the same crop)."""
    gdb_by_crop = defaultdict(list)
    for text in gdb_questions:
        gdb_by_crop[find_crop(text)].append(text)

    gaps, covered = [], []
    for crop, items in by_key(questions, "crop").items():
        known = gdb_by_crop.get(crop, [])
        if not known:
            gaps += items
            continue
        vectors = to_vectors([q["text"] for q in items] + known)
        best = cosine_similarity(vectors[:len(items)], vectors[len(items):]).max(axis=1)
        for question, score in zip(items, best):
            (covered if score >= COVERED_SIMILARITY else gaps).append(question)
    return gaps, covered


def by_key(items, *keys):
    groups = defaultdict(list)
    for item in items:
        groups[tuple(item[k] for k in keys) if len(keys) > 1 else item[keys[0]]].append(item)
    return groups


def group_similar(questions):
    """Within each crop and domain, put questions with similar wording together."""
    groups = []
    for items in by_key(questions, "crop", "domain").values():
        if len(items) == 1:
            groups.append(items)
            continue
        labels = AgglomerativeClustering(
            n_clusters=None,
            metric="cosine",
            linkage="average",
            distance_threshold=1 - GROUP_SIMILARITY,
        ).fit_predict(to_vectors([q["text"] for q in items]).toarray())
        found = defaultdict(list)
        for label, question in zip(labels, items):
            found[label].append(question)
        groups += found.values()
    return groups


# ---------------------------------------------------------------- ranking

def count_farmers(questions):
    return len({q["farmer"] for q in questions})


def score_group(group, as_of):
    """Score = farmers asking x (1 + growth), with growth limited to between 0 and 1.

    Growth compares two equal weeks: the last 7 days against the 7 days before.
    So a fast-growing gap can count up to double, but demand always matters most.
    """
    week = timedelta(days=7)
    this_week = count_farmers([q for q in group if q["when"] > as_of - week])
    last_week = count_farmers([q for q in group if as_of - 2 * week < q["when"] <= as_of - week])
    growth = (this_week - last_week) / max(last_week, 1)
    if not this_week and not last_week:
        trend = "no recent data"
    else:
        trend = "growing" if growth > 0 else "falling" if growth < 0 else "steady"
    farmers = count_farmers(group)
    return {
        "crop": group[0]["crop"],
        "domain": group[0]["domain"],
        "example": hide_phone(max(group, key=lambda q: q["when"])["text"]),
        "farmers": farmers,
        "questions": len(group),
        "this_week": this_week,
        "last_week": last_week,
        "trend": trend,
        "score": round(farmers * (1 + min(max(growth, 0), 1)), 1),
        "states": dict(Counter(q["state"] for q in group).most_common()),
    }


def hide_phone(text):
    return re.sub(r"(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)", "[phone hidden]", text)


def build_report(logs, gdb, as_of, days=30, top=20, source="not given"):
    questions, skipped = clean_logs(logs, as_of, days)
    gdb = [{"question": str(e["question"]), "crop": find_crop(str(e["question"])),
            "state": e.get("state"), "domain": e.get("domain")} for e in gdb if e.get("question")]
    gaps, covered = remove_covered(questions, [e["question"] for e in gdb])
    rows = [score_group(g, as_of) for g in group_similar(gaps)]
    rows.sort(key=lambda r: (-r["score"], -r["questions"], r["crop"], r["example"]))
    return {
        "as_of": as_of,
        "days": days,
        "source": source,
        "read": len(logs),
        "skipped": dict(skipped),
        "covered": len(covered),
        "gaps": len(gaps),
        "groups": len(rows),
        "crops": Counter(q["crop"] for q in gaps).most_common(),
        "rows": rows[:top],
        "all_rows": rows,
        "heatmap": build_heatmap(gaps, gdb),
        "outreach": build_outreach(gaps),
    }


# ---------------------------------------------------------------- writing

def states_text(states):
    return ", ".join(f"{name} ({count})" for name, count in states.items())


def to_markdown(report):
    def cell(value):
        return " ".join(str(value).split()).replace("|", "\\|")

    lines = [
        "# Crop-wise GDB Gap Report",
        "",
        f"{report['days']} days up to {report['as_of']:%d %B %Y}. Source: {report['source']}",
        "",
        f"- Questions read: {report['read']}",
        f"- Skipped: {sum(report['skipped'].values())}"
        + "".join(f"; {count} {why}" for why, count in report["skipped"].items()),
        f"- Already covered by the GDB: {report['covered']}",
        f"- Real gaps: {report['gaps']}, in {report['groups']} groups",
        "",
        f"## Top {len(report['rows'])} gaps",
        "",
        "| # | Crop | Topic | Example question | Farmers | Trend | Score | States (questions) |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for number, r in enumerate(report["rows"], 1):
        trend = f"{r['trend']} ({r['last_week']} → {r['this_week']})"
        values = [number, r["crop"], r["domain"], r["example"], r["farmers"], trend, f"{r['score']:g}",
                  states_text(r["states"])]
        lines.append("| " + " | ".join(cell(v) for v in values) + " |")
    lines += ["", "Trend shows farmers asking last week → this week.", "",
              "## Unanswered questions by crop", "", "| Crop | Questions |", "|---|---|"]
    lines += [f"| {crop} | {count} |" for crop, count in report["crops"]]
    lines += ["", "## Where outreach should go first", "",
              "| State | Farmers | Focus on |", "|---|---|---|"]
    for r in report["outreach"]:
        focus = "; ".join(f"{f['crop']}, {f['domain']} ({f['farmers']})" for f in r["focus"])
        lines.append(f"| {cell(r['state'])} | {r['farmers']} | {cell(focus)} |")
    return "\n".join(lines) + "\n"


def write_csv(report, path):
    def safe(value):
        # Text starting with these characters would run as a formula in Excel.
        text = str(value)
        return "'" + text if text.startswith(("=", "+", "-", "@", "\t", "\r")) else text

    fields = ["rank", "crop", "domain", "example", "farmers", "questions", "last_week",
              "this_week", "trend", "score", "states"]
    # utf-8-sig lets Excel show Hindi and Punjabi correctly.
    with open(path, "w", newline="", encoding="utf-8-sig") as file:
        writer = csv.writer(file)
        writer.writerow(fields)
        for number, row in enumerate(report["rows"], 1):
            row = {**row, "rank": number, "states": states_text(row["states"])}
            writer.writerow([safe(row[f]) for f in fields])


def to_json(report):
    """The full report as plain data, for the API to serve."""
    heatmap = report["heatmap"]
    return {
        **{k: report[k] for k in ("days", "source", "read", "skipped", "covered", "groups", "outreach")},
        "as_of": report["as_of"].isoformat(),
        "real_gaps": report["gaps"],
        "gaps": [{"rank": n, **row} for n, row in enumerate(report["all_rows"], 1)],
        "heatmap": {
            "states": heatmap["states"],
            "domains": heatmap["domains"],
            "no_state": heatmap["no_state"],
            "cells": [
                {"crop": crop, "state": state, "domain": domain, **cell}
                for (crop, state, domain), cell in heatmap["cells"].items()
                if cell["level"] != "none"
            ],
        },
    }


def main():
    parser = argparse.ArgumentParser(description="Crop-wise report of questions the GDB cannot answer")
    parser.add_argument("--input", help="JSON file to use instead of MongoDB")
    parser.add_argument("--as-of", help="last day of the report: YYYY-MM-DD, or 'latest' for the newest question (default: now)")
    parser.add_argument("--days", type=int, default=30)
    parser.add_argument("--top", type=int, default=20)
    parser.add_argument("--out", default="output")
    args = parser.parse_args()

    as_of = datetime.now(timezone.utc)
    if args.as_of and args.as_of != "latest":
        # Include the whole of that day.
        day = datetime.strptime(args.as_of, "%Y-%m-%d").replace(tzinfo=timezone.utc)
        as_of = day + timedelta(days=1) - timedelta(microseconds=1)

    if args.input:
        logs, gdb = load_from_file(args.input)
        source = f"file {Path(args.input).name}"
    else:
        uri = os.getenv("MONGODB_URI")
        if not uri:
            parser.error("set MONGODB_URI, or use --input sample_data.json")
        from pymongo import MongoClient
        with MongoClient(uri, serverSelectionTimeoutMS=15000) as client:
            logs, gdb = load_from_mongo(client, os.getenv("GAP_DB_NAME", "farmer_feedback"))
        source = "MongoDB"

    dates = [d for d in (parse_time(log.get("timestamp")) for log in logs) if d]
    if args.as_of == "latest" and dates:
        as_of = max(dates)
    elif dates and max(dates) < as_of - timedelta(days=14):
        print(f"Note: the newest question is from {max(dates):%d %B %Y}, so trends will be flat. "
              "Add --as-of latest to fix this.")

    report = build_report(logs, gdb, as_of, args.days, args.top, source)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "gap_report.md").write_text(to_markdown(report), encoding="utf-8")
    write_csv(report, out / "gap_report.csv")
    (out / "report.json").write_text(json.dumps(to_json(report), ensure_ascii=False), encoding="utf-8")
    (out / "dashboard.html").write_text(to_html(report, level), encoding="utf-8")
    print(f"Read {report['read']} questions, found {report['gaps']} gaps in {report['groups']} groups.")
    print(f"Report saved in {out.resolve()}")


if __name__ == "__main__":
    main()
