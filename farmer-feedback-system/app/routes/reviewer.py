from fastapi import APIRouter, HTTPException, Body
from typing import Optional, List, Dict, Any
from app.database import get_db
from app.services.flagging_service import run_flagging_pipeline_all, evaluate_and_flag_entry
from datetime import datetime, timezone

router = APIRouter(prefix="/reviewer", tags=["Reviewer Pipeline"])

@router.get("/queue")
def get_reviewer_queue(status: Optional[str] = None):
    """
    Returns all GDB entries currently flagged for re-review in the reviewer queue.
    """
    db = get_db()
    query = {}
    if status and status != "All":
        query["status"] = status
    items = list(db["reviewer_queue"].find(query, {"_id": 0}).sort("positive_ratio", 1))
    return items

@router.post("/pipeline/run")
def trigger_flagging_pipeline():
    """
    Manually triggers the automated flagging pipeline across all GDB entries in the database.
    Checks if positive ratio < 60% with 10+ responses and routes flagged items to reviewer queue.
    """
    summary = run_flagging_pipeline_all()
    return summary

@router.put("/queue/{queue_id}")
def update_queue_item(
    queue_id: str,
    payload: Dict[str, Any] = Body(...)
):
    """
    Updates a reviewer queue ticket (assign reviewer, change status, add notes).
    """
    db = get_db()
    item = db["reviewer_queue"].find_one({"queue_id": queue_id})
    if not item:
        raise HTTPException(status_code=404, detail="Reviewer queue item not found")

    update_fields = {}
    if "assigned_reviewer" in payload:
        update_fields["assigned_reviewer"] = payload["assigned_reviewer"]
    if "status" in payload:
        update_fields["status"] = payload["status"]
    if "reviewer_comments" in payload:
        update_fields["reviewer_comments"] = payload["reviewer_comments"]
    if "action_plan" in payload:
        update_fields["action_plan"] = payload["action_plan"]
    
    update_fields["updated_at"] = datetime.now(timezone.utc).isoformat()
    db["reviewer_queue"].update_one({"queue_id": queue_id}, {"$set": update_fields})

    # Sync status to GDB entry if under review
    if payload.get("status") == "in_progress":
        db["gdb_entries"].update_one(
            {"entry_id": item["gdb_entry_id"]},
            {"$set": {"status": "under_review"}}
        )

    return {"status": "success", "queue_id": queue_id, "updated": update_fields}

@router.post("/resolve/{queue_id}")
def resolve_reviewer_ticket(
    queue_id: str,
    payload: Dict[str, Any] = Body(...)
):
    """
    Submits a revised answer for the flagged GDB entry, clears the review queue,
    and updates GDB with the improved agricultural recommendation.
    """
    db = get_db()
    item = db["reviewer_queue"].find_one({"queue_id": queue_id})
    if not item:
        raise HTTPException(status_code=404, detail="Reviewer queue item not found")

    revised_answer = payload.get("revised_answer")
    reviewer_notes = payload.get("reviewer_notes", "Content revised based on farmer feedback.")
    reviewer_name = payload.get("reviewer_name", "Agri-Expert")

    if not revised_answer:
        raise HTTPException(status_code=400, detail="revised_answer is required")

    now_iso = datetime.now(timezone.utc).isoformat()

    # 1. Update GDB Entry
    db["gdb_entries"].update_one(
        {"entry_id": item["gdb_entry_id"]},
        {"$set": {
            "answer": revised_answer,
            "status": "updated",
            "review_notes": f"Revised by {reviewer_name}: {reviewer_notes}",
            "updated_at": now_iso
        }}
    )

    # 2. Mark queue item resolved
    db["reviewer_queue"].update_one(
        {"queue_id": queue_id},
        {"$set": {
            "status": "resolved",
            "reviewer_comments": reviewer_notes,
            "action_plan": f"Answer rewritten and verified by {reviewer_name}",
            "updated_at": now_iso
        }}
    )

    return {
        "status": "success",
        "message": f"Entry {item['gdb_entry_id']} successfully revised and re-activated in GDB.",
        "gdb_entry_id": item["gdb_entry_id"],
        "queue_id": queue_id
    }
