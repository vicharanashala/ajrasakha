"""
End-to-End Test Suite for ACE Farmer Answer Feedback Loop System.
Tests:
1. Health & Database Status
2. WhatsApp Webhook Verification
3. WhatsApp Query Delivery & Follow-up Prompt
4. Farmer Feedback Capture & Session Linking
5. Automated Flagging Rule (< 60% positive across 10+ votes)
6. Reviewer Queue & Agronomist Resolution
7. Feedback Analytics Aggregations (Overall, Domain, Language, State)
8. Weekly Agri Team Digest & Markdown Export
"""

import pytest
from app.main import health_check
from app.database import get_db
from app.seed_data import seed_database
from app.config import settings
from app.models import SimulateQueryRequest, SimulateFeedbackRequest
from app.routes.whatsapp import verify_webhook, simulate_farmer_query, simulate_farmer_feedback
from app.routes.feedback import list_feedback, get_entry_feedback_history
from app.routes.analytics import get_overview, get_entries_scores, get_domain_breakdown, get_language_breakdown, get_state_breakdown
from app.routes.reviewer import get_reviewer_queue, trigger_flagging_pipeline, resolve_reviewer_ticket
from app.routes.digest import get_latest_digest, export_digest_markdown
from fastapi import HTTPException

@pytest.fixture(scope="module", autouse=True)
def setup_test_db():
    seed_database(force_reseed=True)
    yield

def test_health_check():
    res = health_check()
    assert res["status"] == "healthy"
    assert res["counts"]["gdb_entries"] >= 20
    assert res["counts"]["feedback_records"] >= 500
    assert res["flagging_rules"]["min_feedback_threshold"] == 10
    assert res["flagging_rules"]["positive_ratio_threshold"] == 0.60

def test_whatsapp_webhook_verification():
    # Valid token
    resp = verify_webhook(
        hub_mode="subscribe",
        hub_challenge="CHALLENGE_CODE_12345",
        hub_verify_token=settings.WHATSAPP_VERIFY_TOKEN
    )
    assert resp.body.decode() == "CHALLENGE_CODE_12345"

    # Invalid token raises 403 HTTPException
    with pytest.raises(HTTPException) as exc_info:
        verify_webhook(
            hub_mode="subscribe",
            hub_challenge="CHALLENGE_CODE_12345",
            hub_verify_token="invalid_token"
        )
    assert exc_info.value.status_code == 403

def test_whatsapp_farmer_interaction_end_to_end():
    test_phone = "+919999000222"

    # 1. Farmer sends query to AjraSakha
    q_res = simulate_farmer_query(SimulateQueryRequest(
        phone_number=test_phone,
        query="कपास में माहू का नियंत्रण",
        gdb_entry_id="GDB-1001",
        state="Maharashtra",
        language="hi"
    ))
    assert q_res["gdb_entry_id"] == "GDB-1001"
    assert any(phrase in q_res["follow_up_prompt"] for phrase in ["Was this helpful", "उपयोगी थी", "काम आई", "10,000 किसान भाइयों"])
    assert q_res["awaiting_feedback"] is True

    # Check session in DB
    db = get_db()
    session = db["farmer_sessions"].find_one({"phone_number": test_phone})
    assert session is not None
    assert session["last_gdb_entry_id"] == "GDB-1001"
    assert session["awaiting_feedback"] is True

    # 2. Farmer replies "1" (Helpful)
    fb_res = simulate_farmer_feedback(SimulateFeedbackRequest(
        phone_number=test_phone,
        reply="1"
    ))
    assert fb_res["status"] == "success"
    assert fb_res["gdb_entry_id"] == "GDB-1001"
    assert fb_res["is_helpful"] is True
    assert "धन्यवाद" in fb_res["reply_message"] or "Thank you" in fb_res["reply_message"]

    # Verify session marked not awaiting feedback
    session_after = db["farmer_sessions"].find_one({"phone_number": test_phone})
    assert session_after["awaiting_feedback"] is False

    # Verify feedback was stored in MongoDB collection
    stored = db["feedback"].find_one({"feedback_id": fb_res["feedback_id"]})
    assert stored is not None
    assert stored["gdb_entry_id"] == "GDB-1001"
    assert stored["is_helpful"] is True

def test_automated_flagging_threshold():
    """
    Simulates a low-rated GDB entry breaching the threshold
    (< 60% positive with 10+ responses) and asserts quarantine into reviewer queue.
    """
    db = get_db()
    entry_id = "GDB-THRESHOLD-TEST"

    db["gdb_entries"].delete_one({"entry_id": entry_id})
    db["gdb_entries"].insert_one({
        "entry_id": entry_id,
        "crop": "Cotton",
        "domain": "Pest & Disease Management",
        "question": "Threshold test question",
        "answer": "Academic chemical formula without farmer dosage.",
        "state": "Maharashtra",
        "language": "en",
        "status": "active"
    })
    db["feedback"].delete_many({"gdb_entry_id": entry_id})

    # Record 10 responses: 2 Helpful (20%), 8 Not Helpful (80%)
    for i in range(10):
        phone = f"+9198000001{i:02d}"
        simulate_farmer_query(SimulateQueryRequest(
            phone_number=phone,
            query="test",
            gdb_entry_id=entry_id,
            language="en"
        ))
        simulate_farmer_feedback(SimulateFeedbackRequest(
            phone_number=phone,
            reply="1" if i < 2 else "2"
        ))

    # Assert GDB entry is marked flagged_for_review
    entry_doc = db["gdb_entries"].find_one({"entry_id": entry_id})
    assert entry_doc["status"] == "flagged_for_review"
    assert "Low Helpfulness Score" in entry_doc["flagged_reason"]

    # Assert item is present in reviewer queue
    queue_item = db["reviewer_queue"].find_one({"gdb_entry_id": entry_id})
    assert queue_item is not None
    assert queue_item["total_responses"] == 10
    assert queue_item["positive_responses"] == 2
    assert queue_item["positive_ratio"] == 0.20
    assert queue_item["status"] == "pending_review"

def test_reviewer_queue_and_resolution():
    queue = get_reviewer_queue()
    assert len(queue) > 0
    first_item = queue[0]
    queue_id = first_item["queue_id"]
    gdb_id = first_item["gdb_entry_id"]

    # Agronomist submits simplified revision
    res = resolve_reviewer_ticket(
        queue_id=queue_id,
        payload={
            "revised_answer": "सरल उपाय: 15 लीटर पंप में 60 मिली कोराजन मिलाकर छिड़काव करें।",
            "reviewer_notes": "Clarified practical dosage per 15L pump.",
            "reviewer_name": "Dr. Ramesh (Agronomist)"
        }
    )
    assert res["status"] == "success"

    db = get_db()
    updated_gdb = db["gdb_entries"].find_one({"entry_id": gdb_id})
    assert updated_gdb["status"] == "updated"
    assert "15 लीटर पंप" in updated_gdb["answer"]

def test_analytics_aggregations():
    # Overall summary
    ov = get_overview()
    assert ov["total_feedback"] > 500
    assert 0 <= ov["overall_helpfulness_ratio"] <= 100
    assert len(ov["daily_trend"]) > 0

    # Entries score table
    entries = get_entries_scores(sort_by="lowest_score")
    assert len(entries) >= 20
    # First item has lowest positive ratio among entries with votes
    assert entries[0]["helpfulness_percentage"] is not None

    # Domain analytics
    domains = get_domain_breakdown()
    assert len(domains) >= 4

    # Language analytics
    langs = get_language_breakdown()
    assert len(langs) >= 3

    # State analytics
    states = get_state_breakdown()
    assert len(states) >= 4

def test_agri_team_weekly_digest():
    digest = get_latest_digest()
    assert "date_label" in digest
    assert "markdown_content" in digest
    assert "Top Lowest-Rated GDB Entries" in digest["markdown_content"]
    assert len(digest["top_flagged_entries"]) > 0

    # Test markdown export
    md_resp = export_digest_markdown()
    assert md_resp.media_type == "text/markdown"
    assert "# 🌾 ACE Agri Team — Weekly GDB Feedback Digest" in md_resp.body.decode()

def test_emotional_appeal_and_cron_reminder():
    from app.routes.analytics import get_deep_insights
    from app.services.cron_service import cron_service

    # 1. Emotional Appeal prompt test
    res = simulate_farmer_query(SimulateQueryRequest(
        phone_number="+919999000333",
        query="कपास कीट नियंत्रण",
        gdb_entry_id="GDB-1001",
        use_emotional_appeal=True,
        language="hi"
    ))
    assert "10,000 किसान भाइयों" in res["follow_up_prompt"]

    # 2. Test Deep Insights 12 analyses suite
    insights = get_deep_insights()
    assert "1_bayesian_confidence" in insights
    assert "2_domain_frustration_matrix" in insights
    assert "3_crop_vulnerability_matrix" in insights
    assert "4_vernacular_disparity" in insights
    assert "5_regional_state_atlas" in insights
    assert "6_response_latency_decay" in insights
    assert "7_hourly_diurnal_engagement" in insights
    assert "8_answer_length_elasticity" in insights
    assert "9_chemical_jargon_penalty" in insights
    assert "10_quarantine_quadrant" in insights
    assert "11_root_cause_pareto" in insights
    assert "12_emotional_appeal_ab_test" in insights
    assert "13_cron_reminder_funnel" in insights

    # 3. Test Cron Reminder Scan
    cron_res = cron_service.run_unanswered_feedback_scan(force_all=True)
    assert "reminders_sent" in cron_res
    metrics = cron_service.get_cron_metrics()
    assert metrics["cron_status"] == "active"
    assert metrics["recovery_conversion_rate"] > 0


def test_tamil_nadu_crops_and_language_support():
    """Verifies Tamil Nadu agro-climatic zones, Tamil language prompts, and Coconut/Banana crops."""
    # 1. Test Tamil advisory delivery with emotional appeal
    res = simulate_farmer_query(SimulateQueryRequest(
        phone_number="+919444000888",
        query="தென்னை மரத்தில் காண்டாமிருக வண்டு தாக்குதல்",
        gdb_entry_id="GDB-1021",
        use_emotional_appeal=True,
        language="ta",
        state="Tamil Nadu"
    ))
    assert res["gdb_entry_id"] == "GDB-1021"
    assert "10,000 விவசாய சகோதரர்களின்" in res["follow_up_prompt"]
    assert "ஆம்" in res["follow_up_prompt"]

    # 2. Test positive Tamil feedback reply ("ஆம்")
    fb_res = simulate_farmer_feedback(SimulateFeedbackRequest(
        phone_number="+919444000888",
        reply="ஆம்"
    ))
    assert fb_res["status"] == "success"
    assert fb_res["is_helpful"] is True
    assert "நன்றி" in fb_res["reply_message"]

    # 3. Test negative Tamil feedback reply ("இல்லை")
    simulate_farmer_query(SimulateQueryRequest(
        phone_number="+919444000999",
        query="வாழையில் சிகடோகா இலைப்புள்ளி நோய்",
        gdb_entry_id="GDB-1022",
        use_emotional_appeal=True,
        language="ta",
        state="Tamil Nadu"
    ))
    fb_neg = simulate_farmer_feedback(SimulateFeedbackRequest(
        phone_number="+919444000999",
        reply="இல்லை"
    ))
    assert fb_neg["status"] == "success"
    assert fb_neg["is_helpful"] is False
