from fastapi import APIRouter, Query, HTTPException
from typing import Optional, List, Dict, Any
from app.database import get_db
from app.models import FeedbackCreate
from app.services.whatsapp_service import hash_phone, parse_feedback_reply
from app.services.flagging_service import evaluate_and_flag_entry
import uuid
from datetime import datetime, timezone

router = APIRouter(prefix="/feedback", tags=["Feedback Records"])

@router.get("")
def list_feedback(
    gdb_entry_id: Optional[str] = Query(None),
    is_helpful: Optional[bool] = Query(None),
    domain: Optional[str] = Query(None),
    state: Optional[str] = Query(None),
    limit: int = Query(50, le=200)
):
    """
    Lists recent individual farmer feedback records with filters.
    """
    db = get_db()
    query = {}
    if gdb_entry_id:
        query["gdb_entry_id"] = gdb_entry_id
    if is_helpful is not None:
        query["is_helpful"] = is_helpful
    if domain:
        query["domain"] = domain
    if state:
        query["state"] = state

    records = list(db["feedback"].find(query, {"_id": 0}).sort("timestamp", -1).limit(limit))
    return records

@router.get("/entry/{entry_id}")
def get_entry_feedback_history(entry_id: str):
    """
    Retrieves all farmer feedback history for a specific GDB entry.
    """
    db = get_db()
    records = list(db["feedback"].find({"gdb_entry_id": entry_id}, {"_id": 0}).sort("timestamp", -1))
    return {
        "gdb_entry_id": entry_id,
        "total_records": len(records),
        "records": records
    }

@router.post("/manual")
def record_manual_feedback(req: FeedbackCreate):
    """
    Records feedback directly (useful for testing or multi-channel call-center feedback).
    """
    db = get_db()
    entry = None
    if req.gdb_entry_id:
        entry = db["gdb_entries"].find_one({"entry_id": req.gdb_entry_id})
    if not entry:
        raise HTTPException(status_code=404, detail="GDB entry not found")

    is_helpful = parse_feedback_reply(req.reply_text)
    if is_helpful is None:
        raise HTTPException(status_code=400, detail="Invalid reply. Please send '1' (Helpful) or '2' (Not Helpful).")

    feedback_id = f"FB-{uuid.uuid4().hex[:8].upper()}"
    doc = {
        "feedback_id": feedback_id,
        "phone_hash": hash_phone(req.phone_number),
        "gdb_entry_id": req.gdb_entry_id,
        "is_helpful": is_helpful,
        "raw_reply": req.reply_text,
        "crop": entry.get("crop", "General"),
        "domain": entry.get("domain", "General Advisory"),
        "state": req.state or entry.get("state", "Maharashtra"),
        "language": req.language or entry.get("language", "hi"),
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "farmer_notes": req.farmer_notes
    }
    db["feedback"].insert_one(doc)
    flag_res = evaluate_and_flag_entry(req.gdb_entry_id)

    return {
        "status": "success",
        "feedback_id": feedback_id,
        "is_helpful": is_helpful,
        "flag_evaluation": flag_res
    }
