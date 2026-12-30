"""Layer 2 Real Cross-Boundary Edge-Case Runner.

Imports the actual FastAPI applications and guardrail modules across:
  - apis/weather_apis
  - apis/mandi_apis
  - apis/writing_assistant
  - gdb-draft
  - apis/answer-check
  - ai/ajrasakha/tools/golden

Executes real in-process HTTP requests via Starlette/FastAPI TestClient with
mocked external DB/LLM dependencies and prints JSON results to stdout.
"""

from __future__ import annotations

import importlib
import json
import os
import sys
import types
from contextlib import contextmanager, redirect_stdout
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

ROOT = Path(__file__).resolve().parents[2]


@contextmanager
def isolated_app_env(app_dir: Path, extra_paths: list[Path] | None = None):
    """Temporarily prepend app_dir to sys.path and clean conflicting cached modules."""
    paths = [str(app_dir)] + [str(p) for p in (extra_paths or [])]
    saved_path = list(sys.path)
    saved_cwd = os.getcwd()
    # Evict generic module names so each microservice resolves its own modules cleanly.
    for mod_name in list(sys.modules.keys()):
        if mod_name in {"main", "models", "config", "common", "check_api", "draft_api"} or mod_name.startswith(
            ("assistant", "checker", "anara_", "local_index", "library_files", "record_sources")
        ):
            sys.modules.pop(mod_name, None)

    for p in reversed(paths):
        if p not in sys.path:
            sys.path.insert(0, p)
    os.chdir(app_dir)
    try:
        yield
    finally:
        os.chdir(saved_cwd)
        sys.path[:] = saved_path


def run_check(results: list[dict], category: str, name: str, fn) -> None:
    try:
        msg = fn()
        results.append({"category": category, "name": name, "status": "PASS", "message": msg})
    except Exception as exc:
        results.append(
            {
                "category": category,
                "name": name,
                "status": "FAIL",
                "message": f"{type(exc).__name__}: {exc}",
            }
        )


def test_weather_apis(results: list[dict], TestClient) -> None:
    weather_dir = ROOT / "apis" / "weather_apis"
    with isolated_app_env(weather_dir):
        os.environ["API_KEYS"] = "test-weather-key"
        import main as weather_main

        importlib.reload(weather_main)
        client = TestClient(weather_main.app)

        def check_health():
            r = client.get("/health")
            assert r.status_code == 200, f"expected 200, got {r.status_code}"
            assert r.json().get("status") == "healthy"
            return "GET /health -> 200 healthy"

        def check_auth_gates():
            weather_main._API_KEYS = []
            r503 = client.get("/weather-live?lat=17.385&lon=78.4867")
            assert r503.status_code == 503, f"expected 503 when API_KEYS unset, got {r503.status_code}"

            weather_main._API_KEYS = ["test-weather-key"]
            r401 = client.get("/weather-live?lat=17.385&lon=78.4867", headers={"X-API-Key": "wrong"})
            assert r401.status_code == 401, f"expected 401 on wrong key, got {r401.status_code}"
            return "Verified fail-closed 503 (unconfigured) and 401 (invalid X-API-Key)"

        def check_india_bounds():
            headers = {"X-API-Key": "test-weather-key"}
            for lat, lon in [(6.6, 78.0), (37.2, 78.0), (17.0, 68.0), (17.0, 97.5)]:
                r = client.get(f"/weather-live?lat={lat}&lon={lon}", headers=headers)
                assert r.status_code == 400, f"expected 400 for ({lat},{lon}), got {r.status_code}"
                rf = client.get(f"/weather-forecast?lat={lat}&lon={lon}", headers=headers)
                assert rf.status_code == 400, f"expected 400 forecast for ({lat},{lon}), got {rf.status_code}"
            return "Verified 400 India bounding-box rejection on /weather-live & /weather-forecast"

        def check_live_and_etag_304():
            headers = {"X-API-Key": "test-weather-key"}
            sample_payload = {
                "location": {"latitude": 17.385, "longitude": 78.4867},
                "liveTemperature": 30.2,
                "humidity": 62.0,
                "rainfall": 0.0,
                "windSpeed": 8.5,
                "feelsLikeTemperature": 31.0,
                "weatherCondition": "Clear",
            }
            sample_meta = {
                "source": "annam_ws",
                "station_name": "Hyderabad AWS",
                "station_distance_km": 4.2,
                "recorded_at": datetime.now(timezone.utc).isoformat(),
            }
            with patch.object(weather_main, "_serve_hot", return_value=(dict(sample_payload), dict(sample_meta))):
                r200 = client.get("/weather-live?lat=17.385&lon=78.4867", headers=headers)
                assert r200.status_code == 200, f"expected 200, got {r200.status_code}: {r200.text}"
                etag = r200.headers.get("etag")
                assert etag, "missing ETag header"
                r304 = client.get(
                    "/weather-live?lat=17.385&lon=78.4867",
                    headers={**headers, "If-None-Match": etag},
                )
                assert r304.status_code == 304, f"expected 304 on If-None-Match, got {r304.status_code}"
            return "Verified 200 payload, ETag header, and 304 Not Modified revalidation"

        run_check(results, "Live-Service:weather_apis", "GET /health", check_health)
        run_check(results, "Live-Service:weather_apis", "Fail-Closed 503 & X-API-Key 401", check_auth_gates)
        run_check(results, "Live-Service:weather_apis", "India Bounding Box 400 Gate", check_india_bounds)
        run_check(results, "Live-Service:weather_apis", "ETag & Conditional 304 Flow", check_live_and_etag_304)


def test_mandi_apis(results: list[dict], TestClient) -> None:
    mandi_dir = ROOT / "apis" / "mandi_apis"
    with isolated_app_env(mandi_dir):
        os.environ["API_KEYS"] = "test-mandi-key"
        import main as mandi_main

        importlib.reload(mandi_main)
        client = TestClient(mandi_main.app)

        def check_health_and_auth():
            rh = client.get("/health")
            assert rh.status_code == 200 and rh.json() == {"status": "ok"}
            mandi_main._API_KEYS = []
            r503 = client.get("/v1/mandis/nearby?lat=30.9&lng=75.8")
            assert r503.status_code == 503, f"expected 503, got {r503.status_code}"
            mandi_main._API_KEYS = ["test-mandi-key"]
            r401 = client.get("/v1/mandis/nearby?lat=30.9&lng=75.8", headers={"X-API-Key": "bad"})
            assert r401.status_code == 401, f"expected 401, got {r401.status_code}"
            return "Verified /health 200, fail-closed 503, and 401 invalid X-API-Key"

        def check_validation_boundaries():
            headers = {"X-API-Key": "test-mandi-key"}
            r_lat = client.get("/v1/mandis/nearby?lat=95&lng=75.8", headers=headers)
            assert r_lat.status_code == 400, f"expected 400 on lat=95, got {r_lat.status_code}"
            r_rad = client.get("/v1/mandis/nearby?lat=30.9&lng=75.8&radius_km=101", headers=headers)
            assert r_rad.status_code == 422, f"expected 422 on radius_km=101, got {r_rad.status_code}"
            r_oid = client.get("/v1/mandi/invalid-id/prices/nearby", headers=headers)
            assert r_oid.status_code == 400, f"expected 400 on invalid ObjectId, got {r_oid.status_code}"
            r_sort = client.get("/v1/mandi/507f1f77bcf86cd799439011/prices/nearby?sort=bad", headers=headers)
            assert r_sort.status_code == 400, f"expected 400 on invalid sort, got {r_sort.status_code}"
            return "Verified lat/lon 400, radius_km 422, ObjectId 400, and sort enum 400 gates"

        def check_mocked_nearby_success():
            from bson import ObjectId

            headers = {"X-API-Key": "test-mandi-key"}
            mid = ObjectId("507f1f77bcf86cd799439011")
            pid = ObjectId("507f1f77bcf86cd799439012")
            cid = ObjectId("507f1f77bcf86cd799439013")

            mock_db = MagicMock()
            mock_avail = MagicMock()
            mock_avail.aggregate.return_value = [
                {"items": [{"_id": mid, "name": "Ludhiana APMC", "distance_m": 2400}], "total": [{"n": 1}]}
            ]
            mock_avail.count_documents.return_value = 1

            today_dt = datetime.now(timezone.utc)
            mock_listings = MagicMock()
            mock_listings.aggregate.side_effect = [
                [{"_id": mid, "updated": today_dt}],
                [
                    {
                        "_id": ObjectId(),
                        "mandi_id": mid,
                        "product_id": pid,
                        "variety": "Sharbati",
                        "latest": {"date": today_dt, "modal_price": 2450, "min_price": 2300, "max_price": 2550},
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

            with patch.object(mandi_main, "get_db", return_value=mock_db):
                r1 = client.get("/v1/mandis/nearby?lat=30.9&lng=75.8", headers=headers)
                assert r1.status_code == 200, f"expected 200, got {r1.status_code}: {r1.text}"
                body1 = r1.json()
                assert body1["data"][0]["distance_km"] == 2.4
                assert body1["pagination"]["total"] == 1

                r2 = client.get(f"/v1/mandi/{mid}/prices/nearby?sort=price_high", headers=headers)
                assert r2.status_code == 200, f"expected 200, got {r2.status_code}: {r2.text}"
                body2 = r2.json()
                assert body2["data"][0]["crop"] == "Wheat"
                assert body2["data"][0]["modal"] == 2450
            return "Verified /v1/mandis/nearby and /v1/mandi/{id}/prices/nearby response schemas"

        run_check(results, "Live-Service:mandi_apis", "Health, 503 Fail-Closed & 401 Auth", check_health_and_auth)
        run_check(results, "Live-Service:mandi_apis", "Geo, Radius, ObjectId & Sort Gates", check_validation_boundaries)
        run_check(results, "Live-Service:mandi_apis", "Nearby Mandis & Prices Payload Parity", check_mocked_nearby_success)


def test_writing_assistant(results: list[dict], TestClient) -> None:
    wa_dir = ROOT / "apis" / "writing_assistant"
    with isolated_app_env(wa_dir):
        import main as wa_main
        from assistant import config as wa_config, guardrails as wa_guardrails

        client = TestClient(wa_main.app)

        def check_api_key_and_health():
            assert client.get("/health").status_code == 200
            prev = wa_config.WRITING_ASSISTANT_API_KEY
            try:
                wa_config.WRITING_ASSISTANT_API_KEY = "wa-secret"
                r401 = client.post("/polish-draft", json={"question": "q", "draft": "d"})
                assert r401.status_code == 401, f"expected 401, got {r401.status_code}"
                assert r401.json()["detail"]["code"] == "INVALID_API_KEY"
            finally:
                wa_config.WRITING_ASSISTANT_API_KEY = prev
            return "Verified /health 200 and X-API-Key 401 INVALID_API_KEY"

        def check_30k_char_cap():
            prev = wa_config.WRITING_ASSISTANT_API_KEY
            try:
                wa_config.WRITING_ASSISTANT_API_KEY = ""
                r422 = client.post(
                    "/polish-draft",
                    json={"question": "Wheat rust?", "draft": "a" * 30_001},
                )
                assert r422.status_code == 422, f"expected 422 for 30,001 chars, got {r422.status_code}"

                r200 = client.post(
                    "/polish-draft",
                    json={
                        "question": "Wheat rust?",
                        "draft": "a" * 30_000,
                        "skipStructuralValidation": True,
                        "skipPolish": True,
                    },
                )
                assert r200.status_code == 200, f"expected 200 at 30,000 chars, got {r200.status_code}: {r200.text}"
                body = r200.json()
                assert body["structuralValidation"]["status"] == "skipped"
                assert body["languagePolishing"]["status"] == "skipped"
            finally:
                wa_config.WRITING_ASSISTANT_API_KEY = prev
            return "Verified 30,001-char 422 rejection and 30,000-char CamelCase SKIPPED 200 contract"

        def check_real_guardrail_dosage_and_negation():
            from assistant.models import CheckStatus

            # 1. Verify fail-closed behavior when chemical staging DB is unavailable (NOT_RUN -> FAILED, confirmed_change=False)
            fail_closed = wa_guardrails.run_guardrail(
                "Leaf blight is a fungal disese affecting wheet crops.",
                "Leaf blight is a fungal disease affecting wheat crops.",
            )
            assert fail_closed.status.value == "failed"
            assert fail_closed.confirmed_change is False
            assert fail_closed.checked_tokens.chemical_names == CheckStatus.NOT_RUN

            # 2. Verify real dosage/negation rejection vs harmless typo fix pass
            with (
                patch.object(wa_guardrails.chemical_matcher, "detect_chemicals", return_value=frozenset()),
                patch.object(wa_guardrails, "llm_client") as mock_llm,
            ):
                mock_llm.check_technical_preservation.return_value = None
                dosage_res = wa_guardrails.run_guardrail(
                    "Spray neem oil at 5 ml per litre of water.",
                    "Spray neem oil at 2 ml per litre of water.",
                )
                assert dosage_res.status.value == "failed", "Dosage change 5ml->2ml must fail guardrail"
                assert dosage_res.confirmed_change is True

                neg_res = wa_guardrails.run_guardrail(
                    "Do not apply the spray before flowering.",
                    "Apply the spray before flowering.",
                )
                assert neg_res.status.value == "failed", "Negation removal must fail guardrail"

                typo_res = wa_guardrails.run_guardrail(
                    "Leaf blight is a fungal disese affecting wheet crops.",
                    "Leaf blight is a fungal disease affecting wheat crops.",
                )
                assert typo_res.status.value == "passed", f"Harmless typo fix should pass, got {typo_res}"
            return "Verified fail-closed chemical DB gate + dosage/negation catch + typo-fix pass"

        run_check(results, "Live-Service:writing_assistant", "Health & X-API-Key 401 Gate", check_api_key_and_health)
        run_check(results, "Live-Service:writing_assistant", "30,000 Char Cap & CamelCase Flags", check_30k_char_cap)
        run_check(results, "Live-Service:writing_assistant", "Preservation Guardrail (Dosage/Negation/Typo)", check_real_guardrail_dosage_and_negation)


def test_gdb_draft(results: list[dict], TestClient) -> None:
    draft_dir = ROOT / "gdb-draft"
    with isolated_app_env(draft_dir):
        import draft_api

        client = TestClient(draft_api.app)

        def check_auth_and_validation():
            assert client.get("/health").status_code == 200
            prev = os.environ.get("GDB_DRAFT_TOKEN")
            try:
                os.environ["GDB_DRAFT_TOKEN"] = "draft-secret"
                r401 = client.post("/draft", json={"question": "Wheat rust control?"})
                assert r401.status_code == 401, f"expected 401, got {r401.status_code}"

                r422_q = client.post(
                    "/draft",
                    headers={"x-draft-token": "draft-secret"},
                    json={"question": "q" * 4001},
                )
                assert r422_q.status_code == 422, f"expected 422 on >4000 char question, got {r422_q.status_code}"

                r422_s = client.post(
                    "/draft",
                    headers={"x-draft-token": "draft-secret"},
                    json={
                        "question": "Valid question?",
                        "sources": [{"url": f"https://example.com/{i}.pdf", "name": f"f{i}"} for i in range(11)],
                    },
                )
                assert r422_s.status_code == 422, f"expected 422 on >10 sources, got {r422_s.status_code}"
            finally:
                if prev is None:
                    os.environ.pop("GDB_DRAFT_TOKEN", None)
                else:
                    os.environ["GDB_DRAFT_TOKEN"] = prev
            return "Verified /health, x-draft-token 401, 4000-char & 10-source 422 gates"

        def check_mocked_draft_and_pdf_404():
            prev = os.environ.get("GDB_DRAFT_TOKEN")
            try:
                os.environ["GDB_DRAFT_TOKEN"] = "draft-secret"
                with (
                    patch.object(draft_api, "record_source_passages", return_value=([], [])),
                    patch.object(draft_api, "agent_research", return_value=None),
                    patch.object(
                        draft_api,
                        "search_library",
                        return_value=[{"passageId": "p1", "documentId": "doc1", "documentName": "PAU.pdf", "text": "Use Propiconazole"}],
                    ),
                    patch.object(
                        draft_api,
                        "draft_answer",
                        return_value={
                            "answer": "Spray Propiconazole 25 EC.",
                            "citations": [{"passageNumber": 1, "documentName": "PAU.pdf", "documentId": "doc1", "pageNumber": 4, "passageId": "p1"}],
                            "note": "",
                        },
                    ),
                    patch.object(draft_api.library_files, "openable_document_ids", return_value={"doc1"}),
                    patch.object(draft_api, "_pdf_path", return_value=None),
                ):
                    r = client.post(
                        "/draft",
                        headers={"x-draft-token": "draft-secret"},
                        json={"question": "Yellow rust in wheat?", "crop": "Wheat", "state": "Punjab"},
                    )
                    assert r.status_code == 200, f"expected 200, got {r.status_code}: {r.text}"
                    data = r.json()
                    assert data["answer"] == "Spray Propiconazole 25 EC."
                    assert len(data["citations"]) == 1

                    r404 = client.get("/documents/missing-doc/pdf", headers={"x-draft-token": "draft-secret"})
                    assert r404.status_code == 404
            finally:
                if prev is None:
                    os.environ.pop("GDB_DRAFT_TOKEN", None)
                else:
                    os.environ["GDB_DRAFT_TOKEN"] = prev
            return "Verified /draft response schema (answer/citations/note) and /documents/{id}/pdf 404"

        run_check(results, "Live-Service:gdb-draft", "Token Auth & Input Limits (4000 chars / 10 sources)", check_auth_and_validation)
        run_check(results, "Live-Service:gdb-draft", "Mocked Draft Synthesis & Missing PDF 404", check_mocked_draft_and_pdf_404)


def test_answer_check_and_golden_api(results: list[dict], TestClient) -> None:
    ac_dir = ROOT / "apis" / "answer-check" / "checker"
    with isolated_app_env(ac_dir):
        import check_api

        client = TestClient(check_api.app)

        def check_answer_check_api():
            assert client.get("/health").status_code == 200
            with patch.object(check_api._EXECUTOR, "submit", return_value=None):
                r_post = client.post(
                    "/check",
                    json={"question": "How to control aphids?", "answer": "Spray imidacloprid."},
                )
                assert r_post.status_code == 200, f"expected 200, got {r_post.status_code}"
                assert r_post.json().get("job_id")
            assert client.get("/check/nonexistent-job-id").status_code == 404
            return "Verified /health 200, POST /check job creation, and GET /check/{unknown} 404"

        run_check(results, "Live-Service:answer-check", "Job Lifecycle & Missing Job 404", check_answer_check_api)

    ai_dir = ROOT / "ai"
    with isolated_app_env(ai_dir):
        # Provide lightweight stub for heavy/optional ML & embedding deps if unavailable in minimal CI
        for optional_mod in ("sentence_transformers", "FlagEmbedding"):
            if optional_mod not in sys.modules:
                try:
                    __import__(optional_mod)
                except ImportError:
                    stub = types.ModuleType(optional_mod)
                    stub.SentenceTransformer = MagicMock()
                    sys.modules[optional_mod] = stub

        prev_env = {
            k: os.environ.get(k)
            for k in ("GOLDEN_MONGODB_URI", "GOLDEN_MONGODB_INDEX")
        }
        if not prev_env["GOLDEN_MONGODB_URI"]:
            os.environ["GOLDEN_MONGODB_URI"] = "mongodb://localhost:27017/test"
        if not prev_env["GOLDEN_MONGODB_INDEX"]:
            os.environ["GOLDEN_MONGODB_INDEX"] = "test_vector_index"

        try:
            if "ajrasakha.tools.golden.golden_embeddings" not in sys.modules:
                try:
                    __import__("ajrasakha.tools.golden.golden_embeddings")
                except ImportError:
                    emb_stub = types.ModuleType("ajrasakha.tools.golden.golden_embeddings")
                    emb_stub.embed_text = AsyncMock(return_value=[0.0] * 1024)
                    sys.modules["ajrasakha.tools.golden.golden_embeddings"] = emb_stub

            def check_golden_api_contracts():
                from ajrasakha.tools.golden import golden_api

                client = TestClient(golden_api.app)
                assert client.get("/health").status_code == 200
                r422 = client.post("/v1/gdb/search", json={"rephrased_query": "wheat rust"})
                assert r422.status_code == 422, f"expected 422 missing crop/state, got {r422.status_code}"

                r422_dup = client.post("/v1/gdb/check-pending-duplicate", json={})
                assert r422_dup.status_code == 422, f"expected 422 empty duplicate body, got {r422_dup.status_code}"

                with patch.object(
                    golden_api,
                    "check_pending_duplicate",
                    side_effect=ValueError("invalid question_id"),
                ):
                    r400 = client.post(
                        "/v1/gdb/check-pending-duplicate",
                        json={"question_id": "invalid-id"},
                    )
                    assert r400.status_code == 400, f"expected 400, got {r400.status_code}"
                return "Verified Golden API /health 200, /v1/gdb/search 422, and duplicate-check 422/400"

            run_check(results, "Live-Service:golden_api", "Search 422 & Duplicate Check 400 Gates", check_golden_api_contracts)
        finally:
            for k, v in prev_env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v


def main() -> int:
    try:
        from fastapi.testclient import TestClient
    except Exception as exc:
        print(
            json.dumps(
                {
                    "available": False,
                    "reason": f"FastAPI TestClient unavailable in {sys.executable}: {exc}",
                    "results": [],
                }
            )
        )
        return 0

    results: list[dict] = []
    # Redirect stdout from imported microservices (e.g., logging/print) to stderr
    # so the final JSON payload printed below is never corrupted.
    with redirect_stdout(sys.stderr):
        test_weather_apis(results, TestClient)
        test_mandi_apis(results, TestClient)
        test_writing_assistant(results, TestClient)
        test_gdb_draft(results, TestClient)
        test_answer_check_and_golden_api(results, TestClient)

    print(json.dumps({"available": True, "python": sys.executable, "results": results}))
    return 1 if any(r["status"] == "FAIL" for r in results) else 0


if __name__ == "__main__":
    raise SystemExit(main())
