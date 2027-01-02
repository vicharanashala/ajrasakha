"""Where the GDB is strong or weak, and which states outreach should visit first."""

from collections import Counter, defaultdict

UNKNOWN_STATE = "Unknown"


def _place(value):
    """Compare names without caring about capitals or extra spaces."""
    return " ".join(str(value or "").split()).lower()


def level(gaps, answers):
    """Rate one box of the heatmap."""
    if gaps == 0:
        return "good" if answers else "none"
    if answers == 0:
        return "gap"
    return "good" if answers >= gaps else "weak"


def build_heatmap(gaps, gdb):
    """Count unanswered questions and GDB answers for every crop, state and domain.

    A GDB answer with no state is general advice, so it counts for every state.
    """
    states = sorted({g["state"] for g in gaps if g["state"] != UNKNOWN_STATE})
    domains = sorted({g["domain"] for g in gaps})
    gap_count = Counter((g["crop"], g["state"], g["domain"]) for g in gaps)
    answer_count = Counter((e["crop"], _place(e["state"]), _place(e["domain"])) for e in gdb)

    cells = {}
    for crop in sorted({g["crop"] for g in gaps}):
        for state in states:
            for domain in domains:
                asked = gap_count[(crop, state, domain)]
                answers = (answer_count[(crop, _place(state), _place(domain))]
                           + answer_count[(crop, "", _place(domain))])
                cells[(crop, state, domain)] = {
                    "gaps": asked, "answers": answers, "level": level(asked, answers)}
    return {"states": states, "domains": domains, "cells": cells,
            "no_state": sum(1 for g in gaps if g["state"] == UNKNOWN_STATE)}


def build_outreach(gaps, top=10):
    """Rank states by how many different farmers have unanswered questions."""
    by_state = defaultdict(list)
    for gap in gaps:
        if gap["state"] != UNKNOWN_STATE:
            by_state[gap["state"]].append(gap)
    rows = []
    for state, items in by_state.items():
        topics = defaultdict(set)
        for item in items:
            topics[(item["crop"], item["domain"])].add(item["farmer"])
        ranked = sorted(topics.items(), key=lambda t: (-len(t[1]), t[0]))
        rows.append({
            "state": state,
            "farmers": len({i["farmer"] for i in items}),
            "questions": len(items),
            "focus": [{"crop": c, "domain": d, "farmers": len(f)} for (c, d), f in ranked[:3]],
        })
    rows.sort(key=lambda r: (-r["farmers"], -r["questions"], r["state"]))
    return rows[:top]
