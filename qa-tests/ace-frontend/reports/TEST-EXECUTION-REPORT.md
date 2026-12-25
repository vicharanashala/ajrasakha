# Test Execution Report — Original Ajrasakha (ACE) Application

| Field | Details |
| :--- | :--- |
| **Organisation** | Annam.ai / Vicharanashala.ai – IIT Ropar |
| **Project Name** | Original Project 2 – Web App Frontend Testing Using Playwright, TypeScript and GitHub Actions |
| **Original Repository URL** | `https://github.com/vicharanashala/ajrasakha` |
| **Branch & Commit Hash** | `main` (`3868236f48e71af76e94cb77bd72d772478c7e8e`) |
| **Application Running URL** | `http://localhost:5173` (`ajrasakha/frontend` production build via `vite preview`) |
| **Testing Environment** | Windows, Node.js `v26.13.1`, Playwright `1.65.1`, `USE_MOCK_APP=false` |
| **Browsers Tested** | `Desktop Chrome` (1280×720), `Mobile Chrome` (Pixel 5) |
| **Unique Test Cases** | **64** |
| **Total Test Executions** | **128** (64 cases × 2 browser projects) |
| **Passed** | **98** (49 Desktop Chrome + 49 Mobile Chrome — 100% of non-defect, non-blocked tests) |
| **Failed** | **18** (9 Desktop Chrome + 9 Mobile Chrome — exclusively the 3 genuine Ajrasakha defects) |
| **Skipped / Blocked** | **12** (6 Module F 2-hour disclaimer tests × 2 projects — server-side Python logic) |
| **Total Duration** | **5.4 minutes** |

---

## Module Breakdown (Identical Across Desktop Chrome & Mobile Chrome)

| Module | File | Cases / Browser | Desktop Chrome | Mobile Chrome | Root Cause of Any Non-Pass |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **A. Smoke & Accessibility** | `tests/smoke/homepage.spec.ts` | 8 | 7 / 8 Passed | 7 / 8 Passed | `SMK-02` failed due to `AJR-BUG-003` (Firebase 400 console errors). |
| **B. English Queries** | `tests/functional/farmer-query.spec.ts` | 9 | **9 / 9 Passed** | **9 / 9 Passed** | 100% Passed. |
| **C. Hindi Queries** | `tests/functional/farmer-query.spec.ts` | 4 | 2 / 4 Passed | 2 / 4 Passed | `HIQ-01` & `HIQ-04` failed due to `AJR-BUG-001` (disabled language dropdown). |
| **D. Language Switching** | `tests/functional/language-switching.spec.ts` | 4 | 0 / 4 Passed | 0 / 4 Passed | All 4 failed due to `AJR-BUG-001` (`<Select disabled>` in `VoiceRecorderCard`). |
| **E. Input Validation** | `tests/functional/empty-query.spec.ts` | 5 | **5 / 5 Passed** | **5 / 5 Passed** | 100% Passed. |
| **F. Two-Hour Disclaimer** | `tests/functional/disclaimer.spec.ts` | 6 | 6 Skipped | 6 Skipped | Blocked: server-side Python logic (`ai/ajrasakha/agents/answer_footers.py`). |
| **G. Mobile Responsiveness** | `tests/responsive/mobile-view.spec.ts` | 6 | **6 / 6 Passed** | **6 / 6 Passed** | 100% Passed (`320×568`, `390×844`, `768×1024`). |
| **H. Voice Input** | `tests/functional/voice-input.spec.ts` | 7 | **7 / 7 Passed** | **7 / 7 Passed** | 100% Passed (3 real checks + 4 mocked STT checks). |
| **I. Network & Server Errors** | `tests/error-handling/*.spec.ts` | 9 | 8 / 9 Passed | 8 / 9 Passed | `SRV-06` failed due to `AJR-BUG-002` (raw HTTP 500 toast leak). |
| **J. Regression Suite** | `tests/regression/regression.spec.ts` | 6 | 5 / 6 Passed | 5 / 6 Passed | `REG-04` failed due to `AJR-BUG-001` (disabled language dropdown). |
| **Total** | | **64** | **49 Pass / 9 Fail / 6 Skip** | **49 Pass / 9 Fail / 6 Skip** | **98 Passed, 18 Failed, 12 Skipped** |

---

## Artifacts
- **Interactive HTML Report:** `reports/html-report/index.html`
- **Evidence Screenshots:** `submission-evidence/`
- **Failure Traces:** `test-results/*/trace.zip`
