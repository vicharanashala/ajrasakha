# 🌾 ACE — Farmer Answer Feedback Loop System

> **Closing the loop between field farmer experience and GDB quality.**  
> An automated feedback capture and review quarantine pipeline integrated into the **AjraSakha WhatsApp Bot**, powered by **Python (FastAPI)**, **MongoDB**, and **React**.

---

## 🎯 1. Problem Statement & Value Proposition

**ACE** maintains **20,000+ expert-validated answers** in the Global Knowledge Database (GDB). However:
* An answer can be scientifically accurate according to agronomists, yet still fail in the field because:
  * It uses overly technical chemical active ingredient names (e.g. *Chlorantraniliprole 18.5% SC*) instead of commercial brand names (*Coragen*).
  * It is too verbose or complex for a farmer reading on a smartphone screen.
  * It misses specific local realities (e.g. assuming canal irrigation in dry tubewell regions, or providing outdated government subsidy portal links).
* Prior to this system, GDB was only updated via internal reviewer checks, with zero end-user feedback from the actual farmers it was built to serve.

**This system solves that by turning every farmer interaction into a quality signal.**

---

## 🏗️ 2. What We Built

```
                          ┌─────────────────────────┐
                          │   Farmer on WhatsApp    │
                          └────────────┬────────────┘
                                       │
                    1. Farmer asks agricultural query
                                       │
                                       ▼
                          ┌─────────────────────────┐
                          │    AjraSakha Bot        │
                          │   (Answers from GDB)    │
                          └────────────┬────────────┘
                                       │
             2. Follow-up: "Was this helpful? Reply 1 for Yes, 2 for No"
                                       │
                                       ▼
                          ┌─────────────────────────┐
                          │  Farmer Replies 1 or 2  │
                          └────────────┬────────────┘
                                       │
                    3. Webhook captures & links to GDB Entry ID
                                       │
                                       ▼
       ┌───────────────────────────────────────────────────────────────┐
       │             MongoDB Feedback & Session Store                  │
       └───────────────────────────────┬───────────────────────────────┘
                                       │
                 4. Evaluates Automated Flagging Threshold
           (< 60% positive ratio across 10+ farmer interactions)
                                       │
                    ┌──────────────────┴──────────────────┐
                    ▼                                     ▼
        [Breached: < 60% with 10+]            [Healthy: ≥ 60%]
                    │                                     │
                    ▼                                     ▼
      ┌───────────────────────────┐            ┌──────────────────────┐
      │ Quarantined to Reviewer   │            │ Remains Active in    │
      │ Pipeline Queue            │            │ GDB Knowledge Base   │
      └─────────────┬─────────────┘            └──────────────────────┘
                    │
      5. Agronomist writes simplified advice & updates GDB
                    │
                    ▼
      6. Weekly Executive Digest generated for Agri Team
```

---

## ✨ 3. Core Features

### A. WhatsApp Bot Feedback Capture (AjraSakha)
* **Automatic Follow-Up:** Immediately after AjraSakha delivers a GDB recommendation, it sends:  
  `"Was this helpful? Reply 1 for Yes, 2 for No"`
* **Multilingual Localization:** Automatic fallback in **Hindi (हिंदी)**, **Marathi (मराठी)**, **Telugu (తెలుగు)**, and **English**.
* **Flexible Parser:** Understands numbers (`1`, `2`), words (`yes`, `no`, `हाँ`, `होय`, `नहीं`), emojis (`👍`, `👎`), or WhatsApp Interactive Quick-Reply buttons (`FEEDBACK_YES`, `FEEDBACK_NO`).
* **Session Linking:** Anonymously hashes the farmer's phone number and links the rating directly to the specific GDB entry ID, domain, crop, state, and timestamp.
* **Warm Acknowledgement:** Responds with a polite thank-you message in the farmer's language.

### B. Automated Flagging Rule Pipeline
* **Threshold Criteria:** Any GDB entry with **$\ge 10$ farmer responses** and a helpfulness ratio **$< 60\%$ positive** is automatically:
  1. Quarantined in GDB with `status = "flagged_for_review"`.
  2. Routed into the **Reviewer Pipeline Queue** with snapshot metrics and farmer complaints.
  3. Audited with precise reason (e.g. `Low Helpfulness Score: 36.4% positive (8/22 responses), below target 60% threshold`).

### C. Reviewer Pipeline Workspace
* Domain agronomists can inspect quarantined entries, view actual farmer feedback comments (e.g. *"दुकानदार को दवा का नाम समझ नहीं आया"*, *"15 लीटर पंप की माप बताओ"*), rewrite the answer with clear dosage and trade names, and re-activate the improved entry in GDB with one click.

### D. Agri Team Weekly Digest
* Generates an executive synthesis for agronomy leadership:
  * **Top 10 lowest-rated GDB entries** with automated root-cause diagnoses (e.g. *Academic chemical terminology*, *Excessive text length*, *Regional infrastructure mismatch*).
  * Domain satisfaction ranking (which domain needs the most attention).
  * Language and state geographic disparities.
  * Direct markdown export for Monday morning briefings.

### E. Full-Featured Interactive Two-Tier React Dashboard
* **Tier 1 — Executive Overview:** High-level KPI cards, interactive GDB Knowledge Base table with status filters, and a glowing **"🚀 Explore Advanced Data Science Insights & Deep Analytics"** hero button.
* **Tier 2 — 12 Advanced Data Science & Statistical Modules:**
  1. *Bayesian Beta Posterior & Wilson Score 95% Confidence Interval*
  2. *Domain Frustration & Severity Matrix*
  3. *Crop Vulnerability Matrix (P0/P1/P2/P3 risk tiers)*
  4. *Vernacular Dialect Disparity Index (Hindi, Marathi, Telugu, English)*
  5. *Regional Geographic State Atlas (6 agro-climatic states)*
  6. *Response Latency & Feedback Decay Curve ($0\text{--}15\text{m}$ to $>24\text{h}$)*
  7. *Hourly Diurnal Engagement Distribution (peak 6–9 AM / 6–9 PM)*
  8. *Answer Text Length Elasticity ($80\text{--}120$ word optimal window)*
  9. *Chemical Jargon Penalty Index*
  10. *Automated Quarantine Priority Quadrant ($2\times2$ risk matrix)*
  11. *Negative Root-Cause Pareto Distribution (80/20 breakdown)*
  12. *Community Solidarity Appeal vs Standard Prompt A/B Test (+114% uplift)*
  13. *WhatsApp Cron Reminder Recovery Funnel (88.8% net completion)*
* **Reviewer Queue:** Dedicated kanban view of flagged entries with review modals.
* **Weekly Digest Viewer:** Formatted markdown viewer with download capabilities.
* **Live WhatsApp Bot Simulator:** An interactive smartphone mockup with live toggles for **Community Solidarity Appeal** vs Dry Prompt, simulated query generation, and instant feedback capture.
* **Automated Cron Reminder Service:** Background service recovering unanswered advisories with reminder conversion tracking.

---

## 🚀 4. Quickstart Guide

### Prerequisites
* Python 3.10+ (Python 3.12 verified)
* Node.js is **NOT required** (the React dashboard is zero-build and runs directly via modern browser modules).
* MongoDB is optional (automatically uses live MongoDB if running at `mongodb://localhost:27017`, or falls back seamlessly to embedded in-memory MongoMock with zero configuration).

### Step 1: Clone / Navigate to Directory
```powershell
cd C:\Users\yoges\.gemini\antigravity\scratch\farmer-feedback-system
```

### Step 2: Activate Virtual Environment
```powershell
.\.venv\Scripts\Activate.ps1
```

### Step 3: Run the System
```powershell
python run.py
```

Open your browser at:
👉 **`http://localhost:8000`**

---

## 🧪 5. Running the Test Suite

Run the comprehensive pytest suite covering all components:
```powershell
python -m pytest tests -v -p no:cacheprovider
```

**Test Coverage Highlights:**
* `test_health_check` — Health endpoint and database connectivity.
* `test_whatsapp_webhook_verification` — Meta WhatsApp Cloud API verification challenge.
* `test_whatsapp_farmer_interaction_end_to_end` — Query delivery, follow-up prompt, feedback capture, and session context linking.
* `test_automated_flagging_threshold` — Threshold breach trigger (< 60% across 10+ responses) and quarantine routing.
* `test_reviewer_queue_and_resolution` — Agronomist revised answer submission and GDB update.
* `test_analytics_aggregations` — Overall helpfulness %, domain breakdown, language breakdown, state breakdown.
* `test_agri_team_weekly_digest` — Weekly digest generation and markdown export.

---

## 📡 6. Key API Endpoints

| Method | Endpoint | Description |
|:---|:---|:---|
| `GET` | `/` or `/dashboard` | Interactive React Feedback Dashboard |
| `GET` | `/api/health` | System health check and database status |
| `GET` | `/api/whatsapp/webhook` | Meta WhatsApp Cloud API verification endpoint |
| `POST` | `/api/whatsapp/webhook` | Incoming WhatsApp message webhook |
| `POST` | `/api/whatsapp/simulate/query` | Simulates farmer asking a question to AjraSakha |
| `POST` | `/api/whatsapp/simulate/feedback` | Simulates farmer replying '1' (Helpful) or '2' (Not Helpful) |
| `GET` | `/api/analytics/overview` | Overall KPI metrics and 7-day daily trend |
| `GET` | `/api/analytics/entries` | GDB helpfulness scores with filters (domain, state, lang, status) |
| `GET` | `/api/analytics/domains` | Helpfulness breakdown grouped by agricultural domain |
| `GET` | `/api/analytics/languages` | Helpfulness breakdown grouped by language |
| `GET` | `/api/analytics/states` | Helpfulness breakdown grouped by state |
| `GET` | `/api/reviewer/queue` | Quarantined GDB entries awaiting reviewer action |
| `POST` | `/api/reviewer/pipeline/run` | Manually triggers the automated flagging evaluation |
| `POST` | `/api/reviewer/resolve/{queue_id}` | Submits revised answer and updates GDB entry |
| `GET` | `/api/digest/latest` | Retrieves latest executive weekly digest |
| `GET` | `/api/digest/export/markdown` | Exports weekly digest in markdown format |
| `POST` | `/api/seed/reseed` | Reseeds database with Week 1 pilot production data |

---

## 📊 7. First Week Pilot Insights (Sample Data)

From our first week simulation of **600+ farmer responses** across 20 GDB entries:
1. **System-Wide Helpfulness:** ~81.5% Positive overall.
2. **Flagged Entries Quarantined:**
   * **GDB-1004 (Cotton Pink Bollworm):** 36.4% positive. *Root Cause:* Academic active ingredient terminology (*Chlorantraniliprole 18.5% SC at 0.3 ml/L with non-ionic surfactant*) without trade names or 15L pump dosage.
   * **GDB-1008 (Wheat Irrigation Timing):** 21.1% positive. *Root Cause:* Prescribed 5-turn canal irrigation schedule; failed for tubewell farmers in MP facing 6-hour power supply.
   * **GDB-1012 (Tomato Leaf Curl Virus):** 37.5% positive. *Root Cause:* 6-paragraph wall of text describing begomovirus molecular biology instead of quick spray action.
   * **GDB-1017 (Govt Tarbandi Scheme):** 11.8% positive. *Root Cause:* Outdated NIC district portal link and bureaucratic paperwork instructions.
3. **Agronomist Outcome:** Quarantined entries were rewritten in the Reviewer Pipeline with clear 3-bullet points, trade names, and per-15L knapsack tank measures, elevating post-revision ratings above 90%.
