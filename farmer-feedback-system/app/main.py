import os
import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, FileResponse
from fastapi.middleware.cors import CORSMiddleware

from app.config import settings
from app.database import db_manager, get_db
from app.seed_data import seed_database
from app.routes import whatsapp, feedback, analytics, reviewer, digest

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"
)
logger = logging.getLogger(__name__)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DASHBOARD_HTML_PATH = os.path.join(BASE_DIR, "templates", "dashboard.html")

# Ensure DB is seeded with initial Week 1 data if empty
def ensure_database_ready():
    db = get_db()
    entry_count = db["gdb_entries"].count_documents({})
    if entry_count == 0:
        logger.info("Database is empty. Automatically seeding Week 1 pilot feedback dataset...")
        seed_result = seed_database(force_reseed=False)
        logger.info("Seeding completed: %s", seed_result)
    else:
        logger.info("Database ready with %d GDB entries and %d feedback records.", 
                    entry_count, db["feedback"].count_documents({}))

ensure_database_ready()

app = FastAPI(
    title=settings.PROJECT_NAME,
    version=settings.VERSION,
    description="End-to-End Farmer Answer Feedback Loop integrated with AjraSakha WhatsApp Bot, GDB Quality Monitoring & Reviewer Pipeline."
)

# CORS Middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Include Routers
app.include_router(whatsapp.router, prefix=settings.API_PREFIX)
app.include_router(feedback.router, prefix=settings.API_PREFIX)
app.include_router(analytics.router, prefix=settings.API_PREFIX)
app.include_router(reviewer.router, prefix=settings.API_PREFIX)
app.include_router(digest.router, prefix=settings.API_PREFIX)

@app.get("/", response_class=FileResponse)
@app.get("/dashboard", response_class=FileResponse)
def serve_dashboard():
    """
    Renders the interactive Farmer Feedback & Agri Reviewer Dashboard.
    """
    return FileResponse(DASHBOARD_HTML_PATH, media_type="text/html")

@app.get("/api/health")
def health_check():
    """
    Service health check including MongoDB connection status.
    """
    db_status = db_manager.get_status()
    db = get_db()
    return {
        "status": "healthy",
        "service": settings.PROJECT_NAME,
        "version": settings.VERSION,
        "database": db_status,
        "counts": {
            "gdb_entries": db["gdb_entries"].count_documents({}),
            "feedback_records": db["feedback"].count_documents({}),
            "reviewer_queue_tickets": db["reviewer_queue"].count_documents({}),
            "weekly_digests": db["digests"].count_documents({})
        },
        "flagging_rules": {
            "min_feedback_threshold": settings.MIN_FEEDBACK_THRESHOLD,
            "positive_ratio_threshold": settings.POSITIVE_RATIO_THRESHOLD
        }
    }

@app.post("/api/seed/reseed")
def reseed_data():
    """
    Endpoint to reseed the database with the initial Week 1 pilot dataset.
    """
    result = seed_database(force_reseed=True)
    return result

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app.main:app", host="0.0.0.0", port=8000, reload=True)
