"""Part 4: Actual Project Dataset Validation & Reporting for AjraSakha Project 4."""

from __future__ import annotations

import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ajrasakha.evaluation.multilingual.input_loader import (
    DEFAULT_DATA_DIR,
    DEFAULT_EXPECTATIONS_PATH,
    DEFAULT_SCENARIOS_PATH,
    DEFAULT_TRANSLATIONS_PATH,
    load_unified_test_cases,
)
from ajrasakha.evaluation.multilingual.result_storage import DEFAULT_RESULTS_DIR
from ajrasakha.evaluation.multilingual.schemas import (
    DOMAINS,
    TARGET_LANGUAGES,
    validate_localized_cases,
    validate_scenarios,
)

DEFAULT_GLOSSARY_PATH = DEFAULT_DATA_DIR / "terminology_glossary.json"
DEFAULT_EXPECTED_RESULTS_180_PATH = DEFAULT_DATA_DIR / "expected_results_180.json"
DEFAULT_REPORTS_DIR = Path(__file__).resolve().parent / "reports"


def validate_actual_project_data(
    *,
    scenarios_path: Path = DEFAULT_SCENARIOS_PATH,
    translations_path: Path = DEFAULT_TRANSLATIONS_PATH,
    glossary_path: Path = DEFAULT_GLOSSARY_PATH,
    expected_results_path: Path = DEFAULT_EXPECTED_RESULTS_180_PATH,
    expectations_path: Path = DEFAULT_EXPECTATIONS_PATH,
    results_dir: Path = DEFAULT_RESULTS_DIR,
) -> dict[str, Any]:
    """Validate the actual Project 4 dataset files and return a structured report."""
    errors: list[str] = []
    warnings: list[str] = []

    # 1. Source Scenarios (scenarios_30.json)
    scenarios_raw = json.loads(scenarios_path.read_text(encoding="utf-8"))
    scenario_errors = validate_scenarios(scenarios_raw)
    errors.extend(f"scenarios: {e}" for e in scenario_errors)
    scenario_ids = [s.get("scenario_id") for s in scenarios_raw if isinstance(s, dict)]
    domain_counts = dict(Counter(s.get("domain") for s in scenarios_raw if isinstance(s, dict)))

    # 2. Translations (translations_180.json)
    translations_raw = json.loads(translations_path.read_text(encoding="utf-8"))
    translation_errors = validate_localized_cases(translations_raw, expected_count=180)
    errors.extend(f"translations: {e}" for e in translation_errors)
    t_lang_counts = dict(Counter(c.get("language") for c in translations_raw if isinstance(c, dict)))
    t_status_counts = dict(Counter(c.get("translation_status") for c in translations_raw if isinstance(c, dict)))
    t_review_counts = dict(Counter(c.get("translation_review_state") for c in translations_raw if isinstance(c, dict)))
    t_case_ids = [c.get("case_id") for c in translations_raw if isinstance(c, dict)]
    t_pairs = [(c.get("scenario_id"), c.get("language")) for c in translations_raw if isinstance(c, dict)]
    missing_translations = sum(
        1 for c in translations_raw if isinstance(c, dict) and not (isinstance(c.get("query_text"), str) and c["query_text"].strip())
    )

    # 3. Terminology Glossary (terminology_glossary.json)
    glossary_raw = json.loads(glossary_path.read_text(encoding="utf-8"))
    terms = glossary_raw.get("terms", []) if isinstance(glossary_raw, dict) else []
    term_categories = dict(Counter(t.get("category") for t in terms if isinstance(t, dict)))
    term_val_statuses = dict(Counter(t.get("validation_status") for t in terms if isinstance(t, dict)))
    indic_langs = [l for l in TARGET_LANGUAGES if l != "English"]
    missing_term_slots: dict[str, int] = {l: 0 for l in indic_langs}
    for t in terms:
        if not isinstance(t, dict):
            continue
        trans = t.get("translations") or {}
        for l in indic_langs:
            val = trans.get(l)
            if not isinstance(val, str) or not val.strip():
                missing_term_slots[l] += 1

    # 4. Expected Results (expected_results_180.json)
    expected_180_raw = json.loads(expected_results_path.read_text(encoding="utf-8"))
    exp_case_ids = [r.get("test_case_id") for r in expected_180_raw if isinstance(r, dict)]
    exp_pairs = [(r.get("scenario_id"), r.get("language")) for r in expected_180_raw if isinstance(r, dict)]
    gdb_status_counts = dict(Counter(r.get("gdb_verification_status") for r in expected_180_raw if isinstance(r, dict)))
    exp_val_status_counts = dict(Counter(r.get("validation_status") for r in expected_180_raw if isinstance(r, dict)))
    exp_trans_status_counts = dict(Counter(r.get("translation_verification_status") for r in expected_180_raw if isinstance(r, dict)))

    # Unified input_loader check
    bundle = load_unified_test_cases(
        scenarios_path=scenarios_path,
        translations_path=translations_path,
        expectations_path=expectations_path,
        strict=False,
    )
    if not bundle.summary.is_valid:
        errors.extend(f"input_loader: {e}" for e in bundle.summary.errors)

    # Check missing scenario-language combinations
    expected_pair_set = {(sid, lang) for sid in set(scenario_ids) if sid for lang in TARGET_LANGUAGES}
    missing_pairs = sorted(expected_pair_set - set(t_pairs))

    # 5. Actual Evaluation Runs
    has_results_dir = results_dir.exists()
    stored_runs = (
        [p.name for p in sorted(results_dir.iterdir()) if p.is_dir()]
        if has_results_dir
        else []
    )
    if not stored_runs:
        warnings.append(
            f"No actual Phase 5/6 evaluation runs found at {results_dir}; actual runtime performance has not been evaluated."
        )

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "structural_validation_passed": len(errors) == 0,
        "scenarios": {
            "total": len(scenarios_raw),
            "unique_scenarios": len(set(scenario_ids)),
            "domain_counts": domain_counts,
            "expected_domains": list(DOMAINS),
        },
        "translations": {
            "total": len(translations_raw),
            "unique_case_ids": len(set(t_case_ids)),
            "unique_scenario_language_pairs": len(set(t_pairs)),
            "duplicate_case_ids": len(t_case_ids) - len(set(t_case_ids)),
            "language_counts": t_lang_counts,
            "translation_status_counts": t_status_counts,
            "translation_review_state_counts": t_review_counts,
            "missing_query_text_count": missing_translations,
            "missing_scenario_language_combinations": [f"{s}__{l}" for s, l in missing_pairs],
        },
        "terminology_glossary": {
            "total_terms": len(terms),
            "category_counts": term_categories,
            "validation_status_counts": term_val_statuses,
            "missing_translation_slots_by_language": missing_term_slots,
        },
        "expected_results_180": {
            "total": len(expected_180_raw),
            "unique_case_ids": len(set(exp_case_ids)),
            "unique_scenario_language_pairs": len(set(exp_pairs)),
            "gdb_verification_status_counts": gdb_status_counts,
            "validation_status_counts": exp_val_status_counts,
            "translation_verification_status_counts": exp_trans_status_counts,
        },
        "actual_evaluation_runs": {
            "results_dir": str(results_dir),
            "results_dir_exists": has_results_dir,
            "stored_runs": stored_runs,
        },
        "errors": errors,
        "warnings": warnings,
    }


def write_actual_dataset_validation_reports(
    output_dir: Path = DEFAULT_REPORTS_DIR,
) -> tuple[Path, Path, dict[str, Any]]:
    report = validate_actual_project_data()
    output_dir.mkdir(parents=True, exist_ok=True)
    json_path = output_dir / "actual_dataset_validation.json"
    md_path = output_dir / "actual_dataset_validation.md"

    json_path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    sc = report["scenarios"]
    tr = report["translations"]
    gl = report["terminology_glossary"]
    ex = report["expected_results_180"]
    runs = report["actual_evaluation_runs"]

    md_lines = [
        "# AjraSakha Project 4 — Actual Dataset Validation Report",
        "",
        f"- **Generated At:** {report['generated_at']}",
        f"- **Structural Validation Passed:** `{report['structural_validation_passed']}`",
        "",
        "> **Note:** Structural validation confirms schema completeness and ID alignment only. "
        "It does not imply linguistic verification of machine-draft Indic translations or "
        "ground-truth verification of pending GDB entries.",
        "",
        "## 1. Source Scenarios (`scenarios_30.json`)",
        f"- Total scenarios: {sc['total']} (unique: {sc['unique_scenarios']})",
        f"- Domain distribution: `{json.dumps(sc['domain_counts'])}`",
        "",
        "## 2. Translations (`translations_180.json`)",
        f"- Total records: {tr['total']} (unique case_ids: {tr['unique_case_ids']}, duplicate: {tr['duplicate_case_ids']})",
        f"- Language distribution: `{json.dumps(tr['language_counts'])}`",
        f"- Translation status counts: `{json.dumps(tr['translation_status_counts'])}`",
        f"- Translation review states: `{json.dumps(tr['translation_review_state_counts'])}`",
        f"- Missing `query_text`: {tr['missing_query_text_count']}",
        f"- Missing `(scenario_id, language)` combinations: {len(tr['missing_scenario_language_combinations'])}",
        "",
        "## 3. Terminology Glossary (`terminology_glossary.json`)",
        f"- Total terms: {gl['total_terms']}",
        f"- Categories: `{json.dumps(gl['category_counts'])}`",
        f"- Validation statuses: `{json.dumps(gl['validation_status_counts'])}`",
        f"- Missing translation slots by language: `{json.dumps(gl['missing_translation_slots_by_language'])}`",
        "",
        "## 4. Expected Results (`expected_results_180.json`)",
        f"- Total records: {ex['total']} (unique case_ids: {ex['unique_case_ids']})",
        f"- GDB verification status counts: `{json.dumps(ex['gdb_verification_status_counts'])}`",
        f"- Translation verification status counts: `{json.dumps(ex['translation_verification_status_counts'])}`",
        f"- Overall validation status counts: `{json.dumps(ex['validation_status_counts'])}`",
        "",
        "## 5. Actual Evaluation Run Availability",
        f"- Results directory (`{runs['results_dir']}`): exists={runs['results_dir_exists']}, stored_runs={runs['stored_runs']}",
        "",
        "## 6. Errors & Warnings",
        f"- Errors ({len(report['errors'])}): {report['errors']}",
        f"- Warnings ({len(report['warnings'])}): {report['warnings']}",
        "",
    ]
    md_path.write_text("\n".join(md_lines), encoding="utf-8")
    return json_path, md_path, report
