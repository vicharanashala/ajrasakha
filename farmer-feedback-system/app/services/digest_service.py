from datetime import datetime, timezone
from typing import Dict, Any, List
from app.database import get_db
from app.services.analytics_service import analytics_service
from app.config import settings

class DigestService:
    @staticmethod
    def generate_weekly_digest() -> Dict[str, Any]:
        """
        Compiles the weekly executive digest for the ACE Agri-Science team,
        prioritizing lowest-rated GDB entries and pinpointing root causes.
        """
        db = get_db()
        overall = analytics_service.get_overall_summary()
        domain_data = analytics_service.get_domain_analytics()
        lang_data = analytics_service.get_language_analytics()
        state_data = analytics_service.get_state_analytics()
        
        # Get all entries with at least 5 responses, sorted by lowest score
        entries = analytics_service.get_entries_analytics(sort_by="lowest_score")
        eligible_for_digest = [e for e in entries if e["total_responses"] >= 5]
        
        # Priority list of entries needing intervention
        top_low_rated = eligible_for_digest[:10]

        # Annotate each with Agri Team root-cause analysis hypotheses
        annotated_entries = []
        for e in top_low_rated:
            score = e["helpfulness_percentage"]
            ratio_txt = f"{score}%" if score is not None else "N/A"
            
            # Diagnose reason based on characteristics
            diagnosis = "Answer requires content revision"
            recommendation = "Review and simplify for field application"
            
            answer_text = e["answer"]
            if len(answer_text) > 280:
                diagnosis = "Excessive text length / overly technical formatting for WhatsApp mobile screen"
                recommendation = "Condense into 3 clear bullet points with bold dosage numbers"
            elif any(w in answer_text.lower() for w in ["emulsifiable", "active ingredient", "systemic organophosphate", "iupac", "chemical formula"]):
                diagnosis = "Overly academic chemical terminology without recognizable commercial brand names or pump dosages"
                recommendation = "Include standard market brand names (e.g. Chlorantraniliprole 18.5% SC) with per-15L knapsack pump measure"
            elif e["domain"] == "Weather & Irrigation":
                diagnosis = "Assumes modern drip/canal infrastructure; lacks alternatives for rainfed or tube-well farmers"
                recommendation = "Add practical advice for rainfed conditions and stage-specific critical irrigation"
            elif e["domain"] == "Govt Schemes & Subsidies":
                diagnosis = "Missing direct portal URL, required documents list, or local Krishi Kendra contact info"
                recommendation = "Add step-by-step documentation checklist and CSC / Krishi Bhavan contact steps"

            annotated_entries.append({
                "entry_id": e["entry_id"],
                "crop": e["crop"],
                "domain": e["domain"],
                "question": e["question"],
                "current_answer": e["answer"],
                "state": e["state"],
                "language": e["language"],
                "helpfulness_percentage": score,
                "total_responses": e["total_responses"],
                "positive_responses": e["positive_responses"],
                "negative_responses": e["negative_responses"],
                "status": e["status"],
                "root_cause_diagnosis": diagnosis,
                "recommended_action": recommendation
            })

        # Generate human-readable markdown digest
        today_str = datetime.now(timezone.utc).strftime("%d %B %Y")
        markdown_report = f"""# 🌾 ACE Agri Team — Weekly GDB Feedback Digest
**Report Generation Date:** {today_str}
**Review Cycle:** Week 1 Pilot Production Run
**System Scope:** AjraSakha WhatsApp Bot & Global Knowledge Database (GDB)

---

### 1. Executive Summary & Quality Signal
* **Total Farmer Feedback Logged:** {overall['total_feedback']:,} responses
* **System-Wide Helpfulness Ratio:** **{overall['overall_helpfulness_ratio']}% Positive** ({overall['positive_feedback']:,} helpful / {overall['negative_feedback']:,} unhelpful)
* **GDB Entries Triggered for Re-Review:** **{overall['flagged_entries_count']} entries** flagged (threshold: < {int(settings.POSITIVE_RATIO_THRESHOLD*100)}% positive across {settings.MIN_FEEDBACK_THRESHOLD}+ responses)
* **Pending in Reviewer Queue:** {overall['pending_reviewer_queue_count']} entries

> **Why This Matters:** For the first time, GDB quality is directly driven by field-level farmer satisfaction rather than purely internal reviewer checks. Farmers have identified critical usability gaps in scientifically accurate answers that fail on the ground.

---

### 2. High Priority: Top Lowest-Rated GDB Entries
The following entries received the poorest helpfulness feedback from farmers and require immediate review by domain agronomists:

"""
        for idx, item in enumerate(annotated_entries, 1):
            markdown_report += f"""#### {idx}. [{item['entry_id']}] {item['crop']} — {item['domain']}
* **Farmer Query:** *"{item['question']}"*
* **Helpfulness Score:** **{item['helpfulness_percentage']}%** ({item['positive_responses']}/{item['total_responses']} farmers found helpful)
* **Status:** `{item['status'].upper()}` | **Region/Lang:** {item['state']} ({item['language']})
* **Identified Root Cause:** {item['root_cause_diagnosis']}
* **Agronomist Action Item:** {item['recommended_action']}
* **Current Snippet:** > "{item['current_answer'][:180]}..."

"""

        markdown_report += f"""---

### 3. Domain Quality Breakdown
| Domain | Total Feedback | Helpful % | Flagged Entries | Action Required |
|:---|:---:|:---:|:---:|:---|
"""
        for d in domain_data:
            urgent = "⚠️ High Review Priority" if d['helpfulness_percentage'] < 65 else ("⚡ Monitor" if d['helpfulness_percentage'] < 80 else "✅ Good Health")
            markdown_report += f"| {d['domain']} | {d['total_feedback']} | **{d['helpfulness_percentage']}%** | {d['flagged_entries']} | {urgent} |\n"

        markdown_report += f"""
---

### 4. Language & Geographic Disparity Analysis
* **Lowest Satisfaction Language:** {lang_data[0]['language_name']} ({lang_data[0]['helpfulness_percentage']}%) — Farmers note technical terminology is too academic and does not match vernacular dialect.
* **Lowest Satisfaction State:** {state_data[0]['state']} ({state_data[0]['helpfulness_percentage']}%) — Recommended field check for region-specific agro-climatic advisory.

---

### 5. Agreed Next Steps for Agri Team
1. **Week 1 Review Sprint:** Reviewer team to assign and revise the top flagged entries in the Reviewer Pipeline.
2. **Standardized WhatsApp Format:** Enforce 3-bullet max structure with bold practical measurements (e.g. "per 15L spray tank").
3. **Weekly Cadence:** Automated weekly digest delivery every Monday at 08:00 AM IST to agronomy leads.
"""

        digest_record = {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "date_label": today_str,
            "overall_summary": overall,
            "top_flagged_entries": annotated_entries,
            "domain_breakdown": domain_data,
            "language_breakdown": lang_data,
            "state_breakdown": state_data,
            "markdown_content": markdown_report
        }

        # Store in DB digests collection
        db["digests"].insert_one(digest_record)

        return digest_record

digest_service = DigestService()
