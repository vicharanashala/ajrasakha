"""Opt-in controlled real-integration verifier for Phase 3D (Parts B-G).

Safety guarantees:
- Disabled by default; requires explicit ``confirm_live=True`` opt-in.
- Enforces ``reviewer_write_mode="disabled"`` so no reviewer records are created.
- Never modifies GDB records (read-only verification only).
- Never exposes API keys in logs or returned reports.
- Never substitutes synthetic data when live services, verified GDB IDs,
  validated translations, or LLM credentials are unavailable; marks those
  categories as ``blocked`` with explicit reasons.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any, Optional

import httpx

from ajrasakha.evaluation.multilingual.deepeval_judge import (
    DeepEvalConfig,
    has_judge_credentials,
    is_deepeval_available,
    run_semantic_provider_smoke_test,
)
from ajrasakha.evaluation.multilingual.runner import (
    LiveExecutionBlockedError,
    RunnerConfig,
    assert_live_execution_allowed,
    run_cases_async,
)
from ajrasakha.evaluation.multilingual.schemas import load_localized_cases, load_scenarios

DEFAULT_SCENARIOS_PATH = Path(__file__).resolve().parent / "data" / "scenarios_30.json"
DEFAULT_DATASET_PATH = Path(__file__).resolve().parent / "data" / "translations_180.json"


def assess_integration_prerequisites(
    *,
    scenarios_path: Path = DEFAULT_SCENARIOS_PATH,
    dataset_path: Path = DEFAULT_DATASET_PATH,
    runner_config: Optional[RunnerConfig] = None,
    deepeval_config: Optional[DeepEvalConfig] = None,
) -> dict[str, Any]:
    """Inspect dataset and environment prerequisites without making network calls."""
    cfg = runner_config or RunnerConfig(mode="live", confirm_live=False)
    d_cfg = deepeval_config or DeepEvalConfig()

    scenarios = load_scenarios(scenarios_path) if scenarios_path.exists() else []
    cases = load_localized_cases(dataset_path) if dataset_path.exists() else []

    verified_gdb_scenarios = [
        s for s in scenarios
        if s.get("expected_gdb")
        and s.get("expected_gdb_question_id") not in (None, "", "pending")
    ]
    validated_indic_cases = [
        c for c in cases
        if c.get("language") != "English"
        and c.get("translation_status") == "validated"
        and isinstance(c.get("query_text"), str)
        and c["query_text"].strip()
    ]

    return {
        "total_scenarios": len(scenarios),
        "total_cases": len(cases),
        "verified_gdb_count": len(verified_gdb_scenarios),
        "validated_indic_count": len(validated_indic_cases),
        "langgraph_base_url": cfg.base_url,
        "reviewer_write_mode": cfg.reviewer_write_mode,
        "deepeval_installed": is_deepeval_available(),
        "deepeval_credentials_configured": has_judge_credentials(d_cfg),
    }


async def run_controlled_integration_async(
    *,
    confirm_live: bool = False,
    confirm_semantic_smoke: bool = False,
    scenarios_path: Path = DEFAULT_SCENARIOS_PATH,
    dataset_path: Path = DEFAULT_DATASET_PATH,
    reports_dir: Optional[Path] = None,
    base_url: Optional[str] = None,
    transport: Optional[httpx.AsyncBaseTransport] = None,
) -> dict[str, Any]:
    """Run controlled Phase 3D integration checks with strict safety & blocker reporting."""
    cfg = RunnerConfig(
        mode="live",
        confirm_live=confirm_live,
        reviewer_write_mode="disabled",
        allow_reviewer_writes=False,
        run_id="phase3d_controlled_integration",
        **(
            {"reports_dir": reports_dir}
            if reports_dir is not None
            else {}
        ),
        **({"base_url": base_url} if base_url is not None else {}),
    )
    assert_live_execution_allowed(cfg)

    prereqs = assess_integration_prerequisites(
        scenarios_path=scenarios_path,
        dataset_path=dataset_path,
        runner_config=cfg,
    )

    # Probe LangGraph reachability cleanly (without mutating anything)
    reachable = False
    probe_error: Optional[str] = None
    try:
        client_kwargs: dict[str, Any] = {"timeout": httpx.Timeout(5.0, connect=3.0)}
        if transport is not None:
            client_kwargs["transport"] = transport
        async with httpx.AsyncClient(**client_kwargs) as client:
            resp = await client.get(f"{cfg.base_url.rstrip('/')}/ok")
            reachable = resp.status_code < 500
    except Exception as exc:
        probe_error = f"{type(exc).__name__}: {exc}"

    if not reachable:
        blocker = f"LangGraph service unreachable at {cfg.base_url}: {probe_error or 'non-2xx probe'}"
        return {
            "prerequisites": prereqs,
            "routing_verification": {"status": "blocked", "reason": blocker, "rows": []},
            "gdb_retrieval": {"status": "blocked", "reason": blocker, "records": []},
            "cross_lingual_parity": {"status": "blocked", "reason": blocker, "records": []},
            "indic_responses": {"status": "blocked", "reason": blocker, "records": []},
            "deepeval_smoke": run_semantic_provider_smoke_test(confirm=False),
        }

    # Execute 1 representative English scenario per domain (5 total) for Part B routing check
    scenarios = load_scenarios(scenarios_path)
    by_domain: dict[str, dict[str, Any]] = {}
    for s in scenarios:
        dom = str(s.get("domain") or "")
        if dom and dom not in by_domain:
            by_domain[dom] = {
                "case_id": f"{s['scenario_id']}__en",
                "scenario_id": s["scenario_id"],
                "domain": dom,
                "language": "English",
                "script_language": "English",
                "query_text": s["question_en"],
                "location": s.get("location"),
                "expected_component": s.get("expected_component"),
                "expected_gdb": s.get("expected_gdb"),
                "expected_gdb_question_id": s.get("expected_gdb_question_id"),
            }

    routing_records = await run_cases_async(
        list(by_domain.values()),
        cfg,
        transport=transport,
    )
    routing_rows = [
        {
            "domain": r.get("domain"),
            "query_id": r.get("case_id"),
            "expected_component": by_domain[str(r.get("domain"))].get("expected_component"),
            "actual_tools": r.get("tools_used") or [],
            "gdb_invoked": bool((r.get("plan") or {}).get("knowledge_base")) or "gdb" in (r.get("tools_used") or []),
            "result": r.get("status"),
        }
        for r in routing_records
    ]

    smoke_res = run_semantic_provider_smoke_test(confirm=confirm_semantic_smoke)
    return {
        "prerequisites": prereqs,
        "routing_verification": {"status": "executed", "rows": routing_rows},
        "gdb_retrieval": {
            "status": "blocked" if prereqs["verified_gdb_count"] == 0 else "ready",
            "reason": "0 verified expected_gdb_question_id entries in scenarios_30.json."
            if prereqs["verified_gdb_count"] == 0
            else None,
            "records": [],
        },
        "cross_lingual_parity": {
            "status": "blocked" if prereqs["validated_indic_count"] == 0 else "ready",
            "reason": "0 validated Indic translations in translations_180.json."
            if prereqs["validated_indic_count"] == 0
            else None,
            "records": [],
        },
        "indic_responses": {
            "status": "blocked" if prereqs["validated_indic_count"] == 0 else "ready",
            "reason": "0 validated Indic translations in translations_180.json."
            if prereqs["validated_indic_count"] == 0
            else None,
            "records": [],
        },
        "deepeval_smoke": smoke_res,
    }


def run_controlled_integration(**kwargs: Any) -> dict[str, Any]:
    """Synchronous wrapper around ``run_controlled_integration_async``."""
    return asyncio.run(run_controlled_integration_async(**kwargs))
