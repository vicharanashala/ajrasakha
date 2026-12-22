"""Unit & end-to-end integration tests for Task 5D: Result Storage (5A -> 5B -> 5C -> 5D)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from ajrasakha.evaluation.multilingual.execution_adapter import ReplayExecutionAdapter
from ajrasakha.evaluation.multilingual.input_loader import load_unified_test_cases
from ajrasakha.evaluation.multilingual.response_capture import execute_and_capture_batch
from ajrasakha.evaluation.multilingual.result_storage import ResultStorage, ResultStorageError


@pytest.mark.asyncio
async def test_end_to_end_5a_to_5d_with_all_six_languages_unicode_and_reload(tmp_path: Path):
    # 1. Load real normalized cases from Task 5A (weather-001 across all 6 languages)
    bundle = load_unified_test_cases()
    weather_six = [tc for tc in bundle.test_cases if tc.scenario_id == "weather-001"]
    assert len(weather_six) == 6

    unicode_answers = {
        "weather-001__en": "Light rain is expected in Pune tomorrow; postpone spraying.",
        "weather-001__hi": "कल पुणे में हल्की बारिश की संभावना है; छिड़काव टाल दें।",
        "weather-001__kn": "ನಾಳೆ ಪುಣೆಯಲ್ಲಿ ಹಗುರ ಮಳೆಯಾಗುವ ಸಾಧ್ಯತೆಯಿದೆ; ಸಿಂಪಡಣೆ ಮುಂದೂಡಿ.",
        "weather-001__ta": "நாளை புனேவில் லேசான மழை பெய்யக்கூடும்; தெளிப்பைத் தள்ளிவைக்கவும்.",
        "weather-001__pa": "ਕੱਲ੍ਹ ਪੁਣੇ ਵਿੱਚ ਹਲਕੀ ਬਾਰਿਸ਼ ਦੀ ਸੰਭਾਵਨਾ ਹੈ; ਛਿੜਕਾਅ ਟਾਲ ਦਿਓ।",
        "weather-001__te": "రేపు పూణేలో తేలికపాటి వర్షం కురిసే అవకాశం ఉంది; పిచికారీ వాయిదా వేయండి.",
    }
    mocks = {
        cid: {
            "status": "success",
            "response_text": ans,
            "component_used": "weather",
        }
        for cid, ans in unicode_answers.items()
    }
    # Deliberately omit Telugu mock to also verify error capture + storage in the same run
    del mocks["weather-001__te"]

    # 2. Execute via Task 5B ReplayExecutionAdapter & capture via Task 5C
    adapter = ReplayExecutionAdapter(mock_responses=mocks)
    batch = await execute_and_capture_batch(weather_six, adapter)

    # 3. Persist via Task 5D ResultStorage
    storage = ResultStorage(results_dir=tmp_path / "results")
    stored = storage.save_run(batch, execution_mode="replay")

    assert stored.run_id == "run_001"
    assert Path(stored.test_results_path).exists()
    assert Path(stored.execution_errors_path).exists()
    assert Path(stored.run_summary_path).exists()

    # 4. Reload and verify counts + Unicode preservation across all Indic scripts
    loaded = storage.load_run("run_001")
    assert loaded.summary.total_input_cases == 6
    assert loaded.summary.total_attempted == 6
    assert loaded.summary.successful_count == 5
    assert loaded.summary.failed_count == 1
    assert loaded.summary.error_count == 1
    assert len(loaded.results) == 6
    assert len(loaded.errors) == 1
    assert loaded.errors[0].case_id == "weather-001__te"

    by_id = {r.test_case_id: r for r in loaded.results}
    for cid in ("weather-001__en", "weather-001__hi", "weather-001__kn", "weather-001__ta", "weather-001__pa"):
        assert by_id[cid].response_text == unicode_answers[cid]

    # Raw JSON on disk preserves non-ASCII Unicode (ensure_ascii=False)
    raw_json_text = Path(stored.test_results_path).read_text(encoding="utf-8")
    assert "छिड़काव" in raw_json_text
    assert "ಪುಣೆಯಲ್ಲಿ" in raw_json_text
    assert "தள்ளிவைக்கவும்" in raw_json_text
    assert "ਛਿੜਕਾਅ" in raw_json_text
    assert "పూణే" in raw_json_text

    # 5. Previous run protection: next auto-run gets run_002, and explicit duplicate run_001 fails
    stored2 = storage.save_run(batch, execution_mode="replay")
    assert stored2.run_id == "run_002"
    with pytest.raises(ResultStorageError, match="already exists"):
        storage.save_run(batch, execution_mode="replay", run_id="run_001")


def test_result_storage_handles_corrupted_json_and_write_failures(tmp_path: Path, monkeypatch):
    storage = ResultStorage(results_dir=tmp_path / "results")
    run_dir = tmp_path / "results" / "bad_run"
    run_dir.mkdir(parents=True)
    (run_dir / "run_summary.json").write_text("{corrupted", encoding="utf-8")

    with pytest.raises(ResultStorageError, match="Corrupted or invalid JSON"):
        storage.load_summary("bad_run")

    with pytest.raises(ResultStorageError, match="does not exist"):
        storage.load_results("missing_run")

    def _fail_replace(*args, **kwargs):
        raise OSError("Disk full")

    monkeypatch.setattr("ajrasakha.evaluation.multilingual.result_storage.os.replace", _fail_replace)
    with pytest.raises(ResultStorageError, match="Failed to write JSON"):
        storage.save_results(tmp_path / "results" / "io_fail", [])


def test_result_storage_rejects_path_traversal_and_invalid_run_ids(tmp_path: Path):
    storage = ResultStorage(results_dir=tmp_path / "results")
    for bad_id in ("", "   ", ".", "..", "../escape", "a/b", "a\\b", "bad:id"):
        with pytest.raises(ResultStorageError, match="Invalid run_id"):
            storage.create_run_dir(bad_id)
        with pytest.raises(ResultStorageError, match="Invalid run_id"):
            storage.load_run(bad_id)


@pytest.mark.asyncio
async def test_result_storage_overwrite_cleanup_partial_failure_and_load_consistency(
    tmp_path: Path, monkeypatch
):
    bundle = load_unified_test_cases()
    en_case = next(tc for tc in bundle.test_cases if tc.case_id == "weather-001__en")
    adapter = ReplayExecutionAdapter(
        mock_responses={
            "weather-001__en": {"status": "success", "response_text": "Light rain expected."}
        }
    )
    batch = await execute_and_capture_batch([en_case], adapter)
    storage = ResultStorage(results_dir=tmp_path / "results")

    # 1. Overwrite removes stale evaluation artifacts
    stored = storage.save_run(batch, execution_mode="replay", run_id="run_clean")
    stale_eval = Path(stored.run_dir) / "evaluation_results.json"
    stale_eval.write_text("[]", encoding="utf-8")
    storage.save_run(batch, execution_mode="replay", run_id="run_clean", overwrite=True)
    assert not stale_eval.exists()

    # 2. Partial save failure cleans up newly created run directory
    def _fail_save_summary(*args, **kwargs):
        raise ResultStorageError("disk error on summary")

    monkeypatch.setattr(storage, "save_summary", _fail_save_summary)
    with pytest.raises(ResultStorageError, match="disk error on summary"):
        storage.save_run(batch, execution_mode="replay", run_id="run_partial_fail")
    assert not (tmp_path / "results" / "run_partial_fail").exists()
    monkeypatch.undo()

    # 3. Cross-file consistency check in load_run
    summary_path = Path(stored.run_summary_path)
    summary_data = json.loads(summary_path.read_text(encoding="utf-8"))
    summary_data["successful_count"] = 99
    summary_path.write_text(json.dumps(summary_data), encoding="utf-8")
    with pytest.raises(ResultStorageError, match="does not match test_results.json"):
        storage.load_run("run_clean")
