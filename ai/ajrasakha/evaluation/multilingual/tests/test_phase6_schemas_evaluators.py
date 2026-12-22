"""Offline Phase 6A/6B schema and deterministic evaluator tests."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from ajrasakha.evaluation.multilingual.deterministic_evaluators import (
    evaluate_disclaimer,
    evaluate_language_consistency,
    evaluate_retrieval,
    evaluate_response_language,
    evaluate_terminology,
)
from ajrasakha.evaluation.multilingual.schemas import (
    CriterionEvaluation,
    CriterionId,
    EvaluationEvidence,
    EvaluationStatus,
    ResponseEvaluation,
)


def _criterion(criterion_id: CriterionId, status: EvaluationStatus) -> CriterionEvaluation:
    passed = True if status == EvaluationStatus.PASS else False if status == EvaluationStatus.FAIL else None
    return CriterionEvaluation(
        criterion_id=criterion_id,
        status=status,
        passed=passed,
        explanation="test",
        evaluator_name="test",
    )


def test_valid_criterion_and_evidence_serialization():
    evidence = EvaluationEvidence(evidence_type="response_excerpt", response_excerpt="नमस्ते")
    item = CriterionEvaluation(
        criterion_id=CriterionId.RESPONSE_LANGUAGE,
        status=EvaluationStatus.PASS,
        passed=True,
        explanation="matching script",
        supporting_evidence=[evidence],
        evaluator_name="test",
        confidence=0.9,
    )
    assert item.model_dump(mode="json")["criterion_id"] == "response_language"
    assert CriterionEvaluation.model_validate_json(item.model_dump_json()) == item


def test_response_evaluation_all_pass_and_counts():
    ids = list(CriterionId)
    results = [_criterion(item, EvaluationStatus.PASS) for item in ids]
    response = ResponseEvaluation(
        scenario_id="weather-001",
        domain="Weather",
        expected_response_language="Hindi",
        criterion_results=results,
        overall_status=EvaluationStatus.PASS,
        passed_count=10,
    )
    assert response.passed_count == 10


@pytest.mark.parametrize(
    "status",
    [EvaluationStatus.PENDING, EvaluationStatus.NOT_APPLICABLE, EvaluationStatus.ERROR],
)
def test_non_pass_response_statuses(status):
    result = _criterion(CriterionId.RESPONSE_LANGUAGE, status)
    count_field = {
        EvaluationStatus.PENDING: "pending_count",
        EvaluationStatus.NOT_APPLICABLE: "not_applicable_count",
        EvaluationStatus.ERROR: "error_count",
    }[status]
    response = ResponseEvaluation(
        scenario_id="test",
        domain="Weather",
        expected_response_language="English",
        criterion_results=[result],
        overall_status=status,
        **{count_field: 1},
    )
    assert response.overall_status == status


def test_duplicate_criterion_and_bad_confidence_and_counts():
    duplicate = _criterion(CriterionId.RESPONSE_LANGUAGE, EvaluationStatus.PASS)
    with pytest.raises(ValidationError):
        ResponseEvaluation(
            scenario_id="test",
            domain="Weather",
            expected_response_language="English",
            criterion_results=[duplicate, duplicate],
            overall_status=EvaluationStatus.PASS,
            passed_count=2,
        )
    with pytest.raises(ValidationError):
        CriterionEvaluation(
            criterion_id=CriterionId.RESPONSE_LANGUAGE,
            status=EvaluationStatus.PASS,
            passed=True,
            explanation="test",
            evaluator_name="test",
            confidence=1.1,
        )
    with pytest.raises(ValidationError):
        ResponseEvaluation(
            scenario_id="test",
            domain="Weather",
            expected_response_language="English",
            criterion_results=[duplicate],
            overall_status=EvaluationStatus.PASS,
            passed_count=0,
        )


def test_response_status_cannot_contradict_fail():
    failed = _criterion(CriterionId.RESPONSE_LANGUAGE, EvaluationStatus.FAIL)
    with pytest.raises(ValidationError):
        ResponseEvaluation(
            scenario_id="test",
            domain="Weather",
            expected_response_language="English",
            criterion_results=[failed],
            overall_status=EvaluationStatus.PASS,
            failed_count=1,
        )


def test_retrieval_weather_and_missing_metadata():
    scenario = {"scenario_id": "weather-001", "domain": "Weather", "expected_component": "weather_tool"}
    correct = evaluate_retrieval(scenario, {"component_used": "weather_tool", "gdb_retrieval_status": "not_applicable"})
    assert correct.status == EvaluationStatus.PASS
    wrong = evaluate_retrieval(scenario, {"component_used": "daily_price_tool"})
    assert wrong.status == EvaluationStatus.FAIL
    missing = evaluate_retrieval(scenario, {})
    assert missing.status == EvaluationStatus.PENDING


def test_retrieval_gdb_and_uncovered():
    pest = {"scenario_id": "pest-001", "domain": "Pest", "expected_component": "GDB", "scenario_type": "covered"}
    verified_record = {
        "component_used": "golden_dataset",
        "gdb_retrieval_status": "verified",
        "gdb_ids": ["gdb-101"],
        "golden_retrieval_audit": {"status": "selected", "selected_question_id": "gdb-101"},
        "gdb_tool_message": {
            "exact_match": {
                "question_id": "gdb-101",
                "answer": "Monitor the crop.",
            }
        },
    }
    gdb = evaluate_retrieval(pest, verified_record)
    assert gdb.status == EvaluationStatus.PASS
    id_only = evaluate_retrieval(pest, {
        "component_used": "golden_dataset",
        "gdb_retrieval_status": "pending_verification",
        "gdb_ids": ["gdb-101"],
    })
    assert id_only.status == EvaluationStatus.PENDING
    chosen_only = evaluate_retrieval(pest, {
        "component_used": "golden_dataset",
        "gdb_retrieval_status": "pending_verification",
        "chosen_question_id": "gdb-101",
    })
    assert chosen_only.status == EvaluationStatus.PENDING
    pending = evaluate_retrieval(pest, {"component_used": "golden_dataset", "gdb_retrieval_status": "pending_verification"})
    assert pending.status == EvaluationStatus.PENDING
    uncovered = evaluate_retrieval(pest, {"component_used": None, "gdb_retrieval_status": "unavailable"}, {"coverage_status": "uncovered"})
    assert uncovered.status == EvaluationStatus.NOT_APPLICABLE


@pytest.mark.parametrize(
    ("language", "script", "text"),
    [
        ("English", "English", "Monitor the crop regularly and use recommended practices."),
        ("Hindi", "Devanagari", "फसल की नियमित निगरानी करें और अनुशंसित उपाय अपनाएं।"),
        ("Kannada", "Kannada", "ಬೆಳೆಯ ನಿಯಮಿತ ಅವಲೋಕನ ಮಾಡಿ ಮತ್ತು ಶಿಫಾರಸು ಮಾಡಿದ ವಿಧಾನವನ್ನು ಬಳಸಿ."),
        ("Tamil", "Tamil", "பயிரை தொடர்ந்து கண்காணித்து பரிந்துரைக்கப்பட்ட முறைகளை பயன்படுத்துங்கள்."),
        ("Punjabi", "Gurmukhi", "ਫਸਲ ਦੀ ਨਿਯਮਿਤ ਨਿਗਰਾਨੀ ਕਰੋ ਅਤੇ ਸਿਫਾਰਸ਼ ਕੀਤੇ ਤਰੀਕਿਆਂ ਦੀ ਵਰਤੋਂ ਕਰੋ।"),
        ("Telugu", "Telugu", "పంటను క్రమంగా పరిశీలించి సిఫార్సు చేసిన పద్ధతులను అనుసరించండి."),
    ],
)
def test_response_language_all_supported(language, script, text):
    result = evaluate_response_language(
        {"language": language, "script_language": script},
        {"response_text": text, "detected_language": language},
    )
    assert result.status == EvaluationStatus.PASS


def test_response_language_wrong_and_short():
    wrong = evaluate_response_language(
        {"language": "Tamil", "script_language": "Tamil"},
        {"response_text": "இந்த உரை தமிழில் இல்லை என்று கருதப்படுகிறது " * 3, "detected_language": "Tamil"},
    )
    # The text is actually Tamil; verify a Latin wrong-script response instead.
    wrong = evaluate_response_language(
        {"language": "Tamil", "script_language": "Tamil"},
        {"response_text": "Please monitor the field regularly and apply the recommended treatment.", "detected_language": "English"},
    )
    assert wrong.status == EvaluationStatus.FAIL
    short = evaluate_response_language(
        {"language": "Hindi", "script_language": "Devanagari"},
        {"response_text": "हां", "detected_language": "Hindi"},
    )
    assert short.status == EvaluationStatus.PENDING


def test_disclaimer_unverified_na_and_missing():
    pending = evaluate_disclaimer(
        {"requires_two_hour_disclaimer": None, "disclaimer_verification_status": "pending_verification"},
        {"response_text": "Some answer"},
    )
    assert pending.status == EvaluationStatus.PENDING
    na = evaluate_disclaimer(
        {"requires_two_hour_disclaimer": False, "disclaimer_verification_status": "verified"},
        {"response_text": "No expert follow-up disclaimer is needed."},
    )
    assert na.status == EvaluationStatus.NOT_APPLICABLE


def test_language_consistency_switching_and_short():
    consistent = evaluate_language_consistency(
        {"language": "English", "script_language": "English"},
        {"response_text": "Monitor the crop regularly and use the recommended IPM treatment."},
    )
    assert consistent.status == EvaluationStatus.PASS
    mixed = evaluate_language_consistency(
        {"language": "Hindi", "script_language": "Devanagari"},
        {"response_text": ("फसल की देखभाल करें। " * 3) + "monitor monitor monitor monitor monitor"},
    )
    assert mixed.status in {EvaluationStatus.FAIL, EvaluationStatus.PENDING}
    short = evaluate_language_consistency(
        {"language": "English", "script_language": "English"},
        {"response_text": "Yes"},
    )
    assert short.status == EvaluationStatus.PENDING


def test_terminology_verified_missing_and_alternative(tmp_path: Path):
    glossary = {
        "terms": [
            {
                "canonical_en": "Tomato",
                "category": "crop",
                "translations": {"Hindi": "टमाटर"},
                "validation_status": "validated",
                "accepted_transliterations": ["tamatar"],
            }
        ]
    }
    path = tmp_path / "glossary.json"
    path.write_text(json.dumps(glossary), encoding="utf-8")
    scenario = {
        "language": "Hindi",
        "terminology_validation_required": True,
        "relevant_terminology": ["Tomato"],
    }
    correct = evaluate_terminology(scenario, {"response_text": "टमाटर की फसल में नियमित निगरानी करें।"}, path)
    assert correct.status == EvaluationStatus.PASS
    alt = evaluate_terminology(scenario, {"response_text": "tamatar ki fasal ki dekhbhal karein"}, path)
    assert alt.status == EvaluationStatus.PASS
    missing = evaluate_terminology(
        {"language": "Hindi", "terminology_validation_required": True, "relevant_terminology": ["Wheat"]},
        {"response_text": "गेहूं की देखभाल करें"},
        path,
    )
    assert missing.status == EvaluationStatus.PENDING


def test_missing_detected_language_never_passes_from_expected_language():
    missing = evaluate_response_language(
        {"language": "Punjabi", "script_language": "Gurmukhi"},
        {
            "response_text": "ਫਸਲ ਦੀ ਨਿਗਰਾਨੀ ਕਰੋ ਅਤੇ ਸਿਫਾਰਸ਼ ਕੀਤੀਆਂ ਹਦਾਇਤਾਂ ਅਪਣਾਓ",
        },
    )
    assert missing.status == EvaluationStatus.PENDING

    different = evaluate_response_language(
        {"language": "Punjabi", "script_language": "Gurmukhi"},
        {
            "response_text": "Monitor the field and follow the recommended treatment.",
            "detected_language": "English",
        },
    )
    assert different.status == EvaluationStatus.FAIL


def test_retrieval_tools_used_later_wrong_failed_and_unknown():
    scenario = {
        "domain": "Weather",
        "scenario_type": "covered",
        "expected_component": "weather_tool",
    }
    later = evaluate_retrieval(
        scenario,
        {"tools_used": ["location_information_tool", "weather", "weather_tool"]},
    )
    assert later.status == EvaluationStatus.PASS

    wrong = evaluate_retrieval(
        scenario,
        {"tools_used": ["daily_price_tool", "location_information_tool"]},
    )
    assert wrong.status == EvaluationStatus.FAIL

    failed = evaluate_retrieval(
        {"domain": "Pest", "scenario_type": "covered", "expected_component": "GDB"},
        {
            "component_used": "golden_dataset",
            "gdb_retrieval_status": "failed",
            "tools_used": ["gdb"],
        },
    )
    assert failed.status == EvaluationStatus.FAIL

    unknown = evaluate_retrieval(
        {"domain": "Pest", "scenario_type": "covered", "expected_component": "GDB"},
        {
            "component_used": "golden_dataset",
            "gdb_retrieval_status": "mystery_status",
        },
    )
    assert unknown.status == EvaluationStatus.PENDING


@pytest.mark.parametrize(
    ("language", "script"),
    [
        ("English", "English"),
        ("Hindi", "Devanagari"),
        ("Kannada", "Kannada"),
        ("Tamil", "Tamil"),
        ("Punjabi", "Gurmukhi"),
        ("Telugu", "Telugu"),
    ],
)
def test_disclaimer_required_status_normalization_and_na(language, script):
    pending = evaluate_disclaimer(
        {
            "language": language,
            "script_language": script,
            "requires_two_hour_disclaimer": True,
            "disclaimer_verification_status": " Pending_Verification ",
        },
        {"response_text": "Synthetic answer"},
    )
    assert pending.status == EvaluationStatus.PENDING

    not_required = evaluate_disclaimer(
        {
            "language": language,
            "script_language": script,
            "requires_two_hour_disclaimer": False,
            "disclaimer_verification_status": " VERIFIED ",
        },
        {"response_text": "Synthetic answer"},
    )
    assert not_required.status == EvaluationStatus.NOT_APPLICABLE


def test_terminology_unverified_malformed_and_not_required(tmp_path: Path):
    draft = {
        "terms": [{
            "canonical_en": "Pesticide",
            "category": "pesticide",
            "translations": {"Hindi": "कीटनाशक"},
            "validation_status": "pending_expert_validation",
            "accepted_transliterations": ["keetnashak"],
        }]
    }
    draft_path = tmp_path / "draft.json"
    draft_path.write_text(json.dumps(draft), encoding="utf-8")
    scenario = {
        "language": "Hindi",
        "terminology_validation_required": True,
        "relevant_terminology": ["Pesticide"],
    }
    assert evaluate_terminology(
        scenario,
        {"response_text": "कीटनाशक का उपयोग विशेषज्ञ सलाह से करें"},
        draft_path,
    ).status == EvaluationStatus.PENDING

    malformed = tmp_path / "malformed.json"
    malformed.write_text("{bad", encoding="utf-8")
    assert evaluate_terminology(scenario, {"response_text": "कीटनाशक"}, malformed).status == EvaluationStatus.ERROR

    assert evaluate_terminology(
        {"terminology_validation_required": False},
        {"response_text": "Any terminology"},
        malformed,
    ).status == EvaluationStatus.NOT_APPLICABLE


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("confidence", True),
        ("score", True),
        ("confidence", 1.1),
        ("score", -0.1),
    ],
)
def test_boolean_and_out_of_range_numeric_scores(field, value):
    kwargs = {
        "criterion_id": CriterionId.RESPONSE_LANGUAGE,
        "status": EvaluationStatus.PASS,
        "passed": True,
        "explanation": "test",
        "evaluator_name": "test",
    }
    kwargs[field] = value
    with pytest.raises(ValidationError):
        CriterionEvaluation(**kwargs)
