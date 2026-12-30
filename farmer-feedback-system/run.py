"""
Runner script for ACE Farmer Answer Feedback Loop System.
Starts the FastAPI application and launches the interactive dashboard.
"""

import sys
import uvicorn
from app.config import settings
from app.database import db_manager

def main():
    db_status = db_manager.get_status()
    print("=" * 70)
    print("🌾 ACE — FARMER ANSWER FEEDBACK LOOP SYSTEM")
    print("=" * 70)
    print(f"📦 Database Engine   : {db_status['engine']}")
    print(f"⚙️  Flagging Threshold : < {int(settings.POSITIVE_RATIO_THRESHOLD*100)}% positive across {settings.MIN_FEEDBACK_THRESHOLD}+ responses")
    print(f"🌐 Dashboard UI      : http://localhost:8000")
    print(f"📱 WhatsApp Simulator: http://localhost:8000 (Click 'WhatsApp Bot Simulator')")
    print(f"📑 API Documentation : http://localhost:8000/docs")
    print(f"📊 Health & Metrics  : http://localhost:8000/api/health")
    print("=" * 70)
    print("Starting server... Press Ctrl+C to stop.")
    
    uvicorn.run("app.main:app", host="127.0.0.1", port=8000, reload=False, log_level="info")

if __name__ == "__main__":
    main()
