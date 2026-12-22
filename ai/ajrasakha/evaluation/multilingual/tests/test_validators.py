"""Offline unit tests for Phase 3B deterministic validators."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from ajrasakha.agents.answer_footers import FOOTER_SEPARATOR, IST
from ajrasakha.agents.translation_catalog import (
    get_early_morning_disclaimer,
    get_late_night_disclaimer,
    get_testing_disclaimer,
    get_two_hour_disclaimer,
)
from ajrasakha.evaluation.multilingual.schemas import LANGUAGE_SCRIPTS
from ajrasakha.evaluation.multilingual.validators import (
    ASIA_KOLKATA,
    _compute_deterministic_overall_status,
    evaluate_case_deterministic,
    split_answer_body_and_footer,
    validate_gdb_retrieval,
    validate_language_switching,
    validate_response_language,
    validate_two_hour_disclaimer,
)


def _case(
    *,
    language: str = "Hindi",
    domain: str = "Pest",
    expected_component: str = "GDB",
    expected_gdb: bool = True,
    expected_gdb_question_id: str | None = "gdb-123",
    scenario_type: str = "covered",
    expect_two_hour_disclaimer: bool | None = False,
    crop: str | None = "Maize",
) -> dict:
    return {
        "case_id": f"test-001__{language[:2].lower()}",
        "scenario_id": "test-001",
        "domain": domain,
        "crop": crop,
        "location": {"state": "Punjab", "district": "Ludhiana"},
        "language": language,
        "script_language": LANGUAGE_SCRIPTS[language],
        "expected_component": expected_component,
        "expected_gdb": expected_gdb,
        "expected_gdb_question_id": expected_gdb_question_id,
        "scenario_type": scenario_type,
        "expect_two_hour_disclaimer": expect_two_hour_disclaimer,
    }


def _record(
    *,
    final_answer_text: str | None = "",
    chosen_question_id: str | None = None,
    audit_selected_id: str | None = None,
    candidate_ids: list[str] | None = None,
    gdb_present: bool = True,
    translate_path: str | None = None,
    needs_relevance_disclaimer: bool = False,
    executed_at: str = "2026-12-06T08:30:00+00:00",  # 14:00 IST
    tools_used: list[str] | None = None,
) -> dict:
    gdb_msg = None
    audit = None
    if gdb_present:
        gdb_msg = {
            "is_exact": False,
            "is_similar": bool(chosen_question_id),
            "chosen_question_id": chosen_question_id,
        }
        audit = {
            "status": "selected" if (audit_selected_id or chosen_question_id) else "empty",
            "selected_question_id": audit_selected_id if audit_selected_id is not None else chosen_question_id,
            "evaluations": [{"question_id": cid} for cid in (candidate_ids or [])],
        }
    return {
        "final_answer_text": final_answer_text,
        "chosen_question_id": chosen_question_id,
        "gdb_tool_message": gdb_msg,
        "golden_retrieval_audit": audit,
        "translate_path": translate_path,
        "needs_relevance_disclaimer": needs_relevance_disclaimer,
        "executed_at": executed_at,
        "tools_used": tools_used or [],
    }


# =============================================================================
# CRITERION 1: GDB RETRIEVAL TESTS
# =============================================================================


def test_gdb_correct_expected_id():
    res = validate_gdb_retrieval(
        _case(expected_gdb_question_id="665f1a2b"),
        _record(chosen_question_id="665f1a2b"),
    )
    assert res["status"] == "passed"
    assert res["passed"] is True


def test_gdb_incorrect_retrieved_id():
    res = validate_gdb_retrieval(
        _case(expected_gdb_question_id="665f1a2b"),
        _record(chosen_question_id="99999999", candidate_ids=["665f1a2b", "99999999"]),
    )
    assert res["status"] == "failed"
    assert res["passed"] is False
    assert res["relevant_evidence"]["expected_in_candidates"] is True


def test_gdb_missing_expected_id_pending_is_not_failed():
    res = validate_gdb_retrieval(
        _case(expected_gdb_question_id="pending", scenario_type="pending_verification"),
        _record(chosen_question_id="665f1a2b"),
    )
    assert res["status"] == "missing_evidence"
    assert res["passed"] is None


def test_gdb_missing_retrieval_audit_and_payload():
    res = validate_gdb_retrieval(
        _case(expected_gdb_question_id="665f1a2b"),
        _record(gdb_present=False, chosen_question_id=None),
    )
    assert res["status"] == "missing_evidence"
    assert res["passed"] is None


def test_gdb_weather_and_market_specialist_tools_are_na():
    weather_res = validate_gdb_retrieval(
        _case(domain="Weather", expected_component="Weather tool", expected_gdb=False, expected_gdb_question_id=None),
        _record(gdb_present=False, tools_used=["weather"]),
    )
    market_res = validate_gdb_retrieval(
        _case(domain="Market", expected_component="Daily Price tool", expected_gdb=False, expected_gdb_question_id=None),
        _record(gdb_present=False, tools_used=["mandi"]),
    )
    assert weather_res["status"] == "na"
    assert weather_res["passed"] is None
    assert market_res["status"] == "na"
    assert market_res["passed"] is None


def test_gdb_cross_language_baseline_parity():
    case_hi = _case(language="Hindi", expected_gdb_question_id="pending", scenario_type="pending_verification")
    baseline_en = _record(chosen_question_id="gdb-555")

    same = validate_gdb_retrieval(case_hi, _record(chosen_question_id="gdb-555"), baseline_record=baseline_en)
    diff = validate_gdb_retrieval(case_hi, _record(chosen_question_id="gdb-999"), baseline_record=baseline_en)
    assert same["status"] == "passed"
    assert same["passed"] is True
    assert diff["status"] == "failed"
    assert diff["passed"] is False


# =============================================================================
# CRITERION 2: RESPONSE LANGUAGE TESTS
# =============================================================================


@pytest.mark.parametrize(
    ("language", "body"),
    [
        ("Hindi", "मक्का की फसल में फॉल आर्मीवर्म की रोकथाम के लिए खेत की नियमित निगरानी करें।"),
        ("Kannada", "ಮೆಕ್ಕೆಜೋಳ ಬೆಳೆಯಲ್ಲಿ ಕೀಟ ನಿಯಂತ್ರಣಕ್ಕಾಗಿ ನಿಯಮಿತವಾಗಿ ಹೊಲವನ್ನು ಪರಿಶೀಲಿಸಿ."),
        ("Tamil", "மக்காச்சோளப் பயிரில் பூச்சி மேலாண்மைக்கு வயலைத் தொடர்ந்து கண்காணிக்கவும்."),
        ("Punjabi", "ਮੱਕੀ ਦੀ ਫ਼ਸਲ ਵਿੱਚ ਕੀੜੇ ਦੀ ਰੋਕਥਾਮ ਲਈ ਖੇਤ ਦੀ ਨਿਯਮਤ ਜਾਂਚ ਕਰੋ।"),
        ("Telugu", "మొక్కజొన్న పంటలో పురుగుల నివారణకు పొలాన్ని క్రమం తప్పకుండా పరిశీలించండి."),
        ("English", "Inspect your maize crop regularly for early signs of fall armyworm damage."),
    ],
)
def test_response_language_all_six_languages_pass(language: str, body: str):
    script = LANGUAGE_SCRIPTS[language]
    testing = get_testing_disclaimer(script, language)
    full = f"{body}\n\n{FOOTER_SEPARATOR}\n\n🔗 https://example.gov.in\n\n{testing}"
    res = validate_response_language(_case(language=language), _record(final_answer_text=full))
    assert res["status"] == "passed"
    assert res["passed"] is True


def test_response_language_wrong_language_fails():
    res = validate_response_language(
        _case(language="Tamil"),
        _record(final_answer_text="Apply neem oil spray to control aphids on your crop."),
    )
    assert res["status"] == "failed"
    assert res["passed"] is False


def test_response_language_short_response_passes_in_target_script():
    res = validate_response_language(
        _case(language="Hindi"),
        _record(final_answer_text="हाँ।"),
    )
    assert res["status"] == "passed"
    assert res["passed"] is True


def test_response_language_with_urls_numbers_and_acronyms_passes():
    body = "किसान भाई PM-KISAN पोर्टल https://pmkisan.gov.in पर 2000 रुपये की किस्त और NPK 19:19:19 की जानकारी देख सकते हैं।"
    res = validate_response_language(_case(language="Hindi"), _record(final_answer_text=body))
    assert res["status"] == "passed"
    assert res["passed"] is True


# =============================================================================
# CRITERION 3: TWO-HOUR DISCLAIMER TESTS
# =============================================================================


@pytest.mark.parametrize("language", ["English", "Hindi", "Kannada", "Tamil", "Punjabi", "Telugu"])
def test_two_hour_disclaimer_correct_localized_passes(language: str):
    script = LANGUAGE_SCRIPTS[language]
    body = get_two_hour_disclaimer(script, language)
    testing = get_testing_disclaimer(script, language)
    full = f"{body}\n\n{FOOTER_SEPARATOR}\n\n{testing}"

    res = validate_two_hour_disclaimer(
        _case(language=language, scenario_type="uncovered", expect_two_hour_disclaimer=True),
        _record(final_answer_text=full, translate_path="empty_gdb"),
    )
    assert res["status"] == "passed"
    assert res["passed"] is True


def test_two_hour_disclaimer_wrong_language_fails():
    english_2hr = get_two_hour_disclaimer("English", "English")
    hindi_testing = get_testing_disclaimer("Devanagari", "Hindi")
    full = f"{english_2hr}\n\n{FOOTER_SEPARATOR}\n\n{hindi_testing}"

    res = validate_two_hour_disclaimer(
        _case(language="Hindi", scenario_type="uncovered", expect_two_hour_disclaimer=True),
        _record(final_answer_text=full, translate_path="empty_gdb"),
    )
    assert res["status"] == "failed"
    assert res["passed"] is False
    assert "English" in res["reason"]


def test_two_hour_disclaimer_missing_when_required_fails():
    hindi_testing = get_testing_disclaimer("Devanagari", "Hindi")
    full = f"फसल की सिंचाई सुबह के समय करें।\n\n{FOOTER_SEPARATOR}\n\n{hindi_testing}"

    res = validate_two_hour_disclaimer(
        _case(language="Hindi", scenario_type="uncovered", expect_two_hour_disclaimer=True),
        _record(final_answer_text=full, translate_path=None),
    )
    assert res["status"] == "failed"
    assert res["passed"] is False
    assert "testing disclaimer only" in res["reason"].lower()


def test_two_hour_disclaimer_not_expected_passes_and_unexpected_fails():
    hindi_testing = get_testing_disclaimer("Devanagari", "Hindi")
    normal = f"मक्का की सिंचाई समय पर करें।\n\n{FOOTER_SEPARATOR}\n\n{hindi_testing}"
    res_ok = validate_two_hour_disclaimer(
        _case(language="Hindi", scenario_type="covered", expect_two_hour_disclaimer=False),
        _record(final_answer_text=normal, translate_path=None),
    )
    assert res_ok["status"] == "passed"

    unexpected = f"{get_two_hour_disclaimer('Devanagari', 'Hindi')}\n\n{FOOTER_SEPARATOR}\n\n{hindi_testing}"
    res_bad = validate_two_hour_disclaimer(
        _case(language="Hindi", scenario_type="covered", expect_two_hour_disclaimer=False),
        _record(final_answer_text=unexpected, translate_path="empty_gdb"),
    )
    assert res_bad["status"] == "failed"
    assert res_bad["passed"] is False


def test_two_hour_disclaimer_late_night_and_early_morning_ist_variants():
    script, vocal = "Kannada", "Kannada"
    testing = get_testing_disclaimer(script, vocal)

    late_night_dt = datetime(2026, 12, 6, 22, 30, tzinfo=IST)
    late_text = f"{get_late_night_disclaimer(script, vocal)}\n\n{FOOTER_SEPARATOR}\n\n{testing}"
    res_late = validate_two_hour_disclaimer(
        _case(language="Kannada", scenario_type="uncovered", expect_two_hour_disclaimer=True),
        _record(final_answer_text=late_text, translate_path="empty_gdb"),
        now_ist=late_night_dt,
    )
    assert res_late["status"] == "passed"

    early_dt = datetime(2026, 12, 6, 3, 15, tzinfo=IST)
    early_text = f"{get_early_morning_disclaimer(script, vocal)}\n\n{FOOTER_SEPARATOR}\n\n{testing}"
    res_early = validate_two_hour_disclaimer(
        _case(language="Kannada", scenario_type="uncovered", expect_two_hour_disclaimer=True),
        _record(final_answer_text=early_text, translate_path="empty_gdb"),
        now_ist=early_dt,
    )
    assert res_early["status"] == "passed"

    # Wrong variant for 03:15 IST (e.g. standard 2-hour text) fails
    std_text = f"{get_two_hour_disclaimer(script, vocal)}\n\n{FOOTER_SEPARATOR}\n\n{testing}"
    res_mismatch = validate_two_hour_disclaimer(
        _case(language="Kannada", scenario_type="uncovered", expect_two_hour_disclaimer=True),
        _record(final_answer_text=std_text, translate_path="empty_gdb"),
        now_ist=early_dt,
    )
    assert res_mismatch["status"] == "failed"


# =============================================================================
# CRITERION 4: MID-ANSWER LANGUAGE SWITCHING TESTS
# =============================================================================


def test_language_switching_consistent_answer_with_footer_passes():
    body = (
        "धान की फसल में पत्ती लपेटक कीट की रोकथाम के लिए खेत से खरपतवार हटाएँ।\n"
        "आवश्यकता होने पर कृषि विज्ञान केंद्र से सलाह लें।"
    )
    full = f"{body}\n\n{FOOTER_SEPARATOR}\n\n📚 Sources:\n🔗 ICAR: https://icar.org.in\n\n{get_testing_disclaimer('Devanagari', 'Hindi')}"
    res = validate_language_switching(_case(language="Hindi"), _record(final_answer_text=full))
    assert res["status"] == "passed"
    assert res["passed"] is True


def test_language_switching_unexpected_english_sentence_fails():
    body = (
        "धान की फसल में कीट नियंत्रण के लिए खेत की नियमित जांच करें।\n"
        "You should spray recommended insecticide in the evening for better control."
    )
    res = validate_language_switching(_case(language="Hindi"), _record(final_answer_text=body))
    assert res["status"] == "failed"
    assert res["passed"] is False
    segments = res["relevant_evidence"]["flagged_segments"]
    assert len(segments) == 1
    assert "You should spray" in segments[0]["sentence"]


def test_language_switching_english_answer_with_indic_script_fails():
    body = "Inspect cotton bolls weekly. कपास में कीट का प्रकोप होने पर विशेषज्ञ से सलाह लें।"
    res = validate_language_switching(_case(language="English"), _record(final_answer_text=body))
    assert res["status"] == "failed"
    assert res["passed"] is False


def test_language_switching_allows_technical_terms_urls_numbers_and_pesticides():
    body = (
        "प्याज की फसल में थ्रिप्स नियंत्रण के लिए Imidacloprid 17.8 SL का छिड़काव "
        "https://ppqs.gov.in के निर्देशानुसार करें और PM-KISAN तथा NPK 19:19:19 का ध्यान रखें।"
    )
    res = validate_language_switching(
        _case(language="Hindi", crop="Onion"),
        _record(final_answer_text=body),
        permitted_terms=["Imidacloprid"],
    )
    assert res["status"] == "passed"
    assert res["passed"] is True


def test_language_switching_allows_isolated_single_crop_or_pesticide_even_without_glossary():
    body = "மக்காச்சோளத்தில் பூச்சி கட்டுப்பாட்டிற்கு Chlorantraniliprole பயன்படுத்துவதற்கு முன் லேபிளைப் படிக்கவும்."
    res = validate_language_switching(_case(language="Tamil"), _record(final_answer_text=body))
    assert res["status"] == "passed"
    assert res["passed"] is True


def test_split_answer_body_handles_double_separator_in_testing_disclaimer():
    body = "తెలుగు సమాధానం ఇక్కడ ఉంది."
    testing = get_testing_disclaimer("Telugu", "Telugu")
    assert FOOTER_SEPARATOR in testing
    full = f"{body}\n\n{FOOTER_SEPARATOR}\n\n{testing}"
    extracted_body, extracted_footer = split_answer_body_and_footer(
        full, script_language="Telugu", vocal_language="Telugu"
    )
    assert extracted_body == body
    assert "IMD" in extracted_footer


def test_evaluate_case_deterministic_combines_all_four_criteria():
    testing = get_testing_disclaimer("Devanagari", "Hindi")
    full = f"मक्का की पत्तियों की जांच करें।\n\n{FOOTER_SEPARATOR}\n\n{testing}"
    summary = evaluate_case_deterministic(
        _case(language="Hindi", expected_gdb_question_id="gdb-123"),
        _record(final_answer_text=full, chosen_question_id="gdb-123"),
    )
    assert summary["overall_status"] == "passed"
    assert set(summary["criteria"]) == {
        "gdb_retrieval",
        "response_language",
        "two_hour_disclaimer",
        "mid_answer_language_switching",
    }


# =============================================================================
# ISSUE 1: OVERALL STATUS COMBINATION TESTS
# =============================================================================


def test_overall_status_never_masks_missing_evidence_or_failure():
    testing = get_testing_disclaimer("Devanagari", "Hindi")
    full = f"मक्का की पत्तियों की जांच करें।\n\n{FOOTER_SEPARATOR}\n\n{testing}"

    # 3 passed + 1 missing_evidence MUST NOT be "passed"
    missing_summary = evaluate_case_deterministic(
        _case(language="Hindi", expected_gdb_question_id="gdb-123"),
        _record(final_answer_text=full, gdb_present=False, chosen_question_id=None),
    )
    assert missing_summary["criteria"]["gdb_retrieval"]["status"] == "missing_evidence"
    assert missing_summary["overall_status"] == "missing_evidence"

    # Failure remains visible even when another criterion has missing_evidence
    fail_and_missing = evaluate_case_deterministic(
        _case(language="Tamil", expected_gdb_question_id="gdb-123"),
        _record(final_answer_text=full, gdb_present=False, chosen_question_id=None),
    )
    assert fail_and_missing["overall_status"] == "failed"


def test_overall_status_all_combinations():
    assert _compute_deterministic_overall_status(
        {
            "a": {"status": "passed"},
            "b": {"status": "na"},
            "c": {"status": "passed"},
        }
    ) == "passed"
    assert _compute_deterministic_overall_status(
        {"a": {"status": "na"}, "b": {"status": "na"}}
    ) == "na"
    assert _compute_deterministic_overall_status(
        {"a": {"status": "skipped"}, "b": {"status": "na"}}
    ) == "skipped"
    assert _compute_deterministic_overall_status(
        {"a": {"status": "passed"}, "b": {"status": "needs_review"}}
    ) == "needs_review"
    assert _compute_deterministic_overall_status(
        {"a": {"status": "needs_review"}, "b": {"status": "missing_evidence"}}
    ) == "missing_evidence"
    assert _compute_deterministic_overall_status(
        {"a": {"status": "failed"}, "b": {"status": "error"}}
    ) == "error"


def test_evaluate_case_deterministic_catches_unexpected_validator_error(monkeypatch):
    def boom(*args, **kwargs):
        raise RuntimeError("unexpected crash")

    monkeypatch.setattr(
        "ajrasakha.evaluation.multilingual.validators.validate_response_language",
        boom,
    )
    summary = evaluate_case_deterministic(_case(), _record(final_answer_text="मक्का"))
    assert summary["criteria"]["response_language"]["status"] == "error"
    assert summary["overall_status"] == "error"


# =============================================================================
# ISSUE 2: PLANNER GRAPH ROUTING & GDB APPLICABILITY TESTS
# =============================================================================


def test_gdb_applicability_for_schemes_soil_and_unknown_routing():
    # Government Schemes without runtime confirmation -> needs_review (not fabricated na)
    scheme_unverified = validate_gdb_retrieval(
        _case(domain="Government Schemes", expected_component="Government Schemes tool", expected_gdb=False, expected_gdb_question_id=None),
        _record(gdb_present=False, tools_used=[]),
    )
    assert scheme_unverified["status"] == "needs_review"

    # Government Schemes with runtime knowledge_base=True (as planner.py does) -> needs_review
    scheme_kb = validate_gdb_retrieval(
        _case(domain="Government Schemes", expected_component="Government Schemes tool", expected_gdb=False, expected_gdb_question_id=None),
        {**_record(gdb_present=True, chosen_question_id="q1"), "plan": {"knowledge_base": True, "schemes": False}},
    )
    assert scheme_kb["status"] == "needs_review"

    # Government Schemes with confirmed specialist routing -> na
    scheme_spec = validate_gdb_retrieval(
        _case(domain="Government Schemes", expected_component="Government Schemes tool", expected_gdb=False, expected_gdb_question_id=None),
        {**_record(gdb_present=False, tools_used=["schemes"]), "plan": {"knowledge_base": False, "schemes": True}},
    )
    assert scheme_spec["status"] == "na"

    # Soil specialist confirmed -> na; Soil GDB scenario -> applicable
    soil_spec = validate_gdb_retrieval(
        _case(domain="Soil", expected_component="Soil tool", expected_gdb=False, expected_gdb_question_id=None),
        {**_record(gdb_present=False, tools_used=["soil"]), "plan": {"knowledge_base": False, "soil": True}},
    )
    assert soil_spec["status"] == "na"

    soil_gdb = validate_gdb_retrieval(
        _case(domain="Soil", expected_component="GDB", expected_gdb=True, expected_gdb_question_id="soil-q1"),
        _record(chosen_question_id="soil-q1"),
    )
    assert soil_gdb["status"] == "passed"

    # Unknown domain -> needs_review
    unknown = validate_gdb_retrieval(
        _case(domain="UnknownDomain", expected_component="Unknown", expected_gdb=False, expected_gdb_question_id=None),
        _record(gdb_present=False),
    )
    assert unknown["status"] == "needs_review"


# =============================================================================
# ISSUE 3: RESPONSE LANGUAGE EDGE CASES
# =============================================================================


def test_response_language_nearly_empty_mixed_script_and_empty():
    # 1-char response -> needs_review (not marked passed just for 1 char)
    one_char = validate_response_language(_case(language="Hindi"), _record(final_answer_text="अ"))
    assert one_char["status"] == "needs_review"

    # Mixed script with only a few target-script chars -> failed
    mixed = validate_response_language(
        _case(language="Hindi"),
        _record(final_answer_text="अ आ Apply neem oil spray on your maize crop today."),
    )
    assert mixed["status"] == "failed"

    # Empty response -> missing_evidence
    empty = validate_response_language(_case(language="Hindi"), _record(final_answer_text="   "))
    assert empty["status"] == "missing_evidence"


# =============================================================================
# ISSUE 4: MID-ANSWER LANGUAGE SWITCHING EDGE CASES
# =============================================================================


@pytest.mark.parametrize(
    ("language", "body"),
    [
        ("Hindi", "मक्का की फसल में कीट नियंत्रण के लिए खेत की नियमित जांच करें और नीम का छिड़काव करें।"),
        ("Kannada", "ಮೆಕ್ಕೆಜೋಳ ಬೆಳೆಯಲ್ಲಿ ಕೀಟ ನಿಯಂತ್ರಣಕ್ಕಾಗಿ ನಿಯಮಿತವಾಗಿ ಹೊಲವನ್ನು ಪರಿಶೀಲಿಸಿ ಮತ್ತು ಬೇವಿನ ಎಣ್ಣೆ ಸಿಂಪಡಿಸಿ."),
        ("Tamil", "மக்காச்சோளப் பயிரில் பூச்சி மேலாண்மைக்கு வயலைத் தொடர்ந்து கண்காணித்து வேப்பெண்ணெய் தெளிக்கவும்."),
        ("Punjabi", "ਮੱਕੀ ਦੀ ਫ਼ਸਲ ਵਿੱਚ ਕੀੜੇ ਦੀ ਰੋਕਥਾਮ ਲਈ ਖੇਤ ਦੀ ਨਿਯਮਤ ਜਾਂਚ ਕਰੋ ਅਤੇ ਨਿੰਮ ਦਾ ਛਿੜਕਾਅ ਕਰੋ।"),
        ("Telugu", "మొక్కజొన్న పంటలో పురుగుల నివారణకు పొలాన్ని క్రమం తప్పకుండా పరిశీలించి వేప నూనె పిచికారీ చేయండి."),
    ],
)
def test_language_switching_all_indic_languages_pass(language: str, body: str):
    res = validate_language_switching(_case(language=language), _record(final_answer_text=body))
    assert res["status"] == "passed"


def test_language_switching_starts_english_continues_indic_and_short_phrase():
    # Starts in English and continues in Hindi -> failed
    start_en = (
        "You must check the crop field every morning carefully. "
        "धान की फसल में कीट नियंत्रण के लिए विशेषज्ञ से सलाह लें।"
    )
    res_start = validate_language_switching(_case(language="Hindi"), _record(final_answer_text=start_en))
    assert res_start["status"] == "failed"

    # Short 2-word foreign phrase -> needs_review
    short_phrase = "धान की फसल में कीट नियंत्रण के लिए local expert से सलाह लें और खेत की जांच करें।"
    res_short = validate_language_switching(_case(language="Hindi"), _record(final_answer_text=short_phrase))
    assert res_short["status"] == "needs_review"

    # Very short 1-word answer -> needs_review
    very_short = validate_language_switching(_case(language="Hindi"), _record(final_answer_text="हाँ।"))
    assert very_short["status"] == "needs_review"


# =============================================================================
# ISSUE 5: IST BOUNDARIES & NAIVE TIMESTAMP HANDLING
# =============================================================================


@pytest.mark.parametrize(
    ("dt_utc", "expected_variant"),
    [
        (datetime(2026, 12, 6, 16, 29, tzinfo=timezone.utc), "two_hour"),       # 21:59 IST
        (datetime(2026, 12, 6, 16, 30, tzinfo=timezone.utc), "late_night"),     # 22:00 IST
        (datetime(2026, 12, 6, 18, 29, tzinfo=timezone.utc), "late_night"),     # 23:59 IST
        (datetime(2026, 12, 6, 18, 30, tzinfo=timezone.utc), "early_morning"),  # 00:00 IST
        (datetime(2026, 12, 7, 0, 29, tzinfo=timezone.utc), "early_morning"),   # 05:59 IST
        (datetime(2026, 12, 7, 0, 30, tzinfo=timezone.utc), "two_hour"),        # 06:00 IST
    ],
)
def test_two_hour_disclaimer_exact_ist_boundaries_from_utc(dt_utc: datetime, expected_variant: str):
    script, vocal = "Devanagari", "Hindi"
    testing = get_testing_disclaimer(script, vocal)
    getter = {
        "two_hour": get_two_hour_disclaimer,
        "late_night": get_late_night_disclaimer,
        "early_morning": get_early_morning_disclaimer,
    }[expected_variant]
    full = f"{getter(script, vocal)}\n\n{FOOTER_SEPARATOR}\n\n{testing}"

    res = validate_two_hour_disclaimer(
        _case(language="Hindi", scenario_type="uncovered", expect_two_hour_disclaimer=True),
        _record(final_answer_text=full, translate_path="empty_gdb", executed_at=dt_utc.isoformat()),
    )
    assert res["status"] == "passed"
    assert res["relevant_evidence"]["preferred_variant"] == expected_variant


def test_two_hour_disclaimer_naive_timestamp_returns_needs_review():
    script, vocal = "Devanagari", "Hindi"
    full = f"{get_two_hour_disclaimer(script, vocal)}\n\n{FOOTER_SEPARATOR}\n\n{get_testing_disclaimer(script, vocal)}"
    res = validate_two_hour_disclaimer(
        _case(language="Hindi", scenario_type="uncovered", expect_two_hour_disclaimer=True),
        _record(final_answer_text=full, translate_path="empty_gdb", executed_at="2026-12-06T22:30:00"),
    )
    assert res["status"] == "needs_review"
    assert res["relevant_evidence"]["timestamp_status"] == "naive_timezone"


# =============================================================================
# ISSUE 6: GDB PARITY WITHOUT BASELINE
# =============================================================================


def test_gdb_pending_without_english_baseline_returns_missing_evidence():
    res = validate_gdb_retrieval(
        _case(language="Hindi", expected_gdb_question_id="pending", scenario_type="pending_verification"),
        _record(chosen_question_id="gdb-555"),
        baseline_record=None,
    )
    assert res["status"] == "missing_evidence"
    assert res["passed"] is None
