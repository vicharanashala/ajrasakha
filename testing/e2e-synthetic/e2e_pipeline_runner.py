"""Layer 3 End-to-End Interconnected Pipeline Runner.

Executes real in-process journeys across Ajrasakha's interconnected components:
  1. Weather Dynamic Flow: new_weather_agent timeframe/intent + imd_weather MCP + weather_apis v3 (X-API-Key, India bounds, ETag 304)
  2. Mandi Dynamic Flow: mandi_apis (/v1/mandis/nearby, /prices/nearby) + daily_price_formatter grounding
  3. PoP v2 Knowledge Flow: pop_v2 MCP tool execution with state/crop priority
  4. GDB Agent Normalization & Fallback Flow: exact match -> similar match -> reviewer fallback + location extraction
  5. Authoring, Quality Check & GDB-Draft Flow: gdb-draft (scanned file notice, x-draft-token) -> writing_assistant (30k cap, guardrail) -> answer-check (/check job lifecycle)

Prints structured JSON with real measured post-import execution timings to stdout.
"""

from __future__ import annotations

import asyncio
import importlib
import json
import os
import sys
import time
import types
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

ROOT = Path(__file__).resolve().parents[2]


@contextmanager
def isolated_app_env(app_dir: Path):
    saved_path = list(sys.path)
    saved_cwd = os.getcwd()
    for mod_name in list(sys.modules.keys()):
        if mod_name in {
            "main",
            "models",
            "config",
            "common",
            "constants",
            "mcp_app",
            "pop_service",
            "retrieval",
            "embedding_client",
            "metadata_cache",
            "chemical_guard",
            "logging_config",
            "check_api",
            "draft_api",
        } or mod_name.startswith(
            ("assistant", "checker", "anara_", "local_index", "library_files", "record_sources")
        ):
            sys.modules.pop(mod_name, None)

    if str(app_dir) not in sys.path:
        sys.path.insert(0, str(app_dir))
    os.chdir(app_dir)
    try:
        yield
    finally:
        os.chdir(saved_cwd)
        sys.path[:] = saved_path


def run_stage(stages: list[dict], stage_id: str, title: str, question_types: list[str], fn) -> None:
    try:
        exec_ms, detail = fn()
        stages.append(
            {
                "id": stage_id,
                "title": title,
                "questionTypes": question_types,
                "status": "PASSED",
                "durationMs": round(exec_ms, 2),
                "detail": detail,
            }
        )
    except Exception as exc:
        stages.append(
            {
                "id": stage_id,
                "title": title,
                "questionTypes": question_types,
                "status": "FAILED",
                "durationMs": 0.0,
                "detail": f"{type(exc).__name__}: {exc}",
            }
        )


def stage_weather_e2e(stages: list[dict], TestClient) -> None:
    def _run():
        exec_ms = 0.0
        # 1. AI Weather timeframe classification
        with isolated_app_env(ROOT / "ai"):
            os.environ.setdefault("MINIMAX_API_KEY", "test-key")
            from ajrasakha.agents import new_weather_agent as nw

            t0 = time.perf_counter()
            assert nw._is_today_only("weather forecast for ludhiana today") is True
            assert nw._wants_week_forecast("weather forecast for ludhiana today") is False
            assert nw._wants_week_forecast("7 day forecast for ropar") is True
            is_past, is_fc = nw._classify_timeframe(
                "past 24 hours rain in ludhiana", None, None, None, None, "2026-12-05"
            )
            assert is_past is False and is_fc is False
            exec_ms += (time.perf_counter() - t0) * 1000

        # 2. IMD Weather MCP tool execution
        with isolated_app_env(ROOT / "mcp" / "mcp_containers" / "imd_weather"):
            import mcp_app as imd_mcp

            mock_svc = MagicMock()
            mock_svc.fetch_by_type.return_value = {"success": True, "data_type": "forecast", "days": 5}
            t0 = time.perf_counter()
            with patch.object(imd_mcp, "get_service", return_value=mock_svc):
                mcp_res = asyncio.run(imd_mcp.imd_weather(30.9, 75.85, "forecast"))
                assert mcp_res["success"] is True and mcp_res["days"] == 5
            exec_ms += (time.perf_counter() - t0) * 1000

        # 3. Weather APIs v3 HTTP flow (401 -> 400 outside India -> 200 -> 304 ETag)
        with isolated_app_env(ROOT / "apis" / "weather_apis"):
            os.environ["API_KEYS"] = "e2e-weather-key"
            import main as weather_main

            importlib.reload(weather_main)
            client = TestClient(weather_main.app)
            payload = {
                "location": {"latitude": 30.9, "longitude": 75.85},
                "liveTemperature": 21.4,
                "humidity": 55.0,
                "rainfall": 0.0,
                "windSpeed": 6.2,
                "feelsLikeTemperature": 21.0,
                "weatherCondition": "Clear",
            }
            meta = {
                "source": "annam_ws",
                "station_name": "Ludhiana AWS",
                "station_distance_km": 2.1,
                "recorded_at": datetime.now(timezone.utc).isoformat(),
            }
            t0 = time.perf_counter()
            assert client.get("/weather-live?lat=30.9&lon=75.85").status_code == 401
            assert (
                client.get(
                    "/weather-live?lat=5.0&lon=75.85", headers={"X-API-Key": "e2e-weather-key"}
                ).status_code
                == 400
            )
            with patch.object(weather_main, "_serve_hot", return_value=(dict(payload), dict(meta))):
                r200 = client.get(
                    "/weather-live?lat=30.9&lon=75.85", headers={"X-API-Key": "e2e-weather-key"}
                )
                assert r200.status_code == 200
                r304 = client.get(
                    "/weather-live?lat=30.9&lon=75.85",
                    headers={"X-API-Key": "e2e-weather-key", "If-None-Match": r200.headers["etag"]},
                )
                assert r304.status_code == 304
            exec_ms += (time.perf_counter() - t0) * 1000

        return exec_ms, "Verified new_weather_agent timeframe + imd_weather MCP + weather_apis v3 401/400/200/304"

    run_stage(
        stages,
        "E2E-WEATHER",
        "Weather Dynamic Pipeline (Agent -> IMD MCP -> Weather API v3)",
        ["Weather Dynamic"],
        _run,
    )


def stage_mandi_e2e(stages: list[dict], TestClient) -> None:
    def _run():
        from bson import ObjectId

        exec_ms = 0.0
        with isolated_app_env(ROOT / "apis" / "mandi_apis"):
            os.environ["API_KEYS"] = "e2e-mandi-key"
            import main as mandi_main

            importlib.reload(mandi_main)
            client = TestClient(mandi_main.app)

            mid = ObjectId("507f1f77bcf86cd799439021")
            pid = ObjectId("507f1f77bcf86cd799439022")
            cid = ObjectId("507f1f77bcf86cd799439023")
            today_dt = datetime.now(timezone.utc)

            mock_db = MagicMock()
            mock_avail = MagicMock()
            mock_avail.aggregate.return_value = [
                {"items": [{"_id": mid, "name": "Karnal Mandi", "distance_m": 5100}], "total": [{"n": 1}]}
            ]
            mock_avail.count_documents.return_value = 1

            mock_listings = MagicMock()
            mock_listings.aggregate.side_effect = [
                [{"_id": mid, "updated": today_dt}],
                [
                    {
                        "_id": ObjectId(),
                        "mandi_id": mid,
                        "product_id": pid,
                        "variety": "HD-2967",
                        "latest": {"date": today_dt, "modal_price": 2380, "min_price": 2290, "max_price": 2440},
                    }
                ],
            ]
            mock_products = MagicMock()
            mock_products.find.return_value.max_time_ms.return_value = [
                {"_id": pid, "crop_id": cid, "name": "Wheat", "price_unit": "Rs/quintal"}
            ]
            mock_crops = MagicMock()
            mock_crops.find.return_value.max_time_ms.return_value = [{"_id": cid, "name": "Wheat"}]
            mapping = {
                "available_mandi": mock_avail,
                mandi_main.LISTINGS: mock_listings,
                mandi_main.PRODUCTS: mock_products,
                mandi_main.CROPS: mock_crops,
            }
            mock_db.__getitem__.side_effect = lambda k: mapping[k]

            t0 = time.perf_counter()
            with patch.object(mandi_main, "get_db", return_value=mock_db):
                r_near = client.get("/v1/mandis/nearby?lat=29.68&lng=76.99", headers={"X-API-Key": "e2e-mandi-key"})
                assert r_near.status_code == 200
                mandi_id = r_near.json()["data"][0]["id"]
                r_prices = client.get(
                    f"/v1/mandi/{mandi_id}/prices/nearby?sort=price_high",
                    headers={"X-API-Key": "e2e-mandi-key"},
                )
                assert r_prices.status_code == 200
                price_item = r_prices.json()["data"][0]
                assert price_item["crop"] == "Wheat" and price_item["modal"] == 2380
            exec_ms += (time.perf_counter() - t0) * 1000

        with isolated_app_env(ROOT / "ai"):
            from ajrasakha.agents import daily_price_formatter as dpf

            t0 = time.perf_counter()
            assert dpf.fmt_price(price_item["modal"]) == "Rs 2380"
            assert dpf.summary_is_grounded("Wheat modal price in Karnal is Rs 2380.", "Modal price 2380") is True
            assert dpf.summary_is_grounded("Wheat modal price is Rs 9999.", "Modal price 2380") is False
            exec_ms += (time.perf_counter() - t0) * 1000

        return exec_ms, "Verified mandi_apis nearby+prices lookup + daily_price_formatter grounding check"

    run_stage(
        stages,
        "E2E-MANDI",
        "Mandi Dynamic Pipeline (Mandi APIs -> Formatter Grounding)",
        ["Mandi Dynamic"],
        _run,
    )


def stage_pop_e2e(stages: list[dict]) -> None:
    def _run():
        # Ensure pop_v2 imports cleanly even in minimal environments without heavy numpy wheel
        try:
            import numpy  # noqa: F401
        except ImportError:
            np_stub = types.ModuleType("numpy")
            np_stub.ndarray = list
            np_stub.array = lambda x, *a, **kw: x
            np_stub.asarray = lambda x, *a, **kw: x
            sys.modules["numpy"] = np_stub

        with isolated_app_env(ROOT / "mcp" / "mcp_containers" / "pop_v2"):
            import mcp_app as pop_mcp
            from models import ContextPOP, POPContextResponse, POPMetaData

            fake_resp = POPContextResponse(
                contexts=[
                    ContextPOP(
                        text="Apply 45 kg N/acre in split doses.",
                        meta_data=POPMetaData(
                            similarity_score=0.91,
                            source="https://pau.edu/pop/kharif",
                            source_name="PAU_Kharif_PoP.pdf",
                            doc_origin="Punjab",
                        ),
                    )
                ],
                response_guidance="Generate answer using available data.",
            )
            t0 = time.perf_counter()
            with (
                patch.object(pop_mcp, "ensure_pop_started", return_value=None),
                patch.object(pop_mcp, "fetch_pop_context", AsyncMock(return_value=fake_resp)),
                patch.object(pop_mcp, "get_pop_states_and_crops_export", return_value={"Punjab": ["Rice", "Wheat"]}),
            ):
                meta = asyncio.run(pop_mcp.get_pop_states_and_crops())
                ctx = asyncio.run(
                    pop_mcp.get_context_from_package_of_practices("Basmati rice NPK ratio", "Punjab", "Rice")
                )
                assert "Punjab" in meta and len(ctx.contexts) == 1 and ctx.contexts[0].meta_data.doc_origin == "Punjab"
            exec_ms = (time.perf_counter() - t0) * 1000
        return exec_ms, "Verified pop_v2 MCP state/crop metadata and PoP retrieval response model"

    run_stage(stages, "E2E-POP", "Package of Practices Pipeline (PoP v2 MCP)", ["Static Dynamic"], _run)


def stage_gdb_and_fallback_e2e(stages: list[dict]) -> None:
    def _run():
        with isolated_app_env(ROOT / "ai"):
            from ajrasakha.agents import answer_quality as aq, gdb_agent as ga, location_context as lc

            t0 = time.perf_counter()
            # 1. Location extraction & state normalization
            place, state = lc.extract_location_from_query("Yellow rust in wheat in Ludhiana, Punjab")
            assert place and "ludhiana" in place.lower()
            assert lc.normalize_state_name(state or "punjab") == "Punjab"

            # 2. Exact match hit
            exact_norm = ga._normalize_gdb_response(
                {
                    "rephrased_query": "How to manage pink bollworm in cotton?",
                    "crop": "Cotton",
                    "state": "Punjab",
                    "exact_match": {
                        "question_id": "q1",
                        "question": "How to manage pink bollworm in cotton?",
                        "answer": "Install 5 pheromone traps per acre and spray neem oil.",
                        "details": [{"source_name": "PAU", "source_link": "https://pau.edu", "author_name": "Dr. A"}],
                    },
                },
                "How to manage pink bollworm in cotton?",
                "Cotton",
                "Punjab",
            )
            assert exact_norm["is_exact"] is True and exact_norm["exact_match"]["similarity_score"] == 1

            # 3. Miss -> AI fallback disclaimer lifecycle & expert sufficiency
            miss_norm = ga._normalize_gdb_response(
                {"exact_match": {}, "selected_match": None},
                "Unseen zinc deficiency query",
                "Wheat",
                "Punjab",
            )
            assert miss_norm["is_exact"] is False and miss_norm["is_similar"] is False

            provisional = aq.ensure_two_hour_disclaimer("Apply zinc sulphate 21% at 25 kg/ha.")
            assert aq.has_two_hour_disclaimer(provisional) is True
            cleaned = aq.strip_two_hour_disclaimer(provisional)
            assert "zinc sulphate" in cleaned.lower()

            expert_reply = (
                "Recommended by ICAR / PAU agricultural scientist: apply zinc sulphate 21% at 25 kg/ha "
                "as basal soil application and follow up with foliar spray of 0.5% zinc sulphate + 0.25% lime. "
                "Source: https://www.pau.edu/wheat-advisory"
            )
            assert aq.is_sufficient_expert_answer(expert_reply) is True
            exec_ms = (time.perf_counter() - t0) * 1000
        return exec_ms, "Verified GDB exact-match normalization, miss fallback disclaimer, and answer quality helpers"

    run_stage(
        stages,
        "E2E-GDB-FALLBACK",
        "Tier-1 GDB Retrieval & Fallback Disclaimer Lifecycle",
        ["GDB", "Unique", "Outreach", "Scheme Dynamic"],
        _run,
    )


def stage_reviewer_draft_polish_check_e2e(stages: list[dict], TestClient) -> None:
    def _run():
        exec_ms = 0.0
        # 1. gdb-draft: scanned file pending notice & draft synthesis
        with isolated_app_env(ROOT / "gdb-draft"):
            import draft_api

            os.environ["GDB_DRAFT_TOKEN"] = "e2e-draft-token"
            client = TestClient(draft_api.app)
            t0 = time.perf_counter()
            with (
                patch.object(
                    draft_api,
                    "record_source_passages",
                    return_value=(
                        [],
                        ["scan.pdf: Anara is still reading this file (it is scanned); draft again in a few minutes to use it"],
                    ),
                ),
                patch.object(draft_api, "agent_research", return_value=None),
                patch.object(
                    draft_api,
                    "search_library",
                    return_value=[{"passageId": "p1", "documentId": "doc1", "documentName": "PAU.pdf", "text": "Propiconazole 25 EC"}],
                ),
                patch.object(
                    draft_api,
                    "draft_answer",
                    return_value={
                        "answer": "Spray Propiconazole 25 EC at 1 ml per litre.",
                        "citations": [{"passageNumber": 1, "documentName": "PAU.pdf", "documentId": "doc1", "pageNumber": 2, "passageId": "p1"}],
                        "note": "",
                    },
                ),
                patch.object(draft_api.library_files, "openable_document_ids", return_value={"doc1"}),
            ):
                r_draft = client.post(
                    "/draft",
                    headers={"x-draft-token": "e2e-draft-token"},
                    json={"question": "Yellow rust spray in wheat?", "crop": "Wheat", "state": "Punjab"},
                )
                assert r_draft.status_code == 200
                draft_body = r_draft.json()
                assert "Propiconazole" in draft_body["answer"]
                assert "scanned" in draft_body["note"].lower()
            exec_ms += (time.perf_counter() - t0) * 1000

        # 2. writing_assistant: 30k cap + guardrail dosage protection
        with isolated_app_env(ROOT / "apis" / "writing_assistant"):
            import main as wa_main
            from assistant import config as wa_config, guardrails as wa_guardrails
            from assistant.models import CheckStatus

            wa_config.WRITING_ASSISTANT_API_KEY = "e2e-wa-key"
            wa_client = TestClient(wa_main.app)
            t0 = time.perf_counter()
            assert (
                wa_client.post(
                    "/polish-draft",
                    headers={"X-API-Key": "e2e-wa-key"},
                    json={"question": "Yellow rust?", "draft": "x" * 30_001},
                ).status_code
                == 422
            )
            with (
                patch.object(wa_guardrails.chemical_matcher, "detect_chemicals", return_value=frozenset()),
                patch.object(wa_guardrails, "llm_client") as mock_llm,
            ):
                mock_llm.check_technical_preservation.return_value = None
                g_fail = wa_guardrails.run_guardrail(
                    "Spray Propiconazole 25 EC at 1 ml per litre.",
                    "Spray Propiconazole 25 EC at 5 ml per litre.",
                )
                assert g_fail.status.value == "failed" and g_fail.checked_tokens.numbers_and_units == CheckStatus.CHANGED
            exec_ms += (time.perf_counter() - t0) * 1000

        # 3. answer-check: /check async job lifecycle
        with isolated_app_env(ROOT / "apis" / "answer-check" / "checker"):
            import check_api

            ac_client = TestClient(check_api.app)
            t0 = time.perf_counter()
            with patch.object(check_api._EXECUTOR, "submit", return_value=None):
                r_chk = ac_client.post(
                    "/check",
                    json={"question": "Yellow rust spray?", "answer": draft_body["answer"], "crop": "Wheat", "state": "Punjab"},
                )
                assert r_chk.status_code == 200 and r_chk.json().get("job_id")
            exec_ms += (time.perf_counter() - t0) * 1000

        return exec_ms, "Verified gdb-draft scanned-file note -> writing_assistant 30k/guardrail -> answer-check job flow"

    run_stage(
        stages,
        "E2E-AUTHOR-DRAFT-QA",
        "Authoring & GDB Cleaning Pipeline (gdb-draft -> writing_assistant -> answer-check)",
        ["Unique", "GDB"],
        _run,
    )


def main() -> int:
    try:
        from fastapi.testclient import TestClient
    except Exception as exc:
        print(json.dumps({"available": False, "reason": str(exc), "stages": []}))
        return 1

    stages: list[dict] = []
    stage_weather_e2e(stages, TestClient)
    stage_mandi_e2e(stages, TestClient)
    stage_pop_e2e(stages)
    stage_gdb_and_fallback_e2e(stages)
    stage_reviewer_draft_polish_check_e2e(stages, TestClient)

    print(json.dumps({"available": True, "python": sys.executable, "stages": stages}))
    return 1 if any(s["status"] == "FAILED" for s in stages) else 0


if __name__ == "__main__":
    raise SystemExit(main())
