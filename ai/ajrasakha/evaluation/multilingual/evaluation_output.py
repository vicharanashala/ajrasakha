"""Phase 6F structured evaluation output and summary generation."""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
import shutil
import tempfile
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Mapping

from ajrasakha.evaluation.multilingual.schemas import (
    CriterionId,
    DOMAINS,
    EvaluationStatus,
    TARGET_LANGUAGES,
    ResponseEvaluation,
)


SEMANTIC_CRITERIA = (
    CriterionId.ANSWER_RELEVANCE,
    CriterionId.FACTUAL_FAITHFULNESS,
    CriterionId.AGRICULTURAL_CORRECTNESS,
    CriterionId.COMPLETENESS,
    CriterionId.PRACTICAL_USEFULNESS_CLARITY,
)

CRITERION_COLUMNS = {
    CriterionId.RETRIEVAL_TOOL_BEHAVIOR: "retrieval_tool_behavior_status",
    CriterionId.RESPONSE_LANGUAGE: "response_language_status",
    CriterionId.TWO_HOUR_DISCLAIMER: "two_hour_disclaimer_status",
    CriterionId.LANGUAGE_CONSISTENCY: "language_consistency_status",
    CriterionId.AGRICULTURAL_TERMINOLOGY: "agricultural_terminology_status",
    CriterionId.ANSWER_RELEVANCE: "answer_relevance_status",
    CriterionId.FACTUAL_FAITHFULNESS: "factual_faithfulness_status",
    CriterionId.AGRICULTURAL_CORRECTNESS: "agricultural_correctness_status",
    CriterionId.COMPLETENESS: "completeness_status",
    CriterionId.PRACTICAL_USEFULNESS_CLARITY: "practical_usefulness_clarity_status",
}


class EvaluationOutputError(ValueError):
    """Raised for invalid evaluation output data or unsafe output operations."""


def validate_evaluations(
    evaluations: Iterable[Any],
) -> tuple[list[ResponseEvaluation], list[dict[str, str]]]:
    """Validate evaluation records and report rejected records without silently discarding them."""
    valid: list[ResponseEvaluation] = []
    rejected: list[dict[str, str]] = []
    seen: set[str] = set()

    for index, item in enumerate(evaluations):
        try:
            if isinstance(item, ResponseEvaluation):
                record = ResponseEvaluation.model_validate(
                    item.model_dump(mode="json")
                )
            elif isinstance(item, Mapping):
                payload = item.get("response_evaluation", item)
                if not isinstance(payload, Mapping):
                    raise ValueError(
                        "response_evaluation must be an object when provided"
                    )
                payload = {
                    key: value
                    for key, value in payload.items()
                    if key not in {"criterion_statuses", "overall_semantic_score"}
                }
                record = ResponseEvaluation.model_validate(payload)
            else:
                raise ValueError("evaluation record must be a mapping or ResponseEvaluation")

            if not record.scenario_id.strip():
                raise ValueError("scenario_id must be non-empty")
            canonical = record.model_dump(mode="json")
            if isinstance(item, Mapping):
                source = item.get("response_evaluation", item)
                if isinstance(source, Mapping) and "evaluation_timestamp" not in source:
                    canonical.pop("evaluation_timestamp", None)
            fingerprint = json.dumps(
                canonical,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            )
            if fingerprint in seen:
                raise ValueError("exact duplicate evaluation record")
            seen.add(fingerprint)
            valid.append(record)
        except Exception as exc:
            rejected.append(
                {
                    "record_index": str(index),
                    "scenario_id": (
                        str(item.get("scenario_id"))
                        if isinstance(item, Mapping) and item.get("scenario_id")
                        else ""
                    ),
                    "diagnostic": f"{type(exc).__name__}: {exc}",
                }
            )
    return valid, rejected


def _status_counts(records: Iterable[ResponseEvaluation]) -> dict[str, int]:
    counts = {
        "PASS": 0,
        "FAIL": 0,
        "PENDING": 0,
        "NOT_APPLICABLE": 0,
        "ERROR": 0,
    }
    for record in records:
        counts[record.overall_status.value] += 1
    return counts


def _pass_rate(passed: int, failed: int) -> float | None:
    eligible = passed + failed
    if eligible == 0:
        return None
    return round(passed / eligible, 6)


def _evaluation_completeness(
    records: Iterable[ResponseEvaluation],
) -> dict[str, int]:
    deterministic_criteria = {
        CriterionId.RETRIEVAL_TOOL_BEHAVIOR,
        CriterionId.RESPONSE_LANGUAGE,
        CriterionId.TWO_HOUR_DISCLAIMER,
        CriterionId.LANGUAGE_CONSISTENCY,
        CriterionId.AGRICULTURAL_TERMINOLOGY,
    }
    complete = deterministic_only = other_partial = 0
    for record in records:
        ids = [item.criterion_id for item in record.criterion_results]
        unique_ids = set(ids)
        if unique_ids == set(CriterionId) and len(ids) == len(CriterionId):
            complete += 1
        elif unique_ids == deterministic_criteria and len(ids) == len(
            deterministic_criteria
        ):
            deterministic_only += 1
        else:
            other_partial += 1
    return {
        "complete_ten_criterion_evaluations": complete,
        "deterministic_only_partial_evaluations": deterministic_only,
        "other_partial_evaluations": other_partial,
    }


def _criterion_metrics(records: Iterable[ResponseEvaluation]) -> dict[str, dict[str, object]]:
    records = list(records)
    metrics: dict[str, dict[str, object]] = {}
    completeness = _evaluation_completeness(records)

    for criterion in CriterionId:
        counts = {
            "PASS": 0,
            "FAIL": 0,
            "PENDING": 0,
            "NOT_APPLICABLE": 0,
            "ERROR": 0,
        }
        missing_count = 0
        duplicate_count = 0
        for record in records:
            matches = [
                item
                for item in record.criterion_results
                if item.criterion_id == criterion
            ]
            if not matches:
                missing_count += 1
            elif len(matches) > 1:
                duplicate_count += 1
            for result in matches:
                counts[result.status.value] += 1
        applicable = sum(
            counts[name] for name in ("PASS", "FAIL", "PENDING", "ERROR")
        )
        denominator = counts["PASS"] + counts["FAIL"]
        metrics[criterion.value] = {
            "applicable_evaluations": applicable,
            "eligible_count": denominator,
            "missing_count": missing_count,
            "duplicate_count": duplicate_count,
            **completeness,
            "PASS": counts["PASS"],
            "FAIL": counts["FAIL"],
            "PENDING": counts["PENDING"],
            "NOT_APPLICABLE": counts["NOT_APPLICABLE"],
            "ERROR": counts["ERROR"],
            "pass_rate": _pass_rate(counts["PASS"], counts["FAIL"]),
            "pass_rate_denominator": denominator,
            "pass_rate_denominator_definition": "PASS + FAIL",
        }
    return metrics


def _group_metrics(
    records: list[ResponseEvaluation],
    field: str,
    allowed: Iterable[str],
) -> dict[str, dict[str, object]]:
    allowed_names = list(allowed)
    extra_names: list[str] = []
    grouped: dict[str, list[ResponseEvaluation]] = defaultdict(list)
    for record in records:
        value = (
            record.domain
            if field == "domain"
            else record.expected_response_language
        )
        if value not in allowed_names and value not in extra_names:
            extra_names.append(value)
        grouped[value].append(record)

    result: dict[str, dict[str, object]] = {}
    for name in allowed_names + extra_names:
        items = grouped[name]
        counts = _status_counts(items)
        result[name] = {
            "total_evaluations": len(items),
            **counts,
            "pass_rate": _pass_rate(counts["PASS"], counts["FAIL"]),
            "pass_rate_denominator": counts["PASS"] + counts["FAIL"],
            "pass_rate_denominator_definition": "PASS + FAIL",
        }
    return result


def _semantic_metrics(records: list[ResponseEvaluation]) -> dict[str, object]:
    by_dimension: dict[str, dict[str, Any]] = {
        criterion.value: {
            "scores": [],
            "PASS": 0,
            "FAIL": 0,
            "PENDING": 0,
            "ERROR": 0,
            "NOT_APPLICABLE": 0,
            "missing_evaluations": 0,
            "eligible_evaluation_count": 0,
        }
        for criterion in SEMANTIC_CRITERIA
    }
    complete_semantic_evaluations = 0

    for record in records:
        present = {
            item.criterion_id
            for item in record.criterion_results
            if item.criterion_id in SEMANTIC_CRITERIA
        }
        if present == set(SEMANTIC_CRITERIA):
            complete_semantic_evaluations += 1
        for criterion_id in SEMANTIC_CRITERIA:
            dimension = by_dimension[criterion_id.value]
            matches = [
                item
                for item in record.criterion_results
                if item.criterion_id == criterion_id
            ]
            if not matches:
                dimension["missing_evaluations"] += 1
                continue
            for item in matches:
                dimension[item.status.value] += 1
                if item.status in {EvaluationStatus.PASS, EvaluationStatus.FAIL}:
                    dimension["eligible_evaluation_count"] += 1
                if item.status == EvaluationStatus.PASS and item.score is not None:
                    dimension["scores"].append(item.score)

    mean_scores: dict[str, float | None] = {}
    scores_for_overall: list[float] = []
    for dimension, counts in by_dimension.items():
        scores = counts.pop("scores")
        counts["eligible_score_count"] = len(scores)
        mean_scores[dimension] = (
            round(sum(scores) / len(scores), 6) if scores else None
        )
        scores_for_overall.extend(scores)
    partial_semantic_evaluations = len(records) - complete_semantic_evaluations
    return {
        "successful_score_mean_by_dimension": mean_scores,
        "overall_semantic_mean": (
            round(sum(scores_for_overall) / len(scores_for_overall), 6)
            if scores_for_overall
            else None
        ),
        "eligible_score_count": len(scores_for_overall),
        "complete_semantic_evaluations": complete_semantic_evaluations,
        "partial_semantic_evaluations": partial_semantic_evaluations,
        "status_counts_by_dimension": by_dimension,
        "score_policy": (
            "Primary means include only non-null scores from PASS criteria; "
            "scores from FAIL, PENDING, ERROR, and NOT_APPLICABLE are excluded."
        ),
    }


def build_evaluation_summary(
    evaluations: Iterable[ResponseEvaluation],
    *,
    run_id: str,
    evaluation_mode: str,
    timestamp: datetime | None = None,
    rejected: Iterable[Mapping[str, str]] | None = None,
) -> dict[str, object]:
    records = list(evaluations)
    rejected_records = list(rejected) if rejected is not None else []
    counts = _status_counts(records)
    unique_scenarios = {record.scenario_id for record in records}
    unique_languages = {
        record.expected_response_language for record in records
    }
    return {
        "project": "Ajrasakha – Project 4",
        "evaluation_type": "multilingual_response_evaluation",
        "run_id": run_id,
        "evaluation_timestamp": (
            timestamp or datetime.now(timezone.utc)
        ).isoformat(),
        "evaluation_mode": evaluation_mode,
        "total_evaluated_scenarios": len(records),
        "exported_evaluation_count": len(records),
        "unique_scenario_count": len(unique_scenarios),
        "unique_language_count": len(unique_languages),
        "overall": {
            **counts,
            "pass_rate": _pass_rate(counts["PASS"], counts["FAIL"]),
            "pass_rate_denominator": counts["PASS"] + counts["FAIL"],
            "pass_rate_denominator_definition": "PASS + FAIL",
        },
        "criterion_metrics": _criterion_metrics(records),
        "evaluation_completeness": _evaluation_completeness(records),
        "domain_metrics": _group_metrics(records, "domain", DOMAINS),
        "language_metrics": _group_metrics(
            records,
            "language",
            TARGET_LANGUAGES,
        ),
        "semantic_metrics": _semantic_metrics(records),
        "rejected_record_count": len(rejected_records),
        "rejected_records": rejected_records,
    }


def build_evaluation_json(
    evaluations: Iterable[ResponseEvaluation],
    *,
    run_id: str,
    evaluation_mode: str,
    timestamp: datetime | None = None,
    rejected: Iterable[Mapping[str, str]] | None = None,
    dataset_metadata: Mapping[str, Any] | None = None,
) -> dict[str, object]:
    records = list(evaluations)
    summary = build_evaluation_summary(
        records,
        run_id=run_id,
        evaluation_mode=evaluation_mode,
        timestamp=timestamp,
        rejected=rejected,
    )
    source_metadata = dataset_metadata or {}
    dataset_size = source_metadata.get("dataset_size")
    if dataset_size is None:
        dataset_size = source_metadata.get("total_expected_test_cases")
    return {
        "metadata": {
            "project": "Ajrasakha – Project 4",
            "evaluation_run_id": run_id,
            "evaluation_timestamp": summary["evaluation_timestamp"],
            "evaluation_mode": evaluation_mode,
            "dataset_version": source_metadata.get("dataset_version"),
            "dataset_size": dataset_size,
            "exported_evaluation_count": len(records),
            "unique_scenario_count": len(
                {record.scenario_id for record in records}
            ),
            "unique_language_count": len(
                {record.expected_response_language for record in records}
            ),
        },
        "summary": summary,
        "evaluations": [
            _evaluation_payload(record) for record in records
        ],
    }


def _criterion_statuses(record: ResponseEvaluation) -> dict[str, str | None]:
    criterion_results: dict[CriterionId, Any] = {}
    for item in record.criterion_results:
        if item.criterion_id in criterion_results:
            raise EvaluationOutputError(
                f"duplicate criterion result {item.criterion_id.value!r} "
                f"for scenario {record.scenario_id!r}"
            )
        criterion_results[item.criterion_id] = item
    return {
        criterion.value: (
            criterion_results[criterion].status.value
            if criterion in criterion_results
            else None
        )
        for criterion in CriterionId
    }


def _successful_semantic_score_mean(
    record: ResponseEvaluation,
) -> float | None:
    scores = [
        item.score
        for item in record.criterion_results
        if item.criterion_id in SEMANTIC_CRITERIA
        and item.status == EvaluationStatus.PASS
        and item.score is not None
    ]
    return round(sum(scores) / len(scores), 6) if scores else None


def _evaluation_payload(record: ResponseEvaluation) -> dict[str, Any]:
    result = record.model_dump(mode="json")
    result["criterion_statuses"] = _criterion_statuses(record)
    result["overall_semantic_score"] = _successful_semantic_score_mean(record)
    return result


def build_evaluation_csv(
    evaluations: Iterable[ResponseEvaluation],
) -> str:
    records = list(evaluations)
    fieldnames = [
        "scenario_id",
        "execution_id",
        "domain",
        "expected_language",
        "detected_language",
        "evaluation_mode",
        "overall_status",
        "passed_count",
        "failed_count",
        "pending_count",
        "not_applicable_count",
        "error_count",
        *CRITERION_COLUMNS.values(),
        "answer_relevance_score",
        "factual_faithfulness_score",
        "agricultural_correctness_score",
        "completeness_score",
        "practical_usefulness_clarity_score",
        "overall_semantic_score",
        "evaluation_timestamp",
    ]

    buffer = io.StringIO(newline="")
    writer = csv.DictWriter(buffer, fieldnames=fieldnames)
    writer.writeheader()
    for record in records:
        criterion_status: dict[CriterionId, str] = {}
        criterion_score: dict[CriterionId, float | None] = {}
        for result in record.criterion_results:
            if result.criterion_id in criterion_status:
                raise EvaluationOutputError(
                    f"duplicate criterion result {result.criterion_id.value!r} "
                    f"for scenario {record.scenario_id!r}"
                )
            criterion_status[result.criterion_id] = result.status.value
            criterion_score[result.criterion_id] = result.score
        semantic_mean = _successful_semantic_score_mean(record)
        row: dict[str, object] = {
            "scenario_id": record.scenario_id,
            "execution_id": record.execution_result_id or "",
            "domain": record.domain,
            "expected_language": record.expected_response_language,
            "detected_language": record.detected_response_language or "",
            "evaluation_mode": record.evaluation_mode or "",
            "overall_status": record.overall_status.value,
            "passed_count": record.passed_count,
            "failed_count": record.failed_count,
            "pending_count": record.pending_count,
            "not_applicable_count": record.not_applicable_count,
            "error_count": record.error_count,
            "answer_relevance_score": criterion_score.get(CriterionId.ANSWER_RELEVANCE, ""),
            "factual_faithfulness_score": criterion_score.get(CriterionId.FACTUAL_FAITHFULNESS, ""),
            "agricultural_correctness_score": criterion_score.get(CriterionId.AGRICULTURAL_CORRECTNESS, ""),
            "completeness_score": criterion_score.get(CriterionId.COMPLETENESS, ""),
            "practical_usefulness_clarity_score": criterion_score.get(CriterionId.PRACTICAL_USEFULNESS_CLARITY, ""),
            "overall_semantic_score": semantic_mean if semantic_mean is not None else "",
            "evaluation_timestamp": record.evaluation_timestamp.isoformat(),
        }
        for criterion, column in CRITERION_COLUMNS.items():
            row[column] = criterion_status.get(criterion, "")
        writer.writerow(row)
    return buffer.getvalue()


def _safe_filename(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", str(value).strip())
    cleaned = cleaned.strip("._")
    digest = hashlib.sha256(str(value).encode("utf-8")).hexdigest()[:16]
    return f"{cleaned or 'scenario'}-{digest}"


def _atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(
        prefix=f".{path.name}.",
        suffix=".tmp",
        dir=str(path.parent),
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, path)
    except Exception:
        try:
            os.close(fd)
        except OSError:
            pass
        Path(temp_name).unlink(missing_ok=True)
        raise


class EvaluationOutputWriter:
    """Write validated JSON, CSV, summary, evidence and individual scenario outputs."""

    def __init__(self, base_dir: Path) -> None:
        self.base_dir = Path(base_dir)

    def write(
        self,
        evaluations: Iterable[Any],
        *,
        run_id: str,
        evaluation_mode: str,
        overwrite: bool = False,
        individual_scenarios: bool = True,
        timestamp: datetime | None = None,
        dataset_metadata: Mapping[str, Any] | None = None,
    ) -> dict[str, object]:
        valid, rejected = validate_evaluations(evaluations)
        if not valid and rejected:
            raise EvaluationOutputError(
                f"All {len(rejected)} evaluation records were rejected; "
                f"first diagnostic: {rejected[0]['diagnostic']}"
            )

        base_dir = self.base_dir.resolve()
        safe_run_id = _safe_filename(run_id)
        run_dir = base_dir / f"run_{safe_run_id}"
        if run_dir.resolve(strict=False).parent != base_dir:
            raise EvaluationOutputError("Evaluation output path escapes the configured output directory")
        if (run_dir.exists() or run_dir.is_symlink()) and not overwrite:
            raise EvaluationOutputError(
                f"Evaluation output run directory already exists: {run_dir}"
            )

        generated = timestamp or datetime.now(timezone.utc)
        try:
            json_payload = build_evaluation_json(
                valid,
                run_id=run_id,
                evaluation_mode=evaluation_mode,
                timestamp=generated,
                rejected=rejected,
                dataset_metadata=dataset_metadata,
            )
            summary_payload = json_payload["summary"]
            serialized_files: dict[Path, str] = {
                Path("evaluation_summary.json"): (
                    json.dumps(summary_payload, indent=2, ensure_ascii=False) + "\n"
                ),
                Path("scenario_evaluations.json"): (
                    json.dumps(
                        {
                            "metadata": json_payload["metadata"],
                            "evaluations": json_payload["evaluations"],
                            "rejected_records": rejected,
                        },
                        indent=2,
                        ensure_ascii=False,
                    )
                    + "\n"
                ),
                Path("scenario_evaluations.csv"): build_evaluation_csv(valid),
            }
            evidence_payload = [
                {
                    "scenario_id": record.scenario_id,
                    "execution_result_id": record.execution_result_id,
                    "expected_response_language": record.expected_response_language,
                    "detected_response_language": record.detected_response_language,
                    "criterion_statuses": _criterion_statuses(record),
                    "criterion_results": [
                        {
                            "criterion_id": result.criterion_id.value,
                            "status": result.status.value,
                            "score": result.score,
                            "explanation": result.explanation,
                            "detected_errors": result.detected_errors,
                            "evidence": [
                                evidence.model_dump(mode="json")
                                for evidence in result.supporting_evidence
                            ],
                        }
                        for result in record.criterion_results
                    ],
                }
                for record in valid
            ]
            serialized_files[Path("evidence.json")] = (
                json.dumps(evidence_payload, indent=2, ensure_ascii=False) + "\n"
            )
            individual_paths: list[str] = []
            if individual_scenarios:
                for record in valid:
                    execution_id = record.execution_result_id or ""
                    identity = execution_id or record.scenario_id
                    content_digest = hashlib.sha256(
                        json.dumps(
                            record.model_dump(mode="json"),
                            ensure_ascii=False,
                            sort_keys=True,
                            separators=(",", ":"),
                        ).encode("utf-8")
                    ).hexdigest()[:16]
                    filename = (
                        f"{_safe_filename(record.scenario_id)}__"
                        f"{_safe_filename(identity)}__"
                        f"{_safe_filename(record.expected_response_language)}__"
                        f"{content_digest}.json"
                    )
                    relative_path = Path("scenarios") / filename
                    serialized_files[relative_path] = (
                        json.dumps(
                            _evaluation_payload(record),
                            indent=2,
                            ensure_ascii=False,
                        )
                        + "\n"
                    )
                    individual_paths.append(str(run_dir / relative_path))
        except (TypeError, ValueError) as exc:
            raise EvaluationOutputError(
                f"Failed to serialize evaluation output: {type(exc).__name__}: {exc}"
            ) from exc

        staging_dir: Path | None = None
        backup_path: Path | None = None
        try:
            base_dir.mkdir(parents=True, exist_ok=True)
            staging_dir = Path(
                tempfile.mkdtemp(prefix=f".{run_dir.name}.staging-", dir=base_dir)
            )
            for relative_path, text in serialized_files.items():
                staged_path = staging_dir / relative_path
                if staged_path.resolve(strict=False).parent != (
                    staging_dir / relative_path.parent
                ).resolve(strict=False):
                    raise EvaluationOutputError("Generated file path escapes staging directory")
                _atomic_write_text(staged_path, text)

            if run_dir.exists() or run_dir.is_symlink():
                if not overwrite:
                    raise EvaluationOutputError(
                        f"Evaluation output run directory already exists: {run_dir}"
                    )
                backup_path = Path(
                    tempfile.mkdtemp(prefix=f".{run_dir.name}.backup-", dir=base_dir)
                )
                backup_path.rmdir()
                os.replace(run_dir, backup_path)
            try:
                os.replace(staging_dir, run_dir)
                staging_dir = None
            except Exception:
                if backup_path is not None and backup_path.exists():
                    os.replace(backup_path, run_dir)
                    backup_path = None
                raise

            if backup_path is not None:
                if backup_path.is_dir() and not backup_path.is_symlink():
                    shutil.rmtree(backup_path)
                else:
                    backup_path.unlink()
                backup_path = None
        except (OSError, TypeError, ValueError) as exc:
            if backup_path is not None and backup_path.exists() and not run_dir.exists():
                try:
                    os.replace(backup_path, run_dir)
                    backup_path = None
                except OSError as rollback_error:
                    raise EvaluationOutputError(
                        f"Failed to write evaluation output: {type(exc).__name__}: {exc}; "
                        f"previous export remains at {backup_path}; rollback failed: {rollback_error}"
                    ) from exc
            raise EvaluationOutputError(
                f"Failed to write evaluation output: {type(exc).__name__}: {exc}"
            ) from exc
        finally:
            if staging_dir is not None and staging_dir.exists():
                shutil.rmtree(staging_dir, ignore_errors=True)

        summary_path = run_dir / "evaluation_summary.json"
        scenarios_path = run_dir / "scenario_evaluations.json"
        csv_path = run_dir / "scenario_evaluations.csv"
        evidence_path = run_dir / "evidence.json"
        return {
            "run_dir": str(run_dir),
            "output_dir": str(run_dir),
            "valid_count": len(valid),
            "rejected_count": len(rejected),
            "summary_path": str(summary_path),
            "scenarios_path": str(scenarios_path),
            "csv_path": str(csv_path),
            "evidence_path": str(evidence_path),
            "individual_scenario_paths": individual_paths,
            "generated_files": [
                str(summary_path),
                str(scenarios_path),
                str(csv_path),
                str(evidence_path),
                *individual_paths,
            ],
            "rejected_records": rejected,
            "summary": summary_payload,
        }
