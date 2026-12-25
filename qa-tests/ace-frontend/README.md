# Ajrasakha Frontend E2E Test Automation (Playwright + TypeScript)

**Organisation:** Annam.ai / Vicharanashala.ai – IIT Ropar  
**Project:** Phase 2 Silver – Project 2: Web App Frontend Testing Using Playwright, TypeScript and GitHub Actions  
**Personal Framework Reference:** [aakashisingh4671-pixel/ace-frontend-test-automation](https://github.com/aakashisingh4671-pixel/ace-frontend-test-automation)

---

## 1. Overview
This directory contains a self-contained **Playwright + TypeScript** End-to-End (E2E) frontend testing framework integrated into the official `ajrasakha` repository under `qa-tests/ace-frontend/`.

It follows the **Page Object Model (POM)** pattern (`pages/ace-home.page.ts`), custom fixtures (`fixtures/test-fixtures.ts`), externalized multilingual test datasets (`test-data/*.json`), and automated CI execution (`.github/workflows/ace-frontend-e2e.yml`).

---

## 2. Test Case Count Reconciliation (72 Mock Baseline → 64 Ajrasakha Tests)
- **Phase 1 (Initial Mock-App Baseline):** `72` unique test cases (`144` executions across Desktop & Mobile Chrome, 100% pass) created against a local standalone query-box mock harness prior to repository access.
- **Phase 2 (Original Ajrasakha Integration):** `64` unique test cases (`128` executions across Desktop & Mobile Chrome) adapted to the real `ajrasakha/frontend` DOM and architecture (`/auth` Firebase gate + `/home` `PlaygroundPage` + `VoiceRecorderCard` using `MediaRecorder` and `POST /api/context/speech-to-text`):
  - Module D (`7 → 4`), Module E (`8 → 5`), Module H (`8 → 7`), and Module I (`10 → 9`) were consolidated so every test maps to real Ajrasakha UI controls rather than duplicate or synthetic assertions.

---

## 3. Running Locally

### Step 1: Build & Serve Ajrasakha Frontend
```bash
cd frontend
cp .env.example .env
pnpm install
npx vite build
npx vite preview --port 5173 --strictPort
```

### Step 2: Run E2E Suite
```bash
cd qa-tests/ace-frontend
cp .env.example .env
npm ci
npx playwright install chromium
npx tsc --noEmit
npx playwright test --project="Desktop Chrome" --project="Mobile Chrome"
```

### Step 3: View HTML Report
```bash
npm run report
```

---

## 4. Verified Results & Discovered Defects
- **Execution Summary (`Desktop Chrome` + `Mobile Chrome`):** `64` unique cases / `128` executions → **`98` passed**, **`18` failed**, **`12` skipped/blocked** (`5.4m`).
- **Scope & Limitations:**
  - Executed against the real `ajrasakha/frontend` production build (`http://localhost:5173`, `USE_MOCK_APP=false`) with Playwright route interception for unconfigured backend endpoints (`/api/users/me`, `/api/notifications`, `/api/context`, `/api/context/speech-to-text`).
  - **Module F (12 skipped):** The 2-hour expert disclaimer is implemented server-side in Python (`ai/ajrasakha/agents/answer_footers.py`), not in `frontend/`.
- **Genuine Defects Detected (Preserved Strict Assertions):**
  1. **`AJR-BUG-001` (High/P1):** `VoiceRecorderCard` language `<Select>` is hardcoded as `disabled` (`frontend/src/components/voice-recorder-card.tsx:312`), blocking Hindi/regional language switching (`14` failures across `HIQ-01`, `HIQ-04`, `LNG-01`–`04`, `REG-04`).
  2. **`AJR-BUG-002` (High/P1):** Raw HTTP `500` backend error details render verbatim in Sonner toast notifications (`2` failures in `SRV-06`).
  3. **`AJR-BUG-003` (Medium/P2):** Unconfigured Firebase Analytics/Installations logs unhandled `400` console errors on `/auth` startup (`2` failures in `SMK-02`).

See `reports/BUG-REPORT.md`, `reports/TEST-EXECUTION-REPORT.md`, and `reports/TEST-CASE-CATALOGUE.md` for full details.
