# Ajrasakha Quality Assurance & Automated Testing Guide
### Leadership & Management Overview of the Jenkins 3-Layer Safety Net

> **Who This Guide Is For:** Management, Executive Leadership, Product Owners, Agronomy Heads, and Quality Operations Teams  
> **Purpose:** Explains—in plain English—how Ajrasakha automatically tests every change in Jenkins before it reaches farmers or agricultural experts, what each testing layer protects, and how to read the quality scorecards.

---

## 1. The Big Picture: Why We Use a 3-Layer Safety Net

Ajrasakha is not a single simple app—it is a coordinated system where **WhatsApp and voice calls**, an **AI agricultural assistant**, **live weather and market price feeds**, **government scheme and soil calculators**, and an **expert peer-review workbench** all work together to serve farmers across India in multiple languages.

Because wrong farming advice—such as recommending a banned pesticide, misstating a dosage, or mixing up a farmer's district—creates real-world harm, we cannot rely on manual checking alone. Instead, **Jenkins** (our automated testing control center) runs a **3-Layer Safety Net** automatically:

```mermaid
flowchart LR
    CHANGE["Developer Proposes<br/>a Change"] --> L1["Layer 1: Department Checks<br/>(7 Specialized Teams)<br/>Does each part work on its own?"]
    L1 --> L2["Layer 2: Handoff Checks<br/>(5 Connection Audits)<br/>Do teams still speak the same language?"]
    L2 -->|"Every Day on Updates"| PASS["Safe to Merge"]
    L3["Layer 3: Full Nightly Dress Rehearsal<br/>(55 Farmer Journeys)<br/>Does the entire system work end-to-end?"] -->|"Every Night at 02:00 UTC"| HEALTH["Executive Health Scorecard"]
```

### How Jenkins Saves Time Without Cutting Corners
* **Smart Speed During the Workday:** When an engineer updates only the Reviewer website, Jenkins automatically detects what changed and runs **only the affected department checks** (Layer 1) plus the **handoff checks** (Layer 2). Results arrive in minutes rather than making teams wait half an hour.
* **No Blind Spots:** Even if one department's check finds an issue, Jenkins finishes checking the other affected departments and the handoff connections in the same run so teams get the full picture immediately.
* **Independent Nightly Dress Rehearsal:** Every night while teams are offline, Jenkins runs **Layer 3**, simulating 55 complete farmer journeys across all 7 question types and all 19 farming subjects to confirm the entire system works together smoothly and within speed targets.

---

## 2. Layer 1: Checking Every Department Individually (7 Automated Inspection Teams)

Layer 1 checks each major part of Ajrasakha on its own before checking how they connect. There are **7 specialized inspection workflows** in Jenkins:

### 2.1 The Expert Reviewer Back-Office Engine
* **What It Protects:** The central operations engine where farmer questions enter, get assigned to agricultural experts, go through peer review, and get approved for the verified **Golden Knowledge Base**.
* **Scope Checked:** All **18 operational areas** and **33 service desks** (~326 automated checks).
* **Real-World Scenarios Tested:**
  * **Question Intake & Routing:** New questions from WhatsApp, web chat, or phone calls are stored cleanly, assigned to a single expert at a time (so two experts don't duplicate work), and automatically rebalanced if queues grow uneven.
  * **3-Expert Peer Review & Approval:** Answers move through multi-round expert review, moderator sign-off, and automatic WhatsApp/web notifications back to the farmer when closed.
  * **Banned Pesticide Registry:** Authorized admins and moderators can maintain the banned-chemicals list and safe organic alternatives.
  * **Crop & Location Directories:** Official crop names, regional aliases (Hindi, Kannada, Telugu, Marathi, Tamil), state/district directories, and agricultural university/KVK registries stay accurate.
  * **Phone Call Handling & Reports:** Inbound farmer calls route to available agents; managers can export Excel turnaround-time and duplicate-question reports.
* **Edge Cases ("What-If" Protections):**
  * *What if a QA Tester tries to alter live data?* A strict safety lock blocks `tester` accounts from modifying queues, submitting answers, sending WhatsApp replies, or deleting questions.
  * *What if one Admin tries to change another Admin's account?* Blocked—admins cannot edit or demote peer admins.
  * *What if an unauthorized staff member tries to edit banned chemicals or public dashboards?* Blocked immediately; passwords and private user IDs are stripped from public views.
  * *What if no phone agents are free or an Excel upload is blank?* Calls fall back to a polite recorded message; blank or invalid uploads are rejected with clear error logs and an audit trail.

### 2.2 The QA & Testing Analytics Desk (Testers Dashboard)
* **What It Protects:** The leadership and QA analytics system that calculates **Trust Score**, **Farmer Experience Score**, **Release Health (Go / No-Go)**, daily tester targets, and live **Zoho bug ticket** counts.
* **Scope Checked:** **19 automated check suites** (**572 checks**) testing both live spreadsheet records and database records.
* **Real-World Scenarios Tested:**
  * **Trust Score & Experience Score Accuracy:** Verifies exact weighting across scientific accuracy, domain accuracy, source links, question framing, translation quality, voice clarity, notification delivery, and 2-hour response speed.
  * **Release Health Go / No-Go Gate:** Automatically determines whether a release is **GO** (score 95 or higher), **GO WITH CONDITIONS** (90–94), or **NO-GO** (below 90), weighting Critical defects 4× heavier than Low defects.
  * **Daily Tester Productivity:** Tracks daily targets (54 test cases per tester), credits dual-channel (`Both`) tests fairly, and generates clean 77-column Excel exports.
  * **Live Zoho Bug Sync:** Pulls real-time Bugs Tracker tickets directly from Zoho without relying on delayed scheduled jobs.
* **Edge Cases ("What-If" Protections):**
  * *What if a tester accidentally types a future date (like 2030) or drags a date in Excel past 2026?* Future dates and spreadsheet drag-fill errors are rejected or excluded from trend charts so leadership graphs never distort.
  * *What if a tester puts two bug links in one cell, writes a typo like "Crtical" or "Pas", or leaves blank cells?* Multiple ticket URLs are extracted cleanly, known typos are standardized, and blank cells are excluded instead of falsely pulling scores down (or artificially inflating empty scores to 100%).
  * *What if 50 testers submit logs at the exact same second?* Unique sequential test IDs (`TL-0001`, `TL-0002`, ...) are assigned atomically with zero duplicates, and tests crossing midnight (11:55 PM to 12:04 AM) are timed accurately without negative numbers.

### 2.3 The Expert & Moderator Web Workspace (Reviewer Frontend)
* **What It Protects:** The web portal used daily by authors, peer reviewers, Package of Practices (PAE) specialists, QA reviewers, and Golden Knowledge Base cleaners.
* **Scope Checked:** **12 screen & workflow areas** (**101 checks**).
* **Real-World Scenarios Tested:**
  * **Secure Sign-In & Role Views:** Verifies login validation, role-based screens, and complete cleanup of saved session data when logging out.
  * **Side-by-Side Answer Comparison:** Checks word-by-word edit highlighting in both English and Indian languages (such as Hindi), plus expandable long-answer timelines.
  * **Quality Checklists & Timers:** Validates the 6-point QA review checklist, the 13 Golden Dataset quality flags, 2-hour SLA breach countdown timers, and background progress drawers for bulk uploads/deletes.
  * **WhatsApp Chat & Voice Playback:** Displays `+91` Indian phone numbers consistently and pairs farmer voice notes with transcripts.
* **Edge Cases ("What-If" Protections):**
  * *What if a user's computer clock is wrong?* Timer calculations handle clock mismatches safely without showing broken numbers.
  * *What if someone pastes malicious script text into a name or answer, or denies browser notifications?* Harmful text is neutralized and denied notifications degrade quietly without crashing the screen.
  * *What if the same reviewer tries to click Approve twice, or a colleague requests edits?* Duplicate approvals from the same person are blocked, and Golden Dataset publishing stays locked if modifications were requested.

### 2.4 The AI Agricultural Brain (AI & Multi-Agent System)
* **What It Protects:** The AI engine that understands farmer questions in 22 Indian languages, checks whether a question is actually about farming, pulls answers from verified databases or live tools, and knows when to ask human experts instead of guessing.
* **Scope Checked:** **14 AI capability areas** (**769 checks** across conversation routing, voice call transcripts, location lookup, weather, mandi prices, soil, schemes, translation, memory, and safety).
* **Real-World Scenarios Tested:**
  * **Smart Routing:** Sends known questions to the verified **Golden Knowledge Base**; sends weather, mandi price, soil-test fertilizer, and government scheme questions to their specialized tools; handles multi-part questions (e.g., weather + crop disease) together.
  * **Zero-Hallucination 2-Hour Escalation:** When no verified farming answer exists—or when a disease question only got a weather report—the AI refuses to guess and hands the question to human experts with a clear 2-hour response notice.
  * **22 Indian Languages & Follow-Ups:** Preserves native scripts and handles requests like *"translate to Telugu"* or *"make it shorter"* without losing pesticide dosages or safety warnings.
  * **Voice Call Assistant (ACC):** Splits a single phone call transcript containing multiple farmer questions into separate, accurate answers.
* **Edge Cases ("What-If" Protections):**
  * *What if someone asks about stock markets, car engines, or uses abusive language?* Blocked immediately with a polite, localized reply—never wastes farming tools or expert time.
  * *What if an external weather, market, or AI translation service goes down or sends garbled data?* Isolated safely: sibling tools still finish, farmers get a clear localized "temporarily unavailable" message (never raw technical errors), and previous answers are preserved on translation timeouts.
  * *What if a farmer asks about a different crop or district in turn 2?* Old crop or location memory is cleared cleanly so District A's weather never leaks into District B's answer.
  * *What if a city was renamed (like Ropar -> Rupnagar) or someone sends oversized/malicious text?* Official Indian LGD directories resolve renamed/misspelled places, and 10,000-character or malicious inputs never crash the system.

### 2.5 Live Data Connectors (11+ External Data Bridges / MCP)
* **What It Protects:** The 11+ specialized data bridges connecting our AI to government weather stations, APMC & eNAM mandi price boards, Soil Health Card nutrient formulas, official university Package of Practices guides, and banned-chemical spreadsheets.
* **Scope Checked:** **10 test suites** (**69 checks**: 32 real-world scenarios and 37 stress/edge cases) covering all 11 containers, unified market aggregators, and deployment configuration checks.
* **Real-World Scenarios Tested:**
  * **Weather & IMD Stations:** Picks the nearest weather station using geographic distance, supports live/forecast/warning modes, and automatically switches to backup weather providers if the primary source fails.
  * **Mandi Market Prices (Agmarknet, eNAM, Azadpur, Spices Board):** Translates state and market names into official portal IDs, filters arrivals and prices across multiple pages, and handles state aliases (`u.p`, `NCT of Delhi`).
  * **Soil Health & PoP University Guides:** Converts local Assamese/Hindi crop names, formats primary/alternative/organic fertilizer tiers, prioritizes state-level university guides over central ones, and screens every guideline against official CIBRC banned-chemical Excel lists.
* **Edge Cases ("What-If" Protections):**
  * *What if a banned chemical is mentioned inside a longer unrelated word?* Word-boundary matching prevents false alarms while strictly blocking real banned pesticides and flagging restricted ones with allowed-usage rules.
  * *What if a farmer omits N, P, K, or Organic Carbon values, or a district isn't recognized by the Soil Portal?* Missing soil values are caught immediately with clear guidance, and unrecognized districts automatically fall back to state-level recommendations with a warning.
  * *What if one market website fails while others work, or coordinates are invalid?* Working sources still return prices with a warning notice, and invalid coordinates or negative limits are cleanly rejected.

### 2.6 The Automated Research & Drafting Assistant (GDB Draft & Anara)
* **What It Protects:** The research tool that helps Golden Dataset cleaners draft high-quality, cited answers from official agricultural PDFs and university handbooks.
* **Scope Checked:** **9 test suites** (**111 checks**).
* **Real-World Scenarios Tested:**
  * Reads official state and national agricultural documents, prioritizes the newest editions, writes clear farmer-friendly drafts, and attaches exact document names and page citations.
  * Restricts drafts strictly to the requested crop and streams the cited reference PDF back to the reviewer's screen.
* **Edge Cases ("What-If" Protections):**
  * *What if an uploaded PDF is a scanned image that the research engine is still reading?* Surfaces a clear notice telling the reviewer the document is still being scanned so they aren't misled by incomplete results.
  * *What if the external research service stalls, runs out of time, or its login token expires?* Automatically renews expired tokens, retries brief glitches, and seamlessly falls back to our fast local document library index so reviewers aren't left waiting.
  * *What if someone tries to request a restricted file outside the library?* Blocked immediately.

### 2.7 Frontline Microservices & AI Quality Checks (APIs)
* **What It Protects:** The specialized helper services on the front line—topic filtering, disguised-pesticide detection, answer polishing, weather/mandi lookups, answer quality scoring, and farmer-friendly summaries.
* **Scope Checked:** **4 testing methods** working together:
  1. **27 AI Prompt & Safety Evaluations (Promptfoo):** Tests farming vs. off-topic questions, jailbreak attempts (`"Ignore all previous instructions"`), explosive-fertilizer hazards, and disguised banned pesticides (`4ldr1n`, `ddt` hidden inside an organic recipe), all within a 2.5-second speed limit.
  2. **56 Automated API Contract & Regression Checks (Playwright):** Verifies health checks, authentication barriers on Reviewer/WhatsApp endpoints, connectivity to all 9 data bridges, and speed guards preventing old multi-minute delays.
  3. **6 Interactive Documentation Page Checks (Playwright Browser):** Opens API documentation pages in a real Chrome browser (including mobile phone screen size) to confirm they load cleanly.
  4. **300 Service Logic Checks across 7 Helper Services:**
     * *Writing Assistant (171 checks):* Enforces a 30,000-character limit and protects technical accuracy—allows harmless spelling/grammar fixes while **blocking** AI edits that accidentally change a dosage (`5 ml` -> `2 ml`), flip `"Do not spray"` into `"Spray"`, or swap crop/chemical names.
     * *Weather Service (81 checks):* Enforces Indian geographic borders (including Great Nicobar), prefers hyperlocal Annam weather sensors with IMD fallback, serves recent cached readings during outages, and strips faulty sensor spikes.
     * *Agriculture Classifier (22 checks), Farmer-Friendly Version (15 checks), Answer Check (6 checks), Chat Stream Adapter (7 checks), Mandi Service (4 checks):* Covers 22-language non-agri disclaimers, chemical formulation patterns, water-volume dosage normalization, and smooth live chat streaming.

---

## 3. Layer 2: Checking Every Handoff Between Teams (5 Cross-Boundary Audits)

Even if every individual department passes its own checks, problems often happen **at the handoffs** between departments—when a screen expects a field name that the server changed, or when the AI calls a data bridge using an outdated format.

Layer 2 runs **179 automated handoff checks** across **5 areas** whenever any connected code changes:

1. **Web Screen ↔ Back-Office Alignment (61 checks):**
   * Confirms every button and page on the Reviewer and GDB Cleaning screens matches an exact route and permission rule on the back-office server (all 13 GDB Cleaning actions, 11 Question queue routes, 8 Answer review routes, User/Chemical/Crop/WhatsApp routes, and length caps like 100,000 characters).
   * **Timeout Protection:** Verifies that the Web Screen waits up to **7.5 minutes**, the Back-Office waits **7 minutes**, and the Drafting Assistant finishes within **4.5 minutes**—preventing the screen from hanging up prematurely while a document is still being drafted.
2. **AI Brain ↔ Data Bridges & Golden Knowledge Base (32 checks):**
   * Verifies that all specialist tools (Golden DB, Weather, Soil, Mandi Prices, Schemes, Chemical Safety, Location, Reviewer) are properly registered and their inputs/outputs match what the data bridges expect.
3. **Helper Microservices & Cross-Service Wiring (55 checks):**
   * Confirms all 12 helper services and the Drafting Service expose expected health checks, API keys, and cross-service connections (such as the Reviewer server calling the Chemical Detector before approving an answer).
4. **Shared Vocabulary Across the Entire Platform (9 checks):**
   * Guarantees every system agrees on the exact same **11 staff roles** (`admin`, `expert`, `moderator`, `auditor`, `gate_keeper`, `pae_expert`, `tester`, etc.), **19 question statuses** (`open`, `in-review`, `closed`, `duplicate`, `hold`, etc.), **5 GDB cleaning statuses**, and **5 document source types**.
5. **Stress & Safety Edge Cases + Live Service Verification (22 checks):**
   * Tests **Indian geographic borders** (rejecting coordinates outside India), **disguised banned chemicals** (catching lookalike Cyrillic letters and number substitutions like `@ldrin` / `4ldr1n`), **the 3-approval peer consensus rule** (proving 1 edit resets approvals back to `0` and closed questions cannot be altered), **lossless preservation of 7 Indian scripts** (Hindi, Punjabi, Marathi, Telugu, Tamil, Kannada, Gujarati), **blocking script/override attacks**, and **live in-process calls** to Weather, Mandi, Writing Assistant, GDB Draft, Answer Check, and Golden APIs.

---

## 4. Layer 3: The Nightly Full-System Dress Rehearsal

Every night at **02:00 UTC**, Jenkins runs Layer 3 to rehearse the complete end-to-end platform without needing manual testers.

### 4.1 Five Connected Live Pipelines Rehearsed End-to-End
1. **Weather Pipeline:** Farmer question understanding → IMD Weather Data Bridge → Weather Service (verifies security key check, outside-India rejection, live weather fetch, and smart caching).
2. **Mandi Price Pipeline:** Nearby market lookup → Price sorting → Fact-checking formatter (verifies fabricated numbers like `Rs 9999` are caught and rejected).
3. **Package of Practices Pipeline:** Official university state/crop knowledge retrieval.
4. **Golden Knowledge Base & 2-Hour Fallback Pipeline:** Location extraction → Exact-match instant answer vs. unseen-question fallback with mandatory 2-hour expert-review disclaimer.
5. **Authoring, Polishing & Quality Check Pipeline:** Research drafting from library PDFs (including scanned-PDF notice) → Writing Assistant guardrail (catching 30,000+ character limits and dosage changes) → 13-point Answer Quality Check job.

### 4.2 Complete 55-Scenario Farmer Journey Matrix
Layer 3 then validates **55 realistic farmer and reviewer scenarios** across **every channel** (WhatsApp, WebApp, Voice) and **multiple Indian languages**:

* **All 7 Question Types Covered:**
  1. *Unique Complex Queries* (29 scenarios — routed to human experts with 3-peer consensus)
  2. *Government Schemes* (7 scenarios — PM-KUSUM, PM-KISAN, PMFBY, SMAM, AIF, PMMSY)
  3. *University Guidelines / Static Dynamic* (5 scenarios — seed varieties, DSR, Dashparni Ark, cold storage)
  4. *Golden Knowledge Base Hits* (5 scenarios — instant verified answers under 0.2 seconds)
  5. *Live Mandi Prices* (4 scenarios — Sirsa wheat, Rajkot cotton vs. MSP, Indore soybean, Karnal nearby search)
  6. *Live Weather* (3 scenarios — Ropar 5-day forecast, Ludhiana wind speed for safe spraying, Weather v3 caching)
  7. *Outreach & Training* (2 scenarios — KVK beekeeping training, NBHM mission)
* **All 19 Farming Categories Covered:** Soil Health, Irrigation, Insect-Pests, Crop Diseases, Seeds & Varieties, Crop Management, Organic Farming, Weed Control, Weather & Stress, Farm Tools & Drones, Post-Harvest Storage, Market Prices & MSP, Schemes & Subsidies, Credit & Insurance, Extension & Training, Rural Infrastructure, Livestock & Dairy, Fisheries & Aquaculture, and Allied Activities (mushrooms, beekeeping, sericulture).
* **Critical Safety & Consensus Scenarios Explicitly Verified:**
  * Catching banned pesticides (`Endosulfan`, `Monocrotophos`, disguised `4ldr1n`, `Paraquat`) and replacing them with safe alternatives.
  * Refusing off-topic questions (stock-market tips) and human medical advice (child fever/paracetamol) in under 0.3 seconds.
  * Answering combined multi-tool questions (Karnal wheat price + Haryana rain forecast) in one reply.
  * Proving the **full 3-approval consensus lifecycle**: Reviewer 1 approves (+1) → Reviewer 2 requests a modification (count resets to `0`) → answer is updated → 3 unanimous approvals close the question and publish it to the Golden Knowledge Base.

---

## 5. How Leadership Reads the Jenkins Reports

After every Jenkins run, **8 interactive visual dashboards** are published directly in the Jenkins sidebar so management never has to read raw code or logs:

| Report Name in Jenkins | What It Tells Leadership |
| :--- | :--- |
| **L1 Backend Report** | Health of all 18 back-office departments, RBAC locks, and audit trails. |
| **L1 Frontend Report** | Health of all 12 Reviewer & Moderator web workspace modules. |
| **L1 AI Agents Report** | Plain-English AI health scorecard, grouped by business impact (High / Medium / Low) with no intimidating code stack traces. |
| **L1 MCP Validation Report** | Status of all 11+ external data connectors (Weather, Mandis, Soil, PoP, GDB) and chemical safety guards. |
| **L1 GDB Draft Report** | Health of automated PDF research, citations, and fallback reliability. |
| **L1 APIs QA Report** | Pass/fail rates and response-speed benchmarks across frontline services and AI prompt safety checks. |
| **L2 Cross-Boundary Contracts Report** | **Merge Gate:** Confirms 100% alignment across all 179 handoffs between Web, Back-Office, AI, and Microservices. |
| **L3 E2E Synthetic Journey Report** | **Nightly Health Scorecard:** Shows pass rate and response times across all 5 connected pipelines, 7 question types, and 19 farming categories. |

### Interpreting the Status Badges
* 🟢 **PASSED / VERIFIED:** All checks and safety gates passed within speed targets. Safe to proceed.
* 🟡 **NEEDS ATTENTION / UNSTABLE:** Non-critical items or older test expectations drifted from recent updates; review the plain-English summary before release.
* 🔴 **FAILED / BLOCKED:** A safety guardrail, handoff contract, or core workflow broke. Jenkins blocks merging or flags the release for immediate engineering fix.
