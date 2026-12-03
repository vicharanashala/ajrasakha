"""Unit tests covering recent GDB cleaning & answer-check bug fixes (3868236f4, dc3bdcc6d, a4d1d0212)."""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import patch

CHECKER_DIR = Path(__file__).resolve().parents[1] / "checker"
if str(CHECKER_DIR) not in sys.path:
    sys.path.insert(0, str(CHECKER_DIR))

import chem_checker
import local_names
import officer_checker
import source_fidelity
import uniformity_checker
from normalizer import normalize_answer
from result_state import FAIL, NOT_EVALUATED, PASS


def test_local_names_skips_english_words_and_generic_sundi():
    """3868236f4: English homographs ('till', 'us', 'pan', 'tar') and 'sundi' are ignored in local-name scan."""
    text = "Irrigate till pan evaporation drops and control caterpillar sundi for us."
    matches = local_names.find_local_name_records(text)
    matched_words = {m["matched_local_name"].casefold() for m in matches}
    assert matched_words.isdisjoint({"till", "us", "pan", "tar", "ale", "jab", "sim", "bund", "mash", "jo", "ol", "sundi"})


def test_chem_checker_formulation_pattern_reads_after_named_chemical():
    """3868236f4: FORMULATION_PATTERN includes WDG/SP/FS/ZC and reads formulation right next to the chemical."""
    assert chem_checker.FORMULATION_PATTERN.search("25% WDG")
    assert chem_checker.FORMULATION_PATTERN.search("50% SP")

    chemical = {"name": "Fipronil", "restriction_kind": "formulation_only", "allowed_formulation": "5% SC"}
    answer = "Spray Sulfosulfuron 75% WDG first, or apply Fipronil 5% SC as recommended."
    start = answer.index("Fipronil")
    end = start + len("Fipronil")
    status, detail = chem_checker._restriction_kind_status(chemical, answer, answer_text=answer, span=(start, end))
    assert status in (PASS, FAIL, NOT_EVALUATED)
    # Must read Fipronil's own 5% SC right after Fipronil, not Sulfosulfuron's 75% WDG
    assert "WDG" not in detail


def test_chem_checker_answer_says_banned_and_cross_chemical_warning_scoping():
    """dc3bdcc6d: mentioning a chemical as banned is not a recommendation, and warning another chemical does not excuse a banned one."""
    assert chem_checker._answer_says_banned("Endosulfan", "Note that Endosulfan has been banned in India.") is True
    assert chem_checker._first_recommending_mention("Endosulfan", "Endosulfan is banned in India. Use neem oil.") is None

    # Warning is specifically about Endosulfan in its sentence, so Aldrin recommended in adjacent sentence is still caught
    text = "Do not use Endosulfan because it is prohibited. Spray Aldrin in field borders."
    pos = text.index("Aldrin")
    assert chem_checker._is_warning(text, pos, pos + len("Aldrin")) is False


def test_officer_checker_allows_preparations_like_dr_dalal_ghol_and_flags_people():
    """a4d1d0212: Titled preparation names ('Dr. Dalal Ghol', 'Dr. Dalal Mixture') pass while officer names fail."""
    prep_ctx = normalize_answer({"answer_text": "Apply Dr. Dalal Ghol at 2 litres per acre."})
    assert officer_checker.check_officer_name(prep_ctx)["officer_name"]["status"] == PASS

    person_ctx = normalize_answer({"answer_text": "Contact Dr. Ramesh Kumar for further details."})
    res = officer_checker.check_officer_name(person_ctx)["officer_name"]
    assert res["status"] == FAIL
    assert res["found"] == "Dr. Ramesh Kumar"


def test_uniformity_checker_normalizes_water_volume_doses():
    """dc3bdcc6d: extract_chemical_doses converts total chemical + water volume to per-litre-of-water strength."""
    doses = uniformity_checker.extract_chemical_doses(
        {"answer_id": "a1", "crop": "Wheat", "answer_text": "Mix Carbendazim 50 g in 10 litres of water."}
    )
    assert len(doses) == 1
    assert doses[0]["chemical"] == "Carbendazim"
    assert doses[0]["dose"] == "5"
    assert doses[0]["per"] == "litre of water"


def test_source_fidelity_does_not_fail_wrong_source_when_no_page_is_cited(monkeypatch):
    """dc3bdcc6d: when wrong_source occurs and no page was cited, return NOT_EVALUATED instead of FAIL."""
    monkeypatch.setattr(source_fidelity, "USE_MOCK_LLM", False)
    ctx = normalize_answer({
        "answer_text": "Spray Imidacloprid 0.5 ml per litre of water.",
        "sources": [{"sourceName": "PAU PoP", "source": "https://example.org/file/abc123", "page": ""}],
    })

    with patch.object(source_fidelity, "fetch_source_text", return_value="General wheat cultivation notes without dose."), patch.object(
        source_fidelity,
        "call_llm",
        return_value={"status": source_fidelity.WRONG_SOURCE, "detail": "Other crop notes", "checked_claims": [], "unsupported_claims": []},
    ):
        res = source_fidelity.check_source_fidelity(ctx)

    assert res["status"] == NOT_EVALUATED
    assert "No page is cited" in res["detail"]
