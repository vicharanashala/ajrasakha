import csv
from datetime import datetime, timedelta, timezone
from pathlib import Path

import mongomock
import pytest

import gap_report as gr
from dashboard import to_html
from coverage import level
from crops import UNKNOWN_CROP, find_crop

NOW = datetime(2026, 12, 30, 12, tzinfo=timezone.utc)
SAMPLE = Path(__file__).resolve().parents[1] / "sample_data.json"


def log(query, days_ago=1, farmer=None, state="Punjab", domain="Pest Control", status="unanswered"):
    return {"query": query, "timestamp": NOW - timedelta(days=days_ago), "farmer_id": farmer,
            "state": state, "domain": domain, "status": status}


def report(logs, gdb=(), **kwargs):
    return gr.build_report(logs, [{"question": q} for q in gdb], NOW, **kwargs)


@pytest.mark.parametrize("text, crop", [
    ("Yellow rust in WHEAT", "Wheat"),
    ("गेहूं में पीला रतुआ", "Wheat"),
    ("ਨਰਮੇ ਵਿੱਚ ਚਿੱਟੀ ਮੱਖੀ", "Cotton"),
    ("सरसों।", "Mustard"),
    ("pearl millet sowing", "Pearl millet"),
    ("What is the price today?", UNKNOWN_CROP),  # "rice" inside "price" is not a crop
    ("fruit fly in mango orchard", "Mango"),
    ("how to make compost", UNKNOWN_CROP),
    ("use 5 gram urea per litre", UNKNOWN_CROP),  # gram is a weight here, not a crop
    ("wheat after paddy", "Wheat"),              # the first crop named is used
])
def test_find_crop(text, crop):
    assert find_crop(text) == crop


def test_similar_questions_are_grouped_and_different_ones_are_not():
    rows = report([
        log("How to control whitefly in cotton?", farmer="A"),
        log("cotton whitefly attack", farmer="B"),
        log("pink bollworm in cotton", farmer="C"),
    ])["rows"]
    assert [r["farmers"] for r in rows] == [2, 1]


def test_same_problem_in_two_crops_stays_separate():
    rows = report([log("aphids attack in mustard"), log("aphids attack in wheat")])["rows"]
    assert {r["crop"] for r in rows} == {"Mustard", "Wheat"}


def test_one_farmer_repeating_counts_once():
    rows = report([log("whitefly in cotton", farmer="A") for _ in range(5)])["rows"]
    assert (rows[0]["farmers"], rows[0]["questions"]) == (1, 5)


def test_question_already_in_gdb_is_removed():
    result = report([log("How to control pink bollworm in cotton"), log("whitefly in cotton")],
                    gdb=["Pink bollworm control in cotton"])
    assert (result["covered"], result["gaps"]) == (1, 1)


def test_gdb_answer_for_another_crop_does_not_count():
    assert report([log("aphids in mustard")], gdb=["aphids in wheat"])["covered"] == 0


@pytest.mark.parametrize("this_week, last_week, trend, score", [
    (4, 2, "growing", 12),   # 6 farmers, growth 1.0 -> doubled
    (3, 2, "growing", 7.5),  # 5 farmers, growth 0.5
    (2, 2, "steady", 4),
    (1, 3, "falling", 4),    # falling is never punished below demand
    (3, 0, "growing", 6),    # brand new problem, no divide by zero
    (9, 1, "growing", 20),   # growth is capped at double
])
def test_trend_and_score(this_week, last_week, trend, score):
    logs = [log("whitefly in cotton", 2, f"a{i}") for i in range(this_week)]
    logs += [log("whitefly in cotton", 9, f"b{i}") for i in range(last_week)]
    row = report(logs)["rows"][0]
    assert (row["trend"], row["score"]) == (trend, score)


def test_old_questions_are_not_called_steady():
    row = report([log("whitefly in cotton", days_ago=25)])["rows"][0]
    assert (row["trend"], row["score"]) == ("no recent data", 1)


def test_unusable_records_are_skipped_and_counted():
    result = report([
        log("whitefly in cotton"),
        log(""),
        log("who won the match", domain="Off-topic"),
        log("old question on wheat", days_ago=90),
        log("answered one", status="answered"),
        {**log("bad date"), "timestamp": "not a date"},
        {**log("no date"), "timestamp": None},
    ])
    assert result["gaps"] == 1
    assert sum(result["skipped"].values()) == 6


def test_missing_fields_and_odd_text_do_not_crash():
    result = report([
        {"query": "aphids in mustard", "status": "unanswered", "timestamp": "2026-12-29T08:00:00Z"},
        log("???"), log("how to control"), log("कैसे"),
    ])
    assert result["gaps"] == 4


def test_no_data_gives_an_empty_report():
    assert report([])["rows"] == []
    assert "Real gaps: 0" in gr.to_markdown(report([]))


def test_top_limits_the_list():
    logs = [log("aphids in mustard"), log("whitefly in cotton"), log("stem borer in rice")]
    assert len(report(logs, top=2)["rows"]) == 2


def test_phone_numbers_are_hidden():
    assert "98765" not in report([log("whitefly in cotton call 98765 43210")])["rows"][0]["example"]


def test_csv_is_safe_to_open_in_excel(tmp_path):
    path = tmp_path / "report.csv"
    gr.write_csv(report([log("=1+1 whitefly in cotton")]), path)
    row = next(csv.DictReader(path.open(encoding="utf-8-sig")))
    assert row["example"].startswith("'=")


def test_mongo_is_only_read():
    client = mongomock.MongoClient()
    db = client["farmer_feedback"]
    db.disclaimer_logs.insert_many([log("aphids in mustard"), log("done", status="answered")])
    db.gdb_entries.insert_one({"question": "Wheat seed rate", "answer": "..."})
    before = [list(db[name].find()) for name in ("disclaimer_logs", "gdb_entries")]

    logs, gdb = gr.load_from_mongo(client, "farmer_feedback")

    assert (len(logs), len(gdb)) == (1, 1)
    assert gr.build_report(logs, gdb, NOW)["gaps"] == 1
    assert before == [list(db[name].find()) for name in ("disclaimer_logs", "gdb_entries")]
    assert client.list_database_names() == ["farmer_feedback"]


def test_sample_data_ranks_yellow_rust_first():
    logs, gdb = gr.load_from_file(SAMPLE)
    top = gr.build_report(logs, gdb, NOW)["rows"][0]
    assert (top["crop"], top["farmers"], top["trend"]) == ("Wheat", 7, "growing")


@pytest.mark.parametrize("gaps, answers, expected", [
    (0, 0, "none"), (0, 2, "good"), (3, 0, "gap"), (3, 1, "weak"), (3, 3, "good"),
])
def test_heatmap_levels(gaps, answers, expected):
    assert level(gaps, answers) == expected


def test_heatmap_counts_by_crop_state_and_domain():
    logs = [log("whitefly in cotton", state="Punjab"), log("aphids in mustard", state="Bihar")]
    gdb = [
        {"question": "Cotton jassid control", "state": "punjab ", "domain": "pest control"},
        {"question": "Cotton mealybug control", "state": None, "domain": "Pest Control"},
        {"question": "Cotton sowing time", "state": "Punjab", "domain": "Sowing"},
    ]
    cells = gr.build_report(logs, gdb, NOW)["heatmap"]["cells"]
    assert cells[("Cotton", "Punjab", "Pest Control")] == {"gaps": 1, "answers": 2, "level": "good"}
    assert cells[("Mustard", "Bihar", "Pest Control")]["level"] == "gap"
    assert cells[("Cotton", "Bihar", "Pest Control")]["answers"] == 1  # general advice


def test_outreach_ranks_states_by_farmers_not_messages():
    logs = [log("whitefly in cotton", farmer="A", state="Punjab") for _ in range(5)]
    logs += [log("aphids in mustard", farmer=f, state="Bihar") for f in "BC"]
    logs.append(log("stem borer in rice", farmer="D", state=None))
    outreach = report(logs)["outreach"]
    assert [(r["state"], r["farmers"]) for r in outreach] == [("Bihar", 2), ("Punjab", 1)]


def test_dashboard_shows_farmer_text_as_text_not_code():
    page = to_html(report([log("<script>alert(1)</script> whitefly in cotton")]), level)
    assert "<script>alert" not in page and "&lt;script&gt;alert" in page


def test_dashboard_works_with_no_data():
    assert "No gaps found" in to_html(report([]), level)


@pytest.mark.parametrize("first, second", [
    ("When to spray for mustard aphid?", "Aphids attack in mustard - treatment?"),
    ("yellow rust symptoms in wheat", "How to control stripe rust in wheat?"),
    ("How to make vermicompost at home?", "Starting vermicomposting"),
    ("fruit fly in mango", "How to control fruit flies in mango?"),
])
def test_different_wording_of_the_same_problem_is_grouped(first, second):
    assert len(report([log(first), log(second)])["rows"]) == 1


def test_as_of_latest_uses_the_newest_question(tmp_path, monkeypatch):
    monkeypatch.setattr("sys.argv", ["gap_report.py", "--input", str(SAMPLE), "--as-of", "latest",
                                     "--out", str(tmp_path)])
    gr.main()
    assert "up to 29 December 2026" in (tmp_path / "gap_report.md").read_text(encoding="utf-8")
