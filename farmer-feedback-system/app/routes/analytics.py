from fastapi import APIRouter, Query
from typing import Optional, List, Dict, Any
from app.services.analytics_service import analytics_service

router = APIRouter(prefix="/analytics", tags=["Feedback Analytics"])

@router.get("/overview")
def get_overview():
    """
    Returns high-level KPI cards and 7-day daily trend data.
    """
    return analytics_service.get_overall_summary()

@router.get("/entries")
def get_entries_scores(
    domain: Optional[str] = Query(None),
    state: Optional[str] = Query(None),
    language: Optional[str] = Query(None),
    status: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    sort_by: str = Query("lowest_score", pattern="^(lowest_score|highest_score|most_feedback|flagged_first)$")
):
    """
    Returns helpfulness scores per GDB entry with multi-dimensional filtering.
    """
    return analytics_service.get_entries_analytics(
        domain=domain,
        state=state,
        language=language,
        status=status,
        search=search,
        sort_by=sort_by
    )

@router.get("/domains")
def get_domain_breakdown():
    """
    Returns helpfulness ratio and volume grouped per agricultural domain.
    """
    return analytics_service.get_domain_analytics()

@router.get("/languages")
def get_language_breakdown():
    """
    Returns helpfulness ratio and volume grouped per language.
    """
    return analytics_service.get_language_analytics()

@router.get("/states")
def get_state_breakdown():
    """
    Returns helpfulness ratio and volume grouped per state.
    """
    return analytics_service.get_state_analytics()

@router.get("/deep-insights")
def get_deep_insights():
    """
    Returns the comprehensive 12-Analysis Data Science & Statistical Learning Suite.
    """
    return analytics_service.get_deep_insights()
