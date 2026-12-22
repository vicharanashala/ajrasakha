"""End-to-end integration tests for Task 5E (multilingual_runner.py) and Task 5F (cli.py)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from ajrasakha.evaluation.multilingual.cli import main as cli_main
from ajrasakha.evaluation.multilingual.input_loader import load_unified_test_cases
from ajrasakha.evaluation.multilingual.multilingual_runner import (
    inspect_stored_run,
    list_stored_runs,
    run_multilingual_suite,
)
from ajrasakha.evaluation.multilingual.runner import LiveExecutionBlockedError


def _build_full_180_mocks() -> dict[str, dict[str, Any]]:
    bundle = load_unified_test_cases()
    sample_text_by_lang = {
        "English": "Monitor your crop regularly and follow official local guidance.",
        "Hindi": "अपनी फसल की नियमित निगरानी करें और स्थानीय कृषि सलाह का पालन करें।",
        "Kannada": "ನಿಮ್ಮ ಬೆಳೆಯನ್ನು ನಿಯಮಿತವಾಗಿ ಪರಿಶೀಲಿಸಿ ಮತ್ತು ಸ್ಥಳೀಯ ಕೃಷಿ ಸಲಹೆಯನ್ನು ಅನುಸರಿಸಿ.",
        "Tamil": "உங்கள் பயிரைத் தொடர்ந்து கண்காணித்து உள்ளூர் வேளாண் ஆலோசனையைப் பின்பற்றவும்.",
        "Punjabi": "ਆਪਣੀ ਫ਼ਸਲ ਦੀ ਨਿਯਮਤ ਨਿਗਰਾਨੀ ਕਰੋ ਅਤੇ ਸਥਾਨਕ ਖੇਤੀ ਸਲਾਹ ਦੀ ਪਾਲਣਾ ਕਰੋ।",
        "Telugu": "మీ పంటను క్రమం తప్పకుండా పరిశీలించి స్థానిక వ్యవసాయ సలహాను పాటించండి.",
    }
    mocks: dict[str, dict[str, Any]] = {}
    for tc in bundle.test_cases:
        comp = "gdb" if tc.expected_component.value == "golden_dataset" else tc.expected_component.value
        entry: dict[str, Any] = {
            "status": "success",
            "response_text": sample_text_by_lang[tc.language],
            "component_used": comp,
        }
        if comp == "gdb":
            entry["chosen_question_id"] = "gdb-mock-1"
        mocks[tc.case_id] = entry
    return mocks


def test_1_full_offline_replay_execution_all_180_cases(tmp_path: Path):
    mocks = _build_full_180_mocks()
    out = run_multilingual_suite(
        mode="replay",
        mock_responses=mocks,
        results_dir=tmp_path / "results",
        enable_semantic=False,
    )
    assert out["run_id"] == "run_001"
    s = out["summary"]
    assert s["total_source_scenarios"] == 30
    assert s["total_expected_test_cases"] == 180
    assert s["total_input_cases"] == 180
    assert s["total_attempted"] == 180
    assert s["successful_count"] == 180
    assert s["failed_count"] == 0
    assert s["error_count"] == 0
    assert s["execution_success_rate"] == 100.0
    assert s["evaluation_count"] == 180

    for p in out["paths"].values():
        assert Path(p).exists()

    reloaded = inspect_stored_run("run_001", results_dir=tmp_path / "results")
    assert len(reloaded["results"]) == 180
    assert len(reloaded["evaluation_results"]) == 180
    assert reloaded["summary"]["run_id"] == "run_001"


def test_2_partial_execution_subset_counts_accurate(tmp_path: Path):
    mocks = _build_full_180_mocks()
    out = run_multilingual_suite(
        mode="replay",
        mock_responses=mocks,
        max_cases=5,
        results_dir=tmp_path / "results",
    )
    s = out["summary"]
    assert s["total_source_scenarios"] == 30
    assert s["total_expected_test_cases"] == 180
    assert s["total_input_cases"] == 5
    assert s["total_attempted"] == 5
    assert s["successful_count"] == 5
    assert len(out["results"]) == 5


def test_3_failure_isolation_continues_remaining_cases(tmp_path: Path):
    mocks = _build_full_180_mocks()
    # Remove 2 mocks and mark 1 as error
    del mocks["weather-001__hi"]
    del mocks["weather-001__ta"]
    mocks["weather-001__en"] = {"status": "error", "error_message": "Simulated backend error"}

    out = run_multilingual_suite(
        mode="replay",
        scenario_ids=["weather-001"],
        mock_responses=mocks,
        results_dir=tmp_path / "results",
    )
    s = out["summary"]
    assert s["total_input_cases"] == 6
    assert s["successful_count"] == 3
    assert s["failed_count"] == 3
    assert s["error_count"] == 3
    assert len(out["errors"]) == 3


def test_4_language_and_domain_filtering(tmp_path: Path):
    mocks = _build_full_180_mocks()
    res_lang = run_multilingual_suite(
        mode="replay",
        languages=["Punjabi"],
        mock_responses=mocks,
        results_dir=tmp_path / "results",
    )
    assert res_lang["summary"]["total_input_cases"] == 30
    assert all(r["language"] == "Punjabi" for r in res_lang["results"])

    res_dom = run_multilingual_suite(
        mode="replay",
        domains=["Weather"],
        mock_responses=mocks,
        results_dir=tmp_path / "results",
    )
    assert res_dom["summary"]["total_input_cases"] == 36
    assert all(r["domain"] == "Weather" for r in res_dom["results"])

    res_combo = run_multilingual_suite(
        mode="replay",
        languages=["Hindi"],
        domains=["Pest"],
        mock_responses=mocks,
        results_dir=tmp_path / "results",
    )
    assert res_combo["summary"]["total_input_cases"] == 6
    assert all(r["language"] == "Hindi" and r["domain"] == "Pest" for r in res_combo["results"])


def test_5_live_mode_safety_and_blocks_without_confirm(tmp_path: Path):
    with pytest.raises(LiveExecutionBlockedError, match="confirm_live=True"):
        run_multilingual_suite(
            mode="live",
            confirm_live=False,
            max_cases=1,
            results_dir=tmp_path / "results",
        )


def test_6_and_7_cli_commands_and_persistence_unicode(tmp_path: Path, capsys):
    # Help
    with pytest.raises(SystemExit) as exc_help:
        cli_main(["--help"])
    assert exc_help.value.code == 0
    capsys.readouterr()

    # Validate
    rc_val = cli_main(["validate", "--json"])
    assert rc_val == 0
    val_json = json.loads(capsys.readouterr().out)
    assert val_json["is_valid"] is True
    assert val_json["scenarios_loaded"] == 30

    # List
    rc_list = cli_main(["list", "--language", "Hindi", "--domain", "Pest", "--json"])
    assert rc_list == 0
    list_json = json.loads(capsys.readouterr().out)
    assert list_json["total_valid_test_cases"] == 6

    # Live blocked via CLI -> exit code 2
    rc_live_blocked = cli_main(["run", "--mode", "live", "--max-cases", "1"])
    assert rc_live_blocked == 2
    capsys.readouterr()

    # Replay run via CLI with mock file
    mocks = _build_full_180_mocks()
    mock_file = tmp_path / "mocks.json"
    mock_file.write_text(json.dumps(mocks, ensure_ascii=False), encoding="utf-8")
    results_dir = tmp_path / "results"

    rc_run1 = cli_main(
        [
            "run",
            "--mode",
            "replay",
            "--mock-file",
            str(mock_file),
            "--language",
            "Hindi",
            "--domain",
            "Weather",
            "--results-dir",
            str(results_dir),
            "--json",
        ]
    )
    assert rc_run1 == 0
    run1_out = json.loads(capsys.readouterr().out)
    assert run1_out["run_id"] == "run_001"

    # Second run does not overwrite run_001
    rc_run2 = cli_main(
        [
            "run",
            "--mode",
            "replay",
            "--mock-file",
            str(mock_file),
            "--max-cases",
            "2",
            "--results-dir",
            str(results_dir),
            "--json",
        ]
    )
    assert rc_run2 == 0
    run2_out = json.loads(capsys.readouterr().out)
    assert run2_out["run_id"] == "run_002"

    # Runs history command
    rc_runs = cli_main(["runs", "--results-dir", str(results_dir), "--json"])
    assert rc_runs == 0
    runs_list = json.loads(capsys.readouterr().out)
    assert [r["run_id"] for r in runs_list] == ["run_001", "run_002"]

    # Inspect command
    rc_insp = cli_main(
        [
            "inspect",
            "--run-id",
            "run_001",
            "--results-dir",
            str(results_dir),
            "--show-failed",
            "--show-matrix",
            "--json",
        ]
    )
    assert rc_insp == 0
    insp_out = json.loads(capsys.readouterr().out)
    assert insp_out["summary"]["successful_count"] == 6
    assert "language_quality_matrix" in insp_out

    # Invalid run_id returns 1
    rc_missing = cli_main(["inspect", "--run-id", "does_not_exist", "--results-dir", str(results_dir)])
    assert rc_missing == 1
    capsys.readouterr()

    # Unicode preserved on disk
    raw_text = Path(run1_out["paths"]["test_results"]).read_text(encoding="utf-8")
    assert "अपनी फसल की नियमित निगरानी" in raw_text
    assert len(list_stored_runs(results_dir)) == 2


@pytest.mark.asyncio
async def test_runner_max_cases_zero_negative_and_validator_metadata_forwarding(tmp_path: Path):
    from ajrasakha.evaluation.multilingual.input_loader import load_unified_test_cases
    from ajrasakha.evaluation.multilingual.multilingual_runner import (
        _to_validator_record_dict,
        run_multilingual_suite_async,
        select_test_cases,
    )
    from ajrasakha.evaluation.multilingual.response_capture import CapturedTestResult

    bundle = load_unified_test_cases()
    assert select_test_cases(bundle.test_cases, max_cases=0) == []
    with pytest.raises(ValueError, match="max_cases must be >= 0"):
        select_test_cases(bundle.test_cases, max_cases=-1)

    cap = CapturedTestResult(
        scenario_id="pest-001",
        domain="Pest",
        language="Hindi",
        original_query="q",
        translated_query="q_hi",
        test_case_id="pest-001__hi",
        execution_mode="replay",
        execution_status="success",
        is_mock_data=True,
        execution_timestamp="2026-01-01T00:00:00Z",
        execution_duration=0.1,
        response_text="उत्तर",
        response_language=None,
        script_language="Devanagari",
        component_used="gdb",
        gdb_ids=["Q_123"],
        gdb_retrieval_status="pending_verification",
        retrieval_metadata={
            "golden_retrieval_audit": {"status": "selected", "selected_question_id": "Q_123"},
            "exact_match": {"question_id": "Q_123"},
            "translate_path": True,
        },
        expected_component="golden_dataset",
        expected_coverage="covered",
        expected_gdb_status="pending_verification",
        expected_validation_status="needs_review",
    )
    rec = _to_validator_record_dict(cap)
    assert rec["vocal_language"] is None
    assert rec["script_language"] == "Devanagari"
    assert rec["exact_match"] == {"question_id": "Q_123"}
    assert rec["translate_path"] is True

    # Missing English baseline yields missing_evidence for gdb_retrieval
    out = await run_multilingual_suite_async(
        languages=["Hindi"],
        scenario_ids=["pest-001"],
        mock_responses={
            "pest-001__hi": {
                "status": "success",
                "response_text": "यह उत्तर केवल हिंदी में है ताकि भाषा जांच सही रहे।",
                "component_used": "gdb",
                "gdb_ids": ["Q_123"],
            }
        },
        results_dir=tmp_path / "results",
    )
    assert out["summary"]["evaluation_attempted"] == 1
    ev = out["evaluation_results"][0]
    assert ev["deterministic"]["criteria"]["gdb_retrieval"]["status"] == "missing_evidence"


def test_cli_filters_case_id_validation_corrupted_runs_and_inspect_eval(tmp_path: Path, capsys):
    # Invalid language/domain filters return exit code 1
    assert cli_main(["run", "--language", "French"]) == 1
    capsys.readouterr()
    assert cli_main(["run", "--domain", "Space"]) == 1
    capsys.readouterr()
    assert cli_main(["list", "--language", "French"]) == 1
    capsys.readouterr()

    mocks = _build_full_180_mocks()
    mock_file = tmp_path / "mocks.json"
    mock_file.write_text(json.dumps(mocks, ensure_ascii=False), encoding="utf-8")
    results_dir = tmp_path / "results"

    rc = cli_main(
        [
            "run",
            "--mode",
            "replay",
            "--mock-file",
            str(mock_file),
            "--case-id",
            "weather-001__en",
            "--case-id",
            "weather-001__hi",
            "--results-dir",
            str(results_dir),
            "--json",
        ]
    )
    assert rc == 0
    run_out = json.loads(capsys.readouterr().out)
    assert run_out["summary"]["total_attempted"] == 2

    # Corrupted run directory is reported in `runs`, not silently skipped
    corrupted = results_dir / "run_corrupted"
    corrupted.mkdir(parents=True)
    (corrupted / "run_summary.json").write_text("{bad json", encoding="utf-8")
    assert cli_main(["runs", "--results-dir", str(results_dir), "--json"]) == 0
    runs_out = json.loads(capsys.readouterr().out)
    assert any(r["run_id"] == "run_corrupted" and r.get("status") == "corrupted_or_incomplete" for r in runs_out)

    # Inspect --show-eval --case-id filters evaluation_results
    assert (
        cli_main(
            [
                "inspect",
                "--run-id",
                run_out["run_id"],
                "--results-dir",
                str(results_dir),
                "--show-eval",
                "--case-id",
                "weather-001__hi",
                "--json",
            ]
        )
        == 0
    )
    insp_out = json.loads(capsys.readouterr().out)
    assert len(insp_out["evaluation_results"]) == 1
    assert insp_out["evaluation_results"][0]["case_id"] == "weather-001__hi"
