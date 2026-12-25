from fastapi import APIRouter, Response
from typing import Dict, Any
from app.services.digest_service import digest_service
from app.database import get_db

router = APIRouter(prefix="/digest", tags=["Weekly Agri Digest"])

@router.get("/latest")
def get_latest_digest():
    """
    Retrieves the most recent weekly digest report for the Agri Team.
    Generates one if none exists.
    """
    db = get_db()
    latest = db["digests"].find_one({}, {"_id": 0}, sort=[("generated_at", -1)])
    if not latest:
        latest = digest_service.generate_weekly_digest()
        # Remove _id if inserted
        if "_id" in latest:
            del latest["_id"]
    return latest

@router.post("/generate")
def generate_fresh_digest():
    """
    Forces generation of a fresh weekly digest report analyzing current feedback data.
    """
    digest = digest_service.generate_weekly_digest()
    if "_id" in digest:
        del digest["_id"]
    return digest

@router.get("/export/markdown")
def export_digest_markdown():
    """
    Exports the weekly digest as plain markdown for email distribution or report sharing.
    """
    db = get_db()
    latest = db["digests"].find_one({}, sort=[("generated_at", -1)])
    if not latest:
        latest = digest_service.generate_weekly_digest()
    
    markdown_content = latest.get("markdown_content", "No digest available.")
    return Response(content=markdown_content, media_type="text/markdown")
