"""Phase 7A: Input Integration — load, validate, deduplicate, and normalize Phase 6 outputs."""

from __future__ import annotations

import csv
import io
import json
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable, Mapping

from pydantic import ValidationError

from ajrasakha.evaluation.multilingual.evaluation_output import CRITERION_COLUMNS
from ajrasakha.evaluation.multilingual.input_loader import (
    DEFAULT_EXPECTATIONS_PATH,
    DEFAULT_TRANSLATIONS_PATH,
)
from ajrasakha.evaluation.multilingual.matrix_schemas import (
    DuplicatePolicy,
    ExpectedCaseSpec,
    NormalizedEvaluationRecord,
    Phase7AInputBundle,
    RunMetadata,
)
from ajrasakha.evaluation.multilingual.schemas import (
    CriterionEvaluation,
    CriterionId,
    DOMAINS,
    EvaluationEvidence,
    EvaluationStatus,
    ResponseEvaluation,
    TARGET_LANGUAGES,
    make_case_id,
)

_EXPORT_EXTRA_KEYS = frozenset({"criterion_statuses", "overall_semantic_score"})
_CRITERION_COLUMN_TO_ID = {col: cid for cid, col in CRITERION_COLUMNS.items()}
_SEMANTIC_SCORE_COLUMNS = {
    CriterionId.ANSWER_RELEVANCE: "answer_relevance_score",
    CriterionId.FACTUAL_FAITHFULNESS: "factual_faithfulness_score",
    CriterionId.AGRICULTURAL_CORRECTNESS: "agricultural_correctness_score",
    CriterionId.COMPLETENESS: "completeness_score",
    CriterionId.PRACTICAL_USEFULNESS_CLARITY: "practical_usefulness_clarity_score",
}


class MatrixInputError(ValueError):
    """Raised when Phase 6 evaluation inputs are missing, malformed, or inconsistent."""


def _read_json_object_or_list(path: Path, label: str) -> Any:
    if not path.exists():
        raise MatrixInputError(f"{label} file not found: {path}")
    if not path.is_file():
        raise MatrixInputError(f"{label} path is not a regular file: {path}")
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise MatrixInputError(f"Unable to read {label} file {path}: {exc}") from exc
    try:
        return json.loads(raw)
    except json.JSONDecodeError as exc:
        raise MatrixInputError(
            f"Invalid JSON syntax in {label} ({path}) at line {exc.lineno}, column {exc.colno}: {exc.msg}"
        ) from exc


def _parse_datetime(value: Any, label: str) -> datetime | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value
    if not isinstance(value, str):
        raise MatrixInputError(f"{label}: timestamp must be an ISO-8601 string, got {type(value).__name__}")
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise MatrixInputError(f"{label}: invalid ISO-8601 timestamp {value!r}: {exc}") from exc


def _load_expected_cases(
    *,
    expected_cases: Iterable[Mapping[str, Any]] | None = None,
    translations_path: Path | None = DEFAULT_TRANSLATIONS_PATH,
    expectations_path: Path | None = DEFAULT_EXPECTATIONS_PATH,
) -> tuple[list[ExpectedCaseSpec], list[str]]:
    warnings: list[str] = []
    gdb_by_scenario: dict[str, str] = {}

    if expectations_path is not None and expectations_path.exists():
        try:
            exp_payload = _read_json_object_or_list(expectations_path, "expectations")
            if isinstance(exp_payload, list):
                for item in exp_payload:
                    if isinstance(item, Mapping) and item.get("scenario_id") and item.get("gdb_verification_status"):
                        gdb_by_scenario[str(item["scenario_id"])] = str(item["gdb_verification_status"])
        except MatrixInputError as exc:
            warnings.append(f"Could not load expectations metadata for GDB status enrichment: {exc}")

    raw_cases: list[Mapping[str, Any]] = []
    if expected_cases is not None:
        raw_cases = [dict(item) for item in expected_cases]
    elif translations_path is not None:
        if not translations_path.exists():
            warnings.append(f"Expected dataset file not found at {translations_path}; coverage will be inferred from received records.")
            return [], warnings
        payload = _read_json_object_or_list(translations_path, "translations dataset")
        if not isinstance(payload, list):
            raise MatrixInputError(f"Expected dataset {translations_path} must be a JSON array")
        raw_cases = [item for item in payload if isinstance(item, Mapping)]

    specs: list[ExpectedCaseSpec] = []
    seen_case_ids: set[str] = set()
    seen_pairs: set[tuple[str, str]] = set()
    scenario_domains: dict[str, str] = {}
    for idx, item in enumerate(raw_cases):
        scenario_id = str(item.get("scenario_id") or "").strip()
        language = str(item.get("language") or "").strip()
        domain = str(item.get("domain") or "").strip()
        if not scenario_id or language not in TARGET_LANGUAGES or domain not in DOMAINS:
            raise MatrixInputError(
                f"expected_cases[{idx}] has invalid scenario_id/language/domain: "
                f"scenario_id={scenario_id!r}, language={language!r}, domain={domain!r}"
            )
        if scenario_id in scenario_domains and scenario_domains[scenario_id] != domain:
            raise MatrixInputError(
                f"expected_cases[{idx}] has conflicting domain {domain!r} for scenario_id={scenario_id!r} "
                f"(expected {scenario_domains[scenario_id]!r})"
            )
        scenario_domains[scenario_id] = domain

        case_id = str(item.get("case_id") or item.get("test_case_id") or "").strip() or make_case_id(scenario_id, language)
        if case_id in seen_case_ids:
            raise MatrixInputError(
                f"Duplicate expected case_id {case_id!r} at expected_cases[{idx}]"
            )
        if (scenario_id, language) in seen_pairs:
            raise MatrixInputError(
                f"Duplicate expected (scenario_id, language) pair ({scenario_id!r}, {language!r}) "
                f"at expected_cases[{idx}]"
            )
        seen_case_ids.add(case_id)
        seen_pairs.add((scenario_id, language))

        t_status = item.get("translation_status") or item.get("translation_verification_status")
        gdb_status = item.get("gdb_verification_status") or gdb_by_scenario.get(scenario_id)
        specs.append(
            ExpectedCaseSpec(
                case_id=case_id,
                scenario_id=scenario_id,
                language=language,
                domain=domain,
                translation_status=str(t_status) if t_status is not None else None,
                gdb_verification_status=str(gdb_status) if gdb_status is not None else None,
            )
        )
    return specs, warnings


def _canonical_fingerprint(record: NormalizedEvaluationRecord) -> str:
    payload = record.model_dump(mode="json")
    payload.pop("evaluation_timestamp", None)
    payload.pop("source_location", None)
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _resolve_case_id(raw_item: Mapping[str, Any], response_eval: ResponseEvaluation, label: str) -> str:
    if "case_id" in raw_item:
        cid = raw_item["case_id"]
        if not isinstance(cid, str) or not cid.strip():
            raise MatrixInputError(f"{label}: case_id must be a non-empty string when provided")
        return cid.strip()
    if response_eval.execution_result_id is not None:
        if not response_eval.execution_result_id.strip():
            raise MatrixInputError(f"{label}: execution_result_id must be a non-empty string when provided")
        return response_eval.execution_result_id.strip()
    return make_case_id(response_eval.scenario_id, response_eval.expected_response_language)


def _extract_failure_categories(response_eval: ResponseEvaluation) -> list[str]:
    categories: list[str] = []
    for crit in response_eval.criterion_results:
        if crit.status in {EvaluationStatus.FAIL, EvaluationStatus.ERROR}:
            for err in crit.detected_errors:
                if err and err not in categories:
                    categories.append(err)
            for ev in crit.supporting_evidence:
                if ev.identified_issue and ev.identified_issue not in categories:
                    categories.append(ev.identified_issue)
    for err in response_eval.evaluation_errors:
        if err and err not in categories:
            categories.append(err)
    return categories


def _normalize_response_evaluation(
    raw_item: Any,
    *,
    run_id: str,
    source_location: str,
    expected_by_case_id: Mapping[str, ExpectedCaseSpec],
    expected_by_pair: Mapping[tuple[str, str], ExpectedCaseSpec],
) -> NormalizedEvaluationRecord:
    if not isinstance(raw_item, Mapping):
        raise MatrixInputError(f"{source_location}: evaluation record must be a JSON object")

    record_run_id = raw_item.get("run_id")
    if record_run_id is not None and str(record_run_id).strip() != run_id:
        raise MatrixInputError(
            f"{source_location}: inconsistent run_id {record_run_id!r}, expected {run_id!r}"
        )

    payload = raw_item.get("response_evaluation", raw_item)
    if not isinstance(payload, Mapping):
        raise MatrixInputError(f"{source_location}: response_evaluation must be an object")

    cleaned_payload = {
        key: value
        for key, value in payload.items()
        if key not in _EXPORT_EXTRA_KEYS and key not in {"run_id", "case_id", "execution_status", "translation_validation_status", "gdb_verification_status"}
    }

    try:
        response_eval = ResponseEvaluation.model_validate(cleaned_payload)
    except ValidationError as exc:
        raise MatrixInputError(
            f"{source_location}: invalid evaluation record: {exc}"
        ) from exc

    if not response_eval.scenario_id.strip():
        raise MatrixInputError(f"{source_location}: scenario_id must be a non-empty string")
    if response_eval.domain not in DOMAINS:
        raise MatrixInputError(
            f"{source_location}: invalid domain {response_eval.domain!r}; expected one of {DOMAINS}"
        )
    if response_eval.expected_response_language not in TARGET_LANGUAGES:
        raise MatrixInputError(
            f"{source_location}: invalid language {response_eval.expected_response_language!r}; "
            f"expected one of {TARGET_LANGUAGES}"
        )

    case_id = _resolve_case_id(raw_item, response_eval, source_location)
    if "response_evaluation" in raw_item and isinstance(raw_item["response_evaluation"], Mapping):
        for outer_key, inner_val in (
            ("scenario_id", response_eval.scenario_id),
            ("domain", response_eval.domain),
            ("language", response_eval.expected_response_language),
            ("expected_response_language", response_eval.expected_response_language),
            ("overall_status", response_eval.overall_status.value),
        ):
            if outer_key in raw_item and raw_item[outer_key] is not None:
                if str(raw_item[outer_key]).strip() != str(inner_val).strip():
                    raise MatrixInputError(
                        f"{source_location}: outer {outer_key}={raw_item[outer_key]!r} conflicts with "
                        f"nested response_evaluation value {inner_val!r}"
                    )

    expected_spec = expected_by_case_id.get(case_id) or expected_by_pair.get(
        (response_eval.scenario_id.strip(), response_eval.expected_response_language)
    )
    if expected_spec is not None:
        if expected_spec.domain != response_eval.domain or expected_spec.language != response_eval.expected_response_language:
            raise MatrixInputError(
                f"{source_location}: record ({response_eval.domain!r}, {response_eval.expected_response_language!r}) "
                f"conflicts with expected dataset ({expected_spec.domain!r}, {expected_spec.language!r}) "
                f"for case_id={case_id!r}"
            )

    criterion_statuses: dict[str, EvaluationStatus] = {}
    criterion_scores: dict[str, float | None] = {}
    criterion_reasons: dict[str, str] = {}
    evaluation_evidence: dict[str, list[EvaluationEvidence]] = {}
    for crit in response_eval.criterion_results:
        cid_str = crit.criterion_id.value
        criterion_statuses[cid_str] = crit.status
        criterion_scores[cid_str] = crit.score
        criterion_reasons[cid_str] = crit.explanation
        evaluation_evidence[cid_str] = list(crit.supporting_evidence)

    translation_status = raw_item.get("translation_validation_status")
    if translation_status is None and expected_spec is not None:
        translation_status = expected_spec.translation_status

    gdb_status = raw_item.get("gdb_verification_status")
    if gdb_status is None and expected_spec is not None:
        gdb_status = expected_spec.gdb_verification_status

    execution_status = raw_item.get("execution_status")

    return NormalizedEvaluationRecord(
        run_id=run_id,
        case_id=case_id,
        scenario_id=response_eval.scenario_id.strip(),
        execution_result_id=response_eval.execution_result_id,
        language=response_eval.expected_response_language,
        domain=response_eval.domain,
        overall_status=response_eval.overall_status,
        criterion_results=list(response_eval.criterion_results),
        criterion_statuses=criterion_statuses,
        criterion_scores=criterion_scores,
        criterion_reasons=criterion_reasons,
        failure_categories=_extract_failure_categories(response_eval),
        evaluation_evidence=evaluation_evidence,
        execution_status=str(execution_status) if execution_status is not None else None,
        translation_validation_status=str(translation_status) if translation_status is not None else None,
        gdb_verification_status=str(gdb_status) if gdb_status is not None else None,
        detected_response_language=response_eval.detected_response_language,
        evaluation_mode=response_eval.evaluation_mode,
        semantic_enabled=response_eval.semantic_enabled,
        overall_score=response_eval.overall_score,
        semantic_score=response_eval.semantic_score,
        passed_count=response_eval.passed_count,
        failed_count=response_eval.failed_count,
        pending_count=response_eval.pending_count,
        not_applicable_count=response_eval.not_applicable_count,
        error_count=response_eval.error_count,
        evaluation_errors=list(response_eval.evaluation_errors),
        evaluation_timestamp=response_eval.evaluation_timestamp,
        source_location=source_location,
    )


def _validate_summary_consistency(
    summary_payload: Any,
    *,
    run_id: str,
    records: list[NormalizedEvaluationRecord],
    summary_path: Path,
) -> list[str]:
    if not isinstance(summary_payload, Mapping):
        raise MatrixInputError(f"evaluation_summary.json ({summary_path}) must contain a JSON object")

    summary_run_id = summary_payload.get("run_id")
    if not isinstance(summary_run_id, str) or not summary_run_id.strip():
        raise MatrixInputError(f"evaluation_summary.json ({summary_path}) is missing required 'run_id'")
    if summary_run_id.strip() != run_id:
        raise MatrixInputError(
            f"Inconsistent run_id between scenario_evaluations ({run_id!r}) and "
            f"evaluation_summary.json ({summary_run_id.strip()!r})"
        )

    warnings: list[str] = []
    declared_total = summary_payload.get("total_evaluated_scenarios")
    if isinstance(declared_total, int) and declared_total != len(records):
        warnings.append(
            f"Summary count mismatch in {summary_path.name}: total_evaluated_scenarios={declared_total} "
            f"but scenario_evaluations has {len(records)} record(s); using detailed scenario records."
        )
    overall = summary_payload.get("overall")
    if isinstance(overall, Mapping):
        actual_counts = {
            status.value: sum(1 for r in records if r.overall_status == status)
            for status in EvaluationStatus
        }
        for status_key, actual_val in actual_counts.items():
            declared_val = overall.get(status_key)
            if isinstance(declared_val, int) and declared_val != actual_val:
                warnings.append(
                    f"Summary status mismatch in {summary_path.name}: overall.{status_key}={declared_val} "
                    f"but detailed records have {actual_val}; using detailed scenario records."
                )
    return warnings


def _load_csv_records(
    csv_path: Path,
    *,
    run_id: str,
    expected_by_case_id: Mapping[str, ExpectedCaseSpec],
    expected_by_pair: Mapping[tuple[str, str], ExpectedCaseSpec],
) -> tuple[list[NormalizedEvaluationRecord], list[str]]:
    if not csv_path.exists():
        raise MatrixInputError(f"CSV evaluation file not found: {csv_path}")
    try:
        text = csv_path.read_text(encoding="utf-8")
    except OSError as exc:
        raise MatrixInputError(f"Unable to read CSV file {csv_path}: {exc}") from exc

    reader = csv.DictReader(io.StringIO(text, newline=""))
    required_cols = {"scenario_id", "domain", "expected_language", "overall_status"}
    if not reader.fieldnames or not required_cols.issubset(set(reader.fieldnames)):
        missing = sorted(required_cols - set(reader.fieldnames or []))
        raise MatrixInputError(
            f"CSV file {csv_path} is missing required columns: {', '.join(missing)}"
        )

    records: list[NormalizedEvaluationRecord] = []
    warnings = [
        f"Loaded evaluation records from secondary CSV format ({csv_path.name}); "
        "detailed criterion explanations and evidence are not present in CSV."
    ]
    for row_idx, row in enumerate(reader, start=2):
        loc = f"{csv_path.name}#row:{row_idx}"
        scenario_id = str(row.get("scenario_id") or "").strip()
        domain = str(row.get("domain") or "").strip()
        language = str(row.get("expected_language") or "").strip()
        if not scenario_id:
            raise MatrixInputError(f"{loc}: scenario_id must be non-empty")
        if domain not in DOMAINS:
            raise MatrixInputError(f"{loc}: invalid domain {domain!r}")
        if language not in TARGET_LANGUAGES:
            raise MatrixInputError(f"{loc}: invalid language {language!r}")

        try:
            overall_status = EvaluationStatus(str(row.get("overall_status") or "").strip())
        except ValueError as exc:
            raise MatrixInputError(f"{loc}: invalid overall_status {row.get('overall_status')!r}") from exc

        crit_results: list[CriterionEvaluation] = []
        for col, cid in _CRITERION_COLUMN_TO_ID.items():
            raw_status = str(row.get(col) or "").strip()
            if not raw_status:
                continue
            try:
                c_status = EvaluationStatus(raw_status)
            except ValueError as exc:
                raise MatrixInputError(f"{loc}: invalid status {raw_status!r} in column {col}") from exc
            passed = True if c_status == EvaluationStatus.PASS else False if c_status == EvaluationStatus.FAIL else None
            score_val: float | None = None
            score_col = _SEMANTIC_SCORE_COLUMNS.get(cid)
            if score_col and str(row.get(score_col) or "").strip():
                try:
                    score_val = float(row[score_col])
                except ValueError as exc:
                    raise MatrixInputError(f"{loc}: invalid numeric score in {score_col}") from exc
            crit_results.append(
                CriterionEvaluation(
                    criterion_id=cid,
                    status=c_status,
                    passed=passed,
                    explanation="Imported from CSV",
                    evaluator_name="csv_import",
                    score=score_val,
                )
            )

        exec_id = str(row.get("execution_id") or "").strip() or None
        eval_mode = str(row.get("evaluation_mode") or "").strip() or None
        semantic_score = None
        if str(row.get("overall_semantic_score") or "").strip():
            try:
                semantic_score = float(row["overall_semantic_score"])
            except ValueError as exc:
                raise MatrixInputError(f"{loc}: invalid overall_semantic_score") from exc

        raw_eval = {
            "scenario_id": scenario_id,
            "execution_result_id": exec_id,
            "domain": domain,
            "expected_response_language": language,
            "detected_response_language": str(row.get("detected_language") or "").strip() or None,
            "evaluation_timestamp": row.get("evaluation_timestamp") or None,
            "criterion_results": [c.model_dump(mode="python") for c in crit_results],
            "overall_status": overall_status.value,
            "passed_count": sum(1 for c in crit_results if c.status == EvaluationStatus.PASS),
            "failed_count": sum(1 for c in crit_results if c.status == EvaluationStatus.FAIL),
            "pending_count": sum(1 for c in crit_results if c.status == EvaluationStatus.PENDING),
            "not_applicable_count": sum(1 for c in crit_results if c.status == EvaluationStatus.NOT_APPLICABLE),
            "error_count": sum(1 for c in crit_results if c.status == EvaluationStatus.ERROR),
            "evaluation_mode": eval_mode,
            "semantic_enabled": any(c.criterion_id in _SEMANTIC_SCORE_COLUMNS for c in crit_results),
            "semantic_score": semantic_score,
        }
        records.append(
            _normalize_response_evaluation(
                raw_eval,
                run_id=run_id,
                source_location=loc,
                expected_by_case_id=expected_by_case_id,
                expected_by_pair=expected_by_pair,
            )
        )
    return records, warnings


def _detect_and_resolve_duplicates(
    records: list[NormalizedEvaluationRecord],
    *,
    policy: DuplicatePolicy,
) -> tuple[list[NormalizedEvaluationRecord], int, list[str]]:
    by_case_id: dict[str, NormalizedEvaluationRecord] = {}
    by_pair: dict[tuple[str, str], NormalizedEvaluationRecord] = {}
    deduped: list[NormalizedEvaluationRecord] = []
    removed_count = 0
    warnings: list[str] = []

    for rec in records:
        existing = by_case_id.get(rec.case_id) or by_pair.get((rec.scenario_id, rec.language))
        if existing is None:
            by_case_id[rec.case_id] = rec
            by_pair[(rec.scenario_id, rec.language)] = rec
            deduped.append(rec)
            continue

        is_identical = _canonical_fingerprint(existing) == _canonical_fingerprint(rec)
        if not is_identical:
            raise MatrixInputError(
                f"Conflicting duplicate evaluation record for case_id={rec.case_id!r} "
                f"(scenario={rec.scenario_id!r}, language={rec.language!r}): "
                f"{existing.source_location} conflicts with {rec.source_location}"
            )
        if policy == DuplicatePolicy.ERROR:
            raise MatrixInputError(
                f"Duplicate evaluation record for case_id={rec.case_id!r} "
                f"(scenario={rec.scenario_id!r}, language={rec.language!r}): "
                f"{existing.source_location} and {rec.source_location} are identical "
                f"(duplicate_policy='error')"
            )
        removed_count += 1
        warnings.append(
            f"Deduplicated identical duplicate record for case_id={rec.case_id!r} "
            f"at {rec.source_location} (kept {existing.source_location})."
        )

    return deduped, removed_count, warnings


def load_phase6_run(
    input_path: Path | str,
    *,
    expected_cases: Iterable[Mapping[str, Any]] | None = None,
    translations_path: Path | None = DEFAULT_TRANSLATIONS_PATH,
    expectations_path: Path | None = DEFAULT_EXPECTATIONS_PATH,
    duplicate_policy: DuplicatePolicy | str = DuplicatePolicy.ERROR,
    expected_run_id: str | None = None,
) -> Phase7AInputBundle:
    """Load, validate, and normalize Phase 6 evaluation outputs for Phase 7B aggregation."""
    path = Path(input_path)
    if not path.exists():
        raise MatrixInputError(f"Phase 6 evaluation input path does not exist: {path}")

    policy = DuplicatePolicy(duplicate_policy) if not isinstance(duplicate_policy, DuplicatePolicy) else duplicate_policy
    expected_specs, warnings = _load_expected_cases(
        expected_cases=expected_cases,
        translations_path=translations_path,
        expectations_path=expectations_path,
    )
    expected_by_case_id = {spec.case_id: spec for spec in expected_specs}
    expected_by_pair = {(spec.scenario_id, spec.language): spec for spec in expected_specs}

    json_path: Path | None = None
    summary_path: Path | None = None
    csv_path: Path | None = None

    if path.is_dir():
        candidate_json = path / "scenario_evaluations.json"
        candidate_summary = path / "evaluation_summary.json"
        candidate_csv = path / "scenario_evaluations.csv"
        if candidate_json.exists():
            json_path = candidate_json
        elif candidate_csv.exists():
            csv_path = candidate_csv
        else:
            raise MatrixInputError(
                f"No Phase 6 evaluation file found in {path}; expected 'scenario_evaluations.json' "
                "or 'scenario_evaluations.csv'"
            )
        if candidate_summary.exists():
            summary_path = candidate_summary
    elif path.suffix.lower() == ".csv":
        csv_path = path
        candidate_summary = path.parent / "evaluation_summary.json"
        if candidate_summary.exists():
            summary_path = candidate_summary
    else:
        json_path = path
        candidate_summary = path.parent / "evaluation_summary.json"
        if candidate_summary.exists() and path.name == "scenario_evaluations.json":
            summary_path = candidate_summary

    summary_payload: dict[str, Any] | None = None
    if summary_path is not None:
        raw_summary = _read_json_object_or_list(summary_path, "evaluation_summary")
        if not isinstance(raw_summary, Mapping):
            raise MatrixInputError(f"evaluation_summary.json ({summary_path}) must be a JSON object")
        summary_payload = dict(raw_summary)

    records: list[NormalizedEvaluationRecord] = []
    rejected_in_source: list[dict[str, Any]] = []
    source_format = "json"
    eval_mode: str | None = None
    eval_ts: datetime | None = None
    dataset_version: str | None = None
    dataset_size: int | None = None
    run_id: str | None = expected_run_id

    if json_path is not None:
        payload = _read_json_object_or_list(json_path, "scenario_evaluations")
        if isinstance(payload, Mapping):
            if "evaluations" not in payload or not isinstance(payload["evaluations"], list):
                raise MatrixInputError(
                    f"{json_path}: must contain an 'evaluations' list"
                )
            metadata = payload.get("metadata")
            if metadata is not None and not isinstance(metadata, Mapping):
                raise MatrixInputError(f"{json_path}: 'metadata' must be a JSON object")
            metadata = metadata or {}
            meta_run_id = metadata.get("evaluation_run_id") or metadata.get("run_id")
            if meta_run_id is not None:
                meta_run_id_str = str(meta_run_id).strip()
                if not meta_run_id_str:
                    raise MatrixInputError(f"{json_path}: metadata run_id must be non-empty")
                if run_id is not None and run_id != meta_run_id_str:
                    raise MatrixInputError(
                        f"Inconsistent run_id: expected {run_id!r}, found {meta_run_id_str!r} in {json_path}"
                    )
                run_id = meta_run_id_str
            eval_mode = str(metadata["evaluation_mode"]) if metadata.get("evaluation_mode") else None
            eval_ts = _parse_datetime(metadata.get("evaluation_timestamp"), f"{json_path}:metadata")
            dataset_version = str(metadata["dataset_version"]) if metadata.get("dataset_version") else None
            if isinstance(metadata.get("dataset_size"), int):
                dataset_size = metadata["dataset_size"]
            raw_evals = payload["evaluations"]
            if isinstance(payload.get("rejected_records"), list):
                rejected_in_source = list(payload["rejected_records"])
        elif isinstance(payload, list):
            raw_evals = payload
        else:
            raise MatrixInputError(f"{json_path}: must be a JSON object or array")

        if run_id is None and summary_payload is not None and summary_payload.get("run_id"):
            run_id = str(summary_payload["run_id"]).strip()
        if run_id is None:
            run_id = path.name if path.is_dir() else path.stem

        for idx, item in enumerate(raw_evals):
            loc = f"{json_path.name}#evaluations[{idx}]"
            records.append(
                _normalize_response_evaluation(
                    item,
                    run_id=run_id,
                    source_location=loc,
                    expected_by_case_id=expected_by_case_id,
                    expected_by_pair=expected_by_pair,
                )
            )
    else:
        assert csv_path is not None
        source_format = "csv"
        if run_id is None and summary_payload is not None and summary_payload.get("run_id"):
            run_id = str(summary_payload["run_id"]).strip()
        if run_id is None:
            run_id = path.name if path.is_dir() else path.stem
        records, csv_warnings = _load_csv_records(
            csv_path,
            run_id=run_id,
            expected_by_case_id=expected_by_case_id,
            expected_by_pair=expected_by_pair,
        )
        warnings.extend(csv_warnings)

    if summary_payload is not None:
        warnings.extend(
            _validate_summary_consistency(
                summary_payload,
                run_id=run_id,
                records=records,
                summary_path=summary_path,
            )
        )
        if eval_mode is None and summary_payload.get("evaluation_mode"):
            eval_mode = str(summary_payload["evaluation_mode"])
        if eval_ts is None and summary_payload.get("evaluation_timestamp"):
            eval_ts = _parse_datetime(summary_payload.get("evaluation_timestamp"), str(summary_path))

    if rejected_in_source:
        warnings.append(
            f"Source Phase 6 output reported {len(rejected_in_source)} rejected record(s)."
        )

    deduped_records, removed_count, dup_warnings = _detect_and_resolve_duplicates(
        records,
        policy=policy,
    )
    warnings.extend(dup_warnings)

    run_metadata = RunMetadata(
        run_id=run_id,
        evaluation_mode=eval_mode,
        evaluation_timestamp=eval_ts,
        dataset_version=dataset_version,
        dataset_size=dataset_size or (len(expected_specs) if expected_specs else None),
        source_format=source_format,
        source_path=str(path),
    )
    return Phase7AInputBundle(
        run_metadata=run_metadata,
        records=deduped_records,
        expected_cases=expected_specs,
        duplicate_policy=policy,
        identical_duplicates_removed=removed_count,
        warnings=warnings,
        rejected_records_in_source=rejected_in_source,
    )
