import uuid
from datetime import datetime, timezone
from typing import Dict, Any, List
import logging

from app.config import settings
from app.database import get_db

logger = logging.getLogger(__name__)

def evaluate_and_flag_entry(gdb_entry_id: str) -> Dict[str, Any]:
    """
    Evaluates a single GDB entry against the automated flagging criteria:
    If total_responses >= MIN_FEEDBACK_THRESHOLD and positive_ratio < POSITIVE_RATIO_THRESHOLD,
    the entry is automatically flagged and routed to the reviewer queue.
    """
    db = get_db()
    
    # Get all feedback records for this GDB entry
    feedback_cursor = db["feedback"].find({"gdb_entry_id": gdb_entry_id})
    feedback_list = list(feedback_cursor)
    total_responses = len(feedback_list)

    if total_responses == 0:
        return {
            "gdb_entry_id": gdb_entry_id,
            "total_responses": 0,
            "positive_ratio": 0.0,
            "flagged": False,
            "reason": "No feedback yet."
        }

    positive_responses = sum(1 for fb in feedback_list if fb.get("is_helpful") is True)
    negative_responses = total_responses - positive_responses
    positive_ratio = round(positive_responses / total_responses, 4)

    entry = db["gdb_entries"].find_one({"entry_id": gdb_entry_id})
    if not entry:
        return {"error": f"Entry {gdb_entry_id} not found", "flagged": False}

    current_status = entry.get("status", "active")
    
    # Check threshold breach
    threshold_breached = (
        total_responses >= settings.MIN_FEEDBACK_THRESHOLD and 
        positive_ratio < settings.POSITIVE_RATIO_THRESHOLD
    )

    if threshold_breached:
        reason = (
            f"Low Helpfulness Score: {positive_ratio * 100:.1f}% positive "
            f"({positive_responses}/{total_responses} responses), "
            f"below target {settings.POSITIVE_RATIO_THRESHOLD * 100:.0f}% threshold "
            f"(min sample: {settings.MIN_FEEDBACK_THRESHOLD})."
        )
        
        now_iso = datetime.now(timezone.utc).isoformat()
        
        # Update entry status if not already under review/flagged
        if current_status not in ["flagged_for_review", "under_review"]:
            db["gdb_entries"].update_one(
                {"entry_id": gdb_entry_id},
                {"$set": {
                    "status": "flagged_for_review",
                    "flagged_at": now_iso,
                    "flagged_reason": reason,
                    "updated_at": now_iso
                }}
            )
            logger.info("Flagged GDB entry %s for re-review: %s", gdb_entry_id, reason)

        # Upsert into reviewer queue
        queue_item = {
            "gdb_entry_id": gdb_entry_id,
            "crop": entry.get("crop", "Unknown"),
            "domain": entry.get("domain", "General"),
            "question": entry.get("question", ""),
            "answer": entry.get("answer", ""),
            "state": entry.get("state", "All-India"),
            "language": entry.get("language", "en"),
            "total_responses": total_responses,
            "positive_responses": positive_responses,
            "negative_responses": negative_responses,
            "positive_ratio": positive_ratio,
            "flagged_at": entry.get("flagged_at", now_iso),
            "flag_reason": reason,
            "status": "pending_review" if current_status != "under_review" else "in_progress",
            "updated_at": now_iso
        }
        
        existing_queue = db["reviewer_queue"].find_one({"gdb_entry_id": gdb_entry_id})
        if existing_queue:
            db["reviewer_queue"].update_one(
                {"gdb_entry_id": gdb_entry_id},
                {"$set": queue_item}
            )
        else:
            queue_item["queue_id"] = f"REV-{uuid.uuid4().hex[:6].upper()}"
            queue_item["assigned_reviewer"] = "Agri-Reviewer Queue"
            queue_item["reviewer_comments"] = None
            queue_item["action_plan"] = None
            db["reviewer_queue"].insert_one(queue_item)

        return {
            "gdb_entry_id": gdb_entry_id,
            "total_responses": total_responses,
            "positive_responses": positive_responses,
            "negative_responses": negative_responses,
            "positive_ratio": positive_ratio,
            "flagged": True,
            "reason": reason
        }

    return {
        "gdb_entry_id": gdb_entry_id,
        "total_responses": total_responses,
        "positive_responses": positive_responses,
        "negative_responses": negative_responses,
        "positive_ratio": positive_ratio,
        "flagged": False,
        "reason": "Within acceptable helpfulness threshold."
    }

def run_flagging_pipeline_all() -> Dict[str, Any]:
    """
    Evaluates all GDB entries in the database and updates reviewer queue.
    """
    db = get_db()
    all_entries = list(db["gdb_entries"].find({}, {"entry_id": 1}))
    scanned_count = len(all_entries)
    flagged_new = []
    already_flagged = []
    healthy_count = 0

    for entry in all_entries:
        eid = entry["entry_id"]
        res = evaluate_and_flag_entry(eid)
        if res.get("flagged"):
            flagged_new.append(res)
        else:
            healthy_count += 1

    return {
        "scanned_entries": scanned_count,
        "flagged_entries_count": len(flagged_new),
        "healthy_entries_count": healthy_count,
        "flagged_entries": flagged_new,
        "min_threshold": settings.MIN_FEEDBACK_THRESHOLD,
        "positive_ratio_threshold": settings.POSITIVE_RATIO_THRESHOLD,
        "executed_at": datetime.now(timezone.utc).isoformat()
    }
