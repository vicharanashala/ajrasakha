"""Serves the latest saved gap report to the React dashboard.

It reads the file made by gap_report.py, so it never needs the database password.

    uvicorn api:app --port 8000
"""

import json
import os
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query
from fastapi.staticfiles import StaticFiles

HERE = Path(__file__).resolve().parent
app = FastAPI(title="Crop-wise GDB Gap Report")


def load_report():
    folder = Path(os.getenv("GAP_REPORT_DIR", HERE / "output"))
    try:
        return json.loads((folder / "report.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise HTTPException(404, "No report yet. Run gap_report.py first.") from None


@app.get("/api/report")
def report():
    """Totals, heatmap and outreach list."""
    data = load_report()
    crops = sorted({gap["crop"] for gap in data.pop("gaps")})
    return {**data, "crops": crops}


@app.get("/api/gaps")
def gaps(crop: str | None = None, state: str | None = None, limit: int = Query(20, ge=1, le=200)):
    """The most needed questions first, for one crop or state if given."""
    found = [
        gap for gap in load_report()["gaps"]
        if (not crop or gap["crop"] == crop) and (not state or state in gap["states"])
    ]
    return {"total": len(found), "gaps": found[:limit]}


# After "npm run build", the same server also shows the dashboard.
if (HERE / "frontend" / "dist").is_dir():
    app.mount("/", StaticFiles(directory=HERE / "frontend" / "dist", html=True), name="dashboard")
