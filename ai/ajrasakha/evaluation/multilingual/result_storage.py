"""Task 5D: Persistent UTF-8 JSON Result Storage for Phase 5 execution runs."""

from __future__ import annotations

import json
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any, Optional

from pydantic import BaseModel, ConfigDict, Field, StrictFloat, StrictInt, StrictStr

from ajrasakha.evaluation.multilingual.execution_adapter import ExecutionMode
from ajrasakha.evaluation.multilingual.response_capture import (
    CaptureBatchResult,
    CapturedTestResult,
    ExecutionErrorRecord,
)
from ajrasakha.evaluation.multilingual.schemas import ResponseEvaluation

DEFAULT_RESULTS_DIR = Path(__file__).resolve().parent / "results"
_RUN_ID_PATTERN = re.compile(r"^[A-Za-z0-9._-]+$")
_KNOWN_RUN_FILES = (
    "test_results.json",
    "execution_errors.json",
    "run_summary.json",
    "evaluation_results.json",
    "language_quality_matrix.json",
)


class ResultStorageError(RuntimeError):
    """Raised when saving or loading persistent run results fails."""


class RunSummary(BaseModel):
    """Run metadata computed from actual captured execution records."""

    model_config = ConfigDict(extra="allow")

    run_id: StrictStr
    start_time: StrictStr
    end_time: StrictStr
    execution_mode: ExecutionMode
    total_input_cases: StrictInt
    total_attempted: StrictInt
    successful_count: StrictInt
    partial_count: StrictInt
    failed_count: StrictInt
    blocked_count: StrictInt = 0
    skipped_count: StrictInt
    duplicate_count: StrictInt = 0
    total_captured: StrictInt = 0
    error_count: StrictInt
    total_duration: StrictFloat


class StoredRunPaths(BaseModel):
    """Filesystem paths created for a stored evaluation run."""

    model_config = ConfigDict(extra="forbid")

    run_id: StrictStr
    run_dir: StrictStr
    test_results_path: StrictStr
    execution_errors_path: StrictStr
    run_summary_path: StrictStr


class StoredRunData(BaseModel):
    """Complete loaded run payload."""

    model_config = ConfigDict(extra="forbid")

    summary: RunSummary
    results: list[CapturedTestResult]
    errors: list[ExecutionErrorRecord]
    evaluations: list[ResponseEvaluation] = Field(default_factory=list)


def build_run_summary(
    *,
    run_id: str,
    execution_mode: ExecutionMode,
    batch: CaptureBatchResult,
) -> RunSummary:
    """Compute run summary counts strictly from actual captured records."""
    successful = sum(1 for r in batch.results if r.execution_status == "success")
    partial = sum(1 for r in batch.results if r.execution_status == "partial")
    failed = sum(1 for r in batch.results if r.execution_status == "failed")
    blocked = sum(1 for r in batch.results if r.execution_status == "blocked")
    skipped = sum(1 for r in batch.results if r.execution_status == "skipped")
    attempted = len(batch.results) - skipped

    return RunSummary(
        run_id=run_id,
        start_time=batch.start_time,
        end_time=batch.end_time,
        execution_mode=execution_mode,
        total_input_cases=batch.total_input_cases,
        total_attempted=attempted,
        successful_count=successful,
        partial_count=partial,
        failed_count=failed,
        blocked_count=blocked,
        skipped_count=skipped,
        duplicate_count=len(batch.duplicate_case_ids),
        total_captured=len(batch.results),
        error_count=len(batch.errors),
        total_duration=batch.total_duration,
    )


def _atomic_write_json(path: Path, payload: Any) -> None:
    """Atomically write UTF-8 JSON preserving Indian-language Unicode characters."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        serialized = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
        fd, tmp_name = tempfile.mkstemp(
            prefix=f".{path.name}.",
            suffix=".tmp",
            dir=str(path.parent),
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(serialized)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp_name, path)
        except Exception:
            if os.path.exists(tmp_name):
                os.unlink(tmp_name)
            raise
    except Exception as exc:
        raise ResultStorageError(f"Failed to write JSON to {path}: {exc}") from exc


def _read_json(path: Path) -> Any:
    if not path.exists():
        raise ResultStorageError(f"Stored file does not exist: {path}")
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise ResultStorageError(f"Unable to read {path}: {exc}") from exc
    try:
        return json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ResultStorageError(f"Corrupted or invalid JSON in {path}: {exc}") from exc


class ResultStorage:
    """Persistent JSON storage manager for Phase 5 evaluation runs."""

    def __init__(self, results_dir: Path = DEFAULT_RESULTS_DIR) -> None:
        self.results_dir = Path(results_dir)

    def _next_auto_run_id(self) -> str:
        self.results_dir.mkdir(parents=True, exist_ok=True)
        idx = 1
        while True:
            candidate = f"run_{idx:03d}"
            if not (self.results_dir / candidate).exists():
                return candidate
            idx += 1

    def _validate_run_id(self, run_id: str) -> str:
        if not isinstance(run_id, str) or not run_id.strip():
            raise ResultStorageError("Invalid run_id: must be a non-empty string.")
        cleaned = run_id.strip()
        if (
            cleaned in {".", ".."}
            or "/" in cleaned
            or "\\" in cleaned
            or ":" in cleaned
            or "\x00" in cleaned
            or ".." in cleaned
            or not _RUN_ID_PATTERN.fullmatch(cleaned)
        ):
            raise ResultStorageError(
                f"Invalid run_id {run_id!r}: must match ^[A-Za-z0-9._-]+$ without path traversal."
            )
        base = self.results_dir.resolve()
        candidate = (base / cleaned).resolve()
        if candidate.parent != base:
            raise ResultStorageError(
                f"Invalid run_id {run_id!r}: resolves outside results directory."
            )
        return cleaned

    def create_run_dir(self, run_id: Optional[str] = None, *, overwrite: bool = False) -> tuple[str, Path]:
        """Create and return ``(run_id, run_dir)``, protecting previous runs by default."""
        try:
            self.results_dir.mkdir(parents=True, exist_ok=True)
            resolved_id = self._next_auto_run_id() if run_id is None else self._validate_run_id(run_id)
            run_dir = self.results_dir / resolved_id
            if run_dir.exists():
                if not overwrite:
                    raise ResultStorageError(
                        f"Run directory already exists for run_id={resolved_id!r}; "
                        "refusing to overwrite previous execution results."
                    )
                for fname in _KNOWN_RUN_FILES:
                    (run_dir / fname).unlink(missing_ok=True)
            run_dir.mkdir(parents=True, exist_ok=True)
            return resolved_id, run_dir
        except ResultStorageError:
            raise
        except OSError as exc:
            raise ResultStorageError(f"Unable to create run directory under {self.results_dir}: {exc}") from exc

    def save_results(self, run_dir: Path, results: list[CapturedTestResult]) -> Path:
        path = Path(run_dir) / "test_results.json"
        _atomic_write_json(path, [r.model_dump(mode="json") for r in results])
        return path

    def save_errors(self, run_dir: Path, errors: list[ExecutionErrorRecord]) -> Path:
        path = Path(run_dir) / "execution_errors.json"
        _atomic_write_json(path, [e.model_dump(mode="json") for e in errors])
        return path

    def save_summary(self, run_dir: Path, summary: RunSummary) -> Path:
        path = Path(run_dir) / "run_summary.json"
        _atomic_write_json(path, summary.model_dump(mode="json"))
        return path

    def save_evaluations(
        self,
        run_dir: Path,
        evaluations: list[ResponseEvaluation],
    ) -> Path:
        """Persist consolidated Phase 6 evaluations without modifying captured results."""
        path = Path(run_dir) / "evaluation_results.json"
        _atomic_write_json(path, [item.model_dump(mode="json") for item in evaluations])
        return path

    def save_run(
        self,
        batch: CaptureBatchResult,
        *,
        execution_mode: ExecutionMode,
        run_id: Optional[str] = None,
        overwrite: bool = False,
        evaluations: Optional[list[ResponseEvaluation]] = None,
    ) -> StoredRunPaths:
        """Save results, errors, and run summary into a unique run directory."""
        existed_before = bool(run_id is not None and (self.results_dir / run_id.strip()).exists())
        resolved_id, run_dir = self.create_run_dir(run_id, overwrite=overwrite)
        try:
            summary = build_run_summary(
                run_id=resolved_id,
                execution_mode=execution_mode,
                batch=batch,
            )
            results_path = self.save_results(run_dir, batch.results)
            errors_path = self.save_errors(run_dir, batch.errors)
            summary_path = self.save_summary(run_dir, summary)
            if evaluations is not None:
                self.save_evaluations(run_dir, evaluations)
        except Exception as exc:
            if not existed_before:
                shutil.rmtree(run_dir, ignore_errors=True)
            if isinstance(exc, ResultStorageError):
                raise
            raise ResultStorageError(f"Failed to save run {resolved_id!r}: {exc}") from exc
        return StoredRunPaths(
            run_id=resolved_id,
            run_dir=str(run_dir),
            test_results_path=str(results_path),
            execution_errors_path=str(errors_path),
            run_summary_path=str(summary_path),
        )

    def load_results(self, run_id: str) -> list[CapturedTestResult]:
        cleaned_id = self._validate_run_id(run_id)
        path = self.results_dir / cleaned_id / "test_results.json"
        payload = _read_json(path)
        if not isinstance(payload, list):
            raise ResultStorageError(f"Expected JSON array in {path}")
        try:
            return [CapturedTestResult.model_validate(item) for item in payload]
        except Exception as exc:
            raise ResultStorageError(f"Invalid CapturedTestResult record in {path}: {exc}") from exc

    def load_errors(self, run_id: str) -> list[ExecutionErrorRecord]:
        cleaned_id = self._validate_run_id(run_id)
        path = self.results_dir / cleaned_id / "execution_errors.json"
        payload = _read_json(path)
        if not isinstance(payload, list):
            raise ResultStorageError(f"Expected JSON array in {path}")
        try:
            return [ExecutionErrorRecord.model_validate(item) for item in payload]
        except Exception as exc:
            raise ResultStorageError(f"Invalid ExecutionErrorRecord in {path}: {exc}") from exc

    def load_summary(self, run_id: str) -> RunSummary:
        cleaned_id = self._validate_run_id(run_id)
        path = self.results_dir / cleaned_id / "run_summary.json"
        payload = _read_json(path)
        if not isinstance(payload, dict):
            raise ResultStorageError(f"Expected JSON object in {path}")
        try:
            return RunSummary.model_validate(payload)
        except Exception as exc:
            raise ResultStorageError(f"Invalid RunSummary in {path}: {exc}") from exc

    def load_evaluations(self, run_id: str) -> list[ResponseEvaluation]:
        cleaned_id = self._validate_run_id(run_id)
        path = self.results_dir / cleaned_id / "evaluation_results.json"
        if not path.exists():
            return []
        payload = _read_json(path)
        if not isinstance(payload, list):
            raise ResultStorageError(f"Expected JSON array in {path}")
        try:
            consolidated: list[ResponseEvaluation] = []
            for item in payload:
                if not isinstance(item, dict):
                    raise ResultStorageError(
                        f"Malformed evaluation record: expected object, got {type(item).__name__}"
                    )
                nested = item.get("response_evaluation")
                if isinstance(nested, dict):
                    consolidated.append(ResponseEvaluation.model_validate(nested))
                elif "scenario_id" in item and "criterion_results" in item:
                    consolidated.append(ResponseEvaluation.model_validate(item))
                else:
                    raise ResultStorageError(
                        "Malformed evaluation record: missing consolidated ResponseEvaluation "
                        "or response_evaluation payload"
                    )
            return consolidated
        except Exception as exc:
            raise ResultStorageError(f"Invalid ResponseEvaluation record in {path}: {exc}") from exc

    def load_run(self, run_id: str) -> StoredRunData:
        cleaned_id = self._validate_run_id(run_id)
        summary = self.load_summary(cleaned_id)
        results = self.load_results(cleaned_id)
        errors = self.load_errors(cleaned_id)
        evaluations = self.load_evaluations(cleaned_id)
        if summary.run_id != cleaned_id:
            raise ResultStorageError(
                f"Run summary run_id={summary.run_id!r} does not match directory {cleaned_id!r}."
            )
        expected_results = (
            summary.successful_count
            + summary.partial_count
            + summary.failed_count
            + summary.blocked_count
            + summary.skipped_count
        )
        if len(results) != expected_results:
            raise ResultStorageError(
                f"Run {cleaned_id!r} summary result count ({expected_results}) "
                f"does not match test_results.json ({len(results)})."
            )
        if len(errors) != summary.error_count:
            raise ResultStorageError(
                f"Run {cleaned_id!r} summary error_count ({summary.error_count}) "
                f"does not match execution_errors.json ({len(errors)})."
            )
        return StoredRunData(
            summary=summary,
            results=results,
            errors=errors,
            evaluations=evaluations,
        )
